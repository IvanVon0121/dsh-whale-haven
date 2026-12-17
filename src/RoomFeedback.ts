import { furniture3DCatalog, type Room3DState, type RoomInteraction, type Room3DFurnitureKind } from './domain/Room3D.js';
import type { SceneInteractionEvent } from './contracts.js';

/** Both hosts interpret the same completed interaction. No network or storage work here. */
interface Feedback {
  panel?: 'chat' | 'journal' | 'learning';
  lighting?: boolean;
  activity?: 'read' | 'rest' | 'sing';
  notice?: string;
}
type Reaction = (kind?: Room3DFurnitureKind) => Feedback;
const reactions: Record<RoomInteraction, Reaction> = {
  chat: () => ({ panel: 'chat' }),
  journal: kind => kind && furniture3DCatalog[kind]?.approach === 'reading' ? { activity: 'read' } : { panel: 'journal' },
  learning: () => ({ panel: 'learning' }),
  lighting: () => ({ lighting: true }),
  rest: kind => ({ activity: 'rest', notice: kind === 'bed'
    ? '大肥鱼在床上盖好被子，安静休息了。' : '大肥鱼在选定的位置轻轻歇了一会儿。' }),
  sing: () => ({ activity: 'sing', notice: '大肥鱼在窗边轻轻哼歌。默认静音，可在窗外设置开启本地旋律。' }),
};

export function roomFeedback(event: SceneInteractionEvent, room: Room3DState): Feedback {
  const kind = room.furniture.find(item => item.id === event.furnitureId)?.kind;
  return Object.hasOwn(reactions, event.interaction) ? reactions[event.interaction](kind) : {};
}
