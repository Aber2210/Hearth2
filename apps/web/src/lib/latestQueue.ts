// Latest-wins queue for coalescing outdated async work (F3-09 / F10 / WU-197): one request per key runs at a
// time; while it runs, newer requests replace any queued one and superseded queued work is rejected before it starts.

export class SupersededRequestError extends Error {
  constructor() {
    super('请求已被更新的请求替换');
    this.name = 'SupersededRequestError';
  }
}

interface Pending {
  task: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

export interface LatestQueue {
  /** Run `task` under `key`; queue only the newest request while one is active and reject older queued ones. */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** True while one task for `key` is currently running. */
  isActive(key: string): boolean;
  /** True when one newer task for `key` is waiting for the active one. */
  hasPending(key: string): boolean;
}

export function createLatestQueue(): LatestQueue {
  const active = new Set<string>();
  const pending = new Map<string, Pending>();

  function settle(key: string): void {
    active.delete(key);
    const next = pending.get(key);
    if (next === undefined) return;
    pending.delete(key);
    start(key, next.task, next.resolve, next.reject);
  }

  function start(key: string, task: () => Promise<unknown>, resolve: (value: unknown) => void, reject: (reason?: unknown) => void): void {
    active.add(key);
    let result: Promise<unknown>;
    try {
      result = Promise.resolve(task());
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(
      (value) => {
        settle(key);
        resolve(value);
      },
      (error: unknown) => {
        settle(key);
        reject(error);
      },
    );
  }

  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (!active.has(key)) {
          start(key, task as () => Promise<unknown>, resolve as (value: unknown) => void, reject);
          return;
        }
        const previous = pending.get(key);
        if (previous !== undefined) {
          pending.delete(key);
          previous.reject(new SupersededRequestError());
        }
        pending.set(key, {
          task: task as () => Promise<unknown>,
          resolve: resolve as (value: unknown) => void,
          reject,
        });
      });
    },
    isActive: (key) => active.has(key),
    hasPending: (key) => pending.has(key),
  };
}
