import type { Shape } from '../domain/Shape.js';
import type { SvgDocument } from '../domain/SvgDocument.js';
import type { ExtensionSet } from './Plugin.js';

interface ViewContext {
  readonly document: SvgDocument;
  readonly saved?: SvgDocument;
  readonly extensions: Pick<ExtensionSet, 'decorators'>;
}

/** 通过统一的 Shape 接口渲染，不按图形类型分派。 */
export class ViewReceiver {
  constructor(private readonly session: ViewContext) {}
  tree(id?: string): string {
    const document = this.session.document;
    const root = id === undefined ? document.root : document.find(id);
    const title = root === document.root ? `svg (${document.width}x${document.height})` : root.summary();
    const renderId = {};
    const lines = [this.decorate(root, title, renderId)];
    this.children(root, '', lines, renderId);
    return lines.join('\n');
  }

  show(id: string): string {
    const document = this.session.document;
    const shape = document.find(id);
    const parent = shape.parent === document.root ? 'svg' : `g#${shape.parent?.id}`;
    const lines = [`${shape.tag}#${shape.id}  parent=${parent}`];
    const attributes = Object.entries(shape.attributes()).filter(([name]) => name !== 'id');
    if (attributes.length) lines.push(`  ${attributes.map(([name, value]) => `${name}=${value}`).join(' ')}`);
    if (shape.text !== undefined) lines.push(`  text=${JSON.stringify(shape.text)}`);
    return lines.join('\n');
  }

  private decorate(shape: Shape, base: string, renderId: object): string {
    const document = this.session.document;
    const labels = [...this.session.extensions.decorators.values()].map(decorator => {
      const label = decorator.decorate({ renderId, shape, isRoot: shape === document.root, document, saved: this.session.saved });
      if (typeof label !== 'string') throw new Error(`invalid tree decorator result: ${decorator.name}`);
      return label;
    }).filter(Boolean);
    return [base, ...labels].join(' ');
  }

  private children(parent: Shape, prefix: string, lines: string[], renderId: object): void {
    parent.children.forEach((child, index, siblings) => {
      const last = index === siblings.length - 1;
      lines.push(`${prefix}${last ? '└── ' : '├── '}${this.decorate(child, child.summary(), renderId)}`);
      this.children(child, `${prefix}${last ? '    ' : '│   '}`, lines, renderId);
    });
  }
}
