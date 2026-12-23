/**
 * Traffic in the game: cars appear around the player, the nearest are driven in the physics
 * and stay in their lanes, and the same seed and driving give the same world. Needs the built
 * physics WASM (like race-replay.test.ts): CI runs it after building it, with REQUIRE_WASM.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import { loadPhysics, type PhysicsModule } from '@meridian/physics';
import { DODGE } from '@meridian/traffic';
import { CarBody, PedestrianId, Pose, TrafficCarId } from '../src/components.ts';
import { Game } from '../src/game.ts';
import type { DriverControls, DriverInput } from '../src/input.ts';
import { RIDE_HEIGHT, type TrafficSettings } from '../src/traffic/traffic-system.ts';
import { SyntheticWorld } from '../src/world-source.ts';
import type { PedestrianSettings } from '../src/traffic/pedestrians.ts';

const wasmUrl = new URL('../../../packages/physics/pkg/physics_wasm_bg.wasm', import.meta.url);
const hasWasm = existsSync(wasmUrl);
if (!hasWasm && process.env.REQUIRE_WASM) throw new Error(`no physics WASM at ${wasmUrl.pathname}`);

/** The player sits still at the start (handbrake on). */
const parked = {
  sample: (): DriverInput => ({ throttle: 0, brake: 0, steer: 0, handbrake: 1, shift: 0 }),
} as unknown as DriverControls;

async function newGame(
  physics: PhysicsModule,
  traffic?: TrafficSettings,
  pedestrians?: PedestrianSettings,
): Promise<Game> {
  return Game.create({ physics, world: new SyntheticWorld(), controls: parked, traffic, pedestrians });
}

/** Runs `seconds` of game time in frames of 4 ticks, letting tile loads finish in between. */
async function play(game: Game, seconds: number, each?: () => void): Promise<void> {
  for (let f = 0; f < seconds * 30; f++) {
    game.frame(4 / 120, 16 / 9);
    each?.();
    await new Promise((r) => setTimeout(r, 0));
  }
}

const settings: TrafficSettings = { seed: 4, density: 14, physical: 3 };

describe.skipIf(!hasWasm)('traffic in the game', () => {
  let physics: PhysicsModule;
  const load = async () => (physics ??= await loadPhysics({ wasm: readFileSync(wasmUrl) }));

  test('cars appear on the road, the nearest are driven in the physics and keep to their lanes', async () => {
    const game = await newGame(await load(), settings);
    const traffic = game.traffic!.traffic;
    let worstOffset = 0;
    let physicalSeen = 0;
    await play(game, 40, () => {
      for (const car of traffic.cars) {
        if (!car.physical) continue;
        const e = game.traffic!.entityOf(car)!;
        if (!game.world.has(e, CarBody)) continue;
        physicalSeen++;
        // How far the physics put it from its lane (the model works it out in `sync`).
        worstOffset = Math.max(worstOffset, car.offLane);
      }
    });
    expect(traffic.cars.length).toBeGreaterThan(8);
    expect(game.world.query([TrafficCarId]).size).toBe(traffic.cars.length);
    expect(physicalSeen).toBeGreaterThan(100);
    expect(traffic.cars.filter((c) => c.physical).length).toBeLessThanOrEqual(settings.physical);
    // They move over for the player's car by up to DODGE, and may swing a little past it.
    expect(worstOffset).toBeLessThan(DODGE + 0.3);
    // Kinematic cars sit on the road at ride height (where the ground around them is loaded).
    for (const car of traffic.cars.filter((c) => !c.physical)) {
      const p = game.world.read(game.traffic!.entityOf(car)!, Pose);
      const ground = game.physics.ground_height(p.x, p.z);
      if (Number.isFinite(ground)) expect(p.y - ground).toBeCloseTo(RIDE_HEIGHT, 1);
    }
  }, 60_000);

  test('the same seed gives the same traffic and the same physics', async () => {
    const [a, b] = [await newGame(await load(), settings), await newGame(await load(), settings)];
    await play(a, 20);
    await play(b, 20);
    expect(a.traffic!.traffic.hash()).toBe(b.traffic!.traffic.hash());
    expect(a.stateHash()).toBe(b.stateHash());
    const c = await newGame(await load(), { ...settings, seed: 5 });
    await play(c, 20);
    expect(c.traffic!.traffic.hash()).not.toBe(a.traffic!.traffic.hash());
  }, 60_000);

  test('without traffic the roads stay empty', async () => {
    const game = await newGame(await load());
    await play(game, 3);
    expect(game.traffic).toBeUndefined();
    expect(game.world.query([TrafficCarId]).size).toBe(0);
    expect(game.world.query([CarBody]).size).toBe(1);
  }, 30_000);

  test('pedestrians walk the sidewalks beside the road, one entity each, on the ground', async () => {
    const game = await newGame(await load(), settings, { seed: 3, density: 20 });
    await play(game, 4);
    const crowd = game.pedestrians!.crowd;
    // Filled up (a few may have walked out of range and not been replaced yet).
    expect(crowd.peds.length).toBeGreaterThanOrEqual(15);
    expect(game.world.query([PedestrianId, Pose]).size).toBe(crowd.peds.length);
    // The test road runs along x = 0, two 3.5 m lanes each way: sidewalks 9 m out.
    for (const ped of crowd.peds) {
      const p = crowd.position(ped, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
      if (crowd.graph.links[ped.link].kind === 'walk' && ped.state === 'walking')
        expect(Math.abs(Math.abs(p.x) - 9)).toBeLessThan(0.6);
    }
    // On the ground: their pose is where the model has them, at the ground's height.
    const e = game.world.query([PedestrianId, Pose]).entities[0];
    const pose = game.world.read(e, Pose);
    expect(Math.abs(pose.y - game.groundHeight(pose.x, pose.z))).toBeLessThan(0.3);
  }, 60_000);
});
