import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ebookExtensions, type BookMeta, type TocItem } from '../shared/types';
import type { ReaderMessages } from '../shared/i18n';

const bookshelfKey = 'codeReader.bookshelf';
const sidebarBookKey = 'codeReader.sidebarBookId';

export class BookManager implements vscode.Disposable {
  private books: readonly BookMeta[];
  private pendingWrite = Promise.resolve();
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChange = this.change.event;

  constructor(private readonly storage: vscode.Memento) {
    this.books = storage.get<BookMeta[]>(bookshelfKey, []);
  }

  getBooks(): readonly BookMeta[] {
    return this.books;
  }

  getBook(id: string): BookMeta | undefined {
    return this.books.find(book => book.id === id);
  }

  async importBook(uri: vscode.Uri, messages: ReaderMessages): Promise<BookMeta> {
    if (uri.scheme !== 'file') {
      throw new Error(messages.chooseLocalFile);
    }

    const filePath = path.resolve(uri.fsPath);
    const extension = path.extname(filePath);
    const ext = extension.toLowerCase();
    if (!ebookExtensions.includes(ext.slice(1))) {
      throw new Error(messages.chooseSupportedFile);
    }

    const file = await vscode.workspace.fs.stat(uri);
    if ((file.type & vscode.FileType.File) === 0) {
      throw new Error(messages.chooseFile);
    }

    const id = createHash('sha256').update(filePath).digest('hex');
    return this.writeBooks(() => {
      const existing = this.getBook(id);
      if (existing) return { books: this.books, result: existing };

      const book: BookMeta = {
        id,
        title: path.basename(filePath, extension),
        filePath,
        ext,
        progress: 0,
        lastReadAt: 0,
      };
      return { books: [...this.books, book], result: book };
    });
  }

  updateDetails(id: string, title: string | undefined, toc: TocItem[]): Promise<BookMeta | undefined> {
    return this.updateBook(id, book => {
      const nextTitle = title?.trim() || book.title;
      if (nextTitle === book.title && JSON.stringify(book.toc) === JSON.stringify(toc)) return book;
      return { ...book, title: nextTitle, toc };
    });
  }

  saveProgress(id: string, lastLocation: string, progress: number, lineNumber?: number): Promise<BookMeta | undefined> {
    return this.updateBook(id, book => ({ ...book, lastLocation, progress, lineNumber, lastReadAt: Date.now() }));
  }

  removeBook(id: string): Promise<void> {
    return this.writeBooks(() => ({ books: this.books.filter(book => book.id !== id), result: undefined }));
  }

  getSidebarBookId(): string | undefined {
    return this.storage.get<string>(sidebarBookKey);
  }

  async setSidebarBookId(id: string | undefined): Promise<void> {
    await this.storage.update(sidebarBookKey, id);
  }

  private updateBook(id: string, update: (book: BookMeta) => BookMeta): Promise<BookMeta | undefined> {
    return this.writeBooks(() => {
      const book = this.getBook(id);
      if (!book) return { books: this.books, result: undefined };
      const updated = update(book);
      return {
        books: book === updated ? this.books : this.books.map(item => item.id === id ? updated : item),
        result: updated,
      };
    });
  }

  private writeBooks<T>(edit: () => { books: readonly BookMeta[]; result: T }): Promise<T> {
    const write = this.pendingWrite.then(async () => {
      const { books, result } = edit();
      if (books !== this.books) {
        await this.storage.update(bookshelfKey, books);
        this.books = books;
        this.change.fire();
      }
      return result;
    });
    this.pendingWrite = write.then(() => undefined, () => undefined);
    return write;
  }

  getResourceRoots(): vscode.Uri[] {
    const directories = new Set(this.books.map(book => path.dirname(book.filePath)));
    return Array.from(directories, directory => vscode.Uri.file(directory));
  }

  dispose(): void {
    this.change.dispose();
  }
}
