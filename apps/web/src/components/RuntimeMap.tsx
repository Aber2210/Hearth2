// Runtime adaptation suggestion map (F3-07 / WU-139): a compact read-only 2D floor plan showing room
// status and suggestion markers with concrete coordinates; suggestions without coordinates stay in text.
import type { RuntimeAdaptationResponse, RuntimeSuggestionRecord } from '@hearth/protocol';
import { runtimeMapMarkers, runtimeRoomStatus } from '../lib/runtime.ts';

const ROOM_FILL: Record<string, string> = {
  learning: 'rgba(144, 164, 174, 0.16)',
  ok: 'rgba(102, 187, 106, 0.2)',
  degraded: 'rgba(239, 83, 80, 0.24)',
  insufficient: 'rgba(255, 183, 77, 0.18)',
};
const ROOM_STROKE: Record<string, string> = {
  learning: 'rgba(176, 190, 197, 0.7)',
  ok: 'rgba(129, 199, 132, 0.85)',
  degraded: 'rgba(239, 83, 80, 0.95)',
  insufficient: 'rgba(255, 183, 77, 0.85)',
};
const MARKER_FILL: Record<RuntimeSuggestionRecord['kind'], string> = {
  relocate: '#4fc3f7',
  retune: '#ffd54f',
  add: '#ff80ab',
};

const centroid = (polygon: readonly (readonly [number, number])[]): [number, number] => {
  let x = 0;
  let y = 0;
  for (const point of polygon) {
    x += point[0];
    y += point[1];
  }
  const count = Math.max(1, polygon.length);
  return [x / count, y / count];
};

export function RuntimeMap({ data }: { data: RuntimeAdaptationResponse }) {
  const map = data.map;
  if (map === undefined || map.rooms.length === 0 || map.size[0] <= 0 || map.size[1] <= 0) return null;
  const markers = runtimeMapMarkers(data);
  const pad = Math.max(map.size[0], map.size[1]) * 0.03;
  const viewBox = `${-pad} ${-pad} ${map.size[0] + pad * 2} ${map.size[1] + pad * 2}`;
  const radius = Math.max(map.size[0], map.size[1]) * 0.028;
  const font = Math.max(0.12, Math.min(map.size[0], map.size[1]) / 24);
  return (
    <div>
      <svg
        viewBox={viewBox}
        role="img"
        aria-label="运行期自建议点位地图"
        style={{ width: '100%', height: 'auto', maxHeight: 220, background: '#11171e', borderRadius: 8 }}
      >
        {map.rooms.map((room) => {
          const status = runtimeRoomStatus(data, room.id) ?? 'learning';
          const [cx, cy] = centroid(room.polygon);
          return (
            <g key={room.id}>
              <polygon
                points={room.polygon.map(([x, y]) => `${x},${y}`).join(' ')}
                fill={ROOM_FILL[status] ?? ROOM_FILL.learning}
                stroke={ROOM_STROKE[status] ?? ROOM_STROKE.learning}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={font} fill="rgba(255,255,255,0.86)" pointerEvents="none">
                {room.name}
              </text>
            </g>
          );
        })}
        {map.entries.map(([x, y], index) => (
          <circle key={`entry-${index}`} cx={x} cy={y} r={radius * 0.65} fill="#69f0ae" stroke="#11171e" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {markers.map((marker) => (
          <g key={marker.key}>
            <title>{marker.detail}</title>
            <circle
              cx={marker.pos[0]} cy={marker.pos[1]} r={radius}
              fill={MARKER_FILL[marker.kind]} stroke="#11171e" strokeWidth={1.5} vectorEffect="non-scaling-stroke"
            />
            <text
              x={marker.pos[0]} y={marker.pos[1]} textAnchor="middle" dominantBaseline="central"
              fontSize={radius * 1.35} fontWeight={700} fill="#11171e" pointerEvents="none"
            >
              {marker.text.slice(0, 1)}
            </text>
          </g>
        ))}
      </svg>
      <p className="hint">
        平面示意：房间按状态着色（灰=学习中、绿=正常、红=退化、橙=样本不足），绿点为出入口；圆点为带坐标建议（蓝=移位、黄=调向、粉=增点，悬停看详情）。
        {markers.length === 0 ? ' 当前没有带坐标的建议点位。' : ` 共 ${markers.length} 个建议点位。`}
      </p>
    </div>
  );
}
