import { spawn } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCourse, parseOverlay, stringifyCourse, stringifyOverlay } from '@meridian/world-import/browser';
import { defineConfig, type Plugin } from 'vite-plus';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
/**
 * Built worlds (git-ignored): `bun run --filter @meridian/world-import area <area>`.
 * `EDITOR_WORLD_DIR` points elsewhere (the smoke test's generated world).
 */
const WORLD_DIR = process.env.EDITOR_WORLD_DIR ?? join(ROOT, 'data', 'world');
/** The hybrid-map edits, in git: `content/worlds/<area>/edits.json`. */
const EDITS_DIR = join(ROOT, 'content', 'worlds');
/** Race courses, in git: `content/races/<area>/<id>.json`. */
const RACES_DIR = join(ROOT, 'content', 'races');
const AREA = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Next = () => void;

/** Serves `data/world/<area>/...` at `/world/<area>/...` (as the game's dev server does). */
function serveWorld(req: IncomingMessage, res: ServerResponse, next: Next): void {
  const path = req.url?.split('?')[0];
  if (!path?.startsWith('/world/')) return next();
  const file = normalize(join(WORLD_DIR, decodeURIComponent(path.slice('/world/'.length))));
  if (!file.startsWith(normalize(WORLD_DIR)) || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream');
  createReadStream(file).pipe(res);
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      data += chunk;
      if (data.length > 16 * 1024 * 1024) reject(new Error('too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(value));
}

/** Runs the world build for an area (the same script as on the command line). */
function build(area: string): Promise<{ ok: boolean; log: string }> {
  return new Promise((resolve) => {
    const child = spawn('bun', ['run', '--filter', '@meridian/world-import', 'area', area], {
      cwd: ROOT,
      shell: process.platform === 'win32',
    });
    let log = '';
    child.stdout.on('data', (d: Buffer) => (log += d.toString()));
    child.stderr.on('data', (d: Buffer) => (log += d.toString()));
    child.on('close', (code) => resolve({ ok: code === 0, log }));
    child.on('error', (e) => resolve({ ok: false, log: String(e) }));
  });
}

/**
 * The editor's local API, in the dev server only (never in a build):
 * - `GET /api/edits/<area>`: the area's edits file (an empty overlay when there is none);
 * - `PUT /api/edits/<area>`: validates and writes it;
 * - `POST /api/build/<area>`: rebuilds the world with it and returns the overlay report;
 * - `GET /api/races/<area>`: the area's race courses;
 * - `PUT /api/races/<area>/<id>`: validates a course and writes it.
 */
async function api(req: IncomingMessage, res: ServerResponse, next: Next): Promise<void> {
  const race = req.url?.split('?')[0].match(/^\/api\/races\/([^/]+)(?:\/([^/]+))?$/);
  if (race) return races(req, res, race[1], race[2]);
  const m = req.url?.split('?')[0].match(/^\/api\/(edits|build)\/([^/]+)$/);
  if (!m) return next();
  const [, what, area] = m;
  if (!AREA.test(area)) return send(res, 400, { error: 'bad area name' });
  const file = join(EDITS_DIR, area, 'edits.json');
  try {
    if (what === 'edits' && req.method === 'GET') {
      if (!existsSync(file)) return send(res, 200, { schemaVersion: 1, edits: [] });
      return send(res, 200, JSON.parse(await readFile(file, 'utf8')));
    }
    if (what === 'edits' && req.method === 'PUT') {
      const overlay = parseOverlay(JSON.parse(await body(req)));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, stringifyOverlay(overlay));
      return send(res, 200, { ok: true, edits: overlay.edits.length });
    }
    if (what === 'build' && req.method === 'POST') {
      const result = await build(area);
      const manifest = join(WORLD_DIR, area, 'manifest.json');
      const overlay =
        result.ok && existsSync(manifest) ? JSON.parse(await readFile(manifest, 'utf8')).overlay : undefined;
      return send(res, result.ok ? 200 : 500, { ...result, overlay });
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    send(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
}

async function races(req: IncomingMessage, res: ServerResponse, area: string, id?: string): Promise<void> {
  if (!AREA.test(area) || (id !== undefined && !AREA.test(id))) return send(res, 400, { error: 'bad name' });
  const dir = join(RACES_DIR, area);
  try {
    if (req.method === 'GET' && id === undefined) {
      const files = existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith('.json')).sort() : [];
      return send(
        res,
        200,
        await Promise.all(files.map(async (f) => JSON.parse(await readFile(join(dir, f), 'utf8')) as unknown)),
      );
    }
    if (req.method === 'PUT' && id !== undefined) {
      const course = parseCourse(JSON.parse(await body(req)));
      if (course.id !== id || course.world !== area) return send(res, 400, { error: 'id or world does not match' });
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}.json`), stringifyCourse(course));
      return send(res, 200, { ok: true });
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    send(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
}

function editorServer(): Plugin {
  return {
    name: 'meridian-editor-server',
    configureServer: (server) => {
      server.middlewares.use((req, res, next) => void api(req, res, next));
      server.middlewares.use(serveWorld);
    },
    configurePreviewServer: (server) => void server.middlewares.use(serveWorld),
  };
}

export default defineConfig({
  base: process.env.EDITOR_BASE ?? '/',
  build: { target: 'es2023' },
  server: { port: 5191 },
  plugins: [editorServer()],
});
