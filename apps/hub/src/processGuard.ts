// Last-resort process handlers for the gateway and the relay. Every request, socket and timer handler guards its
// own failures; whatever still escapes must end in a supervised restart with a trace on stderr, never in a
// half-broken process that keeps running.

export type ProcessRole = '网关' | '中继';

/** Install the handlers; `log` defaults to stderr. Exits the process with code 1 after logging. */
export function installProcessGuard(role: ProcessRole, log: (text: string) => void = (text) => console.error(text)): void {
  const describe = (reason: unknown): string => (reason instanceof Error ? (reason.stack ?? reason.message) : String(reason));
  process.on('uncaughtException', (error) => {
    log(`${role}遇到未捕获的异常，进程退出（由看门狗重启）：${describe(error)}`);
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    log(`${role}遇到未处理的 Promise 拒绝，进程退出（由看门狗重启）：${describe(reason)}`);
    process.exit(1);
  });
}
