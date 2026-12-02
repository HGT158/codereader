import type { HostToWebviewMessage, WebviewToHostMessage } from '../src/shared/protocol';
import type { TocItem, ViewTarget } from '../src/shared/types';
import { createTxtBook } from './txtBookAdapter';

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToHostMessage): void;
  setState(state: { bookId?: string }): void;
};

interface FoliateTocItem {
  label?: string | null;
  href?: string | null;
  subitems?: FoliateTocItem[] | null;
}

interface FoliateView extends HTMLElement {
  open(book: File | Awaited<ReturnType<typeof createTxtBook>>): Promise<void>;
  init(options: { lastLocation?: string; showTextStart: boolean }): Promise<void>;
  close(): void;
  prev(): Promise<void>;
  next(): Promise<void>;
  goTo(location: string): Promise<unknown>;
  book?: {
    metadata?: { title?: string | Record<string, string> };
    toc?: FoliateTocItem[];
    destroy?(): void;
    transformTarget?: EventTarget;
  };
  lastLocation?: { cfi?: string; fraction?: number; tocItem?: FoliateTocItem };
  renderer: HTMLElement & {
    setStyles?(css: string): void;
    scrollToAnchor?(fraction: number): Promise<void>;
    start?: number;
    viewSize?: number;
  };
}

type OpenBook = Extract<HostToWebviewMessage, { type: 'OPEN_BOOK' }>['payload'];

const vscode = acquireVsCodeApi();
const target: ViewTarget = document.body.dataset.target === 'tab' ? 'tab' : 'sidebar';
const moduleUri = document.body.dataset.foliateModule!;
const reader = document.getElementById('reader')!;
const status = document.getElementById('status')!;
const navigation = document.getElementById('navigation')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;

let view: FoliateView | undefined;
let bookId: string | undefined;
let pendingOpen: AbortController | undefined;
let readerAction = Promise.resolve();
let applyingSync = false;
let lastReportedLocation: string | undefined;

function closeView(): void {
  const closing = view;
  view = undefined;
  lastReportedLocation = undefined;
  if (!closing) return;
  try {
    closing.close();
  } finally {
    closing.book?.destroy?.();
    closing.remove();
  }
}

function showStatus(message: string): void {
  status.textContent = message;
  status.hidden = false;
}

function reportError(message: string, error: unknown): void {
  console.error(message, error);
  showStatus(message);
}

function normalizeToc(items: FoliateTocItem[] = []): TocItem[] {
  return items.flatMap(item => {
    const href = item.href ?? '';
    const subitems = normalizeToc(item.subitems ?? []);
    const label = item.label?.trim() || href;
    if (!label) return subitems;
    return [subitems.length ? { label, href, subitems } : { label, href }];
  });
}

function notifyFocus(): void {
  vscode.postMessage({ type: 'FOCUSED' });
}

function listenForRelocations(opened: FoliateView, request: OpenBook, signal: AbortSignal): void {
  const { renderer } = opened;
  let reportedOffset = renderer.start;
  lastReportedLocation = opened.lastLocation?.cfi;
  renderer.addEventListener('relocate', event => {
    reportedOffset = renderer.start;
    const { reason } = (event as CustomEvent<{ reason?: string }>).detail;
    if (signal.aborted || applyingSync || reason === 'anchor') return;
    const location = opened.lastLocation?.cfi;
    const progress = opened.lastLocation?.fraction;
    if (!location || location === lastReportedLocation || progress === undefined) return;

    lastReportedLocation = location;
    vscode.postMessage({
      type: 'RELOCATE',
      payload: {
        bookId: request.book.id,
        location,
        progress,
        chapterLabel: opened.lastLocation?.tocItem?.label ?? undefined,
        source: target,
        requestId: request.requestId,
      },
    });
  });

  if (renderer.getAttribute('flow') === 'scrolled' && renderer.scrollToAnchor) {
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    renderer.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const { start, viewSize } = renderer;
        if (signal.aborted || applyingSync || start === undefined || start === reportedOffset || !viewSize) return;

        // Foliate can consume the first native scroll after an anchor without reporting a relocation.
        void renderer.scrollToAnchor?.(start / viewSize).catch(error => console.error(error));
      }, 280);
    });
    signal.addEventListener('abort', () => clearTimeout(scrollTimer), { once: true });
  }
}

async function openBook(request: OpenBook, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const { book, fileUri, config, requestId } = request;

  try {
    closeView();
    await import(moduleUri);
    const response = await fetch(fileUri, { signal });
    if (!response.ok) throw new Error(`File request failed (HTTP ${response.status}).`);
    const blob = await response.blob();
    const fileName = book.filePath.split(/[\\/]/).pop()!;
    const input = book.ext === '.txt'
      ? await createTxtBook(blob, book.title, config.txtChapterRegex)
      : new File([blob], fileName.slice(0, -book.ext.length) + book.ext);
    if (signal.aborted) return;

    const opened = document.createElement('foliate-view') as FoliateView;
    view = opened;
    reader.append(opened);
    let chapterLoaded = false;
    opened.addEventListener('load', event => {
      chapterLoaded = true;
      const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
      doc.addEventListener('pointerdown', notifyFocus);
    });
    await opened.open(input);
    if (signal.aborted) return;

    opened.book?.transformTarget?.addEventListener('load', event => {
      const { detail } = event as CustomEvent<{ isScript: boolean; allow: boolean }>;
      if (detail.isScript) detail.allow = false;
    });

    opened.renderer.setAttribute('flow', target === 'tab' ? config.tabFlow : 'scrolled');
    const theme = getComputedStyle(document.body);
    opened.renderer.setStyles?.(`
      body {
        color: ${theme.color};
        background-color: ${theme.backgroundColor};
      }
    `);
    try {
      await opened.init({ lastLocation: book.lastLocation, showTextStart: true });
    } catch (error) {
      if (!book.lastLocation) throw error;
      chapterLoaded = false;
    }
    if (signal.aborted) return;
    if (book.lastLocation && !chapterLoaded) await opened.init({ showTextStart: true });
    if (signal.aborted) return;
    if (!chapterLoaded) throw new Error('The book could not load a reading section.');

    status.hidden = true;
    navigation.hidden = false;
    listenForRelocations(opened, request, signal);
    const title = opened.book?.metadata?.title;
    vscode.postMessage({
      type: 'BOOK_LOADED',
      payload: {
        bookId: book.id,
        title: typeof title === 'string' ? title : Object.values(title ?? {})[0],
        toc: normalizeToc(opened.book?.toc),
        requestId,
      },
    });
  } catch (error) {
    if (!signal.aborted) reportError(`Could not open “${book.title}”. Check the file and try again.`, error);
    closeView();
  }
}

function navigate(action: (view: FoliateView) => Promise<unknown>, silent = false): void {
  const activeView = view;
  const signal = pendingOpen?.signal;
  if (!activeView || navigation.hidden) return;
  readerAction = readerAction.then(async () => {
    if (signal?.aborted || view !== activeView) return;
    applyingSync = silent;
    try {
      await action(activeView);
    } catch (error) {
      if (!signal?.aborted) reportError('Could not navigate in this book. Try reopening it.', error);
    } finally {
      if (silent) lastReportedLocation = activeView.lastLocation?.cfi;
      applyingSync = false;
      previous.disabled = next.disabled = false;
    }
  });
}

function turnPage(direction: 'prev' | 'next'): void {
  if (!view || navigation.hidden || previous.disabled) return;
  previous.disabled = next.disabled = true;
  navigate(activeView => activeView[direction]());
}

previous.addEventListener('click', () => turnPage('prev'));
next.addEventListener('click', () => turnPage('next'));
document.getElementById('contents')!.addEventListener('click', () => vscode.postMessage({ type: 'REQUEST_TOC_PICKER' }));
document.getElementById('open-tab')!.addEventListener('click', () => {
  if (bookId) vscode.postMessage({ type: 'REQUEST_OPEN_TAB', payload: { bookId } });
});
window.addEventListener('focus', notifyFocus);
document.body.addEventListener('pointerdown', notifyFocus);

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const message = event.data;
  switch (message?.type) {
    case 'OPEN_BOOK': {
      const { payload } = message;
      pendingOpen?.abort();
      const request = new AbortController();
      pendingOpen = request;
      bookId = payload.book.id;
      vscode.setState({ bookId });
      showStatus(`Opening “${payload.book.title}”…`);
      navigation.hidden = true;
      previous.disabled = next.disabled = false;
      readerAction = readerAction.then(() => openBook(payload, request.signal));
      break;
    }
    case 'SHOW_EMPTY':
      pendingOpen?.abort();
      bookId = pendingOpen = undefined;
      vscode.setState({});
      showStatus(message.payload.message);
      navigation.hidden = true;
      readerAction = readerAction.then(closeView);
      break;
    case 'SYNC_LOCATION':
      if (message.payload.bookId === bookId) {
        navigate(activeView => activeView.goTo(message.payload.location), true);
      }
      break;
    case 'GO_TO_HREF':
      navigate(activeView => activeView.goTo(message.payload.href));
      break;
  }
});

window.addEventListener('pagehide', () => {
  pendingOpen?.abort();
  closeView();
});

vscode.postMessage({ type: 'READY', payload: { target } });
