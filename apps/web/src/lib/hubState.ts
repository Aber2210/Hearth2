// State updates for one hub message (F8-01, F9-05): shared by the session hook so the hook stays within size limits.

import type {
  AlertRecord, DrillSummary, HubMessage, Role, Snapshot,
} from '@hearth/protocol';
import type { PersonView } from '@hearth/sim';
import type { Plan, Scene } from '@hearth/spec';

const AUTH_REFUSALS: ReadonlySet<string> = new Set([
  'unauthorized', 'version_mismatch', 'totp_required', 'totp_invalid', 'revoked', 'locked', 'hello_timeout',
]);

export interface HubState {
  link: 'connecting' | 'online' | 'offline';
  role: Role | undefined;
  scene: Scene | null;
  plan: Plan | null;
  snapshot: Snapshot | null;
  alerts: AlertRecord[];
  drills: DrillSummary[];
  people: PersonView[];
  refusal: string | undefined;
  notice: string | undefined;
  /** Session token from welcome for TOTP accounts (F12-03); kept in memory only. */
  session: string | undefined;
  home: { stop(): void } | undefined;
  ledger: unknown;
}

const upsert = (alerts: AlertRecord[], record: AlertRecord): AlertRecord[] =>
  alerts.some((a) => a.id === record.id) ? alerts.map((a) => (a.id === record.id ? record : a)) : [record, ...alerts];

export function applyHubMessage(state: HubState, message: HubMessage): void {
  switch (message.type) {
    case 'welcome':
      state.link = 'online';
      state.role = message.role;
      state.scene = message.scene;
      state.plan = message.plan;
      state.alerts = message.alerts;
      state.drills = message.drills;
      state.snapshot = message.snapshot;
      state.refusal = undefined;
      state.session = message.session;
      state.home?.stop();
      state.home = undefined;
      state.ledger = undefined;
      state.people = [];
      break;
    case 'state':
      state.snapshot = message.snapshot;
      break;
    case 'alerts':
      state.alerts = message.alerts;
      break;
    case 'alert':
      state.alerts = upsert(state.alerts, message.alert);
      break;
    case 'error':
      state.notice = message.message;
      if (AUTH_REFUSALS.has(message.code)) state.refusal = message.message;
      break;
    default:
      break;
  }
}
