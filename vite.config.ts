/// <reference types="vitest" />
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue2 from '@vitejs/plugin-vue2';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(repoRoot, 'web');

export default defineConfig(({ mode }) => {
  const isWebCarrier =
    mode === 'web' || mode === 'web-release' || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(repoRoot, isWebCarrier ? 'dist-web' : 'dist/renderer');

  return {
    root: webRoot,
    base: './',
    cacheDir: path.resolve(repoRoot, '.vite'),

    define: {
      'import.meta.env.VITE_NIMI_MODE': JSON.stringify('1'),
    },

    resolve: {
      alias: {
        '@': path.resolve(webRoot, 'src'),
        'simple-mind-map': path.resolve(repoRoot, 'simple-mind-map'),
      },
    },

    css: {
      preprocessorOptions: {
        less: {
          math: 'always',
          javascriptEnabled: true,
        },
      },
    },

    server: {
      host: '127.0.0.1',
      port: 4417,
      strictPort: true,
    },

    preview: {
      host: '127.0.0.1',
      port: 4417,
    },

    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebCarrier ? { env: { NIMI_APP_CARRIER: 'web' } } : {}),
      }),
      vue2(),
    ],

    build: {
      outDir,
      emptyOutDir: true,
      reportCompressedSize: true,
      commonjsOptions: {
        transformMixedEsModules: true,
      },
    },

    test: {
      root: repoRoot,
      watch: false,
      globals: true,
      environment: 'jsdom',
      include: ['web/src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts}'],
    },
  };
});
