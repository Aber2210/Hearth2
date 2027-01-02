// The page's side of the planning worker: same scene in, same plan out as `plan()` on the hub.
import type {
  Adaptive3DOptions, Adaptive3DResult, ArgumentReport, CompareOptions, DeploymentCard, PlanOptions,
} from '@hearth/planner';
import type { Plan, Scene } from '@hearth/spec';
import type { VoxelOverlay } from '../recon/voxel.ts';
import { createLatestQueue } from './latestQueue.ts';
import PlanWorker from './planWorker.ts?worker&inline';

interface Answer {
  id: number;
  plan?: Plan;
  report?: ArgumentReport;
  card?: DeploymentCard | null;
  adaptive?: Adaptive3DResult;
  overlay?: VoxelOverlay;
  error?: string;
}

export interface ArgumentAnswer {
  report: ArgumentReport;
  card: DeploymentCard | null;
}

interface Waiter {
  ok: (answer: Answer) => void;
  fail: (error: Error) => void;
}

let worker: Worker | undefined;
let nextId = 1;
const waiting = new Map<number, Waiter>();
const overlays = createLatestQueue();

const failAll = (message: string): void => {
  for (const waiter of waiting.values()) waiter.fail(new Error(message));
  waiting.clear();
};

function workerOnce(): Worker {
  if (worker) return worker;
  const created = new PlanWorker();
  created.onmessage = (event: MessageEvent<Answer>) => {
    const answer = event.data;
    const waiter = waiting.get(answer.id);
    waiting.delete(answer.id);
    if (!waiter) return;
    if (answer.error) waiter.fail(new Error(answer.error));
    else waiter.ok(answer);
  };
  created.onerror = (event) => {
    event.preventDefault();
    failAll(`规划线程出错：${event.message}`);
    worker = undefined;
    created.terminate();
  };
  worker = created;
  return created;
}

function submit<T>(message: Record<string, unknown>, extract: (answer: Answer) => T, missing: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, {
      ok: (answer) => {
        try {
          resolve(extract(answer));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(missing));
        }
      },
      fail: reject,
    });
    try {
      workerOnce().postMessage({ id, ...message });
    } catch (error) {
      waiting.delete(id);
      reject(error instanceof Error ? error : new Error('无法启动规划'));
    }
  });
}

/** Plan one home off the main thread; resolves in arrival order whatever else is being planned. */
export function planInWorker(scene: Scene, options: PlanOptions = {}): Promise<Plan> {
  return submit({ kind: 'plan', scene, options }, (answer) => {
    if (!answer.plan) throw new Error('规划响应缺少方案');
    return answer.plan;
  }, '规划响应缺少方案');
}

/** Run the 3D adaptive deployment engine off the main thread (WU-151). */
export async function adaptive3dInWorker(scene: Scene, options: Adaptive3DOptions = {}): Promise<Adaptive3DResult> {
  return submit({ kind: 'adaptive3d', scene, adaptiveOptions: options }, (answer) => {
    if (!answer.adaptive) throw new Error('三维自适应响应缺少结果');
    return answer.adaptive;
  }, '三维自适应响应缺少结果');
}

/**
 * Build the 3D voxel/coverage overlay off the main thread (WU-169); superseded queued requests are dropped (WU-197).
 * `requirementIds` accepts one id, several ids or null/all (WU-201).
 */
export function voxelOverlayInWorker(
  scene: Scene,
  plan: Plan | null,
  cellM?: number,
  requirementIds: string | readonly string[] | null = null,
): Promise<VoxelOverlay> {
  return overlays.run('voxelOverlay', () => submit({
    kind: 'voxelOverlay',
    scene,
    planData: plan,
    ...(cellM === undefined ? {} : { cellM }),
    requirementIds,
  }, (answer) => {
    if (!answer.overlay) throw new Error('三维叠加响应缺少结果');
    return answer.overlay;
  }, '三维叠加响应缺少结果'));
}

/** Run the solution-family comparison and deployment card off the main thread (F16-05/07). */
export function compareInWorker(scene: Scene, compareOptions?: CompareOptions): Promise<ArgumentAnswer> {
  return submit({ kind: 'argument', scene, compareOptions }, (answer) => {
    if (!answer.report) throw new Error('论证响应缺少报告');
    return { report: answer.report, card: answer.card ?? null };
  }, '论证响应缺少报告');
}
