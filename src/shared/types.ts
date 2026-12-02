export type DisplayMode = 'code-comment' | 'clean-mono' | 'log-stream';
export type ViewTarget = 'sidebar' | 'tab';
export type ReaderLanguage = 'zh-CN' | 'en';

export const ebookExtensions: readonly string[] = ['txt', 'epub', 'mobi', 'azw3', 'fb2', 'cbz'];

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

export interface BookMeta {
  id: string;
  title: string;
  filePath: string;
  ext: string;
  lastLocation?: string;
  lineNumber?: number;
  progress: number;
  toc?: TocItem[];
  lastReadAt: number;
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
