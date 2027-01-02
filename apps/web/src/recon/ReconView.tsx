// The canvas the full-colour view is drawn on, wired to what the session knows (F8-02, F10).
import { useEffect, useRef, useState } from 'react';
import type { Snapshot } from '@hearth/protocol';
import type { PersonView } from '@hearth/sim';
import type { Plan, Scene } from '@hearth/spec';
import { ReconWorld, type Quality, type ViewMode } from './world.ts';
import type { VoxelOverlay, VoxelPalette } from './voxel.ts';

export interface ReconProps {
  scene: Scene | null;
  plan: Plan | null;
  snapshot: Snapshot | null;
  truth: readonly PersonView[];
  view: ViewMode;
  quality: Quality;
  cutaway: boolean;
  coverage: boolean;
  overlay: VoxelOverlay | null;
  showVoxel: boolean;
  showHeat: boolean;
  /** Heat palette for the coverage layer and legend (default or colour-vision-safe). */
  voxelPalette: VoxelPalette;
  /** Called once the view can be drawn, and with null when it is gone. Keep it the same function. */
  onReady: (world: ReconWorld | null) => void;
  waiting: string;
}

export function ReconView({ scene, plan, snapshot, truth, view, quality, cutaway, coverage, overlay, showVoxel, showHeat, voxelPalette, onReady, waiting }: ReconProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [world, setWorld] = useState<ReconWorld | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let made: ReconWorld;
    try {
      made = new ReconWorld(element);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '无法创建 3D 视图');
      return;
    }
    setWorld(made);
    onReady(made);
    return () => {
      onReady(null);
      made.dispose();
      setWorld(null);
    };
  }, [onReady]);

  useEffect(() => {
    if (scene) world?.setScene(scene);
  }, [world, scene]);
  useEffect(() => world?.setPlan(plan), [world, plan]);
  useEffect(() => {
    if (snapshot) world?.update(snapshot, truth);
  }, [world, snapshot, truth]);
  useEffect(() => world?.setView(view), [world, view]);
  useEffect(() => world?.setQuality(quality), [world, quality]);
  useEffect(() => world?.setCutaway(cutaway), [world, cutaway]);
  useEffect(() => world?.setCoverage(coverage), [world, coverage]);
  useEffect(() => world?.setVoxelOverlay(overlay, showVoxel, showHeat, voxelPalette), [world, overlay, showVoxel, showHeat, voxelPalette]);

  return (
    <div className="stage">
      <canvas ref={canvas} className="stage-canvas" aria-label="家里的语义 3D 场景（辅助视图，不含影像）" />
      {failure ? <div className="stage-note">这台设备画不了 3D 视图：{failure}</div> : !scene && <div className="stage-note">{waiting}</div>}
    </div>
  );
}
