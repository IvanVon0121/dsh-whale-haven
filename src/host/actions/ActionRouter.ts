import type { AppPatch } from '../../domain/AppState.js';
import { actionGroups, parseAction, type ActionGroup, type ActionOf, type WhaleAction } from '../../actions.js';
import type { WhaleView } from '../../contracts.js';

type Handler<A> = (action: A) => Promise<WhaleView>;
export type Handlers<K extends ActionGroup> = {
  [A in ActionOf<K> as A['type']]: Handler<A>;
};

/** A receiver may accept its whole discriminated union or explicitly bind each operation. */
export type ActionModules = {
  [K in ActionGroup]: Handler<ActionOf<K>> | Handlers<K>;
};

/** Apply the navigation patch only after the app record has been written. */
export type Effect = void | string | { patch: AppPatch; notice?: string };
export type Enqueue = (operation: () => Effect | Promise<Effect>, preserveNotice?: boolean) => Promise<WhaleView>;

/** Closed per-engine table. Never interpret action names as object paths or dispatch on prefixes. */
export class ActionRouter {
  private readonly handlers = new Map<string, Handler<WhaleAction>>();

  constructor(modules: ActionModules) {
    for (const key of Object.keys(actionGroups) as ActionGroup[]) {
      const group = modules[key];
      for (const schema of actionGroups[key]) {
        const type = schema.shape.type.value;
        if (this.handlers.has(type)) throw new Error(`duplicate action: ${type}`);
        // The mapped type above checks every binding. At runtime the same schema supplies
        // both this exact lookup key and the discriminant checked before invocation.
        const handler = typeof group === 'function' ? group
          : group && Object.hasOwn(group, type) && Reflect.get(group, type);
        if (typeof handler !== 'function') throw new Error(`missing action handler: ${type}`);
        this.handlers.set(type, handler);
      }
    }
  }

  async dispatch(json: string): Promise<WhaleView> {
    const action = parseAction(json);
    return this.handlers.get(action.type)!(action);
  }
}
