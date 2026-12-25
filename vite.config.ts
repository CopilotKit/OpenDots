import { fileURLToPath } from 'node:url';
import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import { darkTheme } from './src/build/dark-theme';

// A2UI 0.15 inspects ZodEffects and other v3 schema internals. Keep its
// browser schemas on the compatibility export shipped with the patched Zod.
const a2uiSchemas = [
  '@a2ui/web_core',
  '@copilotkit/a2ui-renderer',
  '@copilotkit/core/dist/generative-ui',
  '@copilotkit/shared/dist/generative-ui',
];
const a2uiZod = {
  name: 'a2ui-zod-compat',
  enforce: 'pre' as const,
  resolveId(id: string, importer?: string) {
    if (id !== 'zod' || !importer) return;
    const path = normalizePath(importer);
    if (a2uiSchemas.some((name) => path.includes(`/node_modules/${name}/`))) {
      return fileURLToPath(import.meta.resolve('zod/v3'));
    }
  },
};

export default defineConfig({
  plugins: [a2uiZod, react()],
  optimizeDeps: { rolldownOptions: { plugins: [a2uiZod] } },
  css: { postcss: { plugins: [darkTheme()] } },
  build: { outDir: 'dist/client' },
  server: {
    strictPort: true,
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:4310' },
  },
});
