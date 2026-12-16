import { defineConfig } from 'vite-plus';

export default defineConfig({
  build: { target: 'es2023' },
  server: { port: 5180 },
});
