// Notification policy and delivery panel (F7-02, F7-03, F7-05): read the effective routing/escalation/quiet-hours
// policy and recent delivery attempts, let the owner edit channels and quiet hours quickly or the full policy as
// JSON, and trigger an escalation check. Deliveries refresh every 5 s without overwriting policy edits.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  NotifyPolicySchema, type NotifyChannelKind, type NotifyDeadLetterView, type NotifyDelivery, type NotifyDeliveryOutcome,
  type NotifyPolicyHistoryEntry, type NotifyWebhookKeyHistoryEntry, type NotifyWebhookKeyInfo,
  type NotifyPolicy, type ReplayFrame,
} from '@hearth/protocol';
import { useSession } from '../lib/session.tsx';
import {
  channelKindUnavailable, describeEscalation, pageWindow, parseHostList, parsePolicyJson, withQuietHours, withWebhookAllowedHosts,
} from '../lib/notifyForm.ts';
import { shownDeliveries, shownPolicy } from '../lib/replay.ts';
import { Card } from './Card.tsx';
import { KIND_LABEL, NotifyChannelRow, SEVERITY_LABEL } from './NotifyChannelRow.tsx';

const OUTCOME_LABEL: Record<NotifyDeliveryOutcome, string> = { delivered: '已发送', failed: '失败', suppressed: '已抑制' };
const REASON_LABEL: Record<string, string> = { drill: '演练不外发', quiet_hours: '免打扰' };

export function NotifyPanel({ replay = null }: { replay?: ReplayFrame | null } = {}) {
  const session = useSession();
  const {
    notifyState, updateNotifyPolicy, checkNotifyEscalations, deadLetters, replayDeadLetter, removeDeadLetter, policyHistory, webhookKeyInfo,
    rotateWebhookKey, webhookKeyHistory, role,
  } = session;
  const canEdit = role === 'owner';
  const replaying = replay !== null;
  const editable = canEdit && !replaying;
  const [livePolicy, setLivePolicy] = useState<NotifyPolicy | undefined>(undefined);
  const [deliveries, setDeliveries] = useState<NotifyDelivery[]>([]);
  const [availableKinds, setAvailableKinds] = useState<NotifyChannelKind[] | undefined>(undefined);
  const [deadLetterList, setDeadLetterList] = useState<NotifyDeadLetterView[]>([]);
  const [deadPage, setDeadPage] = useState(0);
  const [policyLog, setPolicyLog] = useState<NotifyPolicyHistoryEntry[]>([]);
  const [keyInfo, setKeyInfo] = useState<NotifyWebhookKeyInfo | undefined>(undefined);
  const [keyLog, setKeyLog] = useState<NotifyWebhookKeyHistoryEntry[]>([]);
  const [keySecret, setKeySecret] = useState('');
  const [keyIdInput, setKeyIdInput] = useState('');
  const policy = shownPolicy(replay, livePolicy);
  const shown = shownDeliveries(replay, deliveries);
  const [jsonText, setJsonText] = useState('');
  const [hostsText, setHostsText] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const historyShown = (replaying && replay !== null ? policyLog.filter((entry) => entry.at <= replay.at) : policyLog)
    .slice(-5).reverse();
  const deadSorted = [...deadLetterList].reverse();
  const deadWindow = pageWindow(deadSorted.length, deadPage, 10);
  const editVersion = useRef(0), refreshTicket = useRef(0);
  const editPolicy = (next: NotifyPolicy): void => {
    editVersion.current += 1;
    setLivePolicy(next);
  };

  const refresh = useCallback(async (full: boolean): Promise<void> => {
    const version = editVersion.current;
    const ticket = full ? ++refreshTicket.current : refreshTicket.current;
    try {
      const [state, dead, history, key, keyHistory] = await Promise.all([
        notifyState(), deadLetters(), policyHistory(), webhookKeyInfo(), webhookKeyHistory(),
      ]);
      if (full) {
        if (refreshTicket.current !== ticket) return;
        if (editVersion.current === version) {
          setLivePolicy(state.policy);
          setJsonText(JSON.stringify(state.policy, null, 2));
          setHostsText(state.policy.webhookAllowedHosts.join(', '));
        }
        setError(undefined);
      }
      setDeliveries(state.deliveries);
      setAvailableKinds(state.availableChannels);
      setDeadLetterList(dead);
      setPolicyLog(history);
      setKeyInfo(key);
      setKeyLog(keyHistory);
    } catch (cause) {
      if (full && refreshTicket.current === ticket) setError(cause instanceof Error ? cause.message : '通知状态读取失败');
    }
  }, [notifyState, deadLetters, policyHistory, webhookKeyInfo, webhookKeyHistory]);

  useEffect(() => {
    if (!replaying) void refresh(true);
    const timer = window.setInterval(() => {
      void refresh(false);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refresh, replaying]);

  const persist = async (next: NotifyPolicy): Promise<void> => {
    const checked = NotifyPolicySchema.safeParse(next);
    if (!checked.success) {
      setError(checked.error.issues[0]?.message ?? '通知策略不合法');
      setNotice(undefined);
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const saved = await updateNotifyPolicy(checked.data);
      editVersion.current += 1;
      setLivePolicy(saved);
      setJsonText(JSON.stringify(saved, null, 2));
      setHostsText(saved.webhookAllowedHosts.join(', '));
      setNotice('通知策略已保存');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存通知策略失败');
    } finally {
      setBusy(false);
    }
  };

  const rotateKey = async (): Promise<void> => {
    if (keySecret.trim() === '') {
      setError('Webhook 签名密钥不能为空');
      setNotice(undefined);
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const keyId = keyIdInput.trim();
      const rotated = await rotateWebhookKey(keySecret, keyId === '' ? undefined : keyId);
      setKeyInfo({
        configured: true,
        ...(rotated.keyId === undefined ? {} : { keyId: rotated.keyId }),
        rotatedAt: rotated.rotatedAt,
        ...(rotated.previousConfigured === undefined ? {} : { previousConfigured: rotated.previousConfigured }),
        ...(rotated.previousKeyId === undefined ? {} : { previousKeyId: rotated.previousKeyId }),
      });
      setKeySecret('');
      setKeyIdInput('');
      setNotice(`Webhook 签名密钥已轮换${rotated.keyId === undefined ? '' : `（标识 ${rotated.keyId}）`}`);
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Webhook 密钥轮换失败');
    } finally {
      setBusy(false);
    }
  };

  const removeDeadLetterEntry = async (id: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await removeDeadLetter(id);
      setNotice('死信已删除');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除死信失败');
    } finally {
      setBusy(false);
    }
  };

  const replayDeadLetterEntry = async (id: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const delivered = await replayDeadLetter(id);
      setNotice(delivered ? '死信已重放并送达' : '死信重放仍失败，已重新进入死信队列');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '死信重放失败');
    } finally {
      setBusy(false);
    }
  };

  const check = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const fired = await checkNotifyEscalations();
      setNotice(fired > 0 ? `已触发 ${fired} 级升级通知` : '没有到期的升级');
      await refresh(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '检查升级失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="通知与升级"
      action={<button type="button" onClick={() => void refresh(true)} disabled={busy}>刷新</button>}
    >
      {policy === undefined ? (
        <p className="hint">{replaying ? '该回放帧没有通知策略快照（旧帧或未记录）。' : (error ?? '正在读取通知策略……')}</p>
      ) : (
        <>
          {replaying && <p className="hint">回放中：以下为回放帧之前的通知策略与投递记录快照（只读）；如需修改策略或检查升级，请先回到实时。</p>}
          {!canEdit && !replaying && <p className="hint">只读：仅所有者可修改通知策略或立即检查升级。</p>}
          <ul className="notify-channels">
            {policy.channels.map((channel, index) => (
              <NotifyChannelRow
                key={channel.id} channel={channel} index={index} policy={policy} editable={editable} busy={busy}
                unavailable={channelKindUnavailable(availableKinds, channel.kind)} onEdit={editPolicy}
              />
            ))}
          </ul>
          <div className="row wrap notify-quiet">
            <label>
              <input
                type="checkbox"
                checked={policy.quietHours.enabled}
                disabled={!editable || busy}
                onChange={(event) => editPolicy(withQuietHours(policy, { enabled: event.target.checked }))}
              />
              免打扰（紧急不受限）
            </label>
            <input
              className="time"
              value={policy.quietHours.start}
              disabled={!editable || busy}
              onChange={(event) => editPolicy(withQuietHours(policy, { start: event.target.value }))}
              aria-label="免打扰开始"
              placeholder="22:00"
            />
            <span>至</span>
            <input
              className="time"
              value={policy.quietHours.end}
              disabled={!editable || busy}
              onChange={(event) => editPolicy(withQuietHours(policy, { end: event.target.value }))}
              aria-label="免打扰结束"
              placeholder="07:00"
            />
            <input
              className="offset"
              type="number"
              value={policy.quietHours.utcOffsetMinutes}
              disabled={!editable || busy}
              onChange={(event) => editPolicy(withQuietHours(policy, { utcOffsetMinutes: Number(event.target.value) || 0 }))}
              aria-label="UTC 偏移分钟"
            />
            <span className="hint">UTC 偏移（分钟）</span>
          </div>
          <div className="row wrap notify-hosts">
            <label>
              Webhook 允许主机
              <input
                value={replaying ? policy.webhookAllowedHosts.join(', ') : hostsText}
                disabled={!editable || busy}
                placeholder="留空不限，如 hooks.example.com, *.example.com"
                aria-label="Webhook 允许主机"
                onChange={(event) => {
                  setHostsText(event.target.value);
                  editPolicy(withWebhookAllowedHosts(policy, parseHostList(event.target.value)));
                }}
              />
            </label>
            <span className="hint">逗号分隔，精确主机或 *.domain；留空表示不限</span>
          </div>
          <p className="hint">升级链：{describeEscalation(policy)}（在高级 JSON 中可修改联系人和升级链）</p>
          <details className="remote">
            <summary>策略修改历史（{historyShown.length} 条）</summary>
            {historyShown.length === 0 ? (
              <p className="hint">{replaying ? '回放帧之前没有策略修改记录。' : '还没有策略修改记录。'}</p>
            ) : (
              <ul className="deliveries">
                {historyShown.map((entry, index) => (
                  <li key={`${entry.at}-${index}`}>
                    {entry.at.slice(11, 19)} · 启用渠道：{entry.policy.channels.filter((c) => c.enabled).map((c) => c.id).join('、') || '无'}
                    {' '}· 免打扰{entry.policy.quietHours.enabled ? '开' : '关'} · Webhook 白名单 {entry.policy.webhookAllowedHosts.length > 0 ? entry.policy.webhookAllowedHosts.join(', ') : '不限'}
                  </li>
                ))}
              </ul>
            )}
          </details>
          {editable && (
            <div className="row wrap">
              <button type="button" className="primary" disabled={busy} onClick={() => void persist(policy)}>
                保存通知策略
              </button>
              <button type="button" disabled={busy} onClick={() => void check()}>立即检查升级</button>
            </div>
          )}
          {!replaying && (
            <div className="stack notify-webhook-key">
              <p className="hint">
                Webhook 签名密钥：{keyInfo?.configured === true
                  ? `已配置${keyInfo.keyId === undefined ? '' : `（标识 ${keyInfo.keyId}）`}${keyInfo.rotatedAt === undefined ? '' : `，轮换于 ${keyInfo.rotatedAt}`}${keyInfo.previousConfigured === true ? `，过渡期双签中${keyInfo.previousKeyId === undefined ? '' : `（旧标识 ${keyInfo.previousKeyId}）`}` : ''}`
                  : (keyInfo === undefined ? '读取中……' : '未配置')}
              </p>
              {editable && (
                <div className="row wrap">
                  <input
                    type="password"
                    value={keySecret}
                    disabled={busy}
                    placeholder="新的签名密钥（不显示）"
                    aria-label="新的 Webhook 签名密钥"
                    autoComplete="off"
                    onChange={(event) => setKeySecret(event.target.value)}
                  />
                  <input
                    value={keyIdInput}
                    disabled={busy}
                    placeholder="密钥标识（可选，如 k-2026-12）"
                    aria-label="Webhook 密钥标识"
                    onChange={(event) => setKeyIdInput(event.target.value)}
                  />
                  <button type="button" disabled={busy} onClick={() => void rotateKey()}>
                    轮换 Webhook 密钥
                  </button>
                </div>
              )}
              <details className="remote">
                <summary>密钥轮换历史（{keyLog.length} 条）</summary>
                {keyLog.length === 0 ? (
                  <p className="hint">还没有密钥轮换记录。</p>
                ) : (
                  <ul className="deliveries">
                    {[...keyLog].slice(-5).reverse().map((entry, index) => (
                      <li key={`${entry.at}-${index}`}>
                        {entry.rotatedAt} · 标识：{entry.keyId ?? '未命名'}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </div>
          )}
          {editable && (
            <details
              className="remote"
              onToggle={(event) => {
                if (event.currentTarget.open) setJsonText(JSON.stringify(policy, null, 2));
              }}
            >
              <summary>高级：完整策略 JSON（联系人/升级链/渠道）</summary>
              <textarea
                className="notify-json"
                value={jsonText}
                onChange={(event) => {
                  editVersion.current += 1;
                  setJsonText(event.target.value);
                }}
                aria-label="通知策略 JSON"
                spellCheck={false}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const parsed = parsePolicyJson(jsonText);
                  if (!parsed.ok) {
                    setError(parsed.error);
                    setNotice(undefined);
                    return;
                  }
                  void persist(parsed.policy);
                }}
              >
                按 JSON 保存
              </button>
            </details>
          )}
          {!replaying && error !== undefined && <p className="hint bad">{error}</p>}
          {!replaying && notice !== undefined && <p className="hint">{notice}</p>}
        </>
      )}
      <h3>最近投递</h3>
      {replaying && <p className="hint">回放中：以下为回放帧之前的通知投递记录（只读）。</p>}
      {shown.length === 0 ? (
        <p className="hint">{replaying ? '回放时刻之前没有通知投递记录。' : '还没有通知投递记录。'}</p>
      ) : (
        <ul className="deliveries">
          {shown.slice(-20).reverse().map((item, index) => (
            <li key={`${item.at}-${item.alertId}-${item.channelId}-${item.escalation}-${index}`}>
              <div>
                <span className={`sev sev-${item.severity}`}>{SEVERITY_LABEL[item.severity]}</span>{' '}
                {item.at.slice(11, 19)} · {item.type} · {item.channelId}（{KIND_LABEL[item.kind]}）
                {item.escalation > 0 ? ` · 升级 ${item.escalation}${item.contactId ? ` → ${item.contactId}` : ''}` : ''}
                {item.attempt !== undefined && item.attempt > 1 ? ` · 第 ${item.attempt} 次尝试` : ''}
              </div>
              <small className={item.outcome === 'failed' ? 'bad' : 'hint'}>
                {OUTCOME_LABEL[item.outcome]}
                {item.reason !== undefined ? `（${REASON_LABEL[item.reason] ?? item.reason}）` : ''}
                {item.detail !== undefined ? `：${item.detail}` : ''}
                {item.responseStatus !== undefined ? ` · HTTP ${item.responseStatus}` : ''}
                {item.responseBody !== undefined ? ` · 回执：${item.responseBody}` : ''}
              </small>
            </li>
          ))}
        </ul>
      )}
      {!replaying && (
        <>
          <h3>死信（人工重放）</h3>
          {deadLetterList.length === 0 ? (
            <p className="hint">没有死信。</p>
          ) : (
            <>
              <div className="row wrap">
                <button
                  type="button"
                  disabled={busy || deadWindow.page === 0}
                  aria-label="上一页死信"
                  onClick={() => setDeadPage(deadWindow.page - 1)}
                >
                  上一页
                </button>
                <span className="hint">第 {deadWindow.page + 1} / {deadWindow.pages} 页（共 {deadLetterList.length} 条，每页 10 条）</span>
                <button
                  type="button"
                  disabled={busy || deadWindow.page >= deadWindow.pages - 1}
                  aria-label="下一页死信"
                  onClick={() => setDeadPage(deadWindow.page + 1)}
                >
                  下一页
                </button>
              </div>
              <ul className="deliveries">
                {deadSorted.slice(deadWindow.start, deadWindow.end).map((item) => (
                <li key={item.id}>
                  <div>
                    <span className={`sev sev-${item.severity}`}>{SEVERITY_LABEL[item.severity]}</span>{' '}
                    {item.deadLetteredAt.slice(11, 19)} · {item.type} · {item.channelId}（{KIND_LABEL[item.kind]}）
                    {item.attempts > 1 ? ` · 共 ${item.attempts} 次尝试` : ''}
                    {item.replayCount > 0 ? ` · 已重放 ${item.replayCount} 次` : ''}
                    {item.replayCount >= item.maxReplays ? ` · 已达重放上限（${item.maxReplays} 次）` : ''}
                  </div>
                  <small className="bad">
                    {OUTCOME_LABEL[item.outcome]}
                    {item.responseStatus !== undefined ? ` · HTTP ${item.responseStatus}` : ''}
                    {item.responseBody !== undefined ? ` · 回执：${item.responseBody}` : ''}
                    {item.detail !== undefined ? `：${item.detail}` : ''}
                  </small>
                  {canEdit && (
                    <div className="row wrap">
                      <button
                        type="button"
                        disabled={busy || item.replayCount >= item.maxReplays}
                        aria-label={`重放死信 ${item.id}`}
                        onClick={() => void replayDeadLetterEntry(item.id)}
                      >
                        重放
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`删除死信 ${item.id}`}
                        onClick={() => void removeDeadLetterEntry(item.id)}
                      >
                        删除
                      </button>
                    </div>
                  )}
                </li>
              ))}
              </ul>
            </>
          )}
        </>
      )}
    </Card>
  );
}