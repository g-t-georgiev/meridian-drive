/** Writes content/audio/sound-bank.schema.json from the Zod schema (CI checks it is current). */
import { readFileSync, writeFileSync } from 'node:fs';
import { soundBankJsonSchema } from '../src/schema.ts';

const path = new URL('../../../content/audio/sound-bank.schema.json', import.meta.url);
const text = `${JSON.stringify(soundBankJsonSchema(), null, 2)}\n`;
if (process.argv.includes('--check')) {
  // Compared as data: the formatter may lay the file out differently.
  let current: unknown;
  try {
    current = JSON.parse(readFileSync(path, 'utf8'));
  } catch {}
  if (JSON.stringify(current) !== JSON.stringify(soundBankJsonSchema())) {
    console.error('content/audio/sound-bank.schema.json is out of date: run `vp run --filter @meridian/audio schema`');
    process.exit(1);
  }
  console.log('sound-bank.schema.json is current');
} else {
  writeFileSync(path, text);
  console.log(`wrote ${path.pathname}`);
}
