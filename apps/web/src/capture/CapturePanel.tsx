// Guided local photo capture panel (F16-02 / F16-09). Camera frames and picked images are analysed on-device
// in memory for quality/overlap only; nothing is uploaded, stored or retained after analysis.
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ROOM_KINDS, type RoomKind, type Scene } from '@hearth/spec';
import {
  assessFrame, captureStatus, draftSceneFromCapture, frameSignature, overlapRatio, shotListForRoom,
  type CapturedShot, type FrameQuality, type FrameSignature, type ShotSlot,
} from './guidance.ts';

const SAMPLE_W = 64;
const SAMPLE_H = 48;
const FP_GRID = 8;
const OVERLAP_LIMIT = 0.9;

const KIND_LABEL: Record<RoomKind, string> = {
  living: '客厅', bedroom: '卧室', kitchen: '厨房', bathroom: '卫生间', hallway: '过道', balcony: '阳台',
  study: '书房', dining: '餐厅', entry: '玄关', storage: '储物间', other: '其他',
};

interface UiShot extends CapturedShot { signature: FrameSignature }
interface UiRoom {
  key: number;
  name: string;
  kind: RoomKind;
  doors: number;
  windows: number;
  furniture: boolean;
  width: string;
  depth: string;
  shots: UiShot[];
}

function lumaFromDrawable(source: CanvasImageSource): number[] | null {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, SAMPLE_W, SAMPLE_H);
  const data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  const luma: number[] = [];
  for (let i = 0; i < SAMPLE_W * SAMPLE_H; i++) {
    const r = data[i * 4] ?? 0;
    const g = data[i * 4 + 1] ?? 0;
    const b = data[i * 4 + 2] ?? 0;
    luma.push(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return luma;
}

function hintOf(room: UiRoom): { doors: number; windows: number; furniture: boolean } {
  return { doors: room.doors, windows: room.windows, furniture: room.furniture };
}

function slotsOf(room: UiRoom): ShotSlot[] {
  return shotListForRoom(hintOf(room));
}

function parsePositive(text: string): { value?: number; invalid: boolean } {
  if (text.trim() === '') return { invalid: false };
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? { value, invalid: false } : { invalid: true };
}

const shotMeta = (shot: CapturedShot): string =>
  `亮度 ${shot.quality.meanLuma} · 清晰度 ${shot.quality.sharpness}${shot.overlap >= 0.7 ? ` · 重叠 ${(shot.overlap * 100).toFixed(0)}%` : ''}`;

export function CapturePanel({ onScene }: { onScene: (scene: Scene) => void }) {
  const [consent, setConsent] = useState(false);
  const [rooms, setRooms] = useState<UiRoom[]>([]);
  const [activeRoomKey, setActiveRoomKey] = useState<number | null>(null);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [liveQuality, setLiveQuality] = useState<FrameQuality | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const nextKey = useRef(1);

  const stopCamera = (): void => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraOn(false);
    setLiveQuality(null);
  };

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    if (!cameraOn) return;
    const video = videoRef.current;
    if (!video) return;
    const analyze = (): void => {
      if (video.videoWidth < 2 || video.videoHeight < 2) return;
      const luma = lumaFromDrawable(video);
      if (luma) setLiveQuality(assessFrame(luma, SAMPLE_W, SAMPLE_H));
    };
    const timer = window.setInterval(analyze, 600);
    analyze();
    return () => window.clearInterval(timer);
  }, [cameraOn]);

  const toggleConsent = (checked: boolean): void => {
    setConsent(checked);
    setError(null);
    if (!checked) {
      stopCamera();
      setRooms((now) => now.map((room) => ({ ...room, shots: [] })));
      setMessage('已取消同意：摄像头已关闭，已拍摄视角记录已清除，不保留任何照片。');
    }
  };

  const startCamera = async (): Promise<void> => {
    if (!consent) {
      setError('请先勾选同意，再开启摄像头。');
      return;
    }
    const media = navigator.mediaDevices;
    if (!media || typeof media.getUserMedia !== 'function') {
      setError('当前环境不支持摄像头（需要 HTTPS 或 localhost）；可使用“本地拍照/选图”。');
      return;
    }
    try {
      const stream = await media.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      streamRef.current = stream;
      const video = videoRef.current;
      setCameraOn(true);
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // The muted inline video may start on the next painted frame; sampling waits for videoWidth >= 2.
        }
      }
      setError(null);
      setMessage('摄像头已在本机开启：画面只在浏览器内存中分析模糊/明暗/重叠，不上传、不保存。');
    } catch (cause) {
      setError(`无法开启摄像头：${cause instanceof Error ? cause.message : String(cause)}；可改用本地拍照/选图。`);
    }
  };

  const addRoom = (): void => {
    const key = nextKey.current++;
    setRooms((now) => [...now, {
      key, name: `房间 ${now.length + 1}`, kind: 'living', doors: 1, windows: 1, furniture: true,
      width: '', depth: '', shots: [],
    }]);
    setActiveRoomKey(key);
    setActiveSlotId('overview');
    setError(null);
  };

  const updateRoom = (key: number, patch: Partial<Pick<UiRoom, 'name' | 'kind' | 'doors' | 'windows' | 'furniture' | 'width' | 'depth'>>): void => {
    setRooms((now) => now.map((room) => (room.key === key ? { ...room, ...patch } : room)));
  };

  const removeRoom = (key: number): void => {
    setRooms((now) => {
      const next = now.filter((room) => room.key !== key);
      if (activeRoomKey === key) {
        setActiveRoomKey(next[0]?.key ?? null);
        setActiveSlotId(null);
      }
      return next;
    });
  };

  const acceptLuma = (luma: number[]): void => {
    if (!consent) {
      setError('请先勾选同意，再采集画面。');
      return;
    }
    const room = rooms.find((item) => item.key === activeRoomKey) ?? rooms[0];
    if (!room) {
      setError('请先添加一个房间。');
      return;
    }
    const slots = slotsOf(room);
    const slot = slots.find((item) => item.id === activeSlotId)
      ?? slots.find((item) => !room.shots.some((shot) => shot.slotId === item.id));
    if (!slot) {
      setError('所有视角已拍完；如需重拍请在清单里点选对应视角。');
      return;
    }
    const quality = assessFrame(luma, SAMPLE_W, SAMPLE_H);
    if (!quality.ok) {
      setError(quality.warnings.join(' '));
      setMessage('本张未计入清单，请按提示调整后重拍。');
      return;
    }
    const signature = frameSignature(luma, SAMPLE_W, SAMPLE_H, FP_GRID);
    let maxOverlap = 0;
    let similarSlot: string | null = null;
    for (const shot of room.shots) {
      if (shot.slotId === slot.id) continue;
      const value = overlapRatio(signature, shot.signature);
      if (value > maxOverlap) {
        maxOverlap = value;
        similarSlot = shot.slotId;
      }
    }
    if (maxOverlap >= OVERLAP_LIMIT) {
      setError(`与已拍视角 ${similarSlot ?? ''} 重叠 ${(maxOverlap * 100).toFixed(0)}%，请换角度或位置后重拍。`);
      setMessage('本张未计入清单。');
      return;
    }
    const shot: UiShot = { slotId: slot.id, quality, overlap: maxOverlap, signature };
    const nextShots = [...room.shots.filter((item) => item.slotId !== slot.id), shot];
    const nextRoom: UiRoom = { ...room, shots: nextShots };
    const nextPending = slots.find((item) => !nextShots.some((saved) => saved.slotId === item.id));
    setRooms((now) => now.map((item) => (item.key === room.key ? nextRoom : item)));
    setActiveRoomKey(room.key);
    setActiveSlotId(nextPending?.id ?? slot.id);
    setError(null);
    setMessage(`已记录「${room.name} · ${slot.label}」：亮度 ${quality.meanLuma}，清晰度 ${quality.sharpness}${maxOverlap >= 0.7 ? `；与上一视角重叠 ${(maxOverlap * 100).toFixed(0)}%（提醒，未判重）` : ''}。`);
  };

  const captureVideo = (): void => {
    const video = videoRef.current;
    if (!cameraOn || !video || video.videoWidth < 2) {
      setError('摄像头尚未就绪；请先开启摄像头或使用本地拍照/选图。');
      return;
    }
    const luma = lumaFromDrawable(video);
    if (!luma) {
      setError('无法读取摄像头画面。');
      return;
    }
    acceptLuma(luma);
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!consent) {
      setError('请先勾选同意，再读取照片。');
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError('仅支持图片文件。');
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = (): void => {
      try {
        if (image.naturalWidth >= 2 && image.naturalHeight >= 2) {
          const luma = lumaFromDrawable(image);
          if (luma) acceptLuma(luma);
          else setError('无法分析图片画面。');
        } else {
          setError('图片尺寸过小，无法分析。');
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    image.onerror = (): void => {
      URL.revokeObjectURL(url);
      setError('图片无法解码。');
    };
    image.src = url;
  };

  const activeRoom = rooms.find((room) => room.key === activeRoomKey) ?? rooms[0];
  const activeSlots = activeRoom ? slotsOf(activeRoom) : [];
  const activeSlot = activeSlots.find((slot) => slot.id === activeSlotId)
    ?? activeSlots.find((slot) => !activeRoom?.shots.some((shot) => shot.slotId === slot.id));
  const status = captureStatus({
    consent,
    rooms: rooms.map((room) => ({
      name: room.name, kind: room.kind, hint: hintOf(room), shots: room.shots,
      widthM: parsePositive(room.width).value, depthM: parsePositive(room.depth).value,
    })),
  });

  const generateDraft = (): void => {
    try {
      const parsed = rooms.map((room) => ({ room, width: parsePositive(room.width), depth: parsePositive(room.depth) }));
      const invalid = parsed.find((item) => item.width.invalid || item.depth.invalid);
      if (invalid) {
        setError(`房间「${invalid.room.name}」的尺寸必须是大于 0 的数字。`);
        return;
      }
      const scene = draftSceneFromCapture({
        consent,
        rooms: parsed.map(({ room, width, depth }) => ({
          name: room.name, kind: room.kind, hint: hintOf(room),
          ...(width.value === undefined ? {} : { widthM: width.value }),
          ...(depth.value === undefined ? {} : { depthM: depth.value }),
          shots: room.shots,
        })),
      });
      setError(null);
      setMessage(`已生成初稿：${scene.rooms.length} 个房间；几何来自录入尺寸或默认值（非照片自动量测），来源/置信度已写入，可继续在 2D 描线中校正。`);
      onScene(scene);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const resetAll = (): void => {
    stopCamera();
    setRooms([]);
    setActiveRoomKey(null);
    setActiveSlotId(null);
    setLiveQuality(null);
    setError(null);
    setMessage('采集数据已清除，临时画面全部释放。');
  };

  return (
    <section className="card">
      <h2><span>引导拍照采集（本地）</span></h2>
      <label className="switch">
        <input type="checkbox" checked={consent} onChange={(event) => toggleConsent(event.target.checked)} />
        同意在本机摄像头/照片上做端侧质量检查（不上传、不保存照片）
      </label>
      <div className="row wrap">
        <button type="button" onClick={addRoom}>添加房间</button>
        {cameraOn
          ? <button type="button" onClick={stopCamera}>关闭摄像头</button>
          : <button type="button" disabled={!consent} onClick={() => void startCamera()}>开启本机摄像头</button>}
        <button type="button" disabled={!consent} onClick={() => pickerRef.current?.click()}>本地拍照 / 选图</button>
        <input ref={pickerRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={onFile} />
        <button type="button" onClick={resetAll}>清除采集数据</button>
      </div>
      {message && <p className="hint">{message}</p>}
      {error && <p className="hint bad">{error}</p>}
      {consent && (
        <video ref={videoRef} className="capture-video" muted playsInline style={{ display: cameraOn ? 'block' : 'none' }} />
      )}

      {rooms.length === 0 && <p className="hint">先添加房间；每个房间会自动生成 8–12 个关键视角（概览、四角、四墙，按门窗/家具追加洞口与家具视角）。</p>}
      {rooms.length > 0 && (
        <p className="hint">
          进度：{status.capturedSlots} / {status.totalSlots} 个视角；{status.complete ? '清单已完成。' : `尚缺 ${status.missing.length} 项。`}
          遗漏示例：{status.missing.slice(0, 4).map((item) => `${item.roomName}·${item.label}`).join('、') || '无'}
        </p>
      )}
      {status.overlapWarnings.map((line) => <p className="hint bad" key={line}>{line}</p>)}
      {status.warnings.map((line) => <p className="hint" key={line}>{line}</p>)}

      {rooms.map((room) => {
        const slots = slotsOf(room);
        const captured = new Set(room.shots.map((shot) => shot.slotId));
        const isActive = activeRoom?.key === room.key;
        return (
          <div className={`box${isActive ? ' capture-active' : ''}`} key={room.key}>
            <div className="underlay-row">
              <input type="text" aria-label="房间名称" value={room.name} onChange={(event) => updateRoom(room.key, { name: event.target.value })} />
              <select aria-label="房间类型" value={room.kind} onChange={(event) => updateRoom(room.key, { kind: event.target.value as RoomKind })}>
                {ROOM_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}
              </select>
              <button type="button" onClick={() => { setActiveRoomKey(room.key); setActiveSlotId(null); }}>设为当前</button>
              <button type="button" onClick={() => removeRoom(room.key)}>删除</button>
            </div>
            <div className="underlay-row">
              <label className="hint">门<input type="number" min={0} max={2} value={room.doors} onChange={(event) => updateRoom(room.key, { doors: Math.max(0, Math.min(2, Number(event.target.value) || 0)) })} /></label>
              <label className="hint">窗<input type="number" min={0} max={1} value={room.windows} onChange={(event) => updateRoom(room.key, { windows: Math.max(0, Math.min(1, Number(event.target.value) || 0)) })} /></label>
              <label className="switch"><input type="checkbox" checked={room.furniture} onChange={(event) => updateRoom(room.key, { furniture: event.target.checked })} />主要家具</label>
              <input type="number" min={0.1} step={0.1} placeholder="实测宽(m)" value={room.width} onChange={(event) => updateRoom(room.key, { width: event.target.value })} />
              <input type="number" min={0.1} step={0.1} placeholder="实测进深(m)" value={room.depth} onChange={(event) => updateRoom(room.key, { depth: event.target.value })} />
            </div>
            <p className="hint">已拍 {captured.size}/{slots.length}。点击视角后拍摄；模糊/过暗/过亮/重叠会被拦下。</p>
            <div className="capture-slots">
              {slots.map((slot) => {
                const saved = room.shots.find((shot) => shot.slotId === slot.id);
                return (
                  <button
                    key={slot.id}
                    type="button"
                    className={`capture-slot${activeSlot?.id === slot.id && isActive ? ' on' : ''}${saved ? ' done' : ''}`}
                    onClick={() => { setActiveRoomKey(room.key); setActiveSlotId(slot.id); setError(null); }}
                    title={saved ? shotMeta(saved) : slot.hint}
                  >
                    {saved ? '✓ ' : ''}{slot.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {activeRoom && activeSlot && (
        <div className="box">
          <b>当前视角：{activeRoom.name} · {activeSlot.label}</b>
          <p className="hint">{activeSlot.hint}</p>
          {consent && (
            <>
              {cameraOn && (
                <p className={`hint${liveQuality && !liveQuality.ok ? ' bad' : ''}`}>
                  {liveQuality
                    ? `实时：亮度 ${liveQuality.meanLuma}，清晰度 ${liveQuality.sharpness}${liveQuality.ok ? '，可拍摄。' : `，${liveQuality.warnings.join(' ')}`}`
                    : '正在取景……'}
                </p>
              )}
              <div className="row wrap">
                <button type="button" className="primary" disabled={!cameraOn} onClick={captureVideo}>拍摄当前视角</button>
                <button type="button" onClick={() => pickerRef.current?.click()}>用本地拍照/选图计入</button>
              </div>
            </>
          )}
        </div>
      )}

      <button type="button" className="primary wide" disabled={!consent || rooms.length === 0} onClick={generateDraft}>
        生成可校正初稿并送入规划器
      </button>
      <p className="hint">
        说明：照片只在浏览器内存里做清晰度/明暗/重叠检查，不上传、不写入磁盘、分析后立即释放；几何仅来自你录入的实测尺寸或明确标注的默认值，不从照片自动量测（需 CV/深度模型，本版未提供），生成后可在 2D 描线中继续校正。
      </p>
    </section>
  );
}
