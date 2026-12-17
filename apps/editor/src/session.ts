/**
 * The editor's model, apart from the DOM: the world, the edits, the selected road and its
 * handles, and the validation (clearance clashes with the edits applied). The UI in main.ts
 * drives it; tests drive it directly.
 *
 * A road can be edited alone or as part of its run (packages/world-import/src/runs.ts): with
 * a run selected, the profile view shows and edits one height profile across every road of
 * it (an `editRun` edit), which is how a freeway clash is fixed: `fixClash` proposes that
 * profile, lifting the approaches on embankments so the deck clears at the class's grade.
 */
import {
  CLEARANCE,
  clearanceProfile,
  crossings as crossingsOf,
  DECK_THICKNESS,
  isElevated,
  deckSpans,
  findRun,
  RoadNetwork,
  roadWidth,
  runProfileFor,
  sampleCurve,
  simplifyPolyline,
  type ClearanceClash,
  type EarthworksMode,
  type GraphFile,
  type OverlayEdit,
  type RunStep,
} from '@meridian/world-import/browser';
import { EditStore } from './edits.ts';
import { insertIndex, nearestOnPolyline, stations } from './geometry.ts';
import { editedHeights, type ProfileData } from './profile.ts';

type P2 = [number, number];
type P3 = [number, number, number];
type Edge = GraphFile['edges'][number];
type RunEdit = Extract<OverlayEdit, { op: 'editRun' }>;

/** Douglas-Peucker tolerance when an OSM road first becomes handles, metres. */
export const HANDLE_TOLERANCE = 1.5;

export class EditorSession {
  readonly edits: EditStore;
  private readonly edges: Map<string, Edge>;
  selected?: string;
  /** The selected road's run, when the run is being edited as one (it includes `selected`). */
  run?: RunStep[];
  clashes: ClearanceClash[] = [];
  /** The road graph with the edits applied and the clearance rules solved (what the world shows). */
  network!: RoadNetwork;
  /** Roads whose shape or height the edits change. */
  edited = new Set<string>();

  readonly graph: GraphFile;

  constructor(graph: GraphFile, edits: EditStore) {
    this.graph = graph;
    this.edits = edits;
    this.edges = new Map(graph.edges.map((e) => [e.id, e]));
    this.validate();
    edits.onChange(() => this.validate());
  }

  edge(id: string): Edge | undefined {
    return this.edges.get(id);
  }

  /** The selected road's handles: its edit's curve, or its OSM points simplified. */
  handles(id = this.selected): P2[] {
    if (!id) return [];
    const curve = this.edits.roadEdit(id)?.curve;
    if (curve) return curve.plan.map((p): P2 => [p[0], p[1]]);
    const e = this.edges.get(id);
    if (!e) return [];
    return simplifyPolyline(
      e.points.map(([x, , z]) => ({ x, z })),
      HANDLE_TOLERANCE,
    ).map((p): P2 => [p.x, p.z]);
  }

  /** The selected road's centreline as drawn: the edited curve, or the OSM points. */
  centreline(id = this.selected): P2[] {
    if (!id) return [];
    const curve = this.edits.roadEdit(id)?.curve;
    if (curve) return centrelineOf(curve.plan);
    return (this.edges.get(id)?.points ?? []).map(([x, , z]): P2 => [x, z]);
  }

  private setHandles(id: string, plan: P2[]): void {
    const existing = this.edits.roadEdit(id)?.curve;
    this.edits.setRoadCurve(id, { ...existing, plan });
  }

  /** Moves handle `i` of the selected road (not its ends: they belong to the junctions). */
  moveHandle(i: number, to: P2): boolean {
    const id = this.selected;
    const h = this.handles();
    if (!id || i <= 0 || i >= h.length - 1) return false;
    h[i] = to;
    this.setHandles(id, h);
    return true;
  }

  /** Adds a handle at world point p on the selected road, in order along it. */
  insertHandle(p: P2): number {
    const id = this.selected;
    if (!id) return -1;
    const h = this.handles();
    const k = insertIndex(p, h, this.centreline());
    h.splice(k, 0, p);
    this.setHandles(id, h);
    return k;
  }

  deleteHandle(i: number): boolean {
    const id = this.selected;
    const h = this.handles();
    if (!id || i <= 0 || i >= h.length - 1) return false;
    h.splice(i, 1);
    this.setHandles(id, h);
    return true;
  }

  /** Where a handle stands in 3D: on the road (its edited, solved height). */
  handles3d(id = this.selected): P3[] {
    const line = id ? this.network.edge(id)?.points : undefined;
    return this.handles(id).map(([x, z]): P3 => {
      if (!line?.length) return [x, 0, z];
      const flat = line.map((p): P2 => [p[0], p[2]]);
      const hit = nearestOnPolyline([x, z], flat);
      const [a, b] = [line[hit.i], line[Math.min(line.length - 1, hit.i + 1)]];
      return [x, a[1] + (b[1] - a[1]) * hit.t, z];
    });
  }

  /**
   * Sets the road's height at handle `i` (not its ends: they stay on their junctions) by
   * putting a profile control point at the handle's distance along the road.
   */
  setHandleHeight(i: number, y: number): boolean {
    const id = this.selected;
    const h = this.handles();
    if (!id || i <= 0 || i >= h.length - 1) return false;
    const line = this.centreline();
    const st = stations(line);
    const hit = nearestOnPolyline(h[i], line);
    let s = st[hit.i] + hit.t * ((st[hit.i + 1] ?? st[hit.i]) - st[hit.i]);
    if (this.run) {
      // The run's s: the roads before this one, then along it in the run's direction.
      let offset = 0;
      for (const step of this.run) {
        if (step.id === id) {
          s = offset + (step.reversed ? this.lengthOf(id) - s : s);
          break;
        }
        offset += this.lengthOf(step.id);
      }
    }
    const current = this.run
      ? (this.selectedRunEdit()?.profile ?? [])
      : (this.edits.roadEdit(id)?.curve?.profile ?? []);
    const control = current.map((p): P2 => [p[0], p[1]]).filter((p) => Math.abs(p[0] - s) > 2);
    control.push([Math.round(s * 10) / 10, Math.round(y * 100) / 100]);
    control.sort((a, b) => a[0] - b[0]);
    this.setProfile(control);
    return true;
  }

  /** Roads passing within `r` metres of (x, z), nearest first (removed ones left out). */
  roadsNear(x: number, z: number, r = 4): string[] {
    const removed = this.edits.preview().removedRoads;
    const hits: [string, number][] = [];
    for (const e of this.graph.edges) {
      if (removed.has(e.id)) continue;
      const line = this.centreline(e.id);
      if (line.length < 2) continue;
      const hit = nearestOnPolyline([x, z], line);
      const [a, b] = [line[hit.i], line[Math.min(line.length - 1, hit.i + 1)]];
      const d = Math.hypot(a[0] + (b[0] - a[0]) * hit.t - x, a[1] + (b[1] - a[1]) * hit.t - z);
      if (d <= r) hits.push([e.id, d]);
    }
    return hits.sort((a, b) => a[1] - b[1]).map(([id]) => id);
  }

  /** The road nearest (x, z) within `r` metres: its direction there (as drawn, from `from` to `to`) and width. */
  roadAt(x: number, z: number, r = 15): { id: string; dir: P2; width: number } | undefined {
    const id = this.roadsNear(x, z, r)[0];
    const e = id ? this.network.edge(id) : undefined;
    if (!id || !e) return undefined;
    const line = this.centreline(id);
    const hit = nearestOnPolyline([x, z], line);
    const [a, b] = [line[hit.i], line[Math.min(line.length - 1, hit.i + 1)]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { id, dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len], width: roadWidth(e) };
  }

  /** Selects road `id` alone (no run). */
  select(id: string | undefined): void {
    this.selected = id;
    this.run = undefined;
  }

  /** Selects the run through the selected road (or `id`); returns how many roads it has. */
  selectRun(id = this.selected): number {
    if (!id) return 0;
    this.selected = id;
    this.run = findRun(this.graph.edges, id);
    return this.run.length;
  }

  /** The `editRun` edit covering road `id` (the last one, if several do). */
  runEdit(id: string): RunEdit | undefined {
    return this.edits.list.findLast((e): e is RunEdit => e.op === 'editRun' && e.roads.includes(id));
  }

  /** The run edit for exactly the selected run, if there is one. */
  private selectedRunEdit(): RunEdit | undefined {
    const ids = this.run?.map((s) => s.id).join(',');
    return this.edits.list.find((e): e is RunEdit => e.op === 'editRun' && e.roads.join(',') === ids);
  }

  /** Length of road `id`'s centreline as drawn (edited or OSM), metres. */
  private lengthOf(id: string): number {
    const st = stations(this.centreline(id));
    return st[st.length - 1] ?? 0;
  }

  /**
   * Road `id`'s own height control points and earthworks mode, as the world build will
   * apply them: from its `editRoad` or from a run it is in, whichever edit comes later.
   */
  controlOf(id: string): { profile: P2[]; mode?: EarthworksMode } {
    let out: { profile: P2[]; mode?: EarthworksMode } = { profile: [] };
    for (const e of this.edits.list) {
      if (e.op === 'editRoad' && e.target === id && e.curve?.profile?.length)
        out = { profile: e.curve.profile.map((p): P2 => [p[0], p[1]]), mode: e.curve.mode };
      else if (e.op === 'editRun' && e.roads.includes(id)) {
        const k = e.roads.indexOf(id);
        let offset = 0;
        for (let i = 0; i < k; i++) offset += this.lengthOf(e.roads[i]);
        const edge = this.edges.get(id);
        const next = this.edges.get(e.roads[k + 1] ?? e.roads[k - 1] ?? '');
        const meets = (j: string) => !!next && (next.from === j || next.to === j);
        // Backwards along the run when it leaves the road by its start (or enters by its end).
        const reversed =
          !!edge && (e.roads[k + 1] ? meets(edge.from) && !meets(edge.to) : meets(edge.to) && !meets(edge.from));
        out = {
          profile: runProfileFor(e.profile, offset, this.lengthOf(id), reversed),
          mode: e.mode ?? out.mode,
        };
      }
    }
    return out;
  }

  /** The selected road's profile (its run's, when a run is selected), for the profile view. */
  profile(id = this.selected): ProfileData | undefined {
    if (this.run && id && id === this.selected) return this.runProfile();
    return this.edgeProfile(id);
  }

  /** The selected run's profile: the roads' built heights end to end, s along the run. */
  private runProfile(): ProfileData | undefined {
    const run = this.run!;
    const first = this.edges.get(run[0].id);
    if (!first) return undefined;
    const built: P2[] = [];
    const needs: ProfileData['needs'] = [];
    let offset = 0;
    for (const step of run) {
      const e = this.edgeProfile(step.id);
      if (!e) continue;
      const pts = step.reversed ? e.built.map(([s, y]): P2 => [e.length - s, y]).reverse() : e.built;
      for (const [s, y] of pts)
        if (!built.length || offset + s > built[built.length - 1][0]) built.push([offset + s, y]);
      for (const n of e.needs) needs.push({ ...n, s: offset + (step.reversed ? e.length - n.s : n.s) });
      offset += e.length;
    }
    const control = (this.selectedRunEdit()?.profile ?? []).map((p): P2 => [p[0], p[1]]);
    return { roadClass: first.roadClass, length: offset, built, control, needs };
  }

  /** Road `id`'s own profile (built heights, control points, clearance needs). */
  private edgeProfile(id = this.selected): ProfileData | undefined {
    const e = id ? this.edges.get(id) : undefined;
    if (!id || !e) return undefined;
    const line = this.centreline(id);
    const st = stations(line);
    const length = st[st.length - 1] ?? 0;
    // Built heights, stretched over the (possibly reshaped) centreline by fraction of length.
    const bst = stations(e.points, 2);
    const btotal = bst[bst.length - 1] || 1;
    const built = e.points.map((p, i): P2 => [(bst[i] / btotal) * length, p[1]]);
    const control = this.controlOf(id).profile;
    const needs = this.clashes
      .filter((c) => c.upper === id)
      .map((c) => {
        const hit = nearestOnPolyline([c.at[0], c.at[2]], line);
        const s = st[hit.i] + hit.t * (st[hit.i + 1] - st[hit.i]);
        return { s, y: c.at[1] + (CLEARANCE - c.headroom), label: `needs +${(CLEARANCE - c.headroom).toFixed(1)} m` };
      });
    return { roadClass: e.roadClass, length, built, control, needs };
  }

  setProfile(control: P2[]): void {
    const id = this.selected;
    if (!id) return;
    if (this.run) {
      const existing = this.selectedRunEdit();
      this.edits.put({
        ...(existing ?? { op: 'editRun', id: this.edits.nextId('run'), roads: this.run.map((s) => s.id) }),
        profile: control,
      });
      return;
    }
    const existing = this.edits.roadEdit(id)?.curve;
    this.edits.setRoadCurve(id, {
      ...(existing ?? { plan: this.handles() }),
      plan: existing?.plan ?? this.handles(),
      profile: control,
    });
  }

  /**
   * Fixes a clearance clash with one profile across the deck's run: the run's solved heights,
   * raised to clear every clash on it at the road class's grade, its ends kept. Selects the
   * run. Returns the run's edit id, or undefined when the run is too short to clear it.
   */
  fixClash(c: ClearanceClash): string | undefined {
    this.selectRun(c.upper);
    const run = this.run!;
    const heights: P2[] = [];
    const crossings: { s: number; need: number }[] = [];
    const ceilings: { s: number; max: number }[] = [];
    const inRun = new Set(run.map((r) => r.id));
    const decks = [...this.network.all()].filter((e) => isElevated(e) && !inRun.has(e.id));
    let offset = 0;
    for (const step of run) {
      const e = this.network.edge(step.id);
      if (!e) return undefined;
      const len = e.stations[e.stations.length - 1];
      const at = (k: number) => (step.reversed ? len - e.stations[k] : e.stations[k]);
      const order = e.points.map((_, k) => k);
      if (step.reversed) order.reverse();
      for (const k of order) {
        const s = offset + at(k);
        if (!heights.length || s > heights[heights.length - 1][0] + 0.01) heights.push([s, e.points[k][1]]);
      }
      for (const clash of this.clashes.filter((x) => x.upper === step.id)) {
        const s = this.network.stationAt(step.id, clash.at[0], clash.at[2]);
        crossings.push({
          s: offset + (step.reversed ? len - s : s),
          need: clash.at[1] + (CLEARANCE - clash.headroom),
        });
      }
      // Decks over this road: lifting it must leave them their headroom.
      for (const d of decks)
        for (const [s, sd] of crossingsOf(e.points, d.points)) {
          const k = Math.max(
            1,
            d.stations.findIndex((x) => x >= sd),
          );
          const t = (sd - d.stations[k - 1]) / (d.stations[k] - d.stations[k - 1] || 1);
          const deckY = d.points[k - 1][1] + (d.points[k][1] - d.points[k - 1][1]) * t;
          const here =
            e.points[
              Math.max(
                0,
                e.stations.findIndex((x) => x >= s),
              )
            ][1];
          if (deckY > here + 2)
            ceilings.push({ s: offset + (step.reversed ? len - s : s), max: deckY - DECK_THICKNESS - CLEARANCE });
        }
      offset += len;
    }
    const profile = clearanceProfile(heights, crossings, this.edges.get(c.upper)?.roadClass ?? 'motorway', ceilings);
    if (!profile.length) return undefined;
    this.setProfile(profile);
    return this.selectedRunEdit()?.id;
  }

  /**
   * Re-runs the clearance rules on the graph with the edits applied: edited roads take their
   * sampled curves and edited heights; removed roads drop out.
   */
  validate(): void {
    const preview = this.edits.preview();
    const edges = this.graph.edges
      .filter((e) => !preview.removedRoads.has(e.id))
      .map((e) => {
        const curve = this.edits.roadEdit(e.id)?.curve;
        const own = this.controlOf(e.id);
        if (!curve && !own.profile.length) return e;
        const line = curve ? centrelineOf(curve.plan) : e.points.map(([x, , z]): P2 => [x, z]);
        const st = stations(line);
        const data = this.edgeProfile(e.id);
        const ys = data
          ? data.control.length
            ? editedHeights(data, st)
            : st.map((s) => interpolate(data.built, s))
          : st.map(() => e.points[0][1]);
        const points = line.map((p, i): P3 => [p[0], ys[i], p[1]]);
        if (!data?.control.length || e.bridge || e.tunnel) return { ...e, points };
        // Its own heights: earthworks as the world build will make them (decks where high).
        // The original ground: what the build kept for a graded road, else the road's own
        // built heights (an at-grade road lies on the ground), stretched over the new line.
        const length = st[st.length - 1] || 1;
        const bst = stations(e.points, 2);
        const btotal = bst[bst.length - 1] || 1;
        const under = e.points.map((p, i): P2 => [(bst[i] / btotal) * length, e.ground?.[i] ?? p[1]]);
        const offsets = st.map((s, i) => ys[i] - interpolate(under, s));
        return { ...e, points, graded: true, decks: deckSpans(st, offsets, own.mode) };
      });
    const net = new RoadNetwork(edges);
    net.solveClearance();
    this.network = net;
    this.clashes = [...net.clashes];
    this.edited = new Set(
      this.edits.list.flatMap((e) => (e.op === 'editRoad' && e.curve ? [e.target] : e.op === 'editRun' ? e.roads : [])),
    );
  }
}

/** A curve through `handles`, sampled the way the world build samples it. */
export function centrelineOf(handles: readonly P2[]): P2[] {
  if (handles.length < 2) return handles.map((p): P2 => [p[0], p[1]]);
  return sampleCurve(handles.map(([x, z]) => ({ x, z }))).map((p): P2 => [p.x, p.z]);
}

function interpolate(pts: P2[], s: number): number {
  if (s <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++)
    if (s <= pts[i][0])
      return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (s - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0] || 1);
  return pts[pts.length - 1][1];
}
