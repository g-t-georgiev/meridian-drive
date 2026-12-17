/**
 * The edits being made: an overlay (see packages/world-import/src/overlay.ts) with undo and
 * redo, and what the map needs to show them before the world is rebuilt (removed buildings,
 * painted land cover, edited road curves).
 */
import {
  addedId,
  centroidOf,
  pointInPolygon,
  OVERLAY_SCHEMA_VERSION,
  sampleCurve,
  type OverlayEdit,
  type RoadCurve,
  type WorldOverlay,
} from '@meridian/world-import/browser';

type P2 = [number, number];

export class EditStore {
  private edits: OverlayEdit[] = [];
  private readonly undone: OverlayEdit[][] = [];
  private readonly history: OverlayEdit[][] = [];
  private listeners: (() => void)[] = [];
  /** True when there are changes not yet saved. */
  dirty = false;

  constructor(overlay?: WorldOverlay) {
    if (overlay) this.edits = overlay.edits.map((e) => structuredClone(e));
  }

  get list(): readonly OverlayEdit[] {
    return this.edits;
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  private commit(next: OverlayEdit[]): void {
    this.history.push(this.edits);
    this.undone.length = 0;
    this.edits = next;
    this.changed();
  }

  private changed(): void {
    this.dirty = true;
    for (const fn of this.listeners) fn();
  }

  /** A fresh edit id with `prefix` (`landcover-3`, say). */
  nextId(prefix: string): string {
    const used = new Set(this.edits.map((e) => e.id));
    for (let k = 1; ; k++) if (!used.has(`${prefix}-${k}`)) return `${prefix}-${k}`;
  }

  add(edit: OverlayEdit): void {
    this.commit([...this.edits, edit]);
  }

  /** Replaces the edit with the same id, or adds it. */
  put(edit: OverlayEdit): void {
    const i = this.edits.findIndex((e) => e.id === edit.id);
    this.commit(i < 0 ? [...this.edits, edit] : this.edits.map((e, k) => (k === i ? edit : e)));
  }

  remove(id: string): void {
    this.commit(this.edits.filter((e) => e.id !== id));
  }

  /** The edit that changes road `target` (its shape or attributes), if any. */
  roadEdit(target: string): Extract<OverlayEdit, { op: 'editRoad' }> | undefined {
    return this.edits.find(
      (e): e is Extract<OverlayEdit, { op: 'editRoad' }> => e.op === 'editRoad' && e.target === target,
    );
  }

  /** Sets road `target`'s curve, in its existing edit or a new one. */
  setRoadCurve(target: string, curve: RoadCurve): void {
    const existing = this.roadEdit(target);
    this.put(existing ? { ...existing, curve } : { op: 'editRoad', id: this.nextId('road'), target, curve });
  }

  undo(): boolean {
    const prev = this.history.pop();
    if (!prev) return false;
    this.undone.push(this.edits);
    this.edits = prev;
    this.changed();
    return true;
  }

  redo(): boolean {
    const next = this.undone.pop();
    if (!next) return false;
    this.history.push(this.edits);
    this.edits = next;
    this.changed();
    return true;
  }

  toOverlay(): WorldOverlay {
    return { schemaVersion: OVERLAY_SCHEMA_VERSION, edits: this.edits.map((e) => structuredClone(e)) };
  }

  /** What the map shows for the edits before a rebuild. */
  preview(): EditPreview {
    const removedBuildings = new Set<string>();
    const removedRoads = new Set<string>();
    const removedAreas = new Set<string>();
    const landcover: { id: string; kind: string; outline: P2[]; clearBuildings: boolean; clearAreas: boolean }[] = [];
    const buildings: { id: string; outline: P2[]; height: number }[] = [];
    const curves = new Map<string, { edit: string; points: P2[]; handles: P2[] }>();
    const junctions: P2[] = [];
    for (const e of this.edits) {
      switch (e.op) {
        case 'splitRoad':
          junctions.push(e.at);
          break;
        case 'addJunction':
          junctions.push(e.pos);
          break;
        case 'removeBuilding':
          removedBuildings.add(e.target);
          break;
        case 'removeRoad':
          removedRoads.add(e.target);
          break;
        case 'removeArea':
          removedAreas.add(e.target);
          break;
        case 'landcover':
          landcover.push({
            id: addedId(e.id),
            kind: e.kind,
            outline: e.outline,
            clearBuildings: e.clear?.buildings ?? true,
            clearAreas: e.clear?.areas ?? true,
          });
          break;
        case 'addBuilding':
          buildings.push({ id: addedId(e.id), outline: e.outline, height: e.height });
          break;
        case 'editRoad':
        case 'addRoad':
          if (e.curve && e.curve.plan.length >= 2) {
            const pts = sampleCurve(e.curve.plan.map(([x, z]) => ({ x, z })));
            curves.set(e.op === 'editRoad' ? e.target : addedId(e.id), {
              edit: e.id,
              points: pts.map((p) => [p.x, p.z]),
              handles: e.curve.plan,
            });
          }
          break;
      }
    }
    const polys = (key: 'clearBuildings' | 'clearAreas') =>
      landcover.filter((l) => l[key]).map((l) => l.outline.map(([x, z]) => ({ x, z })));
    const [clearB, clearA] = [polys('clearBuildings'), polys('clearAreas')];
    const clearedBy = (outline: readonly (readonly number[])[], by: { x: number; z: number }[][]) => {
      if (!by.length) return false;
      const c = centroidOf(outline.map((p) => ({ x: p[0], z: p[1] })));
      return by.some((poly) => pointInPolygon(c, poly));
    };
    return {
      removedBuildings,
      removedRoads,
      removedAreas,
      landcover,
      buildings,
      curves,
      junctions,
      hidesBuilding: (id, outline) => removedBuildings.has(id) || clearedBy(outline, clearB),
      hidesArea: (id, outline) => removedAreas.has(id) || clearedBy(outline, clearA),
    };
  }
}

export interface EditPreview {
  removedBuildings: Set<string>;
  removedRoads: Set<string>;
  removedAreas: Set<string>;
  landcover: { id: string; kind: string; outline: P2[]; clearBuildings: boolean; clearAreas: boolean }[];
  buildings: { id: string; outline: P2[]; height: number }[];
  /** Edited or added roads' sampled centrelines and handles, by road id. */
  curves: Map<string, { edit: string; points: P2[]; handles: P2[] }>;
  /** Where the edits split roads or add junctions (they take effect at the next rebuild). */
  junctions: P2[];
  /** Whether the edits remove this building or area (directly, or by land cover that clears it). */
  hidesBuilding(id: string, outline: readonly (readonly number[])[]): boolean;
  hidesArea(id: string, outline: readonly (readonly number[])[]): boolean;
}
