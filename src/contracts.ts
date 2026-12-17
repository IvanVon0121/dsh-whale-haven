import type { FocusView } from './domain/Focus.js';
import type { summarizeUsage, UsageEntry, UsageContext, UsageEstimate } from './domain/UsageLedger.js';
import type { WeatherView } from './domain/Weather.js';
import type { LifeView } from './domain/Life.js';
import type { PointXZ, Room3DState, RoomHotspot, RoomInteraction, ROOM_WALLS, ROOM_REGIONS } from './domain/Room3D.js';
import type { RoomActionState } from './domain/RoomActions.js';
export type { WhaleAction, RoomSceneAction } from './actions.js';

export interface SceneMotion {
  id: string;
  path: readonly PointXZ[];
  startedAt: number;
  speed?: number;
  duration?: number;
  status: string;
  roomRevision?: number;
}
export interface SceneInteractionEvent {eventId:string;requestId:string;interaction:RoomInteraction;hotspotId:string;startedAt:number;furnitureId?:string}
export interface RoomSceneSnapshot {
  room:Room3DState;editing:boolean;dirty:boolean;canUndo:boolean;action?:RoomActionState;
  /** Present only while moving; terminal action facts remain available through action. */
  motion?:SceneMotion;
  hotspots:RoomHotspot[];walls:typeof ROOM_WALLS;regions:typeof ROOM_REGIONS;lastInteraction?:SceneInteractionEvent;error?:string;
}
export interface WhaleRequestReceipt {
  requestId: string; startedAt: number; provider: string; model: string;
  context: UsageContext; estimate: UsageEstimate;
  /** References explain the material supplied; they do not claim all project history was read. */
  sources: { memorySourceIds: string[]; summarySourceIds: string[]; knowledgeSources: string[] };
}

/** Explicit browser DTOs; no credentials, compiler objects or private filesystem paths. */
export interface PersonalityView { id: string; version: number; name: string; prompt: string; energy: number; verbosity: number; memeFrequency: number; createdAt: string }
export interface BookShelfView {
  upload?: { uploadId: string; received: number; bytes: number; name: string; chunkBytes: number; expiresAt: number };
  items: { id: string; title: string; kind: 'pdf' | 'article' | 'text'; pageCount: number; page: number; offset: number; finished: boolean; autoRead: boolean; next?: { label: string; text: string; digest: string }; lastRead?: { label: string; excerpt: string; summary?: string; mode: 'local' | 'model'; at: string } }[];
}
export interface WhaleView {
  focus?: FocusView;
  books?: BookShelfView;
  life?: LifeView;
  weather?: WeatherView;
  scene?: RoomSceneSnapshot;
  usage?: ReturnType<typeof summarizeUsage> & { recent: UsageEntry[] };
  contextReceipt?: WhaleRequestReceipt;
  environment?: { pluginVersion: string; threeVersion: string; nodeVersion: string; profile: string; storage: string; localCharacterAssets: boolean; modelRequestActive: boolean; };
  revision: number;
  status: 'resting' | 'waiting' | 'thinking' | 'attention' | 'done' | 'error';
  room: { furniture: { id: string; type: string; x: number; y: number; bounds?: {minX:number;maxX:number;minY:number;maxY:number} }[]; canUndo: boolean; dirty: boolean; svg?: string };
  personality: { current: PersonalityView; versions: PersonalityView[]; preview: { input: string; reply: string }[] };
  chat: { branchId: string; personalityVersion?: number; branches: { id: string; name: string }[]; messages: { id: string; role: string; text: string; createdAt: string; mode: string; personalityVersion?: number }[];
    hasMore: boolean; offset: number; total: number; checkpoints: { id: string; label: string; createdAt: string; personalityVersion?: number }[]; contextNotice: string };
  memories: { id: string; text: string; sourceIds: string[]; version: number; kind?: string }[];
  learning: { items: { id: string; title: string; kind: string; status: string; sourceUrl?: string; materialType?: string; summary?: string; publishedAt?: string; fetchedAt?: string; stale?: boolean; favorite?: boolean; sourceText?: string; explanation?: string; disabled?: boolean; preference?: number }[]; query: string };
  greeting: { enabled: boolean; minIntervalMinutes: number; dailyLimit: number; quietStart: string; quietEnd: string; timeZone: string; pausedUntil?: number; greetOnOpen?: boolean; greetOnTaskEnd?: boolean; modelEnabled: boolean; modelDailyLimit: number; modelDailyTokenBudget: number; modelMaxOutputTokens: number; reason: string; nextAt?: number; lastText?: string; lastId?: string; lastMode?: 'local'|'model'; dailyCount: number };
  model: { available: boolean; label: string; message: string };
  notice?: string;
}
export interface RestorePreview { fingerprint: string; files: { path: string; bytes: number; sha256: string }[]; warnings: string[] }
