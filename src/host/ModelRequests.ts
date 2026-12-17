import type { WhaleView, WhaleRequestReceipt } from '../contracts.js';
import type { StoreAccess } from '../domain/Storage.js';
import {
  createUsageLedger, validateUsageLedger, reserveUsage, markUsageDispatched, settleUsage, summarizeUsage,
  type UsageLedger, type UsageLimit, type UsageScope,
} from '../domain/UsageLedger.js';
import {
  WhaleModelError, type WhaleModelPort, type WhalePrompt, type WhaleReplyAudit, type WhaleModelIdentity, type WhaleModelReply,
} from './WhaleModelPort.js';

export interface RequestPolicy {
  timeZone(): string;
  limit(daily: () => ReturnType<typeof summarizeUsage>['byScope'][UsageScope]): UsageLimit;
  reserve?(id: string, tokens: number): Promise<void>;
  beforeDispatch?(id: string): void;
  dispatched?(tokens: number): Promise<void>;
}
export type RequestPolicies = Record<UsageScope, RequestPolicy>;
interface RequestContext {
  clock(): number;
  run<T>(work: () => Promise<T>): Promise<T>;
  publish(): Promise<void>;
  signal: AbortSignal;
}
interface Request {
  scope: UsageScope;
  id: string;
  model: WhaleModelPort;
  identity?: WhaleModelIdentity;
  input: WhalePrompt;
  signal: AbortSignal;
  maxOutput: number;
  onText?(text: string): void;
}

/** Common audit lifecycle for chat, reading, greetings, weather and autonomous activity.
 * Only short ledger operations enter the engine queue. The stream must remain cancellable. */
export class ModelRequests {
  private ledger!: UsageLedger;
  private latest?: WhaleRequestReceipt;

  constructor(private readonly store: Pick<StoreAccess, 'read' | 'write'>, private readonly context: RequestContext,
    private readonly policies: RequestPolicies) {}

  async load(materialize: boolean) {
    let ledger = validateUsageLedger(await this.store.read('usage/state', createUsageLedger()));
    for (const entry of ledger.entries) {
      if (entry.status === 'running' || entry.status === 'reserved') {
        ledger = settleUsage(ledger, entry.requestId, { status: 'cancelled', at: this.context.clock(), failureCode: 'HOST_RESTART' });
      }
    }
    if (materialize) await this.store.write('usage/state', ledger);
    this.ledger = ledger;
    this.latest = undefined;
  }

  view(timeZone: string): Pick<WhaleView, 'usage' | 'contextReceipt'> {
    const usage = summarizeUsage(this.ledger, { at: this.context.clock(), timeZone });
    return { usage: { ...usage, recent: structuredClone(this.ledger.entries.slice(-20).reverse()) },
      contextReceipt: structuredClone(this.latest) };
  }

  async reply(request: Request): Promise<WhaleModelReply> {
    const { scope, id, model, identity, input, signal, maxOutput, onText } = request;
    try {
      signal.throwIfAborted();
      const result = await model.reply(input, signal, onText, maxOutput, identity, this.audit(scope, id, signal));
      // A third-party adapter may resolve after abort. Keep real usage but never count a late answer as delivered.
      await this.finish(id, result, undefined, signal.aborted);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      await this.finish(id, undefined, error, signal.aborted);
      throw error;
    }
  }

  private async save(next: UsageLedger) {
    await this.store.write('usage/state', next);
    this.ledger = next;
  }

  private audit(scope: UsageScope, requestId: string, signal: AbortSignal): WhaleReplyAudit {
    const policy = this.policies[scope];
    return {
      requestId,
      onPrepared: receipt => this.context.run(async () => {
        signal.throwIfAborted();
        const { estimate, provider, model, context, startedAt } = receipt;
        await policy.reserve?.(requestId, estimate.inputTokens + estimate.outputReserveTokens);
        const timeZone = policy.timeZone();
        const limit = policy.limit(() => summarizeUsage(this.ledger, { at: this.context.clock(), timeZone }).byScope[scope]);
        await this.save(reserveUsage({ ...this.ledger, timeZone },
          { requestId, scope, at: startedAt, provider, model, estimate, context }, limit));
        this.latest = structuredClone(receipt);
        await this.context.publish();
      }),
      onDispatch: receipt => this.context.run(async () => {
        signal.throwIfAborted();
        policy.beforeDispatch?.(requestId);
        await this.save(markUsageDispatched(this.ledger, requestId, this.context.clock()));
        await policy.dispatched?.(receipt.estimate.inputTokens + receipt.estimate.outputReserveTokens);
      }),
    };
  }

  private async finish(id: string, result?: WhaleModelReply, error?: unknown, cancelled = false) {
    if (this.context.signal.aborted) return;
    await this.context.run(async () => {
      const entry = this.ledger.entries.find(entry => entry.requestId === id);
      if (!entry || (entry.status !== 'reserved' && entry.status !== 'running')) return;
      const failed = WhaleModelError.forRequest(error, id);
      await this.save(settleUsage(this.ledger, id, {
        status: cancelled ? 'cancelled' : error ? 'failed' : 'completed', at: this.context.clock(),
        actual: result?.metering?.actual ?? failed?.actual, dispatched: failed?.dispatched,
        failureCode: failed?.code ?? (error ? 'MODEL_FAILURE' : undefined),
      }));
    });
  }
}
