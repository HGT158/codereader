import * as vscode from 'vscode';
import type { BookManager } from '../core/bookManager';
import type { ReaderMessages } from '../shared/i18n';
import { isOnlineBook, type BookMeta, type TocItem } from '../shared/types';

export const bookshelfViewId = 'guichenCodeReader.bookshelf';
export const openInSidebarCommand = 'guichenCodeReader.openInSidebar';
export const openInTabCommand = 'guichenCodeReader.openInTab';
export const removeBookCommand = 'guichenCodeReader.removeBook';
export const jumpToChapterCommand = 'guichenCodeReader.jumpToChapter';
export const refreshOnlineBookCommand = 'guichenCodeReader.refreshOnlineBook';

export interface BookshelfBookNode {
  kind: 'book';
  book: BookMeta;
}

interface ChapterNode {
  kind: 'chapter';
  bookId: string;
  id: string;
  chapter: TocItem;
}

type BookshelfNode = BookshelfBookNode | ChapterNode;

export class BookshelfTreeProvider implements vscode.TreeDataProvider<BookshelfNode> {
  readonly onDidChangeTreeData: vscode.Event<void>;

  constructor(private readonly books: BookManager, private readonly messages: () => ReaderMessages) {
    this.onDidChangeTreeData = books.onDidChange;
  }

  getChildren(element?: BookshelfNode): BookshelfNode[] {
    if (!element) return this.books.getBooks().map(book => ({ kind: 'book', book }));

    const bookId = element.kind === 'book' ? element.book.id : element.bookId;
    const parentId = element.kind === 'book' ? bookId : element.id;
    const chapters = element.kind === 'book' ? this.books.getBook(bookId)?.toc : element.chapter.subitems;
    const seen = new Set<string>();
    return (chapters ?? []).map((chapter, index) => {
      const baseId = chapter.href ? `${parentId}/${chapter.href}` : `${parentId}/idx-${index}`;
      const id = seen.has(baseId) ? `${baseId}#${index}` : baseId;
      seen.add(id);
      return {
        kind: 'chapter',
        bookId,
        id,
        chapter,
      };
    });
  }

  getTreeItem(element: BookshelfNode): vscode.TreeItem {
    if (element.kind === 'chapter') {
      const { chapter, bookId, id } = element;
      const item = new vscode.TreeItem(chapter.label, chapter.subitems?.length
        ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.id = id;
      item.contextValue = 'codeReader.chapter';
      if (chapter.href) {
        item.command = { command: jumpToChapterCommand, title: this.messages().openChapter, arguments: [bookId, chapter.href] };
      }
      return item;
    }

    const { book } = element;
    const online = isOnlineBook(book);
    const item = new vscode.TreeItem(book.title, book.toc?.length
      ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = book.id;
    item.tooltip = online && book.online.author
      ? `${book.title} — ${book.online.author}\n${book.online.tocUrl}`
      : book.filePath;
    item.description = `${(book.progress * 100).toFixed(1)}%`;
    item.accessibilityInformation = { label: `${book.title}, ${item.description}` };
    item.iconPath = new vscode.ThemeIcon(online ? 'globe' : 'book');
    item.contextValue = online ? 'codeReader.onlineBook' : 'codeReader.book';
    item.command = { command: openInSidebarCommand, title: this.messages().openInSidebar, arguments: [book.id] };
    return item;
  }
}
