import { z } from 'zod';

export const NOVELS_PAGE_SIZE = 30;
export const CHAPTERS_PAGE_SIZE = 100;

export const novelDocIdSchema = z.string().regex(/^[0-9a-f]{64}$/u, 'Invalid novel document ID.');

const documentsResponseSchema = z.object({
  documents: z.array(
    z.object({
      manifest: z.object({
        docId: novelDocIdSchema,
        title: z.string(),
        totalChapters: z.number().int().min(0),
      }),
    }),
  ),
});

const documentDetailResponseSchema = z.object({
  document: z.object({
    chapters: z.array(
      z.object({
        title: z.string(),
      }),
    ),
  }),
});

const castExtractionResponseSchema = z.object({
  characters: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
    }),
  ),
});

export type NovelSummary = Readonly<{
  docId: string;
  title: string;
  chapters: number;
}>;

export type NovelCastMember = Readonly<{
  name: string;
  description: string;
}>;

export type NovelReading = Readonly<{
  book: NovelSummary;
  chapters: readonly string[];
  visibleChapterCount: number;
  cast: readonly NovelCastMember[] | null;
}>;

// The desktop library assigns a content-based ID. A renamed book keeps its chapters and cast.
export function restoreReading(books: readonly NovelSummary[], reading: NovelReading | null): NovelReading | null {
  if (!reading) return null;
  const book = books.find(item => item.docId === reading.book.docId);
  return book ? { ...reading, book } : null;
}

export type NovelTunnelErrorKind = 'unavailable' | 'forbidden' | 'not_found' | 'failed';

export class NovelTunnelError extends Error {
  readonly kind: NovelTunnelErrorKind;
  readonly status: number;
  readonly code: string;

  constructor(kind: NovelTunnelErrorKind, status: number, code: string, message?: string) {
    super(message || code || `Request failed (${status})`);
    this.name = 'NovelTunnelError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export type TunnelFetch = (input: string, init?: RequestInit) => Promise<Response>;

type TunnelRequestOptions = Readonly<{
  signal?: AbortSignal;
  fetchImpl?: TunnelFetch;
}>;

function resolveFetch(fetchImpl?: TunnelFetch): TunnelFetch {
  return fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
}

function parseDocId(docId: string): string {
  const parsed = novelDocIdSchema.safeParse(docId);
  if (!parsed.success) {
    throw new NovelTunnelError('failed', 400, 'invalid_doc_id', 'Invalid novel document ID.');
  }
  return parsed.data;
}

async function readErrorDetails(response: Response): Promise<{ code: string; message: string }> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return { code: '', message: '' };
  }
  try {
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { code: '', message: '' };
    }
    const record = body as Record<string, unknown>;
    const code =
      typeof record.reasonCode === 'string'
        ? record.reasonCode
        : typeof record.errorCode === 'string'
          ? record.errorCode
          : typeof record.error === 'string'
            ? record.error
            : '';
    const message =
      typeof record.message === 'string'
        ? record.message
        : typeof record.error === 'string'
          ? record.error
          : '';
    return { code, message };
  } catch {
    return { code: '', message: '' };
  }
}

function classifyErrorKind(status: number, code: string): NovelTunnelErrorKind {
  if (status === 502 && code === 'novel.cast_extract_failed') return 'failed';
  if (status === 502 || status === 503 || status === 504 || code === 'TUNNEL_UNAVAILABLE' || code === 'tunnel_unavailable') {
    return 'unavailable';
  }
  if (status === 401 || status === 403) {
    return 'forbidden';
  }
  if (status === 404) {
    return 'not_found';
  }
  return 'failed';
}

async function requestTunnelJson<T>(
  path: string,
  schema: z.ZodType<T>,
  init: { method: 'GET' | 'POST'; body?: string },
  options: TunnelRequestOptions = {},
): Promise<T> {
  options.signal?.throwIfAborted();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await resolveFetch(options.fetchImpl)(path, {
    method: init.method,
    headers,
    body: init.body,
    signal: options.signal,
  });
  options.signal?.throwIfAborted();
  if (!response.ok) {
    const { code, message } = await readErrorDetails(response);
    throw new NovelTunnelError(classifyErrorKind(response.status, code), response.status, code, message);
  }
  const payload: unknown = await response.json();
  options.signal?.throwIfAborted();
  return schema.parse(payload);
}

export async function listNovelDocuments(
  options: TunnelRequestOptions = {},
): Promise<readonly NovelSummary[]> {
  const data = await requestTunnelJson('/api/novel/documents', documentsResponseSchema, { method: 'GET' }, options);
  return data.documents.map(({ manifest }) => ({
    docId: manifest.docId,
    title: manifest.title,
    chapters: manifest.totalChapters,
  }));
}

export async function readNovelChapters(
  docId: string,
  options: TunnelRequestOptions = {},
): Promise<readonly string[]> {
  const safeDocId = parseDocId(docId);
  const data = await requestTunnelJson(
    `/api/novel/documents/${safeDocId}`,
    documentDetailResponseSchema,
    { method: 'GET' },
    options,
  );
  return data.document.chapters.map((chapter) => chapter.title);
}

export async function extractNovelCast(
  docId: string,
  options: TunnelRequestOptions = {},
): Promise<readonly NovelCastMember[]> {
  const safeDocId = parseDocId(docId);
  const data = await requestTunnelJson(
    `/api/novel/documents/${safeDocId}/extract-cast`,
    castExtractionResponseSchema,
    { method: 'POST', body: '{}' },
    options,
  );
  return data.characters.map(({ name, description }) => ({ name, description }));
}
