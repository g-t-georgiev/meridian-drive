# @meridian/ecs

The engine's entity-component-system core. Game state lives in components; logic lives in
systems; engine subsystems (renderer, physics, audio, input, network) are services.

- **Entities** are numbers: a 20-bit slot plus an 11-bit generation, so stale ids never alias.
- **Data components** are typed-array columns (structure of arrays), one per field, indexed by
  slot. With `shared: true` they sit on `SharedArrayBuffer`s for worker threads.
- **Object components** hold any value (asset handles, names); **tags** hold nothing.
- **Queries** are sparse sets kept up to date as components change, so a loop touches only matches.
- **Structural changes** made while a system runs are deferred to the end of that system.
- **Scheduler** runs fixed phases (Input, Simulation, PostSimulation) at 120 Hz on an
  accumulator, then frame phases (Render, Audio, Ui) with the interpolation alpha. The
  server and tests call `step()` directly.
- **Services** are looked up by typed token; the **EventBus** carries SCREAMING_CASE events.

```ts
const Position = defineComponent('Position', { x: 'f32', y: 'f32', z: 'f32' });
const Velocity = defineComponent('Velocity', { x: 'f32', y: 'f32', z: 'f32' });

class Move extends System {
  readonly phase = Phase.Simulation;
  update({ world, dt }: SystemContext) {
    const q = world.query([Position, Velocity]);
    const p = world.store(Position),
      v = world.store(Velocity);
    for (let k = 0; k < q.size; k++) {
      const i = indexOf(q.entities[k]);
      p.x[i] += v.x[i] * dt;
    }
  }
}

const world = new World();
const scheduler = new Scheduler(world, new Services()).add(new Move());
requestAnimationFrame(function loop(t) {
  scheduler.frame(dt(t));
  requestAnimationFrame(loop);
});
```

`bun run bench` steps 50,000 moving entities: about 0.5 ms per tick in CI-class hardware.
