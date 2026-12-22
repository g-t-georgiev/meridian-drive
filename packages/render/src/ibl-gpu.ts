/**
 * Image-based lighting on the GPU. Every environment (the sky, then each reflection probe) is
 * first rendered into a 128-squared source cube with a full mip chain, then:
 *
 *   prefilter -> GGX-prefiltered specular mips (roughness = mip / 5) into one layer of the
 *                environment cube array, importance sampled with PDF-based source mips
 *   sh9       -> compute: L2 spherical-harmonics radiance into a small storage buffer
 *
 * The split-sum BRDF LUT (rg16float) is baked once. Cube-array layer 0 is the sky, layers
 * 1..MAX_PROBES the probes. The WGSL constants come from ibl.ts so CPU and GPU agree.
 */
import { ENV_SIZE, MAX_PROBES, PREFILTER_MIPS, type ReflectionProbe } from './ibl.ts';
import { packSky, SKY_FLOATS, SKY_RADIANCE_WGSL, type SkyParams } from './sky.ts';

export const ENV_FORMAT: GPUTextureFormat = 'rgba16float';
export const BRDF_LUT_SIZE = 128;
/** Source cubes carry every mip down to 1x1 (for PDF-based sampling and the SH pass). */
const SOURCE_MIPS = Math.log2(ENV_SIZE) + 1;
/** The SH pass integrates this mip of the source cube (32 x 32 per face). */
const SH_MIP = 2;
const PREFILTER_SAMPLES = 128;
const QUICK_PREFILTER_SAMPLES = 32;
const PARAM_STRIDE = 256;

const CUBE_DIR_WGSL = /* wgsl */ `
// Direction through (u, v) in -1..1 (v down) of a cube face; matches cubeDir in ibl.ts.
fn cubeDir(face: u32, u: f32, v: f32) -> vec3f {
  switch face {
    case 0u: { return vec3f(1.0, -v, -u); }
    case 1u: { return vec3f(-1.0, -v, u); }
    case 2u: { return vec3f(u, 1.0, v); }
    case 3u: { return vec3f(u, -1.0, -v); }
    case 4u: { return vec3f(u, -v, 1.0); }
    default: { return vec3f(-u, -v, -1.0); }
  }
}
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return vec4f(p, 0.0, 1.0);
}
struct Params { face: u32, roughness: f32, size: f32, slot: u32 };
`;

const HAMMERSLEY_WGSL = /* wgsl */ `
const PI = 3.14159265;
fn hammersley(i: u32, n: u32) -> vec2f {
  return vec2f(f32(i) / f32(n), f32(reverseBits(i)) * 2.3283064365386963e-10);
}
// GGX half-vector around +Z for roughness^2 = a.
fn sampleGgx(xi: vec2f, a: f32) -> vec3f {
  let phi = 2.0 * PI * xi.x;
  let cosT = sqrt((1.0 - xi.y) / (1.0 + (a * a - 1.0) * xi.y));
  let sinT = sqrt(max(1.0 - cosT * cosT, 0.0));
  return vec3f(sinT * cos(phi), sinT * sin(phi), cosT);
}
`;

/** The sky with its softboxes (no sun disk: the sun is lit analytically) for each cube face. */
const SKY_CUBE_WGSL = /* wgsl */ `
${CUBE_DIR_WGSL}
${SKY_RADIANCE_WGSL}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<uniform> sky: Sky;
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / params.size * 2.0 - 1.0;
  let d = normalize(cubeDir(params.face, uv.x, uv.y));
  var c = skyGradient(d, sky.zenith.rgb, sky.horizon.rgb, sky.ground.rgb, sky.sunDir.xyz, sky.sunColor.rgb);
  for (var i = 0u; i < u32(sky.count.x); i++) { c += softboxRadiance(d, sky.boxes[i]); }
  return vec4f(c, 1.0);
}
`;

/** 2x2 box downsample of one face mip (bilinear tap between the four source texels). */
const DOWNSAMPLE_WGSL = /* wgsl */ `
${CUBE_DIR_WGSL}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(src)) * 0.5;
  return textureSampleLevel(src, smp, pos.xy / size, 0.0);
}
`;

const PREFILTER_WGSL = /* wgsl */ `
${CUBE_DIR_WGSL}
${HAMMERSLEY_WGSL}
override SAMPLES: u32 = ${PREFILTER_SAMPLES}u;
const SOURCE_SIZE = ${ENV_SIZE}.0;
@group(0) @binding(0) var src: texture_cube<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> params: Params;

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / params.size * 2.0 - 1.0;
  let n = normalize(cubeDir(params.face, uv.x, uv.y));
  if (params.roughness <= 0.0) { return vec4f(textureSampleLevel(src, smp, n, 0.0).rgb, 1.0); }
  // Tangent frame around N; the split-sum assumption V = N.
  let up = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(n.z) < 0.999);
  let tx = normalize(cross(up, n));
  let ty = cross(n, tx);
  let a = params.roughness * params.roughness;
  let saTexel = 4.0 * PI / (6.0 * SOURCE_SIZE * SOURCE_SIZE);
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var i = 0u; i < SAMPLES; i++) {
    let hl = sampleGgx(hammersley(i, SAMPLES), a);
    let h = tx * hl.x + ty * hl.y + n * hl.z;
    let l = 2.0 * dot(n, h) * h - n;
    let nl = dot(n, l);
    if (nl <= 0.0) { continue; }
    // pdf over directions = D * NH / (4 VH), with V = N; read the mip of matching solid angle.
    let nh = hl.z;
    let a2 = a * a;
    let dd = nh * nh * (a2 - 1.0) + 1.0;
    let pdf = a2 / (PI * dd * dd) * 0.25;
    let saSample = 1.0 / (f32(SAMPLES) * pdf + 1e-4);
    let mip = max(0.5 * log2(saSample / saTexel) + 1.0, 0.0);
    sum += textureSampleLevel(src, smp, l, mip).rgb * nl;
    weight += nl;
  }
  return vec4f(sum / max(weight, 1e-4), 1.0);
}
`;

/** One workgroup integrates the source cube's 32x32 mip into 9 RGB coefficients. */
const SH_WGSL = /* wgsl */ `
${CUBE_DIR_WGSL}
@group(0) @binding(0) var src: texture_2d_array<f32>;
@group(0) @binding(1) var<storage, read_write> sh: array<vec4f>;
@group(0) @binding(2) var<uniform> params: Params;
var<workgroup> partial: array<array<vec3f, 9>, 64>;
var<workgroup> weights: array<f32, 64>;

fn basis(d: vec3f) -> array<f32, 9> {
  return array<f32, 9>(
    0.282095,
    0.488603 * d.y, 0.488603 * d.z, 0.488603 * d.x,
    1.092548 * d.x * d.y, 1.092548 * d.y * d.z, 0.315392 * (3.0 * d.z * d.z - 1.0),
    1.092548 * d.x * d.z, 0.546274 * (d.x * d.x - d.y * d.y));
}

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) t: u32) {
  let size = textureDimensions(src).x;
  let total = size * size * 6u;
  var c: array<vec3f, 9>;
  var w = 0.0;
  for (var i = t; i < total; i += 64u) {
    let face = i / (size * size);
    let x = i % size;
    let y = (i / size) % size;
    let u = 2.0 * (f32(x) + 0.5) / f32(size) - 1.0;
    let v = 2.0 * (f32(y) + 0.5) / f32(size) - 1.0;
    let raw = cubeDir(face, u, v);
    let len = length(raw);
    let d = raw / len;
    let texelW = 1.0 / (len * len * len);
    let l = textureLoad(src, vec2u(x, y), face, 0).rgb * texelW;
    let b = basis(d);
    for (var k = 0u; k < 9u; k++) { c[k] += l * b[k]; }
    w += texelW;
  }
  partial[t] = c;
  weights[t] = w;
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride >>= 1u) {
    if (t < stride) {
      for (var k = 0u; k < 9u; k++) { partial[t][k] += partial[t + stride][k]; }
      weights[t] += weights[t + stride];
    }
    workgroupBarrier();
  }
  if (t < 9u) {
    let norm = 4.0 * PI / weights[0];
    sh[params.slot * 9u + t] = vec4f(partial[0][t] * norm, 0.0);
  }
}
const PI = 3.14159265;
`;

/** The split-sum BRDF integral (mirrors integrateBrdf in ibl.ts). */
const BRDF_LUT_WGSL = /* wgsl */ `
${HAMMERSLEY_WGSL}
const SIZE = ${BRDF_LUT_SIZE}.0;
const SAMPLES = 512u;
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return vec4f(p, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec2f {
  // x: N.V, y: roughness (texel centres; row 0 is roughness ~0).
  let nv = pos.x / SIZE;
  let roughness = pos.y / SIZE;
  let v = vec3f(sqrt(1.0 - nv * nv), 0.0, nv);
  let a = roughness * roughness;
  var ab = vec2f(0.0);
  for (var i = 0u; i < SAMPLES; i++) {
    let h = sampleGgx(hammersley(i, SAMPLES), a);
    let vh = dot(v, h);
    let l = 2.0 * vh * h - v;
    let nl = max(l.z, 0.0);
    if (nl <= 0.0) { continue; }
    let k = a * 0.5;
    let g = (nv / (nv * (1.0 - k) + k)) * (nl / (nl * (1.0 - k) + k));
    let gVis = g * max(vh, 0.0) / (max(h.z, 1e-4) * nv);
    let fc = pow(clamp(1.0 - vh, 0.0, 1.0), 5.0);
    ab += vec2f((1.0 - fc) * gVis, fc * gVis);
  }
  return ab / f32(SAMPLES);
}
`;

/** WGSL the PBR shader uses: bindings, SH irradiance, probe weights and box projection. */
export const IBL_WGSL = /* wgsl */ `
const ENV_MAX_LOD = ${PREFILTER_MIPS - 1}.0;
const MAX_PROBES = ${MAX_PROBES}u;
struct Probe {
  position: vec4f,  // xyz capture point
  boxMin: vec4f,    // w: fade distance
  boxMax: vec4f,
};
struct Probes { items: array<Probe, ${MAX_PROBES}>, count: vec4u };
@group(0) @binding(3) var envMaps: texture_cube_array<f32>;
@group(0) @binding(4) var envSmp: sampler;
@group(0) @binding(5) var brdfLut: texture_2d<f32>;
@group(0) @binding(6) var<storage, read> envSH: array<vec4f>;
@group(0) @binding(7) var<uniform> probes: Probes;

// Irradiance (cosine-convolved SH9) for normal n from environment slot s.
fn shIrradiance(s: u32, n: vec3f) -> vec3f {
  let o = s * 9u;
  let c1 = 2.094395;  // 2 pi / 3
  let c2 = 0.785398;  // pi / 4
  var e = envSH[o].rgb * 0.282095 * 3.14159265;
  e += c1 * 0.488603 * (envSH[o + 1u].rgb * n.y + envSH[o + 2u].rgb * n.z + envSH[o + 3u].rgb * n.x);
  e += c2 * (envSH[o + 4u].rgb * 1.092548 * n.x * n.y + envSH[o + 5u].rgb * 1.092548 * n.y * n.z
    + envSH[o + 6u].rgb * 0.315392 * (3.0 * n.z * n.z - 1.0) + envSH[o + 7u].rgb * 1.092548 * n.x * n.z
    + envSH[o + 8u].rgb * 0.546274 * (n.x * n.x - n.y * n.y));
  return max(e, vec3f(0.0));
}

// 1 inside the box, falling to 0 at the fade distance outside it (probeWeight in ibl.ts).
fn probeWeight(p: vec3f, probe: Probe) -> f32 {
  let d = max(max(probe.boxMin.xyz - p, p - probe.boxMax.xyz), vec3f(0.0));
  return clamp(1.0 - length(d) / max(probe.boxMin.w, 1e-4), 0.0, 1.0);
}

// Where the ray p + t * dir leaves the probe box, as a direction from the capture point.
fn boxProject(p: vec3f, dir: vec3f, probe: Probe) -> vec3f {
  let far = select(probe.boxMin.xyz, probe.boxMax.xyz, dir > vec3f(0.0));
  let t3 = (far - p) / select(dir, vec3f(1e-6), abs(dir) < vec3f(1e-6));
  let t = min(t3.x, min(t3.y, t3.z));
  return p + dir * t - probe.position.xyz;
}

// The (up to) two most influential probes at p and their weights; the rest goes to the sky.
struct EnvBlend { index: vec2i, weight: vec2f, sky: f32 };
fn envBlend(p: vec3f) -> EnvBlend {
  var b = EnvBlend(vec2i(-1), vec2f(0.0), 1.0);
  for (var i = 0u; i < min(probes.count.x, MAX_PROBES); i++) {
    let w = probeWeight(p, probes.items[i]);
    if (w > b.weight.x) {
      b.weight = vec2f(w, b.weight.x);
      b.index = vec2i(i32(i), b.index.x);
    } else if (w > b.weight.y) {
      b.weight.y = w;
      b.index.y = i32(i);
    }
  }
  let sum = b.weight.x + b.weight.y;
  if (sum > 1.0) { b.weight /= sum; }
  b.sky = max(0.0, 1.0 - min(sum, 1.0));
  return b;
}

// Prefiltered radiance along dir at a roughness, parallax-corrected per probe.
fn envSpecular(b: EnvBlend, p: vec3f, dir: vec3f, roughness: f32) -> vec3f {
  let lod = roughness * ENV_MAX_LOD;
  var c = textureSampleLevel(envMaps, envSmp, dir, 0, lod).rgb * b.sky;
  for (var k = 0; k < 2; k++) {
    if (b.index[k] < 0) { continue; }
    let probe = probes.items[b.index[k]];
    let d = boxProject(p, dir, probe);
    c += textureSampleLevel(envMaps, envSmp, d, b.index[k] + 1, lod).rgb * b.weight[k];
  }
  return c;
}

fn envIrradiance(b: EnvBlend, n: vec3f) -> vec3f {
  var e = shIrradiance(0u, n) * b.sky;
  for (var k = 0; k < 2; k++) {
    if (b.index[k] >= 0) { e += shIrradiance(u32(b.index[k] + 1), n) * b.weight[k]; }
  }
  return e;
}

// Split-sum scale and bias on F0 from the LUT.
fn envBrdfLut(nv: f32, roughness: f32) -> vec2f {
  return textureSampleLevel(brdfLut, envSmp, vec2f(nv, roughness), 0.0).rg;
}
`;

/** A source-cube face to render a probe capture into, with its depth buffer. */
interface CaptureTarget {
  view: GPUTextureView;
  depth: GPUTextureView;
}

export class EnvironmentMaps {
  private readonly device: GPUDevice;
  /** Prefiltered cube array: layer 0 the sky, 1..MAX_PROBES the probes. */
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
  readonly brdfLut: GPUTexture;
  readonly shBuffer: GPUBuffer;
  readonly probeBuffer: GPUBuffer;
  /** Scratch source cube with a full mip chain. */
  private readonly source: GPUTexture;
  private readonly sourceDepth: GPUTexture;
  private readonly paramBuffer: GPUBuffer;
  private readonly skyBuffer: GPUBuffer;
  private readonly skyPipeline: GPURenderPipeline;
  private readonly downsamplePipeline: GPURenderPipeline;
  private readonly prefilterPipeline: GPURenderPipeline;
  /** The same with fewer samples, for a live probe (refiltered many times a second). */
  private readonly quickPrefilterPipeline: GPURenderPipeline;
  private readonly shPipeline: GPUComputePipeline;
  private readonly skyGroup: GPUBindGroup;
  private readonly downsampleGroups: GPUBindGroup[] = [];
  private readonly prefilterGroup: GPUBindGroup;
  private readonly shGroup: GPUBindGroup;
  private readonly lutPipeline: GPURenderPipeline;
  private lutBaked = false;

  constructor(device: GPUDevice) {
    this.device = device;
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
    this.texture = device.createTexture({
      label: 'env-maps',
      size: [ENV_SIZE, ENV_SIZE, 6 * (MAX_PROBES + 1)],
      mipLevelCount: PREFILTER_MIPS,
      format: ENV_FORMAT,
      usage,
    });
    this.view = this.texture.createView({ dimension: 'cube-array' });
    this.source = device.createTexture({
      label: 'env-source',
      size: [ENV_SIZE, ENV_SIZE, 6],
      mipLevelCount: SOURCE_MIPS,
      format: ENV_FORMAT,
      usage,
    });
    this.sourceDepth = device.createTexture({
      label: 'env-source-depth',
      size: [ENV_SIZE, ENV_SIZE],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.brdfLut = device.createTexture({
      label: 'brdf-lut',
      size: [BRDF_LUT_SIZE, BRDF_LUT_SIZE],
      format: 'rg16float',
      usage,
    });
    this.sampler = device.createSampler({
      label: 'env',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.shBuffer = device.createBuffer({
      label: 'env-sh',
      size: (MAX_PROBES + 1) * 9 * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.probeBuffer = device.createBuffer({
      label: 'probes',
      size: MAX_PROBES * 48 + 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.skyBuffer = device.createBuffer({
      label: 'env-sky',
      size: SKY_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Per-pass parameters at dynamic offsets: [mip * 6 + face] for faces, then one per slot.
    const entries = PREFILTER_MIPS * 6 + MAX_PROBES + 1;
    const params = new ArrayBuffer(entries * PARAM_STRIDE);
    for (let mip = 0; mip < PREFILTER_MIPS; mip++)
      for (let face = 0; face < 6; face++) {
        const o = (mip * 6 + face) * PARAM_STRIDE;
        new Uint32Array(params, o, 1)[0] = face;
        new Float32Array(params, o + 4, 2).set([mip / (PREFILTER_MIPS - 1), ENV_SIZE >> mip]);
      }
    for (let s = 0; s <= MAX_PROBES; s++)
      new Uint32Array(params, (PREFILTER_MIPS * 6 + s) * PARAM_STRIDE + 12, 1)[0] = s;
    this.paramBuffer = device.createBuffer({
      label: 'env-params',
      size: params.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.paramBuffer, 0, params);
    const paramEntry = (binding: number) => ({ binding, resource: { buffer: this.paramBuffer, size: 16 } });

    const fullscreen = (label: string, code: string, format: GPUTextureFormat) => {
      const module = device.createShaderModule({ label, code });
      return device.createRenderPipeline({
        label,
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
    };
    // Bind group layouts with dynamic offsets can't come from 'auto'; build them explicitly.
    const dynamicLayout = (label: string, entries: GPUBindGroupLayoutEntry[]) =>
      device.createBindGroupLayout({ label, entries });
    const paramLayoutEntry = (binding: number, visibility: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility,
      buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 },
    });

    const skyLayout = dynamicLayout('env-sky', [
      paramLayoutEntry(0, GPUShaderStage.FRAGMENT),
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ]);
    const skyModule = device.createShaderModule({ label: 'env-sky', code: SKY_CUBE_WGSL });
    this.skyPipeline = device.createRenderPipeline({
      label: 'env-sky',
      layout: device.createPipelineLayout({ bindGroupLayouts: [skyLayout] }),
      vertex: { module: skyModule, entryPoint: 'vs' },
      fragment: { module: skyModule, entryPoint: 'fs', targets: [{ format: ENV_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });
    this.skyGroup = device.createBindGroup({
      layout: skyLayout,
      entries: [paramEntry(0), { binding: 1, resource: { buffer: this.skyBuffer } }],
    });

    const linear = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.downsamplePipeline = fullscreen('env-downsample', DOWNSAMPLE_WGSL, ENV_FORMAT);
    for (let face = 0; face < 6; face++)
      for (let mip = 0; mip < SOURCE_MIPS - 1; mip++)
        this.downsampleGroups.push(
          device.createBindGroup({
            layout: this.downsamplePipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: this.faceView(this.source, face, mip) },
              { binding: 1, resource: linear },
            ],
          }),
        );

    const prefilterLayout = dynamicLayout('env-prefilter', [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: 'cube' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      paramLayoutEntry(2, GPUShaderStage.FRAGMENT),
    ]);
    const prefilterModule = device.createShaderModule({ label: 'env-prefilter', code: PREFILTER_WGSL });
    const prefilter = (samples: number) =>
      device.createRenderPipeline({
        label: `env-prefilter-${samples}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [prefilterLayout] }),
        vertex: { module: prefilterModule, entryPoint: 'vs' },
        fragment: {
          module: prefilterModule,
          entryPoint: 'fs',
          targets: [{ format: ENV_FORMAT }],
          constants: { SAMPLES: samples },
        },
        primitive: { topology: 'triangle-list' },
      });
    this.prefilterPipeline = prefilter(PREFILTER_SAMPLES);
    // The PDF-based source mips keep few samples smooth; a live probe is refiltered often.
    this.quickPrefilterPipeline = prefilter(QUICK_PREFILTER_SAMPLES);
    this.prefilterGroup = device.createBindGroup({
      layout: prefilterLayout,
      entries: [
        { binding: 0, resource: this.source.createView({ dimension: 'cube' }) },
        { binding: 1, resource: linear },
        paramEntry(2),
      ],
    });

    const shLayout = dynamicLayout('env-sh', [
      {
        binding: 0,
        visibility: GPUShaderStage.COMPUTE,
        texture: { viewDimension: '2d-array', sampleType: 'unfilterable-float' },
      },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      paramLayoutEntry(2, GPUShaderStage.COMPUTE),
    ]);
    this.shPipeline = device.createComputePipeline({
      label: 'env-sh',
      layout: device.createPipelineLayout({ bindGroupLayouts: [shLayout] }),
      compute: { module: device.createShaderModule({ label: 'env-sh', code: SH_WGSL }), entryPoint: 'main' },
    });
    this.shGroup = device.createBindGroup({
      layout: shLayout,
      entries: [
        {
          binding: 0,
          resource: this.source.createView({ dimension: '2d-array', baseMipLevel: SH_MIP, mipLevelCount: 1 }),
        },
        { binding: 1, resource: { buffer: this.shBuffer } },
        paramEntry(2),
      ],
    });

    this.lutPipeline = fullscreen('brdf-lut', BRDF_LUT_WGSL, 'rg16float');
  }

  private faceView(texture: GPUTexture, layer: number, mip: number): GPUTextureView {
    return texture.createView({
      dimension: '2d',
      baseArrayLayer: layer,
      arrayLayerCount: 1,
      baseMipLevel: mip,
      mipLevelCount: 1,
    });
  }

  /** Where to render cube face `face` of the source cube, with its depth buffer. */
  captureTarget(face: number): CaptureTarget {
    return { view: this.faceView(this.source, face, 0), depth: this.sourceDepth.createView() };
  }

  /** Uploads the probe set (at most MAX_PROBES; `count` 0 turns probes off). */
  writeProbes(list: readonly ReflectionProbe[], count = list.length): void {
    const data = new Float32Array(MAX_PROBES * 12 + 4);
    list.slice(0, MAX_PROBES).forEach((p, i) => {
      data.set([...p.position, 0, ...p.boxMin, p.fade, ...p.boxMax, 0], i * 12);
    });
    new Uint32Array(data.buffer, MAX_PROBES * 48, 4).set([Math.min(count, MAX_PROBES), 0, 0, 0]);
    this.device.queue.writeBuffer(this.probeBuffer, 0, data);
  }

  /** Bakes the BRDF LUT the first time it's called. */
  encodeLut(encoder: GPUCommandEncoder): void {
    if (this.lutBaked) return;
    this.lutBaked = true;
    const pass = encoder.beginRenderPass({
      label: 'brdf-lut',
      colorAttachments: [{ view: this.brdfLut.createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.lutPipeline);
    pass.draw(3);
    pass.end();
  }

  /** Renders the sky (with its softboxes) into the source cube. */
  encodeSky(encoder: GPUCommandEncoder, sky: SkyParams): void {
    this.device.queue.writeBuffer(this.skyBuffer, 0, packSky(sky));
    for (let face = 0; face < 6; face++) {
      const pass = encoder.beginRenderPass({
        label: `env-sky-${face}`,
        colorAttachments: [{ view: this.faceView(this.source, face, 0), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(this.skyPipeline);
      pass.setBindGroup(0, this.skyGroup, [face * PARAM_STRIDE]);
      pass.draw(3);
      pass.end();
    }
  }

  /**
   * After the source cube's mip 0 holds an environment: builds its mips, prefilters it into
   * cube-array slot `slot` and projects it into that slot's SH coefficients.
   */
  encodeFilter(encoder: GPUCommandEncoder, slot: number, quick = false): void {
    for (let mip = 1; mip < SOURCE_MIPS; mip++)
      for (let face = 0; face < 6; face++) {
        const pass = encoder.beginRenderPass({
          label: 'env-downsample',
          colorAttachments: [{ view: this.faceView(this.source, face, mip), loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(this.downsamplePipeline);
        pass.setBindGroup(0, this.downsampleGroups[face * (SOURCE_MIPS - 1) + mip - 1]);
        pass.draw(3);
        pass.end();
      }
    for (let mip = 0; mip < PREFILTER_MIPS; mip++)
      for (let face = 0; face < 6; face++) {
        const pass = encoder.beginRenderPass({
          label: 'env-prefilter',
          colorAttachments: [
            { view: this.faceView(this.texture, slot * 6 + face, mip), loadOp: 'clear', storeOp: 'store' },
          ],
        });
        pass.setPipeline(quick ? this.quickPrefilterPipeline : this.prefilterPipeline);
        pass.setBindGroup(0, this.prefilterGroup, [(mip * 6 + face) * PARAM_STRIDE]);
        pass.draw(3);
        pass.end();
      }
    const pass = encoder.beginComputePass({ label: 'env-sh' });
    pass.setPipeline(this.shPipeline);
    pass.setBindGroup(0, this.shGroup, [(PREFILTER_MIPS * 6 + slot) * PARAM_STRIDE]);
    pass.dispatchWorkgroups(1);
    pass.end();
  }

  destroy(): void {
    for (const t of [this.texture, this.source, this.sourceDepth, this.brdfLut]) t.destroy();
    for (const b of [this.shBuffer, this.probeBuffer, this.paramBuffer, this.skyBuffer]) b.destroy();
  }
}
