import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellTunnelStatus,
} from '@nimiplatform/app-shell';
import { NovelLibrary } from './novel-library';
import './library.css';

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

function ShinsekaiWebApp() {
  const [scope, setScope] = useState<NimiAppScope | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<NimiShellTunnelStatus | null>(null);
  const [viewKey, setViewKey] = useState('signed-out-0');

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | undefined;
    let resetSeq = 0;

    void waitForNimiShell({ signal: controller.signal })
      .then((shell) => {
        if (controller.signal.aborted) return;
        const resetView = () => {
          setScope(null);
          setTunnelStatus(null);
          setViewKey((prev) => (prev.startsWith('signed-out-') ? prev : `signed-out-${++resetSeq}`));
        };
        const sync = () => {
          const snap = shell.snapshot;
          const revoked = Boolean(snap?.pendingRevocation)
            || REVOCATION_REASON_CODES.has(snap?.issue?.reasonCode ?? '')
            || snap?.identity?.status !== 'signed-in';
          const nextViewKey = revoked ? null : (snap?.webView?.viewKey ?? null);
          if (!nextViewKey) {
            resetView();
            return;
          }
          const nextScope = snap.runtime.status === 'connected'
            ? (shell.scope ?? snap.runtime.scope)
            : (snap.webView?.scope ?? null);
          setScope(nextScope);
          setTunnelStatus(shell.tunnelStatus ?? null);
          setViewKey(nextViewKey);
        };
        sync();
        shell.addEventListener('nimi:ready', sync);
        shell.addEventListener('nimi:scope-change', sync);
        shell.addEventListener('nimi:state-change', sync);
        shell.addEventListener('nimi:revoked', resetView);
        cleanup = () => {
          shell.removeEventListener('nimi:ready', sync);
          shell.removeEventListener('nimi:scope-change', sync);
          shell.removeEventListener('nimi:state-change', sync);
          shell.removeEventListener('nimi:revoked', resetView);
        };
      })
      .catch(() => undefined);

    return () => {
      controller.abort();
      cleanup?.();
    };
  }, []);

  return <NovelLibrary key={viewKey} scope={scope} tunnelStatus={tunnelStatus} />;
}

const root = createRoot(document.getElementById('root')!);
root.render(<ShinsekaiWebApp />);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    root.unmount();
  });
}
