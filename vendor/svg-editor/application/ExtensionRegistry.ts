import type { ShapeProvider } from '../domain/ShapeProvider.js';
import type { CommandProvider } from './CommandProvider.js';
import type { AttributeHandler } from './AttributeHandler.js';
import type { TreeDecorator } from './TreeDecorator.js';
import type { Contributions, ExtensionSet, Plugin, PluginContext, PluginManifest } from './Plugin.js';

type Category = keyof Contributions;
const requiredMethods = {
  shapes: ['create', 'read'],
  commands: ['create'],
  decorators: ['decorate'],
  attributes: ['handles', 'apply'],
} as const satisfies { [K in Category]: readonly (keyof Contributions[K])[] };
const categories = Object.keys(requiredMethods) as Category[];

/** One activation is a transaction: consumers only see successfully validated plugins. */
export class ExtensionRegistry implements ExtensionSet {
  private readonly entries: { [K in Category]: Map<string, Contributions[K]> } = {
    shapes: new Map(), commands: new Map(), decorators: new Map(), attributes: new Map(),
  };

  get shapes(): ReadonlyMap<string, ShapeProvider> { return this.entries.shapes; }
  get commands(): ReadonlyMap<string, CommandProvider> { return this.entries.commands; }
  get decorators(): ReadonlyMap<string, TreeDecorator> { return this.entries.decorators; }
  get attributes(): ReadonlyMap<string, AttributeHandler> { return this.entries.attributes; }

  async activate(plugin: Plugin, manifest: PluginManifest, options?: unknown): Promise<void> {
    // Stage typed writes, never the live maps. Every check precedes the first publication.
    const pending = new Map<string, { category: Category; name: string; publish(): void }>();
    let open = true;
    let registrationError: Error | undefined;
    const register = <K extends Category>(category: K, instance: Contributions[K]): void => {
      if (!open) throw new Error('plugin registration is closed');
      try {
        this.validateRegistration(instance, category);
        const name = instance.name;
        const key = `${category}/${name}`;
        const target = this.entries[category];
        if (pending.has(key) || target.has(name)) throw new Error(`duplicate registration: ${key}`);
        pending.set(key, { category, name, publish: () => target.set(name, instance) });
      } catch (error) {
        registrationError ??= error instanceof Error ? error : new Error(String(error));
        throw registrationError;
      }
    };
    const context = Object.freeze<PluginContext>({
      registerShape: provider => register('shapes', provider),
      registerCommand: provider => register('commands', provider),
      registerDecorator: decorator => register('decorators', decorator),
      registerAttribute: handler => register('attributes', handler),
    });

    let declared: string;
    try {
      this.validateManifest(manifest);
      declared = this.names(category => manifest.contributes?.[category] ?? []);
      if (!plugin || typeof plugin.activate !== 'function') throw new Error('default export must implement activate');
      await plugin.activate(context, options);
      // A plugin cannot turn a caught registration error into a partial activation.
      if (registrationError) throw registrationError;
    } catch (error) {
      if (registrationError?.message.startsWith('duplicate registration: ')) throw registrationError;
      throw new Error(`plugin failed to activate: ${manifest?.name ?? '(unnamed)'} (${this.reason(error)})`);
    } finally {
      open = false;
    }
    const staged = [...pending.values()];
    const registered = this.names(category => staged.filter(entry => entry.category === category).map(entry => entry.name));
    if (declared !== registered) {
      throw new Error(`plugin manifest mismatch: ${manifest.name} (declared: ${declared}, registered: ${registered})`);
    }
    // Recheck after await: concurrent activations must not overwrite one another.
    for (const { category, name } of staged) {
      if (this.entries[category].has(name)) throw new Error(`duplicate registration: ${category}/${name}`);
    }
    for (const entry of staged) entry.publish();
  }

  private validateRegistration(instance: unknown, category: Category): void {
    if (!instance || typeof instance !== 'object') throw new Error('registration must be an object');
    const value = instance as Record<string, unknown>;
    if (typeof value.name !== 'string' || !value.name.trim()) throw new Error('registration requires a nonempty name');
    for (const method of requiredMethods[category]) {
      if (typeof value[method] !== 'function') throw new Error(`registration ${value.name} requires ${method}`);
    }
    if (category === 'commands' && typeof value.syntax !== 'string') {
      throw new Error(`registration ${value.name} requires syntax`);
    }
  }

  private validateManifest(manifest: PluginManifest): void {
    if (!manifest || typeof manifest.name !== 'string' || !manifest.name.trim()) throw new Error('invalid plugin manifest');
    const contributes = manifest.contributes;
    if (contributes === undefined) return;
    if (!contributes || typeof contributes !== 'object' || Array.isArray(contributes)) throw new Error('invalid plugin manifest');
    if (Object.keys(contributes).some(key => !Object.hasOwn(requiredMethods, key))) {
      throw new Error('invalid plugin manifest: unknown contribution category');
    }
    for (const category of categories) {
      const names = contributes[category];
      if (names !== undefined && (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !name.trim()))) {
        throw new Error('invalid plugin manifest');
      }
    }
  }

  private names(getNames: (category: Category) => readonly string[]): string {
    return JSON.stringify(Object.fromEntries(categories.map(key => [key, [...new Set(getNames(key))].sort()])));
  }

  private reason(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ');
  }
}
