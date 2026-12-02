import type { HostToWebviewMessage, WebviewToHostMessage } from '../src/shared/protocol';

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToHostMessage): void;
};

interface FoliateView extends HTMLElement {
  open(file: File): Promise<void>;
  init(options: { showTextStart: boolean }): Promise<void>;
  close(): void;
  prev(): Promise<void>;
  next(): Promise<void>;
  book?: {
    destroy?(): void;
    transformTarget?: EventTarget;
  };
  renderer: HTMLElement & { setStyles?(css: string): void };
}

type OpenBook = Extract<HostToWebviewMessage, { type: 'OPEN_BOOK' }>['payload'];

const vscode = acquireVsCodeApi();
const moduleUri = document.body.dataset.foliateModule!;
const reader = document.getElementById('reader')!;
const status = document.getElementById('status')!;
const navigation = document.getElementById('navigation')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const next = document.querySelector<HTMLButtonElement>('#next')!;

let view: FoliateView | undefined;
let pendingOpen: AbortController | undefined;
let readerAction = Promise.resolve();

function closeView(): void {
  if (!view) return;
  view.close();
  view.book?.destroy?.();
  view.remove();
  view = undefined;
}

function reportError(message: string, error: unknown): void {
  console.error(message, error);
  status.textContent = message;
  status.hidden = false;
}

async function openBook({ book, fileUri }: OpenBook, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  closeView();

  try {
    await import(moduleUri);
    const response = await fetch(fileUri, { signal });
    if (!response.ok) {
      throw new Error(`File request failed (HTTP ${response.status}).`);
    }
    const blob = await response.blob();
    if (signal.aborted) return;
    const file = new File([blob], book.filePath.split(/[\\/]/).pop()!);

    view = document.createElement('foliate-view') as FoliateView;
    reader.append(view);
    let chapterLoaded = false;
    view.addEventListener('load', () => { chapterLoaded = true; }, { once: true });
    await view.open(file);
    if (signal.aborted) return;

    view.book?.transformTarget?.addEventListener('load', event => {
      const { detail } = event as CustomEvent<{ isScript: boolean; allow: boolean }>;
      if (detail.isScript) detail.allow = false;
    });

    view.renderer.setAttribute('flow', 'scrolled');
    const theme = getComputedStyle(document.body);
    view.renderer.setStyles?.(`
      body {
        color: ${theme.color};
        background-color: ${theme.backgroundColor};
      }
    `);
    await view.init({ showTextStart: true });
    if (signal.aborted) return;
    if (!chapterLoaded) throw new Error('The EPUB could not load a reading section.');

    status.hidden = true;
    navigation.hidden = false;
  } catch (error) {
    if (!signal.aborted) reportError(`Could not open “${book.title}”. Check the EPUB file and try again.`, error);
    closeView();
  }
}

function turnPage(direction: 'prev' | 'next'): void {
  if (!view || navigation.hidden || previous.disabled) return;
  const bookView = view;
  previous.disabled = next.disabled = true;
  readerAction = readerAction.then(async () => {
    try {
      await bookView[direction]();
    } catch (error) {
      reportError('Could not turn the page. Try reopening the EPUB.', error);
    } finally {
      previous.disabled = next.disabled = false;
    }
  });
}

previous.addEventListener('click', () => turnPage('prev'));
next.addEventListener('click', () => turnPage('next'));

window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  if (event.data?.type !== 'OPEN_BOOK') return;
  const { payload } = event.data;
  pendingOpen?.abort();
  const request = new AbortController();
  pendingOpen = request;
  status.textContent = `Opening “${payload.book.title}”…`;
  status.hidden = false;
  navigation.hidden = true;
  readerAction = readerAction.then(() => openBook(payload, request.signal));
});

window.addEventListener('pagehide', () => {
  pendingOpen?.abort();
  closeView();
});

vscode.postMessage({ type: 'READY', payload: { target: 'sidebar' } });
