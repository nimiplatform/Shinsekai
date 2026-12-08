import { build } from 'esbuild';

await Promise.all([
  build({
    entryPoints: ['src-electron/main.ts'],
    outfile: 'dist-electron/main.js',
    platform: 'node',
    format: 'esm',
    target: 'node24',
    packages: 'external',
    bundle: true,
  }),
  build({
    entryPoints: ['src-electron/preload.cts'],
    outfile: 'dist-electron/preload.cjs',
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    bundle: true,
    external: ['electron'],
  }),
]);
