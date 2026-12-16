/**
 * HUD controls, one action per press: T (or gamepad Y) shows or hides the telemetry
 * overlay; 1, 2, 3 step ABS, TCS and ESC through off → low → high; gamepad X steps all
 * three together.
 */
import type { InputSource } from '../input.ts';
import type { AssistName } from './readout.ts';

export interface HudActions {
  toggleOverlay: boolean;
  /** Assists to step to their next level this frame. */
  cycle: AssistName[];
}

const BINDINGS: { keys: string[]; button?: number; action: 'overlay' | AssistName | 'all' }[] = [
  { keys: ['KeyT'], button: 3, action: 'overlay' },
  { keys: ['Digit1'], action: 'abs' },
  { keys: ['Digit2'], action: 'tcs' },
  { keys: ['Digit3'], action: 'esc' },
  { keys: [], button: 2, action: 'all' },
];

export class HudControls {
  private readonly source: InputSource;
  private readonly held = new Set<number>();

  constructor(source: InputSource) {
    this.source = source;
  }

  sample(): HudActions {
    const pad = this.source.gamepads().find((g) => g?.connected && g.mapping === 'standard');
    const out: HudActions = { toggleOverlay: false, cycle: [] };
    BINDINGS.forEach((b, i) => {
      const down =
        b.keys.some((k) => this.source.isDown(k)) || (b.button !== undefined && !!pad?.buttons[b.button]?.pressed);
      if (down && !this.held.has(i)) {
        if (b.action === 'overlay') out.toggleOverlay = true;
        else if (b.action === 'all') out.cycle.push('abs', 'tcs', 'esc');
        else out.cycle.push(b.action);
      }
      if (down) this.held.add(i);
      else this.held.delete(i);
    });
    return out;
  }
}
