import type { SourceCharset } from '../shared/types';

export interface FetchHtmlOptions {
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  charset?: SourceCharset;
  timeoutMs?: number;
  maxBytes?: number;
  /** 针对同一主机的最小请求间隔（毫秒）；远程主机默认 250ms，本机回环默认 0ms */
  minHostIntervalMs?: number;
  /** 429/5xx/网络闪断重试的基础等待毫秒数（默认 450ms，单测可调小） */
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
}

export interface FetchHtmlResult {
  url: string;
  status: number;
  html: string;
}

export type OnlineFetchErrorCode =
  | 'invalid-url'
  | 'unsupported-protocol'
  | 'non-html-content'
  | 'response-too-large'
  | 'blocked'
  | 'http-status'
  | 'cancelled'
  | 'timeout'
  | 'network';

export interface OnlineFetchErrorDetails {
  detail?: string;
  protocol?: string;
  mime?: string;
  sizeMb?: string;
  limitMb?: string;
  status?: number;
  seconds?: number;
}

export class OnlineFetchError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid-url' | 'timeout' | 'cancelled' | 'blocked' | 'http' | 'network',
    readonly status?: number,
    options?: ErrorOptions,
    readonly code?: OnlineFetchErrorCode,
    readonly details?: OnlineFetchErrorDetails,
  ) {
    super(message, options);
    this.name = 'OnlineFetchError';
  }
}

const defaultUserAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 单次网页响应默认最大允许 8MB，防止误粘贴大文件直链撑爆扩展宿主内存 */
export const defaultMaxResponseBytes = 8 * 1024 * 1024;

const binaryMimePattern =
  /^(image\/|audio\/|video\/|font\/|application\/(pdf|zip|x-zip-compressed|x-rar-compressed|x-7z-compressed|gzip|x-gzip|octet-stream|epub\+zip|wasm|msword|vnd\.))/i;

const hostNextAllowedAt = new Map<string, number>();

function defaultIntervalForHost(hostname: string): number {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]') {
    return 0;
  }
  return 250;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new OnlineFetchError('Request cancelled', 'cancelled', undefined, undefined, 'cancelled'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OnlineFetchError('Request cancelled', 'cancelled', undefined, undefined, 'cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitForHostRateLimit(url: string, overrideIntervalMs?: number, signal?: AbortSignal): Promise<void> {
  const parsed = new URL(url);
  const interval = overrideIntervalMs ?? defaultIntervalForHost(parsed.hostname);
  if (interval <= 0) return;

  const hostKey = parsed.host.toLowerCase();
  const now = Date.now();
  const scheduled = Math.max(now, hostNextAllowedAt.get(hostKey) ?? 0);
  hostNextAllowedAt.set(hostKey, scheduled + interval);

  if (hostNextAllowedAt.size > 256) {
    for (const [key, ts] of hostNextAllowedAt) {
      if (ts <= now) hostNextAllowedAt.delete(key);
    }
  }

  const delay = scheduled - now;
  if (delay > 0) {
    await sleepWithAbort(delay, signal);
  }
}

/** 校验并规范化 http/https URL，拒绝 file:// 等非网络协议 */
export function normalizeHttpUrl(rawUrl: string, baseUrl?: string): string {
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(rawUrl.trim(), baseUrl) : new URL(rawUrl.trim());
  } catch {
    throw new OnlineFetchError(`无效的网址：${rawUrl}`, 'invalid-url', undefined, undefined, 'invalid-url', {
      detail: rawUrl,
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new OnlineFetchError(
      `仅支持 http/https 网址：${parsed.protocol}`,
      'invalid-url',
      undefined,
      undefined,
      'unsupported-protocol',
      { protocol: parsed.protocol },
    );
  }
  parsed.hash = '';
  return parsed.toString();
}

function normalizeCharsetLabel(raw?: string): 'utf-8' | 'gb18030' | undefined {
  if (!raw) return undefined;
  const label = raw.trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (label === 'utf-8' || label === 'utf8') return 'utf-8';
  if (label === 'gbk' || label === 'gb2312' || label === 'gb18030' || label === 'gb_2312-80') return 'gb18030';
  return undefined;
}

function detectCharsetFromHeader(contentType: string | null): 'utf-8' | 'gb18030' | undefined {
  if (!contentType) return undefined;
  const match = /charset\s*=\s*([^\s;]+)/i.exec(contentType);
  return normalizeCharsetLabel(match?.[1]);
}

function detectCharsetFromMeta(bytes: Uint8Array): 'utf-8' | 'gb18030' | undefined {
  // 仅检查头部前 4KB 的 ASCII 字符以嗅探 <meta charset=...>
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  const direct = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i.exec(head);
  if (direct) return normalizeCharsetLabel(direct[1]);
  const httpEquiv = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9_-]+)/i.exec(head);
  if (httpEquiv) return normalizeCharsetLabel(httpEquiv[1]);
  return undefined;
}

function tryDecodeStrictUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** 按指定编码或自动嗅探将 HTML 字节流解码为字符串（对误标 utf-8 头的 GBK 字节流自动兜底，杜绝替换符乱码） */
export function decodeHtmlBytes(
  bytes: Uint8Array,
  preferred: SourceCharset = 'auto',
  contentType: string | null = null,
): string {
  const explicit = detectCharsetFromHeader(contentType) ?? detectCharsetFromMeta(bytes);

  if (preferred === 'utf-8') {
    return tryDecodeStrictUtf8(bytes) ?? new TextDecoder('gb18030').decode(bytes);
  }
  if (preferred === 'gb18030') {
    if (explicit === 'utf-8') {
      const utf8 = tryDecodeStrictUtf8(bytes);
      if (utf8 !== undefined) return utf8;
    }
    return new TextDecoder('gb18030').decode(bytes);
  }

  if (explicit === 'gb18030') {
    return new TextDecoder('gb18030').decode(bytes);
  }
  return tryDecodeStrictUtf8(bytes) ?? new TextDecoder('gb18030').decode(bytes);
}

let cachedGbkEncodeMap: Map<string, string> | undefined;

function getGbkEncodeMap(): Map<string, string> {
  if (cachedGbkEncodeMap) return cachedGbkEncodeMap;
  // 利用内置 ICU TextDecoder('gb18030') 一次性构建双字节 GBK 反向百分号编码表（23940 个码位，无外部依赖）
  const totalPairs = 126 * 190;
  const buf = new Uint8Array(totalPairs * 3);
  const pairHex: string[] = new Array(totalPairs);
  let idx = 0;
  for (let b1 = 0x81; b1 <= 0xfe; b1++) {
    const h1 = b1.toString(16).toUpperCase().padStart(2, '0');
    for (let b2 = 0x40; b2 <= 0xfe; b2++) {
      if (b2 === 0x7f) continue;
      const offset = idx * 3;
      buf[offset] = b1;
      buf[offset + 1] = b2;
      buf[offset + 2] = 0x0a;
      pairHex[idx] = `%${h1}%${b2.toString(16).toUpperCase().padStart(2, '0')}`;
      idx++;
    }
  }
  const decoded = new TextDecoder('gb18030').decode(buf).split('\n');
  const map = new Map<string, string>();
  for (let i = 0; i < totalPairs; i++) {
    const ch = decoded[i];
    if (ch && ch.length === 1 && ch !== '\ufffd' && !map.has(ch)) {
      map.set(ch, pairHex[i]);
    }
  }
  cachedGbkEncodeMap = map;
  return map;
}

/** 按书源字符集对搜索关键词进行 URL 百分号编码（兼容要求 GBK/GB18030 参数的老牌小说站搜索接口） */
export function encodeQueryComponent(text: string, charset: SourceCharset = 'auto'): string {
  if (charset !== 'gb18030') {
    return encodeURIComponent(text);
  }
  const gbkMap = getGbkEncodeMap();
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x30 && code <= 0x39)
      || (code >= 0x41 && code <= 0x5a)
      || (code >= 0x61 && code <= 0x7a)
      || ch === '-' || ch === '_' || ch === '.' || ch === '~'
    ) {
      out += ch;
    } else if (code < 0x80) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += gbkMap.get(ch) ?? encodeURIComponent(ch);
    }
  }
  return out;
}

function hasAntiBotChallengeMarkup(html: string): boolean {
  if (html.length >= 15000) return false;
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  if (/just a moment|attention required|verify you are human|access denied/i.test(title)) {
    return true;
  }
  return /id=["']?cf-browser-verification["']?/i.test(html);
}

function isAntiBotInterstitial(status: number, html: string): boolean {
  if (status === 403 || status === 429 || status === 503) return true;
  return hasAntiBotChallengeMarkup(html);
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(3000, Math.max(100, Number.parseInt(trimmed, 10) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(3000, Math.max(100, dateMs - Date.now()));
  }
  return undefined;
}

async function readResponseBytesWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  const limitMb = (maxBytes / (1024 * 1024)).toFixed(maxBytes >= 1024 * 1024 ? 0 : 2);
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      const sizeMb = (declared / (1024 * 1024)).toFixed(1);
      throw new OnlineFetchError(
        `目标响应体积过大（${sizeMb}MB，上限 ${limitMb}MB），已中止读取。`,
        'http',
        response.status,
        undefined,
        'response-too-large',
        { sizeMb, limitMb },
      );
    }
  }

  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new OnlineFetchError(
        `目标响应体积超过上限（>${limitMb}MB），已中止读取。`,
        'http',
        response.status,
        undefined,
        'response-too-large',
        { limitMb },
      );
    }
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new OnlineFetchError(
          `目标响应体积超过上限（>${limitMb}MB），已中止读取。`,
          'http',
          response.status,
          undefined,
          'response-too-large',
          { limitMb },
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface RetryableHttpSignal {
  retryAfterMs?: number;
  error: OnlineFetchError;
}

/** 发起标准 HTTP/HTTPS 请求并获取解码后的 HTML 文本（按主机限速，对偶发网络闪断与 429/5xx 瞬时异常自动退避重试） */
export async function fetchHtml(rawUrl: string, options: FetchHtmlOptions = {}): Promise<FetchHtmlResult> {
  const maxRetries = 2;
  const baseDelay = Math.max(10, options.retryBaseDelayMs ?? 450);

  for (let attempt = 0; ; attempt++) {
    const outcome = await fetchHtmlOnce(rawUrl, options);
    if ('html' in outcome) return outcome;

    if (attempt >= maxRetries || options.signal?.aborted) {
      throw outcome.error;
    }

    const delayMs = outcome.retryAfterMs ?? Math.round(baseDelay * Math.pow(2, attempt));
    await sleepWithAbort(delayMs, options.signal);
  }
}

async function fetchHtmlOnce(
  rawUrl: string,
  options: FetchHtmlOptions,
): Promise<FetchHtmlResult | RetryableHttpSignal> {
  const url = normalizeHttpUrl(rawUrl);
  await waitForHostRateLimit(url, options.minHostIntervalMs, options.signal);

  const timeoutMs = Math.max(1000, options.timeoutMs ?? 15000);
  const maxBytes = Math.max(1024, options.maxBytes ?? defaultMaxResponseBytes);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('timeout'));
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(options.signal?.reason ?? new Error('cancelled'));
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new OnlineFetchError('请求已取消', 'cancelled', undefined, undefined, 'cancelled');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const headers: Record<string, string> = {
      'user-agent': defaultUserAgent,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...options.headers,
    };
    if (options.method === 'POST' && options.body !== undefined && !headers['content-type'] && !headers['Content-Type']) {
      headers['content-type'] = options.contentType ?? 'application/x-www-form-urlencoded; charset=UTF-8';
    }

    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.method === 'POST' ? options.body : undefined,
      redirect: 'follow',
      signal: controller.signal,
    });

    const rawContentType = response.headers.get('content-type');
    const mime = rawContentType?.split(';')[0]?.trim().toLowerCase() ?? '';
    if (mime && binaryMimePattern.test(mime)) {
      await response.body?.cancel().catch(() => undefined);
      throw new OnlineFetchError(
        `目标网址返回了非网页文件（${mime}），请确认输入的是小说目录网页网址。`,
        'http',
        response.status,
        undefined,
        'non-html-content',
        { mime },
      );
    }

    const bytes = await readResponseBytesWithLimit(response, maxBytes);
    const html = decodeHtmlBytes(bytes, options.charset ?? 'auto', rawContentType);

    // 429 限流或 502/504/非 Cloudflare 503 网关瞬时抖动允许退避重试
    const isTransientStatus =
      response.status === 429
      || response.status === 502
      || response.status === 504
      || (response.status === 503 && !hasAntiBotChallengeMarkup(html));

    if (isTransientStatus) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      const error = response.status === 429 || response.status === 503
        ? new OnlineFetchError(
          `目标站点拒绝访问或存在人机校验/防抓取保护 (HTTP ${response.status})，请更换可访问的书源或网址。`,
          'blocked',
          response.status,
          undefined,
          'blocked',
          { status: response.status },
        )
        : new OnlineFetchError(
          `请求失败 (HTTP ${response.status})`,
          'http',
          response.status,
          undefined,
          'http-status',
          { status: response.status },
        );
      return { retryAfterMs, error };
    }

    if (isAntiBotInterstitial(response.status, html)) {
      throw new OnlineFetchError(
        `目标站点拒绝访问或存在人机校验/防抓取保护 (HTTP ${response.status})，请更换可访问的书源或网址。`,
        'blocked',
        response.status,
        undefined,
        'blocked',
        { status: response.status },
      );
    }

    if (!response.ok) {
      throw new OnlineFetchError(
        `请求失败 (HTTP ${response.status})`,
        'http',
        response.status,
        undefined,
        'http-status',
        { status: response.status },
      );
    }

    return {
      url: response.url || url,
      status: response.status,
      html,
    };
  } catch (error) {
    if (error instanceof OnlineFetchError) throw error;
    if (options.signal?.aborted) {
      throw new OnlineFetchError('请求已取消', 'cancelled', undefined, { cause: error }, 'cancelled');
    }
    if (timedOut || controller.signal.aborted) {
      const seconds = Math.round(timeoutMs / 1000);
      throw new OnlineFetchError(
        `请求超时（>${seconds}s）`,
        'timeout',
        undefined,
        { cause: error },
        'timeout',
        { seconds },
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      error: new OnlineFetchError(
        `网络请求失败：${detail}`,
        'network',
        undefined,
        { cause: error },
        'network',
        { detail },
      ),
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
