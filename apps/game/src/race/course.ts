/** Race courses: the content format lives with the other world formats (shared with the editor). */
export {
  COURSE_SCHEMA_VERSION,
  DEFAULT_OFF_ROUTE,
  GATE_KINDS,
  gateKind,
  migrateCourse,
  RoutePath,
  type GateKind,
  type OffRoute,
  coursePoints,
  crossesGate,
  gateSequence,
  parseCourse,
  stringifyCourse,
  type Course,
  type Gate,
} from '@meridian/world-import/browser';
