import { validateRoom, type RoomState } from './Room.js';

export interface PointXZ { x: number; z: number }
export interface BoundsXZ { minX: number; maxX: number; minZ: number; maxZ: number }
export type QuarterTurn = 0 | 90 | 180 | 270;
export type Room3DFurnitureKind = keyof typeof catalog;
export const roomInteractions = ['chat', 'journal', 'learning', 'rest', 'lighting', 'sing'] as const;
export type RoomInteraction = typeof roomInteractions[number];
export interface Furniture3D extends PointXZ { id: string; kind: Room3DFurnitureKind; rotation: QuarterTurn }
export interface FurnitureSpec { label: string; width: number; depth: number; height: number; color: string; blocking: boolean; interaction?: RoomInteraction; approach?: 'reading' }
export interface Room3DState {
  version: 2; coordinateSystem: 'meters-xz'; revision: number; savedRevision: number;
  furniture: Furniture3D[]; character: PointXZ & { facing: number }; lighting: 'day' | 'evening';
  undo: Furniture3D[][]; legacyLayout?: RoomState; migrationNotes?: string[];
}
export interface RoomEditSession { baseRevision: number; baseline: Room3DState; draft: Room3DState }
export type Room3DCommand = { type: 'add'; item: Furniture3D } | { type: 'move'; id: string; x: number; z: number }
  | { type: 'rotate'; id: string; rotation: QuarterTurn } | { type: 'remove'; id: string };
export interface RoomHotspot extends PointXZ { id: string; furnitureId?: string; interaction: RoomInteraction; label: string; radius: number }
export interface RoomRegion { id: 'living' | 'bedroom' | 'balcony'; label: string; bounds: BoundsXZ; floorColor: string }
export interface RoomWall extends BoundsXZ { id: string; height: number; color: string }

export const ROOM_BOUNDS: Readonly<BoundsXZ> = { minX: -9, maxX: 9, minZ: -6, maxZ: 6 };
export const CHARACTER_RADIUS = 0.24;
export const NAVIGATION_GRID = 0.25;
export const ROOM_REGIONS: readonly RoomRegion[] = [
  { id: 'living', label: '客厅 / 书桌', bounds: { minX: -9, maxX: 1, minZ: -6, maxZ: 6 }, floorColor: '#d8bc96' },
  { id: 'bedroom', label: '卧室', bounds: { minX: 1, maxX: 9, minZ: -6, maxZ: 1 }, floorColor: '#e8d6bd' },
  { id: 'balcony', label: '阳台', bounds: { minX: 1, maxX: 9, minZ: 1, maxZ: 6 }, floorColor: '#b6c6be' },
];
// Collision and renderer share actual wall boxes. Gaps are doorways, not invisible portals.
export const ROOM_WALLS: readonly RoomWall[] = [
  { id: 'living-bedroom-north', minX: 0.9, maxX: 1.1, minZ: -6, maxZ: -1, height: 2.5, color: '#e8dfd0' },
  { id: 'living-partition-middle', minX: 0.9, maxX: 1.1, minZ: 1, maxZ: 3, height: 2.5, color: '#e8dfd0' },
  { id: 'living-balcony-south', minX: 0.9, maxX: 1.1, minZ: 4.5, maxZ: 6, height: 1.3, color: '#e8dfd0' },
  { id: 'bedroom-balcony-west', minX: 1, maxX: 5, minZ: 0.9, maxZ: 1.1, height: 2.5, color: '#e8dfd0' },
  { id: 'bedroom-balcony-east', minX: 6.5, maxX: 9, minZ: 0.9, maxZ: 1.1, height: 2.5, color: '#e8dfd0' },
];
export const ROOM_DOORS: readonly { id: string; from: RoomRegion['id']; to: RoomRegion['id']; bounds: BoundsXZ }[] = [
  { id: 'living-bedroom', from: 'living', to: 'bedroom', bounds: { minX: 0.9, maxX: 1.1, minZ: -1, maxZ: 1 } },
  { id: 'living-balcony', from: 'living', to: 'balcony', bounds: { minX: 0.9, maxX: 1.1, minZ: 3, maxZ: 4.5 } },
  { id: 'bedroom-balcony', from: 'bedroom', to: 'balcony', bounds: { minX: 5, maxX: 6.5, minZ: 0.9, maxZ: 1.1 } },
];
const catalog = {
  desk: { label: '书桌', width: 2.2, depth: 1.1, height: 0.82, color: '#ae825d', blocking: true, interaction: 'chat' },
  bookshelf: { label: '书架', width: 1.2, depth: 0.55, height: 1.9, color: '#a87f5d', blocking: true, interaction: 'journal', approach: 'reading' },
  board: { label: '公告板', width: 0.45, depth: 1.35, height: 1.7, color: '#b9a182', blocking: true, interaction: 'learning' },
  bed: { label: '床', width: 2.3, depth: 3.2, height: 0.62, color: '#a2bdc9', blocking: true, interaction: 'rest' },
  lamp: { label: '台灯', width: 0.55, depth: 0.55, height: 1.25, color: '#dfb86c', blocking: true, interaction: 'lighting' },
  plant: { label: '绿植', width: 0.7, depth: 0.7, height: 1.2, color: '#749783', blocking: true },
  rug: { label: '地毯', width: 3.4, depth: 2.2, height: 0.025, color: '#b6c3bc', blocking: false },
  shell: { label: '贝壳', width: 0.6, depth: 0.45, height: 0.3, color: '#d2a6a1', blocking: false },
  books: { label: '书本', width: 0.65, depth: 0.5, height: 0.35, color: '#bb8973', blocking: false },
  sofa: { label: '沙发', width: 2.8, depth: 1.05, height: 0.85, color: '#b9c8ba', blocking: true },
  table: { label: '小桌', width: 1.1, depth: 0.8, height: 0.5, color: '#bd9872', blocking: true },
  tv: { label: '电视（布景）', width: 1.5, depth: 0.4, height: 1.2, color: '#46616d', blocking: true },
} satisfies Record<string, FurnitureSpec>;
export const furniture3DCatalog: Readonly<Record<Room3DFurnitureKind, FurnitureSpec>> = catalog;
const clone = <T>(value: T): T => structuredClone(value);
const finitePoint = (point: PointXZ): boolean => !!point && Number.isFinite(point.x) && Number.isFinite(point.z);
export function isInsideBounds(point: PointXZ, bounds: BoundsXZ = ROOM_BOUNDS, margin = 0): boolean {
  return finitePoint(point) && point.x >= bounds.minX + margin && point.x <= bounds.maxX - margin && point.z >= bounds.minZ + margin && point.z <= bounds.maxZ - margin;
}
export function furnitureBounds(item: Furniture3D): BoundsXZ {
  const spec = furniture3DCatalog[item.kind];
  if (!Object.hasOwn(furniture3DCatalog, item.kind)) throw new Error('ROOM3D_UNKNOWN_KIND: 未知家具类型。');
  const rotated = item.rotation === 90 || item.rotation === 270;
  const width = rotated ? spec.depth : spec.width, depth = rotated ? spec.width : spec.depth;
  return { minX: item.x - width / 2, maxX: item.x + width / 2, minZ: item.z - depth / 2, maxZ: item.z + depth / 2 };
}
export function boundsOverlap(a: BoundsXZ, b: BoundsXZ, gap = 0): boolean {
  return a.minX < b.maxX + gap && a.maxX > b.minX - gap && a.minZ < b.maxZ + gap && a.maxZ > b.minZ - gap;
}
function circleHitsBox(point: PointXZ, radius: number, box: BoundsXZ): boolean {
  const x = Math.max(box.minX, Math.min(box.maxX, point.x)), z = Math.max(box.minZ, Math.min(box.maxZ, point.z));
  return (point.x - x) ** 2 + (point.z - z) ** 2 < radius ** 2 - 1e-10 || (radius === 0 && isInsideBounds(point, box));
}
export function isPositionWalkable(room: Pick<Room3DState, 'furniture'>, point: PointXZ, radius = CHARACTER_RADIUS): boolean {
  if (!Number.isFinite(radius) || radius < 0 || !isInsideBounds(point, ROOM_BOUNDS, radius)) return false;
  if (ROOM_WALLS.some(wall => circleHitsBox(point, radius, wall))) return false;
  return !room.furniture.some(item => furniture3DCatalog[item.kind]?.blocking && circleHitsBox(point, radius, furnitureBounds(item)));
}
function validateFurniture(items: Furniture3D[]): void {
  if (!Array.isArray(items) || items.length > 24) throw new Error('ROOM3D_ITEMS_INVALID: 房间最多放置24件家具。');
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || !/^[a-z][a-z0-9-]{0,59}$/.test(item.id) || seen.has(item.id) || !finitePoint(item) || ![0, 90, 180, 270].includes(item.rotation) || typeof item.kind !== 'string' || !Object.hasOwn(furniture3DCatalog, item.kind)) throw new Error('ROOM3D_ITEM_INVALID: 家具标识、坐标或旋转角度无效。');
    seen.add(item.id); const box = furnitureBounds(item);
    if (box.minX < ROOM_BOUNDS.minX || box.maxX > ROOM_BOUNDS.maxX || box.minZ < ROOM_BOUNDS.minZ || box.maxZ > ROOM_BOUNDS.maxZ || ROOM_WALLS.some(wall => boundsOverlap(box, wall, 0.03))) throw new Error('ROOM3D_FURNITURE_BLOCKED: 家具越过边界或墙体。');
    if (furniture3DCatalog[item.kind].blocking) for (const other of items) if (other !== item && furniture3DCatalog[other.kind]?.blocking && boundsOverlap(box, furnitureBounds(other), 0.04)) throw new Error('ROOM3D_FURNITURE_OVERLAP: 大件家具不能互相重叠。');
  }
}
export function validateRoom3D(value: unknown): Room3DState {
  const state = value as Room3DState;
  if (!state || state.version !== 2 || state.coordinateSystem !== 'meters-xz' || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Number.isSafeInteger(state.savedRevision) || state.savedRevision < 0 || state.savedRevision > state.revision || !['day', 'evening'].includes(state.lighting) || !state.character || !Number.isFinite(state.character.facing) || !Array.isArray(state.undo) || state.undo.length > 40) throw new Error('ROOM3D_INVALID_STATE: 3D房间格式或版本无效。');
  validateFurniture(state.furniture);
  if (!isPositionWalkable(state, state.character)) throw new Error('ROOM3D_CHARACTER_BLOCKED: 角色位置越界或与障碍物相交。');
  for (const previous of state.undo) validateFurniture(previous);
  if (state.legacyLayout) validateRoom(state.legacyLayout);
  if(state.migrationNotes && (!Array.isArray(state.migrationNotes)||state.migrationNotes.length>24||!state.migrationNotes.every(n=>typeof n==='string'&&n.length<=300)))throw new Error('ROOM3D_MIGRATION_INVALID: 迁移说明无效。');
  return clone(state);
}
export function createRoom3D(): Room3DState {
  return { version: 2, coordinateSystem: 'meters-xz', revision: 0, savedRevision: 0, character: { x: -3, z: 1, facing: 0 }, lighting: 'day', undo: [], furniture: [
    { id: 'desk-1', kind: 'desk', x: -5, z: -3, rotation: 0 },
    { id: 'bookshelf-1', kind: 'bookshelf', x: -8, z: -3, rotation: 0 },
    { id: 'board-1', kind: 'board', x: -8, z: 2, rotation: 0 },
    { id: 'bed-1', kind: 'bed', x: 5, z: -3.3, rotation: 0 },
    { id: 'lamp-1', kind: 'lamp', x: -2.5, z: -3.2, rotation: 0 },
    { id: 'plant-1', kind: 'plant', x: 7.5, z: 4.5, rotation: 0 },
    { id: 'rug-1', kind: 'rug', x: -4, z: 2.5, rotation: 0 },
    { id: 'shell-1', kind: 'shell', x: 5.5, z: 4.5, rotation: 0 },
  ] };
}
/** Legacy floor coordinates map into the left living zone, never across the new partition walls. */
export function legacyToWorld(point: { x: number; y: number }): PointXZ {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error('ROOM3D_LEGACY_POINT: 旧坐标无效。');
  return { x: -8.1 + point.x / 840 * 8.2, z: -5 + (point.y - 210) / 210 * 10 };
}
export function worldToLegacy(point: PointXZ): { x: number; y: number } {
  if (!finitePoint(point)) throw new Error('ROOM3D_POINT_INVALID: 新坐标无效。');
  return { x: (point.x + 8.1) / 8.2 * 840, y: 210 + (point.z + 5) / 10 * 210 };
}
export function migrateRoomV1(legacy: RoomState): Room3DState {
  const old = validateRoom(legacy), state = createRoom3D();
  // Retain the complete v1 logical record for rollback. New fixed furniture
  // is independent; old movable pieces are relocated only if their mapped footprint is safe.
  state.legacyLayout = clone(old);
  state.migrationNotes=[];
  for (const item of old.furniture) {
    const current = state.furniture.find(f => f.id === item.id);
    const migratedId=current && current.kind!==item.kind?`legacy-${item.id}`:item.id;
    const candidate: Furniture3D = { id: migratedId, kind: item.kind, ...legacyToWorld(item), rotation: 0 };
    const next = state.furniture.filter(f => f.id !== migratedId);
    const tryState = { ...state, furniture: [...next, candidate] };
    try { validateFurniture(tryState.furniture); if (!isPositionWalkable(tryState, state.character)) throw new Error('character blocked'); state.furniture = tryState.furniture; }
    catch { state.migrationNotes.push(`旧家具 ${item.id} 的平面位置在新场景不可用，保留旧布局备份并采用安全默认布置。`); }
  }
  return validateRoom3D(state);
}
export function applyRoom3DCommand(state: Room3DState, command: Room3DCommand): Room3DState {
  validateRoom3D(state); const furniture = clone(state.furniture);
  if (command.type === 'add') { if (furniture.some(f => f.id === command.item.id)) throw new Error('ROOM3D_DUPLICATE_ID: 家具编号重复。'); furniture.push(clone(command.item)); }
  else {
    const index = furniture.findIndex(item => item.id === command.id); if (index < 0) throw new Error('ROOM3D_ITEM_MISSING: 未找到家具。');
    if (command.type === 'remove') furniture.splice(index, 1);
    else if (command.type === 'move') furniture[index] = { ...furniture[index]!, x: command.x, z: command.z };
    else if (command.type === 'rotate') furniture[index] = { ...furniture[index]!, rotation: command.rotation };
    else throw new Error('ROOM3D_COMMAND_INVALID: 未知家具操作。');
  }
  return validateRoom3D({ ...state, revision: state.revision + 1, furniture, undo: [...state.undo, clone(state.furniture)].slice(-40) });
}
export function undoRoom3D(state: Room3DState): Room3DState {
  validateRoom3D(state); const last = state.undo.at(-1); if (!last) return clone(state);
  return validateRoom3D({ ...state, revision: state.revision + 1, furniture: clone(last), undo: state.undo.slice(0, -1) });
}
export function markRoom3DSaved(state: Room3DState): Room3DState { const next = validateRoom3D(state); return { ...next, savedRevision: next.revision }; }
export function beginRoomEdit(state: Room3DState): RoomEditSession { const next = validateRoom3D(state); return { baseRevision: next.revision, baseline: clone(next), draft: { ...clone(next), undo: [] } }; }
export function applyRoomEdit(session: RoomEditSession, command: Room3DCommand): RoomEditSession { return { ...session, draft: applyRoom3DCommand(session.draft, command) }; }
export function undoRoomEdit(session: RoomEditSession): RoomEditSession { return { ...session, draft: undoRoom3D(session.draft) }; }
export function cancelRoomEdit(session: RoomEditSession): Room3DState { return validateRoom3D(session.baseline); }
export function commitRoomEdit(session: RoomEditSession, current: Room3DState): Room3DState {
  if (current.revision !== session.baseRevision) throw new Error('ROOM3D_EDIT_STALE: 房间已变化，请重新进入布置模式。');
  return markRoom3DSaved({ ...session.draft, undo: [] });
}
function bookshelfReadingApproach(state: Room3DState, item: Furniture3D, fallback: PointXZ[]): PointXZ | undefined {
  const spec = furniture3DCatalog[item.kind], angle = -item.rotation * Math.PI / 180;
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  // Reading uses a seated illustration wider than the walking collision circle.
  // Prefer the open face, then the sides/back when furniture or an outer wall
  // leaves too little room for the head, book and page-turn animation.
  const candidates: PointXZ[] = [];
  for (const face of [
    { x: 0, z: 1, distance: spec.depth / 2 + 1.35 },
    { x: 1, z: 0, distance: spec.width / 2 + 1.35 },
    { x: -1, z: 0, distance: spec.width / 2 + 1.35 },
    { x: 0, z: -1, distance: spec.depth / 2 + 1.35 },
  ]) for (const extra of [0, 0.45]) for (const lateral of [0, 0.9, -0.9, 1.5, -1.5]) {
    const x = face.x * (face.distance + extra) + face.z * lateral;
    const z = face.z * (face.distance + extra) - face.x * lateral;
    candidates.push({ x: item.x + cosine * x + sine * z, z: item.z - sine * x + cosine * z });
  }
  return candidates.find(point => isInsideBounds(point, ROOM_BOUNDS, 1.4) && isPositionWalkable(state, point, 0.7))
    ?? candidates.find(point => isPositionWalkable(state, point, 0.7))
    ?? [...candidates, ...fallback].find(point => isPositionWalkable(state, point));
}
export function hotspotsForRoom(state: Room3DState): RoomHotspot[] {
  const output: RoomHotspot[] = [];
  for (const item of state.furniture) {
    const spec = furniture3DCatalog[item.kind]; if (!spec.interaction) continue;
    // Use a nearby approach point, not the furniture centre. Rotate with the object.
    const box = furnitureBounds(item), candidates: PointXZ[] = [
      { x: item.x, z: box.maxZ + 0.6 }, { x: box.maxX + 0.6, z: item.z },
      { x: box.minX - 0.6, z: item.z }, { x: item.x, z: box.minZ - 0.6 },
    ];
    const approach = spec.approach === 'reading' ? bookshelfReadingApproach(state, item, candidates) : candidates.find(p => isPositionWalkable(state, p));
    if (approach) output.push({ id: `hotspot-${item.id}`, furnitureId: item.id, interaction: spec.interaction, label: spec.label, ...approach, radius: 0.45 });
  }
  output.push({ id: 'hotspot-window', interaction: 'sing', label: '窗边哼歌', x: -4, z: -4.7, radius: 0.45 });
  return output;
}

export function placeRoomCharacter(state:Room3DState,point:PointXZ,facing=state.character.facing):Room3DState{
  if(!Number.isFinite(facing)||!isPositionWalkable(state,point))throw new Error('ROOM3D_CHARACTER_BLOCKED: 角色只能放在可用地面。');
  return validateRoom3D({...state,revision:state.revision+1,character:{x:point.x,z:point.z,facing}});
}
export function setRoom3DLighting(state:Room3DState,lighting:Room3DState['lighting']):Room3DState{
  if(!['day','evening'].includes(lighting))throw new Error('ROOM3D_LIGHTING_INVALID: 未开放的光线设置。');
  return validateRoom3D({...state,revision:state.revision+1,lighting});
}
