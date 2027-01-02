// AR scan import panel (F16-03 / WU-156 / WU-167): pick or drop a locally exported RoomPlan/ARCore JSON
// file after explicit local-processing consent and turn it into the planner's custom Scene. The file text
// is parsed in memory only and dropped right after; nothing is uploaded or retained. A synthetic sample can
// be loaded under the same consent for trying the flow; real-device AR capture remains unimplemented.
import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { CareProfile, Scene } from '@hearth/spec';
import { importArScanJson, type ArImportResult } from './arImport.ts';
import {
  AR_IMPORT_DRAG_HINT, AR_IMPORT_SAMPLE_DESC, AR_IMPORT_SAMPLE_JSON, AR_IMPORT_SAMPLE_NAME, arImportErrorMessage,
  checkArImportFile, describeArImportResult,
} from './arImportView.ts';

const CONSENT_ERROR = '请先勾选确认：AR 扫描文件仅在浏览器本地解析，不上传、不保留原始文件。';

export function ArImportPanel({ profile, onScene }: {
  profile: CareProfile;
  onScene: (scene: Scene) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);

  const run = async (read: () => Promise<string>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const text = await read();
      const result: ArImportResult = importArScanJson(text, { consent: true, profile });
      setSummary(describeArImportResult(result));
      setWarnings(result.warnings);
      onScene(result.scene);
    } catch (cause) {
      setError(arImportErrorMessage(cause));
      setSummary(null);
      setWarnings([]);
    } finally {
      setBusy(false);
    }
  };

  const acceptFile = (file: File): void => {
    if (!consent) {
      setError(CONSENT_ERROR);
      return;
    }
    const check = checkArImportFile(file);
    if (!check.ok) {
      setError(check.error);
      setSummary(null);
      setWarnings([]);
      return;
    }
    void run(() => file.text());
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) acceptFile(file);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragOver(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (file) acceptFile(file);
  };

  const loadSample = (): void => {
    if (!consent) {
      setError(CONSENT_ERROR);
      return;
    }
    void run(() => Promise.resolve(AR_IMPORT_SAMPLE_JSON));
  };

  const downloadSample = (): void => {
    const blob = new Blob([AR_IMPORT_SAMPLE_JSON], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = AR_IMPORT_SAMPLE_NAME;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="box"
      style={dragOver ? { outline: '2px dashed #64b5f6', outlineOffset: 2 } : undefined}
      onDragOver={(event) => {
        event.preventDefault();
        if (consent && !busy) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <b>导入 AR 扫描（RoomPlan / ARCore 导出 JSON）</b>
      <p className="hint">
        读取原生 AR 应用导出的 RoomPlan（cm）或 ARCore（m）JSON，转为本地户型并标注 ar-measure 低置信度来源；不是测绘级，需在 2D 中人工校正。本页不接入手机 AR 实时采集。
      </p>
      <p className="hint">{AR_IMPORT_DRAG_HINT}</p>
      <label className="switch">
        <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        我确认仅在本地解析 AR 文件（不上传、不保存原文件）
      </label>
      <div className="row wrap">
        <button type="button" disabled={!consent || busy} onClick={() => picker.current?.click()}>
          {busy ? '解析中……' : '选择 AR 扫描 JSON'}
        </button>
        <button type="button" disabled={!consent || busy} onClick={loadSample} title={AR_IMPORT_SAMPLE_DESC}>
          载入内置样例
        </button>
        <button type="button" disabled={busy} onClick={downloadSample} title="下载内置合成 ARCore 样例 JSON（非真实户型，可配合拖放或选择文件体验导入）">
          下载内置样例 JSON
        </button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          disabled={busy}
          style={{ display: 'none' }}
          onChange={onFile}
        />
      </div>
      <p className="hint">{AR_IMPORT_SAMPLE_DESC}</p>
      {error !== null && <p className="hint bad">{error}</p>}
      {summary !== null && <p className="hint">{summary}</p>}
      {warnings.length > 0 && (
        <ul className="family-reasons">
          {warnings.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="hint">
        当前侧重：{profile === 'elderly' ? '健康看护' : profile === 'security' ? '安防' : '两者兼顾'}；导入后可在画布查看并继续“三维自适应布点”。
      </p>
    </div>
  );
}
