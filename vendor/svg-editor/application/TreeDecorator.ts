import type { Shape } from '../domain/Shape.js';
import type { SvgDocument } from '../domain/SvgDocument.js';

export interface TreeRow {
  /** 每次 tree 的独立标识。同一轮的所有行共用，直接调用 decorate 时可以省略。 */
  readonly renderId?: object;
  readonly shape: Shape;
  readonly isRoot: boolean;
  readonly document: SvgDocument;
  readonly saved: SvgDocument | undefined;
}
export interface TreeDecorator {
  readonly name: string;
  /** 纯展示：返回不带前导空格的行尾标签，空字符串表示不标注。 */
  decorate(row: TreeRow): string;
}
