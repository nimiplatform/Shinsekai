import { useEffect, useRef, useState } from 'react';
import type { NimiAppScope, NimiShellTunnelStatus } from '@nimiplatform/app-shell';
import {
  CHAPTERS_PAGE_SIZE,
  NOVELS_PAGE_SIZE,
  NovelTunnelError,
  extractNovelCast,
  listNovelDocuments,
  readNovelChapters,
  type NovelCastMember,
  type NovelSummary,
} from './novel-tunnel-client';
import { messages as m } from './messages';

function describeError(error: unknown): string {
  if (error instanceof NovelTunnelError) {
    if (error.kind === 'unavailable' || error.kind === 'forbidden') return m.unavailable;
    if (error.kind === 'not_found') return m.notFound;
    return error.code ? `${m.failed} (${error.code})` : m.failed;
  }
  return error instanceof Error ? error.message : m.failed;
}

export function NovelLibrary({
  scope,
  tunnelStatus = null,
}: {
  scope: NimiAppScope | null;
  tunnelStatus?: NimiShellTunnelStatus | null;
}) {
  const [books, setBooks] = useState<readonly NovelSummary[]>([]);
  const [visibleBookCount, setVisibleBookCount] = useState(NOVELS_PAGE_SIZE);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [book, setBook] = useState<NovelSummary | null>(null);
  const [chapters, setChapters] = useState<readonly string[]>([]);
  const [visibleChapterCount, setVisibleChapterCount] = useState(CHAPTERS_PAGE_SIZE);
  const [cast, setCast] = useState<readonly NovelCastMember[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);

  async function perform(action: (signal: AbortSignal) => Promise<void>) {
    if (!scope) return;
    active.current?.abort();
    const ctrl = new AbortController();
    active.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setBusy(true);
    setError('');
    try {
      await action(signal);
    } catch (err) {
      if (!signal.aborted) {
        if (err instanceof NovelTunnelError && err.kind === 'unavailable') {
          setUnavailable(true);
        }
        setError(describeError(err));
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function loadLibrary() {
    if (!scope) return;
    void perform(async (signal) => {
      const list = await listNovelDocuments({ signal });
      setBooks(list);
      setVisibleBookCount(NOVELS_PAGE_SIZE);
      setBook(null);
      setChapters([]);
      setVisibleChapterCount(CHAPTERS_PAGE_SIZE);
      setCast(null);
      setUnavailable(false);
      setLoaded(true);
    });
  }

  const tunnelState = tunnelStatus?.state ?? null;
  const prevTunnelState = useRef<NimiShellTunnelStatus['state'] | null>(tunnelState);

  useEffect(() => {
    if (!scope) {
      setBusy(false);
      return () => active.current?.abort();
    }
    if (tunnelState !== 'waking') {
      loadLibrary();
    }
    return () => active.current?.abort();
  }, [scope]);

  useEffect(() => {
    const previous = prevTunnelState.current;
    prevTunnelState.current = tunnelState;
    if (scope && tunnelState === 'ready' && previous !== 'ready' && (!loaded || unavailable)) {
      loadLibrary();
    }
  }, [scope, tunnelState, loaded, unavailable]);

  function open(selected: NovelSummary) {
    if (!scope) return;
    void perform(async (signal) => {
      const nextChapters = await readNovelChapters(selected.docId, { signal });
      setBook(selected);
      setChapters(nextChapters);
      setVisibleChapterCount(CHAPTERS_PAGE_SIZE);
      setCast(null);
      setUnavailable(false);
    });
  }

  function extract() {
    if (!scope || !book) return;
    const currentDocId = book.docId;
    void perform(async (signal) => {
      const members = await extractNovelCast(currentDocId, { signal });
      setCast(members);
      setUnavailable(false);
    });
  }

  const shownBooks = books.slice(0, visibleBookCount);
  const moreBooks = visibleBookCount < books.length;
  const shownChapters = chapters.slice(0, visibleChapterCount);
  const moreChapters = visibleChapterCount < chapters.length;

  return (
    <main className="library">
      <header className="library-bar">
        <span>Shinsekai</span>
        <div className="library-controls">
          <nimi-model-pill slot-id="main" />
          <nimi-status-pill variant="compact" align="end" />
        </div>
      </header>
      <h1>{m.title}</h1>
      {!scope && <p role="status">{m.offline}</p>}
      <fieldset className="library-tools" disabled={!scope}>
        <button disabled={busy} onClick={loadLibrary}>
          {m.refresh}
        </button>
      </fieldset>
      {scope && !busy && unavailable && <p>{m.none}</p>}
      {loaded && !book && (
        <section>
          <h2>{m.novels}</h2>
          {!books.length && <p>{m.empty}</p>}
          <ul>
            {shownBooks.map((b) => (
              <li key={b.docId}>
                <button disabled={!scope || busy} onClick={() => open(b)}>
                  {b.title}
                </button>{' '}
                {m.chapters} · {b.chapters}
              </li>
            ))}
          </ul>
          {moreBooks && (
            <button
              disabled={!scope || busy}
              onClick={() => setVisibleBookCount((count) => count + NOVELS_PAGE_SIZE)}
            >
              {m.more}
            </button>
          )}
        </section>
      )}
      {book && (
        <section className="novel">
          <button disabled={busy} onClick={() => setBook(null)}>
            {m.back}
          </button>
          <h2>{book.title}</h2>
          <div className="details">
            <div>
              <h3>{m.chapters}</h3>
              <ol>
                {shownChapters.map((ch, i) => (
                  <li key={i}>{ch}</li>
                ))}
              </ol>
              {moreChapters && (
                <button
                  disabled={!scope || busy}
                  onClick={() => setVisibleChapterCount((count) => count + CHAPTERS_PAGE_SIZE)}
                >
                  {m.more}
                </button>
              )}
            </div>
            <div className="cast">
              <h3>{m.cast}</h3>
              <p>{m.extractHelp}</p>
              <button disabled={!scope || busy} onClick={extract}>
                {m.extract}
              </button>
              {cast && (
                <ul>
                  {cast.map((c, i) => (
                    <li key={i}>
                      <strong>{c.name}</strong> {c.description}
                    </li>
                  ))}
                </ul>
              )}
              {cast && !cast.length && <p>{m.noCast}</p>}
            </div>
          </div>
        </section>
      )}
      {busy && <p role="status">{m.working}</p>}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
