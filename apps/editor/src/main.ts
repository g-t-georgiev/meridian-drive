/**
 * Meridian Drive's world editor (v0).
 *
 * - `?world=<area>` edits `/world/<area>/` (default `hollywood`).
 * - Map: drag to pan, wheel to zoom. Zoomed out it draws the overview pyramid, zoomed in the
 *   full tiles; only what's on screen is loaded.
 * - Select (S): click a road to select it; drag its handles, double-click the road to add one,
 *   right-click or Delete to remove one; edit its height in the profile view below.
 * - Land cover (L), Add building (B), Delete building (X): see the side panel.
 * - Ctrl+Z / Ctrl+Y undo and redo. Save writes `content/worlds/<area>/edits.json` (dev
 *   server), or downloads it; Rebuild runs the world build with the edits.
 */
import {
  LAND_COVERS,
  parseOverlay,
  stringifyOverlay,
  type LandCover,
  type OverlayReport,
} from '@meridian/world-import/browser';
import { EditStore } from './edits.ts';
import { pointInPolygon } from './geometry.ts';
import { MapRenderer } from './map-renderer.ts';
import { ProfileView } from './profile.ts';
import { centrelineOf, EditorSession } from './session.ts';
import { MapView } from './view.ts';
import { httpFetcher, WorldStore } from './world-store.ts';

type P2 = [number, number];
type Tool = 'select' | 'landcover' | 'addBuilding' | 'deleteBuilding';

declare global {
  interface Window {
    __editor?: { session: EditorSession; store: WorldStore; view: MapView; redraw: () => void };
  }
}

const params = new URLSearchParams(location.search);
const area = params.get('world') ?? 'hollywood';
const base = new URL(`world/${encodeURIComponent(area)}/`, new URL(import.meta.env.BASE_URL, location.href)).href;
const api = new URL(`api/`, new URL(import.meta.env.BASE_URL, location.href)).href;
const gameUrl = import.meta.env.VITE_GAME_URL || 'http://localhost:5190/';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#map');
const status = $<HTMLDivElement>('#status');

async function loadEdits(): Promise<{ store: EditStore; canSave: boolean }> {
  try {
    const res = await fetch(`${api}edits/${encodeURIComponent(area)}`);
    if (res.ok) return { store: new EditStore(parseOverlay(await res.json())), canSave: true };
  } catch {
    // No editor API (a static build): start empty, save by download.
  }
  return { store: new EditStore(), canSave: false };
}

async function main(): Promise<void> {
  status.textContent = 'Loading world…';
  const [world, { store: edits, canSave }] = await Promise.all([WorldStore.load(httpFetcher(base)), loadEdits()]);
  const session = new EditorSession(world.graph, edits);
  edits.dirty = false;
  const view = new MapView();
  const renderer = new MapRenderer(canvas);
  const profile = new ProfileView($<HTMLCanvasElement>('#profile'));

  let tool: Tool = 'select';
  let hoverRoad: string | undefined;
  let drawing: P2[] = [];
  let dragHandle = -1;
  let panning: { x: number; y: number } | undefined;
  let frame = 0;
  let report: OverlayReport | undefined;

  const resize = () => {
    const dpr = window.devicePixelRatio || 1;
    [view.width, view.height] = [canvas.clientWidth, canvas.clientHeight];
    [canvas.width, canvas.height] = [Math.round(view.width * dpr), Math.round(view.height * dpr)];
    redraw();
  };
  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const pieces = world.piecesFor(view.bounds(), view.mpp);
      const sel = session.selected;
      renderer.draw(view, pieces, world, {
        preview: edits.preview(),
        selected: sel ? { road: sel, points: session.centreline(), handles: session.handles() } : undefined,
        hoverRoad,
        drawing: drawing.length ? { points: drawing, colour: tool === 'landcover' ? '#7bd88f' : '#d8b27b' } : undefined,
        clashes: session.clashes.map((c): P2 => [c.at[0], c.at[2]]),
      });
      const level = world.levelFor(view.mpp);
      status.textContent =
        `${world.manifest.name} · ${level === 0 ? 'full detail' : `overview level ${level}`} · ` +
        `${view.mpp < 1 ? view.mpp.toFixed(2) : view.mpp.toFixed(1)} m/px · ${pieces.length} pieces drawn, ${world.cached} cached` +
        (edits.dirty ? ' · unsaved edits' : '');
    });
  };
  world.onLoad = redraw;
  edits.onChange(() => {
    renderPanels();
    profile.show(session.profile());
    redraw();
  });
  profile.onChange = (control) => session.setProfile(control);
  window.__editor = { session, store: world, view, redraw };

  // ---- Map interaction ----
  const worldAt = (e: MouseEvent): P2 => {
    const r = canvas.getBoundingClientRect();
    return view.toWorld(e.clientX - r.left, e.clientY - r.top);
  };
  const handleAt = (e: MouseEvent): number => {
    const r = canvas.getBoundingClientRect();
    const [px, py] = [e.clientX - r.left, e.clientY - r.top];
    return session.handles().findIndex((h) => {
      const [sx, sy] = view.toScreen(h[0], h[1]);
      return Math.hypot(sx - px, sy - py) < 9;
    });
  };
  const buildingAt = (p: P2): string | undefined => {
    const r = { minX: p[0] - 1, minZ: p[1] - 1, maxX: p[0] + 1, maxZ: p[1] + 1 };
    const preview = edits.preview();
    for (const t of world.loadedTiles(r))
      for (const b of t.buildings)
        if (!preview.hidesBuilding(b.id, b.outline) && pointInPolygon(p, b.outline)) return b.id;
    return undefined;
  };

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    view.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    redraw();
  });
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = worldAt(e);
    if (e.button === 2) return;
    if (tool === 'select') {
      const h = session.selected ? handleAt(e) : -1;
      if (h > 0 && h < session.handles().length - 1) {
        dragHandle = h;
        return;
      }
      panning = { x: e.clientX, y: e.clientY };
      return;
    }
    if (tool === 'landcover' || tool === 'addBuilding') {
      if (e.detail >= 2) finishPolygon();
      else drawing = [...drawing, p];
      redraw();
      return;
    }
    if (tool === 'deleteBuilding') {
      const id = buildingAt(p);
      if (id) edits.add({ op: 'removeBuilding', id: edits.nextId('remove'), target: id });
      else if (view.mpp > 1) flash('Zoom in to full detail to pick buildings.');
      return;
    }
  });
  let moved = false;
  canvas.addEventListener('pointermove', (e) => {
    if (dragHandle > 0) {
      // Drag without committing every move: preview on the session's selected curve only.
      const h = session.handles();
      h[dragHandle] = worldAt(e);
      renderer.draw(view, world.piecesFor(view.bounds(), view.mpp), world, {
        preview: edits.preview(),
        selected: { road: session.selected!, points: centrelineOf(h), handles: h },
        clashes: [],
      });
      moved = true;
      return;
    }
    if (panning) {
      view.pan(e.clientX - panning.x, e.clientY - panning.y);
      panning = { x: e.clientX, y: e.clientY };
      moved = true;
      redraw();
      return;
    }
    if (tool === 'select') {
      const id = renderer.roadAt(view, worldAt(e));
      if (id !== hoverRoad) {
        hoverRoad = id;
        redraw();
      }
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (dragHandle > 0) {
      session.moveHandle(dragHandle, worldAt(e));
      dragHandle = -1;
      moved = false;
      return;
    }
    if (panning && !moved && tool === 'select') {
      session.selected = renderer.roadAt(view, worldAt(e));
      renderPanels();
      profile.show(session.profile());
      redraw();
    }
    panning = undefined;
    moved = false;
  });
  canvas.addEventListener('dblclick', (e) => {
    if (tool === 'select' && session.selected && renderer.roadAt(view, worldAt(e)) === session.selected) {
      session.insertHandle(worldAt(e));
    }
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const h = handleAt(e);
    if (h > 0) session.deleteHandle(h);
  });
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) edits.redo();
      else edits.undo();
    } else if (ctrl && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      edits.redo();
    } else if (ctrl && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    } else if (e.key === 'Escape') {
      drawing = [];
      session.selected = undefined;
      renderPanels();
      profile.show(undefined);
      redraw();
    } else if (e.key === 'Enter') finishPolygon();
    else if (!ctrl && e.key === 's') setTool('select');
    else if (!ctrl && e.key === 'l') setTool('landcover');
    else if (!ctrl && e.key === 'b') setTool('addBuilding');
    else if (!ctrl && e.key === 'x') setTool('deleteBuilding');
  });

  function finishPolygon(): void {
    if (drawing.length < 3) return;
    if (tool === 'landcover') {
      const kind = $<HTMLSelectElement>('#cover-kind').value as LandCover;
      const clearBuildings = $<HTMLInputElement>('#cover-clear').checked;
      edits.add({
        op: 'landcover',
        id: edits.nextId(kind),
        kind,
        outline: drawing.map(round),
        clear: { buildings: clearBuildings, areas: true },
      });
    } else if (tool === 'addBuilding') {
      const height = Number($<HTMLInputElement>('#building-height').value) || 8;
      edits.add({ op: 'addBuilding', id: edits.nextId('building'), kind: 'yes', height, outline: drawing.map(round) });
    }
    drawing = [];
    redraw();
  }

  function setTool(t: Tool): void {
    tool = t;
    drawing = [];
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]'))
      b.classList.toggle('on', b.dataset.tool === t);
    $<HTMLDivElement>('#tool-help').textContent = {
      select:
        'Click a road to select it. Drag its white handles to reshape it; double-click the road to add a handle, right-click a handle to remove it. Edit heights in the profile below.',
      landcover: 'Click to place the corners of an area, double-click or Enter to finish.',
      addBuilding: 'Click to place the corners of a footprint, double-click or Enter to finish.',
      deleteBuilding: 'Click a building to remove it (zoom in to full detail first).',
    }[t];
    redraw();
  }

  // ---- Panels ----
  const coverKind = $<HTMLSelectElement>('#cover-kind');
  coverKind.replaceChildren(
    ...LAND_COVERS.map((k) => {
      const o = document.createElement('option');
      o.value = o.textContent = k;
      return o;
    }),
  );
  coverKind.value = 'cornfield';
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]'))
    b.addEventListener('click', () => setTool(b.dataset.tool as Tool));
  $<HTMLButtonElement>('#undo').addEventListener('click', () => edits.undo());
  $<HTMLButtonElement>('#redo').addEventListener('click', () => edits.redo());
  $<HTMLButtonElement>('#save').addEventListener('click', () => void save());
  $<HTMLButtonElement>('#rebuild').addEventListener('click', () => void rebuild());
  $<HTMLButtonElement>('#drive').addEventListener('click', () => {
    const line = session.centreline();
    const [x, z] = line.length ? line[Math.floor(line.length / 2)] : [view.cx, view.cz];
    window.open(`${gameUrl}?world=${encodeURIComponent(area)}&at=${x.toFixed(1)},${z.toFixed(1)}`, '_blank');
  });
  $<HTMLButtonElement>('#fit').addEventListener('click', () => {
    view.fit(world.manifest.bounds);
    redraw();
  });
  if (!canSave) {
    $<HTMLButtonElement>('#save').textContent = 'Download edits';
    $<HTMLButtonElement>('#rebuild').disabled = true;
  }

  function renderPanels(): void {
    const sel = session.selected ? session.edge(session.selected) : undefined;
    const info = $<HTMLDivElement>('#road');
    if (!sel) info.textContent = 'No road selected.';
    else {
      const edit = edits.roadEdit(sel.id);
      info.replaceChildren(
        line(`<b>${sel.name ?? sel.id}</b>`),
        line(
          `${sel.id} · ${sel.roadClass} · ${sel.lanesForward}+${sel.lanesBackward} lanes${sel.bridge ? ' · bridge' : ''}${sel.layer ? ` · layer ${sel.layer}` : ''}`,
        ),
        line(
          edit
            ? `edited (${edit.id}): ${session.handles().length} handles, ${edit.curve?.profile?.length ?? 0} height points`
            : 'not edited',
        ),
      );
      if (edit) {
        const reset = document.createElement('button');
        reset.textContent = 'Reset to OSM';
        reset.addEventListener('click', () => edits.remove(edit.id));
        info.append(reset);
      }
    }
    const list = $<HTMLOListElement>('#edits');
    list.replaceChildren(
      ...edits.list.map((e) => {
        const li = document.createElement('li');
        const what = 'target' in e ? `${e.op} ${e.target}` : 'kind' in e ? `${e.op} ${e.kind}` : e.op;
        li.textContent = `${e.id}: ${what} `;
        const x = document.createElement('button');
        x.textContent = '×';
        x.title = 'Remove this edit';
        x.addEventListener('click', () => edits.remove(e.id));
        li.append(x);
        if (report?.orphaned.some((o) => o.edit === e.id)) li.classList.add('orphan');
        return li;
      }),
    );
    const clashes = $<HTMLOListElement>('#clashes');
    clashes.replaceChildren(
      ...session.clashes.map((c) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = '#';
        a.textContent = `${c.upper} over ${c.lower}: ${c.headroom.toFixed(1)} m`;
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          [view.cx, view.cz, view.mpp] = [c.at[0], c.at[2], 0.6];
          session.selected = c.upper;
          renderPanels();
          profile.show(session.profile());
          redraw();
        });
        li.append(a);
        return li;
      }),
    );
    $<HTMLElement>('#clash-count').textContent = String(session.clashes.length);
    const rep = $<HTMLDivElement>('#report');
    rep.textContent = report
      ? `Last build: ${report.applied.length}/${report.edits} applied` +
        (report.orphaned.length ? ` · ${report.orphaned.length} orphaned` : '') +
        (report.invalid.length ? ` · ${report.invalid.length} invalid` : '') +
        (report.warnings.length ? ` · ${report.warnings.map((w) => w.reason).join('; ')}` : '')
      : '';
  }
  function line(html: string): HTMLDivElement {
    const d = document.createElement('div');
    d.innerHTML = html;
    return d;
  }

  async function save(): Promise<void> {
    const body = stringifyOverlay(edits.toOverlay());
    if (canSave) {
      const res = await fetch(`${api}edits/${encodeURIComponent(area)}`, { method: 'PUT', body });
      if (!res.ok) return flash(`Save failed: ${await res.text()}`);
      edits.dirty = false;
      flash(`Saved content/worlds/${area}/edits.json`);
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      a.download = 'edits.json';
      a.click();
      edits.dirty = false;
    }
    redraw();
  }

  async function rebuild(): Promise<void> {
    if (edits.dirty) await save();
    flash('Rebuilding the world…');
    const res = await fetch(`${api}build/${encodeURIComponent(area)}`, { method: 'POST' });
    const out = (await res.json()) as { ok: boolean; log: string; overlay?: OverlayReport };
    report = out.overlay;
    flash(out.ok ? 'World rebuilt. Reload to see the built result.' : `Build failed: ${out.log.slice(-300)}`);
    renderPanels();
  }

  let flashTimer = 0;
  function flash(text: string): void {
    const el = $<HTMLDivElement>('#flash');
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => (el.style.opacity = '0'), 4000);
  }

  window.addEventListener('resize', resize);
  window.addEventListener('beforeunload', (e) => {
    if (edits.dirty) e.preventDefault();
  });
  resize();
  view.fit(world.manifest.bounds);
  setTool('select');
  renderPanels();
  profile.show(undefined);
  redraw();
}

const round = (p: P2): P2 => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];

main().catch((e: unknown) => {
  status.textContent = `Can't open the editor: ${e instanceof Error ? e.message : String(e)}`;
  console.error(e);
});
