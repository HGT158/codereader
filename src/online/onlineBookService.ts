import type {
  BookMeta,
  OnlineBookMeta,
  OnlineBookSource,
  OnlineChapterMeta,
  OnlineSearchResult,
  SourceCharset,
} from '../shared/types';
import { ChapterCache, type CachedChapter } from './chapterCache';
import { encodeQueryComponent, fetchHtml, normalizeHttpUrl, OnlineFetchError, type FetchHtmlOptions } from './httpClient';
import {
  extractFoldedTocRequest,
  findTocEntryUrl,
  findTocNextPageUrl,
  findTocSelectPageUrls,
  isTransientChapterContent,
  mergeChapterLists,
  mergeFoldedChapters,
  normalizeDescendingChapters,
  parseChapterPage,
  parseFoldedTocResponse,
  parseSearchPage,
  parseTocPage,
} from './siteParser';

export type OnlineServiceErrorCode =
  | 'toc-not-found'
  | 'not-online-book'
  | 'chapter-not-found'
  | 'content-not-found';

export class OnlineServiceError extends Error {
  constructor(
    message: string,
    readonly code: OnlineServiceErrorCode,
    readonly details?: { chapterTitle?: string },
  ) {
    super(message);
    this.name = 'OnlineServiceError';
  }
}

export interface FetchedOnlineBook {
  title: string;
  online: OnlineBookMeta;
}

export interface SearchBooksOutput {
  results: OnlineSearchResult[];
  failedSources: Array<{ sourceName: string; reason: string; error?: unknown }>;
}

export interface OnlineServiceOptions {
  getSources: () => OnlineBookSource[];
  getTimeoutMs?: () => number;
  prefetchCount?: number;
  fetcher?: typeof fetchHtml;
}

const maxChapterPages = 15;
const maxTocPages = 200;

/** 默认的笔趣阁风格自定义书源模板，供用户一键插入后替换为实际可用域名 */
export const sampleBiqugeSourceTemplate: OnlineBookSource = {
  id: 'custom-biquge-template',
  name: '笔趣阁模板（请替换为可用域名）',
  baseUrl: 'https://example.biquge.invalid',
  charset: 'auto',
  search: {
    url: 'https://example.biquge.invalid/search.php?q={{keyword}}',
    method: 'GET',
    listSelector: '.result-list .result-item, table.grid tr',
    titleSelector: '.result-game-item-title-link, td:first-child a',
    urlSelector: '.result-game-item-title-link, td:first-child a',
    authorSelector: '.result-game-item-info-tag:first-child span:last-child, td:nth-child(3)',
  },
  toc: {
    titleSelector: '#info h1',
    authorSelector: '#info p:first-child',
    listSelector: '#list dd a',
    skipCount: 0,
    reverse: false,
  },
  content: {
    contentSelector: '#content',
    titleSelector: '.bookname h1',
    removeSelectors: ['p.readinline', '.bottem2'],
  },
};

function normalizeOrigin(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** 校验并清洗用户配置中的书源数组 */
export function sanitizeOnlineSources(raw: unknown): OnlineBookSource[] {
  if (!Array.isArray(raw)) return [];
  const valid: OnlineBookSource[] = [];
  const seenIds = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<OnlineBookSource>;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const baseUrl = typeof candidate.baseUrl === 'string' ? candidate.baseUrl.trim() : '';
    if (!id || !name || !baseUrl || seenIds.has(id)) continue;

    let normalizedBase: string;
    try {
      normalizedBase = normalizeHttpUrl(baseUrl);
    } catch {
      continue;
    }

    const charset: SourceCharset = candidate.charset === 'utf-8' || candidate.charset === 'gb18030'
      ? candidate.charset : 'auto';

    seenIds.add(id);
    valid.push({
      id,
      name,
      baseUrl: normalizedBase,
      charset,
      headers: candidate.headers && typeof candidate.headers === 'object' ? { ...candidate.headers } : undefined,
      search: candidate.search && typeof candidate.search.url === 'string'
        && typeof candidate.search.listSelector === 'string'
        && typeof candidate.search.titleSelector === 'string'
        ? candidate.search : undefined,
      toc: candidate.toc && typeof candidate.toc.listSelector === 'string' ? candidate.toc : undefined,
      content: candidate.content && typeof candidate.content.contentSelector === 'string' ? candidate.content : undefined,
    });
  }

  return valid;
}

/**
 * 在线小说核心服务：负责书源匹配、搜索、目录解析、章节按需拉取、两级缓存与下一章静默预取。
 */
export class OnlineBookService {
  private readonly inFlight = new Map<string, { id: symbol; promise: Promise<CachedChapter> }>();
  private readonly bookGenerations = new Map<string, number>();
  private readonly activeBookControllers = new Map<string, Set<AbortController>>();
  private readonly fetcher: typeof fetchHtml;
  private readonly prefetchCount: number;

  constructor(
    private readonly cache: ChapterCache,
    private readonly options: OnlineServiceOptions,
  ) {
    this.fetcher = options.fetcher ?? fetchHtml;
    this.prefetchCount = options.prefetchCount ?? 2;
  }

  getSources(): OnlineBookSource[] {
    return this.options.getSources();
  }

  getSearchableSources(): OnlineBookSource[] {
    return this.getSources().filter(source => Boolean(source.search));
  }

  findSourceForUrl(url: string, preferredSourceId?: string): OnlineBookSource | undefined {
    const sources = this.getSources();
    if (preferredSourceId) {
      const exact = sources.find(source => source.id === preferredSourceId);
      if (exact) return exact;
    }
    const targetOrigin = normalizeOrigin(url);
    if (!targetOrigin) return undefined;
    return sources.find(source => normalizeOrigin(source.baseUrl) === targetOrigin);
  }

  private requestOptions(source?: OnlineBookSource, extra?: FetchHtmlOptions): FetchHtmlOptions {
    return {
      charset: source?.charset ?? 'auto',
      headers: source?.headers,
      timeoutMs: this.options.getTimeoutMs?.() ?? 15000,
      ...extra,
    };
  }

  /** 按目录页或简介页 URL 拉取完整小说元数据与章节目录（支持折叠展开、目录分页自动合并与纯倒序目录归一） */
  async fetchBookByUrl(rawUrl: string, sourceId?: string, signal?: AbortSignal): Promise<FetchedOnlineBook> {
    let tocUrl = normalizeHttpUrl(rawUrl);
    let source = this.findSourceForUrl(tocUrl, sourceId);
    let response = await this.fetcher(tocUrl, this.requestOptions(source, { signal }));
    let parsed = parseTocPage(response.html, response.url, source);

    // 若用户输入的是书籍简介页而非目录页，尝试自动跟随「章节列表 / 全部章节」入口
    if (parsed.chapters.length === 0) {
      const entryUrl = findTocEntryUrl(response.html, response.url);
      if (entryUrl) {
        tocUrl = entryUrl;
        source = this.findSourceForUrl(tocUrl, sourceId) ?? source;
        response = await this.fetcher(tocUrl, this.requestOptions(source, {
          signal,
          headers: { ...source?.headers, referer: rawUrl },
        }));
        const entryParsed = parseTocPage(response.html, response.url, source);
        parsed = {
          title: entryParsed.title || parsed.title,
          author: entryParsed.author ?? parsed.author,
          chapters: entryParsed.chapters,
        };
      }
    }

    if (parsed.chapters.length === 0) {
      throw new OnlineServiceError(
        '未能从该页面识别到章节目录。请确认这是小说目录页，或在设置中配置对应书源的选择器规则。',
        'toc-not-found',
      );
    }

    let chapters = parsed.chapters;

    // 1. 若页面包含折叠目录展开接口（如 load_more），拉取中间折叠章节并无缝合并
    const foldedUrl = extractFoldedTocRequest(response.html, response.url);
    if (foldedUrl) {
      try {
        const expandedRes = await this.fetcher(foldedUrl, this.requestOptions(source, {
          signal,
          headers: { ...source?.headers, referer: response.url },
        }));
        const expandedChapters = parseFoldedTocResponse(expandedRes.html, response.url);
        chapters = mergeFoldedChapters(chapters, expandedChapters);
      } catch (error) {
        if (error instanceof OnlineFetchError && error.kind === 'cancelled') throw error;
        // 折叠展开请求异常时不阻塞基础阅读，保留已抓到的目录
      }
    }

    // 2. 若目录页存在分页（下一页链接或 <select> 分页下拉框），按序拉取并合并（上限 maxTocPages 页）
    const visitedTocUrls = new Set<string>([response.url]);
    const nextFromLink = findTocNextPageUrl(response.html, response.url, source);
    if (nextFromLink && !visitedTocUrls.has(nextFromLink)) {
      let currentNext: string | undefined = nextFromLink;
      for (let page = 1; page < maxTocPages && currentNext && !visitedTocUrls.has(currentNext); page++) {
        visitedTocUrls.add(currentNext);
        const pageRes = await this.fetcher(currentNext, this.requestOptions(source, {
          signal,
          headers: { ...source?.headers, referer: response.url },
        }));
        const pageParsed = parseTocPage(pageRes.html, pageRes.url, source);
        if (pageParsed.chapters.length === 0) break;
        chapters = mergeChapterLists(chapters, pageParsed.chapters);
        currentNext = findTocNextPageUrl(pageRes.html, pageRes.url, source);
      }
    } else {
      const selectPages = findTocSelectPageUrls(response.html, response.url).slice(0, maxTocPages - 1);
      for (const pageUrl of selectPages) {
        if (visitedTocUrls.has(pageUrl)) continue;
        visitedTocUrls.add(pageUrl);
        const pageRes = await this.fetcher(pageUrl, this.requestOptions(source, {
          signal,
          headers: { ...source?.headers, referer: response.url },
        }));
        const pageParsed = parseTocPage(pageRes.html, pageRes.url, source);
        if (pageParsed.chapters.length > 0) {
          chapters = mergeChapterLists(chapters, pageParsed.chapters);
        }
      }
    }

    // 3. 当未显式配置 toc.reverse 时，若整本目录明确为纯倒序（末章为第1章且序号单调递减），自动翻转为正序
    if (source?.toc?.reverse === undefined) {
      chapters = normalizeDescendingChapters(chapters);
    }

    return {
      title: parsed.title,
      online: {
        tocUrl: response.url,
        sourceId: source?.id,
        author: parsed.author,
        chapters,
        updatedAt: Date.now(),
      },
    };
  }

  /** 在指定书源或所有支持搜索的自定义书源中并发搜索小说（自动按书源 charset 选择 UTF-8 或 GB18030 编码参数） */
  async searchBooks(keyword: string, sourceId?: string, signal?: AbortSignal): Promise<SearchBooksOutput> {
    const trimmed = keyword.trim();
    if (!trimmed) return { results: [], failedSources: [] };

    const candidates = sourceId
      ? this.getSearchableSources().filter(source => source.id === sourceId)
      : this.getSearchableSources();

    const results: OnlineSearchResult[] = [];
    const failedSources: Array<{ sourceName: string; reason: string; error?: unknown }> = [];

    await Promise.all(candidates.map(async source => {
      const searchRule = source.search;
      if (!searchRule) return;

      const encodedKeyword = encodeQueryComponent(trimmed, source.charset ?? 'auto');
      const method = searchRule.method === 'POST' ? 'POST' : 'GET';
      const url = searchRule.url.replaceAll('{{keyword}}', encodedKeyword);
      const body = searchRule.body?.replaceAll('{{keyword}}', encodedKeyword);

      try {
        const response = await this.fetcher(url, this.requestOptions(source, {
          method,
          body,
          contentType: searchRule.contentType,
          signal,
        }));
        results.push(...parseSearchPage(response.html, response.url, source));
      } catch (error) {
        if (error instanceof OnlineFetchError && error.kind === 'cancelled') throw error;
        failedSources.push({
          sourceName: source.name,
          reason: error instanceof Error ? error.message : String(error),
          error,
        });
      }
    }));

    return { results, failedSources };
  }

  /** 按需获取单个章节内容（缓存优先，自动跳过并清理“正在手打中/软404”脏缓存，支持强制重抓与异步预取） */
  async getChapter(
    book: BookMeta,
    chapterId: string,
    triggerPrefetch = true,
    forceRefresh = false,
  ): Promise<CachedChapter> {
    const online = book.online;
    if (!online) throw new OnlineServiceError('该书籍不是在线书籍。', 'not-online-book');

    const index = online.chapters.findIndex(chapter => chapter.id === chapterId);
    if (index === -1) throw new OnlineServiceError('未找到对应章节。', 'chapter-not-found');

    const chapter = online.chapters[index];
    if (forceRefresh) {
      await this.cache.delete(book.id, chapter.id).catch(() => undefined);
    } else {
      const cached = await this.cache.get(book.id, chapter.id);
      if (cached) {
        if (!cached.transient && !isTransientChapterContent(cached.paragraphs)) {
          if (triggerPrefetch) this.prefetchUpcoming(book, index);
          return cached;
        }
        // 自动淘汰历史遗留的防盗占位或软 404 脏缓存
        await this.cache.delete(book.id, chapter.id).catch(() => undefined);
      }
    }

    const loaded = await this.loadAndCacheChapter(book.id, chapter, online.tocUrl, online.sourceId, forceRefresh);
    if (triggerPrefetch) this.prefetchUpcoming(book, index);
    return loaded;
  }

  private prefetchUpcoming(book: BookMeta, currentIndex: number): void {
    const online = book.online;
    if (!online || this.prefetchCount <= 0) return;

    for (let offset = 1; offset <= this.prefetchCount; offset++) {
      const nextChapter = online.chapters[currentIndex + offset];
      if (!nextChapter) break;
      void this.cache.get(book.id, nextChapter.id).then(existing => {
        if (existing && !existing.transient && !isTransientChapterContent(existing.paragraphs)) return;
        return this.loadAndCacheChapter(book.id, nextChapter, online.tocUrl, online.sourceId);
      }).catch(() => {
        // 后台预取失败静默忽略，等用户实际翻到该章时再前台报错
      });
    }
  }

  private loadAndCacheChapter(
    bookId: string,
    chapter: OnlineChapterMeta,
    tocUrl: string,
    sourceId?: string,
    forceRefresh = false,
  ): Promise<CachedChapter> {
    const key = `${bookId}:${chapter.id}`;
    if (!forceRefresh) {
      const existing = this.inFlight.get(key);
      if (existing) return existing.promise;
    }

    const generation = this.bookGenerations.get(bookId) ?? 0;
    const abortController = new AbortController();
    let controllers = this.activeBookControllers.get(bookId);
    if (!controllers) {
      controllers = new Set();
      this.activeBookControllers.set(bookId, controllers);
    }
    controllers.add(abortController);

    const flightId = Symbol();
    const promise = (async () => {
      try {
        const source = this.findSourceForUrl(chapter.url, sourceId) ?? this.findSourceForUrl(tocUrl, sourceId);
        const paragraphs: string[] = [];
        let title = chapter.title;
        let currentUrl: string | undefined = chapter.url;
        const visited = new Set<string>();

        for (let page = 0; page < maxChapterPages && currentUrl && !visited.has(currentUrl); page++) {
          visited.add(currentUrl);
          const response = await this.fetcher(currentUrl, this.requestOptions(source, {
            signal: abortController.signal,
          }));
          const parsed = parseChapterPage(response.html, response.url, source, page > 0 ? title : undefined);
          if (page === 0 && parsed.title) title = parsed.title;
          paragraphs.push(...parsed.paragraphs);
          currentUrl = parsed.nextPageUrl;
        }

        if (paragraphs.length === 0) {
          throw new OnlineServiceError(
            `未能提取《${chapter.title}》的正文内容，可能需要自定义正文选择器。`,
            'content-not-found',
            { chapterTitle: chapter.title },
          );
        }

        const transient = isTransientChapterContent(paragraphs);
        const result: CachedChapter = {
          chapterId: chapter.id,
          title,
          paragraphs,
          fetchedAt: Date.now(),
          ...(transient ? { transient: true } : {}),
        };
        // 若下载过程中该书已被移除/清空缓存，则不再写回磁盘避免留下孤儿缓存文件
        if (!transient && (this.bookGenerations.get(bookId) ?? 0) === generation) {
          await this.cache.set(bookId, result);
        }
        return result;
      } finally {
        controllers.delete(abortController);
        if (controllers.size === 0) {
          this.activeBookControllers.delete(bookId);
        }
        if (this.inFlight.get(key)?.id === flightId) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, { id: flightId, promise });
    return promise;
  }

  async clearBookCache(bookId: string): Promise<void> {
    this.bookGenerations.set(bookId, (this.bookGenerations.get(bookId) ?? 0) + 1);
    const controllers = this.activeBookControllers.get(bookId);
    if (controllers) {
      for (const controller of controllers) {
        controller.abort(new Error('book removed'));
      }
      this.activeBookControllers.delete(bookId);
    }
    const prefix = `${bookId}:`;
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) this.inFlight.delete(key);
    }
    await this.cache.clearBook(bookId);
  }
}
