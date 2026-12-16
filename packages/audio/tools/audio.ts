/**
 * Sound tools: `vp run --filter @meridian/audio audio -- <command> …`
 *
 *   check <bank.json>…                      validate banks (version 1 banks are migrated)
 *   render <bank.json> <cue|event> <out.wav> [--layer N] [--rate 48000]
 *                                           render a made sound (synth graph, preset, sfxr) to listen to
 *   import-wav <in.wav> <name> --licence <id> [--formats opus,m4a] [--dir content/audio/sounds]
 *                                           transcode a WAV with ffmpeg (Ogg Opus, and AAC for Safari),
 *                                           read its loop points, print the bank source to paste
 *   import-sfxr <sound.json>                a jsfxr / sfxr.me export as a bank source to paste
 *   migrate <bank.json>                     rewrite a version 1 bank as version 2
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { encodeWav, importSfxr, importWav, parseSoundBank, renderSource, type SoundBank } from '../src/index.ts';

const root = resolve(import.meta.dirname, '../../..');
const contentAudio = join(root, 'content/audio');
const [command, ...args] = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const [, value] = args.splice(i, 2);
  return value;
};
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const readBank = (path: string): SoundBank => parseSoundBank(JSON.parse(readFileSync(path, 'utf8')));

switch (command) {
  case 'check': {
    if (!args.length) fail('check <bank.json>…');
    for (const path of args) {
      const bank = readBank(path);
      console.log(
        `${path}: ${bank.id}, ${Object.keys(bank.cues).length} cues, ${Object.keys(bank.events ?? {}).length} events`,
      );
    }
    break;
  }
  case 'render': {
    const layer = Number(option('layer', '0'));
    const rate = Number(option('rate', '48000'));
    const [bankPath, id, out] = args;
    if (!out) fail('render <bank.json> <cue|event> <out.wav> [--layer N] [--rate 48000]');
    const bank = readBank(bankPath);
    const cue = bank.cues[id];
    const l = cue?.layers[layer];
    const source = l?.source ?? bank.events?.[id]?.source;
    if (!source) fail(`${bank.id} has no cue or event ${id} (layer ${layer})`);
    const made = renderSource(source!, rate, l?.at);
    if (!made) fail(`${id} is a file (${source!.kind === 'file' ? source!.path : ''}): nothing to render`);
    writeFileSync(out, encodeWav(made!.samples, made!.sampleRate));
    console.log(`${out}: ${(made!.samples.length / made!.sampleRate).toFixed(2)} s at ${made!.sampleRate} Hz`);
    break;
  }
  case 'import-wav': {
    const licence = option('licence') ?? fail('import-wav needs --licence (an SPDX id, e.g. CC0-1.0)');
    const formats = (option('formats', 'opus,m4a') ?? '').split(',').filter(Boolean);
    const dir = resolve(option('dir', join(contentAudio, 'sounds'))!);
    const [input, name] = args;
    if (!name) fail('import-wav <in.wav> <name> --licence <id> [--formats opus,m4a] [--dir …]');
    const ffmpeg = spawnSync('ffmpeg', ['-version']);
    if (ffmpeg.error) fail('ffmpeg is needed to transcode (https://ffmpeg.org)');
    mkdirSync(dir, { recursive: true });
    const codec: Record<string, string[]> = {
      opus: ['-c:a', 'libopus', '-b:a', '96k'],
      ogg: ['-c:a', 'libvorbis', '-q:a', '5'],
      m4a: ['-c:a', 'aac', '-b:a', '128k'],
      wav: ['-c:a', 'pcm_s16le'],
    };
    const paths = formats.map((f) => {
      if (!codec[f]) fail(`unknown format ${f} (opus, ogg, m4a, wav)`);
      const out = join(dir, `${name}.${f}`);
      const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', input, '-ac', '1', ...codec[f], out], {
        stdio: 'inherit',
      });
      if (r.status !== 0) fail(`ffmpeg failed on ${f}`);
      return relative(contentAudio, out).replaceAll('\\', '/');
    });
    const source = importWav(new Uint8Array(readFileSync(input)), paths[0], licence);
    const out = paths.length > 1 ? { ...source, fallback: paths.slice(1) } : source;
    console.log(JSON.stringify(out, null, 2));
    console.error(
      `\nwrote ${paths.join(', ')} in ${relative(root, dir)}; credit ${basename(input)} in DATA_SOURCES.md`,
    );
    break;
  }
  case 'import-sfxr': {
    if (!args[0]) fail('import-sfxr <sound.json>');
    console.log(JSON.stringify(importSfxr(readFileSync(args[0], 'utf8')), null, 2));
    break;
  }
  case 'migrate': {
    const [path] = args;
    if (!path) fail('migrate <bank.json>');
    const bank = readBank(path);
    const schema = relative(dirname(resolve(path)), join(contentAudio, 'sound-bank.schema.json')).replaceAll('\\', '/');
    writeFileSync(path, `${JSON.stringify({ $schema: schema, ...bank }, null, 2)}\n`);
    console.log(`${path}: version ${bank.schemaVersion}`);
    break;
  }
  default:
    fail('commands: check, render, import-wav, import-sfxr, migrate (see tools/audio.ts)');
}
