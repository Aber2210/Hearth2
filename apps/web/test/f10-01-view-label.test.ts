// F10-01 渲染档位（WU-279，审计 R1-C-09）：页面里的 3D 场景只由状态流与户型数据驱动、不含影像，
// 是语义辅助视图；“实时 3D 重建”指 v0.3 的视觉重建（SRS R17），不得用来称呼它。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('F10-01 the semantic scene is labelled as an auxiliary view, never as a live 3D reconstruction', () => {
  const surfaces: readonly [string, string][] = [
    ['apps/web/src/recon/ReconView.tsx', source('../src/recon/ReconView.tsx')],
    ['apps/web/public/manifest.webmanifest', source('../public/manifest.webmanifest')],
  ];
  for (const [file, text] of surfaces) {
    assert.ok(!text.includes('实时 3D 重建'), `${file} 仍把语义场景称作“实时 3D 重建”`);
    assert.ok(text.includes('辅助视图'), `${file} 应注明这是辅助视图`);
  }
});
