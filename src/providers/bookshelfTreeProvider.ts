import * as vscode from 'vscode';
import type { BookManager } from '../core/bookManager';
import type { BookMeta } from '../shared/types';

export const bookshelfViewId = 'codeReader.bookshelf';
export const openInSidebarCommand = 'codeReader.openInSidebar';

export class BookshelfTreeProvider implements vscode.TreeDataProvider<BookMeta>, vscode.Disposable {
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.change.event;

  constructor(private readonly books: BookManager) {}

  getChildren(book?: BookMeta): BookMeta[] {
    return book ? [] : [...this.books.getBooks()];
  }

  getTreeItem(book: BookMeta): vscode.TreeItem {
    const item = new vscode.TreeItem(book.title);
    item.id = book.id;
    item.tooltip = book.filePath;
    item.iconPath = new vscode.ThemeIcon('book');
    item.command = {
      command: openInSidebarCommand,
      title: 'Open in Sidebar',
      arguments: [book.id],
    };
    return item;
  }

  refresh(): void {
    this.change.fire();
  }

  dispose(): void {
    this.change.dispose();
  }
}
