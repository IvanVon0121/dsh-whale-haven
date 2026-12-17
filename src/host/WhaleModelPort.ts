import type { GenerateOptions } from '@deepseek-ai/dsh-llm/types';
import type { WhaleRequestReceipt } from '../contracts.js';
import { validateActualUsage, type ActualTokenUsage, type UsageEstimate } from '../domain/UsageLedger.js';

export interface WhalePrompt {
  personality: { version: number; name: string; prompt: string; energy: string; verbosity: string; memeFrequency: number };
  recent: { role: string; text: string; model?: { provider?: string; model?: string } }[];
  memories: { text: string; sourceIds?: string[] }[];
  summaries: { text: string; sourceIds?: string[] }[];
  knowledge: { title: string; text: string; source: string }[];
}
export type WhaleModelIdentity = Pick<GenerateOptions,'provider'|'model'|'reasoningEffort'>;
export interface WhaleMetering {
  estimate: UsageEstimate;
  actual?: ActualTokenUsage;
  actualState: 'not-reported' | 'reported' | 'reported-before-failure' | 'invalid-reported';
  warnings: string[];
}
export interface WhaleReplyAudit {
  requestId?: string;
  /** The caller may durably reserve quota before any native dispatch. */
  onPrepared?: (receipt: WhaleRequestReceipt) => void | Promise<void>;
  /** Records an attempt to dispatch; it is not proof the supplier accepted or billed it. */
  onDispatch?: (receipt: WhaleRequestReceipt) => void | Promise<void>;
}
export interface WhaleModelReply {
  text: string; model: string; provider?: string; inputBytes: number;
  requestId?: string; receipt?: WhaleRequestReceipt; metering?: WhaleMetering;
}
export interface WhaleModelPort {
  identity(): WhaleModelIdentity;
  reply(input: WhalePrompt, signal: AbortSignal, onText?: (text: string) => void, maxOutputTokens?: number, identity?: WhaleModelIdentity, audit?: WhaleReplyAudit): Promise<WhaleModelReply>;
}

/** The engine and an adapter may be built separately. Match the failure contract and request,
 * not a constructor from a particular JS bundle. The ledger still validates actual token counts. */
export class WhaleModelError extends Error {
  constructor(readonly code: string, message: string, readonly receipt?: WhaleRequestReceipt, readonly metering?: WhaleMetering, readonly dispatched = false, options?: ErrorOptions) {
    super(`${code}: ${message}`, options);
    this.name = 'WhaleModelError';
  }

  static forRequest(value: unknown, requestId: string):
    { code: string; dispatched: boolean; actual?: ActualTokenUsage } | undefined {
    if (!value || typeof value !== 'object') return;
    const failure = value as Partial<WhaleModelError>;
    if (failure.name !== 'WhaleModelError' || typeof failure.code !== 'string'
      || !/^[A-Z][A-Z0-9_]{0,99}$/.test(failure.code) || typeof failure.dispatched !== 'boolean'
      || typeof failure.message !== 'string' || (failure.receipt && failure.receipt.requestId !== requestId)) return;
    // Invalid metering must not leave a running entry behind.
    const result = { code: failure.code, dispatched: failure.dispatched };
    const actual = failure.metering?.actual;
    if (!result.dispatched || !actual) return result;
    try { return { ...result, actual: validateActualUsage(actual) }; }
    catch { return result; }
  }
}
