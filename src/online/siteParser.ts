import { createHash } from 'node:crypto';
import type {
  OnlineBookSource,
  OnlineChapterMeta,
  OnlineSearchResult,
} from '../shared/types';
import {
  extractStructuredText,
  getTextContent,
  parseHtml,
  querySelector,
  querySelectorAll,
  removeNode,
  walkElements,
  type ElementNode,
} from './htmlDom';
import { normalizeHttpUrl } from './httpClient';

export interface ParsedTocPage {
  title: string;
  author?: string;
  chapters: OnlineChapterMeta[];
}

export interface ParsedChapterPage {
  title?: string;
  paragraphs: string[];
  nextPageUrl?: string;
}

const commonTocContainers = [
  '#list dl',
  '#list',
  '.listmain dl',
  '.listmain',
  '#chapterlist',
  '#chapterList',
  '.chapter-list',
  '.chapterlist',
  '.chapters',
  'ul.chapter',
  '#catalog',
  '.catalog',
  '.box_con dl',
  '.section-list',
];

const highConfidenceContentSelectors = [
  '#content',
  '#chaptercontent',
  '#chapterContent',
  '#booktxt',
  '#BookText',
  '#txt',
  '.read-content',
  '.chapter-content',
  '.showtxt',
  '.txtnav',
];

const genericContentSelectors = [
  '.content',
  'article',
];

const defaultNoiseSelectors = [
  'script',
  'style',
  'noscript',
  'iframe',
  'ins',
  '.ad',
  '.ads',
  '.advert',
  '.bottem',
  '.bottem1',
  '.bottem2',
  '.page_chapter',
  '.read-nav',
];

const navigationLinkBlacklist = new Set([
  '首页', '主页', '书架', '我的书架', '加入书架', '加入书签', '返回目录', '目录',
  '上一页', '下一页', '上一章', '下一章', '尾页', '末页', '投推荐票', '推荐本书',
  '直达底部', '返回顶部', '登录', '注册', '报错', '求书', '排行榜', '完本小说',
]);

const chapterLikePattern = /^(第[零一二三四五六七八九十百千万两0-9]+[章回节卷部集篇]|Chapter\s+\d+|\d+\s*[.、:：\-\s])/i;

const inlineAdLinePatterns = [
  /^请记住本书首发域名/,
  /^笔趣阁.*阅读网址/,
  /^手机版阅读网址/,
  /^本章未完[，,。]?请点击下一页/,
  /^（本章未完.*）$/,
  /^\(本章未完.*\)$/,
  /^第\s*[（(]\s*\d+\s*\/\s*\d+\s*[)）]\s*页$/,
  /^天才一秒记住本站地址/,
  /^最快更新.*最新章节/,
  /^一秒记住【.*】/,
];

function cleanSpaces(text: string): string {
  return text.replace(/[\u00a0\u3000\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanBookTitle(raw: string): string {
  return cleanSpaces(raw)
    .replace(/(最新章节|全文阅读|无弹窗|笔趣阁|顶点小说|免费阅读).*$/i, '')
    .replace(/[-_|—–·\s]+$/, '')
    .trim();
}

function cleanAuthor(raw: string): string | undefined {
  const cleaned = cleanSpaces(raw)
    .replace(/^作\s*者\s*[:：]\s*/, '')
    .replace(/\s+(状态|分类|字数|最后更新|最新章节).*$/, '')
    .trim();
  return cleaned || undefined;
}

/** 为章节 URL 生成稳定的 12 位短 ID（便于目录刷新后复用本地缓存） */
export function chapterIdFromUrl(url: string): string {
  return `ch-${createHash('sha1').update(url).digest('hex').slice(0, 12)}`;
}

function resolveValidLink(href: string | undefined, baseUrl: string): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^javascript:/i.test(trimmed) || /^mailto:/i.test(trimmed)) {
    return undefined;
  }
  try {
    return normalizeHttpUrl(trimmed, baseUrl);
  } catch {
    return undefined;
  }
}

function extractTitleHeuristic(doc: ElementNode, pageUrl: string): string {
  const metaBookName = querySelector(doc, 'meta[property="og:novel:book_name"]')?.attrs.content;
  if (metaBookName?.trim()) return cleanSpaces(metaBookName);

  const metaTitle = querySelector(doc, 'meta[property="og:title"]')?.attrs.content;
  if (metaTitle?.trim()) {
    const cleaned = cleanBookTitle(metaTitle);
    if (cleaned) return cleaned;
  }

  for (const selector of ['#info h1', '.book-title h1', '.bookinfo h1', '.book-info h1', 'h1']) {
    const el = querySelector(doc, selector);
    const text = el ? cleanBookTitle(getTextContent(el)) : '';
    if (text) return text;
  }

  const titleEl = querySelector(doc, 'title');
  if (titleEl) {
    const cleaned = cleanBookTitle(getTextContent(titleEl));
    if (cleaned) return cleaned;
  }

  try {
    return new URL(pageUrl).hostname;
  } catch {
    return 'Online Book';
  }
}

function extractAuthorHeuristic(doc: ElementNode): string | undefined {
  const metaAuthor = querySelector(doc, 'meta[property="og:novel:author"]')?.attrs.content;
  if (metaAuthor?.trim()) return cleanAuthor(metaAuthor);

  const schemaAuthor = querySelector(doc, '[itemprop="author"]');
  if (schemaAuthor) {
    const author = cleanAuthor(getTextContent(schemaAuthor));
    if (author) return author;
  }

  for (const el of querySelectorAll(doc, '#info p, .book-info p, .bookinfo p, .author')) {
    const text = cleanSpaces(getTextContent(el));
    if (/作\s*者\s*[:：]/.test(text) || el.attrs.class?.includes('author')) {
      const author = cleanAuthor(text);
      if (author) return author;
    }
  }
  return undefined;
}

interface NumberedUrl {
  prefix: string;
  num: number;
  suffix: string;
}

function splitNumberedChapterUrl(url: string): NumberedUrl | undefined {
  const match = /^(.*\/)(\d+)(\.html?|\b[^/]*)$/i.exec(url);
  if (!match) return undefined;
  const num = Number.parseInt(match[2], 10);
  return Number.isSafeInteger(num) ? { prefix: match[1], num, suffix: match[3] } : undefined;
}

function hasNumberedDirection(chapters: OnlineChapterMeta[], direction: 'asc' | 'desc', minRatio = 0.75): boolean {
  const nums: number[] = [];
  for (const ch of chapters) {
    const parsed = splitNumberedChapterUrl(ch.url);
    if (parsed) nums.push(parsed.num);
  }
  if (nums.length < 3) return false;
  let matching = 0;
  const steps = nums.length - 1;
  for (let i = 1; i < nums.length; i++) {
    if (direction === 'asc' && nums[i] > nums[i - 1]) matching++;
    if (direction === 'desc' && nums[i] < nums[i - 1]) matching++;
  }
  return matching / steps >= minRatio;
}

/**
 * 针对笔趣阁 <dl> 目录提取正文区链接：
 * - 兼容单正文 <dt>（顶部“最新章节” + 下方“正文卷”）
 * - 兼容多卷分栏 <dt>（顶部“最新章节” + “第一卷” + “第二卷” + ...，或无预览区的纯多卷 <dt>），完整保留所有分卷
 */
function extractLinksFromDl(dl: ElementNode): ElementNode[] {
  const elementChildren = dl.children.filter((c): c is ElementNode => c.type === 'element');
  const leadingLinks: ElementNode[] = [];
  const sections: Array<{ heading: string; links: ElementNode[] }> = [];

  for (const child of elementChildren) {
    if (child.tag === 'dt') {
      sections.push({ heading: cleanSpaces(getTextContent(child)), links: [] });
    } else if (child.tag === 'dd') {
      const ddLinks = querySelectorAll(child, 'a[href]');
      if (sections.length === 0) leadingLinks.push(...ddLinks);
      else sections[sections.length - 1].links.push(...ddLinks);
    }
  }

  if (sections.length >= 2) {
    const first = sections[0];
    const restLinks = sections.slice(1).flatMap(section => section.links);
    if (restLinks.length > 0) {
      const restHrefs = new Set(restLinks.map(a => a.attrs.href?.trim()).filter(Boolean));
      const firstHrefs = first.links.map(a => a.attrs.href?.trim()).filter((h): h is string => Boolean(h));
      const overlap = firstHrefs.filter(h => restHrefs.has(h)).length;

      const hasLatestHeading = /最新章节|最近更新|最新更新/.test(first.heading)
        && !/第\s*[零一二三四五六七八九十百千万0-9]+\s*卷/.test(first.heading);
      const hasDuplicateOverlap = firstHrefs.length > 0 && firstHrefs.length <= 25
        && overlap / firstHrefs.length >= 0.5;
      const secondIsExplicitBody = sections.length === 2
        && /正文|全部章节|章节目录|完整目录/.test(sections[1].heading)
        && !/第\s*[零一二三四五六七八九十百千万0-9]+\s*卷/.test(first.heading);

      if (hasLatestHeading || hasDuplicateOverlap || secondIsExplicitBody) {
        return restLinks;
      }
    }
    return [...leadingLinks, ...sections.flatMap(section => section.links)];
  }

  return querySelectorAll(dl, 'a[href]');
}

function linksToChapters(links: ElementNode[], pageUrl: string, skipCount = 0, reverse = false): OnlineChapterMeta[] {
  const sliced = skipCount > 0 ? links.slice(skipCount) : links;
  const ordered = reverse ? [...sliced].reverse() : sliced;
  const seen = new Set<string>();
  const chapters: OnlineChapterMeta[] = [];

  for (const link of ordered) {
    const anchor = link.tag === 'a' ? link : querySelector(link, 'a[href]');
    if (!anchor) continue;
    const url = resolveValidLink(anchor.attrs.href, pageUrl);
    if (!url || url === pageUrl) continue;
    const title = cleanSpaces(getTextContent(anchor));
    if (!title || navigationLinkBlacklist.has(title)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    chapters.push({ id: chapterIdFromUrl(url), title, url });
  }
  return chapters;
}

function pageDirectoryPrefix(pageUrl: string): string | undefined {
  try {
    const parsed = new URL(pageUrl);
    const dir = parsed.pathname.endsWith('/')
      ? parsed.pathname
      : parsed.pathname.replace(/\/[^/]*$/, '/');
    return `${parsed.origin}${dir}`;
  } catch {
    return undefined;
  }
}

function hasAncestorInSet(node: ElementNode, set: Set<ElementNode>): boolean {
  let cur = node.parent;
  while (cur) {
    if (set.has(cur)) return true;
    cur = cur.parent;
  }
  return false;
}

function findBestTocContainerHeuristic(doc: ElementNode, pageUrl: string): OnlineChapterMeta[] {
  const dirPrefix = pageDirectoryPrefix(pageUrl);

  // 1. 优先匹配常见小说站点目录容器（支持同页多个分卷容器合并，并自动剔除顶部的“最新章节”倒序预览块）
  for (const selector of commonTocContainers) {
    const matched = querySelectorAll(doc, selector);
    if (matched.length === 0) continue;
    const matchedSet = new Set(matched);
    const topContainers = matched.filter(el => !hasAncestorInSet(el, matchedSet));

    const lists = topContainers
      .map(container => {
        const links = container.tag === 'dl' ? extractLinksFromDl(container) : querySelectorAll(container, 'a[href]');
        return linksToChapters(links, pageUrl);
      })
      .filter(list => list.length > 0);
    if (lists.length === 0) continue;

    let activeLists = lists;
    if (lists.length >= 2) {
      const first = lists[0];
      const restUrls = new Set(lists.slice(1).flatMap(list => list.map(ch => ch.url)));
      const overlap = first.filter(ch => restUrls.has(ch.url)).length;
      const firstIsPreview = first.length <= 25 && (
        overlap / first.length >= 0.5
        || (hasNumberedDirection(first, 'desc') && hasNumberedDirection(lists[1], 'asc'))
      );
      if (firstIsPreview) activeLists = lists.slice(1);
    }

    const chapters = mergeChapterLists(...activeLists);
    if (
      chapters.length >= 3
      || (chapters.length >= 1 && chapters.some(ch => chapterLikePattern.test(ch.title)))
    ) {
      return chapters;
    }
  }

  // 2. 通用聚类兜底：寻找章节链接密度最高且最紧凑的容器（兼容 ul/ol/dl/table/div）
  let best: OnlineChapterMeta[] = [];
  let bestScore = 0;
  let shortBookFallback: OnlineChapterMeta[] = [];

  walkElements(doc, el => {
    if (!['dl', 'ul', 'ol', 'table', 'tbody', 'div', 'section', 'main'].includes(el.tag)) return;
    const links = el.tag === 'dl' ? extractLinksFromDl(el) : querySelectorAll(el, 'a[href]');
    if (links.length < 1 || links.length > 20000) return;

    // 避免选中包裹整页导航与页脚的最外层容器
    if ((el.tag === 'div' || el.tag === 'table') && querySelectorAll(el, 'nav, header, footer').length >= 2) return;

    const chapters = linksToChapters(links, pageUrl);
    if (chapters.length === 0) return;

    // 兼容仅 1~2 章的刚开书新书或短篇：仅当容器内全部链接均符合章回命名且位于同目录下时作为兜底候选
    if (chapters.length < 3) {
      if (
        chapters.length > shortBookFallback.length
        && chapters.every(ch => chapterLikePattern.test(ch.title) && (!dirPrefix || ch.url.startsWith(dirPrefix)))
      ) {
        shortBookFallback = chapters;
      }
      return;
    }

    const chapterLikeCount = chapters.filter(ch => chapterLikePattern.test(ch.title)).length;
    const chapterRatio = chapterLikeCount / chapters.length;
    const sameDirCount = dirPrefix ? chapters.filter(ch => ch.url.startsWith(dirPrefix)).length : 0;
    const sameDirRatio = sameDirCount / chapters.length;

    // 对同目录页路径前缀和章回标题高占比容器给予显著加权，抑制包含全站导航的超大外层容器
    const quality = 0.25 + chapterRatio * 2.5 + sameDirRatio * 3.0;
    const noisePenalty = 1 / (1 + Math.max(0, chapters.length - Math.max(sameDirCount, chapterLikeCount)) * 0.08);
    const score = chapters.length * quality * noisePenalty;
    if (score > bestScore) {
      bestScore = score;
      best = sameDirCount >= 3 && sameDirRatio >= 0.6
        ? chapters.filter(ch => ch.url.startsWith(dirPrefix!))
        : chapters;
    }
  });

  return best.length > 0 ? best : shortBookFallback;
}

/** 若输入的是书籍简介页而非目录页，尝试定位「章节列表 / 全部章节」目录入口 URL（不跟随“点击阅读”以防误入第一章正文） */
export function findTocEntryUrl(html: string, pageUrl: string): string | undefined {
  const doc = parseHtml(html);
  const entryTextPattern = /^(章节列表|章节目录|完整目录|全部章节|查看目录|查看全部章节|目录列表)$/;
  for (const anchor of querySelectorAll(doc, 'a[href]')) {
    const text = cleanSpaces(getTextContent(anchor));
    if (!entryTextPattern.test(text)) continue;
    const candidate = resolveValidLink(anchor.attrs.href, pageUrl);
    if (!candidate || candidate === pageUrl) continue;
    try {
      if (new URL(candidate).origin === new URL(pageUrl).origin) return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

function isTocPaginationUrl(currentUrl: string, candidateUrl: string): boolean {
  if (currentUrl === candidateUrl) return false;
  try {
    const cur = new URL(currentUrl);
    const next = new URL(candidateUrl);
    if (cur.origin !== next.origin) return false;
    // 同路径仅分页参数变化（?page=2 / ?p=2）
    if (cur.pathname === next.pathname && next.search !== cur.search) {
      return /(?:^|[?&])(page|p|index|pn)=\d+/i.test(next.search);
    }
    // 同目录下的目录分页文件（如 /book/123/index_2.html、/book/123/list_2.html、/book/123/2/）
    const curDir = pageDirectoryPrefix(currentUrl);
    if (!curDir || !candidateUrl.startsWith(curDir)) return false;
    const rel = next.pathname.slice(new URL(curDir).pathname.length);
    return /^(index|list|catalog|chapters?|page)?[_-]?\d+(\.html?|\/)?$/i.test(rel);
  } catch {
    return false;
  }
}

/** 识别目录分页的「下一页」链接（支持书源自定义 toc.nextPageSelector 或通用分页识别） */
export function findTocNextPageUrl(html: string, pageUrl: string, source?: OnlineBookSource): string | undefined {
  const doc = parseHtml(html);
  const customSelector = source?.toc?.nextPageSelector;
  if (customSelector) {
    const el = querySelector(doc, customSelector);
    const anchor = el?.tag === 'a' ? el : el ? querySelector(el, 'a[href]') : undefined;
    const candidate = resolveValidLink(anchor?.attrs.href, pageUrl);
    return candidate && candidate !== pageUrl ? candidate : undefined;
  }

  for (const anchor of querySelectorAll(doc, 'a[href]')) {
    const text = cleanSpaces(getTextContent(anchor));
    if (text !== '下一页' && text !== '下一頁' && text !== '下页') continue;
    const candidate = resolveValidLink(anchor.attrs.href, pageUrl);
    if (candidate && isTocPaginationUrl(pageUrl, candidate)) return candidate;
  }
  return undefined;
}

/** 识别移动版/分页式小说目录中的 <select> 翻页下拉框所有分页 URL */
export function findTocSelectPageUrls(html: string, pageUrl: string): string[] {
  const doc = parseHtml(html);
  const seen = new Set<string>([pageUrl]);
  const urls: string[] = [];

  for (const select of querySelectorAll(doc, 'select')) {
    const options = querySelectorAll(select, 'option[value]');
    if (options.length < 2 || options.length > 200) continue;
    const pageCandidates: string[] = [];
    for (const option of options) {
      const label = cleanSpaces(getTextContent(option));
      if (!/第\s*\d+\s*[-~—至]\s*\d+|第\s*\d+\s*页|\d+\s*\/\s*\d+/.test(label)) continue;
      const candidate = resolveValidLink(option.attrs.value, pageUrl);
      if (candidate && !seen.has(candidate)) pageCandidates.push(candidate);
    }
    if (pageCandidates.length >= 1) {
      for (const candidate of pageCandidates) {
        seen.add(candidate);
        urls.push(candidate);
      }
      break;
    }
  }
  return urls;
}

function encodeQuanbenCallback(cb: string, alphabet: string): string {
  let out = '';
  for (let i = 0; i < cb.length; i++) {
    const idx = alphabet.indexOf(cb[i]);
    const shifted = idx === -1 ? cb[i] : alphabet[(idx + 3) % alphabet.length];
    out += alphabet[0] + shifted + alphabet[1];
  }
  return out;
}

/** 检测折叠目录的异步展开请求（例如「展开完整列表」对应的 load_more JSONP 接口） */
export function extractFoldedTocRequest(html: string, pageUrl: string): string | undefined {
  const bookId = /load_more\s*\(\s*['"](\d+)['"]\s*\)/.exec(html)?.[1];
  const callback = /var\s+callback\s*=\s*['"]([a-zA-Z0-9_]+)['"]/.exec(html)?.[1];
  if (!bookId || !callback) return undefined;

  const alphabet = /staticchars\s*=\s*['"]([a-zA-Z0-9]{50,80})['"]/.exec(html)?.[1]
    ?? 'PXhw7UT1B0a9kQDKZsjIASmOezxYG4CHo5Jyfg2b8FLpEvRr3WtVnlqMidu6cN';
  const encoded = encodeQuanbenCallback(callback, alphabet);
  return resolveValidLink(
    `/index.php?c=book&a=list.jsonp&callback=${encodeURIComponent(callback)}&book_id=${encodeURIComponent(bookId)}&b=${encodeURIComponent(encoded)}`,
    pageUrl,
  );
}

/** 解析异步展开目录接口返回的 JSONP / JSON / HTML 片段中的章节列表 */
export function parseFoldedTocResponse(rawText: string, pageUrl: string): OnlineChapterMeta[] {
  let htmlFragment = rawText;
  const trimmed = rawText.trim();
  const jsonpMatch = /^[a-zA-Z0-9_$]+\s*\(\s*(\{[\s\S]*\})\s*\)\s*;?$/.exec(trimmed);
  const jsonText = jsonpMatch ? jsonpMatch[1] : (trimmed.startsWith('{') ? trimmed : undefined);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as { content?: unknown; html?: unknown };
      if (typeof parsed.content === 'string') htmlFragment = parsed.content;
      else if (typeof parsed.html === 'string') htmlFragment = parsed.html;
    } catch {
      // 回退为按 HTML 片段解析
    }
  }
  const doc = parseHtml(htmlFragment);
  return linksToChapters(querySelectorAll(doc, 'a[href]'), pageUrl);
}

function isMonotonicNumberedRun(chapters: OnlineChapterMeta[], prefix: string, suffix: string): boolean {
  if (chapters.length < 3) return false;
  let prev: number | undefined;
  let totalStep = 0;
  for (const ch of chapters) {
    const parts = splitNumberedChapterUrl(ch.url);
    if (!parts || parts.prefix !== prefix || parts.suffix !== suffix) return false;
    if (prev !== undefined) {
      const step = parts.num - prev;
      if (step < 1 || step > 3) return false;
      totalStep += step;
    }
    prev = parts.num;
  }
  return totalStep / (chapters.length - 1) <= 1.8;
}

/**
 * 将折叠展开获得的中间章节合并进初始首尾目录；
 * 若前后两段均为单调递增连续编号 URL（允许网站删号导致的 1~2 号小跳空）且存在站点偏移造成的小段缺口（≤ 25 章），
 * 自动按模板补齐缺失序号。
 */
export function mergeFoldedChapters(
  initial: OnlineChapterMeta[],
  expanded: OnlineChapterMeta[],
): OnlineChapterMeta[] {
  if (expanded.length === 0) return initial;

  const firstExp = splitNumberedChapterUrl(expanded[0].url);
  let insertAt = initial.length;

  // 查找初始目录中首尾折叠断点（优先按数字序号跳跃定位，否则按数组中部切分）
  if (firstExp) {
    for (let i = 0; i < initial.length; i++) {
      const cur = splitNumberedChapterUrl(initial[i].url);
      if (cur && cur.prefix === firstExp.prefix && cur.suffix === firstExp.suffix && cur.num > firstExp.num) {
        insertAt = i;
        break;
      }
    }
  }

  const head = initial.slice(0, insertAt);
  const tail = initial.slice(insertAt);
  const gapFill: OnlineChapterMeta[] = [];

  // 校验前置与展开首部均为连续递增编号体系（兼容个别删号跳空），填补服务端 offset 漏掉的小段序号
  const lastHead = head.length > 0 ? splitNumberedChapterUrl(head[head.length - 1].url) : undefined;
  if (
    firstExp && lastHead
    && lastHead.prefix === firstExp.prefix && lastHead.suffix === firstExp.suffix
    && firstExp.num > lastHead.num + 1 && firstExp.num - lastHead.num <= 25
    && isMonotonicNumberedRun(head.slice(-5), firstExp.prefix, firstExp.suffix)
    && isMonotonicNumberedRun(expanded.slice(0, 5), firstExp.prefix, firstExp.suffix)
  ) {
    for (let n = lastHead.num + 1; n < firstExp.num; n++) {
      const url = `${firstExp.prefix}${n}${firstExp.suffix}`;
      gapFill.push({ id: chapterIdFromUrl(url), title: `第${n}章`, url });
    }
  }

  const seen = new Set<string>();
  const merged: OnlineChapterMeta[] = [];
  for (const ch of [...head, ...gapFill, ...expanded, ...tail]) {
    if (seen.has(ch.url)) continue;
    seen.add(ch.url);
    merged.push(ch);
  }
  return merged;
}

/** 按顺序合并多页目录并按 URL 去重 */
export function mergeChapterLists(...lists: OnlineChapterMeta[][]): OnlineChapterMeta[] {
  const seen = new Set<string>();
  const merged: OnlineChapterMeta[] = [];
  for (const list of lists) {
    for (const ch of list) {
      if (seen.has(ch.url)) continue;
      seen.add(ch.url);
      merged.push(ch);
    }
  }
  return merged;
}

const firstChapterTitlePattern =
  /^(第\s*(?:0*1|一)\s*[章回节篇]|0*1\s*[.、:：\-\s]|Chapter\s+0*1\b|序章|楔子)/i;

/** 当未显式配置 toc.reverse 时，自动将明确纯倒序排列的整本目录（末项为第1章且 URL 序号单调递减）翻转为正序 */
export function normalizeDescendingChapters(chapters: OnlineChapterMeta[]): OnlineChapterMeta[] {
  if (chapters.length < 4) return chapters;
  const firstTitle = chapters[0].title;
  const lastTitle = chapters[chapters.length - 1].title;
  if (firstChapterTitlePattern.test(firstTitle) || !firstChapterTitlePattern.test(lastTitle)) {
    return chapters;
  }
  if (!hasNumberedDirection(chapters, 'desc', 0.8)) {
    return chapters;
  }
  return [...chapters].reverse();
}

/** 解析小说目录页 HTML */
export function parseTocPage(html: string, pageUrl: string, source?: OnlineBookSource): ParsedTocPage {
  const doc = parseHtml(html);
  const tocRule = source?.toc;

  let title = '';
  if (tocRule?.titleSelector) {
    const el = querySelector(doc, tocRule.titleSelector);
    if (el) title = cleanSpaces(getTextContent(el));
  }
  if (!title) title = extractTitleHeuristic(doc, pageUrl);

  let author: string | undefined;
  if (tocRule?.authorSelector) {
    const el = querySelector(doc, tocRule.authorSelector);
    if (el) author = cleanAuthor(getTextContent(el));
  }
  if (!author) author = extractAuthorHeuristic(doc);

  let chapters: OnlineChapterMeta[] = [];
  if (tocRule?.listSelector) {
    const matched = querySelectorAll(doc, tocRule.listSelector);
    chapters = linksToChapters(matched, pageUrl, tocRule.skipCount ?? 0, Boolean(tocRule.reverse));
  }
  if (chapters.length === 0) {
    chapters = findBestTocContainerHeuristic(doc, pageUrl);
  }

  return { title, author, chapters };
}

function splitSplitChapterPath(pathname: string): { base: string; page: number; ext: string } | undefined {
  // 匹配末尾带数字章节 ID 且可选带 _2 / -2 拆页后缀的路径（如 /499403.html 或 /499403_2.html），
  // 避免将 chapter-1.html -> chapter-2.html 误判为同章拆页
  const paged = /^(.*?\d+)[_-](\d+)(\.[a-z0-9]+)?$/i.exec(pathname);
  if (paged) {
    const page = Number.parseInt(paged[2], 10);
    if (Number.isSafeInteger(page) && page >= 1) {
      return { base: paged[1], page, ext: (paged[3] ?? '').toLowerCase() };
    }
  }
  const plain = /^(.*?\d+)(\.[a-z0-9]+)?$/i.exec(pathname);
  if (plain) {
    return { base: plain[1], page: 1, ext: (plain[2] ?? '').toLowerCase() };
  }
  return undefined;
}

function isSameChapterNextPage(currentUrl: string, candidateUrl: string): boolean {
  if (currentUrl === candidateUrl) return false;
  try {
    const cur = new URL(currentUrl);
    const next = new URL(candidateUrl);
    if (cur.origin !== next.origin) return false;

    const curParts = splitSplitChapterPath(cur.pathname);
    const nextParts = splitSplitChapterPath(next.pathname);
    if (
      curParts && nextParts
      && curParts.base === nextParts.base
      && curParts.ext === nextParts.ext
      && nextParts.page === curParts.page + 1
    ) {
      return true;
    }

    // 兼容 ?page=2 或 ?p=2 分页模式
    if (cur.pathname === next.pathname && (next.searchParams.has('page') || next.searchParams.has('p'))) {
      return next.search !== cur.search;
    }
    return false;
  } catch {
    return false;
  }
}

function findNextPageUrl(doc: ElementNode, pageUrl: string, selector?: string): string | undefined {
  if (selector) {
    const el = querySelector(doc, selector);
    const anchor = el?.tag === 'a' ? el : el ? querySelector(el, 'a[href]') : undefined;
    const candidate = resolveValidLink(anchor?.attrs.href, pageUrl);
    return candidate && isSameChapterNextPage(pageUrl, candidate) ? candidate : undefined;
  }

  for (const anchor of querySelectorAll(doc, 'a[href]')) {
    const label = cleanSpaces(getTextContent(anchor));
    if (
      label !== '下一页' && label !== '下一頁' && label !== '下一章'
      && !/^下一页\b/.test(label)
    ) continue;
    const candidate = resolveValidLink(anchor.attrs.href, pageUrl);
    if (candidate && isSameChapterNextPage(pageUrl, candidate)) return candidate;
  }
  return undefined;
}

function findContentContainerHeuristic(doc: ElementNode): ElementNode | undefined {
  for (const selector of highConfidenceContentSelectors) {
    const el = querySelector(doc, selector);
    if (!el) continue;
    const text = cleanSpaces(getTextContent(el));
    if (text.length > 0) return el;
  }

  for (const selector of genericContentSelectors) {
    const el = querySelector(doc, selector);
    if (!el) continue;
    const text = cleanSpaces(getTextContent(el));
    if (text.length >= 30) return el;
  }

  // 文本密度兜底：找汉字与标点丰富、链接占比低的正文块
  let bestEl: ElementNode | undefined;
  let bestScore = 0;

  walkElements(doc, el => {
    if (['header', 'footer', 'nav', 'aside', 'script', 'style'].includes(el.tag)) return false;
    if (!['div', 'article', 'section', 'main', 'td'].includes(el.tag)) return;

    const fullText = cleanSpaces(getTextContent(el));
    if (fullText.length < 80) return;

    let linkTextLength = 0;
    for (const a of querySelectorAll(el, 'a')) {
      linkTextLength += cleanSpaces(getTextContent(a)).length;
    }
    const linkRatio = linkTextLength / Math.max(1, fullText.length);
    if (linkRatio > 0.35) return;

    const punctuationCount = (fullText.match(/[，。！？、“”：；,.!?]/g) ?? []).length;
    const paragraphCount = querySelectorAll(el, 'p, br').length;
    // 同分时倾向选择嵌套更深、更紧凑的正文容器（如 td/div 而不是包裹页眉页脚的外层容器）
    const containerBonus = el.tag === 'td' ? 1.05 : 1;
    const score = (fullText.length * (1 - linkRatio) + punctuationCount * 12 + paragraphCount * 15) * containerBonus;
    if (score >= bestScore) {
      bestScore = score;
      bestEl = el;
    }
  });

  return bestEl;
}

const splitPageSuffixPattern =
  /\s*(?:[（([【]\s*(?:第\s*\d+\s*[/／]\s*\d+\s*页?|第\s*\d+\s*页|\d+\s*[/／]\s*\d+)\s*[）)\]】])\s*$/;

function stripSplitPageSuffix(heading: string): string {
  return cleanSpaces(heading).replace(splitPageSuffixPattern, '').trim();
}

function normalizeHeadingForCompare(heading: string): string {
  return stripSplitPageSuffix(heading)
    .replace(/^第\s*[零一二三四五六七八九十百千万两0-9]+\s*[章回节卷部集篇]\s*/, '')
    .replace(/[\s:：\-—·]+/g, '')
    .toLowerCase();
}

function matchesDuplicateHeading(line: string, heading: string): boolean {
  const cleanTitle = stripSplitPageSuffix(heading);
  if (!cleanTitle) return false;
  const lineStripped = stripSplitPageSuffix(line);
  if (line === cleanTitle || lineStripped === cleanTitle) return true;
  const normTitle = normalizeHeadingForCompare(cleanTitle);
  return Boolean(normTitle)
    && lineStripped.length <= cleanTitle.length + 12
    && normalizeHeadingForCompare(lineStripped) === normTitle;
}

function splitIdeographicParagraphs(rawText: string): string[] {
  const rawLines = rawText.replace(/\r\n?/g, '\n').split('\n');
  const expanded: string[] = [];
  for (const rawLine of rawLines) {
    // 兼容部分无 <p>/<br> 标签、仅使用句末标点后连续全角空格（\u3000\u3000）缩进分段的老站单块正文
    if (/\u3000{2,}/.test(rawLine)) {
      const segments = rawLine.split(/(?<=[。！？…!”’」』）)])[\u3000\u00a0 ]*\u3000{2,}/);
      expanded.push(...segments);
    } else {
      expanded.push(rawLine);
    }
  }
  return expanded;
}

function cleanParagraphs(rawText: string, chapterTitle?: string, mainChapterTitle?: string): string[] {
  const lines = splitIdeographicParagraphs(rawText)
    .map(line => cleanSpaces(line))
    .filter(line => {
      if (!line) return false;
      for (const pattern of inlineAdLinePatterns) {
        if (pattern.test(line)) return false;
      }
      return true;
    });

  // 若正文首行与当前页或本章主标题重复（含拆页第 2 页重复出现主标题，或“第1章/第一章”数字写法不同），去掉重复标题行
  if (lines.length > 1) {
    const candidates = [chapterTitle, mainChapterTitle].filter((t): t is string => Boolean(t?.trim()));
    if (candidates.some(heading => matchesDuplicateHeading(lines[0], heading))) {
      lines.shift();
    }
  }
  return lines;
}

/** 解析章节正文页 HTML（可选传入拆页首页的主标题用于剔除后续分页首行重复标题） */
export function parseChapterPage(
  html: string,
  pageUrl: string,
  source?: OnlineBookSource,
  mainChapterTitle?: string,
): ParsedChapterPage {
  const doc = parseHtml(html);
  const contentRule = source?.content;

  let title: string | undefined;
  if (contentRule?.titleSelector) {
    const el = querySelector(doc, contentRule.titleSelector);
    if (el) title = stripSplitPageSuffix(getTextContent(el));
  }
  if (!title) {
    const h1 = querySelector(doc, '.bookname h1, .title h1, h1');
    if (h1) title = stripSplitPageSuffix(getTextContent(h1));
  }

  const nextPageUrl = findNextPageUrl(doc, pageUrl, contentRule?.nextPageSelector);

  let container: ElementNode | undefined;
  if (contentRule?.contentSelector) {
    container = querySelector(doc, contentRule.contentSelector);
  }
  if (!container) {
    container = findContentContainerHeuristic(doc);
  }
  if (!container) {
    return { title, paragraphs: [], nextPageUrl };
  }

  const removeSelectors = [...defaultNoiseSelectors, ...(contentRule?.removeSelectors ?? [])];
  for (const selector of removeSelectors) {
    for (const noise of querySelectorAll(container, selector)) {
      removeNode(noise);
    }
  }

  const rawText = extractStructuredText(container);
  const paragraphs = cleanParagraphs(rawText, title, mainChapterTitle);
  return { title, paragraphs, nextPageUrl };
}

const transientContentPattern =
  /正在手打中|请稍等片刻.*(?:刷新|更新)|内容更新后.*重新刷新|正在努力码字|章节内容正在(?:更新|加载|同步)|文章内容不存在|章节不存在|已被删除|内容已被(?:删除|屏蔽|河蟹)|^404\s*not\s*found/i;

/** 检测源站返回的章节正文是否为「正在手打中」防盗占位或「文章不存在」软 404（此类结果不应永久写入本地磁盘缓存） */
export function isTransientChapterContent(paragraphs: string[]): boolean {
  if (paragraphs.length === 0 || paragraphs.length > 5) return false;
  const joined = paragraphs.join(' ').trim();
  if (joined.length === 0 || joined.length > 240) return false;
  return transientContentPattern.test(joined);
}

const placeholderChapterTitle = /^第\s*[零一二三四五六七八九十百千万两0-9]+\s*[章回节卷部集篇]$/;
const errorLikePageTitle =
  /^(404|500|502|错误|错误提示|系统提示|提示信息|提示|页面不存在|章节不存在|文章不存在|没有找到|access\s*denied|just\s*a\s*moment)/i;

/** 判断是否应用章节正文页提取出的真实标题覆盖原有目录标题 */
export function shouldUpdateOnlineChapterTitle(currentTitle: string, fetchedTitle: string): boolean {
  const current = currentTitle.trim();
  const next = stripSplitPageSuffix(fetchedTitle);
  if (!next || next === current) return false;
  if (errorLikePageTitle.test(next)) return false;
  // 避免将带书名/站点后缀的网页标题（如“第1章-《书名》”“第1章_笔趣阁”）反向污染目录
  if (/[-_|]\s*《|[-_|]\s*笔趣阁|[-_|]\s*最新章节/.test(next)) return false;
  if (placeholderChapterTitle.test(current) && !placeholderChapterTitle.test(next) && next.length >= 2) {
    return true;
  }
  return next.startsWith(current) && next.length > current.length;
}

/** 按书源规则解析搜索结果页 */
export function parseSearchPage(html: string, pageUrl: string, source: OnlineBookSource): OnlineSearchResult[] {
  const rule = source.search;
  if (!rule) return [];

  const doc = parseHtml(html);
  const items = querySelectorAll(doc, rule.listSelector);
  const seen = new Set<string>();
  const results: OnlineSearchResult[] = [];

  for (const item of items) {
    const titleNode = rule.titleSelector.trim() ? querySelector(item, rule.titleSelector) : item;
    const urlSelector = rule.urlSelector?.trim() ?? rule.titleSelector.trim();
    const urlNode = urlSelector ? querySelector(item, urlSelector) : item;
    const anchor = urlNode?.tag === 'a' ? urlNode : urlNode ? querySelector(urlNode, 'a[href]') : querySelector(item, 'a[href]');

    const title = titleNode ? cleanSpaces(getTextContent(titleNode)) : '';
    const url = resolveValidLink(anchor?.attrs.href, pageUrl);
    if (!title || !url || seen.has(url)) continue;

    let author: string | undefined;
    if (rule.authorSelector?.trim()) {
      const authorNode = querySelector(item, rule.authorSelector);
      if (authorNode) author = cleanAuthor(getTextContent(authorNode));
    }

    seen.add(url);
    results.push({
      title,
      url,
      author,
      sourceId: source.id,
      sourceName: source.name,
    });
  }

  return results;
}
