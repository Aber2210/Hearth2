// Who is in the home as the hub understands it (F5-04, F6-01): where, doing what, breathing how, seen by what.
import { getTech } from '@hearth/catalog';
import type { ReplayFrame, TrackView } from '@hearth/protocol';
import { toReplaySnapshot } from '../lib/replay.ts';
import { POSTURE_LABEL, shownTracks } from '../lib/text.ts';
import { useSession } from '../lib/session.tsx';
import { Card } from './Card.tsx';

export function People({ replay = null }: { replay?: ReplayFrame | null } = {}) {
  const session = useSession();
  const { scene, plan } = session;
  const snapshot = replay === null ? session.snapshot : toReplaySnapshot(replay);
  const tracks = shownTracks(snapshot);
  /** A stranger is a stranger; anyone named is named because the home has one resident (F5-04). */
  const nameOf = (track: TrackView): string =>
    track.identity === 'stranger' ? '陌生人'
      : (scene?.residents.find((r) => r.id === track.residentId)?.name ?? (track.identity === 'resident' ? '住户' : '身份待定'));
  const named = (track: TrackView): boolean => track.identity === 'stranger' || track.residentId !== undefined;
  const roomOf = (id: string | undefined): string => scene?.rooms.find((r) => r.id === id)?.name ?? '位置待定';
  const sensorOf = (id: string): string => {
    const placement = plan?.placements.find((p) => p.id === id);
    return placement ? (getTech(placement.techId)?.name ?? placement.techId) : id;
  };

  /** Two of the same device are said once, with how many. */
  const counted = (names: string[]): string => {
    const seen = new Map<string, number>();
    for (const name of names) seen.set(name, (seen.get(name) ?? 0) + 1);
    return [...seen].map(([name, times]) => (times > 1 ? `${name} ×${times}` : name)).join('、');
  };

  return (
    <Card title={`家里的人（${tracks.length}）`}>
      {replay !== null && <p className="hint">回放中：以下为回放时刻的人员状态。</p>}
      {tracks.length === 0 ? (
        <p className="hint">{snapshot ? '现在没有看到任何人。' : '还没有收到状态。'}</p>
      ) : (
        <ul className="people">
          {tracks.map((track) => (
            <li key={track.id} className={`person ${track.posture === 'fallen' ? 'down' : ''}`}>
              <header title={named(track) && track.identity !== 'stranger' ? '家里只有一位住户，按此推断' : undefined}>
                <b>{nameOf(track)}</b>
                <span className={`tag ${track.state === 'confirmed' ? 'ok' : ''}`}>{track.state === 'confirmed' ? '已确认' : '试探中'}</span>
              </header>
              <dl className="facts">
                <dt>位置</dt>
                <dd>
                  {roomOf(track.roomId)} · ({track.pos[0].toFixed(1)}, {track.pos[1].toFixed(1)})
                </dd>
                <dt>姿态</dt>
                <dd>{POSTURE_LABEL[track.posture]}</dd>
                <dt>呼吸</dt>
                <dd>{track.rrBpm === undefined ? '测不到' : `每分钟 ${Math.round(track.rrBpm)} 次`}</dd>
                <dt>心率</dt>
                <dd>{track.hrBpm === undefined ? '测不到' : `每分钟 ${Math.round(track.hrBpm)} 次`}</dd>
                <dt>定位误差</dt>
                <dd>±{track.sigmaM.toFixed(2)} 米</dd>
                <dt>看到的设备</dt>
                <dd>{track.sensors.length === 0 ? '—' : counted(track.sensors.map(sensorOf))}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
