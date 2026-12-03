import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { BookManager } from './core/bookManager';
import {
  bookshelfViewId,
  BookshelfTreeProvider,
  jumpToChapterCommand,
  openInSidebarCommand,
  openInTabCommand,
  removeBookCommand,
  type BookshelfBookNode,
} from './providers/bookshelfTreeProvider';
import { ReaderViewManager, readerTabViewType, sidebarReaderViewId } from './providers/readerViewManager';
import { defaultReaderConfig, ebookExtensions, type DisplayMode } from './shared/types';
import { ReaderStatusBar } from './utils/statusBar';

const displayModes: DisplayMode[] = ['code-comment', 'clean-mono', 'log-stream'];

let activeReader: ReaderViewManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const books = new BookManager(context.globalState);
  const statusBar = new ReaderStatusBar(jumpToChapterCommand);
  const reader = new ReaderViewManager(context.extensionUri, books, statusBar);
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
