// How numbers, times and names are shown, in Chinese (F7-07, F10-06).
import type { AnomalyType, Severity } from '@hearth/fusion';
import type { AlertRecord, DrillSummary, Snapshot, TrackView } from '@hearth/protocol';
import type { Capability, Identity, Mode, Posture } from '@hearth/spec';

/** 125 → "02:05"; 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const two = (n: number): string => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${two(minutes)}:${two(total % 60)}`;
}

/** The tracks worth showing, in order of appearance: a tentative one that nothing reports any more is a false
 *  alarm on its way out (F5-01, F7-05), not a person. */
export function shownTracks(snapshot: Snapshot | null): TrackView[] {
  return (snapshot?.tracks ?? []).filter((t) => t.state === 'confirmed' || t.sensors.length > 0).sort((a, b) => a.id - b.id);
}

export const cny = (amount: number): string => `¥${Math.round(amount).toLocaleString('zh-CN')}`;
export const pct = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/** F12-09: always visible; Hearth is a care aid, not a medical device or a diagnosis. */
export const MEDICAL_DISCLAIMER =
  '安巢是非医疗器械，仅用于家庭日常健康与安防辅助提示，不构成医疗诊断或治疗建议；如有紧急情况请立即拨打 120 或联系医疗机构。';

export const MODE_LABEL: Record<Mode, string> = {
  care: '居家照护', away: '外出布防', night: '夜间守护', privacy: '隐私暂停', drill: '演练',
};

export const ALERT_LABEL: Record<AnomalyType, string> = {
  fall: '跌倒', apnea: '呼吸暂停', bradypnea: '呼吸过缓', tachypnea: '呼吸过速', intrusion: '入侵', stranger: '陌生人',
  'night-out-of-bed': '夜间离床', immobility: '长时间不动', 'in-bed-too-long': '久卧未起', 'toilet-timeout': '如厕超时',
  'no-activity': '全屋无活动',
  'sensor-offline': '传感器失联', 'sensor-abnormal': '传感器数据异常', 'routine-deviation': '作息偏离',
};

export const SEVERITY_LABEL: Record<Severity, string> = { info: '提示', warning: '警告', severe: '严重', critical: '紧急' };
export const SEVERITY_ORDER: Record<Severity, number> = { info: 0, warning: 1, severe: 2, critical: 3 };
export const STATUS_LABEL: Record<AlertRecord['status'], string> = { open: '待处理', acknowledged: '已确认', closed: '已结束' };

export const POSTURE_LABEL: Record<Posture, string> = { standing: '站立', sitting: '坐着', lying: '躺卧', fallen: '倒地' };
export const IDENTITY_LABEL: Record<Identity, string> = { resident: '住户', stranger: '陌生人', unknown: '身份未知' };

export const CAPABILITY_LABEL: Record<Capability, string> = {
  presence: '存在', intrusion: '入侵', localization: '定位', tracking: '跟踪', counting: '计数', identification: '身份',
  posture: '姿态', breathing: '呼吸', heartRate: '心率', fall: '跌倒', gait: '步态',
};

export const MOUNT_LABEL: Record<string, string> = {
  wall: '墙面', ceiling: '吸顶', floor: '地面', table: '桌面', furniture: '家具上',
  'link-tx': '链路发射端', 'link-rx': '链路接收端', anchor: '锚点', wearable: '佩戴', 'whole-house': '全屋', portal: '门口',
};

export const EXPECT_LABEL: Record<DrillSummary['expectAlert'], string> = {
  fall: '应报跌倒', apnea: '应报呼吸暂停', intrusion: '应报入侵', none: '不应误报',
  'in-bed-too-long': '应报久卧未起', 'toilet-timeout': '应报如厕超时',
  'night-out-of-bed': '应报夜间离床', immobility: '应报长时间不动',
};
