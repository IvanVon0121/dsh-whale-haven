import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
export async function clientModule(contents, globals = {}) {
  const result = await build({ stdin: { contents, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx' }, bundle: true, format: 'cjs', platform: 'node', loader: { '.png': 'dataurl', '.webp': 'dataurl' }, jsx: 'automatic', external: ['react', 'react/*'], write: false });
  const module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require: createRequire(import.meta.url), console, setTimeout, clearTimeout, setInterval, clearInterval, Intl, URL, Blob, ...globals });
  return module.exports;
}
export function view(revision = 1) {
  const current = { id: 'p1', version: 1, name: '鲸团', prompt: '温暖自然。', energy: 25, verbosity: 20, memeFrequency: 10, createdAt: '2026-11-28T10:00:00Z' };
  return { revision, status: 'resting', room: { furniture: [], canUndo: false, dirty: false }, personality: { current, versions: [current], preview: [{ input: '你好', reply: '灯还亮着。' }] },
    chat: { branchId: 'main', branches: [{ id: 'main', name: '最初的小屋' }], messages: [], hasMore: false, offset: 0, total: 0, checkpoints: [], contextNotice: '只包含必要上下文。' },
    memories: [], learning: { items: [], query: '' }, greeting: { enabled: false, minIntervalMinutes: 45, dailyLimit: 4, quietStart: '22:00', quietEnd: '08:00', timeZone: 'Asia/Shanghai', modelEnabled: false, modelDailyLimit: 0, modelDailyTokenBudget: 0, modelMaxOutputTokens: 512, reason: '安静模式', dailyCount: 0 }, model: { available: true, label: 'fixture', message: '无网络测试替身' } };
}
export function deferred() { let resolve, reject; const promise = new Promise((accept, deny) => { resolve = accept; reject = deny; }); return { promise, resolve, reject }; }
export function eventStream() {
  const queue = [], waiting = []; let stopped = false, ended = false, released = 0;
  return {
    get released() { return released; },
    push(value) { if (stopped || ended) return; const result = { value: typeof value === 'string' ? value : JSON.stringify(value), done: false }; const next = waiting.shift(); if (next) next(result); else queue.push(result); },
    end() { ended = true; for (const next of waiting.splice(0)) next({ done: true }); },
    [Symbol.asyncIterator]() { return this; },
    next() { if (stopped || ended) return Promise.resolve({ done: true }); return queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => waiting.push(resolve)); },
    return() { this.dispose(); return Promise.resolve({ done: true }); },
    dispose() { if (stopped) return; stopped = true; released++; for (const next of waiting.splice(0)) next({ done: true }); queue.length = 0; },
  };
}
export const drain = () => new Promise(resolve => setImmediate(resolve));
