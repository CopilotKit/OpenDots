import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { darkTheme } from './src/build/dark-theme';
export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [darkTheme()] } },
  build: { outDir: 'dist/client' },
  server: {
    strictPort: true,
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:4310' },
  },
  // Tests spawn child Node/tsx processes and run in parallel workers. On a loaded
  // machine the default 5s budget is exceeded, so give every test more room.
  test: { testTimeout: 30_000 },
});
