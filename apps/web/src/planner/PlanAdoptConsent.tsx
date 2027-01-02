// In-panel consent confirmation for offline plan adoption (D8 / ADR-035, replaces browser window.confirm),
// plus the local consent ledger list with revoke support (persisted in browser localStorage).
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Plan, Scene } from '@hearth/spec';
import { useSession } from '../lib/session.tsx';
import { sensitiveTechsOf } from '../lib/planConsent.ts';
import {
  LOCAL_PLAN_CONSENT_EVENT, defaultConsentStorage, readLocalPlanConsents, revokeLocalPlanConsent,
  type LocalPlanConsentRecord,
} from '../lib/localPlanConsent.ts';

interface PendingAdopt {
  scene: Scene;
  plan: Plan;
  onDone: () => void;
}

/**
 * Returns `requestAdopt(scene, plan, onDone)` and `panel` (render once on the planner page).
 * Plans without sensitive sensors adopt immediately; plans needing consent show an in-page panel with
 * explicit confirm and cancel buttons — never a browser confirm() dialog.
 */
export function usePlanAdopt(): {
  requestAdopt: (scene: Scene, plan: Plan, onDone: () => void) => void;
  panel: ReactNode;
  pendingPlanConsent: boolean;
} {
  const session = useSession();
  const [pending, setPending] = useState<PendingAdopt | null>(null);

  const requestAdopt = (scene: Scene, plan: Plan, onDone: () => void): void => {
    if (sensitiveTechsOf(plan).length === 0) {
      void session.adoptPlan(scene, plan, true).then((ok) => { if (ok) onDone(); });
      return;
    }
    setPending({ scene, plan, onDone });
  };

  const panel = pending === null ? null : (
    <section
      className="card plan-adopt-consent"
      role="group"
      aria-label="采用方案知情同意确认"
      style={{ marginTop: 8, padding: 10, border: '1px solid currentColor' }}
    >
      <p><b>采用前请确认知情同意</b></p>
      <p>
        {`本方案用到需要知情同意的传感器：${sensitiveTechsOf(pending.plan).map((tech) => `${tech.name}（侵入 ${tech.intrusion} / 隐蔽 ${tech.covertness}）`).join('、')}。`}
      </p>
      <p className="hint">
        请确认已向被监护者说明并取得同意后再采用；确认后会把本次同意写入本浏览器本地同意台账（localStorage），可在下方「本地采用同意记录」查看或撤销。
      </p>
      <div className="row" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
        <button
          type="button"
          className="primary"
          onClick={() => {
            const target = pending;
            void session.adoptPlan(target.scene, target.plan, true).then((ok) => {
              if (ok) {
                setPending(null);
                target.onDone();
              }
            });
          }}
        >
          确认已获同意并采用
        </button>
        <button type="button" onClick={() => setPending(null)}>取消采用</button>
      </div>
    </section>
  );

  return { requestAdopt, panel, pendingPlanConsent: pending !== null };
}

/** Local consent ledger records written by confirmed offline adoptions; each active entry can be revoked. */
export function OfflinePlanConsentLedger() {
  const [records, setRecords] = useState<LocalPlanConsentRecord[]>(() => readLocalPlanConsents(defaultConsentStorage()));
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const reload = useCallback(() => {
    setRecords(readLocalPlanConsents(defaultConsentStorage()));
  }, []);

  useEffect(() => {
    reload();
    if (typeof window === 'undefined') return undefined;
    window.addEventListener(LOCAL_PLAN_CONSENT_EVENT, reload);
    window.addEventListener('storage', reload);
    return () => {
      window.removeEventListener(LOCAL_PLAN_CONSENT_EVENT, reload);
      window.removeEventListener('storage', reload);
    };
  }, [reload]);

  const revoke = (id: string): void => {
    const updated = revokeLocalPlanConsent(defaultConsentStorage(), id, new Date().toISOString());
    reload();
    setNotice(updated !== undefined ? `已撤销本地同意记录 ${id}（再次采用敏感方案需重新确认）` : `未找到本地同意记录 ${id}`);
  };

  return (
    <details className="box offline-plan-consent-ledger" style={{ marginTop: 8 }}>
      <summary>{`本地采用同意记录（${records.length} 条）`}</summary>
      <p className="hint">本机演示采用含敏感传感器的方案前确认知情同意后写入此台账（仅保存在本浏览器 localStorage，不上传）。</p>
      {records.length === 0 ? (
        <p className="hint">还没有本地采用同意记录。</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {[...records].reverse().map((record) => (
            <li key={record.id} style={{ margin: '4px 0' }}>
              <div>
                <b>{record.id}</b> · {record.planSummary} · 技术：{record.techIds.join('、')} · {record.grantedAt}
              </div>
              <small className={record.revokedAt === undefined ? 'hint' : 'bad'}>
                {record.revokedAt === undefined ? '状态：有效' : `状态：已撤销（${record.revokedAt}）`}
              </small>
              {record.revokedAt === undefined && (
                <div>
                  <button type="button" aria-label={`撤销本地同意 ${record.id}`} onClick={() => revoke(record.id)}>
                    {`撤销本地同意 ${record.id}`}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {notice !== undefined && <p className="hint">{notice}</p>}
    </details>
  );
}
