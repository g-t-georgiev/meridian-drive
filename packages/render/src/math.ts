/**
 * Column-major 4x4 matrices (the layout WGSL expects), plus the few vector helpers the
 * renderer needs. Functions write into `out` so hot paths don't allocate.
 *
 * Matrices are doubles on the CPU so world positions far from the origin stay exact; the
 * renderer makes them camera-relative before they become f32 on the GPU (see origin.ts).
 */
export type Mat4 = Float64Array;
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const mat4 = (): Mat4 => identity(new Float64Array(16));

export function identity(out: Mat4): Mat4 {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}

export function multiply(out: Mat4, a: Mat4, b: Mat4): Mat4 {
  const r = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[c * 4 + k];
      r[c * 4 + row] = s;
    }
  }
  out.set(r);
  return out;
}

/** Translation, rotation (unit quaternion x, y, z, w) and scale, as glTF nodes store them. */
export function fromTRS(out: Mat4, t: Vec3, q: Quat, s: Vec3): Mat4 {
  const [x, y, z, w] = q;
  const x2 = x + x,
    y2 = y + y,
    z2 = z + z;
  const xx = x * x2,
    xy = x * y2,
    xz = x * z2,
    yy = y * y2,
    yz = y * z2,
    zz = z * z2;
  const wx = w * x2,
    wy = w * y2,
    wz = w * z2;
  out[0] = (1 - (yy + zz)) * s[0];
  out[1] = (xy + wz) * s[0];
  out[2] = (xz - wy) * s[0];
  out[3] = 0;
  out[4] = (xy - wz) * s[1];
  out[5] = (1 - (xx + zz)) * s[1];
  out[6] = (yz + wx) * s[1];
  out[7] = 0;
  out[8] = (xz + wy) * s[2];
  out[9] = (yz - wx) * s[2];
  out[10] = (1 - (xx + yy)) * s[2];
  out[11] = 0;
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

export function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Perspective projection for WebGPU clip space (depth 0..1). */
export function perspective(out: Mat4, fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far / (near - far);
  out[11] = -1;
  out[14] = (far * near) / (near - far);
  return out;
}

export function lookAt(out: Mat4, eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const z = normalize(sub(eye, target));
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  out[0] = x[0];
  out[1] = y[0];
  out[2] = z[0];
  out[3] = 0;
  out[4] = x[1];
  out[5] = y[1];
  out[6] = z[1];
  out[7] = 0;
  out[8] = x[2];
  out[9] = y[2];
  out[10] = z[2];
  out[11] = 0;
  out[12] = -dot(x, eye);
  out[13] = -dot(y, eye);
  out[14] = -dot(z, eye);
  out[15] = 1;
  return out;
}

export function invert(out: Mat4, m: Mat4): Mat4 | null {
  const a = m;
  const b00 = a[0] * a[5] - a[1] * a[4],
    b01 = a[0] * a[6] - a[2] * a[4],
    b02 = a[0] * a[7] - a[3] * a[4];
  const b03 = a[1] * a[6] - a[2] * a[5],
    b04 = a[1] * a[7] - a[3] * a[5],
    b05 = a[2] * a[7] - a[3] * a[6];
  const b06 = a[8] * a[13] - a[9] * a[12],
    b07 = a[8] * a[14] - a[10] * a[12],
    b08 = a[8] * a[15] - a[11] * a[12];
  const b09 = a[9] * a[14] - a[10] * a[13],
    b10 = a[9] * a[15] - a[11] * a[13],
    b11 = a[10] * a[15] - a[11] * a[14];
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  const r = new Float64Array(16);
  r[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det;
  r[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det;
  r[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det;
  r[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
  r[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det;
  r[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det;
  r[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det;
  r[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
  r[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det;
  r[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det;
  r[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det;
  r[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
  r[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * det;
  r[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det;
  r[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * det;
  r[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
  out.set(r);
  return out;
}

export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15] || 1;
  return [
    (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w,
    (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w,
    (m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]) / w,
  ];
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
