# The hero car

The game's default car is the **Meridian Vela GT**, a fictional front-engined, rear-wheel-drive grand tourer. It isn't modelled on any real make or model. `?car=sample` switches back to the sample coupe and its placeholder model.

## The spec

[`crates/vehicle/cars/hero-gt.json`](../crates/vehicle/cars/hero-gt.json) uses the same versioned format as every car (`schema_version` 1, validated by `CarSpec::from_json`, described by `car.schema.json`). Compared with the sample coupe:

- 1,490 kg, a 470 N·m peak torque curve to 7,400 rpm, a six-speed automatic and a slightly wider track.
- A clutch limited-slip differential at the rear (preload 80 N·m, power ramp 0.4, coast ramp 0.25).
- More downforce, a little less drag, and load sensitivity on (k = 0.12).
- It ships with ABS high, TCS low and ESC low. They can still be changed at any time with 1, 2, 3.
- **Tyre temperature and wear are on.** This is a deliberate change: the tyres start at 20 °C and grip best around 85 °C. Grip falls off when they are cold or overheated, by up to 30 %, and falls by up to 25 % as the tread wears. The settings are the vehicle crate's defaults for a road tyre (`TyreThermal`, `TyreWear`). The telemetry overlay (T) shows each tyre's temperature and wear.

The sample coupe keeps temperature and wear off. It's the car behind every determinism hash (physics `ce3a4ddb9ea6c985`, FFI `29dd5e79272693e4`, handling `8bf66e4b2fbea445`), so this car changes none of them. A vehicle crate test checks both: the hero car heats and wears its tyres, and the sample coupe doesn't.

`overrides.meridian` says how the game draws the car: `model: "hero-gt"` selects the generated model, and `paint` is its body colour (linear RGB). Other engines ignore the block, just as the game ignores an `unreal` block.

## The model

`heroCarGlb(spec, lod)` in [`packages/render/src/hero-car.ts`](../packages/render/src/hero-car.ts) generates the model as glTF, following the asset naming contract:

```
chassis                          root, at the car's origin (centre of mass)
├── body                         lofted shell, glasshouse, trim, mirrors
├── light_head_L/R, light_tail_L/R
└── wheel_FL/FR/RL/RR            at the hub centres, the pivots the game steers and spins
```

The hub positions and radii come from the spec, so the model always sits on the physics wheels. The body is a loft of rounded sections along the car, with wheel arches cut into the lower sides. The paint is clearcoated, and the glasshouse is tinted glass.

| Level | Used from | Detail                                          | Triangles (about) |
| ----- | --------- | ----------------------------------------------- | ----------------- |
| LOD0  | 0 m       | 56 × 36 body grid, 40-segment wheels, 10 spokes | 6,500             |
| LOD1  | 25 m      | 28 × 18, 20-segment wheels, 5 spokes            | 2,300             |
| LOD2  | 80 m      | 12 × 8, 10-segment wheels, no trim              | 500               |

All three levels have the same node tree, so one set of node matrices poses any of them. `CarRenderSystem` switches levels by distance from the camera each frame. The race ghost is drawn with LOD1.

A modelled car can replace the generated one. It must keep the node names and pivots. [car-asset-kit.md](car-asset-kit.md) has the contract, the Blender guide and the checker, and the spec's `overrides.meridian.model` will name the files.
