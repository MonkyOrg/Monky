import type http from 'http';
import { serverIdentityNonceSchema, type ServerInviteInfoPayload } from '@monky/shared';
import type { AvatarStorageService } from '../security/AvatarStorageService';
import type { ServerIdentity } from '../security/ServerIdentity';
import type { ServerSoundPackService } from '../../application/services/ServerSoundPackService';
import { Logger } from '../logger/Logger';
import { GET_OR_HEAD, sendJson, sendStatus, type HttpRoute } from './HttpRouter';
import { decodePathSegment, serveFile } from './serveFile';

export interface PublicRouteOptions {
  avatars: AvatarStorageService;
  /** The files of the server's sound pack; absent when the pack is unavailable. */
  serverSounds?: Pick<ServerSoundPackService, 'file'>;
  /** What a visitor sees before joining: who is online and whether there is room. */
  preview: () => Promise<object>;
  /** Addresses this host can be reached at, for the invite screen. */
  inviteInfo: () => Promise<ServerInviteInfoPayload>;
  identity: Pick<ServerIdentity, 'proveIdentity'>;
}

/** Routes anyone who reaches the port may call, without an account. */
export function publicRoutes(options: PublicRouteOptions): HttpRoute[] {
  return [
    {
      methods: GET_OR_HEAD,
      path: '/health',
      handle: (_req, res) => sendJson(res, 200, { status: 'ok', time: Date.now() }),
    },
    {
      methods: GET_OR_HEAD,
      path: '/preview',
      handle: async (_req, res) => {
        let preview: object;
        try {
          preview = await options.preview();
        } catch (error) {
          Logger.error('NETWORK', 'Failed to prepare the public server preview.', error);
          sendStatus(res, 500);
          return;
        }
        sendJson(res, 200, preview);
      },
    },
    {
      methods: GET_OR_HEAD,
      path: '/invite-info',
      // Members get the same data over the WebSocket. Over anonymous HTTP it
      // handed every LAN and VPN address of the host to whoever reached the
      // port, so only the host's own app keeps this fallback (S-WS-11).
      handle: async (req, res) => {
        if (!isLocalRequest(req)) {
          sendStatus(res, 404);
          return;
        }
        sendJson(res, 200, await options.inviteInfo());
      },
    },
    {
      methods: GET_OR_HEAD,
      path: '/identity',
      // An invitation carries several addresses, and on another network one of
      // them may be someone else's machine: the app asks here which one is this
      // server before it sends the password or signs in.
      handle: (_req, res, target) => {
        const nonce = serverIdentityNonceSchema.safeParse(target.query.get('nonce'));
        if (!nonce.success) {
          sendStatus(res, 400);
          return;
        }
        sendJson(res, 200, options.identity.proveIdentity(nonce.data));
      },
    },
    {
      methods: GET_OR_HEAD,
      path: '/avatars/',
      handle: async (req, res, target) => {
        const name = decodePathSegment(target.pathname, '/avatars/');
        const avatar = name === null ? null : options.avatars.getAvatarFile(name);
        if (!avatar) {
          sendStatus(res, 404);
          return;
        }
        await serveFile(req, res, avatar, { cacheControl: 'public, max-age=86400', inline: true });
      },
    },
    {
      methods: GET_OR_HEAD,
      path: '/server-sounds/',
      // Public like the server icon: the pack is how the server sounds to whoever joins it.
      handle: async (req, res, target) => {
        const name = decodePathSegment(target.pathname, '/server-sounds/');
        const sound = name === null ? null : options.serverSounds?.file(name);
        if (!sound) {
          sendStatus(res, 404);
          return;
        }
        // Named by its hash, so the same address never serves other bytes.
        await serveFile(req, res, sound, { cacheControl: 'public, max-age=31536000, immutable', inline: true });
      },
    },
  ];
}

/**
 * A loopback peer that no proxy forwarded: a reverse proxy on this machine
 * connects from loopback too, but on behalf of whoever reached it.
 */
export function isLocalRequest(req: Pick<http.IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }): boolean {
  const { headers } = req;
  if (headers.forwarded || headers['x-forwarded-for'] || headers['x-real-ip']) return false;
  const address = req.socket.remoteAddress ?? '';
  const ipv4 = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  return ipv4 === '::1' || ipv4.startsWith('127.');
}
