/**
 * A ghost replays to the same physics state, bit for bit. Needs the built physics WASM
 * (`vp run --filter @meridian/physics build:wasm`): CI runs this file in the "Rust and
 * WASM" job after building it (with REQUIRE_WASM set); elsewhere it is skipped when the
 * module isn't there.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vite-plus/test';
import { loadPhysics, type PhysicsModule } from '@meridian/physics';
import { Pose } from '../src/components.ts';
import { Game } from '../src/game.ts';
import type { DriverControls, DriverInput } from '../src/input.ts';
import { parseCourse } from '../src/race/course.ts';
import type { Ghost } from '../src/race/ghost.ts';
import { MemoryGhostStore } from '../src/race/ghost-store.ts';
import { headingOf } from '../src/systems.ts';
import { SyntheticWorld } from '../src/world-source.ts';
import testCourse from '../../../content/races/test/hill-sprint.json' with { type: 'json' };

const wasmUrl = new URL('../../../packages/physics/pkg/physics_wasm_bg.wasm', import.meta.url);
const hasWasm = existsSync(wasmUrl);
// CI sets this where it built the module, so a missing build fails instead of skipping.
if (!hasWasm && process.env.REQUIRE_WASM) throw new Error(`no physics WASM at ${wasmUrl.pathname}`);

/** A driver that floors it and steers back to the road along x = 0. */
class RoadDriver {
  game?: Game;
  input: DriverInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, shift: 0 };
  sample(): DriverInput {
    const game = this.game;
    const x = game?.playerState.position[0] ?? 0;
    const pose = game ? game.world.read(game.player, Pose) : undefined;
    const heading = pose ? headingOf([pose.qx, pose.qy, pose.qz, pose.qw]) : 0;
    // Positive steer turns left (towards +x when heading +z): steer back to x = 0.
    const steer = Math.max(-1, Math.min(1, -(0.05 * x + 1.2 * heading)));
    this.input = { throttle: 0.8, brake: 0, steer, handbrake: 0, shift: 0 };
    return this.input;
  }
}

/** Leaves the road to the right until the race puts it back, then drives like `RoadDriver`. */
class DetourDriver extends RoadDriver {
  override sample(): DriverInput {
    const race = this.game?.race?.run?.race;
    if (race?.phase === 'running' && race.resets === 0) {
      this.input = { throttle: 0.6, brake: 0, steer: -0.5, handbrake: 0, shift: 0 };
      return this.input;
    }
    return super.sample();
  }
}

async function newGame(
  physics: PhysicsModule,
  driver = new RoadDriver(),
  course = parseCourse(testCourse),
): Promise<{ game: Game; driver: RoadDriver }> {
  const game = await Game.create({
    physics,
    world: new SyntheticWorld(),
    controls: driver as unknown as DriverControls,
    race: { world: 'test', courses: [course], store: new MemoryGhostStore() },
  });
  driver.game = game;
  return { game, driver };
}

/** Ticks (letting tile loads finish between frames) until the run finishes. */
async function finish(game: Game): Promise<Ghost> {
  for (let frame = 0; frame < 4000; frame++) {
    game.frame(4 / 120, 16 / 9);
    await new Promise((r) => setTimeout(r, 0));
    const run = game.race!.run;
    if (run?.ghost) return run.ghost;
  }
  const run = game.race!.run;
  throw new Error(
    `the run never finished: ${JSON.stringify(game.playerState)} ${run?.race.phase} ${run?.race.ticks} ${run?.race.splits.length}`,
  );
}

describe.skipIf(!hasWasm)('race replay (WASM)', () => {
  test('a ghost replays to the same state hash, in the same game and in a new one', async () => {
    const physics = await loadPhysics({ wasm: readFileSync(wasmUrl) });
    const { game } = await newGame(physics);
    // Drive about first, so the race starts after some history.
    for (let i = 0; i < 30; i++) game.frame(4 / 120, 16 / 9);
    await game.race!.start();
    const ghost = await finish(game);
    expect(ghost.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(ghost.ticks).toBeGreaterThan(0);

    await game.race!.replay(ghost);
    const again = await finish(game);
    expect(again.hash).toBe(ghost.hash);
    expect(again.ticks).toBe(ghost.ticks);
    expect([...again.inputs]).toEqual([...ghost.inputs]);

    const other = await newGame(physics);
    await other.game.race!.replay(ghost);
    const third = await finish(other.game);
    expect(third.hash).toBe(ghost.hash);
  }, 120_000);

  test('leaving the route puts the car back at its last gate, and the run still replays', async () => {
    const physics = await loadPhysics({ wasm: readFileSync(wasmUrl) });
    const course = parseCourse({ ...testCourse, offRoute: { seconds: 1, metres: 10 } });
    expect(course.route).toEqual(['synthetic:0']);
    const { game } = await newGame(physics, new DetourDriver(), course);
    await game.race!.start();
    const ghost = await finish(game);
    const race = game.race!.run!.race;
    expect(race.resets).toBe(1);
    expect(race.splits.length).toBe(3);

    const other = await newGame(physics, new RoadDriver(), course);
    await other.game.race!.replay(ghost);
    const again = await finish(other.game);
    expect(other.game.race!.run!.race.resets).toBe(1);
    expect(again.hash).toBe(ghost.hash);
  }, 120_000);
});
