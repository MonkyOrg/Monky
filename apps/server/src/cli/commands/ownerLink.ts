import {
  LIMITS,
  createServerInviteAppLink,
  createServerInviteSiteLink,
  serverInviteSchema,
  type ServerInvite,
} from '@monky/shared';
import { getPublicIp } from '../../infrastructure/discovery/ServerIpScanner';
import { createOwnerClaim } from '../../infrastructure/security/OwnerClaim';
import { PasswordService } from '../../infrastructure/security/PasswordService';
import { ServerIdentity } from '../../infrastructure/security/ServerIdentity';
import { ANSI, color } from '../constants';
import { CliContext, GlobalArgs, readLocalConfig, withWritableContext } from '../context';
import { parseOption } from '../formatters';
import { getCliLanguage, t } from '../i18n/index';
import { ask, promptPassword } from '../prompts';
import { resolveTargetServer } from '../target';
import { autoTlsAddress } from './tls';

/** Where the link should point the owner's app: what the address names, and whether over wss://. */
export interface OwnerLinkAddress {
  host: string;
  tls?: true;
}

function validHost(host: string): boolean {
  return serverInviteSchema.safeParse({ v: 1, host, port: LIMITS.DEFAULT_PORT }).success;
}

/**
 * The address people reach this server at: `--host`, else the public IP, else
 * the operator says it (a domain, or the address behind a NAT the lookup missed).
 */
export async function resolveOwnerLinkHost(args: string[]): Promise<string> {
  const fromFlag = parseOption(args, '--host')?.trim();
  if (fromFlag) {
    if (!validHost(fromFlag)) throw new Error(t('ownerLink.invalidHost', { host: fromFlag }));
    return fromFlag;
  }
  const detected = await getPublicIp();
  if (detected && validHost(detected)) return detected;
  console.log(color(t('ownerLink.publicIpUnknown'), ANSI.yellow));
  while (true) {
    const answer = (await ask(t('ownerLink.askHost'))).trim();
    if (validHost(answer)) return answer;
    console.log(color(t('ownerLink.invalidHost', { host: answer }), ANSI.yellow));
  }
}

/**
 * Replaces the pending owner claim with a new one and returns the invitation
 * carrying its secret. Only the hash is stored, so every older link stops
 * working. The server key is created here if the server never started, the
 * same key the server then presents (it is read from the same database).
 */
export async function issueOwnerLink(
  ctx: CliContext,
  details: { address: OwnerLinkAddress; port: number; name: string; password?: string }
): Promise<ServerInvite> {
  const { claim, hash } = createOwnerClaim();
  const identity = await ServerIdentity.load(ctx.serverRepo);
  const invite = serverInviteSchema.parse({
    v: 1,
    host: details.address.host,
    port: details.port,
    ...(details.name ? { name: details.name } : {}),
    ...(details.password ? { password: details.password } : {}),
    ...(details.address.tls ? { tls: true } : {}),
    serverKey: identity.publicKey,
    ownerClaim: claim,
  });
  await ctx.serverRepo.setOwnerClaimHash(hash);
  return invite;
}

export function printOwnerLink(invite: ServerInvite): void {
  const language = getCliLanguage() === 'pt-BR' ? 'pt-BR' : 'en';
  console.log();
  console.log(color(t('ownerLink.title'), ANSI.bold));
  console.log(t('ownerLink.instructions'));
  console.log();
  console.log(color(createServerInviteSiteLink(invite, language), ANSI.cyan));
  console.log();
  console.log(color(t('ownerLink.appLink'), ANSI.dim));
  console.log(createServerInviteAppLink(invite));
  console.log();
  console.log(color(t('ownerLink.warning'), ANSI.yellow));
}

/** `monky owner-link`: a new owner link for a server nobody has claimed yet. */
export async function ownerLinkCommand(globalArgs: GlobalArgs, args: string[]): Promise<void> {
  const target = await resolveTargetServer(globalArgs, t('action.manage'));
  const port = readLocalConfig(target.dataDir).port ?? target.port ?? LIMITS.DEFAULT_PORT;
  const invite = await withWritableContext(target.dataDir, async (ctx) => {
    const server = await ctx.serverRepo.getServer();
    if (!server) throw new Error(t('create.serverNotFound'));
    if (server.ownerUserId) {
      const owner = await ctx.userRepo.findById(server.ownerUserId);
      throw new Error(t('ownerLink.alreadyOwned', { owner: owner?.nickname ?? server.ownerUserId }));
    }

    // Only the hash is stored, so the password the link carries must come from the operator.
    let password: string | undefined;
    if (server.passwordHash) {
      password = parseOption(args, '--password') ?? (await promptPassword(t('ownerLink.askPassword')));
      if (!(await PasswordService.verifyPassword(password, server.passwordHash))) {
        throw new Error(t('ownerLink.wrongPassword'));
      }
    }

    // A domain given with --host wins; otherwise the address automatic TLS covers, reached over wss://.
    const tlsAddress = parseOption(args, '--host') ? null : autoTlsAddress(target.dataDir);
    const host = tlsAddress ?? await resolveOwnerLinkHost(args);
    return issueOwnerLink(ctx, {
      address: { host, ...(tlsAddress ? { tls: true as const } : {}) },
      port,
      name: server.name,
      password,
    });
  });
  printOwnerLink(invite);
}
