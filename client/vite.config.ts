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
    proxy: { '/api': { target: process.env.PM_API ?? 'http://localhost:5055', changeOrigin: true } },
    fs: { allow: ['..'] },
  },
  build: { target: 'es2022' },
});
