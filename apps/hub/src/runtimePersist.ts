// Runtime adaptation persistence (WU-135): keeps the planner's learned room baselines and open advisories
// in the gateway data directory across restarts. Opt-in, best-effort, atomic 0600 file writes.

import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RuntimeAdaptationSnapshot } from '@hearth/planner';
import type { Driver } from './driver.ts';

export const RUNTIME_SNAPSHOT_FILE = 'runtime-adaptation.json';

export interface RuntimePersister {
  /** Restore a saved snapshot when it exists and still matches the runtime; corrupt or mismatched files are removed. */
  load(): boolean;
  /** Save when learned state changed or an advisory fired; empty state removes the file. */
  afterStep(advisories: readonly { phase: string }[]): void;
  /** Remove the persisted snapshot after the driver reset its runtime. */
  clear(): void;
  /** Save learned state on shutdown, or remove the file when nothing was learned. */
  flush(): void;
}

export const runtimeSnapshotFile = (dataDir: string): string => join(dataDir, RUNTIME_SNAPSHOT_FILE);

export const readRuntimeSnapshotFile = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
};

export const writeRuntimeSnapshotFile = (file: string, snapshot: RuntimeAdaptationSnapshot): boolean => {
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort cleanup: the temporary file may already be gone.
    }
    return false;
  }
};

export const removeRuntimeSnapshotFile = (file: string): void => {
  try {
    unlinkSync(file);
  } catch {
    // Missing file is the end state we want.
  }
};

/** What is worth persisting: baseline progress, frozen baseline, degraded streak and the open advisory. */
const learnedSignature = (snapshot: RuntimeAdaptationSnapshot): string => JSON.stringify(snapshot.zones.map((zone) => [
  zone.zoneId, zone.baseline ?? null, zone.baselineSamples.length, zone.streak,
  zone.active === undefined ? null : [zone.active.id, zone.active.quality, zone.active.reports, zone.active.t],
]));

const hasLearnedState = (snapshot: RuntimeAdaptationSnapshot): boolean => snapshot.zones.some((zone) =>
  zone.baseline !== undefined || zone.baselineSamples.length > 0 || zone.streak > 0 || zone.active !== undefined);

export function createRuntimePersister(driver: Driver, dataDir: string): RuntimePersister {
  const file = runtimeSnapshotFile(dataDir);
  let savedSignature: string | undefined;
  const save = (snapshot: RuntimeAdaptationSnapshot, signature: string): void => {
    if (writeRuntimeSnapshotFile(file, snapshot)) savedSignature = signature;
  };
  return {
    load(): boolean {
      const raw = readRuntimeSnapshotFile(file);
      if (raw !== undefined && driver.restoreRuntimeSnapshot(raw)) {
        savedSignature = learnedSignature(driver.runtimeSnapshot());
        return true;
      }
      removeRuntimeSnapshotFile(file);
      return false;
    },
    afterStep(advisories): void {
      const snapshot = driver.runtimeSnapshot();
      if (!hasLearnedState(snapshot)) {
        if (savedSignature !== undefined) {
          removeRuntimeSnapshotFile(file);
          savedSignature = undefined;
        }
        return;
      }
      const signature = learnedSignature(snapshot);
      if (advisories.length === 0 && signature === savedSignature) return;
      save(snapshot, signature);
    },
    clear(): void {
      removeRuntimeSnapshotFile(file);
      savedSignature = undefined;
    },
    flush(): void {
      const snapshot = driver.runtimeSnapshot();
      if (!hasLearnedState(snapshot)) {
        removeRuntimeSnapshotFile(file);
        savedSignature = undefined;
        return;
      }
      save(snapshot, learnedSignature(snapshot));
    },
  };
}
