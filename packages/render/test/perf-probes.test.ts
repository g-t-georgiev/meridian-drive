import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { passTimings, textureBytes } from '../src/index.ts';

test('pass timings from timestamp pairs, same labels summed', () => {
  const t = passTimings(
    ['shadow-0', 'opaque', 'shadow-0', 'empty'],
    [0n, 1_500_000n, 2_000_000n, 6_000_000n, 7_000_000n, 7_250_000n, 9n, 5n],
  );
  assert.deepEqual(t, [
    { label: 'shadow-0', ms: 1.75 },
    { label: 'opaque', ms: 4 },
    { label: 'empty', ms: 0 },
  ]);
});

test('texture memory estimates count mips, layers and samples', () => {
  assert.equal(textureBytes({ size: [256, 256], format: 'rgba8unorm', usage: 0 }), 256 * 256 * 4);
  // Full mip chain of a 4x4: 16 + 4 + 1 texels.
  assert.equal(textureBytes({ size: [4, 4], format: 'rgba16float', mipLevelCount: 3, usage: 0 }), 21 * 8);
  // Cube array: layers stay at every mip.
  assert.equal(
    textureBytes({
      size: { width: 2, height: 2, depthOrArrayLayers: 12 },
      format: 'rgba16float',
      mipLevelCount: 2,
      usage: 0,
    }),
    (4 + 1) * 12 * 8,
  );
  assert.equal(textureBytes({ size: [100, 50], format: 'depth24plus', sampleCount: 4, usage: 0 }), 100 * 50 * 4 * 4);
  assert.equal(
    textureBytes({ size: [8, 8, 8], dimension: '3d', format: 'r8unorm', mipLevelCount: 2, usage: 0 }),
    512 + 64,
  );
});
