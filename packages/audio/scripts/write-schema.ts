/** Writes content/audio's bank schemas from the Zod schemas (CI checks they are current). */
import { readFileSync, writeFileSync } from 'node:fs';
import { soundBankJsonSchema } from '../src/schema.ts';
import { voiceBankJsonSchema } from '../src/voices.ts';

const files: [string, Record<string, unknown>][] = [
  ['sound-bank.schema.json', soundBankJsonSchema()],
  ['voice-bank.schema.json', voiceBankJsonSchema()],
];
let stale = false;
for (const [name, schema] of files) {
  const path = new URL(`../../../content/audio/${name}`, import.meta.url);
  if (process.argv.includes('--check')) {
    // Compared as data: the formatter may lay the file out differently.
    let current: unknown;
    try {
      current = JSON.parse(readFileSync(path, 'utf8'));
    } catch {}
    if (JSON.stringify(current) !== JSON.stringify(schema)) {
      console.error(`content/audio/${name} is out of date: run \`vp run --filter @meridian/audio schema\``);
      stale = true;
    } else console.log(`${name} is current`);
  } else {
    writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
    console.log(`wrote ${path.pathname}`);
  }
}
if (stale) process.exit(1);
