import { transferLimits } from './TransferLimits.js';
import { BOOK_UPLOAD_MAX_BYTES, BOOK_UPLOAD_CHUNK_BYTES, base64Length } from './domain/BookLimits.js';
import { z } from 'zod';
import { focusMinutes, focusNoteLimit } from './domain/Focus.js';
import { furnitureCatalog } from './domain/Room.js';
import { furniture3DCatalog } from './domain/Room3D.js';
import { weatherPresets } from './domain/Weather.js';
import { lifeSettingsSchema } from './domain/Life.js';

const str = (n = 2000) => z.string().max(n);
const id = z.string().min(1).max(120);
const obj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
const score = z.number().min(0).max(100);
const catalogKind = <T extends object>(catalog: T) =>
  z.custom<keyof T & string>(value => typeof value === 'string' && Object.hasOwn(catalog, value));

/** The strict wire schemas are also the source of the browser's type-only action union. */
export const actionGroups = {
  focus: [
    obj({ type: z.literal('focus.note'), note: str(focusNoteLimit) }),
    obj({ type: z.literal('focus.start'), minutes: z.literal(focusMinutes) }),
    obj({ type: z.literal('focus.pause') }),
    obj({ type: z.literal('focus.resume') }),
    obj({ type: z.literal('focus.finish') }),
    obj({ type: z.literal('focus.cancel') }),
  ],
  life: [
    obj({ type: z.literal('life.configure'), settings: lifeSettingsSchema }),
    obj({ type: z.literal('life.summarize') }),
    obj({ type: z.literal('life.pin'), day: str(10), pinned: z.boolean() }),
  ],
  weather: [
    obj({ type: z.literal('weather.configure'), enabled: z.boolean(), preset: z.enum(['auto', ...weatherPresets]) }),
  ],
  scene: [
    obj({ type: z.literal('scene.edit') }),
    obj({ type: z.literal('scene.undo') }),
    obj({ type: z.literal('scene.save') }),
    obj({ type: z.literal('scene.cancel') }),
    obj({ type: z.literal('scene.stop') }),
    obj({ type: z.literal('scene.move'), id, x: z.number().finite(), z: z.number().finite() }),
    obj({
      type: z.literal('scene.rotate'), id,
      rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    }),
    obj({
      type: z.literal('scene.add'), kind: catalogKind(furniture3DCatalog), x: z.number().finite().optional(),
      z: z.number().finite().optional(),
    }),
    obj({ type: z.literal('scene.remove'), id }),
    obj({ type: z.literal('scene.walk'), requestId: id, x: z.number().finite(), z: z.number().finite() }),
    obj({ type: z.literal('scene.drop'), requestId: id, x: z.number().finite(), z: z.number().finite() }),
    obj({ type: z.literal('scene.interact'), requestId: id, hotspotId: id }),
    obj({ type: z.literal('scene.finish'), requestId: id }),
    obj({ type: z.literal('scene.lighting'), lighting: z.enum(['day', 'evening']) }),
  ],
  room: [
    obj({ type: z.literal('room.add'), kind: catalogKind(furnitureCatalog) }),
    obj({ type: z.literal('room.move'), id, x: z.number().finite(), y: z.number().finite() }),
    obj({ type: z.literal('room.remove'), id }),
    obj({ type: z.literal('room.undo') }),
    obj({ type: z.literal('room.save') }),
  ],
  personality: [
    obj({
      type: z.literal('personality.save'), name: str(40), prompt: str(12000), energy: score, verbosity: score,
      memeFrequency: score,
    }),
    obj({ type: z.literal('personality.restore'), version: z.number().int().positive() }),
  ],
  chat: [
    obj({ type: z.literal('chat.history'), offset: z.number().int().min(0).max(100000) }),
    obj({ type: z.literal('chat.switch'), branchId: id }),
    obj({ type: z.literal('chat.new'), name: str(80) }),
    obj({ type: z.literal('chat.archive'), title: str(120), summary: str(12000) }),
    obj({
      type: z.literal('chat.fork'), checkpointId: id, adoptCurrentPreferences: z.boolean().optional(),
      name: str(80).optional(),
    }),
    obj({
      type: z.literal('chat.resume'), checkpointId: id, adoptCurrentPreferences: z.boolean().optional(),
      name: str(80).optional(),
    }),
  ],
  memory: [
    obj({ type: z.literal('memory.remember'), text: str(), sourceIds: z.array(id).min(1).max(50) }),
    obj({ type: z.literal('memory.correct'), id, text: str() }),
    obj({ type: z.literal('memory.forget'), id }),
  ],
  learning: [
    obj({
      type: z.literal('learning.import'), title: str(200), kind: z.enum(['text', 'srt', 'vtt', 'video-link']),
      text: str(100000).optional(), url: str(2048).optional(),
    }),
    obj({ type: z.literal('learning.fetch'), url: str(2048), kind: z.enum(['article', 'rss']) }),
    obj({
      type: z.literal('learning.favorite'), id, kind: z.enum(['meme', 'news', 'video-note', 'note']),
      meaning: str(1000).optional(), context: str(1000).optional(), example: str(1000).optional(),
    }),
    obj({ type: z.literal('learning.preference'), id, disabled: z.boolean(), preference: z.number().min(-1).max(1) }),
    obj({ type: z.literal('learning.search'), query: str(500) }),
    obj({ type: z.literal('learning.refresh'), id }),
  ],
  book: [
    obj({
      type: z.literal('book.upload.start'), name: str(200),
      bytes: z.number().int().min(1).max(BOOK_UPLOAD_MAX_BYTES), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    obj({
      type: z.literal('book.upload.chunk'), uploadId: id,
      offset: z.number().int().min(0).max(BOOK_UPLOAD_MAX_BYTES),
      base64: str(base64Length(BOOK_UPLOAD_CHUNK_BYTES)),
    }),
    obj({ type: z.literal('book.upload.finish'), uploadId: id, title: str(160) }),
    obj({ type: z.literal('book.upload.cancel'), uploadId: id }),
    obj({ type: z.literal('book.fromMaterial'), id }),
    obj({ type: z.literal('book.configure'), id, autoRead: z.boolean() }),
    obj({
      type: z.literal('book.read'), id, mode: z.enum(['local', 'model']),
      expectedDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }),
    obj({ type: z.literal('book.remove'), id }),
  ],
  greeting: [
    obj({
      type: z.literal('greeting.configure'), enabled: z.boolean(),
      minIntervalMinutes: z.number().int().min(1).max(1440), dailyLimit: z.number().int().min(0).max(24),
      quietStart: str(5), quietEnd: str(5), timeZone: str(100), greetOnOpen: z.boolean().optional(),
      greetOnTaskEnd: z.boolean().optional(), modelEnabled: z.boolean().optional(),
      modelDailyLimit: z.number().int().min(0).max(10).optional(),
      modelDailyTokenBudget: z.number().int().min(0).max(200000).optional(),
      modelMaxOutputTokens: z.number().int().min(64).max(2048).optional(),
    }),
    obj({ type: z.literal('greeting.pause'), until: z.number().finite().min(0) }),
    obj({ type: z.literal('greeting.ack'), ignored: z.boolean() }),
  ],
  activity: [
    obj({
      type: z.literal('activity'), clientId: id, visible: z.boolean(), roomVisible: z.boolean().optional(),
      typing: z.boolean(), lastActiveAt: z.number().finite().min(0),
    }),
  ],
  pet: [
    obj({ type: z.literal('pet'), interaction: z.enum(['wave', 'feed', 'rest']) }),
  ],
} as const;

export type ActionGroup = keyof typeof actionGroups;
export type ActionOf<K extends ActionGroup> = z.infer<(typeof actionGroups)[K][number]>;
export type WhaleAction = ActionOf<ActionGroup>;
export type RoomSceneAction = ActionOf<'scene'>;
const [first, ...rest] = Object.values(actionGroups).flat();
export const actionSchema = z.discriminatedUnion('type', [first, ...rest]);

export function parseAction(json: string): WhaleAction {
  if (json.length > transferLimits.actionCharacters) throw new Error('ACTION_LIMIT: 操作数据过大。');
  return actionSchema.parse(JSON.parse(json));
}
