import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { BookMeta } from '../shared/types';

const bookshelfKey = 'codeReader.bookshelf';

export class BookManager {
  private books: readonly BookMeta[];
  private pendingWrite = Promise.resolve();

  constructor(private readonly storage: vscode.Memento) {
    this.books = storage.get<BookMeta[]>(bookshelfKey, []);
  }

  getBooks(): readonly BookMeta[] {
    return this.books;
  }

  getBook(id: string): BookMeta | undefined {
    return this.books.find(book => book.id === id);
  }

  async importBook(uri: vscode.Uri): Promise<BookMeta> {
    if (uri.scheme !== 'file') {
      throw new Error('Choose an EPUB file on your local computer.');
    }

    const filePath = path.resolve(uri.fsPath);
    const ext = path.extname(filePath);
    if (ext.toLowerCase() !== '.epub') {
      throw new Error('Choose a file with an .epub extension.');
    }

    const file = await vscode.workspace.fs.stat(uri);
    if ((file.type & vscode.FileType.File) === 0) {
      throw new Error('Choose an EPUB file.');
    }

    const id = createHash('sha256').update(filePath).digest('hex');
    const write = this.pendingWrite.then(async () => {
      const existing = this.getBook(id);
      if (existing) return existing;

      const book: BookMeta = {
        id,
        title: path.basename(filePath, ext),
        filePath,
        ext: ext.toLowerCase(),
        progress: 0,
        lastReadAt: 0,
      };
      const books = [...this.books, book];
      await this.storage.update(bookshelfKey, books);
      this.books = books;
      return book;
    });
    this.pendingWrite = write.then(() => undefined, () => undefined);
    return write;
  }

  getResourceRoots(): vscode.Uri[] {
    const directories = new Set(this.books.map(book => path.dirname(book.filePath)));
    return Array.from(directories, directory => vscode.Uri.file(directory));
  }
}
