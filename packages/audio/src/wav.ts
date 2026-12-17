/**
 * WAV files: decodes PCM (8, 16, 24, 32-bit) and 32-bit float WAVs, including the loop
 * points a sampler or editor stores in the `smpl` chunk; encodes 16-bit PCM (to listen to a
 * rendered synth graph or sfxr sound). `importWav` turns a file into a bank source.
 */
import type { SoundSource } from './schema.ts';

export interface DecodedWav {
  sampleRate: number;
  /** One array per channel, -1..1. */
  channels: Float32Array[];
  /** Loop points from the `smpl` chunk, seconds (the first loop). */
  loop?: { start: number; end: number };
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let format: { code: number; channels: number; rate: number; bits: number } | undefined;
  let data: { at: number; size: number } | undefined;
  let loop: { start: number; end: number } | undefined;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === 'fmt ') {
      let code = view.getUint16(body, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the sub-format GUID's first two bytes.
      if (code === 0xfffe && size >= 26) code = view.getUint16(body + 24, true);
      format = {
        code,
        channels: view.getUint16(body + 2, true),
        rate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') data = { at: body, size: Math.min(size, bytes.length - body) };
    else if (id === 'smpl' && size >= 36 + 24 && view.getUint32(body + 28, true) > 0) {
      // The first sample loop: start and end, in sample frames (end inclusive).
      loop = { start: view.getUint32(body + 36 + 8, true), end: view.getUint32(body + 36 + 12, true) + 1 };
    }
    at = body + size + (size & 1);
  }
  if (!format || !data) throw new Error('WAV without fmt or data');
  const { code, channels: n, rate, bits } = format;
  if (!(code === 1 || (code === 3 && bits === 32))) throw new Error(`unsupported WAV format ${code} (${bits}-bit)`);
  const width = bits / 8;
  const frames = Math.floor(data.size / (width * n));
  const channels = Array.from({ length: n }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < n; c++) {
      const at = data.at + (f * n + c) * width;
      channels[c][f] =
        code === 3
          ? view.getFloat32(at, true)
          : bits === 8
            ? (view.getUint8(at) - 128) / 128
            : bits === 16
              ? view.getInt16(at, true) / 32768
              : bits === 24
                ? (view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608
                : view.getInt32(at, true) / 2147483648;
    }
  return {
    sampleRate: rate,
    channels,
    loop:
      loop && loop.end > loop.start ? { start: loop.start / rate, end: Math.min(loop.end, frames) / rate } : undefined,
  };
}

/** Mono samples as a 16-bit PCM WAV, with a `smpl` loop when given (seconds). */
export function encodeWav(
  samples: Float32Array,
  sampleRate: number,
  loop?: { start: number; end: number },
): Uint8Array {
  const dataSize = samples.length * 2;
  const smplSize = loop ? 36 + 24 : 0;
  const size = 12 + 24 + 8 + dataSize + (loop ? 8 + smplSize : 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  put(0, 'RIFF');
  view.setUint32(4, size - 8, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  if (loop) {
    const at = 44 + dataSize;
    put(at, 'smpl');
    view.setUint32(at + 4, smplSize, true);
    view.setUint32(at + 8 + 12, Math.round(1e9 / sampleRate), true); // sample period, ns
    view.setUint32(at + 8 + 16, 60, true); // MIDI unity note
    view.setUint32(at + 8 + 28, 1, true); // one loop
    view.setUint32(at + 8 + 36 + 8, Math.round(loop.start * sampleRate), true);
    view.setUint32(at + 8 + 36 + 12, Math.round(loop.end * sampleRate) - 1, true);
  }
  return bytes;
}

/** Channels mixed to one. */
export function toMono(wav: DecodedWav): Float32Array {
  if (wav.channels.length === 1) return wav.channels[0];
  const out = new Float32Array(wav.channels[0].length);
  for (const c of wav.channels) for (let i = 0; i < out.length; i++) out[i] += c[i] / wav.channels.length;
  return out;
}

/** A bank file source for a WAV at `path` (as the bank will name it), with its loop points. */
export function importWav(bytes: Uint8Array, path: string, licence: string): Extract<SoundSource, { kind: 'file' }> {
  const wav = decodeWav(bytes);
  const round = (s: number) => Math.round(s * 1e5) / 1e5;
  return {
    kind: 'file',
    path,
    ...(wav.loop ? { loop: { start: round(wav.loop.start), end: round(wav.loop.end) } } : {}),
    licence,
  };
}
