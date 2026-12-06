import { defineConfig } from 'vite';
import rootPackage from '../package.json';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(rootPackage.version),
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
