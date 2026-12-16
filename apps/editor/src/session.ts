/**
 * The editor's model, apart from the DOM: the world, the edits, the selected road and its
 * handles, and the validation (clearance clashes with the edits applied). The UI in main.ts
 * drives it; tests drive it directly.
 */
import {
  CLEARANCE,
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
        return { ...e, points: line.map((p, i): P3 => [p[0], ys[i], p[1]]) };
      });
    const net = new RoadNetwork(edges);
    net.solveClearance();
    this.clashes = [...net.clashes];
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
