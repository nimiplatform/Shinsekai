import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

const WORKER_STOP_TIMEOUT_MS = 1500;
const WORKER_KILL_GRACE_MS = 500;

/**
 * @typedef {{ url: string; token: string }} ProjectConnection
 * @typedef {{ connection: Promise<ProjectConnection>; stop: () => Promise<void> }} ProjectHandle
 */

/**
 * @param {string} root
 * @returns {string}
 */
export function resolveProjectPythonExecutable(root) {
  if (process.env.SHINSEKAI_PYTHON) return process.env.SHINSEKAI_PYTHON;
  const bundled = path.join(
    root,
    'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3',
  );
  if (existsSync(bundled)) return bundled;
  return path.join(
    root,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
}

/**
 * @param {string} root
 * @param {() => { ai: { scenario: { execute: Function } } } | undefined} getServices
 * @param {{ defaultProjectRoot?: string }} [options]
 * @returns {ProjectHandle}
 */
export function startProject(root, getServices, options) {
  const executable = resolveProjectPythonExecutable(root);
  /** @type {Record<string, string>} */
  const env = {
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
    PYTHONNOUSERSITE: '1',
  };
  for (const key of [
    'SystemRoot',
    'PATH',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TMP',
    'TEMP',
    'SHINSEKAI_PROJECT_ROOT',
    'EASYAI_PROJECT_ROOT',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (!env.SHINSEKAI_PROJECT_ROOT && !env.EASYAI_PROJECT_ROOT && options?.defaultProjectRoot) {
    env.SHINSEKAI_PROJECT_ROOT = options.defaultProjectRoot;
  }
  const child = spawn(
    executable,
    ['-m', 'frontend_bridge_core.nimi_desktop', String(process.pid)],
    { cwd: root, windowsHide: true, env, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: child.stdout });
  const controller = new AbortController();
  /** @type {(value: ProjectConnection) => void} */
  let ready;
  /** @type {(reason: Error) => void} */
  let fail;
  /** @type {Promise<ProjectConnection>} */
  const connection = new Promise((resolve, reject) => {
    ready = resolve;
    fail = reject;
  });
  connection.catch(() => undefined);
  let exited = false;
  const exitPromise = new Promise((resolve) => {
    const finish = () => {
      exited = true;
      lines.close();
      resolve(undefined);
    };
    child.once('exit', finish);
    child.once('error', finish);
  });
  child.once('error', fail);
  child.stdin.on('error', () => controller.abort());
  child.once('exit', (code) => {
    controller.abort();
    fail(new Error('Shinsekai project worker exited (' + code + ')'));
  });
  lines.on('line', async (line) => {
    let result;
    try {
      const request = JSON.parse(line);
      if (request.op === 'ready') {
        if (
          !Number.isInteger(request.port) ||
          request.port < 1 ||
          request.port > 65535 ||
          !request.token
        )
          throw Error('Invalid project connection');
        ready({ url: 'http://127.0.0.1:' + request.port, token: request.token });
        return;
      }
      if (request.op !== 'text') throw Error('Unsupported Shinsekai operation');
      const messages = request.messages.map((/** @type {{ role: string; content: unknown }} */ m) => {
        if (!['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')
          throw Error('Invalid story text');
        return { role: m.role, text: m.content };
      });
      const activeServices = getServices();
      if (!activeServices) throw Error('Shinsekai runtime session is unavailable');
      const response = await activeServices.ai.scenario.execute(
        { type: 'text-generate', messages },
        { signal: controller.signal, selection: { slotId: 'main' } },
      );
      const output = response.output;
      if (output.type !== 'text-generate' || output.finishReason !== 'stop')
        throw Error('Incomplete story text: ' + output.finishReason);
      const answer = output.items
        .filter((/** @type {{ type: string }} */ item) => item.type === 'text')
        .map((/** @type {{ text: string }} */ item) => item.text)
        .join('');
      if (!answer.trim()) throw Error('Runtime returned no story text');
      result = { text: answer };
    } catch (err) {
      result = { error: err instanceof Error ? err.message : String(err) };
    }
    if (!controller.signal.aborted && !child.stdin.destroyed)
      child.stdin.write(JSON.stringify(result) + '\n', 'utf8');
  });

  /** @type {Promise<void> | undefined} */
  let stopPromise;

  /** @param {number} timeoutMs */
  function waitForExit(timeoutMs) {
    if (exited || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let done = false;
      /** @param {boolean} didExit */
      const finish = (didExit) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(didExit);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      void exitPromise.then(() => finish(true));
    });
  }

  return {
    connection,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        controller.abort();
        lines.close();
        if (!child.stdin.destroyed) {
          child.stdin.end();
        }
        if (await waitForExit(WORKER_STOP_TIMEOUT_MS)) return;
        try {
          child.kill();
        } catch {
          return;
        }
        await waitForExit(WORKER_KILL_GRACE_MS);
      })();
      return stopPromise;
    },
  };
}
