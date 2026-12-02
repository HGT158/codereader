import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { BookManager } from './core/bookManager';
import {
  bookshelfViewId,
  BookshelfTreeProvider,
  openInSidebarCommand,
} from './providers/bookshelfTreeProvider';
import { ReaderViewManager, sidebarReaderViewId } from './providers/readerViewManager';

export function activate(context: vscode.ExtensionContext): void {
  const books = new BookManager(context.globalState);
  const bookshelf = new BookshelfTreeProvider(books);
  const reader = new ReaderViewManager(context.extensionUri, books);

  context.subscriptions.push(
    bookshelf,
    reader,
    vscode.window.createTreeView(bookshelfViewId, { treeDataProvider: bookshelf }),
    vscode.window.registerWebviewViewProvider(sidebarReaderViewId, reader, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('codeReader.importBook', async () => {
      const files = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(homedir()),
        canSelectMany: false,
        filters: { EPUB: ['epub'] },
        openLabel: 'Import EPUB',
      });
      if (!files?.length) return;

      try {
        const book = await books.importBook(files[0]);
        bookshelf.refresh();
        await reader.openInSidebar(book);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`CodeReader could not import the EPUB. ${message}`);
      }
    }),
    vscode.commands.registerCommand(openInSidebarCommand, async (id?: string) => {
      const book = id ? books.getBook(id) : await vscode.window.showQuickPick(
        books.getBooks().map(book => ({ label: book.title, description: book.filePath, book })),
        { placeHolder: 'Choose an EPUB from Library' },
      ).then(selection => selection?.book);

      if (book) await reader.openInSidebar(book);
    }),
  );
}
