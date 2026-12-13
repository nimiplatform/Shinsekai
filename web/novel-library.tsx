import { useEffect, useRef, useState } from 'react';
import { getNimiShell, type NimiAppScope, type NimiShellTunnelStatus } from '@nimiplatform/app-shell';
import {
  CHAPTERS_PAGE_SIZE,
  NOVELS_PAGE_SIZE,
  NovelTunnelError,
  extractNovelCast,
  listNovelDocuments,
  readNovelChapters,
  restoreReading,
  type NovelReading,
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
  const [reading, setReading] = useState<NovelReading | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; cast: boolean } | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    function clearModelError(event: Event) {
      if ((event as CustomEvent<{ slotId: string }>).detail.slotId === 'main') {
        setError(current => current?.cast ? null : current);
      }
    }
    window.addEventListener('nimi:slot-change', clearModelError);
    return () => window.removeEventListener('nimi:slot-change', clearModelError);
  }, []);

  async function perform(kind: 'list' | 'open' | 'extract', action: (signal: AbortSignal) => Promise<void>) {
    if (!scope) return;
    active.current?.abort();
    const ctrl = new AbortController();
    active.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setBusy(true);
    setError(null);
    try {
      await action(signal);
    } catch (err) {
      if (!signal.aborted) {
        if (err instanceof NovelTunnelError && err.kind === 'unavailable') {
          setUnavailable(true);
        }
        const cast = kind === 'extract' && err instanceof NovelTunnelError && err.code === 'novel.cast_extract_failed';
        setError({ message: cast ? m.castFailed : describeError(err), cast });
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function loadLibrary() {
    if (!scope) return;
    void perform('list', async (signal) => {
      const list = await listNovelDocuments({ signal });
      signal.throwIfAborted();
      setBooks(list);
      setReading(current => restoreReading(list, current));
      setUnavailable(false);
      setLoaded(true);
    });
  }

  const tunnelState = tunnelStatus?.state ?? null;
  const onlineScope = !tunnelState || tunnelState === 'ready' ? scope : null;

  useEffect(() => {
    if (onlineScope) loadLibrary();
    else setBusy(false);
    return () => active.current?.abort();
  }, [onlineScope]);

  function open(selected: NovelSummary) {
    if (!scope) return;
    void perform('open', async (signal) => {
      const chapters = await readNovelChapters(selected.docId, { signal });
      signal.throwIfAborted();
      setReading({ book: selected, chapters, visibleChapterCount: CHAPTERS_PAGE_SIZE, cast: null });
      setUnavailable(false);
    });
  }

  function extract() {
    if (!scope || !reading) return;
    void perform('extract', async (signal) => {
      const cast = await extractNovelCast(reading.book.docId, { signal });
      signal.throwIfAborted();
      setReading({ ...reading, cast });
      setUnavailable(false);
    });
  }

  const shownBooks = books.slice(0, visibleBookCount);
  const moreBooks = visibleBookCount < books.length;
  const shownChapters = reading?.chapters.slice(0, reading.visibleChapterCount);

  return (
    <main className="library">
      <header className="library-bar">
        <span>Shinsekai</span>
      </header>
      <h1>{m.title}</h1>
      {!scope && <p role="status">{m.offline}</p>}
      <fieldset className="library-tools" disabled={!scope}>
        <button disabled={busy} onClick={loadLibrary}>
          {m.refresh}
        </button>
      </fieldset>
      {scope && !busy && unavailable && <p>{m.none}</p>}
      {loaded && !reading && (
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
      {reading && (
        <section className="novel">
          <button disabled={busy} onClick={() => setReading(null)}>
            {m.back}
          </button>
          <h2>{reading.book.title}</h2>
          <div className="details">
            <div>
              <h3>{m.chapters}</h3>
              <ol>
                {shownChapters?.map((ch, i) => (
                  <li key={i}>{ch}</li>
                ))}
              </ol>
              {reading.visibleChapterCount < reading.chapters.length && (
                <button
                  disabled={!scope || busy}
                  onClick={() => setReading({ ...reading, visibleChapterCount: reading.visibleChapterCount + CHAPTERS_PAGE_SIZE })}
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
              {reading.cast && (
                <ul>
                  {reading.cast.map((c, i) => (
                    <li key={i}>
                      <strong>{c.name}</strong> {c.description}
                    </li>
                  ))}
                </ul>
              )}
              {reading.cast && !reading.cast.length && <p>{m.noCast}</p>}
            </div>
          </div>
        </section>
      )}
      {busy && <p role="status">{m.working}</p>}
      {error && (
        <div role="alert">
          {error.message}
          {error.cast && (
            <button type="button" onClick={() => getNimiShell()?.openCenter({ section: 'models', slotId: 'main' })}>
              {m.chooseModel}
            </button>
          )}
        </div>
      )}
    </main>
  );
}
