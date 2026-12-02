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
  activeReader = reader;

  function localizeBookshelf(): void {
    bookshelfView.title = reader.messages.library;
    void vscode.commands.executeCommand('setContext', 'codeReader.english', reader.language === 'en');
  }
  localizeBookshelf();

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
    vscode.window.registerWebviewViewProvider(sidebarReaderViewId, reader, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(readerTabViewType, reader),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('codeReader')) reader.updateConfiguration();
      if (event.affectsConfiguration('codeReader.language')) localizeBookshelf();
    }),
    vscode.commands.registerCommand('codeReader.importBook', async () => {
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
    vscode.commands.registerCommand(openInSidebarCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.openInSidebar(book);
    }),
    vscode.commands.registerCommand(openInTabCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.openInTab(book);
    }),
    vscode.commands.registerCommand(removeBookCommand, async (item?: string | BookshelfBookNode) => {
      const book = await pickBook(item);
      if (book) await reader.removeBook(book.id);
    }),
    vscode.commands.registerCommand(jumpToChapterCommand, (bookId?: string, href?: string) =>
      reader.jumpToChapter(bookId, href)),
    vscode.commands.registerCommand('codeReader.toggleBossMode', () => reader.toggleBossMode()),
    vscode.commands.registerCommand('codeReader.switchDisplayMode', async () => {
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
}

export async function deactivate(): Promise<void> {
  await activeReader?.flushProgress();
  activeReader = undefined;
}
