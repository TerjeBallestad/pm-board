import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) },
  },
  server: {
    port: 5174,
    // PM_API points the dev server at another API, such as the live one, for a look on real data.
    // The proxy only reads from another API: anything but GET gets a 404 and never leaves this Mac.
    proxy: {
      '/api': {
        target: process.env.PM_API ?? 'http://localhost:5055',
        changeOrigin: true,
        bypass: (req) => (process.env.PM_API && req.method !== 'GET' ? false : undefined),
      },
    },
    fs: { allow: ['..'] },
  },
  build: { target: 'es2022' },
});
