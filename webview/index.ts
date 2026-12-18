import type { HostToWebviewMessage, WebviewToHostMessage } from '../src/shared/protocol';
import { getMessages, type ReaderMessages } from '../src/shared/i18n';
import { remapOnlineCfi } from '../src/shared/onlineCfi';
import { defaultReaderConfig, isOnlineBook, type ReaderConfig, type TocItem, type ViewTarget } from '../src/shared/types';
import { createBossOverlay } from './bossOverlay';
import { CodeThemeInjector } from './codeThemeInjector';
import { createOnlineBook, type OnlineChapterPayload } from './onlineBookAdapter';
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
  open(book: File | Awaited<ReturnType<typeof createTxtBook>> | ReturnType<typeof createOnlineBook>): Promise<void>;
  init(options: { lastLocation?: string; showTextStart: boolean }): Promise<void>;
  close(): void;
  prev(distance?: number): Promise<void>;
  next(distance?: number): Promise<void>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  goTo(location: string, options?: { throwOnError: boolean }): Promise<unknown>;
  book?: {
    metadata?: { title?: string | Record<string, string> };
    toc?: FoliateTocItem[];
    destroy?(): void;
    transformTarget?: EventTarget;
  };
  lastLocation?: { cfi?: string; fraction?: number; range?: Range; location?: { current: number }; tocItem?: FoliateTocItem };
  renderer: HTMLElement & {
    setStyles?(css: string): void;
    getContents?(): Array<{ doc?: Document | null }>;
    scrollToAnchor?(fraction: number): Promise<void>;
    prevSection?(): Promise<void>;
    nextSection?(): Promise<void>;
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
const contents = document.querySelector<HTMLButtonElement>('#contents')!;
const openTab = document.querySelector<HTMLButtonElement>('#open-tab')!;
const paragraphLines = new WeakMap<Document, WeakMap<Element, number>>();
const overlay = createBossOverlay();
class BookFileUnavailable extends Error {}

let view: FoliateView | undefined;
let bookId: string | undefined;
let pendingOpen: AbortController | undefined;
let readerAction = Promise.resolve();
let applyingSync = false;
let lastReportedLocation: string | undefined;
let nextChapterRequestId = 1;
const forceRefreshChapters = new Set<string>();
const pendingChapters = new Map<number, {
  resolve: (chapter: OnlineChapterPayload) => void;
  reject: (error: Error) => void;
}>();
let config: ReaderConfig = {
  ...defaultReaderConfig,
  language: document.documentElement.lang === 'en' ? 'en' : 'zh-CN',
};
let appliedConfig: ReaderConfig | undefined;
let theme: CodeThemeInjector | undefined;
let restoreFocus: (() => void) | undefined;
const emptyNotice = (messages: ReaderMessages) => messages.empty;
const navigationError = (messages: ReaderMessages) => messages.navigationError;
let statusMessage = emptyNotice;

function clearPendingChapters(reason = 'Cancelled'): void {
  for (const [, pending] of pendingChapters) {
    pending.reject(new Error(reason));
  }
  pendingChapters.clear();
}

function fetchOnlineChapter(targetBookId: string, chapterId: string, signal: AbortSignal): Promise<OnlineChapterPayload> {
  if (signal.aborted) return Promise.reject(new Error('Cancelled'));
  const requestId = nextChapterRequestId++;
  const forceRefresh = forceRefreshChapters.delete(chapterId);
  return new Promise<OnlineChapterPayload>((resolve, reject) => {
    const onAbort = () => {
      pendingChapters.delete(requestId);
      reject(new Error('Cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    pendingChapters.set(requestId, {
      resolve: payload => {
        signal.removeEventListener('abort', onAbort);
        resolve(payload);
      },
      reject: error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    });
    vscode.postMessage({
      type: 'FETCH_CHAPTER',
      payload: { requestId, bookId: targetBookId, chapterId, ...(forceRefresh ? { forceRefresh: true } : {}) },
    });
  });
}

function closeView(): void {
  clearPendingChapters();
  const closing = view;
  view = undefined;
  lastReportedLocation = undefined;
  theme?.dispose();
  theme = appliedConfig = undefined;
  if (!closing) return;
  try {
    closing.close();
  } catch (error) {
    console.warn('Could not close the Foliate renderer.', error);
  }
  try {
    closing.book?.destroy?.();
  } catch (error) {
    console.warn('Could not release ebook resources.', error);
  } finally {
    closing.remove();
  }
}

function updateLanguage(): void {
  const messages = getMessages(config.language);
  document.documentElement.lang = config.language;
  document.title = messages.reader;
  reader.setAttribute('aria-label', messages.bookContent);
  navigation.setAttribute('aria-label', messages.navigation);
  overlay.setAttribute('aria-label', messages.overlay);
  previous.textContent = messages.previous;
  next.textContent = messages.next;
  contents.textContent = messages.contents;
  openTab.textContent = messages.openInEditor;
  status.textContent = statusMessage(messages);
}

function showStatus(message: (messages: ReaderMessages) => string): void {
  statusMessage = message;
  status.textContent = message(getMessages(config.language));
  status.hidden = false;
}

function reportError(message: (messages: ReaderMessages) => string, error: unknown): void {
  console.error(message(getMessages(config.language)), error);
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

function setBossMode(active: boolean): void {
  if (overlay.hidden === !active) return;
  const wasFocused = document.hasFocus();
  if (active && wasFocused) {
    const chapter = view?.renderer?.getContents?.().find(({ doc }) => doc?.hasFocus())?.doc;
    const focused = document.activeElement;
    restoreFocus = chapter?.defaultView ? () => chapter.defaultView?.focus()
      : focused instanceof HTMLElement ? () => focused.focus({ preventScroll: true }) : undefined;
  }
  overlay.hidden = !active;
  reader.inert = navigation.inert = status.inert = active;
  if (active && wasFocused) overlay.focus({ preventScroll: true });
  if (!active) {
    if (wasFocused) restoreFocus?.();
    restoreFocus = undefined;
  }
}

function getLineNumber(opened: FoliateView): number | undefined {
  const node = opened.lastLocation?.range?.startContainer;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement;
  const paragraph = element?.closest('p');
  if (paragraph) {
    const doc = paragraph.ownerDocument;
    let lines = paragraphLines.get(doc);
    if (!lines) {
      const index = new WeakMap<Element, number>();
      doc.querySelectorAll('body p').forEach((p, line) => index.set(p, line + 1));
      paragraphLines.set(doc, index);
      lines = index;
    }
    return lines.get(paragraph);
  }

  const current = opened.lastLocation?.location?.current;
  return current === undefined || !Number.isFinite(current) ? undefined : Math.max(1, current + 1);
}

async function updateAppearance(opened: FoliateView): Promise<void> {
  const previous = appliedConfig;
  if (!theme || config === previous) return;
  const location = opened.lastLocation?.cfi;
  const flow = target === 'tab' ? config.tabFlow : 'scrolled';
  const flowChanged = opened.renderer.getAttribute('flow') !== flow;
  if (flowChanged) opened.renderer.setAttribute('flow', flow);
  theme.update(config);
  appliedConfig = config;

  if (location && (flowChanged || config.fontSize !== previous?.fontSize || config.maxWidth !== previous?.maxWidth
    || config.lineHeight !== previous?.lineHeight || config.displayMode !== previous?.displayMode
    || config.hideImages !== previous?.hideImages)) {
    await opened.goTo(location);
  }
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
        lineNumber: getLineNumber(opened),
        chapterLabel: opened.lastLocation?.tocItem?.label ?? undefined,
        source: target,
        requestId: request.requestId,
      },
    });
  });

  if (renderer.scrollToAnchor) {
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    renderer.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const { start, viewSize } = renderer;
        if (signal.aborted || applyingSync || renderer.getAttribute('flow') !== 'scrolled'
          || start === undefined || start === reportedOffset || !viewSize) return;

        // Foliate can consume the first native scroll after an anchor without reporting a relocation.
        void renderer.scrollToAnchor?.(start / viewSize).catch(error => console.error(error));
      }, 280);
    });
    signal.addEventListener('abort', () => clearTimeout(scrollTimer), { once: true });
  }
}

async function openBook(request: OpenBook, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const { book, fileUri, requestId } = request;

  try {
    closeView();
    await import(moduleUri);
    let input: File | Awaited<ReturnType<typeof createTxtBook>> | ReturnType<typeof createOnlineBook>;
    if (isOnlineBook(book)) {
      const messages = getMessages(config.language);
      input = createOnlineBook(
        book.title,
        book.online,
        chapterId => fetchOnlineChapter(book.id, chapterId, signal),
        {
          loadFailedPrefix: reason => messages.chapterLoadError(reason),
          retryChapter: messages.retryChapter,
          reloadTransientChapter: messages.reloadTransientChapter,
          transientChapterNotice: messages.transientChapterNotice,
          noChapters: messages.noChapters,
        },
      );
    } else {
      if (!fileUri) throw new BookFileUnavailable('Missing book file URI.');
      const blob = await readBookBlob(fileUri, signal);
      const fileName = book.filePath.split(/[\\/]/).pop()!;
      input = book.ext === '.txt'
        ? await createTxtBook(blob, book.title, config.txtChapterRegex)
        : new File([blob], fileName.slice(0, -book.ext.length) + book.ext);
    }
    if (signal.aborted) return;

    const opened = document.createElement('foliate-view') as FoliateView;
    view = opened;
    reader.append(opened);
    let chapterLoaded = false;
    opened.addEventListener('load', event => {
      chapterLoaded = true;
      const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
      doc.addEventListener('pointerdown', notifyFocus, { signal });
      doc.addEventListener('keydown', handleKeydown, { capture: true, signal });
      if (target === 'tab') doc.addEventListener('click', handleChapterClick, { signal });

      const retryButton = doc.querySelector<HTMLButtonElement>('[data-codereader-retry]');
      retryButton?.addEventListener('click', clickEvent => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        const retryChapterId = retryButton.getAttribute('data-codereader-retry');
        if (!retryChapterId) return;
        retryButton.disabled = true;
        forceRefreshChapters.add(retryChapterId);
        pendingOpen?.abort();
        const retryController = new AbortController();
        pendingOpen = retryController;
        const retryRequest: OpenBook = {
          ...request,
          book: { ...book, lastLocation: retryChapterId },
        };
        readerAction = readerAction.then(() => openBook(retryRequest, retryController.signal));
      }, { signal });
    });
    await opened.open(input);
    if (signal.aborted) return;

    opened.book?.transformTarget?.addEventListener('load', event => {
      const { detail } = event as CustomEvent<{ isScript: boolean; allow: boolean }>;
      if (detail.isScript) detail.allow = false;
    });

    opened.renderer.setAttribute('flow', target === 'tab' ? config.tabFlow : 'scrolled');
    theme = new CodeThemeInjector(opened, target, config);
    appliedConfig = config;
    const initialLocation = isOnlineBook(book)
      ? remapOnlineCfi(book.lastLocation, book.online.chapters).location
      : book.lastLocation;
    try {
      await opened.init({ lastLocation: initialLocation, showTextStart: true });
    } catch (error) {
      if (!initialLocation) throw error;
      chapterLoaded = false;
    }
    if (signal.aborted) return;
    if (initialLocation && !chapterLoaded) await opened.init({ showTextStart: true });
    if (signal.aborted) return;
    if (!chapterLoaded) throw new Error('The book could not load a reading section.');
    await updateAppearance(opened);
    if (signal.aborted) return;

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
        lineNumber: getLineNumber(opened),
        requestId,
      },
    });
  } catch (error) {
    if (!signal.aborted) {
      if (error instanceof BookFileUnavailable) {
        showStatus(messages => messages.inaccessible(book.title));
      } else {
        reportError(messages => messages.openError(book.title), error);
      }
      pendingOpen?.abort();
    }
    closeView();
  }
}

async function readBookBlob(fileUri: string, signal: AbortSignal): Promise<Blob> {
  try {
    const response = await fetch(fileUri, { signal });
    if (!response.ok) throw new Error(`File request failed (HTTP ${response.status}).`);
    return await response.blob();
  } catch (error) {
    throw new BookFileUnavailable('Could not access the book file.', { cause: error });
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
      if (!silent && !signal?.aborted && statusMessage === navigationError) status.hidden = true;
    } catch (error) {
      if (!signal?.aborted) reportError(navigationError, error);
    } finally {
      if (silent) lastReportedLocation = activeView.lastLocation?.cfi;
      applyingSync = false;
      previous.disabled = next.disabled = false;
    }
  });
}

function navigateByInput(action: (view: FoliateView) => Promise<unknown>, repeating = false): void {
  if (!view || !overlay.hidden || navigation.hidden || (repeating && previous.disabled)) return;
  previous.disabled = next.disabled = true;
  navigate(action);
}

function isReadingClick(event: MouseEvent): boolean {
  return Boolean(view && overlay.hidden && !navigation.hidden && !event.defaultPrevented
    && event.button === 0 && event.detail === 1
    && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey);
}

function turnFromMargin(clientX: number, outsideColumn = false): void {
  const viewport = reader.getBoundingClientRect();
  const offset = clientX - viewport.left;
  if (offset < 0 || offset >= viewport.width) return;
  // Paginated documents can span several columns inside a single iframe.
  const edge = viewport.width / 5;
  if (!outsideColumn && offset >= edge && offset < viewport.width - edge) return;
  const direction = offset < viewport.width / 2 ? 'prev' : 'next';
  navigateByInput(active => active[direction]());
}

function handleChapterClick(event: MouseEvent): void {
  if (!isReadingClick(event)) return;
  const doc = event.currentTarget as Document;
  const chapterWindow = doc.defaultView;
  if (!chapterWindow) return;
  // Keep keyboard paging in the chapter while preserving native link and form focus.
  const element = event.target as Element | null;
  if (element?.closest?.('a[href], button, input, textarea, select, summary, [contenteditable]')) return;
  chapterWindow.focus();
  if (element !== doc.body && element !== doc.documentElement) return;
  if (doc.getSelection()?.isCollapsed === false) return;

  const { clientX, clientY } = event;
  const text = doc.caretRangeFromPoint(clientX, clientY)?.startContainer;
  if (text?.nodeType === Node.TEXT_NODE && text.textContent?.trim()) {
    const range = doc.createRange();
    range.selectNodeContents(text);
    if (Array.from(range.getClientRects()).some(rect =>
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom)) return;
  }

  const frame = chapterWindow.frameElement?.getBoundingClientRect();
  if (!frame || !chapterWindow.innerWidth) return;
  const column = doc.body?.getBoundingClientRect();
  const outsideColumn = Boolean(column && view?.renderer.getAttribute('flow') === 'scrolled'
    && (clientX < column.left || clientX >= column.right));
  turnFromMargin(frame.left + clientX * frame.width / chapterWindow.innerWidth, outsideColumn);
}

function keyNavigation(event: KeyboardEvent): ((view: FoliateView) => Promise<unknown>) | undefined {
  const key = event.key.toLowerCase();
  if (key === ' ') return active => event.shiftKey ? active.prev() : active.next();
  if (event.shiftKey) return undefined;
  const step = Math.max(24, Math.round(config.fontSize * config.lineHeight * 2));
  switch (key) {
    case 'j':
    case 'arrowdown':
      return active => active.next(step);
    case 'k':
    case 'arrowup':
      return active => active.prev(step);
    case 'pagedown':
      return active => active.next();
    case 'pageup':
      return active => active.prev();
    case '[':
    case 'arrowleft':
      return active => active.renderer.getAttribute('flow') === 'scrolled' && active.renderer.prevSection
        ? active.renderer.prevSection() : key === '[' ? active.prev() : active.goLeft();
    case ']':
    case 'arrowright':
      return active => active.renderer.getAttribute('flow') === 'scrolled' && active.renderer.nextSection
        ? active.renderer.nextSection() : key === ']' ? active.next() : active.goRight();
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return;
  if (event.altKey) {
    if (!event.shiftKey && event.key.toLowerCase() === 'q') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) vscode.postMessage({ type: 'REQUEST_TOGGLE_BOSS_MODE' });
    }
    return;
  }
  if (!overlay.hidden || navigation.hidden) return;
  const focused = event.target as Element | null;
  if (focused?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  if (event.key === ' ' && focused?.closest?.('button, a[href]')) return;
  const action = keyNavigation(event);
  if (!action) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  navigateByInput(action, event.repeat);
}

previous.addEventListener('click', () => navigateByInput(active => active.prev()));
next.addEventListener('click', () => navigateByInput(active => active.next()));
contents.addEventListener('click', () => vscode.postMessage({ type: 'REQUEST_TOC_PICKER' }));
openTab.addEventListener('click', () => {
  if (bookId) vscode.postMessage({ type: 'REQUEST_OPEN_TAB', payload: { bookId } });
});
window.addEventListener('focus', notifyFocus);
window.addEventListener('keydown', handleKeydown, { capture: true });
document.body.addEventListener('pointerdown', notifyFocus);
if (target === 'tab') {
  reader.addEventListener('click', event => {
    // Foliate's outer margins are outside the chapter iframe.
    if (isReadingClick(event)) turnFromMargin(event.clientX);
  });
}

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const message = event.data;
  switch (message?.type) {
    case 'OPEN_BOOK': {
      const { payload } = message;
      config = payload.config;
      updateLanguage();
      pendingOpen?.abort();
      const request = new AbortController();
      pendingOpen = request;
      bookId = payload.book.id;
      vscode.setState({ bookId });
      showStatus(messages => messages.opening(payload.book.title));
      navigation.hidden = true;
      previous.disabled = next.disabled = false;
      readerAction = readerAction.then(() => openBook(payload, request.signal));
      break;
    }
    case 'CHAPTER_CONTENT': {
      const pending = pendingChapters.get(message.payload.requestId);
      if (!pending) break;
      pendingChapters.delete(message.payload.requestId);
      if (message.payload.error || !message.payload.paragraphs) {
        pending.reject(new Error(message.payload.error ?? 'Empty chapter content.'));
      } else {
        pending.resolve({
          title: message.payload.title,
          paragraphs: message.payload.paragraphs,
          transient: message.payload.transient,
        });
      }
      break;
    }
    case 'UPDATE_CONFIG':
      config = message.payload;
      updateLanguage();
      navigate(updateAppearance, true);
      break;
    case 'SET_BOSS_MODE':
      setBossMode(message.payload.active);
      break;
    case 'SHOW_EMPTY': {
      const { message: text, language } = message.payload;
      if (language) config = { ...config, language };
      showStatus(text === getMessages(config.language).empty ? emptyNotice : () => text);
      updateLanguage();
      pendingOpen?.abort();
      bookId = pendingOpen = undefined;
      vscode.setState({});
      navigation.hidden = true;
      readerAction = readerAction.then(closeView);
      break;
    }
    case 'SYNC_LOCATION':
      if (message.payload.bookId === bookId) {
        navigate(activeView => activeView.goTo(message.payload.location), true);
      }
      break;
    case 'GO_TO_HREF':
      navigate(activeView => activeView.goTo(message.payload.href, { throwOnError: true }));
      break;
  }
});

window.addEventListener('pagehide', () => {
  pendingOpen?.abort();
  closeView();
});

updateLanguage();
vscode.postMessage({ type: 'READY', payload: { target } });
