// The home the hub shows when nobody has configured one (F1-01): the one-bedroom sample, every requirement
// switched on, a ¥5000 budget, planned by the planner at start-up.

import { plan } from '@hearth/planner';
import { oneBedroomScene, requirementTemplate, type Plan, type Scene } from '@hearth/spec';

export function demoScene(): Scene {
  const base = oneBedroomScene();
  return { ...base, requirements: requirementTemplate(base, 'both'), constraints: { ...base.constraints, budgetCny: 5000 } };
}

export function demoPlan(scene: Scene): Plan {
  return plan(scene).plan;
}
