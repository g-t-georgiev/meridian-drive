/** Browser setup: adapter, device and a canvas swap chain that follows the element's size. */
export interface GpuContext {
  /** Kept referenced: some browsers lose the device once its adapter is collected. */
  adapter: GPUAdapter;
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  /**
   * Resizes the drawing buffer to the canvas's CSS size times the pixel ratio (capped),
   * times `scale` (dynamic resolution; the browser scales the image up to the canvas).
   */
  resize(scale?: number): void;
}

export class WebGpuUnavailableError extends Error {}

export async function initWebGpu(
  canvas: HTMLCanvasElement,
  options: { maxPixelRatio?: number } = {},
): Promise<GpuContext> {
  if (!('gpu' in navigator)) throw new WebGpuUnavailableError('This browser has no WebGPU.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new WebGpuUnavailableError('No WebGPU adapter is available.');
  // Timestamp queries feed the performance overlay's GPU pass timings; the block-compressed
  // texture formats take KTX2 textures (ktx2.ts). Each where the adapter has it.
  const wanted: GPUFeatureName[] = [
    'timestamp-query',
    'texture-compression-bc',
    'texture-compression-astc',
    'texture-compression-etc2',
  ];
  const requiredFeatures = wanted.filter((f) => adapter.features.has(f));
  const device = await adapter.requestDevice({ requiredFeatures });
  void device.lost.then((info) => console.error(`WebGPU device lost (${info.reason}): ${info.message}`));
  const context = canvas.getContext('webgpu');
  if (!context) throw new WebGpuUnavailableError('Could not create a WebGPU canvas context.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const maxRatio = options.maxPixelRatio ?? 2;
  const resize = (scale = 1) => {
    const ratio = Math.min(window.devicePixelRatio || 1, maxRatio) * scale;
    const w = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const h = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  };
  resize();
  return { adapter, device, context, format, resize };
}
