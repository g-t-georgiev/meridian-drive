# Car asset kit

How to model a car for Meridian Drive in Blender, export it, and check it. The game, the car viewer and the Unreal client read the same files. A modelled car takes the place of the generated one ([hero-car.md](hero-car.md)). The car's spec stays its physics: the model must fit the spec, not the other way round.

The contract below is also code: [`packages/car-check/src/contract.ts`](../packages/car-check/src/contract.ts) has the names and numbers, and `bun run car-check` checks a model against them (see [Checking a car](#checking-a-car)).

## The contract

### Axes and units

- **Metres, at scale 1.** A 4.6 m car is 4.6 Blender units long. Keep the scene's unit scale at 1.0.
- **Blender** is Z up. Model the car **facing −Y**, so Blender's Front view (numpad 1) looks at its nose. Its left side is then +X.
- **The glTF exporter** with **+Y Up** turns that into the game's frame: **Y up, +Z forward, +X left**.
- **The origin** is the car's centre of mass, which is where the spec's coordinates start. A point at `(x, y, z)` in the spec is at `(x, −z, y)` in Blender. For example, the hero car's `wheel_FL` hub `(0.81, −0.21, 1.39)` is at Blender `(0.81, −1.39, −0.21)`.

### Files

- One `.glb` per level of detail, four in all: `<id>_lod0.glb`, `<id>_lod1.glb`, `<id>_lod2.glb` and `<id>_lod3.glb` (for example `vela-gt_lod0.glb`).
- Every level has **the same node tree** (the same names under the same parents): one set of node matrices poses any of them. Leave out what a level doesn't draw by giving its node no mesh, not by deleting the node.
- In Blender, keep each level in its own collection (`lod0` to `lod3`) and export one collection per file.

### Nodes

```
chassis                 root, at the origin (centre of mass), no rotation or scale
├── body                the body shell (required); more meshes may sit beside it under chassis
├── wheel_FL/FR/RL/RR   at the hub centres, no rotation or scale: the game steers and spins them
│   └── (tyre, rim…)    the wheel's meshes, as children
├── light_head_L/R      optional: headlamps (they shine along the node's +Z)
├── light_tail_L/R      optional: tail lamps
├── caliper_FL/FR/…     reserved: brake calipers (they will steer but not spin)
└── steering_wheel      reserved
```

- **`chassis`** is the one root, at the origin, with no rotation and scale 1.
- **Wheel names** are the spec's wheel names (`wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR` for the cars so far). Each wheel node is a direct child of `chassis`.
  - **Its origin** is the hub centre, within **1 cm** of the spec's wheel position.
  - **Its rotation** must be none, and its scale 1. Apply rotation and scale (Ctrl+A) and keep the location. The game and the Unreal client steer and spin each wheel about its pivot's own axes, so those axes must be the car's.
  - **The tyre's radius** must be within **2 cm** of the spec's. The wheel spins about X.
- **Lamps** are found by name. A lamp's light comes from its mesh's centre (or its origin when it has no mesh) and shines along its +Z, which is forward for headlamps.
- **Reserved names**, not animated yet: `caliper_` plus a wheel's suffix (`caliper_FL`), and `steering_wheel`. Use them now, and the parts will move when the game learns how.
- Names are unique. Other names are drawn as they are.

### Materials

Materials are found by name, by their **role**. A name is a role, or a role and a variant after an underscore (`rim_dark`).

| Role         | What it is                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `paint`      | The body colour. The game recolours it (traffic shares the player's models). Only the name `paint` exactly. |
| `glass`      | Windows: tinted, see-through (alpha blend)                                                                  |
| `tyre`       | Rubber                                                                                                      |
| `rim`        | Wheels                                                                                                      |
| `light_head` | Headlamp lenses (emissive)                                                                                  |
| `light_tail` | Tail lamp lenses (emissive red)                                                                             |
| `trim`       | Black plastics, grilles, seals                                                                              |
| `chrome`     | Bright metal                                                                                                |
| `light`      | Other lamps: `light_reverse`, `light_indicator`, `light_accent` (emissive)                                  |

- **Shading:** Principled BSDF, which the exporter writes as glTF metal/roughness PBR.
- **Clearcoat** (`KHR_materials_clearcoat`) is allowed, and paint should have it.
- **Glass:** `alphaMode: BLEND` with the base colour's alpha as its opacity. It is drawn after the solid parts, farthest first, back faces then front faces, with its reflections at full strength. Keep each window one closed surface or one sheet; don't stack glass layers.
- **Double-sided** (`doubleSided`) draws both faces, for single sheets seen from both sides (wheel-arch liners). Everything else has its back faces culled.
- **Bright lamps:** `KHR_materials_emissive_strength` is read; the emissive factor times its strength is the lamp's radiance.
- **Textures:** base colour, metal/roughness, normal, occlusion and emission. Export them as PNG, then compress them into KTX2 with `bun run car-ktx2` ([below](#compressing-textures)). Sides are multiples of 4 (powers of two are best).

### Credit

- **Every modelled car carries its credit in its files.** This is the glTF `asset.copyright` field, with the author and licence, such as `Jane Doe, CC BY 4.0`. In the kit's add-on it is the **Credit** field. In Blender's own exporter it is the Copyright field.
- **The game shows it** beside the map's credit while the car is driven.
- **The checker warns** when a car's LOD0 has none.
- **Before a car is merged,** list it in [DATA_SOURCES.md](../DATA_SOURCES.md#cars). A test checks that every car under `content/cars/` is credited and listed, and that it passes the checker against its spec.

### Budgets

The game aims for car detail on a par with modern racing games, so a car's nearest level is detailed and the others step down steeply with distance.

| Level | Drawn from (medium tier) | Triangles | Primitives (draw calls) | Largest texture |
| ----- | ------------------------ | --------- | ----------------------- | --------------- |
| LOD0  | 0 m (desktops only)      | 250,000   | 80                      | 4096 px         |
| LOD1  | 15 m (0 m on phones)     | 60,000    | 40                      | 2048 px         |
| LOD2  | 40 m                     | 15,000    | 32                      | 1024 px         |
| LOD3  | 100 m                    | 2,000     | 20                      | 512 px          |

- **Quality tiers:** the distances above are the medium tier's. The high tier draws each level 1.5 times as far out, the low tier half as far.
- **Phones** (the low tier) start at LOD1 and never download LOD0. Make LOD1 as good as 60k triangles allow: it is the close-up car there.
- **LOD0** is where the realism lives: bevelled panels, smooth normals, proper rims, tyres and lamp internals. Bake fine detail (grilles, vents, tread) into normal and occlusion maps where you can.

- **Primitives:** a mesh has one primitive per material on it, and each is a draw call per batch. Merge parts that share a material. Each wheel's parts count once per wheel.
- **Size:** all four files of one car together stay **under 30 MB**. KTX2 textures keep a 4K car well inside it.
- **For scale:** the generated hero car, a placeholder, has three levels of about 6,500, 2,300 and 500 triangles (31, 31 and 16 primitives) and no LOD3.

### Shared with Unreal

The Unreal client uses the same names: `chassis` at the centre of mass, and `wheel_FL…` at the hub pivots. Unreal is centimetres, Z up and X forward. Its glTF importer converts from the file's metres, Y up and +Z forward, so the same `.glb` files import as they are. Spec positions stay in metres in the spec. For FBX or a manual import, scale by 100 and turn the car to face +X.

## Exporting from Blender

File → Export → glTF 2.0, once per level, with that level's collection active:

- **Format:** glTF Binary (`.glb`).
- **Include:** Limit to **Active Collection**. Leave out cameras and lights (lamps are nodes, not Blender lights).
- **Transform:** **+Y Up** on.
- **Data → Mesh:** Apply Modifiers on; UVs and Normals on; Tangents optional (the game makes them if missing). Vertex colours off.
- **Data → Material:** Export. **Images:** PNG (the KTX2 step below takes PNG only).
- **Compression:** Draco **off** (the game's loader doesn't decode it).
- **Animation, Shape Keys, Skinning:** off.
- **Copyright:** the car's credit (author and licence).

Blender keeps object names unique across the file, so the same name can't be used in two collections. Name the lower levels' objects with a suffix (`wheel_FL.lod1`, `body.lod3`). The kit's add-on (below) makes the copies with those suffixes and strips them as it exports. Without the add-on, keep each level in its own `.blend` file.

### Compressing textures

```sh
bun run car-ktx2 content/cars/<id>/<id>_lod0.glb content/cars/<id>/<id>_lod1.glb … [--fit] [--no-rdo]
```

It recompresses each file's PNG textures into KTX2 with Basis Universal UASTC payloads (glTF `KHR_texture_basisu`, Zstandard-supercompressed, mips included), in place. The original is kept beside it as `<name>.png-textures.glb`; don't commit those. The game transcodes each texture as it loads: to BC7 on desktops, ASTC or ETC2 on phones, plain RGBA where the GPU has none of them. Compressed, a texture takes a quarter of its RGBA size in GPU memory.

- **Colour** maps (base colour, emission) are encoded as sRGB, **normal maps** with the encoder's normal-map settings, the rest (metal/roughness, occlusion) as linear data. The tool finds out which is which from the materials.
- **Left as they are,** with a note: JPEG images, sides that aren't multiples of 4, and images over the encoder's limit of about 12 megapixels. A 4096 × 4096 map is over it: `--fit` halves such an image until it fits (to 2048 × 2048), otherwise it stays PNG.
- `--no-rdo` turns off rate-distortion optimisation: a slightly better image in a bigger file.

The encoder is a developer tool only: it never ships with the game. Player liveries won't use image files at all (see [liveries.md](liveries.md)).

## The Blender kit

[`tools/blender/meridian_car_kit.py`](../tools/blender/meridian_car_kit.py) is a Blender add-on for 4.2 or later.

- **Install:** Edit → Preferences → Add-ons → Install from Disk, then tick it.
- **Where:** a **Meridian** tab in the 3D view's sidebar (N).

It has three buttons:

- **Make LOD collections:** copies the car in the `lod0` collection into `lod1`, `lod2` and `lod3`, named `<name>.lod1` and so on, ready to simplify.
- **Check:** checks each level's names, parents and transforms against the contract, and lists problems in the status bar and the Info editor. It doesn't read the spec: run `car-check` on the exported files for that.
- **Export LODs:** writes `<id>_lod0.glb` to `<id>_lod3.glb` into the folder set in the panel, one per collection.
  - It takes the `.lodN` suffixes off the names and uses the settings above.
  - It skips a level with errors.
  - It prints the `car-check` command for the files to the system console (Window → Toggle System Console).

### A template from the spec

```sh
bun run car-template --spec crates/vehicle/cars/<id>.json --out <id>_template.glb
```

It writes the contract's node tree with everything where the spec puts it:

- `chassis` at the origin;
- a box `body` the size of a car on those wheels;
- each `wheel_XX` at its hub, with a tyre of the spec's radius;
- the four lamps;
- one material per role.

Import it into a collection named `lod0` (File → Import → glTF 2.0) and model over it. It passes `car-check`, so every pivot starts right.

## The first car, step by step

1. **Start from the spec.** Copy `crates/vehicle/cars/hero-gt.json` to a new spec, or use the hero car's own. The wheel positions and radii are fixed by the physics.
2. **Lay out the pivots.** Make the spec's template (`bun run car-template`, above) and import it into a collection named `lod0`. By hand instead: add an Empty named `chassis` at the origin, and one Empty per wheel at its hub, converted to Blender as above (`x, −z, y`), each parented to `chassis`.
3. **Model** the body facing −Y around the origin. Model each wheel (tyre, rim) centred on its Empty and parent the meshes to it. Name the body `body`. Add lamps as meshes named `light_head_L` and so on.
4. **Materials:** name them by role (`paint`, `glass`, `tyre`, `rim`, …).
5. **Apply transforms:** select everything and use Ctrl+A → Rotation & Scale. The wheel Empties keep their location and end up with no rotation or scale.
6. **Make the lower levels:** use **Make LOD collections**, then simplify `lod1`, `lod2` and `lod3` to their budgets (Decimate, fewer wheel segments, merged trim). Press **Check**.
7. **Export** with **Export LODs**, into `content/cars/<id>/`, as `<id>_lod0.glb` to `<id>_lod3.glb`. If the car has textures, compress them: `bun run car-ktx2` on the four files ([Compressing textures](#compressing-textures)).
8. **Check:** `bun run car-check <id>_lod0.glb <id>_lod1.glb <id>_lod2.glb <id>_lod3.glb --spec <spec>.json`. Fix every error; read the warnings.
9. **Look at it** in the car viewer ([below](#the-car-viewer)), then in the game: put the files under `content/cars/<id>/` and name them in the spec (see [In the game](#in-the-game)).

## In the game

A car spec names its model in `overrides.meridian`:

```jsonc
"overrides": { "meridian": { "model": "vela/vela-gt", "paint": [0.04, 0.16, 0.42] } }
```

- **`model`** names one of these:
  - `hero-gt`: the generated hero car;
  - a **.glb set**: a path under `content/cars/` (`vela/vela-gt` loads `content/cars/vela/vela-gt_lod0.glb` to `_lod3`), a URL, or one of the files by name (`vela-gt_lod0.glb`).
- **Missing levels:** a missing lower level is skipped, and the last level loaded is drawn from there on.
- **Phones** load from LOD1 down; LOD0 is never fetched there.
- **Fallback:** when the nearest level can't be loaded, the car is drawn as the generated hero car, and the console says why.
- **Check on load:** a loaded model is checked against the spec, and any contract errors (a wheel off its hub, say) are logged as warnings. The model is still drawn, so the mistake shows.
- **`paint`** recolours the `paint` material of whatever is loaded. Traffic cars share the player's model and repaint it per car.
- **Shared loading:** the player's car, its race ghost and the traffic load the model once (`CarModels` in `apps/game/src/car-model.ts`).

## The car viewer

```sh
bun run --filter @meridian/car-viewer dev
```

This opens `apps/car-viewer` at http://localhost:5183. It draws a car with the game's renderer.

**Cars it can show:**

- **Generated, for a game spec:** the hero car, the Blender template, or the placeholder.
- **A modelled car:** drop its `.glb` files onto the view, or pick them with **Files**. Add its spec `.json` to check against that; otherwise the spec picked in the panel is used.

**The panel:**

- **Level:** Auto picks the level by distance, as the game does at the medium tier. 0 to 3 fix it.
- **Light:**
  - **Light** is the game's day.
  - **Dark** is its night, with the car's lamps lit from their nodes.
  - **Showcase** is a grey studio like the car-showcase project's (#8a8d90 backdrop and floor), to compare with its renders.
  - **Studio** is a lighter neutral studio.
- **Camera:** Orbit (drag and scroll), or one of the car-showcase project's three cameras: Front ¾, Rear ¾ and Side (also `?shot=front|rear|side`). Dragging or scrolling goes back to orbiting.
- **Paint** recolours the `paint` material, as the game does.
- **Wheels:** steer the front wheels, and spin all four, through their nodes.
- **Check:** the checker's report for every level, with:
  - triangles, primitives, texture size and file size against the budgets;
  - every error and warning.

### Comparing with the showcase

Each car-graphics change is judged on the same three shots. The viewer's smoke test renders the Coupe Proto-7 from the car-showcase's cameras at 1600 × 900, in its own paint, in the Showcase and Studio lights. It writes `coupe-<light>-<shot>.png` to `apps/car-viewer/test-output/` (in CI, the `sandbox-render` artifact). Then:

```sh
bun apps/car-viewer/scripts/compare.ts apps/car-viewer/test-output <car-showcase>/renders apps/car-viewer/test-output/compare
```

- **Frame times:** `SMOKE_CHANNEL=msedge bun scripts/timing.ts` in `apps/car-viewer` times every render pass on this machine's GPU, as the high, medium and low tiers would draw the coupe close up.

- **Output:** for each shot, `compare-<shot>.png` (the showcase's grey-studio render left, ours right), `diff-<shot>.png` (brighter where they differ), and the mean difference (lower is closer).
- **Running it locally on Windows:** `SMOKE_GPU=1 SMOKE_CHANNEL=msedge bun scripts/smoke.ts` in `apps/car-viewer` (Edge's headless WebGPU works through Direct3D; the bundled Chromium has none).
- **Reading the difference:** the showcase's materials are tuned a little differently from the game's files (paint metalness, glass opacity, lamp strength), and its lights are three.js's. So the number never reaches 0: watch it fall as the renderer improves, and look at the pictures.

## Checking a car

```sh
bun run car-check <glb...> --spec <car.json> [--lod 0|1|2] [--json]
```

- **Level of detail:** each file's comes from its name (`_lod1.glb`), or from `--lod`.
- **Per file**, it checks:
  - the root;
  - the body;
  - the wheels against the spec: names, parents, pivots, rotation and scale, hubs, tyre radii;
  - stray `wheel_` and `caliper_` names, and lamp names and directions;
  - material roles;
  - the car's size, which catches wrong units or a wrong up axis;
  - the level's budgets and the file's size.
- **With several files**, it also checks that the levels share one node tree, that none is missing, and the total size.
- **Output:** it prints each issue as `error` or `warning` with a code, and exits 1 on any error. `--json` prints the full reports, with the measured hubs, radii, triangles and size.

It names the usual export mistakes. A car facing backwards (modelled facing +Y in Blender), exported in centimetres, or exported without +Y up puts every hub in a predictable wrong place, and the error says which mistake it was.

`@meridian/car-check` is also a library (`checkCar`, `checkSet`), for the car viewer and tests. Its tests run it on the generated hero car at every level, which must pass, and on deliberately broken copies.
