# @meridian/render

The custom WebGPU renderer, first slice.

- `initWebGpu(canvas)`: adapter, device, canvas swap chain that follows the element size (pixel ratio capped at 2).
- `loadGltf(bytes)`: glTF 2.0 loader for `.glb` and `.gltf` (embedded or external buffers). Node TRS and matrices, interleaved and normalised attributes, 32-bit indices, computed normals when missing, PBR metallic-roughness plus `KHR_materials_clearcoat`. Pure data, so it also runs in workers and tools.
- `FrameGraph`: passes declare the named resources they read and write; `compile()` culls passes nothing consumes (unless marked `sideEffect` or writing an imported resource), orders the rest topologically and reports cycles and reads with no producer. Transient textures (format, sample count, size relative to the output or absolute) come from a `TexturePool` keyed by descriptor: taken at a resource's first use in the frame and returned after its last, so disjoint lifetimes share memory and warm frames allocate nothing. Imported textures (the swap chain) are bound per frame. Engine-agnostic.
- `Renderer`: forward PBR (GGX specular, Lambert diffuse, analytic environment BRDF), a clearcoat lobe for car paint, hemisphere ambient, analytic sky with sun disc, 4x MSAA, on the frame graph: `opaque` (HDR `rgba16float` + `depth24plus`) -> `sky` (loads both, resolves MSAA into `hdr`) -> `tonemap` (exposure from `Environment`, ACES, gamma encode unless the output is `-srgb`). Renders into any texture: a canvas or an offscreen target.
- `OrbitCamera`, column-major `math` helpers (WebGPU depth range 0..1).
- `placeholderCarGlb()`: a box-and-cylinder car built to the asset naming contract (`body`, `wheel_FL/FR/RL/RR` at the hub centres, `light_head_*`, `light_tail_*`; Y up, +Z forward, +X left; wheel positions match `crates/vehicle/cars/sample-coupe.json`).

Not yet: textures, shadows (cached cascades), clustered lights, reflection probes, GPU culling. See the plan's Renderer core phase.

`vp test` (Vitest) covers the loader, maths and frame graph (ordering, culling, cycles, pooling, resize, with a fake device) in Node. The pixels are checked by `apps/sandbox` (`bun run --filter @meridian/sandbox smoke`), which renders the car in headless Chromium with WebGPU on SwiftShader.
