import { Circle, Ellipse, Line, Rect, ShapeFactory, SvgDocument, Text } from '../../vendor/svg-editor/api/index.js';
import { SvgCodec } from '../../vendor/svg-editor/api/integration.js';

import { furnitureCatalog, validateRoom, type RoomState } from '../domain/Room.js';

import type { RoomRenderer } from './actions/RoomActions.js';

export class SvgRoomRenderer implements RoomRenderer {
  render(state: RoomState): Promise<string> { return roomSvg(state); }
}

/** The existing Phase 1 public SVG document/shape/codec API serializes the room, not private chat. */
export async function roomSvg(state: RoomState): Promise<string> {
  validateRoom(state);
  const document = new SvgDocument(840, 420);
  document.add(new Rect('wall', 0, 0, 840, 420, '#f3ecdf'));
  document.add(new Rect('floor', 0, 260, 840, 160, '#dfcfb5'));
  document.add(new Rect('window', 304, 48, 232, 174, '#acc6ca'));
  document.add(new Line('window-middle', 420, 48, 420, 222, '#f9f5ed'));
  for (const [i, item] of state.furniture.entries()) {
    const spec = furnitureCatalog[item.kind];
    const shapeId = `furniture-${i}`;
    if (item.kind === 'rug') document.add(new Ellipse(shapeId, item.x, item.y, spec.width / 2, spec.height / 2, spec.color));
    else if (item.kind === 'lamp') {
      document.add(new Line(shapeId + '-stem', item.x, item.y - 14, item.x, item.y + 35, '#786747'));
      document.add(new Rect(shapeId, item.x - 28, item.y - 45, 56, 33, spec.color));
    } else if (item.kind === 'plant') {
      document.add(new Rect(shapeId, item.x - 21, item.y, 42, 35, '#b9856b'));
      document.add(new Ellipse(shapeId + '-leaves', item.x, item.y - 20, 30, 27, spec.color));
    } else document.add(new Rect(shapeId, item.x - spec.width / 2, item.y - spec.height / 2, spec.width, spec.height, spec.color));
    const label = new Text(shapeId + '-label', item.x - 14, item.y + spec.height / 2 + 16, spec.label); label.importAttributes({ fill: '#5d625d', 'font-size': '12' }); document.add(label);
  }
  document.add(new Ellipse('whale-body', 420, 285, 88, 49, '#5f929c'));
  document.add(new Circle('whale-eye', 458, 276, 4, '#213e48'));
  document.add(new Ellipse('whale-fin', 402, 319, 24, 10, '#477b88'));
  return new SvgCodec(new ShapeFactory(new Map())).encode(document);
}
