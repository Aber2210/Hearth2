// The side panel's first blocks (F7-07, F9-07): how the link is, what is being watched, and what to run.
import { useState } from 'react';
import { EXPECT_LABEL, MODE_LABEL, clock, shownTracks } from '../lib/text.ts';
import { DRILL_HOME } from '@hearth/spec';
import { validateRemoteConfig } from '../lib/remote.ts';
import { useSession, type Session } from '../lib/session.tsx';
import { Card } from './Card.tsx';

const SPEEDS = [1, 2, 4, 8];
const MODES = ['care', 'away', 'night', 'privacy'] as const;

const LINK_TEXT: Record<Session['link'], string> = { connecting: '正在连接网关', online: '网关在线', offline: '本机演示 · 离线' };
const ROLE_LABEL: Record<NonNullable<Session['role']>, string> = { owner: '所有者', caregiver: '照护者', guest: '访客' };

export function LinkCard() {
  const session = useSession();
  const [token, setToken] = useState('');
  const [code, setCode] = useState('');
  const [relay, setRelay] = useState(() => session.remote?.relayUrl ?? '');
  const [channel, setChannel] = useState(() => session.remote?.channel ?? '');
  const [hubKey, setHubKey] = useState(() => session.remote?.hubKey ?? '');
  const [relayKey, setRelayKey] = useState('');
  const [remoteError, setRemoteError] = useState<string | undefined>(undefined);
  const snapshot = session.snapshot;
  const drill = session.drills.find((d) => d.id === snapshot?.drill?.id);
  const running = Boolean(drill && snapshot?.drill);
  return (
    <Card title="连接">
      <div className={`link line-${session.link}`}>
        <i className="dot" />
        <span>{LINK_TEXT[session.link]}</span>
        {session.link === 'online' && session.transport === 'relay' && (
          <small>远程中继 · 端到端加密（中继只看得到密文）</small>
        )}
        {session.link === 'offline' && (
          <small>{session.byChoice ? '按地址里的 offline=1 打开：页面自己运行仿真，不找网关。' : '连不上网关时页面自己运行仿真，并以逐步放慢的间隔自动重连网关（最长 10 秒）。'}</small>
        )}
        {/* The demo that could not start is not retried behind the user's back: say so, and offer to try again. */}
        {session.localFailure !== undefined && (
          <small>
            本机演示启动失败，等网关恢复。
            <button type="button" onClick={session.retryLocal}>重试本机演示</button>
          </small>
        )}
      </div>
      {session.refusal !== undefined && (
        <>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              session.reconnect(token.trim(), code.trim());
            }}
          >
            <input value={token} onChange={(event) => setToken(event.target.value)} placeholder="配对令牌（留空沿用已保存）" aria-label="配对令牌" autoComplete="username" />
            <input
              value={code}
              onChange={(event) => setCode(event.target.value)}
              placeholder="动态验证码（如启用）"
              aria-label="动态验证码"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={16}
            />
            <button type="submit">重新连接</button>
          </form>
          <p className="hint">{session.refusal}</p>
        </>
      )}
      <dl className="facts">
        <dt>角色</dt>
        <dd>{session.role === undefined ? '—' : ROLE_LABEL[session.role]}</dd>
        <dt>链路</dt>
        <dd>{session.transport === 'relay' ? '远程中继（端到端加密）' : '本机 / 局域网'}</dd>
        <dt>模式</dt>
        <dd>{snapshot ? MODE_LABEL[snapshot.mode] : '—'}</dd>
        <dt>演练</dt>
        <dd>{running && drill ? drill.name : snapshot ? '未在演练' : '—'}</dd>
        <dt>已进行</dt>
        <dd>{running && drill ? `${clock(snapshot?.drill?.elapsedS ?? 0)} / ${clock(drill.durationS)}` : '—'}</dd>
        <dt>家里的人</dt>
        <dd>{snapshot ? `${shownTracks(snapshot).length} 位` : '—'}</dd>
      </dl>
      {session.link === 'offline' && running && (
        <div className="row wrap">
          <span className="label">速度</span>
          {SPEEDS.map((speed) => (
            <button key={speed} className={`chip ${session.speed === speed ? 'on' : ''}`} onClick={() => session.setSpeed(speed)}>
              {speed}×
            </button>
          ))}
        </div>
      )}
      {drill && (
        <p className="hint">
          {drill.description}（{EXPECT_LABEL[drill.expectAlert]}）
        </p>
      )}
      <details className="remote">
        <summary>远程连接（端到端加密）</summary>
        {session.transport === 'relay' && session.remote !== undefined && (
          <p className="hint">当前：{session.remote.channel} @ {session.remote.relayUrl}</p>
        )}
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            const checked = validateRemoteConfig({ relayUrl: relay, channel, hubKey, relayKey });
            if (!checked.ok) {
              setRemoteError(checked.error);
              return;
            }
            setRemoteError(undefined);
            session.connectRemote(checked.config);
          }}
        >
          <input value={relay} onChange={(event) => setRelay(event.target.value)} placeholder="中继地址（ws:// 或 wss://…/relay）" aria-label="中继地址" />
          <input value={channel} onChange={(event) => setChannel(event.target.value)} placeholder="中继通道（如 home-1）" aria-label="中继通道" />
          <input value={hubKey} onChange={(event) => setHubKey(event.target.value)} placeholder="网关公钥（43 位 base64url）" aria-label="网关公钥" />
          <input value={relayKey} onChange={(event) => setRelayKey(event.target.value)} placeholder="中继共享键（可选）" aria-label="中继共享键" autoComplete="off" />
          <div className="row wrap">
            <button type="submit">通过中继连接</button>
            {session.transport === 'relay' && (
              <button type="button" onClick={() => session.useLocal()}>改连本机网关</button>
            )}
          </div>
          {remoteError !== undefined && <p className="hint bad">{remoteError}</p>}
        </form>
        <p className="hint">中继只转发密文；网关公钥须与网关启动日志里的“网关公钥”一致。也可用配对链接参数：relay、channel、hubKey（可选 relayKey、token、code）。</p>
      </details>
    </Card>
  );
}

export function Controls() {
  const session = useSession();
  const mode = session.snapshot?.mode;
  const active = session.snapshot?.drill?.id;
  return (
    <Card title="值守模式与演练">
      <div className="grid two">
        {MODES.map((candidate) => (
          <button key={candidate} className={`chip big ${mode === candidate ? 'on' : ''}`} onClick={() => session.setMode(candidate)}>
            {MODE_LABEL[candidate]}
          </button>
        ))}
      </div>
      {mode === 'privacy' && (
        <p className="hint" role="status">
          隐私暂停中：所有传感器已静音，不生成轨迹、告警或回放；被监护者可按物理开关一键进入，所有者可切回其他模式恢复监测。
        </p>
      )}
      {session.scene && session.scene.id !== DRILL_HOME && (
        <p className="hint">演练剧本是按一居室样例写的；在别的户型里跑，结果不作数。</p>
      )}
      {session.drills.length === 0 ? (
        <p className="hint">{session.link === 'connecting' ? '正在连接网关，连上后可以运行演练。' : '正在准备演练。'}</p>
      ) : (
        <div className="drills">
          {session.drills.map((drill) => (
            <button
              key={drill.id}
              className={`drill ${active === drill.id ? 'on' : ''}`}
              title={drill.description}
              disabled={mode === 'privacy'}
              onClick={() => session.startDrill(drill.id)}
            >
              <b>{drill.name}</b>
              <small>
                {clock(drill.durationS)} · {EXPECT_LABEL[drill.expectAlert]}
              </small>
            </button>
          ))}
          <button className="drill stop" disabled={!active} onClick={() => session.stopDrill()}>
            <b>停止演练</b>
          </button>
        </div>
      )}
    </Card>
  );
}
