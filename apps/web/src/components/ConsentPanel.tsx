// Informed consent ledger panel (F12-05, NFR-V3, F16-09): show which sensitive technologies the active plan
// needs and which still lack active consent, list every record with its state, and let the owner grant or
// revoke consent. All roles may read; only the owner may write.
import { useCallback, useEffect, useState } from 'react';
import type { ConsentStatusResponse } from '@hearth/protocol';
import { CONSENT_STATE_LABEL, buildGrantConsentInput, consentState, formatRecordTime } from '../lib/adminForm.ts';
import { useSession } from '../lib/session.tsx';
import { Card } from './Card.tsx';

export function ConsentPanel() {
  const session = useSession();
  const { consentStatus, grantConsent, revokeConsent, role } = session;
  const canEdit = role === 'owner';
  const [status, setStatus] = useState<ConsentStatusResponse | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [techText, setTechText] = useState('');
  const [grantedBy, setGrantedBy] = useState('');
  const [expiresAtText, setExpiresAtText] = useState('');
  const [note, setNote] = useState('');

  const refresh = useCallback(async (fillMissing: boolean): Promise<void> => {
    try {
      const next = await consentStatus();
      setStatus(next);
      setError(undefined);
      if (fillMissing) setTechText((current) => (current === '' ? next.missing.join(', ') : current));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '同意台账读取失败');
    }
  }, [consentStatus]);

  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  const submitGrant = async (): Promise<void> => {
    const checked = buildGrantConsentInput(
      { techIdsText: techText, grantedBy, expiresAtText, note },
      new Date().toISOString(),
    );
    if (!checked.ok) {
      setError(checked.error);
      setNotice(undefined);
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const record = await grantConsent(checked.input);
      setNotice(`已登记同意 ${record.id}（${record.techIds.join('、')}）`);
      setNote('');
      setExpiresAtText('');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登记同意失败');
    } finally {
      setBusy(false);
    }
  };

  const revokeRecord = async (id: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await revokeConsent(id);
      setNotice(`已撤销同意 ${id}`);
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '撤销同意失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="知情同意"
      action={<button type="button" onClick={() => void refresh(false)} disabled={busy}>刷新</button>}
    >
      {status === undefined ? (
        <p className="hint">{error ?? '正在读取同意台账……'}</p>
      ) : (
        <>
          {!canEdit && <p className="hint">只读：仅所有者可登记或撤销同意。</p>}
          <p className={status.missing.length > 0 ? 'hint bad' : 'hint'}>
            {status.required.length === 0
              ? '当前方案没有需要明示同意的敏感技术。'
              : status.missing.length > 0
                ? `当前方案需要同意的技术：${status.required.join('、')}；尚缺：${status.missing.join('、')}。`
                : `当前方案需要同意的技术：${status.required.join('、')}；均已有有效同意。`}
          </p>
          {/* The gate (D7): missing consent, whether never granted, revoked or expired, pauses monitoring until complete. */}
          {status.gated && (
            <p className="hint bad">
              方案所需的有效同意未齐备（未登记、被撤回或到期），监测已暂停；为上面尚缺的技术补齐同意后自动恢复。
            </p>
          )}
          {status.records.length === 0 ? (
            <p className="hint">还没有同意记录。</p>
          ) : (
            <ul className="deliveries admin-list">
              {status.records.map((record) => {
                const state = consentState(record, status.at);
                return (
                  <li key={record.id}>
                    <div>
                      <b>{record.id}</b> · {record.techIds.join('、')} · 由 {record.grantedBy} 于 {formatRecordTime(record.grantedAt)} 授予
                    </div>
                    <small className={state === 'active' ? 'hint' : 'bad'}>
                      状态：{CONSENT_STATE_LABEL[state]}
                      {record.expiresAt === undefined ? '' : ` · 至 ${formatRecordTime(record.expiresAt)}`}
                      {record.revokedAt === undefined
                        ? ''
                        : ` · 撤销于 ${formatRecordTime(record.revokedAt)}${record.revokedBy === undefined ? '' : `（${session.accountName(record.revokedBy)}）`}`}
                      {record.note === undefined ? '' : ` · ${record.note}`}
                    </small>
                    {canEdit && state === 'active' && (
                      <button type="button" disabled={busy} onClick={() => void revokeRecord(record.id)}>
                        撤销 {record.id}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {canEdit && (
            <div className="stack admin-grant">
              <input
                value={techText}
                onChange={(event) => setTechText(event.target.value)}
                placeholder="需要同意的技术（逗号分隔，如 microwave-doppler, rssi）"
                aria-label="同意的技术"
              />
              <input
                value={grantedBy}
                onChange={(event) => setGrantedBy(event.target.value)}
                placeholder="授予人（如 户主姓名）"
                aria-label="授予人"
              />
              <input
                value={expiresAtText}
                onChange={(event) => setExpiresAtText(event.target.value)}
                placeholder="到期时间（可选，如 2027-01-01T00:00 或 ISO）"
                aria-label="同意到期时间"
              />
              <input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="备注（可选）"
                aria-label="同意备注"
              />
              <button type="button" className="primary" disabled={busy} onClick={() => void submitGrant()}>
                登记同意
              </button>
            </div>
          )}
          {error !== undefined && <p className="hint bad">{error}</p>}
          {notice !== undefined && <p className="hint">{notice}</p>}
        </>
      )}
    </Card>
  );
}
