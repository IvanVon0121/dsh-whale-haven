import { randomUUID } from 'node:crypto';
import type { WhaleView } from '../../contracts.js';
import {
  applyRoomCommand, createRoom, furnitureCatalog, markRoomSaved, undoRoom, validateRoom, type RoomState,
} from '../../domain/Room.js';
import type { StoreAccess } from '../../domain/Storage.js';
import type { Enqueue, Handlers } from './ActionRouter.js';

export interface RoomRenderer {
  render(state: RoomState): Promise<string>;
}

/** Legacy layout, separate from the live 3D scene. Keep its undo stack and v1 save format. */
export class RoomActions {
  private room!: RoomState;

  constructor(private readonly store: Pick<StoreAccess, 'read' | 'write'>, private readonly renderer: RoomRenderer) {}

  async load(): Promise<RoomState> {
    this.room = validateRoom(await this.store.read('room/state', createRoom()));
    return this.room;
  }

  get dirty() { return this.room.savedRevision !== this.room.revision; }

  async view(): Promise<WhaleView['room']> {
    const furniture = this.room.furniture.map(({ id, kind, x, y }) => {
      const { width, height } = furnitureCatalog[kind];
      return { id, type: kind, x, y, bounds: { minX: width / 2, maxX: 840 - width / 2, minY: 210, maxY: 420 - height / 2 } };
    });
    return { furniture, canUndo: !!this.room.undo.length, dirty: this.dirty, svg: await this.renderer.render(structuredClone(this.room)) };
  }

  handlers(queue: Enqueue): Handlers<'room'> {
    return {
      'room.add': a => queue(() => {
        this.room = applyRoomCommand(this.room, { type: 'add', id: `f-${randomUUID().slice(0, 8)}`, kind: a.kind, x: 420, y: 315 });
      }),
      'room.move': a => queue(() => {
        this.room = applyRoomCommand(this.room, { type: 'move', id: a.id, x: a.x, y: a.y });
      }),
      'room.remove': a => queue(() => { this.room = applyRoomCommand(this.room, { type: 'remove', id: a.id }); }),
      'room.undo': () => queue(() => { this.room = undoRoom(this.room); }),
      'room.save': () => queue(async () => {
        const next = markRoomSaved(this.room);
        await this.store.write('room/state', next);
        this.room = next;
        return '小屋已可靠保存。';
      }),
    };
  }
}
