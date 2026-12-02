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
import { ebookExtensions } from './shared/types';

let activeReader: ReaderViewManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const books = new BookManager(context.globalState);
  const bookshelf = new BookshelfTreeProvider(books);
  const reader = new ReaderViewManager(context.extensionUri, books);
  activeReader = reader;

  async function pickBook(selection?: string | BookshelfBookNode) {
    if (selection) return books.getBook(typeof selection === 'string' ? selection : selection.book.id);
    const selected = await vscode.window.showQuickPick(
      books.getBooks().map(book => ({ label: book.title, description: book.filePath, book })),
      { placeHolder: 'Choose a book from Library' },
    );
    return selected?.book;
  }

  context.subscriptions.push(
    books,
    reader,
    vscode.window.createTreeView(bookshelfViewId, { treeDataProvider: bookshelf }),
    vscode.window.registerWebviewViewProvider(sidebarReaderViewId, reader, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(readerTabViewType, reader),
    vscode.commands.registerCommand('codeReader.importBook', async () => {
      const files = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(homedir()),
        canSelectMany: false,
        filters: { Ebooks: [...ebookExtensions] },
        openLabel: 'Import Book',
      });
      if (!files?.length) return;

      try {
        const book = await books.importBook(files[0]);
        reader.updateResourceRoots();
        await reader.openInSidebar(book);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`CodeReader could not import the book. ${message}`);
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
  );
}

export async function deactivate(): Promise<void> {
  await activeReader?.flushProgress();
  activeReader = undefined;
}
