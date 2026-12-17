// Prints the WASM build's determinism hashes as `name hash` lines (CI's determinism matrix).
import { readFileSync } from 'node:fs';
import { loadPhysics } from '../src/index.ts';

const wasm = readFileSync(new URL('../pkg/physics_wasm_bg.wasm', import.meta.url));
const mod = await loadPhysics({ wasm });
console.log(`reference ${mod.reference_scenario_hash()}`);
console.log(`handling ${mod.handling_scenarios_hash()}`);
console.log(`traffic ${mod.traffic_reference_hash()}`);
