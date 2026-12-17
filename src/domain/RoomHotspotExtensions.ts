import { balconyRestHotspot } from './BalconyRestHotspot.js';
import { roomInteractions, hotspotsForRoom, isPositionWalkable, type Room3DState, type RoomHotspot } from './Room3D.js';

/** A provider proposes local points. It never receives a live room, model or command executor. */
export interface RoomHotspotProvider {
  readonly id: string;
  provide(room: Readonly<Room3DState>): readonly RoomHotspot[];
}
export const roomHotspotProviders: readonly RoomHotspotProvider[] = [balconyRestHotspot];

export function validateExtraHotspots(room: Room3DState, extra: readonly RoomHotspot[]): RoomHotspot[] {
  if (!Array.isArray(extra) || extra.length > 24) throw new Error('ROOM_HOTSPOT_INVALID: 扩展热点数量无效。');
  const seen = new Set(hotspotsForRoom(room).map(h => h.id));
  for (const h of extra) {
    if (!h || typeof h.id !== 'string' || !/^[a-z][a-z0-9-]{0,119}$/.test(h.id) || seen.has(h.id)
      || typeof h.label !== 'string' || !h.label.trim() || h.label.length > 120 || !roomInteractions.includes(h.interaction)
      || !Number.isFinite(h.radius) || h.radius < 0.05 || h.radius > 2 || !isPositionWalkable(room, h)
      || (h.furnitureId !== undefined && !room.furniture.some(f => f.id === h.furnitureId))) {
      throw new Error('ROOM_HOTSPOT_INVALID: 扩展热点重复、不可走或契约无效。');
    }
    seen.add(h.id);
  }
  return structuredClone(extra) as RoomHotspot[];
}

/** Authoring tools fail fast. The running scene can report and skip one faulty provider as a unit. */
export function extraRoomHotspots(room: Room3DState, providers: readonly RoomHotspotProvider[] = roomHotspotProviders,
  onFailure?: (error: Error) => void): RoomHotspot[] {
  let accepted: RoomHotspot[] = [];
  const seen = new Set<string>();
  if (providers.length > 12) throw new Error('ROOM_HOTSPOT_PROVIDER_INVALID: 热点提供器数量过多。');
  for (const provider of providers) {
    try {
      if (!provider || typeof provider.id !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(provider.id)
        || seen.has(provider.id) || typeof provider.provide !== 'function') {
        throw new Error('ROOM_HOTSPOT_PROVIDER_INVALID: 热点提供器编号或接口无效。');
      }
      const proposed = provider.provide(structuredClone(room));
      if (!Array.isArray(proposed)) throw new Error('ROOM_HOTSPOT_PROVIDER_INVALID: 提供器没有返回热点数组。');
      if (proposed.length + accepted.length > 24) throw new Error('ROOM_HOTSPOT_INVALID: 扩展热点数量无效。');
      if (proposed.length) accepted = validateExtraHotspots(room, [...accepted, ...proposed]);
      seen.add(provider.id);
    } catch (error) {
      if (!onFailure) throw error;
      onFailure(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return accepted;
}

export function collectRoomHotspots(room: Room3DState, providers: readonly RoomHotspotProvider[] = roomHotspotProviders): RoomHotspot[] {
  return [...hotspotsForRoom(room), ...extraRoomHotspots(room, providers)];
}
