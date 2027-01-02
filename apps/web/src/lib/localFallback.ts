// What the stage says while it waits (F9-07 / WU-279, audit R1-C-06): the page describes only what will really
// happen. A remote relay never falls back to the local demo, and once the local demo failed to start, saying it
// will "switch to the local demo" would be a promise the page cannot keep.
import type { Link } from './sessionTypes.ts';

export interface WaitingState {
  link: Link;
  transport: 'local' | 'relay';
  /** Why the local demo could not start, when it could not. */
  localFailure: string | undefined;
  /** The last retryable connection failure: a handshake nobody answered, for one. */
  connectFailure: string | undefined;
}

export function waitingText(state: WaitingState): string {
  if (state.link === 'offline') return '正在给样例户型规划布点……';
  if (state.link === 'online') return '正在等网关发来场景……';
  const waiting = state.transport === 'relay' ? '正在连接网关（经中继）……' : '正在连接网关……';
  if (state.connectFailure !== undefined) return `${waiting}${state.connectFailure}`;
  // A relay link has no local demo to fall back to, so a demo that failed to start says nothing about it.
  if (state.transport === 'relay') return waiting;
  if (state.localFailure !== undefined) return `${waiting}本机演示启动失败，网关恢复前无法显示画面（${state.localFailure}）`;
  return `${waiting}连不上会自动改用本机演示`;
}
