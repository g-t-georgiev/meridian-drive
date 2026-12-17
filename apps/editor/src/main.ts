/**
 * Meridian Drive's world editor: the world in 3D, drawn with the game's renderer and the
 * game's own meshes, from the whole map down to street level.
 *
 * - `?world=<area>` edits `/world/<area>/` (default `hollywood`).
 * - `?offscreen` renders into an offscreen texture instead of the canvas (headless browsers
 *   can't present WebGPU canvases; the CI smoke test).
 * - Camera: left-drag pans, right-drag (or Alt+drag) orbits and tilts, the wheel zooms to
 *   the cursor. Home frames the whole map.
 * - Select (S): click a road. Drag a handle's marker over the ground; drag its stem (or
 *   Shift+drag) to raise or lower the road there. Double-click the road to add a handle,
 *   right-click a handle to remove it. The profile under the view edits the height precisely.
 * - Whole run (R, or the button by the selected road): the profile edits one height profile
 *   across the road's run (its continuation through junctions). A clash's Fix button
 *   proposes such a profile, lifting the approaches so the deck clears.
 * - Split road (C): click a road to split it there. Junction (J): click where roads cross
 *   to join them with a junction. Both take effect at the next rebuild.
 * - Race: pick or make a course in the side panel. Gates (G): click on a road to add a gate
 *   after the selected one (along the road), drag one to move it, Delete removes it, [ and ]
 *   turn it, F reverses it, + and - widen it. Start (T): click where the car waits. Save
 *   course writes `content/races/<area>/<id>.json`; Race here opens the game on it.
 * - Land cover (L) / Add building (B): click corners on the ground, double-click or Enter to
 *   finish. Delete building (X): click one.
 * - Ctrl+Z / Ctrl+Y undo and redo; Ctrl+S saves `content/worlds/<area>/edits.json`.
 */
import {
  initWebGpu,
  loadGltf,
  Renderer,
  WebGpuUnavailableError,
  worldMatrices,
  type DrawItem,
  type Vec3,
} from '@meridian/render';
import {
  CLEARANCE,
  LAND_COVERS,
  parseCourse,
  parseOverlay,
  roadWidth,
  splitPieces,
  stringifyCourse,
  stringifyOverlay,
  type Course,
  type EarthworksMode,
  type Gate,
  type GateKind,
  type TrafficLevel,
  type LandCover,
  type OverlayEdit,
  type OverlayReport,
} from '@meridian/world-import/browser';
import { EditorCamera } from './camera.ts';
import { editBounds } from './edited-tile.ts';
import { EditStore } from './edits.ts';
import { gizmoGlb, MARKER_LIFT, type GizmoState } from './gizmos.ts';
import { pickBuilding, rayGround, RoadIndex } from './picking.ts';
import { ProfileView } from './profile.ts';
import { CourseStore } from './races.ts';
import { WorldScene } from './scene.ts';
import { centrelineOf, EditorSession } from './session.ts';
import { httpFetcher, WorldStore } from './world-store.ts';

type P2 = [number, number];
type Tool =
  | 'select'
  | 'split'
  | 'junction'
  | 'gate'
  | 'start'
  | 'route'
  | 'landcover'
  | 'addBuilding'
  | 'deleteBuilding';

declare global {
  interface Window {
    __editor?: { session: EditorSession; store: WorldStore; scene: WorldScene; camera: EditorCamera; frames: number };
    __races?: CourseStore;
    __error?: string;
  }
}

const params = new URLSearchParams(location.search);
const area = params.get('world') ?? 'hollywood';
const appBase = new URL(import.meta.env.BASE_URL, location.href);
const base = new URL(`world/${encodeURIComponent(area)}/`, appBase).href;
const api = new URL('api/', appBase).href;
const gameUrl = import.meta.env.VITE_GAME_URL || 'http://localhost:5190/';

const round1 = (v: number) => Math.round(v * 10) / 10;
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#view');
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

/** The points an edit touches, for rebuilding the tiles under it (none: unknown extent). */
function editPoints(e: OverlayEdit, session: EditorSession): number[][] {
  switch (e.op) {
    case 'landcover':
    case 'addBuilding':
      return e.outline;
    case 'editRoad':
    case 'removeRoad': {
      const old = session.edge(e.target)?.points.map((p) => [p[0], p[2]]) ?? [];
      const plan = e.op === 'editRoad' ? (e.curve?.plan ?? []) : [];
      return [...old, ...plan];
    }
    case 'editRun':
      return e.roads.flatMap((id) => session.centreline(id));
    case 'splitRoad':
      return [e.at];
    case 'addJunction':
      return [e.pos];
    default:
      return [];
  }
}

/** This area's race courses (none without the editor's API: a static build). */
async function loadCourses(): Promise<Course[]> {
  try {
    const res = await fetch(`${api}races/${encodeURIComponent(area)}`);
    if (!res.ok) return [];
    return ((await res.json()) as unknown[]).flatMap((json) => {
      try {
        return [parseCourse(json)];
      } catch (e) {
        console.warn('Skipping a course:', e);
        return [];
      }
    });
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  status.textContent = 'Loading world…';
  const [store, { store: edits, canSave }, gpu, courses] = await Promise.all([
    WorldStore.load(httpFetcher(base)),
    loadEdits(),
    initWebGpu(canvas),
    loadCourses(),
  ]);
  const renderer = new Renderer(gpu.device, gpu.format, { sampleCount: 4 });
  const session = new EditorSession(store.graph, edits);
  const races = new CourseStore(
    area,
    courses,
    (x, z) => session.roadAt(x, z),
    () => session.network,
  );
  window.__races = races;
  edits.dirty = false;
  let version = 0;
  const scene = new WorldScene(store, renderer, {
    preview: edits.preview(),
    edited: session.edited,
    network: session.network,
    version,
  });
  const camera = new EditorCamera();
  const profile = new ProfileView($<HTMLCanvasElement>('#profile'));
  let roads = new RoadIndex(
    session.network,
    store.graph.edges.map((e) => e.id),
  );
  window.__editor = { session, store, scene, camera, frames: 0 };

  let tool: Tool = 'select';
  let hoverRoad: string | undefined;
  let hoverBuilding: { outline: P2[]; base: number; height: number; id: string } | undefined;
  let drawing: P2[] = [];
  let drag: { handle: number; vertical: boolean; startY: number; startScreenY: number; to: Vec3 } | undefined;
  /** A race stop being dragged (gate index, or -1 for the start) and where it is now. */
  let stopDrag: { i: number; to?: P2 } | undefined;
  let gesture: { button: number; x: number; y: number; moved: boolean; alt: boolean } | undefined;
  let report: OverlayReport | undefined;
  let gizmoItem: DrawItem | undefined;
  let gizmoDirty = true;
  let gizmoBuilding = false;
  let needsFrame = true;
  const redraw = () => (needsFrame = true);

  const ground = (x: number, z: number) => {
    const h = scene.heightAt(x, z);
    return Number.isNaN(h) ? 0 : h;
  };
  scene.onChange = () => {
    gizmoDirty = true;
    redraw();
  };

  // ---- Edits → scene ----
  let lastEdits = new Map(edits.list.map((e) => [e.id, JSON.stringify(e)]));
  edits.onChange(() => {
    const now = new Map(edits.list.map((e) => [e.id, JSON.stringify(e)]));
    const touched: OverlayEdit[] = edits.list.filter((e) => lastEdits.get(e.id) !== now.get(e.id));
    for (const [id, json] of lastEdits) if (!now.has(id) || now.get(id) !== json) touched.push(JSON.parse(json));
    lastEdits = now;
    version++;
    scene.edits = { preview: edits.preview(), edited: session.edited, network: session.network, version };
    roads = new RoadIndex(
      session.network,
      store.graph.edges.map((e) => e.id),
    );
    for (const e of touched) {
      const pts = editPoints(e, session);
      if (pts.length) scene.invalidate(...editBounds(pts));
      else {
        // An id with no shape here (a removed building): the loaded tiles around the view.
        const r = 2000;
        scene.invalidate(camera.target[0] - r, camera.target[2] - r, camera.target[0] + r, camera.target[2] + r);
      }
    }
    renderPanels();
    profile.show(session.profile());
    gizmoDirty = true;
    redraw();
  });
  profile.onChange = (control) => session.setProfile(control);

  // ---- Gizmos ----
  async function rebuildGizmos(): Promise<void> {
    gizmoDirty = false;
    gizmoBuilding = true;
    try {
      const sel = session.selected ? session.network.edge(session.selected) : undefined;
      const handles = session.handles3d();
      if (drag) handles[drag.handle] = drag.to;
      const selPoints: Vec3[] | undefined = sel
        ? drag
          ? centrelineOf(handles.map((h): P2 => [h[0], h[2]])).map((p): Vec3 => [p[0], ground(p[0], p[1]), p[1]])
          : sel.points.map((p): Vec3 => [p[0], p[1], p[2]])
        : undefined;
      const hover = hoverRoad && hoverRoad !== session.selected ? session.network.edge(hoverRoad) : undefined;
      const preview = edits.preview();
      const state: GizmoState = {
        mpp: camera.metresPerPixel(),
        ground,
        selected:
          sel && selPoints
            ? { points: selPoints, halfWidth: roadWidth(sel) / 2, handles, activeHandle: drag?.handle }
            : undefined,
        hover: hover
          ? { points: hover.points.map((p): Vec3 => [p[0], p[1], p[2]]), halfWidth: roadWidth(hover) / 2 }
          : undefined,
        run: (session.run ?? []).flatMap((step) => {
          const e = step.id === session.selected ? undefined : session.network.edge(step.id);
          return e ? [{ points: e.points.map((p): Vec3 => [p[0], p[1], p[2]]), halfWidth: roadWidth(e) / 2 }] : [];
        }),
        junctions: preview.junctions.map(([x, z]): Vec3 => [x, ground(x, z), z]),
        race: raceGizmo(),
        clashes: session.clashes.map((c) => {
          const e = session.network.edge(c.upper);
          const deck = e?.points
            .filter((p) => Math.hypot(p[0] - c.at[0], p[2] - c.at[2]) < 25)
            .map((p): Vec3 => [p[0], p[1], p[2]]);
          return { at: c.at as Vec3, headroom: c.headroom, deck, halfWidth: e ? roadWidth(e) / 2 : 4 };
        }),
        outlines: [
          ...preview.landcover.map((l) => ({ points: l.outline, closed: true, colour: 'cover' as const })),
          ...preview.buildings.map((b) => ({ points: b.outline, closed: true, colour: 'building' as const })),
          ...(drawing.length ? [{ points: drawing, closed: drawing.length > 2, colour: 'draft' as const }] : []),
        ],
        building: tool === 'deleteBuilding' ? hoverBuilding : undefined,
      };
      const glb = gizmoGlb(state);
      const old = gizmoItem;
      if (glb) {
        const asset = await loadGltf(glb);
        gizmoItem = { model: await renderer.createModel(asset), matrices: worldMatrices(asset), inProbes: false };
      } else gizmoItem = undefined;
      old?.model.destroy();
    } finally {
      gizmoBuilding = false;
      redraw();
    }
  }

  // ---- Frame loop ----
  const offscreen = params.has('offscreen');
  let target: GPUTexture | undefined;
  const offscreenTarget = () => {
    const [w, h] = [Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight)];
    if (!target || target.width !== w || target.height !== h) {
      target?.destroy();
      target = gpu.device.createTexture({
        size: [w, h],
        format: gpu.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
    }
    return target;
  };
  let last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!offscreen) gpu.resize();
    [camera.width, camera.height] = [canvas.clientWidth || 1, canvas.clientHeight || 1];
    const moving = camera.step(dt);
    if (moving) gizmoDirty = true;
    if (gizmoDirty && !gizmoBuilding) void rebuildGizmos();
    if (needsFrame || moving || scene.stats.building || scene.stats.loading) {
      needsFrame = false;
      camera.update();
      const g = scene.heightAt(camera.target[0], camera.target[2]);
      const items = scene.frame(camera, Number.isNaN(g) ? 0 : g);
      if (gizmoItem) items.push(gizmoItem);
      renderer.render(offscreen ? offscreenTarget() : gpu.context.getCurrentTexture(), camera, items);
      window.__editor!.frames++;
      const s = scene.stats;
      const away =
        camera.distance < 1000 ? `${camera.distance.toFixed(0)} m` : `${(camera.distance / 1000).toFixed(1)} km`;
      status.textContent =
        `${store.manifest.name} · ${away} away · ${s.tiles} full tiles + ${s.nodes} far pieces` +
        (s.loading || s.building ? ` · loading ${s.loading + s.building}` : '') +
        (edits.dirty ? ' · unsaved edits' : '');
    }
    requestAnimationFrame(frame);
  };

  // ---- Picking ----
  const local = (e: MouseEvent): P2 => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const eyeDistance = (p: readonly number[]) =>
    Math.hypot(p[0] - camera.position[0], p[1] - camera.position[1], p[2] - camera.position[2]);
  const groundAt = (e: MouseEvent) => rayGround(camera.ray(...local(e)), ground);
  const roadAt = (e: MouseEvent) => {
    const r = camera.ray(...local(e));
    const g = rayGround(r, ground);
    if (!g) return undefined;
    return roads.pick(r, g, 6 * camera.metresPerPixel(eyeDistance(g)), Math.max(60, camera.position[1] - g[1]));
  };
  /**
   * The handle under the cursor: its marker (to move it over the ground) or its stem (to
   * raise or lower the road there).
   */
  const handleAt = (e: MouseEvent): { i: number; stem: boolean } => {
    const [px, py] = local(e);
    let best = { i: -1, stem: false };
    let bestD = 14;
    session.handles3d().forEach((h, i) => {
      const s = Math.max(0.4, 7 * camera.metresPerPixel(eyeDistance(h)));
      const marker = camera.project([h[0], h[1] + s * MARKER_LIFT, h[2]]);
      const foot = camera.project([h[0], h[1], h[2]]);
      if (!marker.visible || !foot.visible) return;
      const dm = Math.hypot(marker.x - px, marker.y - py);
      if (dm < bestD) [best, bestD] = [{ i, stem: false }, dm];
      // Distance to the stem's screen segment (a narrower target than the marker).
      const [sx, sy] = [marker.x - foot.x, marker.y - foot.y];
      const t = Math.max(0, Math.min(1, ((px - foot.x) * sx + (py - foot.y) * sy) / (sx * sx + sy * sy || 1)));
      const ds = Math.hypot(foot.x + sx * t - px, foot.y + sy * t - py) + 4;
      if (t < 0.8 && ds < bestD) [best, bestD] = [{ i, stem: true }, ds];
    });
    return best;
  };
  const buildingAt = (e: MouseEvent) => {
    const r = camera.ray(...local(e));
    const g = rayGround(r, ground);
    if (!g) return undefined;
    const preview = edits.preview();
    const tiles = store.loadedTiles(g[0] - 300, g[2] - 300, g[0] + 300, g[2] + 300);
    const id = pickBuilding(r, tiles, (bid, outline) => preview.hidesBuilding(bid, outline));
    if (!id) return undefined;
    for (const t of tiles)
      for (const b of t.buildings)
        if (b.id === id) return { id, outline: b.outline.map((p): P2 => [p[0], p[1]]), base: b.base, height: b.height };
    return undefined;
  };

  // ---- Input ----
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const g = groundAt(e);
      camera.zoom(Math.exp(-e.deltaY * 0.0016), g);
      redraw();
    },
    { passive: false },
  );
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    gesture = { button: e.button, x: e.clientX, y: e.clientY, moved: false, alt: e.altKey };
    if (e.button === 0 && !e.altKey && (tool === 'gate' || tool === 'start')) {
      const p = groundAt(e);
      const i = p && races.pick(p[0], p[2], Math.max(6, 10 * camera.metresPerPixel(eyeDistance(p))));
      if (i !== undefined) {
        races.selected = i;
        stopDrag = { i };
        renderRace();
        gizmoDirty = true;
      }
    }
    if (e.button === 0 && !e.altKey && tool === 'select' && session.selected) {
      const { i: h, stem } = handleAt(e);
      const handles = session.handles3d();
      if (h > 0 && h < handles.length - 1) {
        const vertical = stem || e.shiftKey;
        drag = { handle: h, vertical, startY: handles[h][1], startScreenY: e.clientY, to: [...handles[h]] };
        gizmoDirty = true;
      }
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (stopDrag && gesture && Math.abs(e.clientX - gesture.x) + Math.abs(e.clientY - gesture.y) > 3) {
      const p = groundAt(e);
      if (p) stopDrag.to = [round1(p[0]), round1(p[2])];
      gesture.moved = true;
      gizmoDirty = true;
      return;
    }
    if (drag) {
      const h = drag.to;
      if (drag.vertical) {
        drag.to = [h[0], drag.startY + (drag.startScreenY - e.clientY) * camera.metresPerPixel(eyeDistance(h)), h[2]];
      } else {
        // Along the horizontal plane through the handle.
        const r = camera.ray(...local(e));
        if (Math.abs(r.dir[1]) > 1e-4) {
          const t = (drag.startY - r.origin[1]) / r.dir[1];
          if (t > 0) drag.to = [r.origin[0] + r.dir[0] * t, drag.startY, r.origin[2] + r.dir[2] * t];
        }
      }
      gizmoDirty = true;
      return;
    }
    if (gesture) {
      const [dx, dy] = [e.clientX - gesture.x, e.clientY - gesture.y];
      if (Math.abs(dx) + Math.abs(dy) > 3) gesture.moved = true;
      if (gesture.moved) {
        if (gesture.button === 2 || gesture.button === 1 || gesture.alt) camera.orbit(dx, dy);
        else if (gesture.button === 0) camera.pan(dx, dy);
        [gesture.x, gesture.y] = [e.clientX, e.clientY];
        gizmoDirty = true;
        redraw();
      }
      return;
    }
    if (tool === 'select' || tool === 'split' || tool === 'route') {
      const id = roadAt(e);
      if (id !== hoverRoad) {
        hoverRoad = id;
        gizmoDirty = true;
      }
    } else if (tool === 'deleteBuilding') {
      const b = buildingAt(e);
      if (b?.id !== hoverBuilding?.id) {
        hoverBuilding = b;
        gizmoDirty = true;
      }
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    const g = gesture;
    gesture = undefined;
    if (stopDrag) {
      const d = stopDrag;
      stopDrag = undefined;
      if (d.to) races.move(d.i, d.to);
      gizmoDirty = true;
      return;
    }
    if (drag) {
      const d = drag;
      drag = undefined;
      if (d.vertical) session.setHandleHeight(d.handle, d.to[1]);
      else session.moveHandle(d.handle, [Math.round(d.to[0] * 10) / 10, Math.round(d.to[2] * 10) / 10]);
      gizmoDirty = true;
      return;
    }
    if (!g || g.moved) return;
    if (g.button === 2) {
      const h = handleAt(e).i;
      if (h > 0) session.deleteHandle(h);
      return;
    }
    if (g.button !== 0) return;
    if (tool === 'select') {
      session.select(roadAt(e));
      renderPanels();
      profile.show(session.profile());
      gizmoDirty = true;
    } else if (tool === 'route') {
      const id = roadAt(e);
      if (!id) return flash('Click a road to add it to the route.');
      if (!races.course) races.create('New course');
      if (!races.addToRoute(id)) flash(`${id} can't be reached from the end of the route.`);
    } else if (tool === 'gate' || tool === 'start') {
      const p = groundAt(e);
      if (!p) return;
      if (!races.course) races.create('New course');
      if (tool === 'start') races.setStart([round1(p[0]), round1(p[2])]);
      else races.addGate([round1(p[0]), round1(p[2])]);
    } else if (tool === 'split') {
      const [id, p] = [roadAt(e), groundAt(e)];
      if (!id || !p) return flash('Click on a road to split it.');
      edits.add({ op: 'splitRoad', id: edits.nextId('split'), target: id, at: [round1(p[0]), round1(p[2])] });
      flash(`${id} will be split there. Rebuild to edit the two halves.`);
    } else if (tool === 'junction') {
      const p = groundAt(e);
      const on = p ? session.roadsNear(p[0], p[2], 4) : [];
      if (!p || !on.length) return flash('Click where roads cross (within 4 m of a road).');
      edits.add({ op: 'addJunction', id: edits.nextId('junction'), pos: [round1(p[0]), round1(p[2])], on });
      flash(`A junction on ${on.join(', ')}. Rebuild to see it.`);
    } else if (tool === 'landcover' || tool === 'addBuilding') {
      if (e.detail >= 2) finishPolygon();
      else {
        const p = groundAt(e);
        if (p) drawing = [...drawing, [Math.round(p[0] * 10) / 10, Math.round(p[2] * 10) / 10]];
      }
      gizmoDirty = true;
    } else if (tool === 'deleteBuilding') {
      const b = buildingAt(e);
      if (b) edits.add({ op: 'removeBuilding', id: edits.nextId('remove'), target: b.id });
      else if (camera.distance > 1500) flash('Zoom in until the buildings are in full detail to pick one.');
      hoverBuilding = undefined;
    }
  });
  canvas.addEventListener('dblclick', (e) => {
    if (tool !== 'select' || !session.selected || roadAt(e) !== session.selected) return;
    const p = groundAt(e);
    if (p) session.insertHandle([Math.round(p[0] * 10) / 10, Math.round(p[2] * 10) / 10]);
  });
  window.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'SELECT') return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const racing = tool === 'gate' || tool === 'start' || tool === 'route';
    const sel = races.selected;
    if (ctrl && key === 'z') {
      e.preventDefault();
      if (racing && e.shiftKey) races.redo();
      else if (racing) races.undo();
      else if (e.shiftKey) edits.redo();
      else edits.undo();
    } else if (ctrl && key === 'y') {
      e.preventDefault();
      if (racing) races.redo();
      else edits.redo();
    } else if (racing && sel !== undefined && (e.key === 'Delete' || e.key === 'Backspace')) {
      if (sel >= 0) races.deleteGate(sel);
    } else if (racing && sel !== undefined && (e.key === '[' || e.key === ']')) {
      races.turn(sel, ((e.key === ']' ? 5 : -5) * Math.PI) / 180);
    } else if (racing && sel !== undefined && key === 'f') {
      races.turn(sel, Math.PI);
    } else if (racing && sel !== undefined && sel >= 0 && (e.key === '+' || e.key === '=' || e.key === '-')) {
      races.widen(sel, e.key === '-' ? -2 : 2);
    } else if (ctrl && key === 's') {
      e.preventDefault();
      void save();
    } else if (e.key === 'Escape') {
      drawing = [];
      session.select(undefined);
      renderPanels();
      profile.show(undefined);
      gizmoDirty = true;
    } else if (e.key === 'Enter') finishPolygon();
    else if (e.key === 'Home') frameAll();
    else if (!ctrl && key === 's') setTool('select');
    else if (!ctrl && key === 'c') setTool('split');
    else if (!ctrl && key === 'g') setTool('gate');
    else if (!ctrl && key === 't') setTool('start');
    else if (!ctrl && key === 'o') setTool('route');
    else if (!ctrl && key === 'j') setTool('junction');
    else if (!ctrl && key === 'r' && session.selected) toggleRun();
    else if (!ctrl && key === 'l') setTool('landcover');
    else if (!ctrl && key === 'b') setTool('addBuilding');
    else if (!ctrl && key === 'x') setTool('deleteBuilding');
    else if (e.key.startsWith('Arrow')) {
      const step = 40;
      const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      camera.pan(dx, dy);
      gizmoDirty = true;
      redraw();
    }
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
        outline: drawing,
        clear: { buildings: clearBuildings, areas: true },
      });
    } else if (tool === 'addBuilding') {
      const height = Number($<HTMLInputElement>('#building-height').value) || 8;
      edits.add({ op: 'addBuilding', id: edits.nextId('building'), kind: 'yes', height, outline: drawing });
    }
    drawing = [];
    gizmoDirty = true;
  }

  function setTool(t: Tool): void {
    tool = t;
    drawing = [];
    hoverBuilding = undefined;
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]'))
      b.classList.toggle('on', b.dataset.tool === t);
    $<HTMLDivElement>('#tool-help').textContent = {
      select:
        "Click a road to select it. Drag a handle's white marker to move it over the ground; drag its stem (or Shift+drag) to raise or lower the road there. Double-click the road to add a handle, right-click a handle to remove it.",
      split: 'Click a road where it should be split in two (a junction goes there). Rebuild to edit the halves.',
      junction: 'Click where roads cross to join them with a junction (every road within 4 m is split there).',
      landcover: 'Click the corners of an area on the ground, double-click or Enter to finish.',
      addBuilding: 'Click the corners of a footprint on the ground, double-click or Enter to finish.',
      deleteBuilding: 'Click a building to remove it (zoom in to full detail first).',
      gate: 'Click a road to add a gate after the selected one (it lines up with the road). Drag a gate to move it; Delete removes it; [ ] turn it, F reverses it, + - widen it. Ctrl+Z undoes course edits.',
      start:
        'Click where the car waits for the countdown: it faces along the road towards the first gate. Drag it to move it.',
      route:
        "Click the roads the course follows, in driving order: a road that doesn't join the end of the route is reached by the shortest way. Back takes the last pick off. Then Auto gates lays the start and gates out along it.",
    }[t];
    gizmoDirty = true;
  }

  function frameAll(): void {
    const b = store.manifest.bounds;
    const g = scene.heightAt((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
    camera.fit(b.minX, b.minZ, b.maxX, b.maxZ, Number.isNaN(g) ? 0 : g);
    gizmoDirty = true;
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
  $<HTMLButtonElement>('#fit').addEventListener('click', frameAll);
  $<HTMLButtonElement>('#drive').addEventListener('click', () => {
    const line = session.centreline();
    const [x, z] = line.length ? line[Math.floor(line.length / 2)] : [camera.target[0], camera.target[2]];
    window.open(`${gameUrl}?world=${encodeURIComponent(area)}&at=${x.toFixed(1)},${z.toFixed(1)}`, '_blank');
  });
  if (!canSave) {
    $<HTMLButtonElement>('#save').textContent = 'Download edits';
    $<HTMLButtonElement>('#rebuild').disabled = true;
  }

  function toggleRun(): void {
    if (session.run) session.select(session.selected);
    else session.selectRun();
    renderPanels();
    profile.show(session.profile());
    gizmoDirty = true;
  }

  function renderPanels(): void {
    const sel = session.selected ? session.edge(session.selected) : undefined;
    const info = $<HTMLDivElement>('#road');
    if (!sel) info.textContent = 'No road selected.';
    else {
      const edit = edits.roadEdit(sel.id);
      const line = (text: string, bold = false) => {
        const d = document.createElement('div');
        d.textContent = text;
        if (bold) d.style.fontWeight = '600';
        return d;
      };
      info.replaceChildren(
        line(sel.name ?? sel.id, true),
        line(
          `${sel.id} · ${sel.roadClass} · ${sel.lanesForward}+${sel.lanesBackward} lanes` +
            (sel.bridge ? ' · bridge' : '') +
            (sel.layer ? ` · layer ${sel.layer}` : ''),
        ),
        line(
          edit
            ? `edited (${edit.id}): ${session.handles().length} handles, ${edit.curve?.profile?.length ?? 0} height points`
            : session.runEdit(sel.id)
              ? `heights from its run (${session.runEdit(sel.id)!.id})`
              : 'not edited',
        ),
      );
      if (edit?.curve?.profile?.length && !sel.bridge && !sel.tunnel) {
        // Earthworks for a road with its own heights (see packages/world-import/src/earthworks.ts).
        const label = document.createElement('label');
        label.textContent = 'Ground: ';
        const pick = document.createElement('select');
        pick.id = 'earthworks';
        for (const [value, text] of [
          ['auto', 'auto (fill or cut, deck above 4 m)'],
          ['embankment', 'embankment only'],
          ['bridge', 'bridge (deck all along)'],
        ]) {
          const o = document.createElement('option');
          [o.value, o.textContent] = [value, text];
          pick.append(o);
        }
        pick.value = edit.curve.mode ?? 'auto';
        pick.addEventListener('change', () => {
          const mode = pick.value as EarthworksMode;
          const { mode: _old, ...rest } = edit.curve!;
          edits.setRoadCurve(sel.id, mode === 'auto' ? rest : { ...rest, mode });
        });
        const decks = session.network.edge(sel.id)?.decks ?? [];
        label.append(pick);
        info.append(
          label,
          line(
            decks.length ? `deck: ${decks.map(([a, b]) => `${a.toFixed(0)}–${b.toFixed(0)} m`).join(', ')}` : 'no deck',
          ),
        );
      }
      const runButton = document.createElement('button');
      runButton.id = 'run';
      const run = session.run;
      runButton.textContent = run ? 'Edit this road alone' : 'Edit the whole run (R)';
      runButton.addEventListener('click', toggleRun);
      info.append(runButton);
      if (run) {
        const runEdit = session.runEdit(sel.id);
        const length = session.profile()?.length ?? 0;
        info.append(
          line(
            `run of ${run.length} road${run.length === 1 ? '' : 's'}, ${length.toFixed(0)} m` +
              (runEdit ? ` · edited (${runEdit.id}): ${runEdit.profile.length} height points` : ''),
          ),
        );
        if (runEdit) {
          const reset = document.createElement('button');
          reset.textContent = 'Reset the run';
          reset.addEventListener('click', () => edits.remove(runEdit.id));
          info.append(reset);
        }
      }
      if (edit) {
        const reset = document.createElement('button');
        reset.textContent = 'Reset to OSM';
        reset.addEventListener('click', () => edits.remove(edit.id));
        info.append(reset);
      }
    }
    $<HTMLOListElement>('#edits').replaceChildren(
      ...edits.list.map((e) => {
        const li = document.createElement('li');
        const what =
          'target' in e
            ? `${e.op} ${e.target}`
            : 'kind' in e
              ? `${e.op} ${e.kind}`
              : 'roads' in e
                ? `${e.op} of ${e.roads.length} roads`
                : e.op;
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
    $<HTMLOListElement>('#clashes').replaceChildren(
      ...session.clashes.map((c) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = '#';
        a.textContent = `${c.upper} over ${c.lower}: ${c.headroom.toFixed(1)} m (needs ${CLEARANCE} m)`;
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          camera.focus([c.at[0], c.at[1], c.at[2]], 90);
          session.select(c.upper);
          renderPanels();
          profile.show(session.profile());
          gizmoDirty = true;
          redraw();
        });
        const fix = document.createElement('button');
        fix.textContent = 'Fix';
        fix.title = 'One height profile across the deck and its approaches that clears this crossing';
        fix.addEventListener('click', () => {
          camera.focus([c.at[0], c.at[1], c.at[2]], 160);
          const id = session.fixClash(c);
          flash(
            id
              ? `${id}: the run of ${session.run?.length ?? 0} roads lifted to clear it`
              : 'The run is too short to clear it.',
          );
          redraw();
        });
        li.append(a, ' ', fix);
        return li;
      }),
    );
    $<HTMLElement>('#clash-count').textContent = String(session.clashes.length);
    $<HTMLDivElement>('#report').textContent = report
      ? `Last build: ${report.applied.length}/${report.edits} applied` +
        (report.orphaned.length ? ` · ${report.orphaned.length} orphaned` : '') +
        (report.invalid.length ? ` · ${report.invalid.length} invalid` : '') +
        (report.warnings.length ? ` · ${report.warnings.map((w) => w.reason).join('; ')}` : '')
      : '';
  }

  async function save(): Promise<void> {
    if (races.dirty) await saveCourse();
    if (!edits.dirty) return;
    const body = stringifyOverlay(edits.toOverlay());
    if (canSave) {
      const res = await fetch(`${api}edits/${encodeURIComponent(area)}`, { method: 'PUT', body });
      if (!res.ok) return flash(`Save failed: ${await res.text()}`);
      flash(`Saved content/worlds/${area}/edits.json`);
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      a.download = 'edits.json';
      a.click();
    }
    edits.dirty = false;
    redraw();
  }

  // ---- Race courses ----
  function gateLabel(g: Gate): string {
    const kind = g.kind ?? 'checkpoint';
    if (kind === 'bonus') return `bonus +${g.bonus ?? 0} s`;
    if (kind === 'slalom') return `slalom ${g.side ?? 'left'}`;
    return kind;
  }

  function raceGizmo(): GizmoState['race'] {
    const c = races.course;
    if (!c) return undefined;
    const at = (i: number, p: P2): Vec3 => {
      const [x, z] = stopDrag?.i === i && stopDrag.to ? stopDrag.to : p;
      return [x, ground(x, z), z];
    };
    const finish = c.kind === 'sprint' ? c.gates.length - 1 : 0;
    return {
      stops: [
        {
          at: at(-1, c.start.at),
          heading: c.start.yaw,
          width: 2,
          kind: 'start' as const,
          selected: races.selected === -1,
        },
        ...c.gates.map((g, i) => ({
          at: at(i, g.at),
          heading: g.heading,
          width: g.width,
          kind: i === finish ? ('finish' as const) : ('gate' as const),
          gate: g.kind ?? 'checkpoint',
          side: g.side === 'right' ? -1 : 1,
          selected: races.selected === i,
        })),
      ],
      route: races.routePath()?.points,
    };
  }

  async function saveCourse(): Promise<boolean> {
    let course: Course;
    try {
      course = races.checked();
    } catch (e) {
      flash(`Course not saved: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
    const body = stringifyCourse(course);
    if (canSave) {
      const url = `${api}races/${encodeURIComponent(area)}/${encodeURIComponent(course.id)}`;
      const res = await fetch(url, { method: 'PUT', body });
      if (!res.ok) {
        flash(`Course not saved: ${await res.text()}`);
        return false;
      }
      flash(`Saved content/races/${area}/${course.id}.json`);
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      a.download = `${course.id}.json`;
      a.click();
    }
    races.saved();
    return true;
  }

  const courseSelect = $<HTMLSelectElement>('#course');
  function renderRace(): void {
    const c = races.course;
    const ids = new Set(races.courses.map((x) => x.id));
    const options = [
      ['', '(no course)'],
      ...races.courses.map((x) => [x.id, x.name]),
      ...(c && !ids.has(c.id) ? [[c.id, `${c.name} (new)`]] : []),
    ];
    courseSelect.replaceChildren(
      ...options.map(([value, text]) => {
        const o = document.createElement('option');
        [o.value, o.textContent] = [value, text];
        return o;
      }),
    );
    courseSelect.value = c?.id ?? '';
    $<HTMLDivElement>('#course-info').style.display = c ? '' : 'none';
    $<HTMLInputElement>('#course-name').value = c?.name ?? '';
    $<HTMLSelectElement>('#course-kind').value = c?.kind ?? 'sprint';
    const laps = $<HTMLInputElement>('#course-laps');
    laps.value = String(c?.laps ?? 1);
    laps.disabled = c?.kind !== 'circuit';
    $<HTMLInputElement>('#course-countdown').value = c?.countdown !== undefined ? String(c.countdown) : '';
    $<HTMLSelectElement>('#course-traffic').value = c?.traffic ?? '';
    const path = races.routePath();
    $<HTMLSpanElement>('#route-info').textContent = path
      ? `${c!.route!.length} roads · ${(path.length / 1000).toFixed(2)} km${path.closed ? ' · loop' : ''}${path.missing.length ? ` · ${path.missing.length} missing` : ''}`
      : '';
    const gate = c && races.selected !== undefined && races.selected >= 0 ? c.gates[races.selected] : undefined;
    $<HTMLDivElement>('#gate-edit').style.display = gate ? '' : 'none';
    if (gate) {
      const kind = gate.kind ?? 'checkpoint';
      $<HTMLSelectElement>('#gate-kind').value = kind;
      $<HTMLLabelElement>('#gate-bonus-label').style.display = kind === 'bonus' ? '' : 'none';
      $<HTMLInputElement>('#gate-bonus').value = String(gate.bonus ?? '');
      $<HTMLSelectElement>('#gate-side').style.display = kind === 'slalom' ? '' : 'none';
      $<HTMLSelectElement>('#gate-side').value = gate.side ?? 'left';
    }
    $<HTMLButtonElement>('#course-save').textContent = races.dirty ? 'Save course *' : 'Save course';
    const item = (text: string, i: number) => {
      const li = document.createElement('li');
      li.textContent = text;
      li.classList.toggle('on', races.selected === i);
      li.addEventListener('click', () => {
        races.selected = i;
        const p = i < 0 ? c!.start.at : c!.gates[i].at;
        camera.focus([p[0], ground(p[0], p[1]), p[1]], 120);
        renderRace();
        gizmoDirty = true;
        redraw();
      });
      return li;
    };
    $<HTMLOListElement>('#gates').replaceChildren(
      ...(c
        ? [
            item('start', -1),
            ...c.gates.map((g, i) =>
              item(
                `gate ${i + 1}${i === (c.kind === 'sprint' ? c.gates.length - 1 : 0) ? ' (finish)' : ''} · ${gateLabel(g)} · ${g.width} m`,
                i,
              ),
            ),
          ]
        : []),
    );
  }
  races.onChange(() => {
    renderRace();
    gizmoDirty = true;
    redraw();
  });
  courseSelect.addEventListener('change', () => {
    if (races.dirty && !confirm('Drop the unsaved changes to this course?')) return renderRace();
    races.open(courseSelect.value || undefined);
    const c = races.course;
    if (c) camera.focus([c.start.at[0], ground(c.start.at[0], c.start.at[1]), c.start.at[1]], 400);
  });
  $<HTMLButtonElement>('#course-new').addEventListener('click', () => {
    const name = prompt('Course name', 'New course');
    if (name) races.create(name);
    setTool('start');
  });
  $<HTMLInputElement>('#course-name').addEventListener('change', (e) =>
    races.setInfo({ name: (e.target as HTMLInputElement).value || 'Course' }),
  );
  $<HTMLSelectElement>('#course-kind').addEventListener('change', (e) =>
    races.setInfo({ kind: (e.target as HTMLSelectElement).value as Course['kind'] }),
  );
  $<HTMLInputElement>('#course-laps').addEventListener('change', (e) =>
    races.setInfo({ laps: Math.max(1, Math.min(99, Math.round(Number((e.target as HTMLInputElement).value) || 1))) }),
  );
  $<HTMLInputElement>('#course-countdown').addEventListener('change', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    races.setInfo({ countdown: v > 0 ? v : undefined });
  });
  $<HTMLSelectElement>('#course-traffic').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    races.setInfo({ traffic: v ? (v as TrafficLevel) : undefined });
  });
  const selectedGate = (): number | undefined =>
    races.selected !== undefined && races.selected >= 0 ? races.selected : undefined;
  $<HTMLSelectElement>('#gate-kind').addEventListener('change', (e) => {
    const i = selectedGate();
    if (i !== undefined) races.setKind(i, (e.target as HTMLSelectElement).value as GateKind);
  });
  $<HTMLInputElement>('#gate-bonus').addEventListener('change', (e) => {
    const i = selectedGate();
    const v = Number((e.target as HTMLInputElement).value);
    if (i !== undefined && v > 0) races.setGate(i, { bonus: v });
  });
  $<HTMLSelectElement>('#gate-side').addEventListener('change', (e) => {
    const i = selectedGate();
    if (i !== undefined) races.setGate(i, { side: (e.target as HTMLSelectElement).value as 'left' | 'right' });
  });
  $<HTMLButtonElement>('#route-back').addEventListener('click', () => races.undoRouteStep());
  $<HTMLButtonElement>('#route-clear').addEventListener('click', () => races.clearRoute());
  $<HTMLButtonElement>('#auto-gates').addEventListener('click', () => {
    const c = races.course;
    if (!c?.route?.length) return flash('Pick the route first: the Route tool (O), then click its roads.');
    if (c.gates.length && !confirm(`Replace the ${c.gates.length} gates with gates along the route?`)) return;
    const every = Math.max(100, Number($<HTMLInputElement>('#auto-every').value) || 400);
    try {
      races.autoGates({ every });
      flash(`${races.course!.gates.length} gates along the route (${races.course!.kind}).`);
    } catch (err) {
      flash(`No gates: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
  $<HTMLButtonElement>('#course-save').addEventListener('click', () => void saveCourse());
  $<HTMLButtonElement>('#race-here').addEventListener('click', () => {
    let course: Course;
    try {
      course = races.checked();
    } catch (e) {
      return flash(`Can't race it yet: ${e instanceof Error ? e.message : String(e)}`);
    }
    const url = `${gameUrl}?world=${encodeURIComponent(area)}&course=${encodeURIComponent(JSON.stringify(course))}`;
    window.open(url, '_blank');
  });
  renderRace();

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

  window.addEventListener('beforeunload', (e) => {
    if (edits.dirty || races.dirty) e.preventDefault();
  });
  window.addEventListener('resize', redraw);
  [camera.width, camera.height] = [canvas.clientWidth || 1, canvas.clientHeight || 1];
  frameAll();
  setTool('select');
  renderPanels();
  profile.show(undefined);
  requestAnimationFrame(frame);
  void followSplitRoads();

  /**
   * Course routes over roads the built world has since cut in two (a split, or a junction
   * added on them) follow the pieces, and are saved so the game has them too.
   */
  async function followSplitRoads(): Promise<void> {
    const changed = races.remapRoutes(splitPieces(edits.list));
    if (!changed.length) return;
    const names = changed.map((c) => c.name).join(', ');
    if (!canSave) {
      flash(`Routes follow split roads in ${names}: open and save each to keep it.`);
      return;
    }
    const failed: string[] = [];
    for (const c of changed) {
      const url = `${api}races/${encodeURIComponent(area)}/${encodeURIComponent(c.id)}`;
      const res = await fetch(url, { method: 'PUT', body: stringifyCourse(c) }).catch(() => undefined);
      if (!res?.ok) failed.push(c.name);
    }
    flash(
      failed.length
        ? `Routes follow split roads, but these weren't saved: ${failed.join(', ')}.`
        : `Routes now follow the split roads in ${names} (saved).`,
    );
  }
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  window.__error = message;
  status.textContent =
    e instanceof WebGpuUnavailableError
      ? `The editor draws the world with WebGPU, which this browser doesn't offer (${message.replace(/\.$/, '')}). Try a current Chrome or Edge.`
      : `Can't open the editor: ${message}`;
  console.error(e);
});
