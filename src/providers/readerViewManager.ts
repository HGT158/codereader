import * as vscode from 'vscode';
import type { BookManager } from '../core/bookManager';
import type { OnlineBookService } from '../online/onlineBookService';
import { formatOnlineError, getMessages } from '../shared/i18n';
import type { HostToWebviewMessage, WebviewToHostMessage } from '../shared/protocol';
import { defaultReaderConfig, isOnlineBook, type BookMeta, type ReaderConfig, type TocItem, type ViewTarget } from '../shared/types';
import type { ReaderStatusBar } from '../utils/statusBar';
import { buildWebviewHtml } from './webviewHtmlBuilder';

export const sidebarReaderViewId = 'guichenCodeReader.sidebarReader';
export const readerTabViewType = 'guichenCodeReader.readerTab';

type Navigation = Extract<HostToWebviewMessage, { type: 'GO_TO_HREF' | 'SYNC_LOCATION' }>;
type Relocation = Extract<WebviewToHostMessage, { type: 'RELOCATE' }>['payload'];

interface ReaderSession {
  target: ViewTarget;
  webview: vscode.Webview;
  isVisible: () => boolean;
  listeners: vscode.Disposable[];
  bookId?: string;
  requestId: number;
  ready: boolean;
  openSent: boolean;
  loaded: boolean;
  config?: ReaderConfig;
  bossMode?: boolean;
  lineNumber?: number;
  pending?: Navigation;
}

interface PendingRelocation {
  payload: Relocation;
  timer: ReturnType<typeof setTimeout>;
  saving?: Promise<void>;
}

function getReaderConfig(): ReaderConfig {
  const settings = vscode.workspace.getConfiguration('codeReader');
  const displayMode = settings.get('displayMode', defaultReaderConfig.displayMode);
  const numberSetting = (key: 'fontSize' | 'lineHeight' | 'maxWidth', min: number) => {
    const value = settings.get(key, defaultReaderConfig[key]);
    return Number.isFinite(value) && value >= min ? value : defaultReaderConfig[key];
  };
  return {
    language: settings.get('language', defaultReaderConfig.language) === 'en' ? 'en' : 'zh-CN',
    displayMode: displayMode === 'clean-mono' || displayMode === 'log-stream' ? displayMode : 'code-comment',
    fontSize: numberSetting('fontSize', 1),
    lineHeight: numberSetting('lineHeight', 0.1),
    maxWidth: numberSetting('maxWidth', 1),
    hideImages: settings.get('hideImages', defaultReaderConfig.hideImages),
    tabFlow: settings.get('tabFlow', defaultReaderConfig.tabFlow),
    disguiseTabTitle: settings.get('disguiseTabTitle', defaultReaderConfig.disguiseTabTitle),
    txtChapterRegex: settings.get('txtChapterRegex', defaultReaderConfig.txtChapterRegex),
  };
}

interface ChapterChoice extends vscode.QuickPickItem {
  href: string;
}

function chapterChoices(items: TocItem[], parent = ''): ChapterChoice[] {
  return items.flatMap(item => {
    const description = parent || undefined;
    const descendants = chapterChoices(item.subitems ?? [], parent ? `${parent} › ${item.label}` : item.label);
    return item.href ? [{ label: item.label, description, href: item.href }, ...descendants] : descendants;
  });
}

export class ReaderViewManager implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable {
  private readonly dist: vscode.Uri;
  private readonly sessions = new Map<ViewTarget, ReaderSession>();
  private readonly relocations = new Map<string, PendingRelocation>();
  private config = getReaderConfig();
  private bossMode = false;
  private hasReader = false;
  private sidebarView?: vscode.WebviewView;
  private sidebarBookId?: string;
  private sidebarHref?: string;
  private tabPanel?: vscode.WebviewPanel;
  private lastFocused: ViewTarget = 'sidebar';

  constructor(
    extensionUri: vscode.Uri,
    private readonly books: BookManager,
    private readonly statusBar: ReaderStatusBar,
    private readonly online: OnlineBookService,
  ) {
    this.dist = vscode.Uri.joinPath(extensionUri, 'dist');
    this.sidebarBookId = books.getSidebarBookId();
    this.statusBar.localize(this.messages);
  }

  get language() {
    return this.config.language;
  }

  get messages() {
    return getMessages(this.language);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.sidebarView = view;
    view.title = this.messages.reader;
    const session = this.attach('sidebar', view.webview, this.sidebarBookId, () => view.visible);
    if (this.sidebarHref) {
      session.pending = { type: 'GO_TO_HREF', payload: { href: this.sidebarHref } };
      this.sidebarHref = undefined;
    }
    session.listeners.push(
      view.onDidChangeVisibility(() => this.onVisibilityChanged(session)),
      view.onDidDispose(() => {
        this.detach(session);
        if (this.sidebarView === view) this.sidebarView = undefined;
      }),
    );
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: { bookId?: string } | undefined): Promise<void> {
    const book = typeof state?.bookId === 'string' ? this.books.getBook(state.bookId) : undefined;
    if (book) this.attachTab(panel, book);
    else panel.dispose();
  }

  async openInSidebar(book: BookMeta, href?: string): Promise<void> {
    if (!await this.canReuseBook('sidebar', book)) return;
    this.lastFocused = 'sidebar';
    const previousBookId = this.sidebarBookId;
    this.sidebarBookId = book.id;
    this.sidebarHref = href;
    const saveSelection = previousBookId !== book.id ? this.books.setSidebarBookId(book.id) : undefined;
    if (this.sidebarView) {
      this.sidebarView.show(false);
      const session = this.sessions.get('sidebar')!;
      this.selectBook(session, book.id, href);
      this.sidebarHref = undefined;
      await Promise.all([saveSelection, this.flushSession(session)]);
    } else {
      await Promise.all([saveSelection, vscode.commands.executeCommand(`${sidebarReaderViewId}.focus`)]);
    }
    this.refreshStatus();
  }

  async openInTab(book: BookMeta): Promise<void> {
    if (!await this.canReuseBook('tab', book)) return;
    this.lastFocused = 'tab';
    if (!this.tabPanel) {
      const panel = vscode.window.createWebviewPanel(
        readerTabViewType,
        this.tabTitle(book),
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: this.resourceRoots() },
      );
      this.attachTab(panel, book);
      return;
    }
    this.tabPanel.title = this.tabTitle(book);
    this.tabPanel.reveal();
    const session = this.sessions.get('tab')!;
    this.selectBook(session, book.id);
    await this.flushSession(session);
    this.refreshStatus();
  }

  async jumpToChapter(bookId?: string, href?: string, target?: ViewTarget): Promise<void> {
    const focused = target ? this.sessions.get(target) : this.focusedReader();
    const destination = focused?.bookId && (!bookId || focused.bookId === bookId)
      ? focused : undefined;
    const id = bookId ?? destination?.bookId ?? this.sidebarBookId ?? this.sessions.get('tab')?.bookId;
    const book = id ? this.books.getBook(id) : undefined;
    if (!book) {
      void vscode.window.showInformationMessage(this.messages.openToSearch);
      return;
    }

    const choices = href ? [] : chapterChoices(book.toc ?? []);
    if (!href && !choices.length) {
      void vscode.window.showInformationMessage(this.messages.noChapters);
      return;
    }
    const selected = href ?? (await vscode.window.showQuickPick(choices, {
      title: this.messages.chaptersIn(book.title),
      placeHolder: this.messages.searchChapters,
      matchOnDescription: true,
    }))?.href;
    if (!selected || !this.books.getBook(book.id)) return;

    if (destination?.target === 'tab' && this.sessions.get('tab') === destination && destination.bookId === book.id) {
      this.tabPanel?.reveal();
      this.selectBook(destination, book.id, selected);
      await this.flushSession(destination);
    } else {
      await this.openInSidebar(book, selected);
    }
  }

  async removeBook(id: string): Promise<void> {
    const existing = this.books.getBook(id);
    const pending = this.relocations.get(id);
    if (pending) clearTimeout(pending.timer);
    this.relocations.delete(id);
    await this.books.removeBook(id);
    if (existing && isOnlineBook(existing)) {
      await this.online.clearBookCache(id).catch(() => undefined);
    }
    if (this.sidebarBookId === id) {
      this.sidebarBookId = undefined;
      this.sidebarHref = undefined;
      await this.books.setSidebarBookId(undefined);
      const sidebar = this.sessions.get('sidebar');
      if (sidebar) {
        this.selectBook(sidebar, undefined);
        await this.flushSession(sidebar);
      }
    }
    if (this.sessions.get('tab')?.bookId === id) this.tabPanel?.dispose();
    this.updateResourceRoots();
    this.refreshStatus();
  }

  /** 在线书籍目录刷新后，重载所有正在阅读该书的视图（保留当前进度） */
  async reloadBook(bookId: string): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.bookId !== bookId) continue;
      session.requestId++;
      session.openSent = false;
      session.loaded = false;
      await this.flushSession(session);
    }
  }

  updateResourceRoots(): void {
    const localResourceRoots = this.resourceRoots();
    for (const { webview } of this.sessions.values()) {
      webview.options = { enableScripts: true, localResourceRoots };
    }
  }

  updateConfiguration(): void {
    this.config = getReaderConfig();
    if (this.sidebarView) this.sidebarView.title = this.messages.reader;
    this.statusBar.localize(this.messages);
    const book = this.latestBook(this.sessions.get('tab')?.bookId);
    if (this.tabPanel && book) this.tabPanel.title = this.tabTitle(book);
    for (const session of this.sessions.values()) this.run(this.flushSession(session));
  }

  toggleBossMode(): void {
    if (!this.hasReader) return;
    this.bossMode = !this.bossMode;
    const book = this.latestBook(this.sessions.get('tab')?.bookId);
    if (this.tabPanel && book) this.tabPanel.title = this.tabTitle(book);
    this.refreshStatus();
    for (const session of this.sessions.values()) this.run(this.flushSession(session));
  }

  private async canReuseBook(target: ViewTarget, book: BookMeta): Promise<boolean> {
    if (isOnlineBook(book)) return true;
    const session = this.sessions.get(target);
    if (!session?.loaded || session.bookId !== book.id) return true;

    try {
      const file = await vscode.workspace.fs.stat(vscode.Uri.file(book.filePath));
      if (file.type & vscode.FileType.File) return true;
    } catch {
      // The book may have moved or become inaccessible since it was opened.
    }
    void vscode.window.showWarningMessage(this.messages.reimport(book.title));
    return false;
  }

  private attachTab(panel: vscode.WebviewPanel, book: BookMeta): void {
    if (this.tabPanel && this.tabPanel !== panel) this.tabPanel.dispose();
    this.tabPanel = panel;
    panel.title = this.tabTitle(book);
    const session = this.attach('tab', panel.webview, book.id, () => panel.visible);
    session.listeners.push(
      panel.onDidChangeViewState(() => {
        if (panel.active) this.lastFocused = 'tab';
        this.onVisibilityChanged(session);
      }),
      panel.onDidDispose(() => {
        this.detach(session);
        if (this.tabPanel === panel) this.tabPanel = undefined;
      }),
    );
  }

  private attach(target: ViewTarget, webview: vscode.Webview, bookId: string | undefined, isVisible: () => boolean): ReaderSession {
    const existing = this.sessions.get(target);
    if (existing) this.detach(existing);
    const session: ReaderSession = {
      target, webview, isVisible, bookId, listeners: [],
      requestId: 0, ready: false, openSent: false, loaded: false,
    };
    this.sessions.set(target, session);
    webview.options = { enableScripts: true, localResourceRoots: this.resourceRoots() };
    session.listeners.push(webview.onDidReceiveMessage((message: WebviewToHostMessage) => {
      this.run(this.receive(session, message));
    }));
    webview.html = buildWebviewHtml(webview, this.dist, target, this.language);
    this.refreshStatus();
    return session;
  }

  private detach(session: ReaderSession): void {
    for (const listener of session.listeners) listener.dispose();
    if (this.sessions.get(session.target) === session) this.sessions.delete(session.target);
    this.refreshStatus();
  }

  private onVisibilityChanged(session: ReaderSession): void {
    this.refreshStatus();
    this.run(this.flushSession(session));
  }

  private selectBook(session: ReaderSession, bookId?: string, href?: string): void {
    if (session.bookId !== bookId || !session.loaded && !href) {
      session.bookId = bookId;
      session.requestId++;
      session.openSent = false;
      session.loaded = false;
      session.lineNumber = undefined;
      session.pending = undefined;
    }
    if (href) session.pending = { type: 'GO_TO_HREF', payload: { href } };
  }

  private resourceRoots(): vscode.Uri[] {
    return [this.dist, ...this.books.getResourceRoots()];
  }

  private tabTitle(book: BookMeta): string {
    return this.config.disguiseTabTitle.trim() || (this.bossMode ? defaultReaderConfig.disguiseTabTitle : book.title);
  }

  private latestBook(id?: string): BookMeta | undefined {
    const book = id ? this.books.getBook(id) : undefined;
    if (!book) return undefined;
    const pending = this.relocations.get(book.id)?.payload;
    return pending ? { ...book, lastLocation: pending.location, progress: pending.progress, lineNumber: pending.lineNumber } : book;
  }

  private focusedReader(): ReaderSession | undefined {
    const visible = [...this.sessions.values()].filter(session => session.loaded && session.isVisible());
    return visible.find(session => session.target === this.lastFocused) ?? visible[0];
  }

  private refreshStatus(): void {
    const hasReader = this.bossMode || [...this.sessions.values()].some(session => session.bookId);
    if (this.hasReader !== hasReader) {
      this.hasReader = hasReader;
      void vscode.commands.executeCommand('setContext', 'guichenCodeReader.hasReader', hasReader);
    }
    const session = this.focusedReader();
    const book = this.latestBook(session?.bookId);
    if (book && !this.bossMode) this.statusBar.show(book.progress, book.lineNumber ?? session?.lineNumber);
    else this.statusBar.hide();
  }

  private async flushSession(session: ReaderSession): Promise<void> {
    if (this.sessions.get(session.target) !== session || !session.ready || !session.isVisible()) return;
    const { requestId } = session;
    if (session.bossMode !== this.bossMode) {
      const active = this.bossMode;
      session.bossMode = active;
      const message = { type: 'SET_BOSS_MODE', payload: { active } } satisfies HostToWebviewMessage;
      if (!await session.webview.postMessage(message) && session.bossMode === active) {
        session.bossMode = undefined;
        return;
      }
      if (session.requestId !== requestId || this.sessions.get(session.target) !== session) return;
    }
    if (!session.openSent) {
      const book = this.latestBook(session.bookId);
      const message: HostToWebviewMessage = book ? {
        type: 'OPEN_BOOK',
        payload: {
          // 在线书由 Webview 根据 online.chapters 构建目录，无需通过 IPC 重复传输数千章的镜像 toc
          book: isOnlineBook(book) ? { ...book, toc: undefined } : book,
          fileUri: isOnlineBook(book) ? undefined : session.webview.asWebviewUri(vscode.Uri.file(book.filePath)).toString(),
          config: this.config,
          target: session.target,
          requestId,
        },
      } : { type: 'SHOW_EMPTY', payload: { message: this.messages.empty, language: this.language } };
      session.openSent = true;
      session.config = this.config;
      if (!await session.webview.postMessage(message) && session.requestId === requestId) {
        session.openSent = false;
      }
      return;
    }
    if (session.config !== this.config) {
      const config = this.config;
      const previous = session.config;
      session.config = config;
      if (!await session.webview.postMessage({ type: 'UPDATE_CONFIG', payload: config } satisfies HostToWebviewMessage)
        && session.config === config && session.requestId === requestId) {
        session.config = previous;
      }
    }
    if (session.requestId === requestId && session.loaded && session.pending) {
      const message = session.pending;
      session.pending = undefined;
      if (!await session.webview.postMessage(message) && session.requestId === requestId) {
        session.pending ??= message;
      }
    }
  }

  private async receive(session: ReaderSession, message: WebviewToHostMessage): Promise<void> {
    if (!message || this.sessions.get(session.target) !== session) return;
    switch (message.type) {
      case 'READY':
        if (message.payload.target !== session.target) return;
        session.ready = true;
        session.openSent = session.loaded = false;
        session.bossMode = undefined;
        session.lineNumber = undefined;
        this.refreshStatus();
        await this.flushSession(session);
        break;
      case 'BOOK_LOADED': {
        const { bookId, title, toc, lineNumber, requestId } = message.payload;
        if (session.bookId !== bookId || session.requestId !== requestId) return;
        session.loaded = true;
        session.lineNumber = lineNumber;
        this.refreshStatus();
        await this.flushSession(session);
        const existing = this.books.getBook(bookId);
        // 在线书目录由宿主统一维护（含章节真实标题回写），不再被 Webview 旧快照反向覆盖
        const book = existing && isOnlineBook(existing)
          ? existing
          : await this.books.updateDetails(bookId, title, toc);
        if (book && this.sessions.get('tab')?.bookId === bookId && this.tabPanel) {
          this.tabPanel.title = this.tabTitle(book);
        }
        break;
      }
      case 'FETCH_CHAPTER': {
        const { requestId, bookId, chapterId, forceRefresh } = message.payload;
        if (!vscode.workspace.isTrusted) {
          await session.webview.postMessage({
            type: 'CHAPTER_CONTENT',
            payload: { requestId, bookId, chapterId, title: '', error: this.messages.untrustedWorkspaceOnlineDisabled },
          } satisfies HostToWebviewMessage);
          return;
        }
        const book = this.books.getBook(bookId);
        if (!book || !isOnlineBook(book)) {
          await session.webview.postMessage({
            type: 'CHAPTER_CONTENT',
            payload: { requestId, bookId, chapterId, title: '', error: this.messages.noChapters },
          } satisfies HostToWebviewMessage);
          return;
        }
        try {
          const chapter = await this.online.getChapter(book, chapterId, true, Boolean(forceRefresh));
          if (chapter.title && !chapter.transient) {
            this.run(this.books.updateOnlineChapterTitle(bookId, chapterId, chapter.title).then(() => undefined));
          }
          if (this.sessions.get(session.target) !== session) return;
          await session.webview.postMessage({
            type: 'CHAPTER_CONTENT',
            payload: {
              requestId,
              bookId,
              chapterId,
              title: chapter.title,
              paragraphs: chapter.paragraphs,
              ...(chapter.transient ? { transient: true } : {}),
            },
          } satisfies HostToWebviewMessage);
        } catch (error) {
          if (this.sessions.get(session.target) !== session) return;
          const reason = formatOnlineError(error, this.messages);
          await session.webview.postMessage({
            type: 'CHAPTER_CONTENT',
            payload: { requestId, bookId, chapterId, title: '', error: reason },
          } satisfies HostToWebviewMessage);
        }
        break;
      }
      case 'RELOCATE':
        if (session.loaded && session.bookId === message.payload.bookId
          && session.target === message.payload.source && session.requestId === message.payload.requestId) {
          this.queueRelocation(message.payload);
        }
        break;
      case 'FOCUSED':
        this.lastFocused = session.target;
        this.refreshStatus();
        break;
      case 'REQUEST_OPEN_TAB': {
        const book = this.books.getBook(message.payload.bookId);
        if (book && session.bookId === book.id) await this.openInTab(book);
        break;
      }
      case 'REQUEST_TOC_PICKER':
        await this.jumpToChapter(session.bookId, undefined, session.target);
        break;
      case 'REQUEST_TOGGLE_BOSS_MODE':
        this.toggleBossMode();
        break;
    }
  }

  private queueRelocation(payload: Relocation): void {
    if (!payload.location || !Number.isFinite(payload.progress)) return;
    const old = this.relocations.get(payload.bookId);
    if (old) clearTimeout(old.timer);
    const pending: PendingRelocation = {
      payload: { ...payload, progress: Math.max(0, Math.min(1, payload.progress)) },
      timer: setTimeout(() => this.run(this.saveRelocation(pending)), 300),
    };
    this.relocations.set(payload.bookId, pending);
    this.refreshStatus();
  }

  private saveRelocation(pending: PendingRelocation): Promise<void> {
    if (pending.saving) return pending.saving;
    clearTimeout(pending.timer);
    const { bookId, location, progress, lineNumber, source } = pending.payload;
    pending.saving = this.books.saveProgress(bookId, location, progress, lineNumber).then(async book => {
      if (this.relocations.get(bookId) !== pending) return;
      this.relocations.delete(bookId);
      const other = this.sessions.get(source === 'sidebar' ? 'tab' : 'sidebar');
      if (!book || other?.bookId !== bookId || other.pending?.type === 'GO_TO_HREF') return;

      if (other.openSent) other.pending = { type: 'SYNC_LOCATION', payload: { bookId, location } };
      await this.flushSession(other);
    }, error => {
      if (this.relocations.get(bookId) === pending) this.relocations.delete(bookId);
      this.refreshStatus();
      throw error;
    });
    return pending.saving;
  }

  async flushProgress(): Promise<void> {
    await Promise.all([...this.relocations.values()].map(pending => this.saveRelocation(pending)));
  }

  private run(action: Promise<void>): void {
    void action.catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`CodeReader: ${message}`);
    });
  }

  dispose(): void {
    for (const session of this.sessions.values()) this.detach(session);
    this.tabPanel?.dispose();
    this.bossMode = false;
    this.refreshStatus();
    this.run(this.flushProgress());
  }
}
