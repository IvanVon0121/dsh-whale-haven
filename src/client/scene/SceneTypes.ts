import type { SceneMotion } from '../../contracts.js';
export type { SceneMotion } from '../../contracts.js';
export interface GroundPoint { x: number; z: number }
export interface SceneFurniture extends GroundPoint { id: string; kind: string; rotation: number }
export interface SceneWall { minX: number; maxX: number; minZ: number; maxZ: number; height?: number }
export interface SceneHotspot extends GroundPoint { id: string; label: string; furnitureId?: string; kind?: string }
export interface SceneRoom {
  revision: number;
  lighting: 'day' | 'evening';
  furniture: readonly SceneFurniture[];
  character: GroundPoint & { facing?: number | string };
}
export interface SceneStatus {
  renderer: 'loading' | 'webgl' | 'fallback';
  assets: 'loading' | 'ready' | 'static' | 'missing' | 'failed';
  message: string;
  fps?: number;
  geometries?: number;
  textures?: number;
  drawCalls?: number;
}
export interface CharacterActivity {
  id: string;
  kind: 'jump' | 'rest' | 'sing' | 'read' | 'view' | 'touch';
  startedAt: number;
  furnitureId?: string;
}
export interface SceneProps {
  room: SceneRoom;
  motion?: SceneMotion;
  walls?: readonly SceneWall[];
  hotspots?: readonly SceneHotspot[];
  editing?: boolean;
  selectedId?: string;
  quality?: 'normal' | 'low';
  mode?: 'auto' | '2d';
  characterActivity?: CharacterActivity;
  weather?: { preset: 'clear' | 'cloudy' | 'rain' | 'snow' | 'thunder'; preview: boolean; label?: string };
  reducedMotion?: boolean;
  className?: string;
  onWalk(point: GroundPoint): void;
  onCharacter(): void;
  onCharacterGrab?(): void;
  onCharacterDrop(point: GroundPoint): void;
  onFurnitureSelect(id: string): void;
  onFurnitureMove(id: string, point: GroundPoint): void;
  onHotspot(id: string): void;
  onMotionEnd?(id: string): void;
  onStatus?(status: SceneStatus): void;
}
export interface SceneRuntime {
  update(props: SceneProps): void;
  rotate(direction: -1 | 1): void;
  zoom(direction: -1 | 1): void;
  focusCharacter(): void;
  setWindowView?(enabled: boolean): void;
  resetCamera(): void;
  dispose(): void;
}

/** Distance interpolation is a view of a validated route, never pathfinding or completion truth. */
export function sampleMotion(motion: SceneMotion | undefined, fallback: GroundPoint, now: number): { point: GroundPoint; moving: boolean; ended: boolean; facing: number } {
  if (!motion || !['moving','walking','running','in-progress'].includes(motion.status) || motion.path.length < 2) return { point: fallback, moving: false, ended: false, facing: 1 };
  const segments = motion.path.slice(1).map((point, index) => Math.hypot(point.x - motion.path[index]!.x, point.z - motion.path[index]!.z));
  const total = segments.reduce((sum, value) => sum + value, 0);
  const elapsed = Math.max(0, (now - motion.startedAt) / 1000);
  let remaining = motion.duration && motion.duration > 0 ? total * elapsed / (motion.duration / 1000) : elapsed * (motion.speed ?? 1.8);
  for (let index = 0; index < segments.length; index++) {
    const size = segments[index]!; const from = motion.path[index]!, to = motion.path[index + 1]!;
    if (remaining <= size && size > 0) { const progress = remaining / size; return { point: { x: from.x + (to.x - from.x) * progress, z: from.z + (to.z - from.z) * progress }, moving: true, ended: false, facing: to.x >= from.x ? 1 : -1 }; }
    remaining -= size;
  }
  const last = motion.path.at(-1)!; const previous = motion.path.at(-2)!;
  return { point: last, moving: false, ended: true, facing: last.x >= previous.x ? 1 : -1 };
}
