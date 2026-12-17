import type { PrivateStore } from './Storage.js';
import { HavenDataError } from './Storage.js';

import { DEFAULT_PROMPT } from './DefaultPersonality.js';
export { DEFAULT_PROMPT } from './DefaultPersonality.js';
export interface PersonalityInput {
  name: string; energy: 'quiet' | 'lively'; verbosity: 'brief' | 'chatty'; memeFrequency: number; prompt: string;
}
export interface PersonalityVersion extends PersonalityInput { version: number; createdAt: string; restoredFrom?: number }
export type PersonalityState = { currentVersion: number; versions: PersonalityVersion[] };
const initial = (): PersonalityState => ({ currentVersion: 1, versions: [{ version: 1, createdAt: new Date().toISOString(), name: 'DeepSeek 小鲸鱼', energy: 'lively', verbosity: 'brief', memeFrequency: 2, prompt: DEFAULT_PROMPT }] });
export function validatePersonalityInput(input: PersonalityInput): PersonalityInput {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 40 || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 12000
    || !['quiet', 'lively'].includes(input.energy) || !['brief', 'chatty'].includes(input.verbosity) || !Number.isInteger(input.memeFrequency) || input.memeFrequency < 0 || input.memeFrequency > 3) {
    throw new HavenDataError('人格名字、Prompt 或偏好值不合法。', 'INVALID_PERSONALITY');
  }
  return { name: input.name.trim(), energy: input.energy, verbosity: input.verbosity, memeFrequency: input.memeFrequency, prompt: input.prompt.trim() };
}
export class PersonalityRepository {
  constructor(private readonly store: PrivateStore) {}
  async init(): Promise<PersonalityVersion> {
    return this.store.transaction(async tx => {
      const state = await tx.read<PersonalityState | null>('personality/state', null);
      if (state) { this.validateState(state); return state.versions.find(item => item.version === state.currentVersion)!; }
      const next = initial(); await tx.write('personality/state', next); return next.versions[0]!;
    });
  }
  private validateState(state: PersonalityState): void {
    if (!Array.isArray(state.versions) || !state.versions.length || state.versions.length > 1000 || !state.versions.some(item => item.version === state.currentVersion)) throw new HavenDataError('人格版本记录不完整。', 'CORRUPT_RECORD');
    const ids = new Set<number>();
    for (const version of state.versions) { validatePersonalityInput(version); if (!Number.isInteger(version.version) || version.version < 1 || ids.has(version.version)) throw new HavenDataError('人格版本重复或无效。', 'CORRUPT_RECORD'); ids.add(version.version); }
  }
  async list(): Promise<PersonalityVersion[]> { const state = await this.store.readRequired<PersonalityState>('personality/state'); this.validateState(state); return state.versions; }
  async current(): Promise<PersonalityVersion> { const state = await this.store.readRequired<PersonalityState>('personality/state'); this.validateState(state); return state.versions.find(item => item.version === state.currentVersion)!; }
  async get(version: number): Promise<PersonalityVersion> { const item = (await this.list()).find(item => item.version === version); if (!item) throw new HavenDataError('找不到人格版本。', 'MISSING_PERSONALITY'); return item; }
  async save(input: PersonalityInput): Promise<PersonalityVersion> { return this.commit(validatePersonalityInput(input)); }
  private async commit(input: PersonalityInput, restoredFrom?: number): Promise<PersonalityVersion> {
    return this.store.transaction(async tx => {
      const state = await tx.readRequired<PersonalityState>('personality/state'); this.validateState(state);
      if (state.versions.length >= 1000) throw new HavenDataError('人格版本达到上限，请先备份整理。', 'RECORD_LIMIT');
      const next: PersonalityVersion = { ...input, version: Math.max(...state.versions.map(item => item.version)) + 1, createdAt: new Date().toISOString(), ...(restoredFrom ? { restoredFrom } : {}) };
      await tx.write('personality/state', { currentVersion: next.version, versions: [...state.versions, next] }); return next;
    });
  }
  async restore(version: number): Promise<PersonalityVersion> { const previous = await this.get(version); return this.commit(validatePersonalityInput(previous), version); }
  async preview(version?: number): Promise<{ method: 'local-template'; inputs: string[]; outputs: string[]; version: number }> {
    const card = version ? await this.get(version) : await this.current();
    const inputs = ['今天写代码有点累。', '刚刚跑通了一个测试。', '你会一直记得这件事吗？'];
    return { method: 'local-template', version: card.version, inputs, outputs: [
      `${card.name}把台灯调暗了一点。先歇一会儿，想聊就聊。`,
      card.energy === 'lively' ? '好消息！小鱼干庆祝席已摆好——这是角色想象，测试结果仍以你的实际记录为准。' : '听起来是个进展。要不要把这次实际结果记到日记里？',
      '我只能依据已经保存的记录回想；找不到时会坦白说不确定。',
    ] };
  }
}
