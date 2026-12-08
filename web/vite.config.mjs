import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = fileURLToPath(new URL('./', import.meta.url));
const modules = fileURLToPath(new URL('../node_modules/', import.meta.url));
const outDir = path.resolve(root, 'dist-web');

export default defineConfig(({ mode }) => {
  const isRelease = mode === 'web-release';
  return {
    root: web,
    plugins: [
      nimiAppVitePlugin({
        root,
        credentialMode: 'same-origin-cookie',
        env: { ...loadEnv(mode, root, ''), ...process.env },
        release: isRelease,
      }),
      react(),
    ],
    publicDir: false,
    envDir: false,
    server: { fs: { strict: true, allow: [web, modules] } },
    build: {
      outDir,
      emptyOutDir: true,
    },
  };
});
