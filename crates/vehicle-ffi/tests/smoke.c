/*
 * C smoke test for the vehicle ABI: loads the shared library (linked with -lmeridian_vehicle),
 * drives the sample car through the reference scenario with a host-side rigid body on a flat
 * plane, and prints the state hash. CI compares it with
 * `cargo run -p vehicle-ffi --example reference`, which runs the same scenario on the Rust API.
 *
 * The host maths mirrors src/reference.rs and forces::integrate operation for operation;
 * build with -ffp-contract=off so the compiler doesn't fuse multiply-adds.
 *
 *   smoke <path to car spec json>
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "meridian_vehicle.h"

typedef struct { float x, y, z; } V;
typedef struct { float x, y, z, w; } Q;

static V add(V a, V b) { V r = {a.x + b.x, a.y + b.y, a.z + b.z}; return r; }
static V sub(V a, V b) { V r = {a.x - b.x, a.y - b.y, a.z - b.z}; return r; }
static V mul(V a, float s) { V r = {a.x * s, a.y * s, a.z * s}; return r; }
static V cross(V a, V b) { V r = {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; return r; }
static V rotate(Q q, V v) {
  V u = {q.x, q.y, q.z};
  V t = mul(cross(u, v), 2.0f);
  return add(add(v, mul(t, q.w)), cross(u, t));
}
static V of(MvVec3 m) { V r = {m.x, m.y, m.z}; return r; }
static MvVec3 mv(V v) { MvVec3 r = {v.x, v.y, v.z}; return r; }

typedef struct { V p; Q q; V v; V w; } State;

static void integrate(State *s, V force, V torque, float mass, V inertia, V gravity, float h) {
  s->v = add(s->v, mul(add(mul(force, 1.0f / mass), gravity), h));
  Q inv = {-s->q.x, -s->q.y, -s->q.z, s->q.w};
  V w = rotate(inv, s->w);
  V t = rotate(inv, torque);
  V iw = {inertia.x * w.x, inertia.y * w.y, inertia.z * w.z};
  V net = sub(t, cross(w, iw));
  V a = {net.x / inertia.x, net.y / inertia.y, net.z / inertia.z};
  V wb = add(w, mul(a, h));
  s->w = rotate(s->q, wb);
  s->p = add(s->p, mul(s->v, h));
  Q q = s->q;
  V o = s->w;
  Q dq = {0.5f * (o.x * q.w + o.y * q.z - o.z * q.y), 0.5f * (o.y * q.w + o.z * q.x - o.x * q.z),
          0.5f * (o.z * q.w + o.x * q.y - o.y * q.x), 0.5f * (-o.x * q.x - o.y * q.y - o.z * q.z)};
  Q r = {q.x + dq.x * h, q.y + dq.y * h, q.z + dq.z * h, q.w + dq.w * h};
  float len = sqrtf(r.x * r.x + r.y * r.y + r.z * r.z + r.w * r.w);
  Q n = {r.x / len, r.y / len, r.z / len, r.w / len};
  s->q = n;
}

static uint64_t hash = 0xcbf29ce484222325ULL;
static void hash_f32(float f) {
  uint32_t bits;
  memcpy(&bits, &f, 4);
  for (int i = 0; i < 4; i++) hash = (hash ^ ((bits >> (8 * i)) & 0xff)) * 0x100000001b3ULL;
}

#define CHECK(call)                                                       \
  do {                                                                    \
    int32_t rc_ = (call);                                                 \
    if (rc_ != MV_OK) {                                                   \
      fprintf(stderr, "%s failed: %d (line %d)\n", #call, rc_, __LINE__); \
      return 1;                                                           \
    }                                                                     \
  } while (0)

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: smoke <car spec json>\n");
    return 2;
  }
  if (mv_abi_version() != MV_ABI_VERSION) {
    fprintf(stderr, "ABI version mismatch: library %u, header %u\n", mv_abi_version(), MV_ABI_VERSION);
    return 1;
  }
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 2;
  static char spec[1 << 16];
  size_t len = fread(spec, 1, sizeof spec, f);
  fclose(f);

  MvVehicle *car = NULL;
  CHECK(mv_vehicle_create((const uint8_t *)spec, len, &car));
  MvMassProperties mp = {sizeof mp};
  CHECK(mv_vehicle_mass_properties(car, &mp));
  const float DT = 1.0f / 60.0f;
  const V gravity = {0.0f, -9.81f, 0.0f};
  State s = {{0.0f, 0.6f, 0.0f}, {0.0f, 0.0f, 0.0f, 1.0f}, {0, 0, 0}, {0, 0, 0}};
  MvWheelQuery queries[8];
  MvWheelContact contacts[8];
  for (int i = 0; i < 8; i++) {
    memset(&queries[i], 0, sizeof queries[i]);
    queries[i].size = sizeof queries[i];
    memset(&contacts[i], 0, sizeof contacts[i]);
    contacts[i].size = sizeof contacts[i];
  }
  for (uint32_t t = 0; t < 300; t++) {
    float sec = (float)t * DT;
    MvInput input = {sizeof input, sec < 3.5f ? 1.0f : 0.0f, sec >= 3.5f ? 0.8f : 0.0f,
                     (sec >= 1.5f && sec < 3.0f) ? 0.35f : 0.0f, 0.0f, 0};
    CHECK(mv_vehicle_set_input(car, &input));
    MvChassisState st = {sizeof st, mv(s.p), {s.q.x, s.q.y, s.q.z, s.q.w}, mv(s.v), mv(s.w)};
    uint32_t n = 0;
    CHECK(mv_vehicle_wheel_queries(car, &st, queries, 8, &n));
    for (uint32_t i = 0; i < n; i++) {
      V start = of(queries[i].start), dir = of(queries[i].direction);
      MvWheelContact *c = &contacts[i];
      c->hit = 0;
      if (dir.y < 0.0f) {
        float d = start.y / -dir.y;
        if (d < 0.0f) d = 0.0f;
        if (d <= queries[i].length) {
          V up = {0.0f, 1.0f, 0.0f};
          c->hit = 1;
          c->position = mv(add(start, mul(dir, d)));
          c->normal = mv(up);
          c->distance = d;
        }
      }
    }
    CHECK(mv_vehicle_set_contacts(car, contacts, n));
    MvStepResult r;
    memset(&r, 0, sizeof r);
    r.size = sizeof r;
    CHECK(mv_vehicle_step(car, &st, DT, &r));
    integrate(&s, of(r.force), of(r.torque), mp.mass, of(mp.inertia), gravity, DT);
    V parts[3] = {s.p, s.v, s.w};
    for (int k = 0; k < 3; k++) {
      hash_f32(parts[k].x);
      hash_f32(parts[k].y);
      hash_f32(parts[k].z);
    }
    hash_f32(s.q.x);
    hash_f32(s.q.y);
    hash_f32(s.q.z);
    hash_f32(s.q.w);
  }
  MvTelemetry tel;
  memset(&tel, 0, sizeof tel);
  tel.size = sizeof tel;
  CHECK(mv_vehicle_telemetry(car, &tel, NULL, 0));
  hash_f32(tel.rpm);
  hash_f32((float)tel.gear);
  CHECK(mv_vehicle_destroy(car));
  fprintf(stderr, "final position (%f, %f, %f)\n", s.p.x, s.p.y, s.p.z);
  printf("%016llx\n", (unsigned long long)hash);
  return 0;
}
