/**
 * The renderer core: PBR forward shading of glTF models under a sun and an analytic sky,
 * built on the frame graph:
 *
 *   cull        -> compute: instance spheres vs the camera and cascade frustums, into
 *                  per-batch visible lists and drawIndexedIndirect args
 *   shadow-0..3 -> sun cascades (depth32float array; far cascades cached)
 *   light-cull  -> compute: point/spot lights into a 16x9x24 froxel grid
 *   environment -> when dirty: sky cube, a probe's 6 captures, GGX prefilter + SH9 (ibl-gpu)
 *   opaque  -> hdr color (rgba16float, MSAA) + depth, reading the shadow map, light grid and
 *              environment maps
 *   sky     -> same attachments (load), resolves MSAA into `hdr`
 *   bloom   -> (optional) a chain of half-size levels down from the resolved image and back up
 *   tonemap -> exposure + bloom + ACES + vignette + sRGB from `hdr` into the output texture
 *
 * It renders into any texture, so the same code draws to a canvas in the browser and to an
 * offscreen texture in headless tests.
 */
import { inverseViewProjection, viewProjection, type Camera } from './camera.ts';
import type { GltfAsset, Material } from './gltf.ts';
import { TextureManager } from './texture-gpu.ts';
import {
  DEFAULT_SAMPLER,
  defaultTextureFor,
  isSrgbSlot,
  TEXTURE_SLOTS,
  textureDecoderFor,
  type TextureSlot,
} from './textures.ts';
import { invert, mat4, normalize, perspective, sub, type Mat4, type Vec3 } from './math.ts';
import { addLightCullPass, CLUSTER_Z, LIGHT_GRID, type Light } from './clusters.ts';
import {
  addCullPass,
  boundingSphere,
  buildBatches,
  CULL_VIEWS,
  DRAW_LISTS,
  frustumPlanes,
  INSTANCE_FLOATS,
  transformSphere,
} from './culling.ts';
import { CAPTURE_VIEW, GpuCuller, type BatchInput } from './cull-pass.ts';
import { FrameGraph, type PassContext } from './frame-graph.ts';
import {
  addEnvironmentPass,
  cubeFaceView,
  ENV_MAPS,
  ENV_SIZE,
  inCubeFace,
  MAX_PROBES,
  type ReflectionProbe,
} from './ibl.ts';
import { EnvironmentMaps } from './ibl-gpu.ts';
import { ClusteredLights } from './light-pass.ts';
import { relativeCamera, relativeModel } from './origin.ts';
import { GpuTimer } from './gpu-timer.ts';
import type { Softbox } from './sky.ts';
import { ShadowMaps } from './shadow-pass.ts';
import { addShadowPasses, cameraFrustum, SHADOW_MAP, type ShadowSettings } from './shadows.ts';
import {
  aoBlurWgsl,
  aoWgsl,
  BLOOM_DOWN_WGSL,
  BLOOM_UP_WGSL,
  PBR_WGSL,
  PREPASS_WGSL,
  SKY_WGSL,
  TAA_WGSL,
  TONEMAP_WGSL,
} from './shaders.ts';

export interface Environment {
  /** Direction towards the sun. */
  sunDirection: Vec3;
  /** Sun radiance (linear RGB). */
  sunColor: Vec3;
  skyZenith: Vec3;
  skyHorizon: Vec3;
  ground: Vec3;
  exposure: number;
  /** Multiplies every material's emissive (lamps glow brighter at night). Default 1. */
  emissiveScale?: number;
  /** Panels of light seen only in reflections and the ambient light (a studio's softboxes). */
  softboxes?: Softbox[];
}

/** Late-afternoon Los Angeles, roughly. */
export const DEFAULT_ENVIRONMENT: Environment = {
  sunDirection: normalize([0.5, 0.55, 0.65]),
  sunColor: [3.2, 2.9, 2.5],
  skyZenith: [0.18, 0.32, 0.6],
  skyHorizon: [0.65, 0.68, 0.72],
  ground: [0.12, 0.11, 0.1],
  exposure: 1.0,
};

/** A clear night: a faint moon for the "sun", a dark sky, brighter lamps. */
export const NIGHT_ENVIRONMENT: Environment = {
  sunDirection: normalize([-0.3, 0.6, -0.4]),
  sunColor: [0.04, 0.045, 0.06],
  skyZenith: [0.003, 0.005, 0.012],
  skyHorizon: [0.015, 0.017, 0.025],
  ground: [0.004, 0.004, 0.004],
  exposure: 2.5,
  emissiveScale: 3,
};

interface GpuPrimitive {
  position: GPUBuffer;
  normal: GPUBuffer;
  uv: GPUBuffer;
  tangent: GPUBuffer;
  index: GPUBuffer;
  indexFormat: GPUIndexFormat;
  count: number;
  material: Material;
  /** Textures and samplers of the material (group 2). */
  materialGroup: GPUBindGroup;
  /** Local bounding sphere. */
  sphere: [Vec3, number];
}

/** A glTF asset uploaded to the GPU. Draw it with world matrices from `worldMatrices`. */
export interface Model {
  asset: GltfAsset;
  /** Per mesh, its primitives. */
  meshes: GpuPrimitive[][];
  destroy(): void;
}

export interface DrawItem {
  model: Model;
  /** World matrix per node (index = node index). */
  matrices: Mat4[];
  /** Drawn into reflection-probe captures (leave moving objects out). Default true. */
  inProbes?: boolean;
  /** Drawn into the shadow cascades: false for see-through things (a ghost car). Default true. */
  castShadow?: boolean;
  /**
   * Materials drawn in place of the model's own (by the model's material object), for their
   * factors: colour, metal, roughness, clearcoat, emission. Textures stay the model's. Copies
   * of one model repainted this way still draw as one instanced batch per primitive.
   */
  materials?: ReadonlyMap<Material, Material>;
}

// Camera, sun and sky (60 floats), 4 cascade matrices and 4 shadow vec4s, viewport, clusters, ibl.
/** The AO map: occlusion, contact shadow and the view depth they belong to. */
const AO_FORMAT: GPUTextureFormat = 'rgba16float';
const FRAME_FLOATS = 16 * 2 + 4 * 7 + 16 * 4 + 4 * 4 + 4 * 3 + 16 * 2 + 4;
/** Motion vectors (TAA): screen motion since last frame, in UV units. */
const MOTION_FORMAT: GPUTextureFormat = 'rg16float';
/** Sub-pixel jitter for TAA: Halton (2, 3), 8 samples, in pixels (-0.5 .. 0.5). */
const JITTER: [number, number][] = Array.from({ length: 8 }, (_, i) => [
  halton(i + 1, 2) - 0.5,
  halton(i + 1, 3) - 0.5,
]);
function halton(i: number, base: number): number {
  let f = 1;
  let r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
}
/** Lights are clustered out to this view distance (metres). */
const CLUSTER_FAR = 300;

/** The HDR scene color format. */
export const HDR_FORMAT: GPUTextureFormat = 'rgba16float';
/** Bloom levels: half size down to 1/64. */
const BLOOM_LEVELS = 6;
/** Bloom starts at this brightness after exposure (1 is about where the tone curve whitens). */
const BLOOM_THRESHOLD = 1.0;

export class Renderer {
  readonly device: GPUDevice;
  readonly format: GPUTextureFormat;
  readonly sampleCount: number;
  environment: Environment = { ...DEFAULT_ENVIRONMENT };
  private readonly pbr: GPURenderPipeline;
  /** The PBR pipeline with no face culling (double-sided materials). */
  private readonly pbrDoubleSided: GPURenderPipeline;
  /** See-through surfaces, blended: their back faces, then their front faces. */
  private readonly glassBack: GPURenderPipeline;
  private readonly glassFront: GPURenderPipeline;
  private readonly sky: GPURenderPipeline;
  private readonly tonemap: GPURenderPipeline;
  private readonly tonemapGroups = new Map<string, GPUBindGroup>();
  /** Temporal anti-aliasing (jittered frames blended with a reprojected history). */
  readonly taa: boolean;
  private readonly taaPipeline?: GPURenderPipeline;
  private readonly taaGroups = new Map<string, GPUBindGroup>();
  private readonly linearSampler: GPUSampler;
  /** The two history textures (ping-pong), sized to the target. */
  private history: GPUTexture[] = [];
  private historyIndex = 0;
  private historyValid = false;
  private frameIndex = 0;
  private readonly viewIds = new WeakMap<GPUTextureView, number>();
  /** Last frame's camera (world space, unjittered) and each item's world matrices, for motion. */
  private prevCamera?: Camera;
  private prevWorlds = new WeakMap<DrawItem, Mat4[]>();
  readonly graph: FrameGraph;
  /** This frame's draws: primitive and its slot in the draw buffer. */
  /** This frame's instanced batches: one per primitive drawn, with its instances. */
  private batches: { prim: GpuPrimitive; captureCount: number; glass: boolean }[] = [];
  /** Last frame's counts and CPU time, for the performance overlay. */
  readonly stats = { cpuMs: 0, drawCalls: 0, batches: 0, instances: 0, lights: 0 };
  /** GPU pass timings, once `enableGpuTiming` is called (and the device supports them). */
  timer?: GpuTimer;
  /** Draws through GPU frustum culling and indirect args (off: every instance, every view). */
  gpuCulling = true;
  readonly culler: GpuCuller;
  private instanceData = new Float32Array(INSTANCE_FLOATS * 64);
  /**
   * This frame's render origin: the camera position. Everything the GPU sees (and the
   * spheres and views below) is relative to it; see origin.ts.
   */
  origin: Vec3 = [0, 0, 0];
  private readonly relativeWorld = mat4();
  /** Bounding spheres of this frame's instances, relative to `origin` (for the CPU reference). */
  spheres: { center: Vec3; radius: number }[] = [];
  /** This frame's culled view-projections (relative to `origin`): camera, then cascades. */
  cullViews: Mat4[] = [];
  /** Instance indices per batch, this frame. */
  batchInstances: number[][] = [];
  /**
   * Per culled view (camera, cascades), which batches have an instance that can be in it: the
   * CPU's coarse pass before the GPU's. A batch none of whose instances can be seen in a view
   * isn't drawn there at all (its indirect draw would draw nothing).
   */
  batchInView: Uint8Array[] = [];
  readonly shadows: ShadowMaps;
  readonly clustered: ClusteredLights;
  /** Point and spot lights for the next frame, in world space. */
  lights: Light[] = [];
  private viewport: [number, number] = [1, 1];
  /** Tints each shadow cascade a different colour (debug). */
  debugCascades = false;
  readonly environmentMaps: EnvironmentMaps;
  /** Local reflection probes (at most MAX_PROBES). Changing the list recaptures them. */
  probes: ReflectionProbe[] = [];
  /**
   * A probe that follows something (the player's car): recaptured continuously, one cube
   * face a frame (`liveFacesPerFrame`), so what's around it shows in its paint and glass.
   * It takes the last probe slot, after at most MAX_PROBES - 1 static probes. Captures draw
   * only what's within `liveRadius` metres of it; leave the car itself out (`inProbes: false`).
   */
  liveProbe: ReflectionProbe | null = null;
  liveFacesPerFrame = 1;
  liveRadius = 100;
  /**
   * A whole live capture is redone once the probe has moved `liveMove` metres since the last
   * one began, or `liveRefreshFrames` frames after it (traffic passing a parked car); a still
   * probe isn't recaptured every frame.
   */
  liveMove = 0.5;
  liveRefreshFrames = 60;
  /** Where the last live capture began, and frames since it finished. */
  private liveFrom?: Vec3;
  private liveAge = 0;
  /** The next live face to capture, and the probe slot the faces so far belong to. */
  private liveFace = 0;
  private liveSlot = -1;
  /** The live probe's slot holds a whole capture (until then it isn't used). */
  private liveReady = false;
  /** This frame's live capture: its faces, and whether the cube is then complete. */
  private liveFaces: number[] = [];
  /** Live captures so far (filtered cubes), for tests and stats. */
  liveUpdates = 0;
  /** Off: reflections and ambient come from the sky alone. */
  useProbes = true;
  /** Tints surfaces by probe weight (red strongest, green second, blue sky). */
  debugProbes = false;
  private skyKey = '';
  private probeKey = '';
  /** Probes still to capture, one per frame. */
  private dirtyProbes: number[] = [];
  private skyDirty = false;
  private readonly capturePbr: GPURenderPipeline;
  private readonly captureSky: GPURenderPipeline;
  private readonly captureFrames: { buffer: GPUBuffer; group: GPUBindGroup; data: Float32Array<ArrayBuffer> }[];
  /** This frame's probe capture (index into `probes`), or -1. */
  private capturing = -1;
  /** This frame's capture draws only instances within this sphere (relative), if set. */
  private captureNear?: { center: Vec3; radius: number; faces: number[] };
  private readonly frameBuffer: GPUBuffer;
  private frameGroup: GPUBindGroup;
  /** Screen-space AO and contact shadows (a depth prepass, then the ao pass). */
  readonly ao: boolean;
  private readonly prepass?: GPURenderPipeline;
  private readonly prepassDoubleSided?: GPURenderPipeline;
  private readonly aoPipeline?: GPURenderPipeline;
  private readonly aoBlurPipeline?: GPURenderPipeline;
  private readonly aoGroups = new Map<string, GPUBindGroup>();
  /** The AO map (r: occlusion, g: contact shadow), sized to the target; 1x1 white without AO. */
  private aoTexture?: GPUTexture;
  private readonly white: GPUTexture;
  /** Bloom: the levels' pipelines (the first level thresholds), and a black stand-in without it. */
  readonly bloom: boolean;
  private readonly bloomFirst?: GPURenderPipeline;
  private readonly bloomDown?: GPURenderPipeline;
  private readonly bloomUp?: GPURenderPipeline;
  private readonly black: GPUTexture;
  private readonly blackView: GPUTextureView;
  private readonly postGroups = new Map<string, GPUBindGroup>();
  /** How much of the bloom is added to the image (0 turns it off). */
  bloomStrength = 0.08;
  /** How much the corners darken (0..1). */
  vignette = 0.18;

  private readonly materialLayout: GPUBindGroupLayout;
  readonly textures: TextureManager;
  private readonly frameData = new Float32Array(FRAME_FLOATS);
  private readonly frameLayout: GPUBindGroupLayout;
  private readonly scratch = mat4();

  constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    options: {
      sampleCount?: number;
      shadows?: Partial<ShadowSettings>;
      taa?: boolean;
      ao?: boolean;
      bloom?: boolean;
    } = {},
  ) {
    this.device = device;
    this.format = format;
    this.sampleCount = options.sampleCount ?? 4;
    this.taa = options.taa ?? false;
    this.ao = options.ao ?? false;
    this.bloom = options.bloom ?? false;
    this.white = device.createTexture({
      label: 'white',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: this.white }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
    this.black = device.createTexture({
      label: 'black',
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: this.black }, new Uint8Array([0, 0, 0, 255]), {}, [1, 1]);
    this.blackView = this.black.createView();
    this.linearSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    const frameLayout = device.createBindGroupLayout({
      label: 'frame',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth', viewDimension: '2d-array' },
        },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: 'cube-array' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ],
    });
    this.frameLayout = frameLayout;
    this.culler = new GpuCuller(device);
    // Group 2: one texture + sampler per material slot, in TEXTURE_SLOTS order.
    this.materialLayout = device.createBindGroupLayout({
      label: 'material',
      entries: TEXTURE_SLOTS.flatMap((_, i) => [
        { binding: i * 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: i * 2 + 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ]),
    });
    this.textures = new TextureManager(device);
    this.clustered = new ClusteredLights(device);
    this.frameBuffer = device.createBuffer({
      label: 'frame',
      size: FRAME_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadows = new ShadowMaps(device, this.culler.layout, options.shadows);
    this.environmentMaps = new EnvironmentMaps(device);
    this.frameGroup = this.createFrameGroup(this.frameBuffer);
    // One frame uniform per cube face of a probe capture (all six go in one command buffer).
    this.captureFrames = Array.from({ length: 6 }, (_, face) => {
      const buffer = device.createBuffer({
        label: `capture-frame-${face}`,
        size: FRAME_FLOATS * 4,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      return { buffer, group: this.createFrameGroup(buffer), data: new Float32Array(FRAME_FLOATS) };
    });

    const pbrModule = device.createShaderModule({ label: 'pbr', code: PBR_WGSL });
    const pbrPipeline = (
      sampleCount: number,
      frontFace: GPUFrontFace,
      cullMode: GPUCullMode = 'back',
      glass = false,
      // The main view with TAA also writes motion vectors (glass doesn't: it's masked out).
      motion = false,
    ) =>
      device.createRenderPipeline({
        label: glass ? `glass-${cullMode}` : cullMode === 'none' ? 'pbr-double-sided' : 'pbr',
        layout: device.createPipelineLayout({
          bindGroupLayouts: [frameLayout, this.culler.layout, this.materialLayout, this.clustered.shadeLayout],
        }),
        vertex: {
          module: pbrModule,
          entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
            { arrayStride: 16, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x4' }] },
          ],
        },
        fragment: {
          module: pbrModule,
          entryPoint: motion ? 'fsMotion' : 'fs',
          constants: { glassPass: glass ? 1 : 0 },
          targets: [
            {
              format: HDR_FORMAT,
              // Premultiplied: the shader's colour plus what's behind times (1 - opacity).
              blend: glass
                ? {
                    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  }
                : undefined,
            },
            ...(motion ? [{ format: MOTION_FORMAT, writeMask: glass ? 0 : GPUColorWrite.ALL }] : []),
          ],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace },
        // Glass is depth-tested against the opaque scene but doesn't hide what's behind it. After
        // a depth prepass, the opaque pass draws what's equal to the prepass's depth.
        depthStencil: {
          format: 'depth24plus',
          depthWriteEnabled: !glass,
          depthCompare: this.ao && sampleCount === this.sampleCount && !glass ? 'less-equal' : 'less',
        },
        multisample: { count: sampleCount },
      });
    const taa = this.taa;
    this.pbr = pbrPipeline(this.sampleCount, 'ccw', 'back', false, taa);
    this.pbrDoubleSided = pbrPipeline(this.sampleCount, 'ccw', 'none', false, taa);
    this.glassBack = pbrPipeline(this.sampleCount, 'ccw', 'front', true, taa);
    this.glassFront = pbrPipeline(this.sampleCount, 'ccw', 'back', true, taa);
    // Cube faces are mirrored views (see cubeFaceView), so captures wind clockwise.
    this.capturePbr = pbrPipeline(1, 'cw');
    const skyModule = device.createShaderModule({ label: 'sky', code: SKY_WGSL });
    const skyPipeline = (sampleCount: number, motion = false) =>
      device.createRenderPipeline({
        label: 'sky',
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout] }),
        vertex: { module: skyModule, entryPoint: 'vs' },
        fragment: {
          module: skyModule,
          entryPoint: motion ? 'fsMotion' : 'fs',
          targets: [{ format: HDR_FORMAT }, ...(motion ? [{ format: MOTION_FORMAT }] : [])],
        },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
        multisample: { count: sampleCount },
      });
    this.sky = skyPipeline(this.sampleCount, taa);
    this.captureSky = skyPipeline(1);
    if (this.ao) {
      const prepassModule = device.createShaderModule({ label: 'prepass', code: PREPASS_WGSL });
      const prepass = (cullMode: GPUCullMode) =>
        device.createRenderPipeline({
          label: `prepass-${cullMode}`,
          layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, this.culler.layout] }),
          vertex: {
            module: prepassModule,
            entryPoint: 'vs',
            buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
          },
          primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
          depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
          multisample: { count: this.sampleCount },
        });
      this.prepass = prepass('back');
      this.prepassDoubleSided = prepass('none');
      const aoModule = device.createShaderModule({ label: 'ao', code: aoWgsl(this.sampleCount > 1) });
      this.aoPipeline = device.createRenderPipeline({
        label: 'ao',
        layout: 'auto',
        vertex: { module: aoModule, entryPoint: 'vs' },
        fragment: { module: aoModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
      });
      const blurModule = device.createShaderModule({ label: 'ao-blur', code: aoBlurWgsl(this.sampleCount > 1) });
      this.aoBlurPipeline = device.createRenderPipeline({
        label: 'ao-blur',
        layout: 'auto',
        vertex: { module: blurModule, entryPoint: 'vs' },
        fragment: { module: blurModule, entryPoint: 'fs', targets: [{ format: AO_FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    }
    if (taa) {
      const taaModule = device.createShaderModule({ label: 'taa', code: TAA_WGSL });
      this.taaPipeline = device.createRenderPipeline({
        label: 'taa',
        layout: 'auto',
        vertex: { module: taaModule, entryPoint: 'vs' },
        fragment: { module: taaModule, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }] },
        primitive: { topology: 'triangle-list' },
      });
    }
    if (this.bloom) {
      const fullscreen = (label: string, code: string, constants?: Record<string, number>) => {
        const module = device.createShaderModule({ label, code });
        return device.createRenderPipeline({
          label,
          layout: 'auto',
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: HDR_FORMAT }], constants },
          primitive: { topology: 'triangle-list' },
        });
      };
      this.bloomFirst = fullscreen('bloom-first', BLOOM_DOWN_WGSL, { first: 1, threshold: BLOOM_THRESHOLD });
      this.bloomDown = fullscreen('bloom-down', BLOOM_DOWN_WGSL);
      this.bloomUp = fullscreen('bloom-up', BLOOM_UP_WGSL);
    }
    const tonemapModule = device.createShaderModule({ label: 'tonemap', code: TONEMAP_WGSL });
    this.tonemap = device.createRenderPipeline({
      label: 'tonemap',
      layout: 'auto',
      vertex: { module: tonemapModule, entryPoint: 'vs' },
      fragment: {
        module: tonemapModule,
        entryPoint: 'fs',
        targets: [{ format }],
        constants: { encodeGamma: format.endsWith('-srgb') ? 0 : 1 },
      },
      primitive: { topology: 'triangle-list' },
    });

    this.graph = this.buildGraph();
  }

  private createFrameGroup(buffer: GPUBuffer, ao: GPUTexture = this.white): GPUBindGroup {
    const env = this.environmentMaps;
    return this.device.createBindGroup({
      layout: this.frameLayout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: this.shadows.texture.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: this.shadows.sampler },
        { binding: 3, resource: env.view },
        { binding: 4, resource: env.sampler },
        { binding: 5, resource: env.brdfLut.createView() },
        { binding: 6, resource: { buffer: env.shBuffer } },
        { binding: 7, resource: { buffer: env.probeBuffer } },
        { binding: 8, resource: ao.createView() },
      ],
    });
  }

  /** The AO map for the target's size (and the main frame group that reads it). */
  private ensureAo(width: number, height: number): void {
    const t = this.aoTexture;
    // Half resolution, rounded as the graph sizes 'ao-raw'.
    width = Math.max(1, Math.round(width * 0.5));
    height = Math.max(1, Math.round(height * 0.5));
    if (t && t.width === width && t.height === height) return;
    t?.destroy();
    this.aoTexture = this.device.createTexture({
      label: 'ao-map',
      size: [width, height],
      format: AO_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.frameGroup = this.createFrameGroup(this.frameBuffer, this.aoTexture);
  }

  private buildGraph(): FrameGraph {
    const msaa = this.sampleCount > 1;
    const graph = new FrameGraph(this.device)
      .importTexture('output')
      .importTexture(SHADOW_MAP, this.shadows.texture)
      .importBuffer(LIGHT_GRID)
      .importBuffer(ENV_MAPS)
      .importBuffer(DRAW_LISTS)
      .createTexture('hdr', { format: HDR_FORMAT })
      .createTexture('depth', { format: 'depth24plus', sampleCount: this.sampleCount });
    // With MSAA the scene draws into a multisampled target that the sky pass resolves into `hdr`.
    const scene = msaa ? 'hdr-msaa' : 'hdr';
    if (msaa) graph.createTexture(scene, { format: HDR_FORMAT, sampleCount: this.sampleCount });
    // TAA: motion vectors beside the colour (resolved like it), and the two history textures.
    const taa = this.taa;
    const motion = msaa ? 'motion-msaa' : 'motion';
    if (taa) {
      graph.createTexture('motion', { format: MOTION_FORMAT });
      if (msaa) graph.createTexture(motion, { format: MOTION_FORMAT, sampleCount: this.sampleCount });
      graph.importTexture('taa-history').importTexture('taa-out');
    }
    const motionAttachment = (ctx: { view: (n: string) => GPUTextureView }, load: boolean, resolve: boolean) =>
      taa
        ? [
            {
              view: ctx.view(motion),
              resolveTarget: resolve && msaa ? ctx.view('motion') : undefined,
              loadOp: load ? ('load' as const) : ('clear' as const),
              storeOp: resolve && msaa ? ('discard' as const) : ('store' as const),
              clearValue: [0, 0, 0, 0],
            },
          ]
        : [];

    addCullPass(graph, (encoder) => this.culler.encode(encoder));
    addShadowPasses(
      graph,
      this.shadows.settings.cascades,
      (encoder, i) => this.shadows.encode(encoder, i, (pass) => this.drawCasters(pass, i)),
      [DRAW_LISTS],
    );
    addLightCullPass(graph, (encoder) => this.clustered.encode(encoder));
    addEnvironmentPass(graph, (encoder) => this.encodeEnvironment(encoder));
    const ao = this.ao;
    if (ao) {
      graph.importTexture('ao-map');
      graph.addPass({
        name: 'prepass',
        reads: [DRAW_LISTS],
        writes: ['depth'],
        execute: (ctx) => {
          const pass = ctx.encoder.beginRenderPass({
            label: 'prepass',
            colorAttachments: [],
            depthStencilAttachment: {
              view: ctx.view('depth'),
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
              depthClearValue: 1,
            },
          });
          pass.setBindGroup(0, this.frameGroup);
          let current: GPURenderPipeline | undefined;
          const order = this.batches.flatMap((batch, b) => (batch.glass ? [] : [b]));
          this.drawBatches(
            pass,
            0,
            order,
            (b) => {
              const pipeline = this.batches[b].prim.material.doubleSided ? this.prepassDoubleSided! : this.prepass!;
              if (pipeline !== current) pass.setPipeline((current = pipeline));
            },
            true,
          );
          pass.end();
        },
      });
      graph.createTexture('ao-raw', { format: 'rgba8unorm', scale: 0.5 });
      const fullscreen = (
        ctx: PassContext,
        label: string,
        pipeline: GPURenderPipeline,
        out: string,
        inputs: string[],
      ) => {
        const views = inputs.map((name) => ctx.view(name));
        const key = label + views.map((v) => this.viewId(v)).join(',');
        let group = this.aoGroups.get(key);
        if (!group) {
          group = this.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: this.frameBuffer } },
              ...views.map((resource, k) => ({ binding: k + 1, resource })),
            ],
          });
          if (this.aoGroups.size > 32) this.aoGroups.clear();
          this.aoGroups.set(key, group);
        }
        const pass = ctx.encoder.beginRenderPass({
          label,
          colorAttachments: [{ view: ctx.view(out), loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
      };
      graph.addPass({
        name: 'ao',
        reads: ['depth'],
        writes: ['ao-raw'],
        execute: (ctx) => fullscreen(ctx, 'ao', this.aoPipeline!, 'ao-raw', ['depth']),
      });
      graph.addPass({
        name: 'ao-blur',
        reads: ['depth', 'ao-raw'],
        writes: ['ao-map'],
        execute: (ctx) => fullscreen(ctx, 'ao-blur', this.aoBlurPipeline!, 'ao-map', ['depth', 'ao-raw']),
      });
    }
    graph.addPass({
      name: 'opaque',
      reads: ao
        ? [SHADOW_MAP, LIGHT_GRID, ENV_MAPS, DRAW_LISTS, 'ao-map', 'depth']
        : [SHADOW_MAP, LIGHT_GRID, ENV_MAPS, DRAW_LISTS],
      // After a prepass, the opaque pass only tests against its depth (the ao pass reads it).
      writes: [scene, ...(ao ? [] : ['depth']), ...(taa ? [motion] : [])],
      execute: (ctx) => {
        const pass = ctx.encoder.beginRenderPass({
          label: 'opaque',
          colorAttachments: [
            { view: ctx.view(scene), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
            ...motionAttachment(ctx, false, false),
          ],
          depthStencilAttachment: {
            view: ctx.view('depth'),
            depthLoadOp: ao ? 'load' : 'clear',
            depthStoreOp: 'store',
            depthClearValue: 1,
          },
        });
        this.drawOpaque(pass);
        pass.end();
      },
    });
    graph.addPass({
      name: 'sky',
      reads: taa ? [scene, 'depth', motion] : [scene, 'depth'],
      writes: [
        ...(msaa ? [scene, 'hdr'] : [scene]),
        ...(ao ? [] : ['depth']),
        ...(taa ? (msaa ? [motion, 'motion'] : [motion]) : []),
      ],
      execute: (ctx) => {
        // Sky after the opaque scene: it only fills pixels nothing else covered (depth test at
        // the far plane). Then the glass, blended over both.
        const pass = ctx.encoder.beginRenderPass({
          label: 'sky',
          colorAttachments: [
            {
              view: ctx.view(scene),
              resolveTarget: msaa ? ctx.view('hdr') : undefined,
              loadOp: 'load',
              storeOp: msaa ? 'discard' : 'store',
            },
            ...motionAttachment(ctx, true, true),
          ],
          depthStencilAttachment: { view: ctx.view('depth'), depthLoadOp: 'load', depthStoreOp: 'discard' },
        });
        pass.setPipeline(this.sky);
        pass.setBindGroup(0, this.frameGroup);
        pass.draw(3);
        // See-through surfaces last, over the scene and the sky.
        this.drawGlass(pass);
        pass.end();
      },
    });
    if (taa)
      graph.addPass({
        name: 'taa',
        reads: ['hdr', 'motion', 'taa-history'],
        writes: ['taa-out'],
        execute: (ctx) => {
          const [hdr, mv, history] = [ctx.view('hdr'), ctx.view('motion'), ctx.view('taa-history')];
          // Transient views come from a pool, so the group is cached per set of views.
          const key = [hdr, mv, history].map((v) => this.viewId(v)).join(':');
          let group = this.taaGroups.get(key);
          if (!group) {
            group = this.device.createBindGroup({
              layout: this.taaPipeline!.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: this.frameBuffer } },
                { binding: 1, resource: hdr },
                { binding: 2, resource: mv },
                { binding: 3, resource: history },
                { binding: 4, resource: this.linearSampler },
              ],
            });
            if (this.taaGroups.size > 16) this.taaGroups.clear();
            this.taaGroups.set(key, group);
          }
          const pass = ctx.encoder.beginRenderPass({
            label: 'taa',
            colorAttachments: [{ view: ctx.view('taa-out'), loadOp: 'clear', storeOp: 'store' }],
          });
          pass.setPipeline(this.taaPipeline!);
          pass.setBindGroup(0, group);
          pass.draw(3);
          pass.end();
        },
      });
    const resolved = taa ? 'taa-out' : 'hdr';
    // One fullscreen draw into `out`, its bind group cached per set of input views.
    const post = (ctx: PassContext, label: string, pipeline: GPURenderPipeline, out: string, inputs: string[]) => {
      const views = inputs.map((name) => ctx.view(name));
      const key = label + views.map((v) => this.viewId(v)).join(',');
      let group = this.postGroups.get(key);
      if (!group) {
        group = this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.frameBuffer } },
            { binding: 1, resource: this.linearSampler },
            ...views.map((resource, k) => ({ binding: k + 2, resource })),
          ],
        });
        if (this.postGroups.size > 64) this.postGroups.clear();
        this.postGroups.set(key, group);
      }
      const pass = ctx.encoder.beginRenderPass({
        label,
        colorAttachments: [{ view: ctx.view(out), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    };
    const bloom = this.bloom;
    if (bloom) {
      const down = (i: number) => `bloom-down-${i}`;
      const up = (i: number) => `bloom-up-${i}`;
      for (let i = 0; i < BLOOM_LEVELS; i++) {
        graph.createTexture(down(i), { format: HDR_FORMAT, scale: 0.5 ** (i + 1) });
        if (i < BLOOM_LEVELS - 1) graph.createTexture(up(i), { format: HDR_FORMAT, scale: 0.5 ** (i + 1) });
        const src = i === 0 ? resolved : down(i - 1);
        const pipeline = i === 0 ? this.bloomFirst! : this.bloomDown!;
        graph.addPass({
          name: down(i),
          reads: [src],
          writes: [down(i)],
          execute: (ctx) => post(ctx, down(i), pipeline, down(i), [src]),
        });
      }
      for (let i = BLOOM_LEVELS - 2; i >= 0; i--) {
        const low = i === BLOOM_LEVELS - 2 ? down(i + 1) : up(i + 1);
        graph.addPass({
          name: up(i),
          reads: [low, down(i)],
          writes: [up(i)],
          execute: (ctx) => post(ctx, up(i), this.bloomUp!, up(i), [low, down(i)]),
        });
      }
    }
    graph.addPass({
      name: 'tonemap',
      reads: bloom ? [resolved, 'bloom-up-0'] : [resolved],
      writes: ['output'],
      execute: (ctx) => {
        const hdr = ctx.view(resolved);
        const glow = bloom ? ctx.view('bloom-up-0') : this.blackView;
        const key = `${this.viewId(hdr)}:${this.viewId(glow)}`;
        let group = this.tonemapGroups.get(key);
        if (!group) {
          group = this.device.createBindGroup({
            layout: this.tonemap.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: this.frameBuffer } },
              { binding: 1, resource: hdr },
              { binding: 2, resource: glow },
              { binding: 3, resource: this.linearSampler },
            ],
          });
          if (this.tonemapGroups.size > 16) this.tonemapGroups.clear();
          this.tonemapGroups.set(key, group);
        }
        const pass = ctx.encoder.beginRenderPass({
          label: 'tonemap',
          colorAttachments: [{ view: ctx.view('output'), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
        });
        pass.setPipeline(this.tonemap);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
      },
    });
    graph.compile();
    return graph;
  }

  /**
   * Uploads a glTF asset: vertex data, and its images decoded into mipmapped textures (sRGB
   * for colour slots). Empty slots and images that fail to decode use 1x1 defaults.
   */
  async createModel(asset: GltfAsset): Promise<Model> {
    const buffers: GPUBuffer[] = [];
    const owned: GPUTexture[] = [];
    const upload = (data: ArrayBufferView, usage: number): GPUBuffer => {
      const size = Math.max(4, (data.byteLength + 3) & ~3);
      const b = this.device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
      buffers.push(b);
      return b;
    };

    // One GPU texture per (glTF texture, colour space) actually used.
    const gpuTextures = new Map<string, Promise<GPUTexture | undefined>>();
    const textureFor = (index: number, srgb: boolean): Promise<GPUTexture | undefined> => {
      const key = `${index}:${srgb}`;
      let t = gpuTextures.get(key);
      if (!t) {
        const tex = asset.textures[index];
        const basisu = tex?.basisuSource !== undefined ? asset.images[tex.basisuSource] : undefined;
        const image =
          basisu && textureDecoderFor(basisu.mimeType)
            ? basisu
            : tex?.source !== undefined
              ? asset.images[tex.source]
              : undefined;
        t = image
          ? this.textures.fromImage(image.bytes, image.mimeType, srgb, image.name).then(
              (gpu) => (owned.push(gpu), gpu),
              (e: unknown) => {
                console.warn(`texture ${index} (${image.name}) failed to load:`, e);
                return undefined;
              },
            )
          : Promise.resolve(undefined);
        gpuTextures.set(key, t);
      }
      return t;
    };

    const refOf = (m: Material, slot: TextureSlot) => m[`${slot}Texture`];
    const groups = await Promise.all(
      asset.materials.map(async (m) => {
        const entries: GPUBindGroupEntry[] = [];
        for (const [i, slot] of TEXTURE_SLOTS.entries()) {
          const ref = refOf(m, slot);
          const gpu = ref ? await textureFor(ref.index, isSrgbSlot(slot)) : undefined;
          const texture = gpu ?? this.textures.defaultTexture(defaultTextureFor(slot));
          const sampler = this.textures.sampler((gpu && ref && asset.textures[ref.index]?.sampler) || DEFAULT_SAMPLER);
          entries.push({ binding: i * 2, resource: texture.createView() }, { binding: i * 2 + 1, resource: sampler });
        }
        return this.device.createBindGroup({ label: m.name, layout: this.materialLayout, entries });
      }),
    );

    const meshes = asset.meshes.map((m) =>
      m.primitives.map((p): GpuPrimitive => ({
        position: upload(p.positions, GPUBufferUsage.VERTEX),
        normal: upload(p.normals, GPUBufferUsage.VERTEX),
        uv: upload(p.uvs, GPUBufferUsage.VERTEX),
        tangent: upload(p.tangents, GPUBufferUsage.VERTEX),
        index: upload(p.indices, GPUBufferUsage.INDEX),
        indexFormat: p.indices instanceof Uint32Array ? 'uint32' : 'uint16',
        count: p.indices.length,
        material: asset.materials[p.material],
        materialGroup: groups[p.material],
        sphere: boundingSphere(p.positions),
      })),
    );
    return {
      asset,
      meshes,
      destroy: () => {
        buffers.forEach((b) => b.destroy());
        owned.forEach((t) => t.destroy());
      },
    };
  }

  /** Recaptures every reflection probe (one per frame), e.g. after the static scene changed. */
  updateProbes(): void {
    this.dirtyProbes = this.probes.slice(0, MAX_PROBES).map((_, i) => i);
  }

  /** Marks the sky and probes dirty when the environment or the probe set changed. */
  private trackEnvironment(): void {
    const e = this.environment;
    // The sky cube has the sun's aureole and the softboxes too.
    const sky = JSON.stringify([e.skyZenith, e.skyHorizon, e.ground, e.sunDirection, e.sunColor, e.softboxes]);
    if (sky !== this.skyKey) {
      this.skyKey = sky;
      this.skyDirty = true;
    }
    // Probes also see the sun and the emissives.
    const probes = JSON.stringify([sky, e.sunDirection, e.sunColor, e.emissiveScale, this.probes]);
    if (probes !== this.probeKey) {
      this.probeKey = probes;
      this.updateProbes();
    }
    this.capturing = this.dirtyProbes.shift() ?? -1;
    // The live probe: a few faces a frame into the shared source cube, then the filter. A
    // static capture (which uses the source cube) restarts it.
    this.liveFaces = [];
    const slot = Math.min(this.probes.length, MAX_PROBES - 1);
    if (!this.liveProbe || this.capturing >= 0 || slot !== this.liveSlot) {
      this.liveFace = 0;
      if (!this.liveProbe || slot !== this.liveSlot) this.liveReady = false;
      this.liveSlot = this.liveProbe ? slot : -1;
      if (this.capturing >= 0 || !this.liveProbe) return;
    }
    // Between captures: wait until the probe moves or the last one gets old.
    if (this.liveFace === 0 && this.liveReady) {
      this.liveAge++;
      const p = this.liveProbe.position;
      const from = this.liveFrom ?? p;
      const moved = Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]);
      if (moved < this.liveMove && this.liveAge < this.liveRefreshFrames) return;
    }
    if (this.liveFace === 0) {
      this.liveFrom = [...this.liveProbe.position];
      this.liveAge = 0;
    }
    const n = Math.max(1, Math.min(6, this.liveFacesPerFrame));
    for (let k = 0; k < n && this.liveFace < 6; k++) this.liveFaces.push(this.liveFace++);
  }

  /** Static probes (at most MAX_PROBES - 1 with a live probe) and the live probe last. */
  private allProbes(): ReflectionProbe[] {
    if (!this.liveProbe || !this.liveReady) return this.probes.slice(0, this.liveProbe ? MAX_PROBES - 1 : MAX_PROBES);
    return [...this.probes.slice(0, MAX_PROBES - 1), this.liveProbe];
  }

  /** The environment pass: LUT once, the sky cube when dirty, then this frame's probe. */
  private encodeEnvironment(encoder: GPUCommandEncoder): void {
    const env = this.environmentMaps;
    env.encodeLut(encoder);
    if (this.skyDirty) {
      this.skyDirty = false;
      const e = this.environment;
      env.encodeSky(encoder, {
        zenith: e.skyZenith,
        horizon: e.skyHorizon,
        ground: e.ground,
        sunDirection: e.sunDirection,
        sunColor: e.sunColor,
        softboxes: e.softboxes,
      });
      env.encodeFilter(encoder, 0);
    }
    if (this.liveFaces.length) {
      this.encodeCaptureFaces(encoder, this.liveFaces);
      if (this.liveFace === 6) {
        env.encodeFilter(encoder, this.liveSlot + 1, true);
        this.liveFace = 0;
        this.liveReady = true;
        this.liveUpdates++;
      }
      return;
    }
    if (this.capturing < 0) return;
    this.encodeCaptureFaces(encoder, [0, 1, 2, 3, 4, 5]);
    env.encodeFilter(encoder, this.capturing + 1);
  }

  /** Renders cube faces of this frame's capture into the source cube. */
  private encodeCaptureFaces(encoder: GPUCommandEncoder, faces: number[]): void {
    const env = this.environmentMaps;
    for (const face of faces) {
      const target = env.captureTarget(face);
      const pass = encoder.beginRenderPass({
        label: `probe-capture-${face}`,
        colorAttachments: [{ view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
        depthStencilAttachment: { view: target.depth, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      });
      const frame = this.captureFrames[face].group;
      pass.setPipeline(this.capturePbr);
      pass.setBindGroup(0, frame);
      pass.setBindGroup(3, this.clustered.shadeGroup);
      this.drawBatches(pass, CAPTURE_VIEW);
      pass.setPipeline(this.captureSky);
      pass.setBindGroup(0, frame);
      pass.draw(3);
      pass.end();
    }
  }

  /** Draws one frame into `target` (a canvas's current texture or an offscreen texture). */
  render(target: GPUTexture, camera: Camera, items: DrawItem[]): void {
    const start = performance.now();
    this.stats.drawCalls = 0;
    // The camera is the render origin. Cascades are fitted in world space (doubles); from
    // here on everything is relative to the origin.
    const origin: Vec3 = [...camera.position];
    this.origin = origin;
    this.shadows.prepare(cameraFrustum(camera), this.environment.sunDirection, origin);
    const relative = relativeCamera(camera, origin);
    const frustum = cameraFrustum(relative);
    const lights = this.lights.map((l) => ({ ...l, position: sub(l.position, origin) }));
    this.clustered.prepare(lights, relative.view, { ...frustum, far: CLUSTER_FAR });
    this.viewport = [target.width, target.height];
    this.trackEnvironment();
    this.environmentMaps.writeProbes(
      this.allProbes().map((p) => ({
        ...p,
        position: sub(p.position, origin),
        boxMin: sub(p.boxMin, origin),
        boxMax: sub(p.boxMax, origin),
      })),
    );
    // TAA: a sub-pixel jitter on the projection, and last frame's camera for motion vectors.
    let drawn: Camera = relative;
    let jitter: [number, number] = [0, 0];
    if (this.ao) this.ensureAo(target.width, target.height);
    if (this.taa) {
      this.ensureHistory(target.width, target.height);
      jitter = JITTER[this.frameIndex++ % JITTER.length];
      const proj = relative.proj.slice() as Mat4;
      proj[8] += (jitter[0] * 2) / target.width;
      proj[9] -= (jitter[1] * 2) / target.height;
      drawn = { ...relative, proj };
    }
    this.writeFrame(drawn, relative, jitter);
    const captureAt = this.liveFaces.length
      ? this.liveProbe!.position
      : this.capturing >= 0
        ? this.probes[this.capturing].position
        : undefined;
    if (captureAt) this.writeCaptureFrames(sub(captureAt, origin));
    // Live captures draw only what's near the probe.
    this.captureNear = this.liveFaces.length
      ? { center: sub(captureAt!, origin), radius: this.liveRadius, faces: this.liveFaces }
      : undefined;

    this.prepareInstances(relative, items);

    const encoder = this.device.createCommandEncoder({ label: 'frame' });
    const timed = this.timer?.wrap(encoder) ?? encoder;
    this.graph.setSize(target.width, target.height).bind('output', target);
    if (this.ao) this.graph.bind('ao-map', this.aoTexture!);
    if (this.taa)
      this.graph
        .bind('taa-history', this.history[this.historyIndex])
        .bind('taa-out', this.history[1 - this.historyIndex]);
    this.graph.execute(timed);
    if (this.taa) {
      this.historyIndex = 1 - this.historyIndex;
      this.historyValid = true;
      this.prevCamera = { position: [...camera.position], view: camera.view.slice() as Mat4, proj: camera.proj };
    }
    const readTimes = this.timer?.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    readTimes?.();
    Object.assign(this.stats, {
      cpuMs: performance.now() - start,
      batches: this.batches.length,
      instances: this.spheres.length,
      lights: this.lights.length,
    });
  }

  /** Times every pass on the GPU from the next frame (`timer.last`), if the device can. */
  enableGpuTiming(): GpuTimer {
    return (this.timer ??= new GpuTimer(this.device));
  }

  /**
   * Instance data for every (node, primitive) of the items, grouped into one batch per
   * primitive; then the cull inputs: batch offsets, the probe-capture list and the views.
   * `camera` is already relative to the render origin; world matrices are made so here.
   */
  private prepareInstances(camera: Camera, items: DrawItem[]): void {
    const prims: GpuPrimitive[] = [];
    const materials: Material[] = [];
    const worlds: Mat4[] = [];
    const prevs: Mat4[] = [];
    const inProbes: boolean[] = [];
    const casts: boolean[] = [];
    for (const item of items) {
      const nodes = item.model.asset.nodes;
      for (let ni = 0; ni < nodes.length; ni++) {
        const mesh = nodes[ni].mesh;
        const world = item.matrices[ni];
        if (mesh === undefined || !world) continue;
        const prev = (this.taa && this.prevWorlds.get(item)?.[ni]) || world;
        for (const prim of item.model.meshes[mesh]) {
          prims.push(prim);
          materials.push(item.materials?.get(prim.material) ?? prim.material);
          worlds.push(world);
          prevs.push(prev);
          inProbes.push(item.inProbes ?? true);
          casts.push(item.castShadow ?? true);
        }
      }
    }
    // Last frame's matrices of each item, for next frame's motion vectors (copied into the
    // arrays kept from before, so a steady scene allocates nothing).
    if (this.taa)
      for (const item of items) {
        let kept = this.prevWorlds.get(item);
        if (!kept) this.prevWorlds.set(item, (kept = []));
        kept.length = item.matrices.length;
        item.matrices.forEach((m, n) => {
          if (!m) return;
          if (kept[n]) kept[n].set(m);
          else kept[n] = m.slice() as Mat4;
        });
      }
    const count = prims.length;
    if (this.instanceData.length < count * INSTANCE_FLOATS) {
      let cap = this.instanceData.length / INSTANCE_FLOATS;
      while (cap < count) cap *= 2;
      this.instanceData = new Float32Array(cap * INSTANCE_FLOATS);
    }
    const batches = buildBatches(prims);
    const batchOf = new Uint32Array(count);
    batches.forEach((b, i) => b.instances.forEach((j) => (batchOf[j] = i)));
    this.spheres = [];
    for (let i = 0; i < count; i++) {
      const world = relativeModel(this.relativeWorld, worlds[i], this.origin);
      const [center, radius] = transformSphere(world, ...prims[i].sphere);
      this.spheres.push({ center, radius });
      this.writeInstance(i, world, materials[i], center, radius, batchOf[i], casts[i]);
      this.instanceData.set(relativeModel(this.relativeWorld, prevs[i], this.origin), i * INSTANCE_FLOATS + 56);
    }
    // Probe captures draw every instance that's in probes, batch by batch (no culling).
    const capture: number[] = [];
    const inputs: BatchInput[] = batches.map((b) => {
      const captureOffset = capture.length;
      for (const i of b.instances) if (inProbes[i] && this.nearCapture(i)) capture.push(i);
      return { indexCount: b.key.count, count: b.instances.length, offset: b.offset, captureOffset };
    });
    this.batches = batches.map((b, i) => ({
      prim: b.key,
      glass: (b.key.material.opacity ?? 1) < 1,
      captureCount: (inputs[i + 1]?.captureOffset ?? capture.length) - inputs[i].captureOffset,
    }));
    this.batchInstances = batches.map((b) => b.instances);
    // Culled views: the camera, then each cascade (repeat the camera for missing cascades).
    const cameraViewProj = viewProjection(camera, mat4());
    this.cullViews = Array.from({ length: CULL_VIEWS }, (_, v) =>
      v === 0 ? cameraViewProj : (this.shadows.relative[v - 1] ?? cameraViewProj),
    );
    // Without GPU culling the lists hold every instance (the cascades every shadow caster).
    const all = this.gpuCulling
      ? undefined
      : {
          every: new Uint32Array(batches.flatMap((b) => b.instances)),
          casters: batches.map((b) => b.instances.filter((i) => casts[i])),
        };
    this.culler.prepare(this.instanceData, count, inputs, new Uint32Array(capture), this.cullViews, all);
    this.batchInView = this.cullViews.map((m, v) =>
      batchesInView(frustumPlanes(m), this.spheres, batches, v > 0 ? casts : undefined),
    );
  }

  /** GPU visible counts (summed over batches) of the last frame's views: camera, cascades. */
  async cullStats(): Promise<{ total: number; visible: number[] }> {
    const perBatch = await this.culler.readVisible();
    return { total: this.spheres.length, visible: perBatch.map((b) => b.reduce((s, n) => s + n, 0)) };
  }

  /** The opaque batches, double-sided materials without face culling. */
  private drawOpaque(pass: GPURenderPassEncoder): void {
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(3, this.clustered.shadeGroup);
    let current: GPURenderPipeline | undefined;
    const order = this.batches.flatMap((batch, b) => (batch.glass ? [] : [b]));
    this.drawBatches(pass, 0, order, (b) => {
      const pipeline = this.batches[b].prim.material.doubleSided ? this.pbrDoubleSided : this.pbr;
      if (pipeline !== current) pass.setPipeline((current = pipeline));
    });
  }

  /**
   * The see-through batches, farthest first (by their farthest instance), each drawn back
   * faces then front faces, so a car's far windows show through its near ones.
   */
  private drawGlass(pass: GPURenderPassEncoder): void {
    const far = (b: number) =>
      Math.max(...this.batchInstances[b].map((i) => this.spheres[i].center.reduce((s, x) => s + x * x, 0)));
    const order = this.batches
      .flatMap((batch, b) => (batch.glass ? [b] : []))
      .map((b) => ({ b, d: far(b) }))
      .sort((x, y) => y.d - x.d)
      .map((x) => x.b);
    if (!order.length) return;
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(3, this.clustered.shadeGroup);
    for (const b of order)
      for (const pipeline of [this.glassBack, this.glassFront]) {
        pass.setPipeline(pipeline);
        this.drawBatches(pass, 0, [b]);
      }
  }

  /**
   * Batches of a view (`order`: which and in what order, default all): indirect for culled
   * views, direct for the capture list. `before` runs ahead of each batch drawn.
   */
  private drawBatches(
    pass: GPURenderPassEncoder,
    view: number,
    order?: number[],
    before?: (b: number) => void,
    depthOnly = false,
  ): void {
    for (const b of order ?? this.batches.keys()) {
      const { prim, captureCount } = this.batches[b];
      if (view === CAPTURE_VIEW && !captureCount) continue;
      if (view !== CAPTURE_VIEW && this.gpuCulling && !this.batchInView[view]?.[b]) continue;
      before?.(b);
      pass.setBindGroup(1, this.culler.drawGroup, [this.culler.batchOffset(view, b)]);
      pass.setVertexBuffer(0, prim.position);
      if (!depthOnly) {
        pass.setBindGroup(2, prim.materialGroup);
        pass.setVertexBuffer(1, prim.normal);
        pass.setVertexBuffer(2, prim.uv);
        pass.setVertexBuffer(3, prim.tangent);
      }
      pass.setIndexBuffer(prim.index, prim.indexFormat);
      this.stats.drawCalls++;
      if (view === CAPTURE_VIEW) pass.drawIndexed(prim.count, captureCount);
      else pass.drawIndexedIndirect(this.culler.argsBuffer, this.culler.argsOffset(view, b));
    }
  }

  /** Depth-only draws into shadow cascade `cascade` (pipeline and light set by the caller). */
  private drawCasters(pass: GPURenderPassEncoder, cascade: number): void {
    const view = cascade + 1;
    this.batches.forEach(({ prim }, b) => {
      if (this.gpuCulling && !this.batchInView[view]?.[b]) return;
      pass.setBindGroup(1, this.culler.drawGroup, [this.culler.batchOffset(view, b)]);
      pass.setVertexBuffer(0, prim.position);
      pass.setIndexBuffer(prim.index, prim.indexFormat);
      this.stats.drawCalls++;
      pass.drawIndexedIndirect(this.culler.argsBuffer, this.culler.argsOffset(view, b));
    });
  }

  /**
   * The main view's frame uniforms. `camera` is what's drawn (jittered under TAA); `unjittered`
   * and last frame's camera give the motion vectors.
   */
  private writeFrame(camera: Camera, unjittered: Camera = camera, jitter: [number, number] = [0, 0]): void {
    const f = this.frameData;
    this.fillFrame(f, camera, this.viewport, false);
    f.set(viewProjection(unjittered, this.scratch), 152);
    const prev = this.prevCamera ? relativeCamera(this.prevCamera, this.origin) : unjittered;
    f.set(viewProjection(prev, this.scratch), 168);
    f.set([jitter[0], jitter[1], this.taa && this.historyValid ? 1 : 0, 0], 184);
    this.device.queue.writeBuffer(this.frameBuffer, 0, f);
  }

  /** The two TAA history textures at the target's size; new ones start without history. */
  private ensureHistory(width: number, height: number): void {
    const [a] = this.history;
    if (a && a.width === width && a.height === height) return;
    this.history.forEach((t) => t.destroy());
    this.history = [0, 1].map((i) =>
      this.device.createTexture({
        label: `taa-history-${i}`,
        size: [width, height],
        format: HDR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      }),
    );
    this.historyValid = false;
    this.taaGroups.clear();
  }

  /** Forgets the TAA history (after a camera cut, so the old view doesn't bleed in). */
  resetHistory(): void {
    this.historyValid = false;
    this.prevCamera = undefined;
  }

  /** A stable id per texture view (bind-group cache keys). */
  private viewId(view: GPUTextureView): number {
    let id = this.viewIds.get(view);
    if (id === undefined) this.viewIds.set(view, (id = this.nextViewId++));
    return id;
  }
  private nextViewId = 0;

  /** Whether instance i is near enough this frame's capture to be drawn into it. */
  private nearCapture(i: number): boolean {
    const near = this.captureNear;
    if (!near) return true;
    const { center, radius } = this.spheres[i];
    const d: Vec3 = [center[0] - near.center[0], center[1] - near.center[1], center[2] - near.center[2]];
    if (Math.hypot(...d) - radius >= near.radius) return false;
    // And inside one of this frame's cube faces (a 90° frustum: off its axis by at most the
    // distance along it, give or take the radius).
    return near.faces.some((face) => inCubeFace(face, d, radius));
  }

  /** Frame uniforms for the six faces of a probe captured at `position`. */
  private writeCaptureFrames(position: Vec3): void {
    const proj = perspective(mat4(), Math.PI / 2, 1, 0.1, 1000);
    for (const [face, c] of this.captureFrames.entries()) {
      const camera: Camera = { position, view: cubeFaceView(face, position), proj };
      this.fillFrame(c.data, camera, [ENV_SIZE, ENV_SIZE], true);
      this.device.queue.writeBuffer(c.buffer, 0, c.data);
    }
  }

  /**
   * Captures render without local lights (their grid is built for the main camera), without
   * probes (no recursion) and without the sun disk (the sun is lit analytically).
   */
  private fillFrame(f: Float32Array, camera: Camera, viewport: [number, number], capture: boolean): void {
    const e = this.environment;
    f.set(viewProjection(camera, this.scratch), 0);
    f.set(inverseViewProjection(camera, this.scratch), 16);
    const sun = normalize(e.sunDirection);
    const vec4 = (o: number, v: Vec3, w = 0) => f.set([v[0], v[1], v[2], w], o);
    vec4(32, camera.position, 1);
    vec4(36, sun);
    vec4(40, e.sunColor);
    vec4(44, e.skyZenith);
    vec4(48, e.skyHorizon);
    vec4(52, e.ground);
    f.set([e.exposure, e.emissiveScale ?? 1, this.bloom ? this.bloomStrength : 0, this.vignette], 56);
    // Shadows: cascade matrices, far split per cascade, texel sizes, parameters, view axis.
    const sh = this.shadows;
    sh.relative.forEach((m, i) => f.set(m, 60 + i * 16));
    f.set(sh.splits.slice(1, 5), 124);
    f.set(
      sh.cascades.map((c) => c.texelSize),
      128,
    );
    // x: normal offset in texels, y: blend fraction, z: debug tint, w: cascade count.
    f.set([1.5, sh.settings.blend, this.debugCascades && !capture ? 1 : 0, sh.cascades.length], 132);
    const frustum = cameraFrustum(camera);
    vec4(136, frustum.forward);
    const [w, h] = viewport;
    f.set([w, h, 1 / w, 1 / h], 140);
    const far = capture ? 0 : CLUSTER_FAR;
    f.set([frustum.near, far, CLUSTER_Z / Math.log(CLUSTER_FAR / frustum.near), this.lights.length], 144);
    const probes = !capture && this.useProbes && (this.probes.length > 0 || this.liveProbe !== null);
    f.set([probes ? 1 : 0, this.debugProbes && !capture ? 1 : 0, capture ? 1 : 0, 0], 148);
  }

  private writeInstance(
    i: number,
    world: Mat4,
    m: Material,
    center: Vec3,
    radius: number,
    batch: number,
    castShadow: boolean,
  ): void {
    const o = i * INSTANCE_FLOATS;
    const d = this.instanceData;
    d.set(world, o);
    // Normal matrix = inverse transpose of the model matrix.
    const inv = invert(this.scratch, world) ?? world;
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) d[o + 16 + c * 4 + r] = inv[r * 4 + c];
    d.set(m.baseColor, o + 32);
    d.set([m.emissive[0], m.emissive[1], m.emissive[2], 0], o + 36);
    d.set([m.metallic, m.roughness, m.clearcoat, m.clearcoatRoughness], o + 40);
    // z: how see-through (1 - opacity), so instances written before it existed stay opaque.
    // w: metallic flake (paint).
    d.set(
      [
        m.normalScale ?? 1,
        m.occlusionStrength ?? 1,
        1 - Math.min(1, Math.max(0, m.opacity ?? 1)),
        Math.min(1, Math.max(0, m.flake ?? 0)),
      ],
      o + 44,
    );
    d.set([center[0], center[1], center[2], radius], o + 48);
    // y: 1 = casts no shadow (the cull pass leaves it out of the cascades).
    new Uint32Array(d.buffer, (o + 52) * 4, 4).set([batch, castShadow ? 0 : 1, 0, 0]);
  }

  destroy(): void {
    this.graph.destroy();
    this.shadows.destroy();
    this.timer?.destroy();
    this.clustered.destroy();
    this.environmentMaps.destroy();
    for (const c of this.captureFrames) c.buffer.destroy();
    this.textures.destroy();
    this.frameBuffer.destroy();
    this.culler.destroy();
  }
}

/**
 * Per batch, 1 when one of its instances may be in the frustum (for a shadow cascade, one that
 * casts a shadow). The test is the GPU cull's, with a little slack so a sphere the GPU's
 * single-precision test keeps is never dropped here.
 */
export function batchesInView(
  planes: readonly [number, number, number, number][],
  spheres: readonly { center: Vec3; radius: number }[],
  batches: readonly { instances: readonly number[] }[],
  casts?: readonly boolean[],
): Uint8Array {
  const out = new Uint8Array(batches.length);
  batches.forEach((b, k) => {
    for (const i of b.instances) {
      if (casts && !casts[i]) continue;
      const { center, radius } = spheres[i];
      const r = radius * 1.001 + 0.01;
      if (planes.every((p) => p[0] * center[0] + p[1] * center[1] + p[2] * center[2] + p[3] >= -r)) {
        out[k] = 1;
        return;
      }
    }
  });
  return out;
}
