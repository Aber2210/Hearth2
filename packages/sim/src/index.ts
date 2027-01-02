// @hearth/sim — the digital twin: scripted people, and what each planned sensor reports about them (F4-02).
// Public entry: other packages import from '@hearth/sim' only.
export { createSimulation, DT_S } from './simulation.ts';
export type { SimFrame, SimOptions, Simulation } from './simulation.ts';
export { createSensors, observe, tagAdherenceOf, MOTION_THRESHOLD_MPS, VITAL_WINDOW_S } from './sensors.ts';
export type { SimSensor } from './sensors.ts';
export { createPeople, stepPeople, findPath, meanVitals, viewOf } from './people.ts';
export type { PersonState, PersonView } from './people.ts';
export { createRng, hashSeed } from './rng.ts';
export type { Rng } from './rng.ts';
