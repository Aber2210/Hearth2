// One channel row of the notification policy (F7-02). A kind the gateway has no transport for is marked as not
// implemented and its controls are locked, so the panel never presents a delivery that cannot happen.
import type { NotifyChannel, NotifyChannelKind, NotifyPolicy, NotifySeverity } from '@hearth/protocol';
import { withChannel } from '../lib/notifyForm.ts';

const SEVERITIES: readonly NotifySeverity[] = ['info', 'warning', 'severe', 'critical'];
export const SEVERITY_LABEL: Record<NotifySeverity, string> = { info: '提示', warning: '警告', severe: '严重', critical: '紧急' };
export const KIND_LABEL: Record<NotifyChannelKind, string> = {
  in_app: '应用内', system_push: '系统推送', sms: '短信', voice_call: '电话语音', webhook: 'Webhook',
};

const NOT_IMPLEMENTED = '未实现：网关没有该渠道的适配器，投递会失败';

interface NotifyChannelRowProps {
  channel: NotifyChannel;
  index: number;
  policy: NotifyPolicy;
  editable: boolean;
  busy: boolean;
  /** The gateway reported no transport for this channel's kind. */
  unavailable: boolean;
  onEdit: (next: NotifyPolicy) => void;
}

export function NotifyChannelRow({ channel, index, policy, editable, busy, unavailable, onEdit }: NotifyChannelRowProps) {
  const disabled = !editable || busy || unavailable;
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={channel.enabled}
          disabled={disabled}
          onChange={(event) => onEdit(withChannel(policy, index, { enabled: event.target.checked }))}
        />
        {channel.id} · {KIND_LABEL[channel.kind]}
        {unavailable && <span title={NOT_IMPLEMENTED}>（{NOT_IMPLEMENTED}）</span>}
      </label>
      <select
        value={channel.minSeverity}
        disabled={disabled}
        aria-label={`${channel.id} 最低级别`}
        onChange={(event) => onEdit(withChannel(policy, index, { minSeverity: event.target.value as NotifySeverity }))}
      >
        {SEVERITIES.map((severity) => (
          <option key={severity} value={severity}>{SEVERITY_LABEL[severity]}及以上</option>
        ))}
      </select>
      {(channel.kind === 'sms' || channel.kind === 'voice_call' || channel.kind === 'webhook') && (
        <input
          value={channel.target ?? ''}
          disabled={disabled}
          placeholder={channel.kind === 'webhook' ? 'Webhook URL' : '目标号码'}
          aria-label={`${channel.id} 目标`}
          onChange={(event) => {
            const value = event.target.value.trim();
            onEdit(withChannel(policy, index, value === '' ? { target: undefined } : { target: value }));
          }}
        />
      )}
    </li>
  );
}
