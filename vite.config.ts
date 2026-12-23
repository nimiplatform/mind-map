/// <reference types="vitest" />
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import vue2 from '@vitejs/plugin-vue2';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(repoRoot, 'web');
const require = createRequire(import.meta.url);
const katexFontsDir = path.join(
  path.dirname(require.resolve('katex/package.json')),
  'dist',
  'fonts',
);

const KATEX_FONT_MIME_TYPES: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function katexLocalFontsPlugin(): Plugin {
  return {
    name: 'nimi-local-katex-fonts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '/').split('?')[0];
        if (!pathname.startsWith('/katex/fonts/')) {
          next();
          return;
        }
        const fileName = path.basename(pathname);
        if (!fileName || pathname !== `/katex/fonts/${fileName}`) {
          next();
          return;
        }
        const filePath = path.join(katexFontsDir, fileName);
        try {
          if (!statSync(filePath).isFile()) {
            next();
            return;
          }
          const ext = path.extname(fileName).toLowerCase();
          res.setHeader(
            'Content-Type',
            KATEX_FONT_MIME_TYPES[ext] || 'application/octet-stream',
          );
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(readFileSync(filePath));
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const entry of readdirSync(katexFontsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        this.emitFile({
          type: 'asset',
          fileName: `katex/fonts/${entry.name}`,
          source: readFileSync(path.join(katexFontsDir, entry.name)),
        });
      }
    },
  };
}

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
      katexLocalFontsPlugin(),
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
