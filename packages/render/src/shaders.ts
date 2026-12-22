/** WGSL sources. Kept as strings so the package needs no bundler plugin. */
import { DRAW_LIST_WGSL } from './cull-pass.ts';
import { IBL_WGSL } from './ibl-gpu.ts';
import { CLUSTER_WGSL } from './light-pass.ts';
import { SKY_RADIANCE_WGSL } from './sky.ts';

const frameUniforms = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  invViewProj: mat4x4f,
  cameraPos: vec4f,
  sunDir: vec4f,      // xyz: direction towards the sun
  sunColor: vec4f,    // rgb: radiance, a: unused
  skyZenith: vec4f,
  skyHorizon: vec4f,
  ground: vec4f,
  params: vec4f,      // x: exposure, y: emissive scale, z: bloom strength, w: vignette
  shadowMats: array<mat4x4f, 4>,
  shadowSplits: vec4f,  // far view distance of each cascade
  shadowTexel: vec4f,   // world size of a shadow texel per cascade
  shadowParams: vec4f,  // x: normal offset (texels), y: blend fraction, z: debug tint, w: cascades
  cameraForward: vec4f,
  viewport: vec4f,      // width, height, 1/width, 1/height
  clusters: vec4f,      // near, far, slices / log(far / near), light count
  ibl: vec4f,           // x: use reflection probes, y: probe debug tint, z: hide the sun disk
  // TAA: this frame's view-projection without the jitter, and last frame's (both relative to
  // this frame's origin), for motion vectors; x, y: the jitter in pixels, z: 1 = history valid.
  unjitteredViewProj: mat4x4f,
  prevViewProj: mat4x4f,
  taa: vec4f,
};
@group(0) @binding(0) var<uniform> frame: Frame;
`;

/**
 * `finite`: a radiance the HDR targets can hold. One NaN or infinity in them doesn't stay one
 * pixel: TAA keeps it in the history, and bloom's half-size levels spread it over blocks of
 * 64 pixels and more, all black. NaN is told by its bits, since a compiler may assume there is
 * none and drop `c != c`. The cap leaves rgba16float (65504 at most) room for blended glass.
 */
export const FINITE_WGSL = /* wgsl */ `
const MAX_RADIANCE = 16384.0;
fn finite(c: vec3f) -> vec3f {
  let nan = any((bitcast<vec3u>(c) & vec3u(0x7fffffffu)) > vec3u(0x7f800000u));
  return clamp(select(c, vec3f(0.0), nan), vec3f(0.0), vec3f(MAX_RADIANCE));
}
`;

export const PBR_WGSL = /* wgsl */ `
${frameUniforms}
${FINITE_WGSL}
@group(0) @binding(1) var shadowMap: texture_depth_2d_array;
@group(0) @binding(2) var shadowSmp: sampler_comparison;
${IBL_WGSL}
${CLUSTER_WGSL}
@group(3) @binding(0) var<storage, read> lights: array<Light>;
@group(3) @binding(1) var<storage, read> clusterGrid: array<vec2u>;
@group(3) @binding(2) var<storage, read> clusterLights: array<u32>;
${DRAW_LIST_WGSL}
// The fragment's instance (its material factors), loaded at the top of fs.
var<private> draw: Instance;

// Material textures (TEXTURE_SLOTS order). Empty slots hold 1x1 defaults.
// Screen-space ambient occlusion (r) and contact shadow (g), per pixel, with the view depth
// they were found at (b); white without them.
@group(0) @binding(8) var aoMap: texture_2d<f32>;

// The AO of this fragment: of its texel and the four neighbours, the one at the nearest depth
// (at an edge, a texel's AO may belong to the surface in front).
fn screenOcclusion(position: vec2f, worldPos: vec3f) -> vec2f {
  let size = vec2i(textureDimensions(aoMap));
  if (size.x == 1) { return vec2f(1.0); }
  // The map is at half resolution.
  let px = vec2i(position * vec2f(size) / frame.viewport.xy);
  let z = dot(worldPos - frame.cameraPos.xyz, frame.cameraForward.xyz);
  let offsets = array<vec2i, 5>(vec2i(0, 0), vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
  var best = vec2f(1.0);
  var error = 1e9;
  for (var k = 0; k < 5; k++) {
    let t = textureLoad(aoMap, clamp(px + offsets[k], vec2i(0), size - 1), 0);
    let e = abs(t.b - z);
    if (e < error) { error = e; best = t.rg; }
  }
  return best;
}

@group(2) @binding(0) var baseColorTex: texture_2d<f32>;
@group(2) @binding(1) var baseColorSmp: sampler;
@group(2) @binding(2) var metalRoughTex: texture_2d<f32>;
@group(2) @binding(3) var metalRoughSmp: sampler;
@group(2) @binding(4) var normalTex: texture_2d<f32>;
@group(2) @binding(5) var normalSmp: sampler;
@group(2) @binding(6) var occlusionTex: texture_2d<f32>;
@group(2) @binding(7) var occlusionSmp: sampler;
@group(2) @binding(8) var emissiveTex: texture_2d<f32>;
@group(2) @binding(9) var emissiveSmp: sampler;

struct VsOut {
  // Invariant: the depth prepass computes the same depth, so the opaque pass's less-equal holds.
  @invariant @builtin(position) position: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) tangent: vec4f,
  @location(4) @interpolate(flat) instance: u32,
  // Clip positions without the jitter, this frame and last (motion vectors).
  @location(5) clip: vec4f,
  @location(6) prevClip: vec4f,
  // Object-space position: paint flakes stay put on the body.
  @location(7) local: vec3f,
};

@vertex
fn vs(
  @location(0) position: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) tangent: vec4f,
  @builtin(instance_index) instanceIndex: u32,
) -> VsOut {
  var out: VsOut;
  // The batch's visible list (filled by the cull pass) maps instance_index to the instance.
  let id = visible[drawBatch.offset + instanceIndex];
  let inst = instances[id];
  out.instance = id;
  let world = inst.model * vec4f(position, 1.0);
  out.worldPos = world.xyz;
  out.local = position;
  out.normal = normalize((inst.normalMatrix * vec4f(normal, 0.0)).xyz);
  out.tangent = vec4f((inst.model * vec4f(tangent.xyz, 0.0)).xyz, tangent.w);
  out.uv = uv;
  out.position = frame.viewProj * world;
  out.clip = frame.unjitteredViewProj * world;
  out.prevClip = frame.prevViewProj * (inst.prevModel * vec4f(position, 1.0));
  return out;
}

const PI = 3.14159265;

// The dot product of two unit vectors can round to just over 1. Unclamped, that makes d zero on
// a very smooth surface (an infinite highlight) and pow's base negative below (NaN on Direct3D).
fn ggx(nhRaw: f32, a: f32) -> f32 {
  let nh = min(nhRaw, 1.0);
  let a2 = a * a;
  let d = max(nh * nh * (a2 - 1.0) + 1.0, 1e-7);
  return a2 / (PI * d * d);
}

fn smithG(nv: f32, nl: f32, a: f32) -> f32 {
  let k = a * 0.5;
  return (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
}

// Schlick's (1 - cos)^5.
fn schlick(cosine: f32) -> f32 {
  return pow(clamp(1.0 - cosine, 0.0, 1.0), 5.0);
}

fn fresnel(f0: vec3f, vh: f32) -> vec3f {
  return f0 + (1.0 - f0) * schlick(vh);
}

// 3x3 taps of bilinear comparison: a 4x4-texel PCF footprint.
fn cascadeShadow(i: i32, worldPos: vec3f, ng: vec3f) -> f32 {
  // Normal offset: push the lookup off the surface by a texel-sized amount (fights acne).
  let p = worldPos + ng * frame.shadowTexel[i] * frame.shadowParams.x;
  let clip = frame.shadowMats[i] * vec4f(p, 1.0);
  let uv = clip.xy * vec2f(0.5, -0.5) + 0.5;
  if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || clip.z > 1.0) { return 1.0; }
  let texel = 1.0 / f32(textureDimensions(shadowMap).x);
  var lit = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      lit += textureSampleCompareLevel(shadowMap, shadowSmp, uv + vec2f(f32(x), f32(y)) * texel, i, clip.z);
    }
  }
  return lit / 9.0;
}

var<private> CASCADE_TINT: array<vec3f, 4> = array<vec3f, 4>(
  vec3f(1.0, 0.35, 0.35), vec3f(0.35, 1.0, 0.35), vec3f(0.35, 0.5, 1.0), vec3f(1.0, 1.0, 0.35)
);

struct ShadowSample { lit: f32, cascade: i32 };

// Sun visibility: the cascade covering this view depth, blended into the next one near its
// far end, fading out at the shadow distance.
fn sunShadow(worldPos: vec3f, ng: vec3f) -> ShadowSample {
  let depth = dot(worldPos - frame.cameraPos.xyz, frame.cameraForward.xyz);
  let count = i32(frame.shadowParams.w);
  var i = 0;
  while (i < count && depth > frame.shadowSplits[i]) { i++; }
  if (i >= count) { return ShadowSample(1.0, count); }
  let start = select(0.0, frame.shadowSplits[max(i - 1, 0)], i > 0);
  let end = frame.shadowSplits[i];
  let t = (depth - start) / max(end - start, 1e-4);
  let blendStart = 1.0 - frame.shadowParams.y;
  var lit = cascadeShadow(i, worldPos, ng);
  if (t > blendStart) {
    let w = (t - blendStart) / frame.shadowParams.y;
    let next = select(1.0, cascadeShadow(i + 1, worldPos, ng), i + 1 < count);
    lit = mix(lit, next, w);
  }
  return ShadowSample(lit, i);
}

// Cook-Torrance specular + Lambert diffuse for one light, times N.L.
fn baseLobe(n: vec3f, v: vec3f, l: vec3f, albedo: vec3f, metallic: f32, a: f32, f0: vec3f) -> vec3f {
  let h = normalize(v + l);
  let nv = max(dot(n, v), 1e-4);
  let nl = max(dot(n, l), 0.0);
  let F = fresnel(f0, max(dot(v, h), 0.0));
  let spec = ggx(max(dot(n, h), 0.0), a) * smithG(nv, nl, a) * F / max(4.0 * nv * nl, 1e-4);
  let diffuse = (1.0 - F) * (1.0 - metallic) * albedo / PI;
  return (diffuse + spec) * nl;
}

// The base layer's specular part alone, times N.L (what glass reflects at full strength).
fn specLobe(n: vec3f, v: vec3f, l: vec3f, a: f32, f0: vec3f) -> vec3f {
  let h = normalize(v + l);
  let nv = max(dot(n, v), 1e-4);
  let nl = max(dot(n, l), 0.0);
  let F = fresnel(f0, max(dot(v, h), 0.0));
  return ggx(max(dot(n, h), 0.0), a) * smithG(nv, nl, a) * F / max(4.0 * nv * nl, 1e-4) * nl;
}

// Metallic flakes: a 3D grid of cells (0.5 mm) in object space, a third of them holding a
// flake tilted up to ~25° off the surface. Returns the flake's normal and how much of it shows
// (fading to none where a pixel covers many cells, so distant paint is its average colour, not
// noise; TAA averages what's left).
struct Flake { n: vec3f, weight: f32 };
fn hash3(p: vec3i) -> vec3f {
  var h = vec3u(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  h = (h.x ^ h.y ^ h.z) * vec3u(1597334673u, 3812015801u, 2798796415u);
  return vec3f(h) / 4294967295.0;
}
fn paintFlake(local: vec3f, n: vec3f) -> Flake {
  let cell = 0.0005;
  let p = local / cell;
  let footprint = length(fwidth(p));
  let h = hash3(vec3i(floor(p)));
  let tilt = (h * 2.0 - 1.0) * 0.45;
  let present = select(0.0, 1.0, h.x > 0.66);
  return Flake(normalize(n + tilt), present * (1.0 - smoothstep(1.0, 6.0, footprint)));
}

// The clearcoat's specular lobe for one light, times N.L.
fn coatLobe(n: vec3f, v: vec3f, l: vec3f, cc: f32, a: f32) -> f32 {
  let h = normalize(v + l);
  let nv = max(dot(n, v), 1e-4);
  let nl = max(dot(n, l), 0.0);
  let fc = fresnel(vec3f(0.04), max(dot(v, h), 0.0)).x * cc;
  return ggx(max(dot(n, h), 0.0), a) * smithG(nv, nl, a) * fc / max(4.0 * nv * nl, 1e-4) * nl;
}

struct LocalLight { dir: vec3f, radiance: vec3f };

// Inverse-square falloff with a smooth window to zero at the range; spot cone smoothstep.
fn localLight(light: Light, worldPos: vec3f) -> LocalLight {
  let toLight = light.posRange.xyz - worldPos;
  let d2 = max(dot(toLight, toLight), 1e-4);
  let l = toLight * inverseSqrt(d2);
  let x = d2 / (light.posRange.w * light.posRange.w);
  let window = clamp(1.0 - x * x, 0.0, 1.0);
  var atten = window * window / d2;
  if (light.colorKind.w > 0.5) {
    let spot = smoothstep(light.dirCos.w, light.extra.x, dot(-l, light.dirCos.xyz));
    atten *= spot * spot;
  }
  return LocalLight(l, light.colorKind.rgb * atten);
}

// The cluster a fragment falls in, or none past the clustered depth range.
fn clusterOf(fragXY: vec2f, depth: f32) -> i32 {
  if (depth < frame.clusters.x || depth > frame.clusters.y) { return -1; }
  let tile = min(vec2u(fragXY * frame.viewport.zw * vec2f(f32(CLUSTER_X), f32(CLUSTER_Y))), vec2u(CLUSTER_X - 1u, CLUSTER_Y - 1u));
  let slice = min(u32(log(depth / frame.clusters.x) * frame.clusters.z), CLUSTER_Z - 1u);
  return i32(tile.x + tile.y * CLUSTER_X + slice * CLUSTER_X * CLUSTER_Y);
}

// The glass pass: blend see-through surfaces over the scene (premultiplied alpha).
override glassPass: bool = false;

@fragment
fn fs(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  return shade(in, front);
}

// Screen motion since last frame, in UV units (TAA reprojects its history by it).
fn motion(clip: vec4f, prevClip: vec4f) -> vec2f {
  return (clip.xy / clip.w - prevClip.xy / prevClip.w) * vec2f(0.5, -0.5);
}

struct SceneOut {
  @location(0) color: vec4f,
  @location(1) motion: vec2f,
};

// The main view with TAA: colour and motion vectors.
@fragment
fn fsMotion(in: VsOut, @builtin(front_facing) front: bool) -> SceneOut {
  return SceneOut(shade(in, front), motion(in.clip, in.prevClip));
}

fn shade(in: VsOut, front: bool) -> vec4f {
  draw = instances[in.instance];
  // Sample everything up front (uniform control flow).
  let baseTexel = textureSample(baseColorTex, baseColorSmp, in.uv);
  let mr = textureSample(metalRoughTex, metalRoughSmp, in.uv);
  let normalTexel = textureSample(normalTex, normalSmp, in.uv).xyz;
  let occlusionTexel = textureSample(occlusionTex, occlusionSmp, in.uv).r;
  let emissiveTexel = textureSample(emissiveTex, emissiveSmp, in.uv).rgb;
  // See-through materials (opacity < 1) are blended in the glass pass. Elsewhere (probe
  // captures, which aren't sorted) they're screen-door dithered with a 4x4 Bayer pattern.
  if (!glassPass && draw.maps.z > 0.0) {
    let p = vec2u(in.position.xy) % vec2u(4u);
    let bayer = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
    if ((bayer[p.y * 4u + p.x] + 0.5) / 16.0 < draw.maps.z) { discard; }
  }

  // Normal mapping through the TBN (glTF: bitangent = cross(normal, tangent) * w).
  var ng = normalize(in.normal);
  var t = in.tangent.xyz - ng * dot(ng, in.tangent.xyz);
  t = t / max(length(t), 1e-6);
  let b = cross(ng, t) * in.tangent.w;
  let tn = (normalTexel * 2.0 - 1.0) * vec3f(draw.maps.x, draw.maps.x, 1.0);
  var n = normalize(t * tn.x + b * tn.y + ng * tn.z);
  if (!front) { n = -n; ng = -ng; }
  let shadow = sunShadow(in.worldPos, ng);
  let flake = paintFlake(in.local, n);
  let screenAo = screenOcclusion(in.position.xy, in.worldPos);
  let v = normalize(frame.cameraPos.xyz - in.worldPos);
  let nv = max(dot(n, v), 1e-4);

  let metallic = draw.surface.x * mr.b;
  let roughness = clamp(draw.surface.y * mr.g, 0.04, 1.0);
  let a = roughness * roughness;
  var albedo = draw.baseColor.rgb * baseTexel.rgb;
  // Metallic paint: the colour deepens towards grazing angles (the flop); flakes sparkle.
  let flakeAmount = draw.maps.w;
  if (flakeAmount > 0.0) {
    albedo *= mix(1.0, mix(0.55, 1.25, pow(nv, 0.7)), flakeAmount);
  }
  let ao = mix(1.0, occlusionTexel, draw.maps.y) * screenAo.r;
  let f0 = mix(vec3f(0.04), albedo, metallic);
  let cc = draw.surface.z;
  let ca = max(draw.surface.w, 0.02);
  let ca2 = ca * ca;

  // Sun.
  let sunL = normalize(frame.sunDir.xyz);
  let sun = frame.sunColor.rgb * min(shadow.lit, screenAo.g);
  var color = baseLobe(n, v, sunL, albedo, metallic, a, f0) * sun;
  // The clearcoat is smooth over the base's bumps: it takes the surface's own normal.
  let nc = ng;
  var coat = coatLobe(nc, v, sunL, cc, ca2) * sun;
  // Flake glints: a sharp lobe off each flake's tilted normal, in the base layer's colour.
  if (flakeAmount > 0.0) {
    let hv = normalize(v + sunL);
    let glint = pow(max(dot(flake.n, hv), 0.0), 600.0) * 40.0 * flake.weight * flakeAmount;
    color += (albedo * 6.0 + vec3f(0.04)) * glint * max(dot(ng, sunL), 0.0) * sun;
  }
  // The reflected light alone: glass keeps it at full strength and lets the rest through.
  var reflected = specLobe(n, v, sunL, a, f0) * sun;

  // Point and spot lights of this fragment's cluster.
  let depth = dot(in.worldPos - frame.cameraPos.xyz, frame.cameraForward.xyz);
  let cluster = clusterOf(in.position.xy, depth);
  if (cluster >= 0) {
    let cell = clusterGrid[cluster];
    for (var i = 0u; i < cell.y; i++) {
      let local = localLight(lights[clusterLights[cell.x + i]], in.worldPos);
      color += baseLobe(n, v, local.dir, albedo, metallic, a, f0) * local.radiance;
      reflected += specLobe(n, v, local.dir, a, f0) * local.radiance;
      coat += coatLobe(nc, v, local.dir, cc, ca2) * local.radiance;
    }
  }

  // Image-based ambient: SH9 irradiance and the prefiltered environment (sky and up to two
  // parallax-corrected probes) under the split-sum BRDF.
  var env = EnvBlend(vec2i(-1), vec2f(0.0), 1.0);
  if (frame.ibl.x > 0.5) { env = envBlend(in.worldPos); }
  let r = reflect(-v, n);
  let ab = envBrdfLut(nv, roughness);
  let envSpec = f0 * ab.x + ab.y;
  color += envIrradiance(env, n) / PI * albedo * (1.0 - metallic) * (1.0 - envSpec) * ao;
  let envReflected = envSpecular(env, in.worldPos, r, roughness) * envSpec * ao;
  color += envReflected;
  reflected += envReflected;

  // Clearcoat: a second, smooth dielectric lobe on top (car paint lacquer).
  if (cc > 0.0) {
    let ncv = max(dot(nc, v), 1e-4);
    let fcEnv = (0.04 + 0.96 * schlick(ncv)) * cc;
    let coatReflected = coat + envSpecular(env, in.worldPos, reflect(-v, nc), ca) * fcEnv;
    color = color * (1.0 - fcEnv) + coatReflected;
    reflected = reflected * (1.0 - fcEnv) + coatReflected;
  }

  let emitted = draw.emissive.rgb * emissiveTexel * frame.params.y;
  color += emitted;
  if (frame.shadowParams.z > 0.0 && shadow.cascade < 4) { color *= CASCADE_TINT[shadow.cascade]; }
  // Probe debug: red the strongest probe's weight, green the second's, blue the sky's.
  if (frame.ibl.y > 0.5) { color *= vec3f(0.25) + 0.75 * vec3f(env.weight.x, env.weight.y, env.sky); }
  if (glassPass) {
    // Premultiplied over the scene (blend: one, one-minus-src-alpha): the body colour covers
    // opacity of what's behind; reflections and glow are added at full strength.
    let opacity = 1.0 - draw.maps.z;
    return vec4f(finite((color - reflected - emitted) * opacity + reflected + emitted), opacity);
  }
  // Linear HDR radiance; the tonemap pass applies exposure and encodes for the display.
  return vec4f(finite(color), 1.0);
}
`;

export const SKY_WGSL = /* wgsl */ `
${frameUniforms}
${SKY_RADIANCE_WGSL}
@group(0) @binding(3) var envMaps: texture_cube_array<f32>;
@group(0) @binding(4) var envSmp: sampler;
struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) ndc: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  // One triangle covering the screen, at the far plane.
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(p, 1.0, 1.0);
  out.ndc = p;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  return skyColor(in);
}

fn skyColor(in: VsOut) -> vec4f {
  let far = frame.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let d = normalize(far.xyz / far.w - frame.cameraPos.xyz);
  // Probe captures see the environment's own sky, softboxes and all (its sharpest mip).
  if (frame.ibl.z > 0.5) { return vec4f(textureSampleLevel(envMaps, envSmp, d, 0, 0.0).rgb, 1.0); }
  // The environment cube's sky without its softboxes (a studio's backdrop hides them).
  let sunDir = normalize(frame.sunDir.xyz);
  var c = skyGradient(d, frame.skyZenith.rgb, frame.skyHorizon.rgb, frame.ground.rgb, sunDir, frame.sunColor.rgb);
  // The sun's disc, except in probe captures (the sun is lit analytically).
  let sun = max(dot(d, sunDir), 0.0) * (1.0 - frame.ibl.z);
  c += frame.sunColor.rgb * pow(sun, 2000.0) * 8.0;
  return vec4f(c, 1.0);
}

struct SkyOut {
  @location(0) color: vec4f,
  @location(1) motion: vec2f,
};

// With TAA: the sky's motion is the camera's turn (points at infinity: w = 0).
@fragment
fn fsMotion(in: VsOut) -> SkyOut {
  let far = frame.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let d = normalize(far.xyz / far.w - frame.cameraPos.xyz);
  let clip = frame.unjitteredViewProj * vec4f(d, 0.0);
  let prev = frame.prevViewProj * vec4f(d, 0.0);
  return SkyOut(skyColor(in), (clip.xy / clip.w - prev.xy / prev.w) * vec2f(0.5, -0.5));
}
`;

const fullscreenTriangle = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return vec4f(p, 0.0, 1.0);
}
`;

/**
 * HDR to display: exposure, plus the bloom (`bloom` texture times params.z), through the ACES
 * reference tone curve (Stephen Hill's fit of the RRT and ODT, in the ACES AP1 space, so very
 * bright colours desaturate towards white as on film rather than clipping to a hue), a
 * vignette (params.w: how much the corners darken), then the sRGB transfer function unless the
 * output format is already sRGB (the `encodeGamma` override).
 */
export const TONEMAP_WGSL = /* wgsl */ `
${frameUniforms}
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var linearSmp: sampler;
override encodeGamma: bool = true;
${fullscreenTriangle}
// sRGB -> AP1 (with the RRT's saturation step folded in), and back.
const ACES_IN = mat3x3f(
  vec3f(0.59719, 0.07600, 0.02840),
  vec3f(0.35458, 0.90834, 0.13383),
  vec3f(0.04823, 0.01566, 0.83777),
);
const ACES_OUT = mat3x3f(
  vec3f(1.60475, -0.10208, -0.00327),
  vec3f(-0.53108, 1.10813, -0.07276),
  vec3f(-0.07367, -0.00605, 1.07602),
);
fn acesFitted(c: vec3f) -> vec3f {
  let v = ACES_IN * c;
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(ACES_OUT * (a / b), vec3f(0.0), vec3f(1.0));
}
fn srgbEncode(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(hdr));
  let uv = p.xy / size;
  var c = textureLoad(hdr, vec2i(p.xy), 0).rgb;
  c += textureSampleLevel(bloom, linearSmp, uv, 0.0).rgb * frame.params.z;
  // The fit expects the scene at the ACES reference exposure: 1 / 0.6 of ours.
  var t = acesFitted(c * frame.params.x / 0.6);
  // A soft vignette, by distance from the centre on the screen's own aspect.
  let d = (uv - 0.5) * vec2f(size.x / size.y, 1.0);
  t *= 1.0 - frame.params.w * smoothstep(0.35, 1.1, length(d));
  if (encodeGamma) { t = srgbEncode(t); }
  return vec4f(t, 1.0);
}
`;

/**
 * Bloom, as a chain of half-size levels (Jimenez, "Next generation post processing in Call of
 * Duty: Advanced Warfare", 2014). Going down, each level is a 13-tap filter of the one above:
 * five overlapping 2x2 boxes, weighted. The first level also keeps only what's brighter than
 * `threshold` (a soft knee below it) and averages its boxes by 1 / (1 + luma), so a single
 * very bright pixel doesn't flicker as the camera moves.
 */
export const BLOOM_DOWN_WGSL = /* wgsl */ `
${frameUniforms}
${FINITE_WGSL}
@group(0) @binding(1) var linearSmp: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
override first: bool = false;
override threshold: f32 = 1.0;
${fullscreenTriangle}
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn box(a: vec3f, b: vec3f, c: vec3f, d: vec3f) -> vec4f {
  var s = (a + b + c + d) * 0.25;
  if (first) { s = finite(s); }
  let w = select(1.0, 1.0 / (1.0 + luma(s)), first);
  return vec4f(s * w, w);
}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let srcSize = vec2f(textureDimensions(src));
  let t = 1.0 / srcSize;
  let uv = p.xy * 2.0 * t;
  let a = textureSampleLevel(src, linearSmp, uv + t * vec2f(-2.0, -2.0), 0.0).rgb;
  let b = textureSampleLevel(src, linearSmp, uv + t * vec2f(0.0, -2.0), 0.0).rgb;
  let c = textureSampleLevel(src, linearSmp, uv + t * vec2f(2.0, -2.0), 0.0).rgb;
  let d = textureSampleLevel(src, linearSmp, uv + t * vec2f(-1.0, -1.0), 0.0).rgb;
  let e = textureSampleLevel(src, linearSmp, uv + t * vec2f(1.0, -1.0), 0.0).rgb;
  let f = textureSampleLevel(src, linearSmp, uv + t * vec2f(-2.0, 0.0), 0.0).rgb;
  let g = textureSampleLevel(src, linearSmp, uv, 0.0).rgb;
  let h = textureSampleLevel(src, linearSmp, uv + t * vec2f(2.0, 0.0), 0.0).rgb;
  let i = textureSampleLevel(src, linearSmp, uv + t * vec2f(-1.0, 1.0), 0.0).rgb;
  let j = textureSampleLevel(src, linearSmp, uv + t * vec2f(1.0, 1.0), 0.0).rgb;
  let k = textureSampleLevel(src, linearSmp, uv + t * vec2f(-2.0, 2.0), 0.0).rgb;
  let l = textureSampleLevel(src, linearSmp, uv + t * vec2f(0.0, 2.0), 0.0).rgb;
  let m = textureSampleLevel(src, linearSmp, uv + t * vec2f(2.0, 2.0), 0.0).rgb;
  let sum = box(d, e, i, j) * 0.5
    + (box(a, b, f, g) + box(b, c, g, h) + box(f, g, k, l) + box(g, h, l, m)) * 0.125;
  var col = sum.rgb / sum.w;
  if (first) {
    // A soft knee: a quadratic ramp from threshold / 2 to the threshold, then linear above it.
    let br = max(col.r, max(col.g, col.b)) * frame.params.x;
    let knee = 0.5 * threshold;
    let rq = clamp(br - threshold + knee, 0.0, 2.0 * knee);
    let w = max(rq * rq / (4.0 * knee + 1e-5), br - threshold) / max(br, 1e-5);
    col *= w;
  }
  return vec4f(col, 1.0);
}
`;

/**
 * Bloom going up: each level is its own downsampled level plus a 3x3 tent filter of the
 * (already summed) level below it.
 */
export const BLOOM_UP_WGSL = /* wgsl */ `
${frameUniforms}
@group(0) @binding(1) var linearSmp: sampler;
@group(0) @binding(2) var low: texture_2d<f32>;
@group(0) @binding(3) var here: texture_2d<f32>;
${fullscreenTriangle}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(here));
  let uv = p.xy / size;
  let t = 1.0 / vec2f(textureDimensions(low));
  var sum = textureSampleLevel(low, linearSmp, uv, 0.0).rgb * 4.0;
  sum += (textureSampleLevel(low, linearSmp, uv + vec2f(-t.x, 0.0), 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + vec2f(t.x, 0.0), 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + vec2f(0.0, -t.y), 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + vec2f(0.0, t.y), 0.0).rgb) * 2.0;
  sum += textureSampleLevel(low, linearSmp, uv - t, 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + t, 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + vec2f(-t.x, t.y), 0.0).rgb
    + textureSampleLevel(low, linearSmp, uv + vec2f(t.x, -t.y), 0.0).rgb;
  // (frame is bound for a common layout; read so it stays in it.)
  let keep = frame.params.x * 0.0;
  return vec4f(textureLoad(here, vec2i(p.xy), 0).rgb + sum / 16.0 + keep, 1.0);
}
`;

/**
 * Temporal anti-aliasing: blends this frame (rendered with a sub-pixel jitter) with the
 * history, reprojected by the motion vectors and clipped to this frame's 3x3 neighbourhood
 * (in YCoCg, by mean and spread) so stale history doesn't ghost. Weighted by 1 / (1 + luma)
 * so bright pixels don't flicker. A bad value (`finite`) is dropped on the way in, from this
 * frame and from the history, so it can't outlive its frame.
 */
export const TAA_WGSL = /* wgsl */ `
${frameUniforms}
${FINITE_WGSL}
@group(0) @binding(1) var current: texture_2d<f32>;
@group(0) @binding(2) var motionTex: texture_2d<f32>;
@group(0) @binding(3) var history: texture_2d<f32>;
@group(0) @binding(4) var linearSmp: sampler;
${fullscreenTriangle}
fn toYCoCg(c: vec3f) -> vec3f {
  return vec3f(dot(c, vec3f(0.25, 0.5, 0.25)), dot(c, vec3f(0.5, 0.0, -0.5)), dot(c, vec3f(-0.25, 0.5, -0.25)));
}
fn fromYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
// Pulls a colour towards the box centre until it's inside the box (clip, not clamp).
fn clipToBox(c: vec3f, lo: vec3f, hi: vec3f) -> vec3f {
  let centre = 0.5 * (lo + hi);
  let extent = 0.5 * (hi - lo) + vec3f(1e-4);
  let off = c - centre;
  let units = abs(off / extent);
  let m = max(units.x, max(units.y, units.z));
  return select(c, centre + off / m, m > 1.0);
}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(current));
  let px = vec2i(p.xy);
  let c = finite(textureLoad(current, px, 0).rgb);
  if (frame.taa.z < 0.5) { return vec4f(c, 1.0); }
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  // The motion of the nearest-moving neighbour keeps edges of moving things from trailing.
  var mv = textureLoad(motionTex, px, 0).xy;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let q = clamp(px + vec2i(x, y), vec2i(0), size - 1);
      let s = toYCoCg(finite(textureLoad(current, q, 0).rgb));
      m1 += s;
      m2 += s * s;
      let v = textureLoad(motionTex, q, 0).xy;
      if (dot(v, v) > dot(mv, mv)) { mv = v; }
    }
  }
  let mean = m1 / 9.0;
  let sigma = sqrt(max(m2 / 9.0 - mean * mean, vec3f(0.0)));
  let uv = p.xy / vec2f(size) - mv;
  // (Written so that a NaN motion vector counts as outside too.)
  if (!(all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0)))) { return vec4f(c, 1.0); }
  let h = finite(textureSampleLevel(history, linearSmp, uv, 0.0).rgb);
  let hc = fromYCoCg(clipToBox(toYCoCg(h), mean - 1.25 * sigma, mean + 1.25 * sigma));
  // Less history when the pixel moves fast (it's been resampled more).
  let speed = length(mv * vec2f(size));
  let keep = mix(0.9, 0.75, clamp(speed / 16.0, 0.0, 1.0));
  let wc = (1.0 - keep) / (1.0 + dot(c, vec3f(0.2126, 0.7152, 0.0722)));
  let wh = keep / (1.0 + dot(hc, vec3f(0.2126, 0.7152, 0.0722)));
  return vec4f((c * wc + hc * wh) / (wc + wh), 1.0);
}
`;

/** Depth only, for the depth prepass the screen-space AO reads (same position as the PBR vs). */
export const PREPASS_WGSL = /* wgsl */ `
${frameUniforms}
${DRAW_LIST_WGSL}
@vertex
fn vs(@location(0) position: vec3f, @builtin(instance_index) i: u32) -> @invariant @builtin(position) vec4f {
  let inst = instances[visible[drawBatch.offset + i]];
  // See-through draws (a dithered ghost car) hide nothing: outside the clip volume.
  if (inst.maps.z > 0.0) { return vec4f(0.0, 0.0, 2.0, 1.0); }
  let world = inst.model * vec4f(position, 1.0);
  return frame.viewProj * world;
}
`;

/**
 * Screen-space ambient occlusion and contact shadows from the depth prepass, at half
 * resolution: r is how open a pixel is to the sky (hemisphere samples around its normal,
 * 0.6 m), g whether a short march towards the sun (0.6 m) hits something (the shadow maps
 * are too coarse for tyres on the road, door handles, panel gaps). The sample pattern is
 * interleaved over 4x4 pixels, which `aoBlurWgsl` averages, and turns every frame for TAA.
 */
export function aoWgsl(multisampled: boolean): string {
  return /* wgsl */ `
${frameUniforms}
@group(0) @binding(1) var depthTex: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
${fullscreenTriangle}
const AO_SAMPLES = 8;
const AO_RADIUS = 0.6;
const CONTACT_STEPS = 8;
const CONTACT_LENGTH = 0.6;
const PI = 3.14159265;

fn depthAt(px: vec2i) -> f32 {
  let size = vec2i(textureDimensions(depthTex));
  return textureLoad(depthTex, clamp(px, vec2i(0), size - 1), 0);
}
fn ndc(px: vec2f, depth: f32) -> vec4f {
  let uv = px / frame.viewport.xy;
  return vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
}
// World position (relative to the render origin) of a full-resolution pixel's depth.
fn worldAt(px: vec2f, depth: f32) -> vec3f {
  let w = frame.invViewProj * ndc(px, depth);
  return w.xyz / w.w;
}
// A world point's full-resolution pixel and its view depth (clip w).
fn project(p: vec3f) -> vec3f {
  let c = frame.viewProj * vec4f(p, 1.0);
  let n = c.xy / c.w;
  return vec3f((n.x * 0.5 + 0.5) * frame.viewport.x, (0.5 - n.y * 0.5) * frame.viewport.y, c.w);
}
// The view depth of the depth buffer at a pixel: 1 / the inverse's w row (clip w is view depth).
fn sceneDepthAt(px: vec2f) -> f32 {
  let d = depthAt(vec2i(px));
  if (d >= 1.0) { return 1e9; }
  let m = frame.invViewProj;
  return 1.0 / dot(vec4f(m[0].w, m[1].w, m[2].w, m[3].w), ndc(floor(px) + 0.5, d));
}
// A 4x4 Bayer pattern: every pixel of a 4x4 block samples differently, the blur averages them.
fn interleaved(px: vec2i) -> f32 {
  let b = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (b[(px.y & 3) * 4 + (px.x & 3)] + 0.5) / 16.0;
}

@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let half = vec2i(p.xy);
  let px = half * 2;
  let center = vec2f(px) + 0.5;
  let d = depthAt(px);
  if (d >= 1.0) { return vec4f(1.0); }
  let pos = worldAt(center, d);
  // The normal from the neighbours on the flatter side (edges don't bleed across).
  let l = worldAt(center - vec2f(1.0, 0.0), depthAt(px - vec2i(1, 0)));
  let r = worldAt(center + vec2f(1.0, 0.0), depthAt(px + vec2i(1, 0)));
  let u = worldAt(center - vec2f(0.0, 1.0), depthAt(px - vec2i(0, 1)));
  let b = worldAt(center + vec2f(0.0, 1.0), depthAt(px + vec2i(0, 1)));
  let dx = select(pos - l, r - pos, length(r - pos) < length(pos - l));
  let dy = select(pos - u, b - pos, length(b - pos) < length(pos - u));
  var n = normalize(cross(dy, dx));
  if (dot(n, frame.cameraPos.xyz - pos) < 0.0) { n = -n; }
  let base = pos + n * 0.02;
  // Per-pixel noise, turned every frame (the jitter changes each frame under TAA).
  let noise = fract(interleaved(half) + frame.taa.x * 0.37 + frame.taa.y * 0.61);
  let t0 = normalize(select(cross(n, vec3f(0.0, 1.0, 0.0)), cross(n, vec3f(1.0, 0.0, 0.0)), abs(n.y) > 0.9));
  let b0 = cross(n, t0);

  var occlusion = 0.0;
  for (var k = 0; k < AO_SAMPLES; k++) {
    let fk = (f32(k) + noise) / f32(AO_SAMPLES);
    let phi = f32(k) * 2.39996 + noise * 2.0 * PI;
    let sinT = sqrt(fk);
    let dir = t0 * (cos(phi) * sinT) + b0 * (sin(phi) * sinT) + n * sqrt(1.0 - fk);
    let s = base + dir * (AO_RADIUS * mix(0.15, 1.0, fract(f32(k) * 0.618 + noise)));
    let q = project(s);
    if (q.z <= 0.0) { continue; }
    let delta = q.z - sceneDepthAt(q.xy);
    // Occluded when the surface there is in front of the sample, but not far in front.
    occlusion += select(0.0, 1.0, delta > 0.03) * smoothstep(AO_RADIUS * 2.0, AO_RADIUS * 0.5, delta);
  }
  let ao = clamp(1.0 - occlusion / f32(AO_SAMPLES) * 1.2, 0.0, 1.0);

  // Contact shadow: march towards the sun; lit unless the depth buffer covers the ray.
  var lit = 1.0;
  let sunDir = normalize(frame.sunDir.xyz);
  if (dot(n, sunDir) > 0.0) {
    for (var k = 1; k <= CONTACT_STEPS; k++) {
      let t = (f32(k) - noise) / f32(CONTACT_STEPS) * CONTACT_LENGTH;
      let q = project(base + sunDir * t);
      if (q.z <= 0.0) { break; }
      let delta = q.z - sceneDepthAt(q.xy);
      if (delta > 0.02 && delta < 0.25) {
        lit = t / CONTACT_LENGTH * 0.6;
        break;
      }
    }
  }
  return vec4f(ao, lit, 1.0, 1.0);
}
`;
}

/**
 * Averages the half-resolution AO over the 4x4 block of its sample pattern, among neighbours
 * at a similar depth, and stores each pixel's view depth (b) for the shading's lookup.
 */
export function aoBlurWgsl(multisampled: boolean): string {
  return /* wgsl */ `
${frameUniforms}
@group(0) @binding(1) var depthTex: ${multisampled ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(2) var aoRaw: texture_2d<f32>;
${fullscreenTriangle}
// View depth of a half-resolution pixel (its full-resolution top-left pixel's depth).
fn viewDepth(half: vec2i) -> f32 {
  let px = half * 2;
  let d = textureLoad(depthTex, clamp(px, vec2i(0), vec2i(textureDimensions(depthTex)) - 1), 0);
  let uv = (vec2f(px) + 0.5) / frame.viewport.xy;
  let m = frame.invViewProj;
  return 1.0 / dot(vec4f(m[0].w, m[1].w, m[2].w, m[3].w), vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, d, 1.0));
}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let px = vec2i(p.xy);
  let size = vec2i(textureDimensions(aoRaw));
  let z0 = viewDepth(px);
  var sum = vec2f(0.0);
  var weight = 0.0;
  for (var y = -2; y < 2; y++) {
    for (var x = -2; x < 2; x++) {
      let q = clamp(px + vec2i(x, y), vec2i(0), size - 1);
      let w = select(0.02, 1.0, abs(viewDepth(q) - z0) < 0.05 * z0);
      sum += textureLoad(aoRaw, q, 0).rg * w;
      weight += w;
    }
  }
  return vec4f(sum / weight, z0, 1.0);
}
`;
}
