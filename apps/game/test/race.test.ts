import { describe, expect, test } from 'vite-plus/test';
import { coursePoints, crossesGate, gateSequence, parseCourse, type Course } from '../src/race/course.ts';
import {
  decodeInput,
  encodeInput,
  GhostRecorder,
  ghostPose,
  INPUT_BYTES,
  KEYFRAME_EVERY,
  KEYFRAME_FLOATS,
} from '../src/race/ghost.ts';
import { MemoryGhostStore, bestKey } from '../src/race/ghost-store.ts';
import { raceReadout } from '../src/race/race-hud.ts';
import { formatDelta, formatTime, Race, type RaceEvent } from '../src/race/race.ts';
import { RaceRun } from '../src/race/run.ts';
import { courseTraffic, RACE_TRAFFIC, trafficLevel } from '../src/race/race-traffic.ts';
import { courseTrafficSeed } from '../src/race/course.ts';
import testCourse from '../../../content/races/test/hill-sprint.json' with { type: 'json' };
import mulholland from '../../../content/races/hollywood/mulholland-drive.json' with { type: 'json' };
import boulevard from '../../../content/races/hollywood/boulevard-sprint.json' with { type: 'json' };

const straight = (kind: 'sprint' | 'circuit' = 'sprint', laps = 1): Course =>
  parseCourse({
    schemaVersion: 1,
    id: 'straight',
    name: 'Straight',
    world: 'test',
    kind,
    laps,
    start: { at: [0, 0], yaw: 0 },
    gates: [
      { at: [0, 10], heading: 0, width: 10 },
      { at: [0, 20], heading: 0, width: 10 },
      { at: [0, 30], heading: 0, width: 10 },
    ],
  });

describe('courses', () => {
  test('the shipped courses parse', () => {
    for (const c of [testCourse, mulholland, boulevard]) expect(parseCourse(c).gates.length).toBeGreaterThan(0);
  });

  test('bad courses are refused with what is wrong', () => {
    const ok = { ...straight() } as Record<string, unknown>;
    expect(() => parseCourse({ ...ok, schemaVersion: 3 })).toThrow(/schemaVersion 3/);
    expect(() => parseCourse({ ...ok, id: 'Bad Id' })).toThrow(/id/);
    expect(() => parseCourse({ ...ok, kind: 'loop' })).toThrow(/kind/);
    expect(() => parseCourse({ ...ok, gates: [{ at: [0, 1], heading: 0, width: -1 }] })).toThrow(/gate 0/);
    expect(() => parseCourse({ ...ok, kind: 'circuit', laps: 0 })).toThrow(/laps/);
  });

  test('race traffic: on for street sprints, off for circuits, per course; seeded from the course', () => {
    const sprint = parseCourse(straight());
    expect(trafficLevel(sprint)).toBe('normal');
    const circuit = straight('circuit', 2);
    expect(trafficLevel(circuit)).toBe('off');
    expect(courseTraffic(circuit)).toBeUndefined();
    expect(courseTraffic({ ...circuit, traffic: 'light' })?.level).toBe('light');
    expect(courseTraffic({ ...sprint, traffic: 'off' })).toBeUndefined();
    // The seed: the course's own, else one made from its id (stable, and different per course).
    expect(courseTraffic({ ...sprint, trafficSeed: 42 })).toEqual({ level: 'normal', seed: 42 });
    const seed = courseTrafficSeed(sprint);
    expect(courseTrafficSeed({ ...sprint })).toBe(seed);
    expect(courseTrafficSeed({ id: `${sprint.id}-2` })).not.toBe(seed);
    expect(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff).toBe(true);
    // Fixed settings, whatever the quality tier (a run replays the same on any device).
    expect(RACE_TRAFFIC.normal.physical).toBeGreaterThan(RACE_TRAFFIC.light.physical);
    expect(() => parseCourse({ ...straight(), traffic: 'heavy' })).toThrow(/traffic/);
    expect(() => parseCourse({ ...straight(), trafficSeed: -1 })).toThrow(/trafficSeed/);
  });

  test('a gate counts only when crossed forwards and within its width', () => {
    const g = { at: [0, 10] as [number, number], heading: 0, width: 10 };
    expect(crossesGate(g, [0, 9], [0, 11])).toBe(true);
    expect(crossesGate(g, [0, 11], [0, 9])).toBe(false);
    expect(crossesGate(g, [6, 9], [6, 11])).toBe(false);
    expect(crossesGate(g, [4, 9], [4, 11])).toBe(true);
    expect(crossesGate(g, [0, 8], [0, 9])).toBe(false);
    // A gate heading east (+X).
    const east = { at: [10, 0] as [number, number], heading: Math.PI / 2, width: 10 };
    expect(crossesGate(east, [9, 1], [11, 1])).toBe(true);
    expect(crossesGate(east, [9, 7], [11, 7])).toBe(false);
  });

  test('a circuit ends each lap at its first gate', () => {
    const seq = gateSequence(straight('circuit', 2));
    expect(seq.map((s) => s.index)).toEqual([1, 2, 0, 1, 2, 0]);
    expect(seq.filter((s) => s.lapEnd).map((s) => s.lap)).toEqual([0, 1]);
  });

  test('course points cover the course every 100 m at most', () => {
    const pts = coursePoints(parseCourse(mulholland));
    for (let i = 1; i < pts.length; i++)
      expect(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])).toBeLessThanOrEqual(100.01);
  });
});

/** Drives a race along +z at `speed` m per tick. */
function drive(race: Race, speed: number, maxTicks = 10_000) {
  let z = 0;
  const events = [];
  for (let t = 0; t < maxTicks && race.phase !== 'finished'; t++) {
    const moving = race.phase === 'running' && race.ticks >= race.countdownTicks;
    const next = moving ? z + speed : z;
    events.push(...race.step([0, z], [0, next]).map((e) => ({ ...e, t })));
    z = next;
  }
  return events;
}

describe('race rules', () => {
  test('a countdown, then splits and the finish, timed in ticks', () => {
    const race = new Race(straight(), 120);
    expect(race.phase).toBe('countdown');
    expect(race.countdown).toBe(3);
    const events = drive(race, 0.5);
    expect(events.slice(0, 4).map((e) => e.kind)).toEqual(['countdown', 'countdown', 'countdown', 'go']);
    expect(events.filter((e) => e.kind === 'gate').map((e) => e.split!.ticks)).toEqual([20, 40, 60]);
    expect(events[events.length - 1].kind).toBe('finish');
    expect(race.time).toBe(0.5);
    expect(race.phase).toBe('finished');
  });

  test('splits compare with the best run; laps are timed', () => {
    const race = new Race(straight('circuit', 2), 120, [10, 20, 30, 40, 50, 60]);
    // Circuit: gates 1, 2, then gate 0 ends the lap; drive back and forth isn't needed:
    // feed crossings directly.
    for (let t = 0; t < race.countdownTicks; t++) race.step([0, 0], [0, 0]);
    const cross = (z: number) => race.step([0, z - 0.1], [0, z + 0.1]);
    for (let t = 0; t < 9; t++) cross(0);
    expect(cross(20)[0].split!.delta).toBe(0);
    for (let t = 0; t < 14; t++) cross(0);
    const lap = cross(30);
    expect(lap[0].split!.delta).toBe(5);
    for (let t = 0; t < 4; t++) cross(0);
    expect(cross(10).map((e) => e.kind)).toEqual(['gate', 'lap']);
    expect(race.laps).toEqual([30]);
  });

  /** The straight course with some gates made other kinds, and extra course fields. */
  const kinds = (gates: Partial<Course['gates'][number]>[], extra: Partial<Course> = {}): Course =>
    parseCourse({
      ...straight(),
      gates: straight().gates.map((g, i) => ({ ...g, ...gates[i] })),
      ...extra,
    });
  /** Ticks through the start lights without moving. */
  const lights = (race: Race) => {
    for (let t = 0; t < race.countdownTicks; t++) race.step([0, 0], [0, 0]);
  };

  test('a sector gate missed is skipped without a split; one passed splits', () => {
    const course = kinds([{ kind: 'sector', width: 4 }]);
    const race = new Race(course, 120, [-1, 40, 60]);
    lights(race);
    // Beside the sector (x = 3, outside its 4 m), then through the next gate.
    race.step([3, 9], [3, 11]);
    const events = race.step([0, 19.9], [0, 20.1]);
    expect(race.splits.map((s) => !!s.skipped)).toEqual([true, false]);
    expect(events.filter((e) => e.kind === 'gate').length).toBe(1);
    expect(race.splitTicks()[0]).toBe(-1);
    expect(events[0].split!.delta).toBe(2 - 40);
    // The marker skips sectors: none left before the finish.
    expect(race.nextShown?.gate).toBe(2);
    const passed = new Race(course, 120);
    lights(passed);
    expect(passed.step([0, 9], [0, 11])[0].split!.skipped).toBeUndefined();
  });

  test('a countdown race: bonus gates add time, and the clock running out ends it', () => {
    const race = new Race(kinds([{ kind: 'bonus', bonus: 2 }], { countdown: 1 }), 120);
    lights(race);
    expect(race.clockTicks).toBe(120);
    for (let t = 0; t < 59; t++) race.step([0, 0], [0, 0]);
    const events = race.step([0, 9], [0, 11]);
    expect(events.map((e) => e.kind)).toEqual(['gate', 'bonus']);
    // 1 s + 2 s, 60 ticks gone.
    expect(race.clockTicks).toBe(360 - 60);
    let out: RaceEvent[] = [];
    while (race.phase !== 'finished') out = race.step([0, 0], [0, 0]);
    expect(out.map((e) => e.kind)).toEqual(['timeout']);
    expect(race.timedOut).toBe(true);
    expect(race.raceTicks).toBe(360);
    expect(race.time).toBeUndefined();
  });

  /** A route along +z, 8 m wide, as the rules see it. */
  const route = {
    length: 1000,
    closed: false,
    project: (x: number, z: number) => ({
      s: Math.max(0, z),
      distance: Math.abs(x),
      halfWidth: 4,
      dir: [0, 1] as [number, number],
    }),
    at: (s: number) => ({ at: [0, s] as [number, number], dir: [0, 1] as [number, number] }),
  };

  test('off the route too long, or too far, puts the car back on it where it left it', () => {
    const race = new Race(kinds([], { offRoute: { seconds: 1, metres: 30 } }), 120, undefined, route);
    lights(race);
    race.step([0, 9], [0, 11]);
    // On the verge (up to 4 + 6 m): nothing, for as long as it likes.
    for (let t = 0; t < 600; t++) expect(race.step([9, 12], [9, 12])).toEqual([]);
    // 12 m out: off the road, not far enough to reset at once.
    let events: RaceEvent[] = [];
    for (let t = 0; t < 120; t++) events = race.step([12, 12], [12, 12]);
    expect(events).toEqual([]);
    events = race.step([12, 12], [12, 12]);
    expect(events).toEqual([{ kind: 'reset', reset: { at: [0, 10], yaw: 0 } }]);
    expect(race.resets).toBe(1);
    // Far out: at once, and no further back than the gate it has passed.
    race.step([0, 12], [0, 15]);
    expect(race.step([0, 15], [40, 15])[0].reset).toEqual({ at: [0, 10], yaw: 0 });
    // Back beside a slalom pole, on its passing side.
    const slalom = new Race(kinds([{ kind: 'slalom', side: 'right', width: 6 }]), 120, undefined, route);
    lights(slalom);
    slalom.step([-3, 9], [-3, 11]);
    expect(slalom.step([0, 12], [80, 12])[0].reset).toEqual({ at: [-3, 10], yaw: 0 });
    // Without a gate passed yet, back to the start.
    const fresh = new Race(kinds([]), 120, undefined, route);
    lights(fresh);
    expect(fresh.step([0, 1], [80, 1])[0].reset).toEqual({ at: [0, 0], yaw: 0 });
  });

  test('a reset never goes past the next gate, and the HUD counts down to it', () => {
    const course = parseCourse({
      ...straight(),
      gates: [
        { at: [0, 10], heading: 0, width: 10 },
        { at: [0, 200], heading: 0, width: 10 },
      ],
      offRoute: { seconds: 5, metres: 30 },
    });
    const race = new Race(course, 120, undefined, route);
    lights(race);
    race.step([0, 9], [0, 11]);
    for (let z = 11; z < 100; z++) race.step([0, z], [0, z + 1]);
    expect(race.offRoute).toBeUndefined();
    for (let t = 0; t < 240; t++) race.step([12, 100], [12, 100]);
    expect(race.offRoute).toBe(3);
    expect(race.resetPose()).toEqual({ at: [0, 90], yaw: 0 });
    // Round the outside of gate 2 (missed): not credited beyond it.
    race.step([0, 150], [0, 150]);
    race.step([9, 199], [9, 201]);
    race.step([0, 230], [0, 240]);
    expect(race.resetPose()).toEqual({ at: [0, 140], yaw: 0 });
  });

  test('driving against the route warns after a second and a half', () => {
    const race = new Race(kinds([]), 120, undefined, route);
    lights(race);
    let z = 5;
    const kinds_: string[] = [];
    for (let t = 0; t < 190; t++) {
      kinds_.push(...race.step([0, z], [0, z - 0.1]).map((e) => e.kind));
      z -= 0.1;
    }
    expect(kinds_).toEqual(['wrongWay']);
    expect(race.wrongWay).toBe(true);
    race.step([0, z], [0, z + 0.1]);
    expect(race.wrongWay).toBe(false);
  });

  test('times format as m:ss.mmm', () => {
    expect(formatTime(5.25)).toBe('5.250');
    expect(formatTime(65.5)).toBe('1:05.500');
    expect(formatDelta(-0.1234)).toBe('-0.123');
    expect(formatDelta(1)).toBe('+1.000');
  });
});

describe('ghosts', () => {
  test('inputs round-trip through the wire form like the simulation', () => {
    const bytes = encodeInput({ throttle: 0.5, brake: 1, steer: -0.25, handbrake: 0, shift: -1 });
    expect([...bytes]).toEqual([128, 255, 0, ...new Uint8Array(new Int16Array([-8192]).buffer), 255]);
    const back = decodeInput(bytes);
    expect(back.shift).toBe(-1);
    expect(back.steer).toBeCloseTo(-0.25, 4);
    // Quantised once, the value stays put.
    expect([...encodeInput(back)]).toEqual([...bytes]);
    for (let s = -1; s <= 1; s += 0.013) {
      const once = encodeInput({ throttle: (s + 1) / 2, brake: 0, steer: s, handbrake: 0, shift: 0 });
      expect([...encodeInput(decodeInput(once))]).toEqual([...once]);
    }
  });

  test('recording keeps every input, the assists and a keyframe every few ticks', () => {
    const rec = new GhostRecorder();
    rec.setAssists(1, 1, 1);
    for (let t = 0; t < 10; t++) {
      rec.input({ throttle: 1, brake: 0, steer: 0, handbrake: 0, shift: 0 });
      if (t === 5) rec.setAssists(0, 1, 1);
      rec.endTick([t, 0, 0, 0, 0, 0, 1]);
    }
    const g = rec.finish({ course: 'c', car: 'x', ticks: 10, splits: [10], tickRate: 120, countdownTicks: 0 });
    expect(g.inputs.length).toBe(10 * INPUT_BYTES);
    expect(g.keyframes.length).toBe(Math.ceil(10 / KEYFRAME_EVERY) * KEYFRAME_FLOATS);
    expect(g.assists).toEqual([
      [0, 1, 1, 1],
      [5, 0, 1, 1],
    ]);
    // Poses interpolate between keyframes (x = tick here).
    expect(ghostPose(g, 2)!.position[0]).toBeCloseTo(2);
    expect(ghostPose(g, 6.5)!.position[0]).toBeCloseTo(6.5);
    expect(ghostPose(g, 100)).toBeUndefined();
  });

  test('a run holds the car during the countdown and records a ghost at the finish', () => {
    const course = straight();
    const run = new RaceRun(course, 120, 'car');
    const go = { throttle: 1, brake: 0, steer: 0, handbrake: 0, shift: 0 };
    let z = 0;
    while (run.recording) {
      run.assists(2, 2, 2);
      const bytes = run.input(go);
      const from = [0, z];
      if (bytes[0] === 255) z += 0.5;
      else expect(bytes[1]).toBe(255);
      run.afterStep(from, [0, z], [0, 0, z, 0, 0, 0, 1]);
    }
    expect(run.ghost!.ticks).toBe(60);
    expect(run.ghost!.inputs.length).toBe((run.race.countdownTicks + 60) * INPUT_BYTES);
    expect(run.improved).toBe(true);
    // Replaying it gives back the same bytes and the same time.
    const replay = new RaceRun(course, 120, 'car', run.ghost, run.ghost);
    z = 0;
    // The car's assists, as a replay sets them.
    let car: [number, number, number] = [0, 0, 0];
    while (replay.recording) {
      car = replay.assists(...car) ?? car;
      const bytes = replay.input({ throttle: 0, brake: 0, steer: 0, handbrake: 0, shift: 0 });
      const from = [0, z];
      if (bytes[0] === 255) z += 0.5;
      replay.afterStep(from, [0, z], [0, 0, z, 0, 0, 0, 1]);
    }
    expect([...replay.ghost!.inputs]).toEqual([...run.ghost!.inputs]);
    expect(replay.ghost!.assists).toEqual(run.ghost!.assists);
    expect(replay.ghost!.ticks).toBe(60);
  });

  test('personal bests are stored per world, course and car', async () => {
    const store = new MemoryGhostStore();
    const run = new RaceRun(straight(), 120, 'car');
    expect(await store.load(bestKey('test', 'straight', 'car'))).toBeUndefined();
    const rec = new GhostRecorder();
    const g = rec.finish({ course: 'straight', car: 'car', ticks: 1, splits: [], tickRate: 120, countdownTicks: 0 });
    await store.save(bestKey('test', 'straight', 'car'), g);
    expect((await store.load(bestKey('test', 'straight', 'car')))?.ticks).toBe(1);
    expect(run.best).toBeUndefined();
  });
});

describe('race HUD', () => {
  test('idle, countdown, running and finished readouts', () => {
    const course = straight();
    const director = { courses: [course], events: [], course: undefined, run: undefined, result: undefined };
    expect(raceReadout(director)).toMatchObject({ active: false, hint: 'R race: Straight' });
    const run = new RaceRun(course, 120, 'car');
    const live = { ...director, course, run };
    expect(raceReadout(live).lights).toBe('3');
    for (let t = 0; t < run.race.countdownTicks; t++) run.afterStep([0, 0], [0, 0], [0, 0, 0, 0, 0, 0, 1]);
    expect(raceReadout(live)).toMatchObject({ lights: 'GO', time: '0.000', gates: '0/3' });
    const done = {
      ...live,
      result: { course: 'straight', time: 1.5, best: 2, improved: true },
    };
    expect(raceReadout(done).result).toMatchObject({ time: '1.500', delta: '-0.500', improved: true });
  });
});
