import path from 'node:path';
import { startProject } from './project.mjs';
import type { TunnelAuthForwarder } from './tunnel-bridge.js';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import type {
  NimiElectronLocalAppTunnelProxy,
  RegisteredNimiElectronAppBridge,
} from '@nimiplatform/kit/shell/electron/main';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

// Bind user data, session data and temp to the Host profile Nimi Desktop
// prepared under the selected data root, before any session or window and
// before the rest of Kit loads: a module that failed to load first would
// leave Electron on its default paths in the OS user's profile.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(
    `[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const { SHINSEKAI_TUNNEL_ROUTES, createTunnelAuthForwarder } = await import('./tunnel-bridge.js');

const APP_ID = 'io.github.nimiplatform.shinsekai';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.io.github.nimiplatform.shinsekai';
const IS_PRODUCTION_BUNDLE =
  typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined' && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const backendRoot = IS_PRODUCTION_BUNDLE
  ? path.join(process.resourcesPath, 'backend')
  : appRoot;
const appIconPath = path.join(
  currentDir,
  process.platform === 'win32'
    ? 'app-icon.ico'
    : process.platform === 'darwin'
      ? 'app-icon-macos.png'
      : 'app-icon.png',
);
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath))
  throw new Error('Packaged App icon is missing.');
if (IS_PRODUCTION_BUNDLE && !existsSync(path.join(backendRoot, 'frontend_bridge_core')))
  throw new Error('Packaged Shinsekai Python backend is missing.');
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = pathToFileURL(
  path.join(appRoot, 'frontend', 'dist', 'index.html'),
).toString();
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];
let resettingRenderer = false;
let quitting = false;
let finishingQuit = false;
let project: ReturnType<typeof startProject> | undefined;
let bridge: RegisteredNimiElectronAppBridge | undefined;
let services: RegisteredNimiElectronAppBridge['services'] | undefined;
let tunnelForwarder: TunnelAuthForwarder | undefined;
let tunnelProxy: NimiElectronLocalAppTunnelProxy | undefined;
let sessionGeneration = 0;
const pendingShutdowns = new Set<Promise<void>>();

function trackShutdown(task: Promise<void>): Promise<void> {
  const settled = task.catch(() => undefined);
  pendingShutdowns.add(settled);
  void settled.finally(() => {
    pendingShutdowns.delete(settled);
  });
  return settled;
}

async function drainPendingShutdowns(): Promise<void> {
  while (pendingShutdowns.size > 0) {
    await Promise.allSettled([...pendingShutdowns]);
  }
}

function projectConnection() {
  if (quitting) return Promise.reject(new Error('Shinsekai host is quitting.'));
  project ??= startProject(
    backendRoot,
    () => services,
    IS_PRODUCTION_BUNDLE
      ? { defaultProjectRoot: path.join(app.getPath('userData'), 'project') }
      : undefined,
  );
  return project.connection;
}

function stopTunnel(): Promise<void> {
  const closingProxy = tunnelProxy;
  tunnelProxy = undefined;
  const closingForwarder = tunnelForwarder;
  tunnelForwarder = undefined;
  const tasks: Promise<unknown>[] = [];
  if (closingProxy) tasks.push(closingProxy.close().catch(() => undefined));
  if (closingForwarder) tasks.push(closingForwarder.close().catch(() => undefined));
  if (tasks.length === 0) return Promise.resolve();
  return trackShutdown(Promise.allSettled(tasks).then(() => undefined));
}

function stopProject(): Promise<void> {
  const closingProject = project;
  project = undefined;
  if (!closingProject) return Promise.resolve();
  return trackShutdown(closingProject.stop().catch(() => undefined));
}

app.setName('Shinsekai');
if (process.platform === 'win32') {
  app.setAppUserModelId(
    IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`,
  );
}
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'Shinsekai', version: '2.7.0' },
  allowedRendererUrls,
  app,
  menu: {
    buildFromTemplate: (template) =>
      Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
  },
});
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (quitting) return;
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon)
    app.dock?.setIcon(windowIcon);
  const registeredBridge = registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    onSessionInvalidated: () => {
      sessionGeneration += 1;
      services = undefined;
      void stopTunnel();
      void stopProject();
      resetAccountScopedRenderer();
    },
    onSessionReady: (current) => {
      const generation = sessionGeneration;
      services = current;
      if (quitting) return;
      void Promise.resolve()
        .then(() => {
          const activeBridge = bridge;
          if (!activeBridge || quitting || generation !== sessionGeneration) return;
          return startTunnelForActiveSession(activeBridge, generation);
        })
        .catch((error: unknown) => {
          if (quitting || generation !== sessionGeneration) return;
          process.stderr.write(
            `[shinsekai-tunnel] ${error instanceof Error ? error.message : String(error)}\n`,
          );
        });
    },
  });
  bridge = registeredBridge;
  services = registeredBridge.services;
  ipcMain.handle('shinsekai:project', async (event) => {
    if (
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      !isAllowedElectronRendererUrl(event.senderFrame.url, allowedRendererUrls)
    )
      throw Error('Unauthorized renderer');
    const activeBridge = bridge;
    if (!activeBridge || quitting) throw Error('Shinsekai host is closing');
    await activeBridge.prepareSession();
    return projectConnection();
  });
  if (quitting) return;
  await createMainWindow();
  app.on('activate', () => {
    if (!quitting && BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

async function startTunnelForActiveSession(
  activeBridge: RegisteredNimiElectronAppBridge,
  generation: number,
): Promise<void> {
  await stopTunnel();
  if (quitting || generation !== sessionGeneration) return;
  const forwarder = await createTunnelAuthForwarder({
    project: projectConnection,
    routes: SHINSEKAI_TUNNEL_ROUTES,
  });
  if (quitting || generation !== sessionGeneration) {
    await trackShutdown(forwarder.close());
    return;
  }
  tunnelForwarder = forwarder;
  try {
    const proxy = await activeBridge.startLocalAppTunnel({
      baseUrl: forwarder.baseUrl,
      routes: SHINSEKAI_TUNNEL_ROUTES,
      locationPolicy: 'strip',
      onClosed: () => {
        if (tunnelProxy === proxy) tunnelProxy = undefined;
        if (tunnelForwarder === forwarder) {
          tunnelForwarder = undefined;
          void trackShutdown(forwarder.close());
        }
      },
    });
    if (quitting || generation !== sessionGeneration) {
      await trackShutdown(
        Promise.allSettled([proxy.close(), forwarder.close()]).then(() => undefined),
      );
      return;
    }
    tunnelProxy = proxy;
  } catch (error) {
    if (tunnelForwarder === forwarder) tunnelForwarder = undefined;
    await trackShutdown(forwarder.close());
    throw error;
  }
}

app.on('window-all-closed', () => {
  if (
    process.platform !== 'darwin' &&
    !resettingRenderer &&
    BrowserWindow.getAllWindows().length === 0
  )
    app.quit();
});

app.on('before-quit', (event) => {
  if (finishingQuit) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  sessionGeneration += 1;
  services = undefined;
  const activeBridge = bridge;
  bridge = undefined;
  const cleanup = Promise.resolve()
    .then(() => {
      activeBridge?.unregister();
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `[shinsekai-quit] ${error instanceof Error ? error.message : String(error)}\n`,
      );
    })
    .then(async () => {
      await Promise.allSettled([stopTunnel(), stopProject()]);
      await drainPendingShutdowns();
    });
  void cleanup.finally(() => {
    finishingQuit = true;
    app.quit();
  });
});

// A revoked/account-changed scope must not leave renderer timers or queued
// promises alive to use the rebound Host. This does not run on normal renewal.
// Worker and tunnel teardown happen unconditionally in onSessionInvalidated
// even when zero windows are open.
function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || windows.length === 0) return;
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(
        `[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
  } finally {
    resettingRenderer = false;
  }
}

async function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    frame: true,
    width: 1180,
    height: 780,
    minWidth: 360,
    minHeight: 560,
    title: 'Shinsekai',
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chromeHost.bindWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  try {
    await window.loadURL(rendererUrl);
  } catch (error) {
    if (!window.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some(
    (value) => value === flag || value.startsWith(prefix),
  );
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase()) ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== '/' && parsed.pathname !== '') ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
