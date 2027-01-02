// The live full-colour view (F10): the home built by `model.ts`, a figure for each person where the state stream
// says they are, and the camera. The stream arrives five times a second; figures are moved between arrivals so
// that they glide instead of jumping (F10-02), and quality follows what the device manages (F10-04).

import type { Snapshot, TrackView } from '@hearth/protocol';
import type { PersonView } from '@hearth/sim';
import type { Plan, Scene } from '@hearth/spec';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildHome, disposeGroup, type HomeModel } from './model.ts';
import type { VoxelOverlay, VoxelPalette } from './voxel.ts';
import { buildVoxelLayer, type VoxelLayer } from './voxelLayer.ts';

export type ViewMode = 'top' | 'follow' | 'free';
export type Quality = 'auto' | 'high' | 'medium' | 'low';
type Tier = Exclude<Quality, 'auto'>;

const TIERS: Record<Tier, { pixelRatio: number; shadow: number }> = {
  high: { pixelRatio: 2, shadow: 2048 }, medium: { pixelRatio: 1.5, shadow: 1024 }, low: { pixelRatio: 1, shadow: 0 },
};

const RESIDENT = '#4fc3f7';
const STRANGER = '#ff7043';
const UNKNOWN = '#b0bec5';
/** Someone on the floor after a fall is drawn in red, whatever the hub thinks of their identity (F10-06). */
const FALLEN = '#e53935';

/** How long the last place of someone no longer reported is still shown (F10-03). */
const GHOST_MS = 3000;
/** Arrivals come every 200 ms; the move to a new place takes a little longer so that it never snaps. */
const GLIDE_MS = 240;
/** A jump longer than this is someone else, or an id reused: do not glide across the home. */
const SNAP_M = 2.5;

const ease = (x: number): number => x * x * (3 - 2 * x);

interface Figure {
  group: THREE.Group;
  body: THREE.Mesh;
  head: THREE.Mesh;
  ring: THREE.Mesh;
  paint: THREE.MeshStandardMaterial;
  from: THREE.Vector3;
  to: THREE.Vector3;
  since: number;
  heading: number;
  /** How solid the figure is to be drawn, and how solid it is being drawn just now. */
  opacity: number;
  shown: number;
  reported: boolean;
  lostAt: number | undefined;
}

interface TruthMark {
  group: THREE.Group;
  shape: THREE.Group;
}

export class ReconWorld {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 300);
  private readonly controls: OrbitControls;
  private readonly people = new THREE.Group();
  private readonly truth = new THREE.Group();
  private readonly sun = new THREE.DirectionalLight(0xfff3e0, 1.8);
  private readonly observer: ResizeObserver;
  private readonly figures = new Map<number, Figure>();
  private readonly marks = new Map<string, TruthMark>();
  private readonly look = new THREE.Vector3(0, 0.6, 0);
  private readonly subject = new THREE.Vector3();
  private readonly subjectGoal = new THREE.Vector3();
  private home: HomeModel | null = null;
  private overlayData: VoxelOverlay | null = null;
  private voxelPalette: VoxelPalette = 'default';
  private voxelLayer: VoxelLayer | null = null;
  private sceneData: Scene | null = null;
  /** Height of the tallest wall, so that the top view fits wall tops and not only the floor. */
  private wallTop = 2.7;
  private planData: Plan | null = null;
  private view: ViewMode = 'top';
  private choice: Quality = 'auto';
  private tier: Tier = 'high';
  private cutaway = false;
  private coverage = true;
  private raf = 0;
  private last = 0;
  private frame = 1 / 60;
  private checkedAt = 0;
  private steppedDownAt = 0;
  private calm = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.scene.background = new THREE.Color(0x0f1419);

    this.scene.add(new THREE.HemisphereLight(0xe6eef7, 0x5a4d40, 0.6), new THREE.AmbientLight(0xffffff, 0.12));
    this.sun.castShadow = true;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 80;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(500, 500), new THREE.MeshStandardMaterial({ color: 0x151b21, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.13;
    ground.receiveShadow = true;
    this.scene.add(ground, this.people, this.truth);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 1.5;
    this.controls.maxDistance = 70;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
    this.controls.enabled = false;

    this.camera.position.set(4, 12, 10);
    this.applyQuality();
    this.observer = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.observer.observe(canvas.parentElement);
    this.resize();
    this.aim(true, 0);
    this.raf = requestAnimationFrame(this.loop);
  }

  setScene(scene: Scene): void {
    this.sceneData = scene;
    this.rebuild();
  }

  setPlan(plan: Plan | null): void {
    this.planData = plan;
    this.rebuild();
  }

  /** The newest snapshot, and what really happened when the page knows. */
  update(snapshot: Snapshot, truth: readonly PersonView[]): void {
    const now = performance.now();
    const residents = this.sceneData?.residents ?? [];
    const tracks = [...snapshot.tracks].sort((a, b) => a.id - b.id);
    const lead = tracks.find((t) => t.state === 'confirmed') ?? tracks[0];
    if (lead) this.subjectGoal.set(lead.pos[0], 0, lead.pos[1]);
    for (const figure of this.figures.values()) figure.reported = false;
    for (const track of tracks) {
      // A tentative track that nothing is reporting any more is a false alarm on its way out: not a person to show.
      if (track.state !== 'confirmed' && track.sensors.length === 0) continue;
      let figure = this.figures.get(track.id);
      if (!figure) {
        figure = this.spawn(track, now);
        this.figures.set(track.id, figure);
      }
      figure.reported = true;
      figure.lostAt = undefined;
      figure.from.copy(figure.to);
      figure.to.set(track.pos[0], 0, track.pos[1]);
      if (figure.from.distanceTo(figure.to) > SNAP_M) figure.from.copy(figure.to);
      figure.since = now;
      this.pose(figure, track, residents.find((r) => r.id === track.residentId)?.color);
    }
    // No longer reported: their last place stays for a moment, fading, then goes (F10-03).
    for (const [id, figure] of this.figures) {
      if (figure.reported) continue;
      if (figure.lostAt === undefined) figure.lostAt = now;
      else if (now - figure.lostAt > GHOST_MS) {
        this.people.remove(figure.group);
        disposeGroup(figure.group);
        this.figures.delete(id);
      }
    }
    this.drawTruth(truth);
  }

  setView(view: ViewMode): void {
    const was = this.view;
    this.view = view;
    this.controls.enabled = view === 'free';
    if (view === 'free') {
      this.camera.up.set(0, 1, 0);
      if (was === 'top' && this.home) {
        // Straight above the home is no place to orbit from: step back to the foot of the plan first.
        const { centre, size } = this.home;
        this.camera.position.set(centre.x, Math.max(size.x, size.y) * 0.8 + 2, centre.z + size.y * 0.75 + 3);
      }
      this.look.copy(this.subjectGoal).setY(0.6);
      if (this.home) this.look.copy(this.home.centre).setY(0.6);
      this.controls.target.copy(this.look);
      this.controls.update();
      return;
    }
    this.aim(true, 0);
  }

  setQuality(quality: Quality): void {
    this.choice = quality;
    this.tier = quality === 'auto' ? 'high' : quality;
    this.calm = 0;
    this.applyQuality();
  }

  /** Leave out the upper walls, so that rooms can be looked into from the side. */
  setCutaway(on: boolean): void {
    this.cutaway = on;
    if (this.home) this.home.upper.visible = !on;
  }

  /** Show or hide what each sensor can reach. */
  setCoverage(on: boolean): void {
    this.coverage = on;
    if (this.home) this.home.volumes.visible = on;
  }

  /** Swap in the 3D voxel / coverage heat overlay and toggle its two sub-layers; palette changes rebuild it. */
  setVoxelOverlay(
    overlay: VoxelOverlay | null,
    voxel: boolean,
    heat: boolean,
    palette: VoxelPalette = 'default',
  ): void {
    if (overlay !== this.overlayData || palette !== this.voxelPalette) {
      if (this.voxelLayer) {
        this.scene.remove(this.voxelLayer.group);
        disposeGroup(this.voxelLayer.group);
        this.voxelLayer = null;
      }
      this.overlayData = overlay;
      this.voxelPalette = palette;
      if (overlay) {
        this.voxelLayer = buildVoxelLayer(overlay, palette);
        this.scene.add(this.voxelLayer.group);
      }
    }
    if (this.voxelLayer) {
      this.voxelLayer.voxel.visible = voxel;
      this.voxelLayer.heat.visible = heat;
    }
  }

  /** The view as it stands, for saving or sending on. */
  async exportImage(): Promise<Blob | null> {
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => this.canvas.toBlob(resolve, 'image/png'));
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    this.controls.dispose();
    if (this.home) disposeGroup(this.home.group);
    if (this.voxelLayer) {
      this.scene.remove(this.voxelLayer.group);
      disposeGroup(this.voxelLayer.group);
      this.voxelLayer = null;
    }
    this.overlayData = null;
    for (const figure of this.figures.values()) disposeGroup(figure.group);
    for (const mark of this.marks.values()) disposeGroup(mark.group);
    this.renderer.dispose();
  }

  private spawn(track: TrackView, now: number): Figure {
    const group = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({
      color: UNKNOWN, roughness: 0.55, transparent: true, opacity: 0.9, emissive: UNKNOWN, emissiveIntensity: 0.2,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.5, 5, 12), paint);
    body.castShadow = true;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 10), paint);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.26, 0.34, 28).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: UNKNOWN, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    ring.position.y = 0.02;
    group.add(body, head, ring);
    this.people.add(group);
    const start = new THREE.Vector3(track.pos[0], 0, track.pos[1]);
    group.position.copy(start);
    return { group, body, head, ring, paint, from: start, to: start.clone(), since: now, heading: 0, opacity: 0.9, shown: 0.9, reported: true, lostAt: undefined };
  }

  /** Stand, sit or lie the figure as the track says, in the colour of who it is taken to be. */
  private pose(figure: Figure, track: TrackView, residentColor: string | undefined): void {
    if (track.speed > 0.25) figure.heading = Math.atan2(track.vel[1], track.vel[0]);
    figure.group.rotation.y = -figure.heading;
    const down = track.posture === 'lying' || track.posture === 'fallen';
    if (down) {
      // The long way round, head towards where they were going: on the floor, or on a bed, as high as the hub
      // says the middle of them is (F10-06: in bed, on top of the bed, not inside it).
      figure.body.rotation.z = -Math.PI / 2;
      const lift = Math.min(1.1, Math.max(0.17, track.heightM));
      figure.body.position.set(0.04, lift, 0);
      figure.head.position.set(0.52, lift - 0.05, 0);
    } else {
      figure.body.rotation.z = 0;
      const centre = Math.min(1.05, Math.max(0.62, track.heightM));
      figure.body.position.set(0, centre, 0);
      figure.head.position.set(0, centre + 0.46, 0);
    }
    // Named by the rule for a home with one resident, the figure takes that resident's colour (F5-04).
    const colour = track.posture === 'fallen' ? FALLEN
      : track.identity === 'stranger' ? STRANGER
        : (residentColor ?? (track.identity === 'resident' ? RESIDENT : UNKNOWN));
    figure.paint.color.set(colour);
    figure.paint.emissive.set(colour);
    (figure.ring.material as THREE.MeshBasicMaterial).color.set(colour);
    // How sure the hub is shows as how solid the figure is; someone still being proved is faint.
    figure.opacity = track.state === 'tentative' ? 0.38 : 0.5 + 0.5 * Math.min(1, Math.max(0, track.confidence));
  }

  /** The overlay for what really happened: a pale outline where the script put each person. */
  private drawTruth(people: readonly PersonView[]): void {
    const live = new Set<string>();
    for (const person of people) {
      live.add(person.id);
      let mark = this.marks.get(person.id);
      if (!mark) {
        const shape = new THREE.Group();
        shape.add(
          new THREE.Mesh(new THREE.CapsuleGeometry(0.21, 0.52, 4, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false })),
          new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.52, 4, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5 })),
        );
        const group = new THREE.Group();
        group.add(shape);
        this.truth.add(group);
        mark = { group, shape };
        this.marks.set(person.id, mark);
      }
      mark.group.position.set(person.pos[0], 0, person.pos[1]);
      const down = person.posture === 'lying' || person.posture === 'fallen';
      mark.shape.rotation.z = down ? -Math.PI / 2 : 0;
      mark.shape.position.set(down ? 0.04 : 0, Math.max(down ? 0.22 : 0.3, person.heightM), 0);
    }
    for (const [id, mark] of this.marks) {
      if (live.has(id)) continue;
      this.truth.remove(mark.group);
      disposeGroup(mark.group);
      this.marks.delete(id);
    }
  }

  private rebuild(): void {
    const scene = this.sceneData;
    if (!scene) return;
    if (this.home) {
      this.scene.remove(this.home.group);
      disposeGroup(this.home.group);
    }
    this.home = buildHome(scene, this.planData);
    this.scene.add(this.home.group);
    this.wallTop = scene.walls.reduce((tallest, wall) => Math.max(tallest, wall.heightM), 2.7);
    this.home.upper.visible = !this.cutaway;
    this.home.volumes.visible = this.coverage;
    const { centre, size } = this.home;
    this.subjectGoal.copy(centre);
    this.sun.position.set(centre.x - size.x * 0.45, Math.max(size.x, size.y) * 1.5 + 4, centre.z + size.y * 0.55);
    this.sun.target.position.copy(centre);
    const half = Math.max(size.x, size.y) * 0.8 + 1;
    const frustum = this.sun.shadow.camera;
    frustum.left = -half;
    frustum.right = half;
    frustum.top = half;
    frustum.bottom = -half;
    frustum.updateProjectionMatrix();
    if (this.view !== 'free') this.aim(true, 0);
  }

  /** Put the camera where the view asked for it. The free view is left to whoever is dragging. */
  private aim(snap: boolean, dt: number): void {
    const home = this.home;
    const centre = home?.centre ?? new THREE.Vector3();
    const size = home?.size ?? new THREE.Vector2(10, 8);
    const goal = new THREE.Vector3();
    const look = new THREE.Vector3();
    const up = new THREE.Vector3();
    if (this.view === 'top') {
      // High enough that the whole home is in the picture, wall tops included, whichever way the window is longer.
      const half = Math.tan((this.camera.fov * Math.PI) / 360);
      const reach = Math.max((size.y / 2 + 1.2) / half, (size.x / 2 + 1.2) / (half * this.camera.aspect));
      look.copy(centre);
      goal.set(centre.x, this.wallTop + reach, centre.z);
      up.set(0, 0, -1);
    } else {
      up.set(0, 1, 0);
      look.copy(this.subject).setY(0.7);
      goal.copy(look).add(new THREE.Vector3(0, 3.1, 4.3));
    }
    const k = snap ? 1 : 1 - Math.exp(-dt * 5);
    this.subject.lerp(this.subjectGoal, k);
    if (this.view !== 'top') look.copy(this.subject).setY(0.7);
    this.camera.position.lerp(goal, k);
    this.look.lerp(look, k);
    this.camera.up.copy(up);
    this.camera.lookAt(this.look);
  }

  private applyQuality(): void {
    const spec = TIERS[this.choice === 'auto' ? this.tier : this.choice];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, spec.pixelRatio));
    const shadows = spec.shadow > 0;
    this.renderer.shadowMap.enabled = shadows;
    this.sun.castShadow = shadows;
    if (shadows) {
      this.sun.shadow.mapSize.set(spec.shadow, spec.shadow);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }
    // Shadows on or off changes how every surface is drawn: have them all drawn anew.
    this.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.needsUpdate = true;
    });
  }

  /** In the automatic setting, step down when frames run long and back up once they have been short a while. */
  private followLoad(now: number): void {
    if (this.choice !== 'auto' || now - this.checkedAt < 1500) return;
    this.checkedAt = now;
    const ms = this.frame * 1000;
    if (ms > 40 && this.tier !== 'low') {
      this.tier = this.tier === 'high' ? 'medium' : 'low';
      this.steppedDownAt = now;
      this.calm = 0;
      this.applyQuality();
    } else if (ms < 17 && this.tier !== 'high') {
      this.calm += 1;
      // Half a minute of short frames before trying the higher step again, so that it does not flip-flop.
      if (this.calm >= 4 && now - this.steppedDownAt > 30_000) {
        this.tier = this.tier === 'low' ? 'medium' : 'high';
        this.calm = 0;
        this.applyQuality();
      }
    } else this.calm = 0;
  }

  private resize(): void {
    const box = this.canvas.parentElement;
    const width = Math.max(1, box?.clientWidth ?? this.canvas.clientWidth);
    const height = Math.max(1, box?.clientHeight ?? this.canvas.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.view === 'top') this.aim(true, 0);
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.1, (now - this.last) / 1000 || 1 / 60);
    this.last = now;
    this.frame += (dt - this.frame) * 0.05;
    for (const figure of this.figures.values()) {
      figure.group.position.lerpVectors(figure.from, figure.to, ease(Math.min(1, (now - figure.since) / GLIDE_MS)));
      // Confidence comes and goes from one reading to the next: ease towards it instead of blinking.
      figure.shown += (figure.opacity - figure.shown) * Math.min(1, dt * 6);
      const fading = figure.lostAt === undefined ? 1 : 1 - (now - figure.lostAt) / GHOST_MS;
      figure.paint.opacity = figure.shown * fading;
      (figure.ring.material as THREE.MeshBasicMaterial).opacity = 0.55 * fading;
    }
    if (this.view === 'free') this.controls.update();
    else this.aim(false, dt);
    this.followLoad(now);
    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this.loop);
  };
}
