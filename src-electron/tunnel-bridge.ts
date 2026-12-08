import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type RemoteTunnelRouteRule,
} from '@nimiplatform/kit/shell/electron/main';

export const SHINSEKAI_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze([
  Object.freeze({ path: '/api/novel/documents', methods: Object.freeze(['GET']), websocket: false }),
  Object.freeze({ path: '/api/novel/documents/:docId', methods: Object.freeze(['GET']), websocket: false }),
  Object.freeze({ path: '/api/novel/documents/:docId/extract-cast', methods: Object.freeze(['POST']), websocket: false }),
]);

export type TunnelAuthForwarder = Readonly<{
  baseUrl: string;
  close: () => Promise<void>;
}>;

const REJECTED_BROWSER_HEADERS = new Set(['origin', 'referer', 'cookie', 'authorization']);

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1';
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      return true;
    }
  }
  return false;
}

function buildForwardedHeaders(
  incoming: IncomingHttpHeaders,
  targetHost: string,
  token: string,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [rawKey, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (
      key === 'x-shinsekai-bridge-token'
      || key === 'host'
      || key === 'connection'
      || key === 'upgrade'
      || key === 'keep-alive'
      || REJECTED_BROWSER_HEADERS.has(key)
    ) {
      continue;
    }
    out[key] = value;
  }
  out.host = targetHost;
  out['x-shinsekai-bridge-token'] = token;
  return out;
}

/**
 * Localhost-only reverse proxy used exclusively as the `baseUrl` target of Kit's
 * `startLocalAppTunnel()`. Enforces the exact novel-library route allowlist and
 * injects Shinsekai's private per-session `X-Shinsekai-Bridge-Token` header.
 */
export async function createTunnelAuthForwarder(options: {
  readonly project: () => Promise<{ url: string; token: string }>;
  readonly routes?: readonly RemoteTunnelRouteRule[];
}): Promise<TunnelAuthForwarder> {
  const routes = options.routes ?? SHINSEKAI_TUNNEL_ROUTES;
  let boundHost = '';
  let closed = false;

  const isAuthorizedTunnelRequest = (req: IncomingMessage): boolean => {
    if (closed) return false;
    if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
    if (!boundHost || req.headers.host !== boundHost) return false;
    if (hasForbiddenBrowserHeader(req.headers)) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    const pathAndQuery = req.url ?? '';
    return matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, pathAndQuery);
  };

  const server: Server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!isAuthorizedTunnelRequest(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Route forbidden by Nimi tunnel allowlist.' }));
      return;
    }

    void options.project().then(({ url, token }) => {
      if (closed || res.destroyed) return;
      const target = new URL(url);
      if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Invalid local project endpoint.' }));
        return;
      }
      const upstreamReq = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(target.port),
          method: req.method,
          path: req.url,
          headers: buildForwardedHeaders(req.headers, target.host, token),
        },
        (upstreamRes) => {
          if (res.destroyed) {
            upstreamRes.destroy();
            return;
          }
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstreamReq.on('error', () => {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: 'Local project backend unavailable.' }));
        } else if (!res.destroyed) {
          res.destroy();
        }
      });
      req.on('aborted', () => upstreamReq.destroy());
      res.on('close', () => {
        if (!res.writableFinished) upstreamReq.destroy();
      });
      req.pipe(upstreamReq);
    }).catch(() => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Local project backend failed to start.' }));
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      const address = server.address() as AddressInfo | null;
      if (!address || typeof address.port !== 'number') {
        reject(new Error('Failed to bind tunnel auth forwarder'));
        return;
      }
      boundHost = `127.0.0.1:${address.port}`;
      resolve();
    });
  });

  return {
    baseUrl: `http://${boundHost}`,
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
