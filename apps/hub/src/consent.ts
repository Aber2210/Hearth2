// Consent ledger for the hub (F12-05, F16-09): append-only audit entries restore active/revoked consents.
import { TECHS, getTech } from '@hearth/catalog';
import {
  ConsentRecord, missingConsents, sensitiveTechIds, type Plan, type TechPrivacyProfile,
} from '@hearth/spec';
import type { Journal } from './journal.ts';
import type { PrivacyPauseController } from './privacyPause.ts';

export interface ConsentStore {
  list(): ConsentRecord[];
  grant(input: { techIds: string[]; grantedBy: string; expiresAt?: string; note?: string }): ConsentRecord;
  revoke(id: string, by: string): ConsentRecord | undefined;
  /** Merge records from a validated backup (existing ids kept); audit each added record so restart restores it. */
  restore(snapshot: readonly ConsentRecord[]): number;
  /** Sensors in this plan that require consent, and those still lacking an active record at `now`. */
  status(plan: Pick<Plan, 'placements'>): { required: string[]; missing: string[] };
}

export interface ConsentStoreOptions {
  /** ISO clock, injectable for tests. */
  now?: () => string;
}

const PROFILES: TechPrivacyProfile[] = TECHS.map((tech) => ({
  id: tech.id, intrusion: tech.privacy.intrusion, covertness: tech.privacy.covertness,
}));

export function createConsentStore(journal: Journal, options: ConsentStoreOptions = {}): ConsentStore {
  const now = options.now ?? (() => new Date().toISOString());
  const records = new Map<string, ConsentRecord>();
  let next = 1;

  const restore = (): void => {
    for (const line of journal.read('audit')) {
      if (line.kind === 'consent.granted') {
        const parsed = ConsentRecord.safeParse(line.data);
        if (parsed.success) {
          records.set(parsed.data.id, parsed.data);
          const n = Number(parsed.data.id.replace(/^c-/, ''));
          if (Number.isInteger(n) && n >= next) next = n + 1;
        }
      } else if (line.kind === 'consent.revoked') {
        const id = typeof line.data.id === 'string' ? line.data.id : '';
        const current = records.get(id);
        const at = typeof line.data.at === 'string' ? line.data.at : '';
        const by = typeof line.data.by === 'string' ? line.data.by : 'unknown';
        if (current && at !== '' && current.revokedAt === undefined) {
          records.set(id, { ...current, revokedAt: at, revokedBy: by });
        }
      }
    }
  };
  restore();

  return {
    list() {
      return [...records.values()].sort((a, b) => Date.parse(a.grantedAt) - Date.parse(b.grantedAt) || a.id.localeCompare(b.id));
    },
    grant(input) {
      const at = now();
      const techIds = [...new Set(input.techIds.map((id) => id.trim()).filter((id) => id.length > 0))].sort();
      if (techIds.length === 0) throw new Error('至少需要一个传感器技术');
      for (const techId of techIds) {
        if (!getTech(techId)) throw new Error(`未知技术 ${techId}`);
      }
      const grantedBy = input.grantedBy.trim();
      if (grantedBy.length === 0) throw new Error('需要记录授予人');
      if (input.expiresAt !== undefined) {
        const expires = Date.parse(input.expiresAt);
        if (!Number.isFinite(expires)) throw new Error('到期时间必须是有效的 ISO 时间');
        if (expires <= Date.parse(at)) throw new Error('到期时间必须晚于授予时间');
      }
      const record = ConsentRecord.parse({
        id: `c-${next++}`,
        techIds,
        grantedBy,
        grantedAt: at,
        ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
        ...(input.note === undefined || input.note.trim() === '' ? {} : { note: input.note.trim() }),
      });
      journal.audit('consent.granted', record as unknown as Record<string, unknown>);
      records.set(record.id, record);
      return record;
    },
    revoke(id, by) {
      const current = records.get(id);
      if (!current) return undefined;
      if (current.revokedAt !== undefined) return current;
      const actor = by.trim() || 'unknown';
      const at = now();
      const nextRecord: ConsentRecord = { ...current, revokedAt: at, revokedBy: actor };
      journal.audit('consent.revoked', { id, by: actor, at });
      records.set(id, nextRecord);
      return nextRecord;
    },
    restore(snapshot) {
      // Validate the whole batch before mutating so a bad record cannot leave a partial restore.
      const parsed = snapshot.map((record) => ConsentRecord.parse(record));
      let added = 0;
      for (const record of parsed) {
        if (records.has(record.id)) continue;
        records.set(record.id, record);
        const n = Number(record.id.replace(/^c-/, ''));
        if (Number.isInteger(n) && n >= next) next = n + 1;
        journal.audit('consent.granted', record as unknown as Record<string, unknown>);
        added += 1;
      }
      return added;
    },
    status(plan) {
      const required = sensitiveTechIds(plan.placements, PROFILES);
      return { required, missing: missingConsents(plan.placements, PROFILES, [...records.values()], now()) };
    },
  };
}

export interface ConsentGateOptions {
  /** The running plan, read live. */
  plan(): Pick<Plan, 'placements'>;
  /** The privacy pause controller; absent until the hub has built it (the controller pulls the latch on start). */
  privacy(): PrivacyPauseController | undefined;
  /** How often expiry is re-checked when nothing was written (0 disables); default once a minute. */
  checkEveryMs?: number;
}

export interface GatedConsentStore extends ConsentStore {
  /** True while any required consent is missing (never granted, revoked or expired): monitoring pauses until complete. */
  readonly gateClosed: boolean;
  /** Required technologies that lack consent while the gate is closed (empty while it is open). */
  gateMissing(): string[];
  /** Re-evaluate now. */
  refresh(): void;
  /** Stop the expiry check; the hub calls it when it closes. */
  stop(): void;
}

/**
 * F12-05 / F16-09 (D7, ADR-035): level-triggered consent gate. Whenever any required consent is missing
 * (never granted, revoked or expired) the gate is closed and monitoring pauses (consent_required on resume);
 * once every required technology has active consent the gate opens and latch-paused monitoring resumes.
 */
export function withConsentGate(store: ConsentStore, journal: Journal, options: ConsentGateOptions): GatedConsentStore {
  let closed = false;
  for (const line of journal.read('audit')) {
    if (line.kind === 'consent.gate_closed') closed = true;
    else if (line.kind === 'consent.gate_opened') closed = false;
  }
  /** Level-triggered latch bookkeeping: safe before the privacy module exists. */
  const reconcile = (): void => {
    const status = store.status(options.plan());
    const shouldClose = status.missing.length > 0;
    if (!closed && shouldClose) {
      closed = true;
      journal.audit('consent.gate_closed', { techIds: status.missing });
    } else if (closed && !shouldClose) {
      closed = false;
      journal.audit('consent.gate_opened', { techIds: status.required });
    }
  };
  const evaluate = (): void => {
    reconcile();
    options.privacy()?.handleConsent(closed ? store.status(options.plan()).missing : []);
  };

  const everyMs = options.checkEveryMs ?? 60_000;
  let timer: ReturnType<typeof setInterval> | undefined;
  if (everyMs > 0) {
    timer = setInterval(evaluate, everyMs);
    timer.unref?.();
  }
  reconcile();

  return {
    ...store,
    grant(input) {
      const record = store.grant(input);
      evaluate();
      return record;
    },
    revoke(id, by) {
      const record = store.revoke(id, by);
      evaluate();
      return record;
    },
    restore(snapshot) {
      const added = store.restore(snapshot);
      evaluate();
      return added;
    },
    get gateClosed() {
      return closed;
    },
    gateMissing: () => (closed ? store.status(options.plan()).missing : []),
    refresh: evaluate,
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}
