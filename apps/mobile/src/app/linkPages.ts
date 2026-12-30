import { isPublicAddress, type LinkPageReader } from '@monky/shared';
import type { MonkyNet } from '../../modules/monky-net';

const MAX_REDIRECTS = 5;

/**
 * Reads the pages of link previews. Anyone in the chat can cause one of these requests, so each hop
 * only goes to a public address: without this a message with `http://192.168.0.1/…` would have
 * everybody's phone call at their own router (#372).
 */
export function linkPageReader(network: MonkyNet): LinkPageReader {
  return async request => {
    let url = request.url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!/^https?:$/.test(url.protocol) || !request.allows(url)) return null;
      const addresses = (await network.resolve(url.hostname.replace(/^\[(.+)\]$/, '$1'))).filter(isPublicAddress);
      if (!addresses.length) return null;
      const page = await network.read(url.href, addresses, request.contentType, request.maxBytes, request.timeoutMs, request.userAgent);
      if (page.status === 200) return page.contentType.toLowerCase().includes(request.contentType) ? { body: page.body, url } : null;
      if (page.status < 300 || page.status >= 400 || !page.location) return null;
      url = new URL(page.location, url);
    }
    return null;
  };
}
