/**
 * Sound controls, one action per press: M mutes and unmutes, - and = step the master volume
 * by 10 %. The volume and mute are kept by whoever owns the store (the browser's storage).
 */
import type { InputSource } from '../input.ts';

export interface VolumeState {
  volume: number;
  muted: boolean;
}

const BINDINGS = [
  { key: 'KeyM', action: 'mute' },
  { key: 'Minus', action: 'down' },
  { key: 'NumpadSubtract', action: 'down' },
  { key: 'Equal', action: 'up' },
  { key: 'NumpadAdd', action: 'up' },
] as const;

export const VOLUME_STEP = 0.1;

export class AudioControls {
  private readonly source: InputSource;
  private readonly held = new Set<string>();
  state: VolumeState;
  /** Called after a change (to keep the setting). */
  onChange: (state: VolumeState) => void = () => {};

  constructor(source: InputSource, initial: VolumeState) {
    this.source = source;
    this.state = { ...initial };
  }

  /** Applies this frame's presses; true when the state changed. */
  sample(): boolean {
    let changed = false;
    for (const b of BINDINGS) {
      const down = this.source.isDown(b.key);
      if (down && !this.held.has(b.key)) {
        changed = true;
        const s = this.state;
        if (b.action === 'mute') s.muted = !s.muted;
        else {
          s.volume =
            Math.round(Math.min(1, Math.max(0, s.volume + (b.action === 'up' ? 1 : -1) * VOLUME_STEP)) * 10) / 10;
          s.muted = false;
        }
      }
      if (down) this.held.add(b.key);
      else this.held.delete(b.key);
    }
    if (changed) this.onChange({ ...this.state });
    return changed;
  }
}
