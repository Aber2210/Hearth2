// Process-level watchdog supervisor (F13-01 / NFR-R1): owns one gateway child process and restarts it with
// exponential backoff (500 ms up to 5 s) after an unexpected exit, so a crash is recovered well inside 30 s.
// The child itself may watch `HEARTH_WATCHDOG_PARENT_PID` and shut down if this supervisor disappears.

import { spawn, type ChildProcess } from 'node:child_process';

export type SupervisorEventKind = 'child_started' | 'child_exited' | 'restart_scheduled' | 'spawn_error' | 'supervisor_stopped';

export interface SupervisorEvent {
  kind: SupervisorEventKind;
  /** 1-based launch number of the child (for `restart_scheduled`, the upcoming launch). */
  attempt: number;
  pid?: number;
  code?: number | null;
  signal?: NodeJS.Signals | null;
  delayMs?: number;
  message?: string;
}

export interface SupervisorOptions {
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** First restart delay (default 500 ms). */
  restartDelayMs?: number;
  /** Restart delay cap (default 5000 ms, doubled after each rapid exit). */
  maxRestartDelayMs?: number;
  /** Maximum restarts after the first launch; omitted means unlimited. */
  maxRestarts?: number;
  /** Register SIGINT/SIGTERM handlers (default true); tests can turn this off. */
  handleSignals?: boolean;
  onEvent?: (event: SupervisorEvent) => void;
}

export interface SupervisorSummary {
  restarts: number;
  reason: 'stopped' | 'max_restarts';
  lastExitCode: number | null;
  lastSignal: NodeJS.Signals | null;
}

export interface SupervisorHandle {
  readonly pid: number | undefined;
  readonly restarts: number;
  /** Stop supervising and terminate the child (SIGTERM, SIGKILL after 5 s). */
  stop(): Promise<void>;
  wait(): Promise<SupervisorSummary>;
}

const duration = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) ? Math.max(0, value) : fallback;

export function startSupervisor(options: SupervisorOptions): SupervisorHandle {
  const restartBase = duration(options.restartDelayMs, 500);
  const restartMax = Math.max(restartBase, duration(options.maxRestartDelayMs, 5000));
  const maxRestarts = options.maxRestarts === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(options.maxRestarts));
  let child: ChildProcess | undefined;
  let launches = 0;
  let restarts = 0;
  let lastExitCode: number | null = null;
  let lastSignal: NodeJS.Signals | null = null;
  let stopping = false;
  let finished = false;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveDone: (summary: SupervisorSummary) => void = () => undefined;
  const done = new Promise<SupervisorSummary>((resolve) => {
    resolveDone = resolve;
  });

  const emit = (event: SupervisorEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // An observer (logging/audit) must never break supervision.
    }
  };

  const onSignal = (): void => {
    if (finished || stopping) return;
    stopping = true;
    if (restartTimer !== undefined) {
      clearTimeout(restartTimer);
      restartTimer = undefined;
      finish('stopped');
      return;
    }
    if (child !== undefined && child.pid !== undefined) {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 5000);
      killTimer.unref?.();
    } else {
      finish('stopped');
    }
  };

  const removeSignals = (): void => {
    if (options.handleSignals === false) return;
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };

  function finish(reason: SupervisorSummary['reason']): void {
    if (finished) return;
    finished = true;
    stopping = true;
    if (restartTimer !== undefined) {
      clearTimeout(restartTimer);
      restartTimer = undefined;
    }
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
      killTimer = undefined;
    }
    removeSignals();
    emit({ kind: 'supervisor_stopped', attempt: launches });
    resolveDone({ restarts, reason, lastExitCode, lastSignal });
  }

  const spawnChild = (attempt: number): void => {
    launches = attempt;
    const proc = spawn(options.command, [...options.args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
      stdio: 'inherit',
    });
    child = proc;
    emit({ kind: 'child_started', attempt, ...(proc.pid === undefined ? {} : { pid: proc.pid }) });
    let exited = false;
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exited) return;
      exited = true;
      if (child === proc) child = undefined;
      lastExitCode = code;
      lastSignal = signal;
      emit({ kind: 'child_exited', attempt, code, signal });
      if (stopping) {
        finish('stopped');
        return;
      }
      if (restarts >= maxRestarts) {
        finish('max_restarts');
        return;
      }
      const delay = Math.min(restartMax, restartBase * 2 ** Math.min(restarts, 4));
      restarts += 1;
      emit({
        kind: 'restart_scheduled', attempt: launches + 1, delayMs: delay,
        code, signal,
      });
      restartTimer = setTimeout(() => {
        restartTimer = undefined;
        if (stopping) {
          finish('stopped');
          return;
        }
        spawnChild(launches + 1);
      }, delay);
    };
    proc.once('exit', onExit);
    proc.once('error', (error) => {
      emit({ kind: 'spawn_error', attempt, message: error.message });
      onExit(null, null);
    });
  };

  if (options.handleSignals !== false) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }
  spawnChild(1);

  return {
    get pid() {
      return child?.pid;
    },
    get restarts() {
      return restarts;
    },
    stop() {
      if (finished) return Promise.resolve();
      stopping = true;
      if (restartTimer !== undefined) {
        clearTimeout(restartTimer);
        restartTimer = undefined;
        finish('stopped');
        return Promise.resolve();
      }
      if (child !== undefined && child.pid !== undefined) {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          if (child !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 5000);
        killTimer.unref?.();
      } else {
        finish('stopped');
      }
      return done.then(() => undefined);
    },
    wait() {
      return done;
    },
  };
}
