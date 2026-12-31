import dns from 'dns';
import type { IncomingMessage } from 'http';
import { isPublicAddress, LinkPreviewLoader, type LinkPageReader, type LinkPreviewData } from '@monky/shared';
import { httpGet } from './net/httpGet';

/** The first `maxBytes` of a body; the rest is never downloaded. */
async function readPrefix(body: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    if (!Buffer.isBuffer(chunk)) continue;
    const slice = chunk.subarray(0, maxBytes - size);
    chunks.push(slice);
    size += slice.length;
    if (size >= maxBytes) break;
  }
  return Buffer.concat(chunks, size);
}

/**
 * A pré-visualização de link é disparada por qualquer mensagem do chat, inclusive
 * de outra pessoa, e a busca acontece no processo main — sem origem, sem CORS. Sem
 * esta trava, mandar `http://192.168.0.1/…` no chat fazia a máquina de cada um
 * bater na própria rede local (#372).
 *
 * A checagem fica no `lookup` em vez de no hostname porque é o único ponto que vê
 * o endereço realmente usado: um domínio público que resolve para 127.0.0.1 passa
 * por qualquer inspeção feita na string da URL.
 */
const publicOnlyLookup: typeof dns.lookup = ((
  hostname: string,
  options: unknown,
  callback: (err: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void
) => {
  const done = typeof options === 'function' ? (options as typeof callback) : callback;
  const lookupOptions = typeof options === 'function' ? {} : (options as dns.LookupOptions);

  dns.lookup(hostname, lookupOptions, (err, address, family) => {
    if (err) {
      done(err);
      return;
    }

    const addresses = Array.isArray(address) ? address : [{ address: address as string, family: family as number }];
    const allowed = addresses.filter((entry) => isPublicAddress(entry.address));
    if (allowed.length === 0) {
      done(Object.assign(new Error(`Blocked private address for ${hostname}`), { code: 'EACCES' }));
      return;
    }

    if (Array.isArray(address)) {
      done(null, allowed);
      return;
    }
    done(null, allowed[0].address, allowed[0].family);
  });
}) as typeof dns.lookup;

const readPage: LinkPageReader = async (request) => {
  // Public hosts only: by name before each request, and by the address the connection actually uses.
  const response = await httpGet(request.url, {
    allows: request.allows,
    lookup: publicOnlyLookup,
    idleTimeoutMs: request.timeoutMs,
    headers: { Accept: request.contentType === 'text/html' ? 'text/html,application/xhtml+xml' : 'application/json', 'Accept-Encoding': 'identity', 'User-Agent': request.userAgent },
  });
  const contentType = (response.headers['content-type'] ?? '').toLowerCase();
  if (response.status !== 200 || !contentType.includes(request.contentType)) {
    response.body.resume();
    return null;
  }
  return { body: (await readPrefix(response.body, request.maxBytes)).toString('utf8'), url: response.url };
};

const previews = new LinkPreviewLoader(readPage);

export function fetchLinkPreview(rawUrl: string): Promise<LinkPreviewData | null> {
  return previews.load(rawUrl);
}
