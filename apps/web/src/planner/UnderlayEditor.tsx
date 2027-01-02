// Local floor-plan underlay editor (F16-01 / F16-04 / F16-09).
// The image is read as an in-memory object URL and never uploaded; two clicks calibrate metres-per-pixel,
// dragged rectangles become rooms, and the result is validated by @hearth/spec into a Scene.
import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ROOM_KINDS, WALL_MATERIALS, interiorAreaM2,
  type RoomKind, type Scene, type WallMaterial,
} from '@hearth/spec';
import { metresPerPixel, type PixelPoint } from './underlay.ts';
import { autoDraftFromImage } from './underlay-auto.ts';
import {
  OPENING_LABEL, SIDES, SIDE_LABEL, draftSceneFromTrace, type Side,
} from './underlay-scene.ts';

const KIND_LABEL: Record<RoomKind, string> = {
  living: '客厅', bedroom: '卧室', kitchen: '厨房', bathroom: '卫生间', hallway: '过道', balcony: '阳台',
  study: '书房', dining: '餐厅', entry: '玄关', storage: '储物间', other: '其他',
};
const WALL_LABEL: Record<WallMaterial, string> = {
  drywall: '石膏板', timber: '木龙骨', lightblock: '轻质砌块', brick: '红砖', 'brick-thick': '厚砖墙',
  'tile-brick': '瓷砖墙', concrete: '混凝土', shearwall: '剪力墙', metal: '金属', wood: '木材', glass: '玻璃',
};

type Mode = 'idle' | 'calibrate' | 'room';
type OpeningKind = 'door' | 'window' | 'archway';
interface PixelRect { x: number; y: number; w: number; h: number }
interface UiRoom { key: number; name: string; kind: RoomKind; px: PixelRect; auto?: boolean }
interface UiOpening { key: number; kind: OpeningKind; room: number; side: Side; widthM?: number; atFraction?: number; auto?: boolean }

const normalize = (a: PixelPoint, b: PixelPoint): PixelRect => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y),
});

export function UnderlayEditor({ onScene }: { onScene: (scene: Scene) => void }) {
  const [consent, setConsent] = useState(false);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imageName, setImageName] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [mpp, setMpp] = useState<number | null>(null);
  const [knownM, setKnownM] = useState('1');
  const [calibration, setCalibration] = useState<PixelPoint[]>([]);
  const [rooms, setRooms] = useState<UiRoom[]>([]);
  const [openings, setOpenings] = useState<UiOpening[]>([]);
  const [dragRect, setDragRect] = useState<PixelRect | null>(null);
  const [exteriorMaterial, setExteriorMaterial] = useState<WallMaterial>('concrete');
  const [interiorMaterial, setInteriorMaterial] = useState<WallMaterial>('drywall');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<string | null>(null);
  const dragStart = useRef<PixelPoint | null>(null);
  const nextKey = useRef(1);

  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !img) return;
    const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight);
    const thick = Math.max(2, img.naturalWidth / 420);
    const font = Math.max(14, img.naturalWidth / 70);
    for (const room of rooms) {
      const { x, y, w, h } = room.px;
      ctx.fillStyle = 'rgba(102, 187, 106, 0.22)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#66bb6a';
      ctx.lineWidth = thick;
      ctx.strokeRect(x, y, w, h);
      const size = mpp ? ` ${(w * mpp).toFixed(2)}×${(h * mpp).toFixed(2)} m` : '';
      ctx.font = `600 ${font}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.lineWidth = Math.max(2, font / 6);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(room.name + size, x + thick, y + thick);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(room.name + size, x + thick, y + thick);
    }
    if (dragRect) {
      ctx.setLineDash([10, 6]);
      ctx.strokeStyle = '#ffb300';
      ctx.lineWidth = thick;
      ctx.strokeRect(dragRect.x, dragRect.y, dragRect.w, dragRect.h);
      ctx.setLineDash([]);
    }
    const first = calibration[0];
    if (first) {
      ctx.beginPath();
      ctx.arc(first.x, first.y, thick * 3, 0, Math.PI * 2);
      ctx.fillStyle = '#ffb300';
      ctx.fill();
      ctx.font = `600 ${font}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#ffb300';
      ctx.fillText('标尺起点：再点另一端', first.x + thick * 4, first.y - thick * 3);
    }
  }, [img, rooms, calibration, dragRect, mpp]);

  const pointAt = (event: ReactPointerEvent<HTMLCanvasElement>): PixelPoint | null => {
    if (!img) return null;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    const x = ((event.clientX - box.left) / box.width) * img.naturalWidth;
    const y = ((event.clientY - box.top) / box.height) * img.naturalHeight;
    return {
      x: Math.max(0, Math.min(img.naturalWidth, Math.round(x))),
      y: Math.max(0, Math.min(img.naturalHeight, Math.round(y))),
    };
  };

  const releaseImage = (): void => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setImg(null);
    setImageName(null);
    setMpp(null);
    setCalibration([]);
    setRooms([]);
    setOpenings([]);
    setDragRect(null);
    dragStart.current = null;
    setMode('idle');
  };

  const toggleConsent = (checked: boolean): void => {
    setConsent(checked);
    setError(null);
    if (!checked) {
      releaseImage();
      setMessage('已取消同意：底图预览与描线已清除，不会生成任何场景。');
    }
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!consent) {
      setError('请先勾选本地使用同意，再选择户型图');
      return;
    }
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      setError('仅支持 PNG 或 JPG 户型图');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError('图片超过 20 MB，已拒绝读取');
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = (): void => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      nextKey.current = 1;
      setImg(image);
      setImageName(file.name);
      setMpp(null);
      setCalibration([]);
      setRooms([]);
      setOpenings([]);
      setDragRect(null);
      dragStart.current = null;
      setMode('idle');
      setError(null);
      setMessage('底图只在浏览器本地内存中显示；请先输入已知长度并点两点标定比例，再描房间。');
    };
    image.onerror = (): void => {
      URL.revokeObjectURL(url);
      setError('图片无法解码');
    };
    image.src = url;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const point = pointAt(event);
    if (!point) return;
    if (mode === 'calibrate') {
      if (calibration.length === 0) {
        setCalibration([point]);
        setError(null);
        return;
      }
      const first = calibration[0];
      if (!first) return;
      try {
        const value = metresPerPixel(first, point, Number(knownM));
        setMpp(value);
        setCalibration([]);
        setMode('idle');
        setError(null);
        setMessage(`比例已标定：1 像素 ≈ ${value.toFixed(5)} m。切换到“描房间”，在图上拖出房间矩形。`);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      return;
    }
    if (mode === 'room') {
      if (!mpp) {
        setError('请先标定比例，再描房间');
        return;
      }
      dragStart.current = point;
      setDragRect({ x: point.x, y: point.y, w: 0, h: 0 });
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (mode !== 'room' || !dragStart.current) return;
    const point = pointAt(event);
    if (point) setDragRect(normalize(dragStart.current, point));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const start = dragStart.current;
    if (mode !== 'room' || !start) return;
    const point = pointAt(event) ?? start;
    const rect = normalize(start, point);
    dragStart.current = null;
    setDragRect(null);
    if (rect.w < 4 || rect.h < 4) return;
    const key = nextKey.current++;
    setRooms((now) => [...now, { key, name: `房间 ${now.length + 1}`, kind: 'living', px: rect }]);
    setError(null);
  };

  const onPointerCancel = (): void => {
    dragStart.current = null;
    setDragRect(null);
  };

  const autoDetect = (): void => {
    if (!img || !mpp || !consent) return;
    try {
      const draft = autoDraftFromImage(img, mpp);
      const nextRooms: UiRoom[] = draft.rooms.map((room) => ({ ...room, key: nextKey.current++, auto: true }));
      const nextOpenings: UiOpening[] = draft.openings.map((opening) => ({ ...opening, key: nextKey.current++, auto: true }));
      setRooms(nextRooms);
      setOpenings(nextOpenings);
      setDragRect(null);
      dragStart.current = null;
      setError(null);
      setMessage(draft.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const patchRoom = (index: number, patch: Partial<Pick<UiRoom, 'name' | 'kind'>>): void => {
    setRooms((now) => now.map((room, i) => (i === index ? { ...room, ...patch } : room)));
  };

  const removeRoom = (index: number): void => {
    setRooms((now) => now.filter((_, i) => i !== index));
    setOpenings((now) => now
      .filter((opening) => opening.room !== index)
      .map((opening) => (opening.room > index ? { ...opening, room: opening.room - 1 } : opening)));
  };

  const addOpening = (): void => {
    if (rooms.length === 0) return;
    setOpenings((now) => [...now, { key: nextKey.current++, kind: 'door', room: 0, side: 's' }]);
  };

  const patchOpening = (key: number, patch: Partial<Pick<UiOpening, 'kind' | 'room' | 'side'>>): void => {
    setOpenings((now) => now.map((opening) => (opening.key === key ? { ...opening, ...patch } : opening)));
  };

  const areaM2 = mpp ? rooms.reduce((sum, room) => sum + room.px.w * room.px.h * mpp * mpp, 0) : 0;
  const canGenerate = consent && mpp !== null && rooms.length > 0;

  const generate = (): void => {
    if (!mpp) {
      setError('请先标定比例');
      return;
    }
    try {
      const scene = draftSceneFromTrace({
        consent,
        mpp,
        rooms: rooms.map((room) => ({
          name: room.name,
          kind: room.kind,
          a: { x: room.px.x, y: room.px.y },
          b: { x: room.px.x + room.px.w, y: room.px.y + room.px.h },
          source: room.auto ? 'image-inference' : 'user',
        })),
        openings: openings.map((opening) => ({
          kind: opening.kind,
          room: opening.room,
          side: opening.side,
          ...(opening.widthM === undefined ? {} : { widthM: opening.widthM }),
          ...(opening.atFraction === undefined ? {} : { atFraction: opening.atFraction }),
          source: opening.auto ? 'image-inference' : 'user',
        })),
        exteriorMaterial,
        interiorMaterial,
      });
      setError(null);
      setMessage(`已生成合法场景：${scene.rooms.length} 个房间 · ${interiorAreaM2(scene).toFixed(1)} m²。来源为人工描线 + 两点标定，不等同实测；已送入规划器。`);
      onScene(scene);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <section className="card">
      <h2><span>户型图描线（本地）</span></h2>
      <label className="switch">
        <input type="checkbox" checked={consent} onChange={(event) => toggleConsent(event.target.checked)} />
        同意仅在本地浏览器读取户型图（不上传、不保存）
      </label>
      <div className="row wrap">
        <button type="button" disabled={!consent} onClick={() => pickerRef.current?.click()}>
          {img ? '更换户型图' : '选择户型图（PNG/JPG）'}
        </button>
        <input
          ref={pickerRef}
          type="file"
          accept=".png,.jpg,.jpeg,image/png,image/jpeg"
          style={{ display: 'none' }}
          onChange={onFile}
        />
        {img && <button type="button" onClick={() => { releaseImage(); setError(null); setMessage('底图预览已删除，临时图片已从内存释放；描线已清空。'); }}>删除底图</button>}
      </div>
      {imageName && <p className="hint">当前底图：{imageName}（仅本地内存，未上传）</p>}
      {message && <p className="hint">{message}</p>}
      {error && <p className="hint bad">{error}</p>}

      {img && (
        <>
          <canvas
            ref={canvasRef}
            className="underlay-canvas"
            aria-label="户型图底图与描线画布"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
          />
          <div className="row wrap">
            <label className="field">
              <span>已知长度（米）</span>
              <input type="number" aria-label="已知长度（米）" min={0.1} step={0.1} value={knownM} onChange={(event) => setKnownM(event.target.value)} />
            </label>
            <button
              type="button"
              className={mode === 'calibrate' ? 'on' : ''}
              onClick={() => { setMode(mode === 'calibrate' ? 'idle' : 'calibrate'); setCalibration([]); setError(null); }}
            >
              {mode === 'calibrate' ? '标定中：点两点' : '标定比例'}
            </button>
            <button
              type="button"
              className={mode === 'room' ? 'on' : ''}
              disabled={!mpp}
              onClick={() => setMode(mode === 'room' ? 'idle' : 'room')}
            >
              {mode === 'room' ? '描房间中：拖矩形' : '描房间'}
            </button>
            <button
              type="button"
              disabled={!mpp}
              title="本地像素启发式：识别矩形房间与明显门洞断口候选（低置信度，需人工校正）"
              onClick={autoDetect}
            >
              自动识别初稿
            </button>
            {mpp && <span className="hint">当前比例：1 像素 ≈ {mpp.toFixed(5)} m</span>}
          </div>

          <div className="row wrap">
            <label className="field">
              <span>外墙材料（需确认）</span>
              <select value={exteriorMaterial} onChange={(event) => setExteriorMaterial(event.target.value as WallMaterial)}>
                {WALL_MATERIALS.map((material) => <option key={material} value={material}>{WALL_LABEL[material]}</option>)}
              </select>
            </label>
            <label className="field">
              <span>内墙材料（需确认）</span>
              <select value={interiorMaterial} onChange={(event) => setInteriorMaterial(event.target.value as WallMaterial)}>
                {WALL_MATERIALS.map((material) => <option key={material} value={material}>{WALL_LABEL[material]}</option>)}
              </select>
            </label>
          </div>

          {rooms.length > 0 && (
            <div className="box">
              <b>房间（{rooms.length} 个 · 约 {areaM2.toFixed(1)} m²）</b>
              {rooms.map((room, index) => (
                <div className="underlay-row" key={room.key}>
                  <input
                    type="text"
                    aria-label={`房间 ${index + 1} 名称`}
                    value={room.name}
                    onChange={(event) => patchRoom(index, { name: event.target.value })}
                  />
                  <select
                    aria-label={`房间 ${index + 1} 类型`}
                    value={room.kind}
                    onChange={(event) => patchRoom(index, { kind: event.target.value as RoomKind })}
                  >
                    {ROOM_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
                  </select>
                  <span className="hint">
                    {mpp ? `${(room.px.w * mpp).toFixed(2)}×${(room.px.h * mpp).toFixed(2)} m` : '未标定'}
                  </span>
                  <button type="button" onClick={() => removeRoom(index)}>删除</button>
                </div>
              ))}
              <div className="row wrap">
                <button type="button" onClick={addOpening}>添加门窗洞口</button>
                <span className="hint">放在外墙即外门窗；相邻房间共享边会自动识别为内墙洞口。</span>
              </div>
              {openings.map((opening, index) => (
                <div className="underlay-row" key={opening.key}>
                  <select
                    aria-label={`洞口 ${index + 1} 类型`}
                    value={opening.kind}
                    onChange={(event) => patchOpening(opening.key, { kind: event.target.value as OpeningKind })}
                  >
                    {(Object.keys(OPENING_LABEL) as OpeningKind[]).map((kind) => (
                      <option key={kind} value={kind}>{OPENING_LABEL[kind]}</option>
                    ))}
                  </select>
                  <select
                    aria-label={`洞口 ${index + 1} 房间`}
                    value={opening.room}
                    onChange={(event) => patchOpening(opening.key, { room: Number(event.target.value) })}
                  >
                    {rooms.map((room, roomIndex) => (
                      <option key={room.key} value={roomIndex}>{room.name || `房间 ${roomIndex + 1}`}</option>
                    ))}
                  </select>
                  <select
                    aria-label={`洞口 ${index + 1} 所在边`}
                    value={opening.side}
                    onChange={(event) => patchOpening(opening.key, { side: event.target.value as Side })}
                  >
                    {SIDES.map((side) => <option key={side} value={side}>{SIDE_LABEL[side]}</option>)}
                  </select>
                  <button type="button" onClick={() => setOpenings((now) => now.filter((item) => item.key !== opening.key))}>
                    删除
                  </button>
                </div>
              ))}
            </div>
          )}

          <button type="button" className="primary wide" disabled={!canGenerate} onClick={generate}>
            生成合法场景并送入规划器
          </button>
          <p className="hint">
            说明：标定比例后可点“自动识别初稿”，用本地像素启发式给出矩形房间与明显门洞断口候选（来源 image-inference、低置信度；不识别非矩形/斜墙/窗符号，自动结果会替换当前描线，必须人工改名/校正/补门窗后再生成）。底图仅存在于当前页面内存，删除底图或离开页面即释放，不写入磁盘也不上传。
          </p>
        </>
      )}
    </section>
  );
}
