import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite-plus';

/** The repository's git-ignored world data (`bun run --filter @meridian/world-import area <area>`). */
const WORLD_DIR = fileURLToPath(new URL('../../data/world/', import.meta.url));

/**
 * Serves `data/world/<area>/...` at `/world/<area>/...` in the dev and preview servers, so
 * the game loads the full imported world locally without copying it into the app.
 */
function worldData(): Plugin {
  const serve = (url: string | undefined, res: import('node:http').ServerResponse, next: () => void) => {
    const path = url?.split('?')[0];
    if (!path?.startsWith('/world/')) return next();
    const file = normalize(join(WORLD_DIR, decodeURIComponent(path.slice('/world/'.length))));
    if (!file.startsWith(normalize(WORLD_DIR)) || !existsSync(file) || !statSync(file).isFile()) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream');
    createReadStream(file).pipe(res);
  };
  return {
    name: 'meridian-world-data',
    configureServer: (server) => void server.middlewares.use((req, res, next) => serve(req.url, res, next)),
    configurePreviewServer: (server) => void server.middlewares.use((req, res, next) => serve(req.url, res, next)),
  };
}

export default defineConfig({
  // GitHub Pages serves the preview under /<repo>/ (the Pages workflow sets GAME_BASE).
  base: process.env.GAME_BASE ?? '/',
  build: { target: 'es2023' },
  server: { port: 5190 },
  plugins: [worldData()],
});
