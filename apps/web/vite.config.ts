import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the page comes from Vite; the API and the state stream are forwarded to the hub's own port.
// Built, the hub serves the page itself, so everything is same-origin and nothing is forwarded.
const HUB = 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': HUB,
      '/ws': { target: HUB, ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    // Three.js is most of what is downloaded and changes only when Three does: keep it in a chunk of its own.
    rolldownOptions: {
      output: {
        advancedChunks: { groups: [{ name: 'three', test: /node_modules[\/]three[\/]/ }] },
      },
    },
  },
});
