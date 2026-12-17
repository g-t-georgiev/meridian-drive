/**
 * Plays a sound bank with Web Audio. Each cue is a set of looped layers (one source and
 * gain each) into the cue's filter, if it has one, into the master gain; the mix sets every
 * layer's gain and playback rate and the filter's cutoff each frame, gliding so nothing
 * clicks. Events are one-shots, played on their trigger.
 *
 * Made sources (synth graphs, presets, sfxr) are rendered at start; file sources (WAV, OGG,
 * Opus) are fetched and decoded in the background, trying each fallback encoding in turn,
 * and join silently when ready. A file that fails to load is reported once and stays silent.
 */
import { renderSource, type BankMix, type SoundBank, type SoundSource } from '@meridian/audio';

/** What the audio system drives: the game's Web Audio output, or a test double. */
export interface AudioSink {
  apply(mix: BankMix): void;
  /** Plays an event (a key of the bank's `events`). */
  play(event: string): void;
  /** Master volume 0..1, and mute. */
  setVolume(volume: number, muted: boolean): void;
}

/** Glide time constant, seconds. */
const GLIDE = 0.03;

interface Voice {
  gain: GainNode;
  source?: AudioBufferSourceNode;
}

interface CueVoices {
  layers: Voice[];
  filter?: BiquadFilterNode;
}

export class WebAudioOutput implements AudioSink {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly cues = new Map<string, CueVoices>();
  private readonly events = new Map<string, { buffer?: AudioBuffer; gain: number }>();

  /** `resolve`: a bank file path (relative to content/audio) to the URL it is served at. */
  private readonly bank: SoundBank;
  private readonly resolve: (path: string) => string;

  constructor(bank: SoundBank, resolve: (path: string) => string = (path) => path, context = new AudioContext()) {
    this.bank = bank;
    this.resolve = resolve;
    this.context = context;
    this.master = context.createGain();
    this.master.gain.value = bank.master;
    this.master.connect(context.destination);

    for (const [id, cue] of Object.entries(bank.cues)) {
      let into: AudioNode = this.master;
      let filter: BiquadFilterNode | undefined;
      if (cue.filter) {
        filter = context.createBiquadFilter();
        filter.type = cue.filter.mode;
        if (cue.filter.q) filter.Q.value = cue.filter.q;
        filter.connect(this.master);
        into = filter;
      }
      const layers = cue.layers.map((layer) => {
        const gain = context.createGain();
        gain.gain.value = 0;
        gain.connect(into);
        const voice: Voice = { gain };
        void this.buffer(layer.source, layer.at).then((loaded) => {
          if (!loaded) return;
          const source = context.createBufferSource();
          source.buffer = loaded.buffer;
          source.loop = true;
          if (loaded.loop) [source.loopStart, source.loopEnd] = [loaded.loop.start, loaded.loop.end];
          source.connect(gain);
          source.start();
          voice.source = source;
        });
        return voice;
      });
      this.cues.set(id, { layers, filter });
    }
    for (const [id, event] of Object.entries(bank.events ?? {})) {
      const slot: { buffer?: AudioBuffer; gain: number } = { gain: event.gain ?? 1 };
      this.events.set(id, slot);
      void this.buffer(event.source).then((loaded) => (slot.buffer = loaded?.buffer));
    }
  }

  private async buffer(
    src: SoundSource,
    at?: number,
  ): Promise<{ buffer: AudioBuffer; loop?: { start: number; end: number } } | undefined> {
    const ctx = this.context;
    const made = renderSource(src, ctx.sampleRate, at);
    if (made) {
      const buffer = ctx.createBuffer(1, made.samples.length, made.sampleRate);
      buffer.copyToChannel(made.samples as Float32Array<ArrayBuffer>, 0);
      return { buffer };
    }
    if (src.kind !== 'file') return undefined;
    for (const path of [src.path, ...(src.fallback ?? [])]) {
      try {
        const response = await fetch(this.resolve(path));
        if (!response.ok) throw new Error(`${response.status}`);
        return { buffer: await ctx.decodeAudioData(await response.arrayBuffer()), loop: src.loop };
      } catch (e) {
        if (path === (src.fallback ?? []).at(-1) || !src.fallback?.length)
          console.warn(`sound bank ${this.bank.id}: could not load ${path}:`, e);
      }
    }
    return undefined;
  }

  apply(mix: BankMix): void {
    const now = this.context.currentTime;
    const to = (p: AudioParam, v: number) => p.setTargetAtTime(v, now, GLIDE);
    for (const [id, m] of Object.entries(mix)) {
      const cue = this.cues.get(id);
      if (!cue) continue;
      m.layers.forEach((l, k) => {
        const voice = cue.layers[k];
        to(voice.gain.gain, l.gain);
        if (voice.source && l.rate > 0) to(voice.source.playbackRate, l.rate);
      });
      if (cue.filter && m.cutoff !== undefined) to(cue.filter.frequency, m.cutoff);
    }
  }

  play(event: string): void {
    const slot = this.events.get(event);
    if (!slot?.buffer || this.context.state !== 'running') return;
    const source = this.context.createBufferSource();
    source.buffer = slot.buffer;
    const gain = this.context.createGain();
    gain.gain.value = slot.gain;
    source.connect(gain).connect(this.master);
    source.onended = () => gain.disconnect();
    source.start();
  }

  setVolume(volume: number, muted: boolean): void {
    this.master.gain.setTargetAtTime(muted ? 0 : volume, this.context.currentTime, GLIDE);
  }

  /** Where the sounds mix, before the volume: other players (the voices) play into it. */
  get output(): AudioNode {
    return this.master;
  }

  /** Browsers start audio only after a user gesture: call from a key or pointer handler. */
  resume(): void {
    if (this.context.state === 'suspended') void this.context.resume();
  }
}
