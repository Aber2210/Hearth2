// Planning takes a second or two. Off the page it does not hold up what the viewer is looking at (F2-08).
// The same worker also runs the heavier solution-family comparison and deployment card (F16-05/07).
import {
  compareFamilies, deploymentCard, plan, planAdaptive3D,
  type Adaptive3DOptions, type Adaptive3DResult, type ArgumentReport, type CompareOptions,
  type DeploymentCard, type PlanOptions,
} from '@hearth/planner';
import type { Plan, Scene } from '@hearth/spec';
import { buildVoxelOverlay, type VoxelOverlay } from '../recon/voxel.ts';

interface Request {
  id: number;
  kind?: 'plan' | 'argument' | 'adaptive3d' | 'voxelOverlay';
  scene: Scene;
  options?: PlanOptions;
  compareOptions?: CompareOptions;
  adaptiveOptions?: Adaptive3DOptions;
  /** 3D overlay inputs (WU-169): plan is null when no plan is available yet. */
  planData?: Plan | null;
  cellM?: number;
  /** One requirement id, a list of ids for a combined filter (WU-201) or null for every requirement. */
  requirementIds?: string | readonly string[] | null;
}

const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage: (message: unknown) => void };

scope.onmessage = (event) => {
  const { id, kind = 'plan', scene, options, compareOptions, adaptiveOptions, planData, cellM, requirementIds } = event.data;
  try {
    if (kind === 'voxelOverlay') {
      const overlay: VoxelOverlay = buildVoxelOverlay(scene, planData ?? null, cellM, requirementIds ?? null);
      scope.postMessage({ id, overlay });
      return;
    }
    if (kind === 'adaptive3d') {
      const adaptive: Adaptive3DResult = planAdaptive3D(scene, adaptiveOptions ?? {});
      scope.postMessage({ id, adaptive });
      return;
    }
    if (kind === 'argument') {
      const report: ArgumentReport = compareFamilies(scene, {
        topN: 3,
        planOptions: { coarseCellM: 1, fineCellM: 0.5 },
        modalCellM: 0.5,
        includeModal: true,
        includeSensitivity: true,
        ...compareOptions,
      });
      const chosen = report.families.flatMap((family) => family.plans).find((entry) => entry.id === report.recommendedPlanId);
      const card: DeploymentCard | null = chosen ? deploymentCard(scene, chosen.plan, { family: chosen.family }) : null;
      scope.postMessage({ id, report, card });
      return;
    }
    const result: Plan = plan(scene, options).plan;
    scope.postMessage({ id, plan: result });
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : '规划失败' });
  }
};
