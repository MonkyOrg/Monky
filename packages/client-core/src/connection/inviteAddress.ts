import { serverIdentityProofSchema, type ServerInvite } from '@monky/shared';
import type { ServerAddress } from '../address/serverAddress';
import { bytesToHex, provesServerIdentity } from '../identity/ed25519';

/** One address to try, with its transport decided. */
export type InviteTarget = ServerAddress & { secure: boolean };

/** How long an address has to answer. A person is waiting behind the "Join" button. */
export const INVITE_PROBE_MS = 3000;
/** After the first address answers, how long a better one still has: they usually answer together. */
export const INVITE_PROBE_GRACE_MS = 400;

/** The addresses an invitation carries, the best first. */
export function inviteTargets(invite: ServerInvite): [InviteTarget, ...InviteTarget[]] {
  return [
    { host: invite.host, port: invite.port, secure: invite.tls === true },
    ...(invite.direct?.hosts ?? []).map(host => ({ host, port: invite.direct?.port ?? invite.port, secure: false })),
  ];
}

export interface InviteAddressSearch {
  httpBase: (target: InviteTarget) => string;
  /** Whether this app may open that address at all: a page served over HTTPS only reaches others over TLS. */
  canReach: (target: InviteTarget) => boolean;
  /** An address this app already saved for that server comes first, so accepting an invitation does not save it twice. */
  isKnown: (target: InviteTarget, serverKey: string) => boolean;
  signal: AbortSignal;
  fetch?: typeof fetch;
}

async function answersAsServer(target: InviteTarget, serverKey: string, search: InviteAddressSearch, signal: AbortSignal): Promise<boolean> {
  try {
    const nonce = bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const response = await (search.fetch ?? fetch)(`${search.httpBase(target)}/identity?nonce=${nonce}`, {
      signal, cache: 'no-store', credentials: 'omit', redirect: 'error',
    });
    if (!response.ok) return false;
    const proof = serverIdentityProofSchema.safeParse(await response.json());
    return proof.success && await provesServerIdentity(proof.data, nonce, serverKey);
  } catch {
    // Off, unreachable or something else at that address: the invitation has others.
    return false;
  }
}

/**
 * The address of an invitation that works from here. Each one must prove it is
 * the invited server before being chosen, so neither the password nor the
 * account reaches whoever else answers at a home or VPN address. Without a
 * proof the invitation's own address is returned, whose sign-in explains what
 * went wrong as always.
 */
export async function findInviteAddress(invite: ServerInvite, search: InviteAddressSearch): Promise<InviteTarget> {
  const [main, ...others] = inviteTargets(invite);
  const { serverKey } = invite;
  const reachable = [main, ...others.filter(search.canReach)];
  if (!serverKey || reachable.length === 1) return main;
  const targets = [
    ...reachable.filter(target => search.isKnown(target, serverKey)),
    ...reachable.filter(target => !search.isKnown(target, serverKey)),
  ];

  const probes = new AbortController();
  const stop = (): void => probes.abort();
  if (search.signal.aborted) return main;
  search.signal.addEventListener('abort', stop);
  const deadline = setTimeout(stop, INVITE_PROBE_MS);
  let grace: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<InviteTarget>(resolve => {
      const answers: Array<boolean | undefined> = targets.map(() => undefined);
      const best = (): InviteTarget => targets[answers.indexOf(true)] ?? main;
      const settle = (index: number, proved: boolean): void => {
        answers[index] = proved;
        const first = answers.indexOf(true);
        // Nothing better is still being asked, or nothing is left to ask.
        if (first >= 0 && answers.slice(0, first).every(answer => answer === false) || !answers.includes(undefined)) resolve(best());
        else if (first >= 0) grace ??= setTimeout(() => resolve(best()), INVITE_PROBE_GRACE_MS);
      };
      probes.signal.addEventListener('abort', () => resolve(best()));
      targets.forEach((target, index) => void answersAsServer(target, serverKey, search, probes.signal).then(proved => settle(index, proved)));
    });
  } finally {
    clearTimeout(deadline);
    clearTimeout(grace);
    search.signal.removeEventListener('abort', stop);
    probes.abort();
  }
}
