import type { Group } from "./Group.js";
import { Validator } from "./Validator.js";

/** Composite 的共同接口：调用方无需根据图形类型决定如何编辑。 */
export abstract class Shape {
  // The whitelist also defines SVG serialization order, import and ungroup inheritance.
  static readonly #styleParsers: Readonly<Record<string, (value: string) => string>> = Object.freeze({
    fill: (value: string) => value,
    stroke: (value: string) => value,
    "stroke-width": (value: string) => String(Validator.nonNegative(Validator.number(value), "stroke-width")),
  });
  static readonly inheritedStyles = Object.freeze(Object.keys(Shape.#styleParsers));
  readonly #id: string;
  #parent: Group | null = null;
  readonly #styles = new Map<string, string>();
  readonly #importedAttributes = new Map<string, string>();

  protected constructor(id: string) {
    Validator.id(id);
    this.#id = id;
  }

  get id(): string { return this.#id; }
  abstract get tag(): string;
  get kind(): string { return this.tag; }
  creationMessage(parentId?: string): string {
    return `${this.kind}#${this.id} created${parentId ? ` in g#${parentId}` : ''}`;
  }
  movementSummary(): string { return this.summary(); }
  get parent(): Group | null { return this.#parent; }
  get children(): readonly Shape[] { return []; }
  get text(): string | undefined { return undefined; }

  abstract move(dx: number, dy: number): void;
  abstract scale(factor: number): void;
  /** 移动撤销只保留旧坐标；各图形封装自己的位置字段。 */
  abstract rememberPosition(): () => void;
  abstract clone(): Shape;
  protected abstract geometryAttributes(): Record<string, string>;
  protected abstract setGeometryAttribute(attribute: string, value: string): boolean;
  protected abstract geometrySummary(): string;

  isContainer(): boolean { return false; }

  asContainer(): Group {
    throw new Error(`not a container: ${this.id}`);
  }

  setAttribute(attribute: string, value: string): void {
    // 内联 CSS 的优先级高于 SVG 属性；此阶段不引入 CSS 解析与改写。
    if (this.#importedAttributes.has("style")) {
      throw new Error(`cannot set attributes on a shape with inline style: ${this.id}`);
    }
    this.applyAttribute(attribute, value);
  }

  private applyAttribute(attribute: string, value: string): void {
    if (Object.hasOwn(Shape.#styleParsers, attribute)) {
      this.#styles.set(attribute, Shape.#styleParsers[attribute]!(value));
    } else if (!this.setGeometryAttribute(attribute, value)) {
      throw new Error(`unknown attribute: ${attribute}`);
    }
  }

  attributes(): Readonly<Record<string, string>> {
    const attributes: Record<string, string> = {
      ...Object.fromEntries(this.#importedAttributes),
      id: this.id,
      ...this.geometryAttributes(),
    };
    for (const attribute of Shape.inheritedStyles) {
      const value = this.#styles.get(attribute);
      if (value !== undefined) attributes[attribute] = value;
    }
    return attributes;
  }

  /** 只记本次目标及其后代的几何字段，直接恢复旧值以避免反向计算误差。 */
  rememberGeometry(): () => void {
    const geometry = this.geometryAttributes();
    const children = this.children.map(child => child.rememberGeometry());
    return () => {
      for (const [attribute, value] of Object.entries(geometry)) {
        this.setGeometryAttribute(attribute, value);
      }
      for (const restore of children) restore();
    };
  }

  attributeValue(attribute: string): string | undefined {
    if (attribute === "text") return this.text;
    if (Object.hasOwn(Shape.#styleParsers, attribute)) return this.#styles.get(attribute);
    const values = this.attributes();
    return Object.hasOwn(values, attribute) ? values[attribute] : undefined;
  }

  /** 只记一个属性；可恢复“原本未设置”的样式，且不受导入 CSS 限制。 */
  rememberAttribute(attribute: string): () => void {
    const value = this.attributeValue(attribute);
    return () => {
      if (Object.hasOwn(Shape.#styleParsers, attribute)) {
        if (value === undefined) this.#styles.delete(attribute);
        else this.#styles.set(attribute, value);
      } else if (value !== undefined) this.setGeometryAttribute(attribute, value);
    };
  }

  /** 保留导入文件的视觉属性，但不扩大 CLI set 白名单。 */
  importAttributes(attributes: Readonly<Record<string, string>>): void {
    const geometry = this.geometryAttributes();
    for (const [attribute, value] of Object.entries(attributes)) {
      if (attribute === "id") continue;
      if (Object.hasOwn(geometry, attribute) || Shape.inheritedStyles.includes(attribute)) {
        this.applyAttribute(attribute, value);
      } else {
        this.#importedAttributes.set(attribute, value);
      }
    }
  }

  summary(): string {
    const attributes = this.attributes();
    const styles = Shape.inheritedStyles
      .filter(attribute => attributes[attribute] !== undefined)
      .map(attribute => `${attribute}=${attributes[attribute]}`);
    return [`${this.tag}#${this.id}`, this.geometrySummary(), ...styles].filter(Boolean).join(" ");
  }

  /** @internal 仅 Group 的插入/移除操作使用；验证双向关系已正确更新。 */
  setParent(parent: Group | null): void {
    if (parent !== null && !parent.children.includes(this)) {
      throw new Error("parent must contain its child");
    }
    if (this.#parent !== null && this.#parent !== parent && this.#parent.children.includes(this)) {
      throw new Error("remove child from its old parent first");
    }
    this.#parent = parent;
  }

  protected copyAttributesTo(shape: Shape): void {
    shape.importAttributes(this.attributes());
  }
}
