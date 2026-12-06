import fs from 'node:fs';
import { defineConfig } from 'vite';
import rootPackage from '../package.json';

const changelogPath = new URL('../CHANGELOG.md', import.meta.url);
const appChangelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(rootPackage.version),
    __APP_CHANGELOG__: JSON.stringify(appChangelog),
  },
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('@excalidraw/excalidraw/dist/prod/chunk-SRAX5OIU') ||
            id.includes('@excalidraw/excalidraw/dist/prod/chunk-ZUYEQ4TG') ||
            id.includes('@excalidraw/excalidraw/dist/prod/chunk-EIO257PC')
          ) {
            return 'excalidraw-subset-runtime';
          }
          return undefined;
        },
      },
    },
  },
});
