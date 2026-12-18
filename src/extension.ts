import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BookManager } from './core/bookManager';
import { OnlineCatalogStore } from './core/onlineCatalogStore';
import { ChapterCache } from './online/chapterCache';
import { normalizeHttpUrl, OnlineFetchError } from './online/httpClient';
import {
  OnlineBookService,
  sampleBiqugeSourceTemplate,
  sanitizeOnlineSources,
} from './online/onlineBookService';
import {
  bookshelfViewId,
  BookshelfTreeProvider,
  jumpToChapterCommand,
  openInSidebarCommand,
  openInTabCommand,
  refreshOnlineBookCommand,
  removeBookCommand,
  type BookshelfBookNode,
} from './providers/bookshelfTreeProvider';
import { ReaderViewManager, readerTabViewType, sidebarReaderViewId } from './providers/readerViewManager';
import { formatOnlineError } from './shared/i18n';
import { defaultReaderConfig, ebookExtensions, isOnlineBook, type DisplayMode } from './shared/types';
import { ReaderStatusBar } from './utils/statusBar';

const displayModes: DisplayMode[] = ['code-comment', 'clean-mono', 'log-stream'];

let activeReader: ReaderViewManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const catalogStore = new OnlineCatalogStore(path.join(context.globalStorageUri.fsPath, 'online-catalogs'));
  const books = new BookManager(context.globalState, catalogStore);
  void books.migrateLegacyCatalogs().catch(() => undefined);
  const statusBar = new ReaderStatusBar(jumpToChapterCommand);
  const cacheDir = path.join(context.globalStorageUri.fsPath, 'online-cache');
  const onlineService = new OnlineBookService(new ChapterCache(cacheDir), {
    // 纵深防御：只读取用户级（globalValue）书源配置，防止恶意工作区 .vscode/settings.json 注入自定义书源与请求头
    getSources: () => sanitizeOnlineSources(
      vscode.workspace.getConfiguration('codeReader').inspect('onlineSources')?.globalValue ?? [],
    ),
    getTimeoutMs: () => {
      const inspected = vscode.workspace.getConfiguration('codeReader').inspect<number>('onlineRequestTimeout');
      const seconds = inspected?.globalValue ?? 15;
      const clamped = Number.isFinite(seconds) ? Math.min(60, Math.max(3, seconds)) : 15;
      return clamped * 1000;
    },
  });
  const reader = new ReaderViewManager(context.extensionUri, books, statusBar, onlineService);
  const bookshelf = new BookshelfTreeProvider(books, () => reader.messages);
  const bookshelfView = vscode.window.createTreeView(bookshelfViewId, { treeDataProvider: bookshelf });
  const legacyExtension = vscode.extensions.getExtension('HGT158.code-reader');
  let hasBooks: boolean | undefined;
  activeReader = reader;

  function localizeBookshelf(): void {
    bookshelfView.title = reader.messages.library;
    void vscode.commands.executeCommand('setContext', 'guichenCodeReader.english', reader.language === 'en');
  }
  localizeBookshelf();

  function updateImportAction(): void {
    const populated = books.getBooks().length > 0;
    if (populated === hasBooks) return;
    hasBooks = populated;
    void vscode.commands.executeCommand('setContext', 'guichenCodeReader.hasBooks', populated);
  }
  updateImportAction();

  function registerReaderCommand<Args extends unknown[]>(id: string, handler: (...args: Args) => unknown): vscode.Disposable {
    const command = vscode.commands.registerCommand(id, handler);
    if (legacyExtension) return command;
    const formerId = id.replace('guichenCodeReader.', 'codeReader.');
    return vscode.Disposable.from(command, vscode.commands.registerCommand(formerId, handler));
  }

  async function pickBook(selection?: string | BookshelfBookNode) {
    if (selection) return books.getBook(typeof selection === 'string' ? selection : selection.book.id);
    const selected = await vscode.window.showQuickPick(
      books.getBooks().map(book => ({ label: book.title, description: book.filePath, book })),
      { placeHolder: reader.messages.pickBook },
    );
    return selected?.book;
  }

  function isCancelledError(error: unknown): boolean {
    return error instanceof OnlineFetchError && error.kind === 'cancelled';
  }

  function ensureOnlineWorkspaceTrusted(): boolean {
    if (vscode.workspace.isTrusted) return true;
    void vscode.window.showWarningMessage(reader.messages.untrustedWorkspaceOnlineDisabled);
    return false;
  }

  function withCancellableProgress<T>(
    title: string,
    task: (signal: AbortSignal) => Promise<T>,
  ): Thenable<T> {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      (_progress, token) => {
        const controller = new AbortController();
        if (token.isCancellationRequested) controller.abort();
        const subscription = token.onCancellationRequested(() => controller.abort());
        return task(controller.signal).finally(() => subscription.dispose());
      },
    );
  }

  async function importOnlineUrl(url: string, sourceId?: string): Promise<void> {
    if (!ensureOnlineWorkspaceTrusted()) return;
    const messages = reader.messages;
    try {
      const fetched = await withCancellableProgress(
        messages.fetchingToc,
        signal => onlineService.fetchBookByUrl(url, sourceId, signal),
      );
      await reader.flushProgress();
      const book = await books.importOnlineBook(fetched.title, fetched.online);
      await reader.openInSidebar(book);
    } catch (error) {
      if (isCancelledError(error)) return;
      const message = formatOnlineError(error, reader.messages);
      void vscode.window.showErrorMessage(reader.messages.onlineImportError(message));
    }
  }

  async function insertTemplateOnlineSource(): Promise<boolean> {
    const settings = vscode.workspace.getConfiguration('codeReader');
    const existing = settings.inspect<unknown[]>('onlineSources')?.globalValue ?? [];
    const list = Array.isArray(existing) ? existing : [];
    const alreadyExists = list.some(
      item => Boolean(item && typeof item === 'object' && (item as { id?: unknown }).id === sampleBiqugeSourceTemplate.id),
    );
    if (alreadyExists) return false;
    await settings.update('onlineSources', [...list, sampleBiqugeSourceTemplate], vscode.ConfigurationTarget.Global);
    return true;
  }

  async function addOnlineBookInteractive(): Promise<void> {
    if (!ensureOnlineWorkspaceTrusted()) return;
    const messages = reader.messages;
    const rawUrl = await vscode.window.showInputBox({
      title: messages.addOnlineBook,
      prompt: messages.enterTocUrlPrompt,
      placeHolder: messages.enterTocUrlPlaceholder,
      ignoreFocusOut: true,
      validateInput: value => {
        if (!value.trim()) return messages.invalidUrl;
        try {
          normalizeHttpUrl(value);
          return undefined;
        } catch {
          return messages.invalidUrl;
        }
      },
    });
    if (!rawUrl) return;
    await importOnlineUrl(rawUrl);
  }

  context.subscriptions.push(
    books,
    reader,
    statusBar,
    bookshelfView,
    books.onDidChange(updateImportAction),
    vscode.window.registerWebviewViewProvider(sidebarReaderViewId, reader, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(readerTabViewType, reader),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('codeReader')) reader.updateConfiguration();
      if (event.affectsConfiguration('codeReader.language')) localizeBookshelf();
    }),
    registerReaderCommand('guichenCodeReader.importBook', async () => {
      const messages = reader.messages;
      const files = await vscode.window.showOpenDialog({
        title: messages.importBook,
        defaultUri: vscode.Uri.file(homedir()),
        canSelectMany: false,
        filters: { [messages.ebookFilter]: ebookExtensions.flatMap(extension => [extension, extension.toUpperCase()]) },
        openLabel: messages.importBook,
      });
      if (!files?.length) return;

      try {
        const book = await books.importBook(files[0], reader.messages);
        reader.updateResourceRoots();
        await reader.openInSidebar(book);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(reader.messages.importError(message));
      }
    }),
    registerReaderCommand('guichenCodeReader.addOnlineBook', () => addOnlineBookInteractive()),
    registerReaderCommand('guichenCodeReader.searchOnlineBook', async () => {
      if (!ensureOnlineWorkspaceTrusted()) return;
      const messages = reader.messages;
      const searchable = onlineService.getSearchableSources();
      if (searchable.length === 0) {
        const choice = await vscode.window.showInformationMessage(
          messages.noSearchSources,
          messages.configureSourcesNow,
          messages.useDirectUrlInstead,
        );
        if (choice === messages.configureSourcesNow) {
          const added = await insertTemplateOnlineSource();
          if (added) void vscode.window.showInformationMessage(messages.templateSourceAdded);
          await vscode.commands.executeCommand('workbench.action.openSettingsJson');
        } else if (choice === messages.useDirectUrlInstead) {
          await addOnlineBookInteractive();
        }
        return;
      }

      const keyword = await vscode.window.showInputBox({
        title: messages.searchOnlineBook,
        prompt: messages.enterSearchKeywordPrompt,
        placeHolder: messages.enterSearchKeywordPlaceholder,
        ignoreFocusOut: true,
      });
      if (!keyword?.trim()) return;

      let output;
      try {
        output = await withCancellableProgress(
          messages.searchingBooks(keyword.trim()),
          signal => onlineService.searchBooks(keyword.trim(), undefined, signal),
        );
      } catch (error) {
        if (isCancelledError(error)) return;
        const reason = formatOnlineError(error, reader.messages);
        void vscode.window.showErrorMessage(reader.messages.onlineImportError(reason));
        return;
      }

      if (output.failedSources.length > 0 && output.results.length > 0) {
        void vscode.window.showWarningMessage(messages.searchPartialFailure(output.failedSources.length));
      }
      if (output.results.length === 0) {
        const detail = output.failedSources.length > 0
          ? `${messages.noSearchResults} ${output.failedSources.map(item => `${item.sourceName}: ${formatOnlineError(item.error ?? item.reason, messages)}`).join('；')}`
          : messages.noSearchResults;
        void vscode.window.showInformationMessage(detail);
        return;
      }

      const selected = await vscode.window.showQuickPick(
        output.results.map(result => ({
          label: result.title,
          description: result.author ? `${result.author} · ${result.sourceName}` : result.sourceName,
          detail: result.url,
          result,
        })),
        { placeHolder: messages.pickSearchResult, matchOnDescription: true },
      );
      if (!selected) return;
      await importOnlineUrl(selected.result.url, selected.result.sourceId);
    }),
    registerReaderCommand(refreshOnlineBookCommand, async (item?: string | BookshelfBookNode) => {
      if (!ensureOnlineWorkspaceTrusted()) return;
      let book = item ? books.getBook(typeof item === 'string' ? item : item.book.id) : undefined;
      if (!book) {
        const onlineBooks = books.getBooks().filter(isOnlineBook);
        if (onlineBooks.length === 0) {
          void vscode.window.showInformationMessage(reader.messages.noOnlineBooks);
          return;
        }
        if (onlineBooks.length === 1) {
          book = onlineBooks[0];
        } else {
          const picked = await vscode.window.showQuickPick(
            onlineBooks.map(entry => ({ label: entry.title, description: entry.online.tocUrl, book: entry })),
            { placeHolder: reader.messages.pickBook },
          );
          book = picked?.book;
        }
      }
      if (!book || !isOnlineBook(book)) return;
      const messages = reader.messages;
      try {
        const previousCount = book.online.chapters.length;
        const fetched = await withCancellableProgress(
          messages.refreshingToc(book.title),
          signal => onlineService.fetchBookByUrl(book.online.tocUrl, book.online.sourceId, signal),
        );
        await reader.flushProgress();
        const updated = await books.updateOnlineBook(book.id, fetched.title, fetched.online);
        if (updated) {
          await reader.reloadBook(updated.id);
          const added = Math.max(0, fetched.online.chapters.length - previousCount);
          void vscode.window.showInformationMessage(
            messages.refreshedToc(updated.title, fetched.online.chapters.length, added),
          );
        }
      } catch (error) {
        if (isCancelledError(error)) return;
        const reason = formatOnlineError(error, reader.messages);
        void vscode.window.showErrorMessage(reader.messages.refreshTocError(reason));
      }
    }),
    registerReaderCommand('guichenCodeReader.manageOnlineSources', async () => {
      if (!ensureOnlineWorkspaceTrusted()) return;
      const messages = reader.messages;
      const count = onlineService.getSources().length;
      const picked = await vscode.window.showQuickPick(
        [
          {
            id: 'edit',
            label: `$(json) ${messages.openSourceSettings}`,
            description: messages.currentSourcesCount(count),
          },
          {
            id: 'template',
            label: `$(add) ${messages.insertTemplateSource}`,
          },
        ],
        { placeHolder: messages.chooseSourceAction },
      );
      if (!picked) return;
      if (picked.id === 'template') {
        const added = await insertTemplateOnlineSource();
        void vscode.window.showInformationMessage(added ? messages.templateSourceAdded : messages.templateSourceExists);
      }
      await vscode.commands.executeCommand('workbench.action.openSettingsJson');
    }),
    registerReaderCommand(openInSidebarCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.openInSidebar(book);
    }),
    registerReaderCommand(openInTabCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.openInTab(book);
    }),
    registerReaderCommand(removeBookCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.removeBook(book.id);
    }),
    registerReaderCommand(jumpToChapterCommand, (bookId?: string, href?: string) =>
      reader.jumpToChapter(bookId, href)),
    registerReaderCommand('guichenCodeReader.toggleBossMode', () => reader.toggleBossMode()),
    registerReaderCommand('guichenCodeReader.switchDisplayMode', async () => {
      const settings = vscode.workspace.getConfiguration('codeReader');
      const messages = reader.messages;
      const current = settings.get('displayMode', defaultReaderConfig.displayMode);
      const selection = await vscode.window.showQuickPick(
        displayModes.map(mode => ({ mode, label: messages.modes[mode], description: mode === current ? messages.currentMode : undefined })),
        { placeHolder: messages.chooseMode },
      );
      if (!selection || selection.mode === current) return;
      const scope = settings.inspect('displayMode')?.workspaceValue === undefined
        ? vscode.ConfigurationTarget.Global
        : vscode.ConfigurationTarget.Workspace;
      await settings.update('displayMode', selection.mode, scope);
    }),
  );

  if (!legacyExtension) {
    context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('codeReader.readerTab', reader));
  }
}

export async function deactivate(): Promise<void> {
  await activeReader?.flushProgress();
  activeReader = undefined;
}
