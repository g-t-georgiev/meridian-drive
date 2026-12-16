/**
 * One-shot sound triggers raised during a frame (race countdown, gates, finish…), played by
 * the audio system at the end of it. Anything can raise one; nothing waits for the sound.
 */
import type { Trigger } from '@meridian/audio';

export class SoundTriggers {
  private queue: Trigger[] = [];

  fire(trigger: Trigger): void {
    this.queue.push(trigger);
  }

  /** The triggers raised since the last drain, in order. */
  drain(): Trigger[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }
}
