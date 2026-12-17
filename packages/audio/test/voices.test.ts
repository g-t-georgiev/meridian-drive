import { describe, expect, test } from 'vite-plus/test';
import bankFile from '../../../content/audio/voices.json' with { type: 'json' };
import schemaFile from '../../../content/audio/voice-bank.schema.json' with { type: 'json' };
import {
  BARK_KINDS,
  IMPACT_KINDS,
  lineSets,
  parseVoiceBank,
  renderSource,
  VoiceDirector,
  voiceBankJsonSchema,
  type VoiceBank,
} from '../src/index.ts';

const bank = parseVoiceBank(bankFile);

/** A bank with fixed numbers to test the director against. */
function testBank(over: Partial<VoiceBank['barks']['scream']> = {}): VoiceBank {
  const line = bank.barks.scream!.lines[0];
  const bark = { lines: [line, line, line], gain: 1, range: 50, cooldown: 3, ...over };
  return {
    ...bank,
    maxVoices: 2,
    refDistance: 5,
    barks: { scream: bark, angry: { ...bark, cooldown: 0 } },
    impacts: { bang: { lines: [line], gain: 1, range: 20 } },
  };
}

describe('pedestrian voices', () => {
  test('the bank parses, its schema file is current, and it has every kind', () => {
    expect(schemaFile).toEqual(JSON.parse(JSON.stringify(voiceBankJsonSchema())));
    for (const k of BARK_KINDS) expect(bank.barks[k], k).toBeDefined();
    for (const k of IMPACT_KINDS) expect(bank.impacts[k], k).toBeDefined();
    expect(() => parseVoiceBank({ ...bankFile, maxVoices: 0 })).toThrow(/maxVoices/);
  });

  test('every line renders: short, and not silent', () => {
    for (const slot of [...Object.values(bank.barks), ...Object.values(bank.impacts)])
      for (const src of slot!.lines) {
        const r = renderSource(src, 44100)!;
        const seconds = r.samples.length / r.sampleRate;
        expect(seconds).toBeGreaterThan(0.05);
        expect(seconds).toBeLessThan(3);
        expect(r.samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeGreaterThan(0.05);
      }
  });

  test('a pedestrian keeps its voice, within its pitch range', () => {
    const d = new VoiceDirector(bank);
    const ids = new Set<string>();
    for (let id = 1; id <= 60; id++) {
      const { voice, pitch } = d.voiceOf(id);
      expect(d.voiceOf(id)).toEqual({ voice, pitch });
      expect(pitch).toBeGreaterThanOrEqual(voice.pitch[0]);
      expect(pitch).toBeLessThanOrEqual(voice.pitch[1]);
      ids.add(voice.id);
    }
    expect(ids.size).toBe(bank.voices.length);
  });

  test('cooldowns, range, distance gain and the number of voices', () => {
    const d = new VoiceDirector(testBank(), () => 0.5);
    const at = (source: number, x: number, kind: 'scream' | 'angry' | 'bang' = 'scream') => ({ kind, source, x, z: 0 });
    // Out of range: not heard.
    expect(d.pick([at(1, 60)], 0, 0, 0)).toEqual([]);
    const first = d.pick([at(1, 10)], 0, 0, 0);
    expect(first).toHaveLength(1);
    expect(first[0].distanceGain).toBeCloseTo(0.5);
    // The same pedestrian, within its cooldown: not again; another one: yes.
    expect(d.pick([at(1, 10)], 1, 0, 0)).toEqual([]);
    expect(d.pick([at(2, 10)], 1, 0, 0)).toHaveLength(1);
    expect(d.pick([at(1, 10)], 3.1, 0, 0)).toHaveLength(1);
    // At most two at once, the nearest first.
    const many = d.pick([at(10, 30, 'angry'), at(11, 4, 'angry'), at(12, 8, 'angry')], 10, 0, 0);
    expect(many.map((p) => p.x)).toEqual([4, 8]);
    // Once those end, room again; a nearer one replaces the furthest playing.
    expect(d.pick([at(13, 20, 'angry')], 10.2, 0, 0)).toEqual([]);
    expect(d.pick([at(14, 2, 'angry')], 10.2, 0, 0)).toHaveLength(1);
    expect(d.pick([at(13, 20, 'angry')], 11, 0, 0)).toHaveLength(1);
  });

  test('never the same line twice running, and some lines left unsaid by chance', () => {
    const d = new VoiceDirector(testBank({ cooldown: 0 }));
    let last = -1;
    for (let k = 0; k < 30; k++) {
      const [p] = d.pick([{ kind: 'scream', source: k, x: 0, z: 0 }], k * 10, 0, 0);
      expect(p.line).not.toBe(last);
      last = p.line;
    }
    const half = new VoiceDirector(testBank({ cooldown: 0, chance: 0.5 }));
    let said = 0;
    for (let k = 0; k < 200; k++) said += half.pick([{ kind: 'scream', source: k, x: 0, z: 0 }], k * 10, 0, 0).length;
    expect(said).toBeGreaterThan(60);
    expect(said).toBeLessThan(140);
  });

  test("a voice's own recorded lines are said as recorded; other voices keep the pitched ones", () => {
    const own = testBank({ cooldown: 0 });
    const line = own.barks.scream!.lines[0];
    own.barks.scream!.byVoice = { low: [line, line] };
    const d = new VoiceDirector(own);
    const sets = new Set<string>();
    for (let id = 1; id <= 40; id++) {
      const [p] = d.pick([{ kind: 'scream', source: id, x: 0, z: 0 }], id * 10, 0, 0);
      const { voice, pitch } = d.voiceOf(id);
      sets.add(p.set);
      if (voice.id === 'low') {
        expect(p.set).toBe('scream:low');
        expect(Math.abs(p.rate - 1)).toBeLessThanOrEqual(0.0601);
      } else {
        expect(p.set).toBe('scream');
        expect(Math.abs(p.rate / pitch - 1)).toBeLessThanOrEqual(0.0601);
      }
    }
    expect(sets.size).toBe(2);
    expect([...lineSets(own).keys()]).toEqual(expect.arrayContaining(['scream', 'scream:low', 'bang']));
  });

  test('a kind cooldown spaces out everyone', () => {
    const d = new VoiceDirector(testBank({ kindCooldown: 1 }));
    expect(d.pick([{ kind: 'scream', source: 1, x: 0, z: 0 }], 0, 0, 0)).toHaveLength(1);
    expect(d.pick([{ kind: 'scream', source: 2, x: 0, z: 0 }], 0.5, 0, 0)).toEqual([]);
    expect(d.pick([{ kind: 'scream', source: 2, x: 0, z: 0 }], 1.5, 0, 0)).toHaveLength(1);
  });
});
