import { transferLimits } from './TransferLimits.js';
import { z } from 'zod';

const codec = (name: string, schema: z.ZodType) => ({ mode: 'strict' as const, typeSymbol: `dsh-whale-haven#${name}`, create: () => schema });
const p = (name: string, schema: z.ZodType) => ({ name, wire: name, source: 'json' as const, codec: codec(name, schema) });
// Wire payloads are bounded JSON documents. Host action schemas and domain invariants
// validate their contents once, before any storage, network or model operation.
const methods = [
  { method: 'getState', parameters: [], result: z.string() },
  { method: 'act', parameters: [p('actionJson', z.string().max(transferLimits.actionCharacters))], result: z.string() },
  { method: 'sendChat', parameters: [p('text', z.string().min(1).max(transferLimits.chatCharacters)), p('mode', z.enum(['local', 'model']))], result: z.string() },
  { method: 'cancelChat', parameters: [], result: z.null() },
  { method: 'events', mode: 'stream' as const, parameters: [], result: z.string() },
  { method: 'exportBackup', parameters: [], result: z.string() },
  { method: 'previewRestore', parameters: [p('backupJson', z.string().max(transferLimits.backupBytes))], result: z.string() },
  { method: 'restoreBackup', parameters: [p('backupJson', z.string().max(transferLimits.backupBytes)), p('fingerprint', z.string().min(1))], result: z.string() },
];
const invocations = methods.map(item => ({ id: `dsh-whale-haven#whaleHaven/${item.method}`, service: 'whaleHaven', namespace: 'whaleHaven', method: item.method,
  ...('mode' in item ? { mode: item.mode } : {}), invocation: { kind: 'direct' as const }, parameters: item.parameters,
  cancellation: { parameter: 'signal' as const }, result: codec(`${item.method}:result`, item.result),
  sourceLocation: { file: 'src/host/WhaleHavenService.ts', line: 1, column: 1 } }));
export const TYPERT = { package: 'dsh-whale-haven', face: 'host' as const, schemas: [], invocations,
  model: { services: [{ key: 'whaleHaven', exportName: 'WhaleHavenService', tags: [], summary: 'Private whale companion with plugin-owned checkpoints',
    members: methods.map(m => ({ kind: 'method', name: m.method, tags: [], signature: `${m.method}(${m.parameters.map(v => v.name).join(', ')})` })), types: [] }], events: [], objects: [] } };
export const TYPERT_REMOTE = { package: 'dsh-whale-haven', descriptors: invocations };
