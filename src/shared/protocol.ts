import type { BookMeta, ReaderConfig, ReaderLanguage, TocItem, ViewTarget } from './types';

export type HostToWebviewMessage =
  | { type: 'OPEN_BOOK'; payload: { book: BookMeta; fileUri?: string; config: ReaderConfig; target: ViewTarget; requestId?: number } }
  | { type: 'CHAPTER_CONTENT'; payload: { requestId: number; bookId: string; chapterId: string; title: string; paragraphs?: string[]; transient?: boolean; error?: string } }
  | { type: 'SYNC_LOCATION'; payload: { bookId: string; location: string } }
  | { type: 'GO_TO_HREF'; payload: { href: string } }
  | { type: 'UPDATE_CONFIG'; payload: ReaderConfig }
  | { type: 'SET_BOSS_MODE'; payload: { active: boolean } }
  | { type: 'SHOW_EMPTY'; payload: { message: string; language?: ReaderLanguage } };

export type WebviewToHostMessage =
  | { type: 'READY'; payload: { target: ViewTarget } }
  | { type: 'BOOK_LOADED'; payload: { bookId: string; title?: string; toc: TocItem[]; lineNumber?: number; requestId?: number } }
  | { type: 'FETCH_CHAPTER'; payload: { requestId: number; bookId: string; chapterId: string; forceRefresh?: boolean } }
  | { type: 'RELOCATE'; payload: { bookId: string; location: string; progress: number; lineNumber?: number; chapterLabel?: string; source: ViewTarget; requestId?: number } }
  | { type: 'FOCUSED' }
  | { type: 'REQUEST_OPEN_TAB'; payload: { bookId: string } }
  | { type: 'REQUEST_TOC_PICKER' }
  | { type: 'REQUEST_TOGGLE_BOSS_MODE' }
  | { type: 'ERROR'; payload: { message: string } };
