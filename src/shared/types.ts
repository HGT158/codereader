export type DisplayMode = 'code-comment' | 'clean-mono' | 'log-stream';
export type ViewTarget = 'sidebar' | 'tab';
export type ReaderLanguage = 'zh-CN' | 'en';
export type BookSourceType = 'local' | 'online';
export type SourceCharset = 'auto' | 'utf-8' | 'gb18030';

export const ebookExtensions: readonly string[] = ['txt', 'epub', 'mobi', 'azw3', 'fb2', 'cbz'];

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

export interface OnlineChapterMeta {
  id: string;
  title: string;
  url: string;
}

export interface OnlineBookMeta {
  tocUrl: string;
  sourceId?: string;
  author?: string;
  chapters: OnlineChapterMeta[];
  updatedAt?: number;
}

export interface OnlineSearchRule {
  url: string;
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  listSelector: string;
  titleSelector: string;
  urlSelector?: string;
  authorSelector?: string;
}

export interface OnlineTocRule {
  titleSelector?: string;
  authorSelector?: string;
  listSelector: string;
  nextPageSelector?: string;
  reverse?: boolean;
  skipCount?: number;
}

export interface OnlineContentRule {
  contentSelector: string;
  titleSelector?: string;
  removeSelectors?: string[];
  nextPageSelector?: string;
}

export interface OnlineBookSource {
  id: string;
  name: string;
  baseUrl: string;
  charset?: SourceCharset;
  headers?: Record<string, string>;
  search?: OnlineSearchRule;
  toc?: OnlineTocRule;
  content?: OnlineContentRule;
}

export interface OnlineSearchResult {
  title: string;
  url: string;
  author?: string;
  sourceId: string;
  sourceName: string;
}

export interface BookMeta {
  id: string;
  title: string;
  filePath: string;
  ext: string;
  sourceType?: BookSourceType;
  online?: OnlineBookMeta;
  lastLocation?: string;
  lineNumber?: number;
  progress: number;
  toc?: TocItem[];
  lastReadAt: number;
}

export function isOnlineBook(book: BookMeta): book is BookMeta & { sourceType: 'online'; online: OnlineBookMeta } {
  return book.sourceType === 'online' && Boolean(book.online);
}

export interface ReaderConfig {
  language: ReaderLanguage;
  displayMode: DisplayMode;
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  hideImages: boolean;
  tabFlow: 'scrolled' | 'paginated';
  disguiseTabTitle: string;
  txtChapterRegex: string;
}

export const defaultReaderConfig: Readonly<ReaderConfig> = {
  language: 'zh-CN',
  displayMode: 'code-comment',
  fontSize: 14,
  lineHeight: 1.7,
  maxWidth: 760,
  hideImages: true,
  tabFlow: 'scrolled',
  disguiseTabTitle: 'runtime_cache.ts',
  txtChapterRegex: String.raw`^\s*(第[零一二三四五六七八九十百千万0-9]+[章回节卷部集].*|Chapter\s+\d+.*)$`,
};
