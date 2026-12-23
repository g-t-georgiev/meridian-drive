/**
 * On-screen controls for touch screens. They press the same keys the keyboard does, so
 * everything downstream (driver controls with their ramps, the HUD keys, the race keys)
 * works unchanged:
 *
 *   bottom left:  ◀ ▶ steer              bottom right: brake, throttle
 *   above them:   handbrake               top right:    race (R), telemetry (T)
 *
 * Several fingers at once are fine (steer and throttle together). `TouchSource` keeps
 * which finger holds which key; `TouchControlsView` draws the buttons and feeds it.
 */
import type { InputSource } from './input.ts';

export class TouchSource implements InputSource {
  /** Key held per pointer id. */
  private readonly held = new Map<number, string>();

  press(pointer: number, code: string): void {
    this.held.set(pointer, code);
  }

  /** The finger moved onto another button (or off them all: `undefined`). */
  move(pointer: number, code: string | undefined): void {
    if (!this.held.has(pointer)) return;
    if (code) this.held.set(pointer, code);
    else this.held.delete(pointer);
  }

  release(pointer: number): void {
    this.held.delete(pointer);
  }

  releaseAll(): void {
    this.held.clear();
  }

  isDown(code: string): boolean {
    for (const c of this.held.values()) if (c === code) return true;
    return false;
  }

  gamepads(): readonly (Gamepad | null)[] {
    return [];
  }
}

/** Keys from any of several sources (the keyboard and the touch controls). */
export class CombinedSource implements InputSource {
  private readonly sources: InputSource[];

  constructor(...sources: InputSource[]) {
    this.sources = sources;
  }

  isDown(code: string): boolean {
    return this.sources.some((s) => s.isDown(code));
  }

  gamepads(): readonly (Gamepad | null)[] {
    for (const s of this.sources) {
      const pads = s.gamepads();
      if (pads.some((p) => p)) return pads;
    }
    return [];
  }
}

const BUTTONS: { code: string; label: string; cls: string }[] = [
  { code: 'ArrowLeft', label: '◀', cls: 'steer left' },
  { code: 'ArrowRight', label: '▶', cls: 'steer right' },
  { code: 'ArrowDown', label: 'BRAKE', cls: 'pedal brake' },
  { code: 'ArrowUp', label: 'GO', cls: 'pedal throttle' },
  { code: 'Space', label: 'HAND', cls: 'hand' },
  { code: 'KeyR', label: 'RACE', cls: 'small t-race' },
  { code: 'KeyT', label: 'DATA', cls: 'small t-data' },
];

const CSS = `
.touch { position: fixed; inset: 0; pointer-events: none; user-select: none; -webkit-user-select: none;
  font: 700 14px/1 system-ui, sans-serif; color: #fff; }
.touch button { position: absolute; pointer-events: auto; touch-action: none; border: 2px solid #ffffff99;
  background: #0b0d1099; color: inherit; font: inherit; border-radius: 16px; }
.touch button.on { background: #5b6672cc; border-color: #fff; }
.touch .steer { bottom: 24px; width: 88px; height: 88px; font-size: 28px; }
.touch .left { left: 20px; }
.touch .right { left: 124px; }
.touch .pedal { bottom: 24px; width: 92px; height: 120px; }
.touch .throttle { right: 20px; }
.touch .brake { right: 128px; height: 92px; }
.touch .hand { right: 128px; bottom: 132px; width: 92px; height: 48px; font-size: 12px; }
.touch .small { top: 12px; width: 64px; height: 40px; font-size: 12px; border-radius: 10px; }
.touch .t-race { right: 12px; }
.touch .t-data { right: 84px; }
@media (max-width: 480px) {
  .touch .steer { width: 64px; height: 64px; bottom: 20px; }
  .touch .left { left: 12px; }
  .touch .right { left: 84px; }
  .touch .pedal { width: 72px; height: 100px; bottom: 20px; }
  .touch .throttle { right: 12px; }
  .touch .brake { right: 92px; height: 72px; }
  .touch .hand { right: 92px; bottom: 100px; width: 72px; }
}
/* The rest of the HUD makes room: EVENTS joins the button row, and the speed readout is a
   small one under it (upright phones: above the pedals, with the button row below the race time and splits), without the pedal bars and assists. */
body.touch-on .events-button { top: 12px; right: 156px; height: 40px; border-radius: 10px; }
body.touch-on .events-list { top: 60px; }
body.touch-on .hud { top: 60px; bottom: auto; right: 12px; padding: 8px 12px; }
body.touch-on .hud .speed { font-size: 36px; }
body.touch-on .hud .gear { font-size: 28px; }
body.touch-on .hud .rpm { width: 160px; }
body.touch-on .hud .pedals, body.touch-on .hud .assists { display: none; }
body.touch-on .telemetry { left: 12px; right: auto; }
body.touch-on .events-near { width: max-content; max-width: 360px; box-sizing: border-box; }
@media (max-width: 480px) {
  .touch .small { top: 190px; }
  body.touch-on #status { display: none; }
  body.touch-on .events-button { top: 190px; }
  body.touch-on .race .result { margin-top: 146px; }
  body.touch-on .events-list, body.touch-on .telemetry { top: 238px; }
  body.touch-on .hud { top: auto; bottom: 164px; }
  body.touch-on .events-near { bottom: 260px; max-width: 92vw; }
}
`;

export class TouchControlsView {
  readonly source = new TouchSource();
  private readonly root: HTMLDivElement;

  constructor(doc: Document) {
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.append(style);
    this.root = doc.createElement('div');
    this.root.className = 'touch';
    const byCode = new Map<string, HTMLButtonElement>();
    for (const b of BUTTONS) {
      const el = doc.createElement('button');
      el.className = b.cls;
      el.textContent = b.label;
      el.dataset.code = b.code;
      byCode.set(b.code, el);
      this.root.append(el);
    }
    const refresh = () => {
      for (const [code, el] of byCode) el.classList.toggle('on', this.source.isDown(code));
    };
    const codeAt = (x: number, y: number) =>
      (doc.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('.touch button')?.dataset.code;
    this.root.addEventListener('pointerdown', (e) => {
      const code = (e.target as HTMLElement).closest<HTMLElement>('button')?.dataset.code;
      if (!code) return;
      e.preventDefault();
      this.source.press(e.pointerId, code);
      refresh();
    });
    // Sliding a finger from one button to the next (steer left to right) follows it.
    doc.addEventListener('pointermove', (e) => {
      this.source.move(e.pointerId, codeAt(e.clientX, e.clientY));
      refresh();
    });
    for (const type of ['pointerup', 'pointercancel'] as const)
      doc.addEventListener(type, (e) => {
        this.source.release(e.pointerId);
        refresh();
      });
    doc.defaultView?.addEventListener('blur', () => {
      this.source.releaseAll();
      refresh();
    });
    doc.body.append(this.root);
    doc.body.classList.add('touch-on');
  }
}
