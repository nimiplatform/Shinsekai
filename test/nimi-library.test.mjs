import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolveProjectPythonExecutable } from '../src-electron/project.mjs';
import {
  SHINSEKAI_TUNNEL_ROUTES,
  createTunnelAuthForwarder,
} from '../src-electron/tunnel-bridge.ts';
import {
  NovelTunnelError,
  extractNovelCast,
  listNovelDocuments,
  readNovelChapters,
  restoreReading,
} from '../web/novel-tunnel-client.ts';
import { libraryLocale } from '../web/messages.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const sampleDocId = 'a'.repeat(64);

test('refreshing the same book keeps the expanded chapter list and completed cast', async () => {
  const manifest = { docId: sampleDocId, title: 'Harbor', totalChapters: 210 };
  const reading = {
    book: { docId: sampleDocId, title: 'Old title', chapters: 210 },
    chapters: Array.from({ length: 210 }, (_, i) => String(i + 1)),
    visibleChapterCount: 200,
    cast: [{ name: 'Mira', description: 'Pilot' }],
  };
  const books = await listNovelDocuments({
    fetchImpl: async () => Response.json({ documents: [{ manifest }] }),
  });
  const resumed = restoreReading(books, reading);
  assert.equal(resumed.book.title, 'Harbor');
  assert.equal(resumed.visibleChapterCount, 200);
  assert.equal(resumed.chapters, reading.chapters);
  assert.equal(resumed.cast, reading.cast);
  assert.equal(restoreReading(books, null), null);
  assert.equal(restoreReading([{ ...books[0], docId: 'b'.repeat(64) }], resumed), null);
  assert.equal(restoreReading([], resumed), null);
});

test('a disconnected extraction cannot replace the retained cast with a late reply', async () => {
  const controller = new AbortController();
  const reply = Promise.withResolvers();
  const operation = extractNovelCast(sampleDocId, {
    signal: controller.signal,
    fetchImpl: async () => reply.promise,
  });
  controller.abort();
  reply.resolve(Response.json({ characters: [{ name: 'Late', description: '' }] }));
  await assert.rejects(operation, { name: 'AbortError' });
});

test('library language and the document language resolve together', () => {
  assert.equal(libraryLocale('zh-Hans').lang, 'zh-CN');
  assert.equal(libraryLocale('ja-JP').lang, 'ja');
  assert.equal(libraryLocale('fr').lang, 'en');
  assert.equal(libraryLocale('en-GB').messages, libraryLocale('fr').messages);
  assert.notEqual(libraryLocale('ja').messages.title, libraryLocale('en').messages.title);
});

test('DC2 tunnel client validates docId and maps status errors without leaking private fields', async () => {
  const calls = [];
  const stubFetch = async (input, init = {}) => {
    calls.push({ input, method: init.method, body: init.body, headers: init.headers });
    if (input === '/api/novel/documents') {
      return new Response(
        JSON.stringify({
          documents: [
            {
              manifest: {
                docId: sampleDocId,
                title: 'Rainy Library',
                totalChapters: 2,
                sourceFilename: 'private.txt',
              },
              chapters: [{ title: 'Chapter 1' }],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (input === `/api/novel/documents/${sampleDocId}`) {
      return new Response(
        JSON.stringify({
          document: {
            chapters: [{ title: 'The map' }, { title: 'The station' }],
            sampleChunks: [{ text: 'Private manuscript text' }],
            manifest: { sourceFilename: 'private.txt' },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (input === `/api/novel/documents/${sampleDocId}/extract-cast` && init.method === 'POST') {
      return new Response(
        JSON.stringify({
          docId: sampleDocId,
          characters: [
            {
              name: 'Lin Yue',
              description: 'Librarian',
              aliases: ['Yue'],
              role: 'protagonist',
            },
          ],
          availableCharacters: [{ name: 'Default', brief: 'internal' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  };

  for (const invalidId of ['../private', 'abc', 'G'.repeat(64), `${sampleDocId}/extra`, '']) {
    await assert.rejects(
      readNovelChapters(invalidId, { fetchImpl: stubFetch }),
      (error) => error instanceof NovelTunnelError && error.code === 'invalid_doc_id',
    );
    await assert.rejects(
      extractNovelCast(invalidId, { fetchImpl: stubFetch }),
      (error) => error instanceof NovelTunnelError && error.code === 'invalid_doc_id',
    );
  }
  assert.equal(calls.length, 0);

  const novels = await listNovelDocuments({ fetchImpl: stubFetch });
  assert.deepEqual(novels, [{ docId: sampleDocId, title: 'Rainy Library', chapters: 2 }]);

  const chapters = await readNovelChapters(sampleDocId, { fetchImpl: stubFetch });
  assert.deepEqual(chapters, ['The map', 'The station']);

  const cast = await extractNovelCast(sampleDocId, { fetchImpl: stubFetch });
  assert.deepEqual(cast, [{ name: 'Lin Yue', description: 'Librarian' }]);

  assert.deepEqual(
    calls.map((c) => [c.method, c.input, c.body]),
    [
      ['GET', '/api/novel/documents', undefined],
      ['GET', `/api/novel/documents/${sampleDocId}`, undefined],
      ['POST', `/api/novel/documents/${sampleDocId}/extract-cast`, '{}'],
    ],
  );
});

test('DC2 tunnel client maps 503/502/403/404/500 responses and respects AbortSignal', async () => {
  const aborted = new AbortController();
  aborted.abort(new Error('cancelled'));
  let invoked = false;
  await assert.rejects(
    listNovelDocuments({
      signal: aborted.signal,
      fetchImpl: async () => {
        invoked = true;
        return new Response('{}', { status: 200 });
      },
    }),
    /cancelled/,
  );
  assert.equal(invoked, false);

  const cases = [
    {
      status: 502,
      body: JSON.stringify({ errorCode: 'novel.cast_extract_failed', error: 'ai-provider-unavailable' }),
      contentType: 'application/json',
      expectedKind: 'failed',
      expectedCode: 'novel.cast_extract_failed',
    },
    {
      status: 503,
      body: JSON.stringify({
        error: 'tunnel_unavailable',
        reasonCode: 'TUNNEL_UNAVAILABLE',
        message: 'App tunnel is currently unavailable.',
      }),
      contentType: 'application/json',
      expectedKind: 'unavailable',
      expectedCode: 'TUNNEL_UNAVAILABLE',
    },
    {
      status: 502,
      body: JSON.stringify({ error: 'Local project backend unavailable.' }),
      contentType: 'application/json',
      expectedKind: 'unavailable',
      expectedCode: 'Local project backend unavailable.',
    },
    {
      status: 403,
      body: JSON.stringify({ error: 'Route forbidden by Nimi tunnel allowlist.' }),
      contentType: 'application/json',
      expectedKind: 'forbidden',
      expectedCode: 'Route forbidden by Nimi tunnel allowlist.',
    },
    {
      status: 404,
      body: JSON.stringify({ errorCode: 'novel.not_found', message: 'Not found' }),
      contentType: 'application/json',
      expectedKind: 'not_found',
      expectedCode: 'novel.not_found',
    },
    {
      status: 500,
      body: 'Internal error',
      contentType: 'text/plain',
      expectedKind: 'failed',
      expectedCode: '',
    },
  ];

  for (const item of cases) {
    await assert.rejects(
      listNovelDocuments({
        fetchImpl: async () =>
          new Response(item.body, {
            status: item.status,
            headers: { 'content-type': item.contentType },
          }),
      }),
      (error) =>
        error instanceof NovelTunnelError &&
        error.kind === item.expectedKind &&
        error.status === item.status &&
        error.code === item.expectedCode,
    );
  }
});

test('DC2 client routes match tunnel-bridge allowlist end-to-end and reject disallowed paths', async (t) => {
  const upstreamRequests = [];
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    upstreamRequests.push({
      method: request.method,
      url: request.url,
      token: request.headers['x-shinsekai-bridge-token'],
      body,
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    if (request.url === '/api/novel/documents' && request.method === 'GET') {
      response.end(
        JSON.stringify({
          documents: [
            {
              manifest: {
                docId: sampleDocId,
                title: 'Rainy Library',
                totalChapters: 1,
                sourceFilename: 'private.txt',
              },
              chapters: [{ title: 'The map' }],
            },
          ],
        }),
      );
      return;
    }
    if (request.url === `/api/novel/documents/${sampleDocId}` && request.method === 'GET') {
      response.end(
        JSON.stringify({
          document: {
            chapters: [{ title: 'The map' }],
            sampleChunks: [{ text: 'Private manuscript' }],
          },
        }),
      );
      return;
    }
    if (
      request.url === `/api/novel/documents/${sampleDocId}/extract-cast` &&
      request.method === 'POST'
    ) {
      response.end(
        JSON.stringify({
          docId: sampleDocId,
          characters: [{ name: 'Chen Zhou', description: 'Postman' }],
        }),
      );
      return;
    }
    response.writeHead(404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: 'not_found' }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());

  const upstreamPort = upstream.address().port;
  const forwarder = await createTunnelAuthForwarder({
    project: async () => ({
      url: `http://127.0.0.1:${upstreamPort}`,
      token: 'session-bridge-token',
    }),
    routes: SHINSEKAI_TUNNEL_ROUTES,
  });
  t.after(() => forwarder.close());

  const tunnelFetch = (routePath, init = {}) =>
    new Promise((resolve, reject) => {
      const target = new URL(`${forwarder.baseUrl}${routePath}`);
      const req = httpRequest(
        {
          hostname: target.hostname,
          port: Number(target.port),
          method: init.method ?? 'GET',
          path: `${target.pathname}${target.search}`,
          headers: init.headers,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const headers = new Headers();
            for (const [key, value] of Object.entries(res.headers)) {
              if (Array.isArray(value)) headers.set(key, value.join(', '));
              else if (value !== undefined) headers.set(key, value);
            }
            resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502, headers }));
          });
        },
      );
      req.on('error', reject);
      if (init.body) req.write(init.body);
      req.end();
    });

  const novels = await listNovelDocuments({ fetchImpl: tunnelFetch });
  assert.deepEqual(novels, [{ docId: sampleDocId, title: 'Rainy Library', chapters: 1 }]);

  const chapters = await readNovelChapters(sampleDocId, { fetchImpl: tunnelFetch });
  assert.deepEqual(chapters, ['The map']);

  const cast = await extractNovelCast(sampleDocId, { fetchImpl: tunnelFetch });
  assert.deepEqual(cast, [{ name: 'Chen Zhou', description: 'Postman' }]);

  assert.deepEqual(upstreamRequests, [
    {
      method: 'GET',
      url: '/api/novel/documents',
      token: 'session-bridge-token',
      body: '',
    },
    {
      method: 'GET',
      url: `/api/novel/documents/${sampleDocId}`,
      token: 'session-bridge-token',
      body: '',
    },
    {
      method: 'POST',
      url: `/api/novel/documents/${sampleDocId}/extract-cast`,
      token: 'session-bridge-token',
      body: '{}',
    },
  ]);

  const forbiddenCases = [
    ['DELETE', `/api/novel/documents/${sampleDocId}`, {}],
    ['POST', '/api/novel/documents/import', {}],
    ['GET', '/api/config', {}],
    ['GET', '/api/novel/documents', { Origin: 'https://evil.example' }],
    ['GET', '/api/novel/documents', { Cookie: 'session=leak' }],
    ['GET', '/api/novel/documents', { 'Sec-Fetch-Mode': 'cors' }],
  ];
  for (const [method, routePath, headers] of forbiddenCases) {
    const res = await tunnelFetch(routePath, { method, headers });
    assert.equal(res.status, 403, `${method} ${routePath} should be rejected with 403`);
  }
  assert.equal(upstreamRequests.length, 3, 'forbidden requests must never reach upstream');
});

test('manifest, host, and web remove legacy integration dual-track and align tunnel routes', () => {
  const manifest = parseYaml(readFileSync(path.join(repoRoot, 'nimi.app.yaml'), 'utf8'));
  assert.deepEqual(manifest.app_access, ['runtime.consume', 'remote.tunnel']);
  assert.equal(manifest.access_mode, 'auth-required');
  assert.equal(manifest.remote_access?.mode, 'pc-app-tunnel');

  const manifestRoutes = manifest.remote_access.routes.map((route) => ({
    path: route.path,
    methods: route.methods,
    websocket: route.kind === 'websocket',
  }));
  const hostRoutes = SHINSEKAI_TUNNEL_ROUTES.map((route) => ({
    path: route.path,
    methods: [...(route.methods ?? [])],
    websocket: Boolean(route.websocket),
  }));
  assert.deepEqual(manifestRoutes, hostRoutes);

  assert.equal(manifest.build?.output_dir, 'dist-web');
  assert.equal(manifest.build?.build_command, 'pnpm run build');
  assert.equal(manifest.build?.test_command, 'pnpm run test:app');
  assert.deepEqual(Object.keys(manifest.build?.targets ?? {}).sort(), ['web', 'windows-x86_64']);
  assert.equal(manifest.build.targets.web.build_command, 'pnpm run build:web');
  assert.equal(manifest.build.targets.web.payload_path, 'dist-web');
  assert.equal(manifest.build.targets.web.runtime_entry, 'payload/index.html');
  assert.equal(
    manifest.build.targets['windows-x86_64'].build_command,
    'pnpm run build:electron:production',
  );
  assert.equal(
    manifest.build.targets['windows-x86_64'].payload_path,
    'dist-electron-package/shinsekai-desktop-win32-x64',
  );
  assert.equal(
    manifest.build.targets['windows-x86_64'].runtime_entry,
    'payload/shinsekai-desktop.exe',
  );
  assert.equal(existsSync(path.join(repoRoot, 'scripts', 'package-electron-production.mjs')), true);

  assert.equal(existsSync(path.join(repoRoot, 'src-electron', 'library-provider.ts')), false);
  assert.equal(existsSync(path.join(repoRoot, 'library-contract.ts')), false);

  const mainSource = readFileSync(path.join(repoRoot, 'src-electron', 'main.ts'), 'utf8');
  assert.doesNotMatch(mainSource, /serveNovelLibrary|library-provider|integration\.provide/);
  assert.match(mainSource, /onSessionInvalidated[\s\S]*stopTunnel\(\)[\s\S]*stopProject\(\)/);
  assert.match(
    mainSource,
    /before-quit[\s\S]*event\.preventDefault\(\)[\s\S]*activeBridge\?\.unregister\(\)[\s\S]*\.finally\(/,
  );
  assert.match(
    mainSource,
    /backendRoot\s*=\s*IS_PRODUCTION_BUNDLE[\s\S]*path\.join\(process\.resourcesPath,\s*'backend'\)/,
  );
  assert.match(mainSource, /startProject\(\s*backendRoot/);
  assert.doesNotMatch(mainSource, /startProject\(\s*appRoot/);

  const packagerSource = readFileSync(
    path.join(repoRoot, 'scripts', 'package-electron-production.mjs'),
    'utf8',
  );
  assert.match(packagerSource, /extraResource:\s*\[backendStageRoot/);
  assert.match(packagerSource, /assertPackagedBackendSmoke/);

  const webSource = readFileSync(path.join(repoRoot, 'web', 'novel-library.tsx'), 'utf8');
  assert.doesNotMatch(webSource, /client\.integration|listCatalog|library-contract/);
});

test('resolveProjectPythonExecutable prefers bundled standalone Python over dev .venv and honors SHINSEKAI_PYTHON', () => {
  const prevOverride = process.env.SHINSEKAI_PYTHON;
  delete process.env.SHINSEKAI_PYTHON;
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'shinsekai-python-resolve-'));
  try {
    const expectedVenv = path.join(
      tempRoot,
      '.venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    );
    assert.equal(resolveProjectPythonExecutable(tempRoot), expectedVenv);

    const bundledExe = path.join(
      tempRoot,
      'python',
      process.platform === 'win32' ? 'python.exe' : 'bin/python3',
    );
    mkdirSync(path.dirname(bundledExe), { recursive: true });
    writeFileSync(bundledExe, '');
    assert.equal(resolveProjectPythonExecutable(tempRoot), bundledExe);

    process.env.SHINSEKAI_PYTHON = '/custom/python';
    assert.equal(resolveProjectPythonExecutable(tempRoot), '/custom/python');
  } finally {
    if (prevOverride === undefined) delete process.env.SHINSEKAI_PYTHON;
    else process.env.SHINSEKAI_PYTHON = prevOverride;
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
