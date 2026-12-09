import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// AGENTBRIDGE_PORT lets the dev server point at a mock while the real server occupies 4317.
const api = `127.0.0.1:${process.env.AGENTBRIDGE_PORT ?? 4317}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': `http://${api}`,
      '/ws': { target: `ws://${api}`, ws: true },
    },
  },
  // Local-only app: one bundle with xterm is fine, no need to split.
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1000 },
});
