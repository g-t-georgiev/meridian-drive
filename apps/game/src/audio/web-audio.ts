/**
 * Plays a sound bank with Web Audio. One looped source per engine band (crossfaded by gain,
 * pitched by playback rate) through a low-pass that opens with the throttle; squeal, wind and
 * rumble loops through their own gains and filters; everything into a master gain.
 *
 * Parameters glide to their targets (`setTargetAtTime`), so a frame-rate update never clicks.
 */
import type { SoundBank, SoundSource } from './bank.ts';
import type { AudioMix } from './mix.ts';
import { engineLoop, noiseLoop, squealLoop } from './synth.ts';

/** What the audio system drives: the game's Web Audio output, or a test double. */
export interface AudioSink {
  apply(mix: AudioMix): void;
  /** Master volume 0..1, and mute. */
  setVolume(volume: number, muted: boolean): void;
}

/** Glide time constant, seconds. */
const GLIDE = 0.03;

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

export class WebAudioOutput implements AudioSink {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly engine: Voice[];
  private readonly engineFilter: BiquadFilterNode;
  private readonly squeal: Voice;
  private readonly wind: Voice & { filter: BiquadFilterNode };
  private readonly rumble: Voice & { filter: BiquadFilterNode };

  constructor(bank: SoundBank, context = new AudioContext()) {
    this.context = context;
    const ctx = context;
    this.master = ctx.createGain();
    this.master.gain.value = bank.master;
    this.master.connect(ctx.destination);

    const { engine, tyreSqueal, wind, rumble } = bank.cues;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.Q.value = 0.8;
    this.engineFilter.connect(this.master);
    this.engine = engine.bands.map((b) => this.voice(this.buffer(engine.source, b.rpm), this.engineFilter));

    this.squeal = this.voice(this.buffer(tyreSqueal.source), this.master);
    const filtered = (src: SoundSource) => {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.connect(this.master);
      return { ...this.voice(this.buffer(src), filter), filter };
    };
    this.wind = filtered(wind.source);
    this.rumble = filtered(rumble.source);
  }

  private buffer(src: SoundSource, rpm = 0): AudioBuffer {
    const rate = this.context.sampleRate;
    if (src.kind === 'file') throw new Error(`sound files aren't supported yet (${src.path})`);
    const samples =
      src.generator === 'engine'
        ? engineLoop(rate, rpm, src.cylinders, src.seconds)
        : src.generator === 'squeal'
          ? squealLoop(rate, src.seconds)
          : noiseLoop(rate, src.colour, src.seconds);
    const buf = this.context.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    return buf;
  }

  private voice(buffer: AudioBuffer, to: AudioNode): Voice {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(to);
    source.start();
    return { source, gain };
  }

  apply(mix: AudioMix): void {
    const now = this.context.currentTime;
    const to = (p: AudioParam, v: number) => p.setTargetAtTime(v, now, GLIDE);
    mix.engine.forEach((m, i) => {
      to(this.engine[i].gain.gain, m.gain);
      if (m.rate > 0) to(this.engine[i].source.playbackRate, m.rate);
    });
    to(this.engineFilter.frequency, mix.engineCutoff);
    to(this.squeal.gain.gain, mix.squeal.gain);
    to(this.squeal.source.playbackRate, mix.squeal.rate);
    to(this.wind.gain.gain, mix.wind.gain);
    to(this.wind.filter.frequency, mix.wind.cutoff);
    to(this.rumble.gain.gain, mix.rumble.gain);
    to(this.rumble.filter.frequency, mix.rumble.cutoff);
  }

  setVolume(volume: number, muted: boolean): void {
    this.master.gain.setTargetAtTime(muted ? 0 : volume, this.context.currentTime, GLIDE);
  }

  /** Browsers start audio only after a user gesture: call from a key or pointer handler. */
  resume(): void {
    if (this.context.state === 'suspended') void this.context.resume();
  }
}
