import type { ShapeProvider } from '../domain/ShapeProvider.js';
import type { CommandProvider } from './CommandProvider.js';
import type { AttributeHandler } from './AttributeHandler.js';
import type { TreeDecorator } from './TreeDecorator.js';

/** The four public categories determine both the catalog and manifest keys. */
export interface Contributions {
  shapes: ShapeProvider;
  commands: CommandProvider;
  decorators: TreeDecorator;
  attributes: AttributeHandler;
}
export type ExtensionSet = {
  readonly [K in keyof Contributions]: ReadonlyMap<string, Contributions[K]>;
};
export interface PluginContext {
  registerShape(provider: ShapeProvider): void;
  registerCommand(provider: CommandProvider): void;
  registerDecorator(decorator: TreeDecorator): void;
  registerAttribute(handler: AttributeHandler): void;
}
export interface Plugin {
  activate(context: PluginContext, options?: unknown): void | Promise<void>;
}
export interface PluginManifest {
  readonly name: string;
  readonly contributes?: Partial<Record<keyof Contributions, readonly string[]>>;
}
