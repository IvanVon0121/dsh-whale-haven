import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { DOMParser } from '@xmldom/xmldom';
import type { Element } from '@xmldom/xmldom';

export type MaterialKind = 'text' | 'srt' | 'vtt' | 'video-link' | 'article' | 'rss';
export type CardKind = 'meme' | 'news' | 'video-note' | 'note';
export interface SubtitleCue { start: number; end: number; text: string }
export interface MaterialSource { title: string; url?: string; material: 'text' | 'subtitles' | 'article' | 'rss-excerpt' | 'link-only'; fetchedAt: string; publishedAt?: string }
export interface LearningItem extends MaterialSource {
  id: string; kind: MaterialKind; text: string; cues?: SubtitleCue[]; status: 'ready' | 'metadata-only' | 'refresh-failed'; warning?: string; trust: 'external-data'; feedUrl?: string;
}
export interface LearningCard {
  id: string; itemId: string; kind: CardKind; title: string; summary: string; expression?: string; meaning?: string; context?: string; example?: string;
  preference: 'neutral' | 'like' | 'disabled'; frequency: 'rare' | 'normal'; source: MaterialSource; createdAt: string; expiresAt?: string; confirmedByUser: true;
}
export interface LearningState { version: 1; items: LearningItem[]; cards: LearningCard[] }
export interface MaterialInput { kind: 'text' | 'srt' | 'vtt' | 'video-link'; title: string; text?: string; url?: string }
export interface FetchResponse { status: number; headers: Readonly<Record<string, string | undefined>>; body: string }
export type SourceFetcher = (url: string, signal?: AbortSignal) => Promise<FetchResponse>;
const MAX_TEXT = 100_000, MAX_BYTES = 1_048_576;
export function createLearningState(): LearningState { return { version: 1, items: [], cards: [] }; }
function bounded(value: unknown, label: string, limit = MAX_TEXT): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`LEARNING_INVALID_TEXT: ${label}为空或超过${limit}字符。`);
  return value.trim();
}
function iso(now: number): string { if (!Number.isFinite(now)) throw new Error('LEARNING_INVALID_DATE: 时间无效。'); return new Date(now).toISOString(); }
const validDate = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
function cleanText(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|article|section)>|<br\s*\/?>/gi, '\n').replace(/<\/?(?:i|b|em|strong|span|u|c(?:\.[\w.-]+)?)(?:\s[^>]*)?>/gi, '').replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:\d+|x[0-9a-f]+);/gi, entity => {
      const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
      if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
      const number = entity.startsWith('&#x') ? parseInt(entity.slice(3), 16) : parseInt(entity.slice(2), 10);
      return number >= 32 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : ' ';
    }).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
}
function timestamp(value: string): number {
  const parts = value.replace(',', '.').split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(part => !Number.isFinite(part) || part < 0) || parts.at(-1)! >= 60 || parts.at(-2)! >= 60) throw new Error('SUBTITLE_INVALID_TIME: 字幕时间无效。');
  return Math.round(parts.reduce((sum, part) => sum * 60 + part, 0) * 1000) / 1000;
}
export function parseSubtitles(text: string, kind: 'srt' | 'vtt'): SubtitleCue[] {
  bounded(text, '字幕');
  let normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (kind === 'vtt') { if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(normalized)) throw new Error('SUBTITLE_VTT_HEADER: 缺少 WEBVTT 标记。'); normalized = normalized.replace(/^WEBVTT[^\n]*(?:\n[^\n]+)*?\n(?=\n)/, '').replace(/^WEBVTT[^\n]*\n?/, ''); }
  const cues: SubtitleCue[] = [];
  for (const block of normalized.split(/\n\s*\n/)) {
    const lines = block.trim().split('\n'); if (!lines[0] || /^(NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue;
    const at = lines.findIndex(line => line.includes('-->'));
    if (at < 0 || at > 1) throw new Error('SUBTITLE_MALFORMED: 字幕块缺少有效时间轴。');
    const timing = /^(\d{1,3}:\d\d(?::\d\d)?[.,]\d{3})\s+-->\s+(\d{1,3}:\d\d(?::\d\d)?[.,]\d{3})(?:\s+.*)?$/.exec(lines[at]!);
    if (!timing) throw new Error('SUBTITLE_INVALID_TIME: 无法解析字幕时间。');
    const start = timestamp(timing[1]!), end = timestamp(timing[2]!), body = cleanText(lines.slice(at + 1).join('\n'));
    if (end <= start || start < (cues.at(-1)?.start ?? 0) || !body) throw new Error('SUBTITLE_INVALID_CUE: 字幕时间倒序或正文为空。');
    cues.push({ start, end, text: body }); if (cues.length > 1000) throw new Error('SUBTITLE_TOO_MANY: 单次最多导入1000条字幕。');
  }
  if (!cues.length) throw new Error('SUBTITLE_EMPTY: 没有可读字幕。');
  return cues;
}
function isPublicAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isPublicAddress(mapped[1]!);
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split('.').map(Number);
    return a! > 0 && a !== 10 && a !== 127 && a! < 224 && !(a === 169 && b === 254) && !(a === 172 && b! >= 16 && b! <= 31) && !(a === 192 && (b === 168 || b === 0)) && !(a === 100 && b! >= 64 && b! <= 127) && !(a === 198 && (b === 18 || b === 19));
  }
  if (isIP(normalized) === 6) {
    // Permit only global-unicast 2000::/3. IPv4 transition ranges and documentation addresses are excluded.
    return /^[23][0-9a-f]{0,3}:/.test(normalized) && !/^(2001:(?:db8|0):|2002:)/.test(normalized);
  }
  return false;
}
export function validateSourceUrl(value: string): URL {
  if (typeof value !== 'string') throw new Error('SOURCE_URL_INVALID: 来源链接必须是文字。');
  let url: URL; try { url = new URL(value); } catch { throw new Error('SOURCE_URL_INVALID: 来源链接无效。'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (value.length > 2048 || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !host || host === 'localhost' || !host.includes('.') && !isIP(host) || /(?:^|\.)(?:local|internal|localhost|test|invalid)$/.test(host) || (isIP(host) && !isPublicAddress(host))) throw new Error('SOURCE_URL_REJECTED: 仅支持无凭据的公共 HTTPS 来源。');
  url.hash = ''; return url;
}
/** Native HTTPS pins a checked public DNS address for each request, follows no implicit redirect and sends no browser cookies. */
export const publicSourceFetcher: SourceFetcher = async (value, signal) => {
  const url = validateSourceUrl(value); signal?.throwIfAborted();
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw new Error('SOURCE_PRIVATE_ADDRESS: 来源解析到非公共地址。');
  const pinned = addresses[0]!;
  return await new Promise<FetchResponse>((resolve, reject) => {
    const req = request(url, { signal, timeout: 10_000, headers: { 'user-agent': 'WhaleHaven/0.1 (user-selected source)', accept: 'text/html,application/rss+xml,application/atom+xml,text/plain;q=0.8', 'accept-encoding': 'identity' },
      lookup: (_hostname, options, callback) => options.all ? callback(null, [{ address: pinned.address, family: pinned.family }]) : callback(null, pinned.address, pinned.family) }, response => {
      const chunks: Buffer[] = []; let bytes = 0;
      response.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > MAX_BYTES) { response.destroy(new Error('SOURCE_TOO_LARGE: 来源超过1 MiB。')); return; } chunks.push(chunk); });
      response.on('error', reject); response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: Object.fromEntries(Object.entries(response.headers).map(([key, val]) => [key, Array.isArray(val) ? val.join(', ') : val])), body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('SOURCE_TIMEOUT: 来源请求超时。'))); req.on('error', reject); req.end();
  });
};
async function fetchReadable(url: string, fetcher: SourceFetcher, signal?: AbortSignal): Promise<{ url: string; response: FetchResponse }> {
  let target = validateSourceUrl(url);
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal?.throwIfAborted(); const response = await fetcher(target.href, signal); signal?.throwIfAborted();
    if (Buffer.byteLength(response.body, 'utf8') > MAX_BYTES) throw new Error('SOURCE_TOO_LARGE: 来源超过1 MiB。');
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === 3 || !response.headers.location) throw new Error('SOURCE_REDIRECT_LIMIT: 来源跳转过多或没有目标。');
      target = validateSourceUrl(new URL(response.headers.location, target).href); continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`SOURCE_HTTP_ERROR: 来源返回${response.status}。`);
    if (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') throw new Error('SOURCE_ENCODING_UNSUPPORTED: 来源使用了首版不支持的压缩格式，请导入可读文字。');
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(response.headers['content-type'] ?? '')?.[1]?.toLowerCase();
    if (charset && !['utf-8', 'utf8', 'us-ascii'].includes(charset)) throw new Error('SOURCE_CHARSET_UNSUPPORTED: 首版仅接收UTF-8文字，请转换后导入。');
    return { url: target.href, response };
  }
  throw new Error('SOURCE_REDIRECT_LIMIT');
}
function insertItems(state: LearningState, items: LearningItem[]): LearningState {
  if (state.items.length + items.length > 200) throw new Error('LEARNING_FULL: 收件箱最多保存200份材料，请先整理。');
  return { ...state, items: [...items, ...state.items], cards: [...state.cards] };
}
export function importMaterial(state: LearningState, input: MaterialInput, now = Date.now()): LearningState {
  const title = bounded(input.title, '标题', 160), fetchedAt = iso(now), url = input.url ? validateSourceUrl(input.url).href : undefined;
  if (input.kind === 'video-link') {
    if (!url) throw new Error('SOURCE_URL_REQUIRED: 视频记录需要原链接。');
    return insertItems(state, [{ id: randomUUID(), title, kind: input.kind, text: '', url, material: 'link-only', fetchedAt, status: 'metadata-only', warning: '仅保存链接，尚未取得字幕或画面；未观看视频。请导入实际字幕后整理笔记。', trust: 'external-data' }]);
  }
  if (!['text', 'srt', 'vtt'].includes(input.kind)) throw new Error('LEARNING_KIND_INVALID: 未知材料类型。');
  const text = bounded(input.text, '材料'), cues = input.kind === 'text' ? undefined : parseSubtitles(text, input.kind);
  const body = cues ? cues.map(cue => cue.text).join('\n') : text;
  return insertItems(state, [{ id: randomUUID(), title, kind: input.kind, text: body, ...(cues ? { cues } : {}), ...(url ? { url } : {}), material: cues ? 'subtitles' : 'text', fetchedAt, status: 'ready', ...(cues ? { warning: '依据导入字幕整理，未分析视频画面。' } : {}), trust: 'external-data' }]);
}
function childText(parent: Element, names: string[]): string {
  for (const name of names) {
    const node = Array.from(parent.childNodes).find(child => child.nodeType === 1 && (child as Element).localName === name);
    if (node?.textContent?.trim()) return node.textContent.trim();
  }
  return '';
}
function parseFeed(xml: string, url: string, now: number): LearningItem[] {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('RSS_DTD_REJECTED: 不接受含DTD或自定义实体的订阅。');
  let parsed; try { parsed = new DOMParser({ onError: () => { throw new Error('malformed'); } }).parseFromString(xml, 'application/xml'); } catch { throw new Error('RSS_MALFORMED: RSS/Atom格式不完整。'); }
  if (!parsed.documentElement || !['rss', 'feed', 'RDF'].includes(parsed.documentElement.localName ?? '')) throw new Error('RSS_ROOT_INVALID: 来源不是RSS或Atom。');
  const entries = Array.from(parsed.getElementsByTagName('*')).filter(node => ['item', 'entry'].includes(node.localName ?? '')).slice(0, 30);
  const items = entries.map(entry => {
    const title = cleanText(childText(entry, ['title'])).slice(0, 160) || '未命名订阅条目';
    const body = cleanText(childText(entry, ['encoded', 'content', 'description', 'summary'])).slice(0, MAX_TEXT);
    const linkElement = Array.from(entry.childNodes).find(child => child.nodeType === 1 && (child as Element).localName === 'link' && !['enclosure', 'self'].includes((child as Element).getAttribute('rel') ?? '')) as Element | undefined;
    const link = childText(entry, ['link']) || linkElement?.getAttribute('href');
    let entryUrl: string | undefined; if (link) { try { entryUrl = validateSourceUrl(new URL(String(link), url).href).href; } catch { /* Preserve feed provenance without exposing an unsafe entry link. */ } }
    const publication = Date.parse(childText(entry, ['pubDate', 'published', 'updated', 'date']));
    return { id: randomUUID(), title, kind: 'rss' as const, text: body, url: entryUrl ?? url, feedUrl: url, material: 'rss-excerpt' as const, fetchedAt: iso(now), ...(Number.isFinite(publication) ? { publishedAt: iso(publication) } : {}), status: body ? 'ready' as const : 'metadata-only' as const,
      warning: body ? '仅取得订阅条目的摘录，不代表已读取链接全文。' : '订阅只有标题或链接，尚未取得正文。', trust: 'external-data' as const };
  });
  if (!items.length) throw new Error('RSS_EMPTY: 订阅中没有可读条目。'); return items;
}
export async function fetchMaterial(state: LearningState, input: { url: string; kind: 'article' | 'rss' }, now = Date.now(), fetcher: SourceFetcher = publicSourceFetcher, signal?: AbortSignal): Promise<LearningState> {
  if (!['article', 'rss'].includes(input.kind)) throw new Error('LEARNING_KIND_INVALID: 未知获取类型。');
  const loaded = await fetchReadable(input.url, fetcher, signal), type = loaded.response.headers['content-type'] ?? '';
  if (input.kind === 'rss') return insertItems(state, parseFeed(loaded.response.body, loaded.url, now));
  if (/application\/pdf/i.test(type)) throw new Error('SOURCE_PDF: 这是 PDF 链接，请先下载文件，再用“添加 PDF”加入书架。');
  if (type && !/(?:text\/(?:html|plain)|application\/xhtml\+xml)/i.test(type)) throw new Error('SOURCE_TYPE_UNSUPPORTED: 首版仅获取可读网页或纯文本，不下载视频。');
  const source = loaded.response.body;
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(source)?.[1] ?? /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(source)?.[1] ?? source.replace(/<(head|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const text = cleanText(article).slice(0, MAX_TEXT), title = cleanText(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] ?? new URL(loaded.url).hostname).slice(0, 160);
  if (!text) throw new Error('SOURCE_EMPTY: 没有取得可读正文，不能从标题生成学习内容。');
  return insertItems(state, [{ id: randomUUID(), title, kind: 'article', text, url: loaded.url, material: 'article', fetchedAt: iso(now), status: 'ready', warning: '本地提取页面文字，未执行页面脚本；不代表完整页面或媒体内容。', trust: 'external-data' }]);
}
export async function refreshMaterial(state: LearningState, itemId: string, now = Date.now(), fetcher: SourceFetcher = publicSourceFetcher, signal?: AbortSignal): Promise<LearningState> {
  const previous = state.items.find(item => item.id === itemId);
  if (!previous) throw new Error('LEARNING_ITEM_MISSING: 未找到材料。');
  if (!previous.url || !['article', 'rss'].includes(previous.kind)) throw new Error('SOURCE_REFRESH_UNSUPPORTED: 导入材料和视频链接不能自动刷新；请导入新材料。');
  try {
    const loaded = await fetchMaterial(createLearningState(), { url: previous.feedUrl ?? previous.url, kind: previous.kind as 'article' | 'rss' }, now, fetcher, signal);
    const fresh = previous.kind === 'rss' ? loaded.items.find(item => item.url === previous.url && item.title === previous.title) : loaded.items[0];
    if (!fresh) throw new Error('SOURCE_ENTRY_MISSING: 原订阅条目已不在当前来源中。');
    return { ...state, items: state.items.map(item => item.id === itemId ? { ...fresh, id: itemId } : item) };
  } catch (error) {
    signal?.throwIfAborted();
    return { ...state, items: state.items.map(item => item.id === itemId ? { ...item, status: 'refresh-failed', warning: `无法刷新，保留原材料（获取于${item.fetchedAt}）：${error instanceof Error ? error.message.slice(0, 200) : '来源失败'}` } : item) };
  }
}
export function saveLearningCard(state: LearningState, itemId: string, kind: CardKind, fields: { title?: string; summary?: string; expression?: string; meaning?: string; context?: string; example?: string } = {}, now = Date.now()): LearningState {
  const item = state.items.find(candidate => candidate.id === itemId);
  if (!item || !item.text || item.status === 'metadata-only') throw new Error('LEARNING_NO_MATERIAL: 未取得正文，不能把链接或标题当成已学习内容。');
  if (!['meme', 'news', 'video-note', 'note'].includes(kind)) throw new Error('LEARNING_CARD_INVALID: 未知学习卡类型。');
  if (kind === 'video-note' && item.material !== 'subtitles') throw new Error('LEARNING_SUBTITLES_REQUIRED: 视频笔记需要实际字幕材料，首版没有画面分析。');
  if (state.cards.length >= 400) throw new Error('LEARNING_CARDS_FULL: 收藏上限为400张。');
  for (const [key, value] of Object.entries(fields)) if (value !== undefined && (typeof value !== 'string' || value.length > (key === 'summary' ? 2000 : 1000))) throw new Error('LEARNING_CARD_FIELD_INVALID: 卡片字段过长。');
  const source: MaterialSource = { title: item.title, ...(item.url ? { url: item.url } : {}), material: item.material, fetchedAt: item.fetchedAt, ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}) };
  const card: LearningCard = { id: randomUUID(), itemId, kind, title: fields.title?.trim() || item.title, summary: fields.summary?.trim() || item.text.slice(0, 900),
    ...(kind === 'meme' ? { expression: fields.expression?.trim() || item.text.split('\n')[0]!.slice(0, 120), meaning: fields.meaning?.trim() || '', context: fields.context?.trim() || '', example: fields.example?.trim() || '' } : {}),
    preference: 'neutral', frequency: 'rare', source, createdAt: iso(now), ...(kind === 'news' ? { expiresAt: iso((item.publishedAt ? Date.parse(item.publishedAt) : now) + 72 * 60 * 60_000) } : {}), confirmedByUser: true };
  return { ...state, cards: [card, ...state.cards] };
}
export function setCardPreference(state: LearningState, cardId: string, preference: LearningCard['preference'], frequency: LearningCard['frequency'] = 'rare'): LearningState {
  if (!['neutral', 'like', 'disabled'].includes(preference) || !['rare', 'normal'].includes(frequency)) throw new Error('LEARNING_PREFERENCE_INVALID: 无效收藏偏好。');
  if (!state.cards.some(card => card.id === cardId)) throw new Error('LEARNING_CARD_MISSING: 未找到收藏卡。');
  return { ...state, cards: state.cards.map(card => card.id === cardId ? { ...card, preference, frequency } : card) };
}
export function isCardStale(card: LearningCard, now = Date.now()): boolean { return card.kind === 'news' && !!card.expiresAt && Date.parse(card.expiresAt) <= now; }
export function searchLearning(state: LearningState, query: string, now = Date.now(), limit = 12): LearningCard[] {
  if (typeof query !== 'string' || query.length > 500 || !Number.isInteger(limit) || limit < 1 || limit > 40) throw new Error('LEARNING_QUERY_INVALID: 搜索条件无效。');
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return state.cards.filter(card => card.preference !== 'disabled' && !isCardStale(card, now)).map(card => {
    const text = [card.title, card.summary, card.expression, card.meaning, card.context, card.example].join(' ').toLocaleLowerCase();
    return { card, score: terms.reduce((sum, term) => sum + (text.includes(term) ? 1 : 0), 0) };
  }).filter(item => !terms.length || item.score > 0).sort((a, b) => b.score - a.score || Number(b.card.preference === 'like') - Number(a.card.preference === 'like')).slice(0, limit).map(item => structuredClone(item.card));
}
export function validateLearningState(value: unknown): LearningState {
  const state = value as LearningState;
  if (!state || state.version !== 1 || !Array.isArray(state.items) || !Array.isArray(state.cards) || state.items.length > 200 || state.cards.length > 400) throw new Error('LEARNING_STATE_INVALID: 学习收件箱格式不正确。');
  const itemIds = new Set<string>(), cardIds = new Set<string>();
  for (const item of state.items) {
    if (!item || typeof item.id !== 'string' || !item.id || itemIds.has(item.id) || item.id.length > 100 || !['text', 'srt', 'vtt', 'video-link', 'article', 'rss'].includes(item.kind) || typeof item.text !== 'string' || item.text.length > MAX_TEXT || !['ready', 'metadata-only', 'refresh-failed'].includes(item.status) || !['text', 'subtitles', 'article', 'rss-excerpt', 'link-only'].includes(item.material) || item.trust !== 'external-data' || !validDate(item.fetchedAt) || (item.warning !== undefined && (typeof item.warning !== 'string' || item.warning.length > 2000))) throw new Error('LEARNING_ITEM_INVALID: 材料记录无效。');
    bounded(item.title, '标题', 160); if (item.url) validateSourceUrl(item.url); if (item.feedUrl) validateSourceUrl(item.feedUrl); if (item.publishedAt !== undefined && !validDate(item.publishedAt)) throw new Error('LEARNING_DATE_INVALID');
    if (item.cues && (!Array.isArray(item.cues) || item.cues.length > 1000 || item.cues.some(cue => !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start || typeof cue.text !== 'string' || cue.text.length > MAX_TEXT))) throw new Error('LEARNING_CUES_INVALID');
    itemIds.add(item.id);
  }
  for (const card of state.cards) {
    if (!card || typeof card.id !== 'string' || !card.id || cardIds.has(card.id) || card.id.length > 100 || !itemIds.has(card.itemId) || !['meme', 'news', 'video-note', 'note'].includes(card.kind) || !['neutral', 'like', 'disabled'].includes(card.preference) || !['rare', 'normal'].includes(card.frequency) || card.confirmedByUser !== true || typeof card.summary !== 'string' || card.summary.length > 2000 || !validDate(card.createdAt) || !card.source || !validDate(card.source.fetchedAt)) throw new Error('LEARNING_CARD_INVALID: 收藏记录无效。');
    bounded(card.title, '卡片标题', 1000); bounded(card.source.title, '来源标题', 160); if (card.source.url) validateSourceUrl(card.source.url); if (!['text', 'subtitles', 'article', 'rss-excerpt', 'link-only'].includes(card.source.material) || (card.source.publishedAt !== undefined && !validDate(card.source.publishedAt)) || (card.expiresAt !== undefined && !validDate(card.expiresAt))) throw new Error('LEARNING_DATE_INVALID');
    for (const key of ['expression', 'meaning', 'context', 'example'] as const) if (card[key] !== undefined && (typeof card[key] !== 'string' || card[key]!.length > 1000)) throw new Error('LEARNING_CARD_FIELD_INVALID');
    cardIds.add(card.id);
  }
  return structuredClone(state);
}
