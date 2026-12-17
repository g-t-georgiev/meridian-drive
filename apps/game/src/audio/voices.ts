/**
 * Pedestrians' voices in the game (layer 5, docs/pedestrians.md): the crowd's shouts, bangs
 * and knocks are queued as requests; the voice system has the bank's director pick what is
 * heard and plays it, placed in 3D around the camera. Every line is made at start (the bank's
 * placeholders are sfxr) or, for recordings, fetched and decoded in the background.
 */
import {
  lineSets,
  renderSource,
  type SoundSource,
  type VoiceBank,
  type VoicePlay,
  type VoiceRequest,
} from '@meridian/audio';

/** What the voice system plays through: Web Audio, or a test double. */
export interface VoiceSink {
  /** Seconds a line of a set (`lineSet`) lasts at rate 1, once known. */
  length(set: string, line: number): number;
  play(p: VoicePlay): void;
  /** The listener: where it is and the way it faces (on the ground). */
  listen(x: number, y: number, z: number, fx: number, fz: number): void;
}

/** Barks, bangs and knocks asked for during a tick, heard at the end of the frame. */
export class VoiceRequests {
  private queue: VoiceRequest[] = [];

  push(r: VoiceRequest): void {
    this.queue.push(r);
  }

  drain(): VoiceRequest[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }
}

export class WebVoiceOutput implements VoiceSink {
  private readonly context: AudioContext;
  private readonly bus: GainNode;
  private readonly bank: VoiceBank;
  private readonly lines = new Map<string, (AudioBuffer | undefined)[]>();

  /** Plays into `destination` (the car bank's master, so the volume keys work on both). */
  constructor(bank: VoiceBank, context: AudioContext, destination: AudioNode, resolve: (path: string) => string) {
    this.bank = bank;
    this.context = context;
    this.bus = context.createGain();
    this.bus.gain.value = bank.master;
    this.bus.connect(destination);
    for (const [set, lines] of lineSets(bank)) {
      const buffers: (AudioBuffer | undefined)[] = lines.map(() => undefined);
      this.lines.set(set, buffers);
      lines.forEach((src, i) => void this.load(src, resolve).then((b) => (buffers[i] = b)));
    }
  }

  private async load(src: SoundSource, resolve: (path: string) => string): Promise<AudioBuffer | undefined> {
    const made = renderSource(src, this.context.sampleRate);
    if (made) {
      const buffer = this.context.createBuffer(1, made.samples.length, made.sampleRate);
      buffer.copyToChannel(made.samples as Float32Array<ArrayBuffer>, 0);
      return buffer;
    }
    if (src.kind !== 'file') return undefined;
    for (const path of [src.path, ...(src.fallback ?? [])]) {
      try {
        const response = await fetch(resolve(path));
        if (response.ok) return await this.context.decodeAudioData(await response.arrayBuffer());
      } catch {
        // The next encoding.
      }
    }
    console.warn(`voice bank ${this.bank.id}: could not load ${src.path}`);
    return undefined;
  }

  length(set: string, line: number): number {
    return this.lines.get(set)?.[line]?.duration ?? 1;
  }

  play(p: VoicePlay): void {
    const buffer = this.lines.get(p.set)?.[p.line];
    if (!buffer || this.context.state !== 'running') return;
    const ctx = this.context;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = p.rate;
    const gain = ctx.createGain();
    gain.gain.value = p.gain;
    const panner = new PannerNode(ctx, {
      panningModel: 'equalpower',
      distanceModel: 'inverse',
      refDistance: this.bank.refDistance,
      rolloffFactor: 1,
      positionX: p.x,
      positionY: p.y,
      positionZ: p.z,
    });
    source.connect(gain).connect(panner).connect(this.bus);
    source.onended = () => panner.disconnect();
    source.start();
  }

  listen(x: number, y: number, z: number, fx: number, fz: number): void {
    const l = this.context.listener;
    const t = this.context.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(x, t);
      l.positionY.setValueAtTime(y, t);
      l.positionZ.setValueAtTime(z, t);
      l.forwardX.setValueAtTime(fx, t);
      l.forwardY.setValueAtTime(0, t);
      l.forwardZ.setValueAtTime(fz, t);
      l.upX.setValueAtTime(0, t);
      l.upY.setValueAtTime(1, t);
      l.upZ.setValueAtTime(0, t);
    } else {
      // Firefox before 128: the old setters.
      l.setPosition(x, y, z);
      l.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }
}
