import type { BookMeta, ReaderConfig, TocItem, ViewTarget } from './types';

export type HostToWebviewMessage =
  | { type: 'OPEN_BOOK'; payload: { book: BookMeta; fileUri: string; config: ReaderConfig; target: ViewTarget } }
  | { type: 'SYNC_LOCATION'; payload: { bookId: string; location: string } }
  | { type: 'GO_TO_HREF'; payload: { href: string } }
  | { type: 'UPDATE_CONFIG'; payload: ReaderConfig }
  | { type: 'SET_BOSS_MODE'; payload: { active: boolean } }
  | { type: 'SHOW_EMPTY'; payload: { message: string } };

export type WebviewToHostMessage =
  | { type: 'READY'; payload: { target: ViewTarget } }
  | { type: 'BOOK_LOADED'; payload: { bookId: string; title?: string; toc: TocItem[] } }
  | { type: 'RELOCATE'; payload: { bookId: string; location: string; progress: number; chapterLabel?: string; source: ViewTarget } }
  | { type: 'REQUEST_OPEN_TAB'; payload: { bookId: string } }
  | { type: 'REQUEST_TOC_PICKER' }
  | { type: 'ERROR'; payload: { message: string } };
