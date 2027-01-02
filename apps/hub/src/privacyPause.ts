// Privacy pause state machine (F12-06): the cared-for person's physical switch or an owner mode change
// latches privacy; while the physical switch is engaged, mode changes cannot resume monitoring.
// WU-279 adds a second latch: consent the running plan needs, once given and then taken back (F12-05, F16-09).
// Monitoring resumes by itself only when every latch is clear and the owner did not choose privacy on purpose.
import type { Mode } from '@hearth/spec';
import type { PrivacySwitch } from './privacySwitch.ts';

export type PrivacyVia = 'switch' | 'ws' | 'api' | 'consent';

export interface ModeSetResult {
  ok: boolean;
  code?: 'bad_mode' | 'privacy_locked' | 'consent_required';
  message?: string;
}

export interface PrivacyPauseHooks {
  mode(): Mode;
  /** Switch the fusion/driver mode (driver.setMode). */
  applyMode(mode: Mode): void;
  /** Stop an active drill with the privacy reason before the mode flips. */
  stopDrill(): void;
  /** Clear live tracks/doors, end open alerts as silenced and publish the paused snapshot. */
  clearAndPublish(): void;
  publish(): void;
  audit(kind: string, data: Record<string, unknown>): void;
  /** The consent gate's latch when the hub starts: required technologies that lack consent, or empty. */
  consentMissing?(): readonly string[];
  /** The hub is closing: whatever watches consent for this pause stops with it. */
  onDispose?(): void;
}

export interface PrivacyPauseController {
  readonly paused: boolean;
  readonly switchEngaged: boolean;
  /** Consent the plan needs is currently missing; nothing but complete active consent clears it. */
  readonly consentHeld: boolean;
  setMode(next: Mode, via: PrivacyVia, meta?: Record<string, unknown>): ModeSetResult;
  handleSwitch(engaged: boolean): void;
  /** The consent gate reports the required technologies that lack consent; an empty list releases its latch. */
  handleConsent(missing: readonly string[]): void;
  dispose(): void;
}

const SELECTABLE = '模式只能是 care、night、away 或 privacy';
const CONSENT_REQUIRED = '方案所需的传感器有效同意尚未齐备（未登记、被撤销或到期）：请先记录同意，才能恢复监测';

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

export function createPrivacyPause(source: PrivacySwitch | undefined, hooks: PrivacyPauseHooks): PrivacyPauseController {
  /** Who latched the pause: `mode` means the owner chose privacy, so nothing resumes by itself. */
  let pausedBy: 'switch' | 'mode' | 'consent' | undefined;
  let switchEngaged = source?.engaged ?? false;
  let consentHeld = false;
  let consentMissing: string[] = [];
  let modeBeforePrivacy: Mode = 'care';

  const enter = (via: PrivacyVia, meta: Record<string, unknown>): void => {
    if (hooks.mode() !== 'privacy') hooks.stopDrill();
    hooks.applyMode('privacy');
    hooks.clearAndPublish();
    hooks.audit('privacy.paused', { via, ...meta });
  };

  const resume = (target: Mode, via: PrivacyVia, meta: Record<string, unknown>): void => {
    pausedBy = undefined;
    hooks.applyMode(target);
    hooks.publish();
    hooks.audit('privacy.resumed', { via, mode: target, ...meta });
  };

  /** After a latch clears: back to the mode before the pause, unless another latch or the owner still holds it. */
  const resumeIfReleased = (via: PrivacyVia): void => {
    if (hooks.mode() === 'privacy' && pausedBy !== 'mode' && pausedBy !== undefined && !switchEngaged && !consentHeld) {
      resume(modeBeforePrivacy, via, {});
    }
  };

  const handleSwitch = (engaged: boolean): void => {
    if (engaged) {
      switchEngaged = true;
      if (hooks.mode() !== 'privacy') {
        modeBeforePrivacy = hooks.mode();
        pausedBy = 'switch';
        enter('switch', {});
      } else if (pausedBy === 'consent') {
        // The person pressed the button on top of a consent pause: the button holds it from now on.
        pausedBy = 'switch';
        hooks.audit('privacy.paused', { via: 'switch', already: true });
      } else {
        hooks.audit('privacy.paused', { via: 'switch', already: true });
      }
      return;
    }
    switchEngaged = false;
    resumeIfReleased('switch');
  };

  const handleConsent = (missing: readonly string[]): void => {
    const held = missing.length > 0;
    const unchanged = held === consentHeld && sameSet(missing, consentMissing);
    consentHeld = held;
    consentMissing = [...missing];
    if (unchanged) return;
    if (held) {
      if (hooks.mode() !== 'privacy') {
        modeBeforePrivacy = hooks.mode();
        pausedBy = 'consent';
        enter('consent', { techIds: consentMissing });
      } else {
        // Paused for another reason already: say that consent is now holding it too.
        hooks.audit('privacy.paused', { via: 'consent', already: true, techIds: consentMissing });
      }
      return;
    }
    consentMissing = [];
    resumeIfReleased('consent');
  };

  const unsubscribe = source?.subscribe(handleSwitch);
  const controller: PrivacyPauseController = {
    get paused() {
      return hooks.mode() === 'privacy';
    },
    get switchEngaged() {
      return switchEngaged;
    },
    get consentHeld() {
      return consentHeld;
    },
    setMode(next: Mode, via: PrivacyVia, meta: Record<string, unknown> = {}): ModeSetResult {
      if (next === 'drill' || (next !== 'care' && next !== 'away' && next !== 'night' && next !== 'privacy')) {
        return { ok: false, code: 'bad_mode', message: SELECTABLE };
      }
      if (next === 'privacy') {
        if (hooks.mode() !== 'privacy') {
          modeBeforePrivacy = hooks.mode();
          pausedBy = via === 'switch' ? 'switch' : 'mode';
          enter(via, meta);
        } else if ((pausedBy === 'switch' || pausedBy === 'consent') && via !== 'switch') {
          // The owner chose privacy while a latch held it: the latches no longer decide when to resume.
          pausedBy = 'mode';
          hooks.audit('privacy.paused', { via, already: true, ...meta });
        }
        return { ok: true };
      }
      if (hooks.mode() === 'privacy') {
        if (switchEngaged) {
          return { ok: false, code: 'privacy_locked', message: '物理隐私开关处于暂停位置：请先解除开关，才能恢复监测' };
        }
        if (consentHeld) return { ok: false, code: 'consent_required', message: CONSENT_REQUIRED };
        resume(next, via, meta);
        return { ok: true };
      }
      hooks.applyMode(next);
      hooks.publish();
      return { ok: true };
    },
    handleSwitch,
    handleConsent,
    dispose() {
      unsubscribe?.();
      hooks.onDispose?.();
    },
  };
  // A switch already held at startup, or consent the plan still lacks after a restart, pauses before the first
  // viewer is welcomed.
  if (switchEngaged) handleSwitch(true);
  const held = hooks.consentMissing?.() ?? [];
  if (held.length > 0) handleConsent(held);
  return controller;
}
