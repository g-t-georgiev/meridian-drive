import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { budgetStatus, nextResolutionScale, PERF_BUDGETS, RollingStats } from '../src/index.ts';

test('rolling stats keep the last values only', () => {
  const s = new RollingStats(4);
  assert.equal(s.mean, 0);
  for (const v of [10, 20, 30, 40, 50]) s.push(v);
  assert.equal(s.size, 4);
  assert.equal(s.mean, 35);
  assert.equal(s.max, 50);
  assert.equal(s.quantile(0), 20);
  assert.equal(s.quantile(0.95), 50);
});

test('tier budgets follow the plan', () => {
  const { high, medium, low } = PERF_BUDGETS;
  assert.deepEqual([high.fps, high.resolution], [60, [2560, 1440]]);
  assert.deepEqual([medium.fps, medium.resolution], [60, [1920, 1080]]);
  assert.deepEqual([low.fps, low.dynamicResolution], [30, true]);
  for (const b of [high, medium, low]) {
    assert.ok(Math.abs(b.frameMs - 1000 / b.fps) < 1e-9);
    assert.ok(b.gpuMs < b.frameMs && b.cpuMs + b.physicsMs < b.frameMs, b.label);
  }
});

test('budget status and dynamic resolution', () => {
  assert.equal(budgetStatus(10, 16.7), 'ok');
  assert.equal(budgetStatus(19, 16.7), 'warn');
  assert.equal(budgetStatus(30, 16.7), 'over');
  const low = PERF_BUDGETS.low;
  let scale = 1;
  for (let i = 0; i < 100; i++) scale = nextResolutionScale(scale, 40, low);
  assert.equal(scale, low.minScale);
  for (let i = 0; i < 100; i++) scale = nextResolutionScale(scale, 10, low);
  assert.equal(scale, 1);
  assert.equal(nextResolutionScale(0.8, 24, low), 0.8);
  assert.equal(nextResolutionScale(0.5, 40, PERF_BUDGETS.high), 1);
});
