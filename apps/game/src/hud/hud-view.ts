/**
 * The HUD in the DOM: speed, gear and an rpm bar with its redline and shift light at the
 * bottom right, assist lights beside them, and the telemetry overlay (one row per wheel)
 * at the right, under the EVENTS button. Elements are built once; each frame only changes text and styles.
 * The `--hud-*` colours, shared by every HUD view, are in index.html.
 */
import type { HudReadout } from './readout.ts';

/** Anything that can show a readout (the DOM view, or a test double). */
export interface HudSink {
  show(readout: HudReadout, overlay: boolean): void;
}

const CSS = `
.hud { position: fixed; right: 18px; bottom: 32px; pointer-events: none; padding: 10px 14px;
  background: var(--hud-panel); color: var(--hud-text); border-radius: 10px; font-variant-numeric: tabular-nums;
  text-align: right; }
.hud .speed { font: 600 52px/1 system-ui, sans-serif; }
.hud .unit { font-size: 13px; color: var(--hud-muted); margin-left: 4px; }
.hud .gear { display: inline-block; min-width: 1.2em; margin-left: 14px; font: 700 40px/1 system-ui, sans-serif;
  text-align: center; }
.hud .rpm { position: relative; width: 240px; height: 8px; margin: 8px 0 0 auto; background: #ffffff33; border-radius: 4px;
  overflow: hidden; }
.hud .rpm i { position: absolute; inset: 0 auto 0 0; background: #e8edf2; border-radius: 4px; }
.hud .rpm b { position: absolute; top: 0; bottom: 0; right: 0; background: #ff5b4599; }
.hud.shift .rpm i { background: #ff5b45; }
.hud .pedals { display: flex; gap: 4px; justify-content: flex-end; margin-top: 6px; }
.hud .pedals span { width: 117px; height: 4px; background: #ffffff33; position: relative; }
.hud .pedals i { position: absolute; inset: 0 auto 0 0; }
.hud .assists { margin-top: 8px; display: flex; gap: 6px; justify-content: flex-end; font: 600 11px/1 system-ui; }
.hud .assists span { padding: 3px 6px; border-radius: 3px; border: 1px solid #ffffff40; color: var(--hud-muted); }
.hud .assists span.on { color: var(--hud-text); border-color: #ffffff99; }
.hud .assists span.act { background: #f0b429; color: #111; border-color: #f0b429; }
.telemetry { position: fixed; right: 12px; top: 128px; pointer-events: none; background: var(--hud-panel); color: var(--hud-text); padding: 8px 10px;
  border-radius: 6px; font: 12px/1.5 ui-monospace, monospace; font-variant-numeric: tabular-nums; }
.telemetry table { border-collapse: collapse; }
.telemetry th, .telemetry td { padding: 0 6px; text-align: right; }
.telemetry th { font-weight: 600; color: var(--hud-muted); }
.telemetry tr.slide td { color: #f0b429; }
.telemetry tr.air td { opacity: .45; }
.telemetry .hint { color: var(--hud-muted); margin-top: 4px; }
`;

const COLUMNS = ['', 'slip', 'angle', 'load kN', 'temp °C', 'wear', 'surface'] as const;

export class HudView implements HudSink {
  private readonly root: HTMLDivElement;
  private readonly speed: HTMLSpanElement;
  private readonly gear: HTMLSpanElement;
  private readonly rpm: HTMLElement;
  private readonly redline: HTMLElement;
  private readonly throttle: HTMLElement;
  private readonly brake: HTMLElement;
  private readonly assists: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private readonly rows: HTMLTableRowElement[] = [];
  private readonly body: HTMLTableSectionElement;

  constructor(doc: Document) {
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    this.root = el(doc, 'div', 'hud');
    const top = el(doc, 'div');
    this.speed = el(doc, 'span', 'speed');
    const unit = el(doc, 'span', 'unit');
    unit.textContent = 'km/h';
    this.gear = el(doc, 'span', 'gear');
    top.append(this.speed, unit, this.gear);
    const rpm = el(doc, 'div', 'rpm');
    this.rpm = el(doc, 'i');
    this.redline = el(doc, 'b');
    rpm.append(this.redline, this.rpm);
    const pedals = el(doc, 'div', 'pedals');
    [this.brake, this.throttle] = ['#d33a2c', '#4cbb6c'].map((colour) => {
      const bar = el(doc, 'span');
      const fill = el(doc, 'i');
      fill.style.background = colour;
      bar.append(fill);
      pedals.append(bar);
      return fill;
    });
    this.assists = el(doc, 'div', 'assists');
    this.root.append(top, rpm, pedals, this.assists);

    this.overlay = el(doc, 'div', 'telemetry');
    const table = el(doc, 'table');
    const head = table.createTHead().insertRow();
    for (const c of COLUMNS) {
      const th = el(doc, 'th');
      th.textContent = c;
      head.append(th);
    }
    this.body = table.createTBody();
    const hint = el(doc, 'div', 'hint');
    hint.textContent = 'T hide · 1 ABS · 2 TCS · 3 ESC';
    this.overlay.append(table, hint);
    this.overlay.style.display = 'none';
    doc.body.append(this.root, this.overlay);
  }

  show(r: HudReadout, overlay: boolean): void {
    this.speed.textContent = String(r.speedKmh);
    this.gear.textContent = r.gear;
    this.rpm.style.width = `${(r.rpmFraction * 100).toFixed(1)}%`;
    this.redline.style.width = `${((1 - r.redlineFraction) * 100).toFixed(1)}%`;
    this.root.classList.toggle('shift', r.shiftLight);
    this.throttle.style.width = `${(r.throttle * 100).toFixed(0)}%`;
    this.brake.style.width = `${(r.brake * 100).toFixed(0)}%`;
    const labels = r.assists.map((a) => `${a.name.toUpperCase()} ${a.level}`);
    if (this.assists.childElementCount !== labels.length)
      this.assists.replaceChildren(...labels.map(() => el(this.root.ownerDocument, 'span')));
    r.assists.forEach((a, i) => {
      const span = this.assists.children[i] as HTMLSpanElement;
      span.textContent = labels[i];
      span.className = `${a.level !== 'off' ? 'on' : ''} ${a.active ? 'act' : ''}`;
    });

    this.overlay.style.display = overlay ? '' : 'none';
    if (!overlay) return;
    while (this.rows.length < r.wheels.length) {
      const row = this.body.insertRow();
      for (let c = 0; c < COLUMNS.length; c++) row.insertCell();
      this.rows.push(row);
    }
    r.wheels.forEach((w, i) => {
      const row = this.rows[i];
      const values = [w.name, w.slipRatio, w.slipAngle, w.load, w.temp, w.wear, w.surface];
      values.forEach((v, c) => {
        if (row.cells[c].textContent !== v) row.cells[c].textContent = v;
      });
      row.className = w.airborne ? 'air' : w.sliding ? 'slide' : '';
    });
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (className) e.className = className;
  return e;
}
