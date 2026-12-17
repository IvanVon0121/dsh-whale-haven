import { isPositionWalkable, ROOM_REGIONS, type RoomHotspot } from './Room3D.js';
import type { RoomHotspotProvider } from './RoomHotspotExtensions.js';

/** A local extension: walking to a balcony keepsake reuses the existing rest action. */
export const balconyRestHotspot: RoomHotspotProvider = {
  id: 'balcony-shell-rest',
  provide(room) {
    const bounds = ROOM_REGIONS.find(region => region.id === 'balcony')!.bounds;
    const shell = room.furniture.find(item => item.kind === 'shell' && item.x > bounds.minX && item.x < bounds.maxX && item.z > bounds.minZ && item.z < bounds.maxZ);
    if (!shell) return [];
    const approach = [{ x: shell.x, z: shell.z - 0.7 }, { x: shell.x - 0.7, z: shell.z }, { x: shell.x + 0.7, z: shell.z }, { x: shell.x, z: shell.z + 0.7 }]
      .find(point => point.x > bounds.minX && point.x < bounds.maxX && point.z > bounds.minZ && point.z < bounds.maxZ && isPositionWalkable(room, point));
    if (!approach) return [];
    const hotspot: RoomHotspot = { id: 'balcony-shell-rest', furnitureId: shell.id, interaction: 'rest', label: '阳台贝壳小憩', radius: 0.45, ...approach };
    return [hotspot];
  },
};
