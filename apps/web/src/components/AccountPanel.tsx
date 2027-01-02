// Owner account management (F12-03, NFR-S3): list accounts, create them online, edit name/role, rotate tokens
// and TOTP secrets, and revoke access. Mounted only for the owner role; every call goes through hubApi so it works
// over direct HTTP and the encrypted relay tunnel alike. Generated tokens/secrets are shown once and kept only in state.
import { useCallback, useEffect, useState } from 'react';
import type { AccountSummary, Role } from '@hearth/protocol';
import { ROLE_LABEL, buildAccountCreateInput, formatRecordTime } from '../lib/adminForm.ts';
import { useSession } from '../lib/session.tsx';
import { Card } from './Card.tsx';

const ROLES: readonly Role[] = ['owner', 'caregiver', 'guest'];

interface OneTimeSecret {
  label: string;
  token?: string;
  totpSecret?: string;
}

function AccountRow({
  account, onRefresh, onNotice, onError, onSecret,
}: {
  account: AccountSummary;
  onRefresh: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onSecret: (secret: OneTimeSecret) => void;
}) {
  const session = useSession();
  const { updateAccount, rotateAccountToken, setAccountTotp, revokeAccount } = session;
  const [name, setName] = useState(account.name ?? '');
  const [role, setRole] = useState<Role>(account.role);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, failure: string): Promise<void> => {
    setBusy(true);
    try {
      await action();
      await onRefresh();
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : failure);
    } finally {
      setBusy(false);
    }
  };

  const save = (): Promise<void> => run(async () => {
    const trimmed = name.trim();
    await updateAccount(account.id, { name: trimmed === '' ? null : trimmed, role });
    onNotice(`已更新账号 ${account.id}`);
  }, '更新账号失败');

  const rotateToken = (): Promise<void> => run(async () => {
    const result = await rotateAccountToken(account.id);
    onSecret({ label: `账号 ${account.id} 的新配对令牌（只显示一次）`, token: result.token });
    onNotice(`已轮换账号 ${account.id} 的令牌，旧令牌与旧会话已失效`);
  }, '轮换令牌失败');

  const handleTotp = (action: 'enable' | 'rotate' | 'disable'): Promise<void> => run(async () => {
    const result = await setAccountTotp(account.id, action);
    if (result.totpSecret !== undefined) {
      onSecret({ label: `账号 ${account.id} 的动态验证码密钥（只显示一次）`, totpSecret: result.totpSecret });
    }
    onNotice(action === 'enable'
      ? `已为 ${account.id} 启用动态验证码`
      : action === 'rotate'
        ? `已重新生成 ${account.id} 的动态验证码密钥`
        : `已关闭 ${account.id} 的动态验证码`);
  }, '动态验证码操作失败');

  const revoke = (): Promise<void> => run(async () => {
    const updated = await revokeAccount(account.id);
    onNotice(updated?.revoked
      ? `已吊销账号 ${updated.id}，其令牌立即失效`
      : `已吊销账号 ${account.id}`);
  }, '吊销账号失败');

  return (
    <li>
      <div>
        <b>{account.name ?? account.id}</b> · {account.id} · {ROLE_LABEL[account.role]}
        {account.totpRequired ? ' · 动态验证码' : ''}
      </div>
      <small className={account.revoked ? 'bad' : 'hint'}>
        {account.revoked
          ? `已吊销${account.revokedAt === undefined ? '' : ` · ${formatRecordTime(account.revokedAt)}`}${account.revokedBy === undefined ? '' : ` · ${session.accountName(account.revokedBy)}`}`
          : '有效'}
      </small>
      {!account.revoked && (
        <details className="remote">
          <summary>管理 {account.id}</summary>
          <div className="stack admin-grant">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="账号名称"
              aria-label={`${account.id} 账号名称`}
              disabled={busy}
            />
            <select
              value={role}
              aria-label={`${account.id} 角色`}
              disabled={busy}
              onChange={(event) => setRole(event.target.value as Role)}
            >
              {ROLES.map((candidate) => (
                <option key={candidate} value={candidate}>{ROLE_LABEL[candidate]}</option>
              ))}
            </select>
            <div className="row wrap">
              <button type="button" disabled={busy} onClick={() => void save()}>保存 {account.id}</button>
              <button type="button" disabled={busy} onClick={() => void rotateToken()}>轮换令牌 {account.id}</button>
            </div>
            <div className="row wrap">
              {account.totpRequired ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void handleTotp('rotate')}>重生成动态密钥 {account.id}</button>
                  <button type="button" disabled={busy} onClick={() => void handleTotp('disable')}>关闭动态验证码 {account.id}</button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={() => void handleTotp('enable')}>启用动态验证码 {account.id}</button>
              )}
            </div>
            <button type="button" disabled={busy} onClick={() => void revoke()}>吊销 {account.id}</button>
            <small className="hint">凭证变更会使该账号现有会话失效并断开其活动连接；审计只记录操作，不记录令牌或密钥。</small>
          </div>
        </details>
      )}
    </li>
  );
}

export function AccountPanel() {
  const session = useSession();
  const { accounts: loadAccounts, createAccount } = session;
  const [accounts, setAccounts] = useState<AccountSummary[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [oneTime, setOneTime] = useState<OneTimeSecret | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<Role>('caregiver');
  const [newTotp, setNewTotp] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setAccounts(await loadAccounts());
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '账号列表读取失败');
    }
  }, [loadAccounts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearMessages = (): void => {
    setError(undefined);
    setNotice(undefined);
  };

  const create = async (): Promise<void> => {
    const checked = buildAccountCreateInput({ id: newId, name: newName, role: newRole, totpEnabled: newTotp });
    if (!checked.ok) {
      setError(checked.error);
      setNotice(undefined);
      return;
    }
    setBusy(true);
    clearMessages();
    try {
      const result = await createAccount(checked.input);
      setOneTime({
        label: `新账号 ${result.account.id} 的凭据（只显示一次，请立即保存）`,
        token: result.token,
        ...(result.totpSecret === undefined ? {} : { totpSecret: result.totpSecret }),
      });
      setNotice(`已创建账号 ${result.account.id}`);
      setNewId('');
      setNewName('');
      setNewRole('caregiver');
      setNewTotp(false);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建账号失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="账号与访问"
      action={<button type="button" onClick={() => void refresh()} disabled={busy}>刷新</button>}
    >
      {accounts === undefined ? (
        <p className="hint">{error ?? '正在读取账号……'}</p>
      ) : (
        <>
          {oneTime !== undefined && (
            <div className="secret-box" role="status">
              <b>{oneTime.label}</b>
              {oneTime.token !== undefined && (
                <div>配对令牌：<code aria-label="一次性配对令牌">{oneTime.token}</code></div>
              )}
              {oneTime.totpSecret !== undefined && (
                <div>动态验证码密钥（Base32）：<code aria-label="一次性动态密钥">{oneTime.totpSecret}</code></div>
              )}
              <p className="hint">关闭或刷新页面后无法再次查看；请立即保存到安全位置。</p>
              <button type="button" onClick={() => setOneTime(undefined)}>我已保存</button>
            </div>
          )}
          {accounts.length === 0 ? (
            <p className="hint">未配置多账号（当前使用共享配对令牌）。</p>
          ) : (
            <>
              <details className="remote">
                <summary>新建账号</summary>
                <div className="stack admin-grant">
                  <input value={newId} onChange={(event) => setNewId(event.target.value)} placeholder="账号 id（如 nurse）" aria-label="新账号 id" disabled={busy} />
                  <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="显示名称（可选）" aria-label="新账号名称" disabled={busy} />
                  <select value={newRole} aria-label="新账号角色" disabled={busy} onChange={(event) => setNewRole(event.target.value as Role)}>
                    {ROLES.map((candidate) => (
                      <option key={candidate} value={candidate}>{ROLE_LABEL[candidate]}</option>
                    ))}
                  </select>
                  <label>
                    <input type="checkbox" checked={newTotp} disabled={busy} onChange={(event) => setNewTotp(event.target.checked)} />
                    启用动态验证码（登录需 6 位验证码）
                  </label>
                  <button type="button" className="primary" disabled={busy} onClick={() => void create()}>创建账号</button>
                </div>
              </details>
              <ul className="deliveries admin-list">
                {accounts.map((account) => (
                  <AccountRow
                    key={account.id}
                    account={account}
                    onRefresh={refresh}
                    onNotice={(message) => {
                      setError(undefined);
                      setNotice(message);
                    }}
                    onError={(message) => {
                      setError(message);
                      setNotice(undefined);
                    }}
                    onSecret={setOneTime}
                  />
                ))}
              </ul>
            </>
          )}
          {error !== undefined && <p className="hint bad">{error}</p>}
          {notice !== undefined && <p className="hint">{notice}</p>}
          <p className="hint">新建、改角色、轮换令牌与 TOTP、吊销均写入哈希链审计；令牌只显示一次并以加盐哈希持久化。</p>
        </>
      )}
    </Card>
  );
}
