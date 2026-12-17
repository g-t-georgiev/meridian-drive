/**
 * The editor's model, apart from the DOM: the world, the edits, the selected road and its
 * handles, and the validation (clearance clashes with the edits applied). The UI in main.ts
 * drives it; tests drive it directly.
 */
import {
  CLEARANCE,
  deckSpans,
  RoadNetwork,
  sampleCurve,
  simplifyPolyline,
  type ClearanceClash,
  type GraphFile,
} from '@meridian/world-import/browser';
import { EditStore } from './edits.ts';
import { insertIndex, nearestOnPolyline, stations } from './geometry.ts';
import { editedHeights, type ProfileData } from './profile.ts';

type P2 = [number, number];
type P3 = [number, number, number];
type Edge = GraphFile['edges'][number];

/** Douglas-Peucker tolerance when an OSM road first becomes handles, metres. */
export const HANDLE_TOLERANCE = 1.5;

export class EditorSession {
  readonly edits: EditStore;
  private readonly edges: Map<string, Edge>;
  selected?: string;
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
    const s = st[hit.i] + hit.t * ((st[hit.i + 1] ?? st[hit.i]) - st[hit.i]);
    const control = (this.edits.roadEdit(id)?.curve?.profile ?? [])
      .map((p): P2 => [p[0], p[1]])
      .filter((p) => Math.abs(p[0] - s) > 2);
    control.push([Math.round(s * 10) / 10, Math.round(y * 100) / 100]);
    control.sort((a, b) => a[0] - b[0]);
    this.setProfile(control);
    return true;
  }

  /** The selected road's profile, for the profile view. */
  profile(id = this.selected): ProfileData | undefined {
    const e = id ? this.edges.get(id) : undefined;
    if (!id || !e) return undefined;
    const line = this.centreline(id);
    const st = stations(line);
    const length = st[st.length - 1] ?? 0;
    // Built heights, stretched over the (possibly reshaped) centreline by fraction of length.
    const bst = stations(e.points, 2);
    const btotal = bst[bst.length - 1] || 1;
    const built = e.points.map((p, i): P2 => [(bst[i] / btotal) * length, p[1]]);
    const control = (this.edits.roadEdit(id)?.curve?.profile ?? []).map((p): P2 => [p[0], p[1]]);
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
    const existing = this.edits.roadEdit(id)?.curve;
    this.edits.setRoadCurve(id, {
      ...(existing ?? { plan: this.handles() }),
      plan: existing?.plan ?? this.handles(),
      profile: control,
    });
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
        if (!curve) return e;
        const line = centrelineOf(curve.plan);
        const st = stations(line);
        const data = this.profile(e.id);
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
        return { ...e, points, graded: true, decks: deckSpans(st, offsets, curve.mode) };
      });
    const net = new RoadNetwork(edges);
    net.solveClearance();
    this.network = net;
    this.clashes = [...net.clashes];
    this.edited = new Set(
      this.edits.list.filter((e) => e.op === 'editRoad' && e.curve).map((e) => (e as { target: string }).target),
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
