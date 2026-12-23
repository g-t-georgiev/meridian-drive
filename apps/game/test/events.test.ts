import { describe, expect, test } from 'vite-plus/test';
import { readdirSync, readFileSync } from 'node:fs';
import { medalFor, parseEvent, type EventDef } from '@meridian/world-import/browser';
import { parseCourse, type Course } from '../src/race/course.ts';
import type { RaceDirector, RaceResult } from '../src/race/director.ts';
import { EventDirector, ENTER_RADIUS } from '../src/events/director.ts';
import { eventsReadout, EventsHudView } from '../src/events/events-hud.ts';
import { award, MemoryProgressStore, progressKey } from '../src/events/progress.ts';
import testCourse from '../../../content/races/test/hill-sprint.json' with { type: 'json' };
import testEvent from '../../../content/events/test/hill-sprint.json' with { type: 'json' };

const event = (extra: Partial<EventDef> = {}): EventDef =>
  parseEvent({ ...testEvent, ...extra, medals: { gold: 60, silver: 70, bronze: 80, ...extra.medals } });

/** Just enough of a race director: the course set up and the result of the last attempt. */
class FakeRace {
  readonly world = 'test';
  readonly courses: Course[] = [parseCourse(testCourse)];
  course?: Course;
  result?: RaceResult;
  run?: { replay?: unknown };
  started: Course[] = [];
  /** Like the real one: the course switches over only once its terrain is loaded (later). */
  async start(course: Course): Promise<void> {
    this.started.push(course);
    await new Promise((r) => setTimeout(r, 1));
    this.course = course;
    this.result = undefined;
  }
  stop(): void {
    this.course = undefined;
  }
  groundHeight(): number {
    return 0;
  }
}

const setup = async (events: EventDef[] = [event()]) => {
  const race = new FakeRace();
  const store = new MemoryProgressStore();
  const director = new EventDirector(race as unknown as RaceDirector, store, events);
  await director.ready();
  return { race, store, director };
};

describe('events', () => {
  test('event files are checked; medals go by finish time', () => {
    expect(parseEvent(testEvent).course).toBe('hill-sprint');
    expect(() => parseEvent({ ...testEvent, type: 'drift' })).toThrow(/type/);
    expect(() => parseEvent({ ...testEvent, medals: { gold: 20, silver: 10, bronze: 30 } })).toThrow(/gold < silver/);
    expect(() => parseEvent({ ...testEvent, traffic: 'jam' })).toThrow(/traffic/);
    const m = { gold: 60, silver: 70, bronze: 80 };
    expect([59, 60, 65, 80, 81].map((t) => medalFor(m, t))).toEqual([3, 3, 2, 1, 0]);
    expect(medalFor(m, undefined)).toBe(0);
  });

  test('progress keeps the best medal and time; a worse run only counts', () => {
    const e = event();
    const key = progressKey('test', e.id);
    const first = award(e, undefined, key, 75);
    expect(first).toMatchObject({ medal: 1, newMedal: true, newBest: true, progress: { medal: 1, best: 75, runs: 1 } });
    const better = award(e, first.progress, key, 58);
    expect(better).toMatchObject({
      medal: 3,
      newMedal: true,
      newBest: true,
      progress: { medal: 3, best: 58, runs: 2 },
    });
    const worse = award(e, better.progress, key, 69);
    expect(worse).toMatchObject({
      medal: 2,
      newMedal: false,
      newBest: false,
      progress: { medal: 3, best: 58, runs: 3 },
    });
    const out = award(e, worse.progress, key, undefined);
    expect(out).toMatchObject({ medal: 0, newBest: false, progress: { medal: 3, best: 58, runs: 4 } });
  });

  test('driving slowly into a marker enters its event, with its traffic; not where the game starts, nor at speed', async () => {
    const { race, director } = await setup();
    const [x, z] = director.entries[0].marker;
    // The game starts on the marker: nothing happens until the player has driven away.
    director.update({ x, z, speed: 0 });
    expect(race.started.length).toBe(0);
    director.update({ x: x + 100, z, speed: 10 });
    director.update({ x: x + ENTER_RADIUS - 1, z, speed: 40 });
    expect(race.started.length).toBe(0);
    director.update({ x: x + ENTER_RADIUS - 1, z, speed: 8 });
    expect(race.started.length).toBe(1);
    // While the course is still being set up, the event stays active.
    director.update({ x, z, speed: 0 });
    await new Promise((r) => setTimeout(r, 5));
    director.update({ x, z, speed: 0 });
    expect(race.started[0].traffic).toBe('light');
    expect(director.active?.event.id).toBe('hill-sprint');
  });

  test('a finished run of the event is scored once and saved; a replay or another course is not', async () => {
    const { race, store, director } = await setup();
    await director.enter('hill-sprint');
    race.result = { course: 'hill-sprint', time: 65, improved: true };
    director.update(undefined);
    director.update(undefined);
    expect(director.lastAward).toMatchObject({ medal: 2, time: 65 });
    expect((await store.all())[0]).toMatchObject({ key: 'test/hill-sprint', medal: 2, best: 65, runs: 1 });
    // The readout shows it with the result, and the list has it.
    const r = eventsReadout(director, undefined, true);
    expect(r.award).toMatchObject({ medal: 2, line: 'Silver medal', next: 'Gold: 1:00.000' });
    expect(r.rows[0]).toMatchObject({ medal: 2, best: '1:05.000' });
    expect(r.summary).toBe('2 of 3 stars');
    // A replay of it earns nothing.
    race.run = { replay: {} };
    race.result = { course: 'hill-sprint', time: 50, improved: false };
    director.update(undefined);
    expect(director.progressOf('hill-sprint')?.medal).toBe(2);
    // Leaving the course ends the event.
    race.run = undefined;
    race.course = undefined;
    director.update(undefined);
    expect(director.active).toBeUndefined();
  });

  test('progress saved before is read back; an event whose course is missing is left out', async () => {
    const store = new MemoryProgressStore();
    await store.save({ key: 'test/hill-sprint', medal: 3, best: 55, runs: 4 });
    const director = new EventDirector(new FakeRace() as unknown as RaceDirector, store, [
      event(),
      event({ id: 'nowhere', course: 'no-such-course' }),
    ]);
    await director.ready();
    expect(director.entries.map((e) => e.event.id)).toEqual(['hill-sprint']);
    expect(director.progressOf('hill-sprint')?.medal).toBe(3);
  });

  test('every event file in content/events checks, on a routed course of its world that its medals fit', () => {
    const root = new URL('../../../content/', import.meta.url);
    const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
    let n = 0;
    for (const world of readdirSync(new URL('events/', root))) {
      for (const file of readdirSync(new URL(`events/${world}/`, root))) {
        const e = parseEvent(read(`events/${world}/${file}`));
        expect(e.world).toBe(world);
        expect(file).toBe(`${e.id}.json`);
        const course = parseCourse(read(`races/${world}/${e.course}.json`));
        expect(course.world).toBe(world);
        if (world !== 'test') expect(course.route?.length).toBeGreaterThan(0);
        if (e.type === 'circuit') {
          expect(course.kind).toBe('circuit');
          // Circuits are raced without traffic, the event and its course alike.
          expect(e.traffic ?? 'off').toBe('off');
          expect(course.traffic ?? 'off').toBe('off');
        }
        // A countdown course leaves time for a bronze run (with every bonus gate taken).
        if (course.countdown !== undefined) {
          const bonus = course.gates.reduce((t, g) => t + (g.bonus ?? 0), 0);
          expect(course.countdown + bonus).toBeGreaterThan(e.medals.bronze);
        }
        n++;
      }
    }
    expect(n).toBeGreaterThanOrEqual(5);
  });
});

/** Just enough of a DOM for the view: elements with a class, a style and children. */
class FakeElement {
  className = '';
  textContent = '';
  style: Record<string, string> = {};
  children: unknown[] = [];
  append(...c: unknown[]): void {
    this.children.push(...c);
  }
  replaceChildren(...c: unknown[]): void {
    this.children = c;
  }
  setAttribute(): void {}
  addEventListener(): void {}
}

test('the marker prompt is hidden until there is one, and the medal goes in the given card', () => {
  const body = new FakeElement();
  const card = new FakeElement();
  const doc = { body, head: new FakeElement(), createElement: () => new FakeElement(), addEventListener() {} };
  const view = new EventsHudView(doc as unknown as Document, card as unknown as HTMLElement);
  const near = body.children.find((c) => (c as FakeElement).className === 'events-near') as FakeElement;
  const [award] = card.children as FakeElement[];
  const empty = { rows: [], summary: '' };
  view.show(empty);
  expect([near.style.display, award.style.display]).toEqual(['none', 'none']);
  view.show({ ...empty, near: { name: 'Sprint', type: 'Street race', medal: 0 } });
  expect(near.style.display).toBe('');
  view.show({ ...empty, award: { medal: 1, line: 'Bronze medal', newMedal: true } });
  expect([near.style.display, award.style.display]).toEqual(['none', '']);
});
