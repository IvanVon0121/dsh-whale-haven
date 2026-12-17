import type { Shape } from '../domain/Shape.js';
import type { AttributeHandler, AttributeResult } from './AttributeHandler.js';
import { AttributeTransaction } from './AttributeTransaction.js';
import type { UndoState } from './UndoState.js';

/** Both the built-in whitelist and plugin strategies use one scoped write port. */
export class AttributeEditor {
  constructor(private readonly handlers: ReadonlyMap<string, AttributeHandler>) {}

  set(state: UndoState, shape: Shape, attribute: string, value: string): string {
    const matches = [...this.handlers.values()].filter(handler => {
      const match = handler.handles(shape, attribute);
      if (typeof match !== 'boolean') {
        this.rejectAsync(match, handler.name);
        throw new Error(`invalid attribute match: ${handler.name}`);
      }
      return match;
    });
    if (matches.length > 1) {
      throw new Error(`ambiguous attribute handlers: ${attribute} (${matches.map(handler => handler.name).join(', ')})`);
    }
    const handler = matches[0];
    let undone: string;
    return state.run(() => {
      const edit = new AttributeTransaction(shape, state);
      let result: AttributeResult;
      try {
        result = handler
          ? handler.apply(shape, attribute, value, edit)
          : this.defaultSet(shape, attribute, value, edit);
      } finally {
        edit.close();
      }
      const name = handler?.name ?? 'default';
      this.rejectAsync(result, name);
      if (!result || typeof result.message !== 'string' || typeof result.undone !== 'function') {
        throw new Error(`invalid attribute result: ${name}`);
      }
      // Resolve feedback inside the transaction. A bad callback must not break a later undo.
      undone = result.undone();
      this.rejectAsync(undone, name);
      if (typeof undone !== 'string') throw new Error(`invalid attribute result: ${name}`);
      return result.message;
    }, () => undone);
  }

  private defaultSet(shape: Shape, attribute: string, value: string, edit: AttributeTransaction): AttributeResult {
    const old = shape.attributeValue(attribute);
    const prefix = `${shape.tag}#${shape.id} updated: ${attribute}=`;
    edit.set(shape, attribute, value);
    return { message: prefix + JSON.stringify(value), undone: () => prefix + (old === undefined ? '(unset)' : JSON.stringify(old)) };
  }

  private rejectAsync(value: unknown, name: string): void {
    if (value instanceof Promise) {
      void value.catch(() => undefined);
      throw new Error(`attribute handler must be synchronous: ${name}`);
    }
  }
}
