import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const apiPort = process.env.API_PORT || 8917;

export default defineConfig({
  // relative URLs: the build works from any sub-path (production: https://games.foxfactory.pl/neurophase/)
  base: './',
  server: {
    proxy: { '/api': `http://localhost:${apiPort}` },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        // hidden dev reference page, not linked from the game: /library.html
        library: resolve(import.meta.dirname, 'library.html'),
      },
    },
  },
});
