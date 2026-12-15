/** WGSL sources. Kept as strings so the package needs no bundler plugin. */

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
  params: vec4f,      // x: exposure
};
@group(0) @binding(0) var<uniform> frame: Frame;
`;

export const PBR_WGSL = /* wgsl */ `
${frameUniforms}
struct Draw {
  model: mat4x4f,
  normalMatrix: mat4x4f,
  baseColor: vec4f,
  emissive: vec4f,
  // x metallic, y roughness, z clearcoat, w clearcoat roughness
  surface: vec4f,
};
@group(1) @binding(0) var<uniform> draw: Draw;

struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) normal: vec3f,
};

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f) -> VsOut {
  var out: VsOut;
  let world = draw.model * vec4f(position, 1.0);
  out.worldPos = world.xyz;
  out.normal = normalize((draw.normalMatrix * vec4f(normal, 0.0)).xyz);
  out.position = frame.viewProj * world;
  return out;
}

const PI = 3.14159265;

fn ggx(nh: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

fn smithG(nv: f32, nl: f32, a: f32) -> f32 {
  let k = a * 0.5;
  return (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
}

fn fresnel(f0: vec3f, vh: f32) -> vec3f {
  return f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
}

// Karis' analytic approximation of the split-sum environment BRDF.
fn envBrdf(f0: vec3f, roughness: f32, nv: f32) -> vec3f {
  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);
  let r = roughness * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  let ab = vec2f(-1.04, 1.04) * a004 + r.zw;
  return f0 * ab.x + ab.y;
}

// Stand-in for reflection probes until they exist: the analytic sky in direction d.
fn skyRadiance(d: vec3f) -> vec3f {
  let up = clamp(d.y, -1.0, 1.0);
  if (up < 0.0) {
    return mix(frame.skyHorizon.rgb, frame.ground.rgb, clamp(-up * 4.0, 0.0, 1.0));
  }
  return mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, pow(up, 0.5));
}


@fragment
fn fs(in: VsOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  var n = normalize(in.normal);
  if (!front) { n = -n; }
  let v = normalize(frame.cameraPos.xyz - in.worldPos);
  let l = normalize(frame.sunDir.xyz);
  let h = normalize(v + l);
  let nv = max(dot(n, v), 1e-4);
  let nl = max(dot(n, l), 0.0);
  let nh = max(dot(n, h), 0.0);
  let vh = max(dot(v, h), 0.0);

  let metallic = draw.surface.x;
  let roughness = clamp(draw.surface.y, 0.04, 1.0);
  let a = roughness * roughness;
  let albedo = draw.baseColor.rgb;
  let f0 = mix(vec3f(0.04), albedo, metallic);

  // Sun: Cook-Torrance specular + Lambert diffuse.
  let F = fresnel(f0, vh);
  let spec = ggx(nh, a) * smithG(nv, nl, a) * F / max(4.0 * nv * nl, 1e-4);
  let diffuse = (1.0 - F) * (1.0 - metallic) * albedo / PI;
  var color = (diffuse + spec) * frame.sunColor.rgb * nl;

  // Ambient: hemisphere irradiance + sky reflection weighted by the environment BRDF.
  let irradiance = mix(frame.ground.rgb, frame.skyZenith.rgb, n.y * 0.5 + 0.5);
  let r = reflect(-v, n);
  let envSpec = envBrdf(f0, roughness, nv);
  color += irradiance * albedo * (1.0 - metallic) * (1.0 - envSpec);
  color += skyRadiance(r) * envSpec * mix(1.0, 0.35, roughness);

  // Clearcoat: a second, smooth dielectric lobe on top (car paint lacquer).
  let cc = draw.surface.z;
  if (cc > 0.0) {
    let ca = max(draw.surface.w, 0.02);
    let ca2 = ca * ca;
    let fc = fresnel(vec3f(0.04), vh).x * cc;
    let ccSpec = ggx(nh, ca2) * smithG(nv, nl, ca2) * fc / max(4.0 * nv * nl, 1e-4);
    let fcEnv = (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * cc;
    color = color * (1.0 - fcEnv) + ccSpec * frame.sunColor.rgb * nl + skyRadiance(r) * fcEnv;
  }

  color += draw.emissive.rgb;
  // Linear HDR radiance; the tonemap pass applies exposure and encodes for the display.
  return vec4f(color, 1.0);
}
`;

export const SKY_WGSL = /* wgsl */ `
${frameUniforms}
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
  let far = frame.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let d = normalize(far.xyz / far.w - frame.cameraPos.xyz);
  let up = d.y;
  var c = mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, pow(clamp(up, 0.0, 1.0), 0.5));
  if (up < 0.0) { c = mix(frame.skyHorizon.rgb, frame.ground.rgb, clamp(-up * 4.0, 0.0, 1.0)); }
  let sun = max(dot(d, normalize(frame.sunDir.xyz)), 0.0);
  c += frame.sunColor.rgb * (pow(sun, 2000.0) * 8.0 + pow(sun, 16.0) * 0.05);
  return vec4f(c, 1.0);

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
 * HDR to display: exposure, ACES fit (Narkowicz), then a 2.2 gamma encode unless the output
 * format is already sRGB (the `encodeGamma` override).
 */
export const TONEMAP_WGSL = /* wgsl */ `
${frameUniforms}
@group(0) @binding(1) var hdr: texture_2d<f32>;
override encodeGamma: bool = true;
${fullscreenTriangle}
@fragment
fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = textureLoad(hdr, vec2i(p.xy), 0).rgb;
  let x = c * frame.params.x;
  var t = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
  if (encodeGamma) { t = pow(t, vec3f(1.0 / 2.2)); }
  return vec4f(t, 1.0);
}
`;
