import { defineConfig } from 'vite';

const apiPort = process.env.API_PORT || 8917;

export default defineConfig({
  server: {
    proxy: { '/api': `http://localhost:${apiPort}` },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
