import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { shouldUpdateOnlineChapterTitle } from '../online/siteParser';
import type { ReaderMessages } from '../shared/i18n';
import { remapOnlineCfi } from '../shared/onlineCfi';
import {
  ebookExtensions,
  isOnlineBook,
  type BookMeta,
  type OnlineBookMeta,
  type OnlineChapterMeta,
  type TocItem,
} from '../shared/types';
import type { OnlineCatalogStore } from './onlineCatalogStore';

const bookshelfKey = 'codeReader.bookshelf';
const sidebarBookKey = 'codeReader.sidebarBookId';

function deriveOnlineToc(chapters: readonly OnlineChapterMeta[]): TocItem[] {
  return chapters.map(chapter => ({
    label: chapter.title,
    href: chapter.id,
  }));
}

function canonicalOnlineUrlKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname
      .replace(/\/index\.html?$/i, '/')
      .replace(/\/+$/, '') || '/';
    return `${host}${pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export class BookManager implements vscode.Disposable {
  private books: readonly BookMeta[];
  private readonly persistedCatalogIds = new Set<string>();
  private readonly legacyCatalogIds: string[] = [];
  private pendingWrite = Promise.resolve();
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChange = this.change.event;

  constructor(
    private readonly storage: vscode.Memento,
    private readonly catalogStore?: OnlineCatalogStore,
  ) {
    this.books = storage.get<BookMeta[]>(bookshelfKey, []).map(book => {
      if (!isOnlineBook(book)) return book;

      const diskChapters = catalogStore?.readSync(book.id);
      if (diskChapters && diskChapters.length > 0) {
        this.persistedCatalogIds.add(book.id);
        return {
          ...book,
          online: { ...book.online, chapters: diskChapters },
          toc: deriveOnlineToc(diskChapters),
        };
      }

      if (catalogStore && book.online.chapters.length > 0) {
        this.legacyCatalogIds.push(book.id);
      }
      return {
        ...book,
        toc: book.toc?.length ? book.toc : deriveOnlineToc(book.online.chapters),
      };
    });
  }

  /** 将旧版仍内嵌在 globalState 的在线书章节目录平滑迁移到独立目录文件并压缩 globalState */
  async migrateLegacyCatalogs(): Promise<void> {
    if (!this.catalogStore || this.legacyCatalogIds.length === 0) return;
    const ids = this.legacyCatalogIds.splice(0, this.legacyCatalogIds.length);
    let migratedAny = false;
    for (const id of ids) {
      const book = this.getBook(id);
      if (!book || !isOnlineBook(book) || book.online.chapters.length === 0) continue;
      await this.catalogStore.write(book.id, book.online.chapters);
      this.persistedCatalogIds.add(book.id);
      migratedAny = true;
    }
    if (migratedAny) {
      await this.writeBooks(() => ({ books: [...this.books], result: undefined }));
    }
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
        sourceType: 'local',
        progress: 0,
        lastReadAt: 0,
      };
      return { books: [...this.books, book], result: book };
    });
  }

  private mergeOnlineChapters(
    existing: BookMeta | undefined,
    online: OnlineBookMeta,
  ): { online: OnlineBookMeta; toc: TocItem[]; lastLocation?: string; progress?: number } {
    const oldChapters = existing?.online?.chapters ?? [];
    const previousTitles = new Map(oldChapters.map(chapter => [chapter.id, chapter.title]));
    const chapters = online.chapters.map(chapter => {
      const prev = previousTitles.get(chapter.id);
      return prev && shouldUpdateOnlineChapterTitle(chapter.title, prev)
        ? { ...chapter, title: prev }
        : chapter;
    });
    const toc = deriveOnlineToc(chapters);

    const remapped = remapOnlineCfi(existing?.lastLocation, chapters, oldChapters);
    let progress = existing?.progress;
    if (
      existing
      && remapped.chapterIndex !== undefined
      && oldChapters.length > 0
      && chapters.length > 0
      && oldChapters.length !== chapters.length
    ) {
      const targetId = chapters[remapped.chapterIndex].id;
      const oldIdx = oldChapters.findIndex(ch => ch.id === targetId);
      const rawIntra = oldIdx !== -1 ? existing.progress * oldChapters.length - oldIdx : 0;
      const intra = rawIntra >= 0 && rawIntra <= 1 ? rawIntra : 0;
      progress = Math.max(0, Math.min(1, (remapped.chapterIndex + intra) / chapters.length));
    }

    return {
      online: { ...online, chapters },
      toc,
      lastLocation: remapped.location,
      progress,
    };
  }

  /** 导入或更新在线书籍目录（支持 http/https 与 index.html 归一化幂等复用阅读进度及已回写章节名） */
  importOnlineBook(title: string, online: OnlineBookMeta): Promise<BookMeta> {
    const defaultId = createHash('sha256').update(`online:${online.tocUrl}`).digest('hex');
    const canonicalKey = canonicalOnlineUrlKey(online.tocUrl);

    return this.writeBooks(() => {
      const existing = this.getBook(defaultId)
        ?? this.books.find(item => isOnlineBook(item) && canonicalOnlineUrlKey(item.online.tocUrl) === canonicalKey);
      const merged = this.mergeOnlineChapters(existing, online);
      if (existing) {
        const updated: BookMeta = {
          ...existing,
          title: title.trim() || existing.title,
          filePath: online.tocUrl,
          ext: '.online',
          sourceType: 'online',
          online: merged.online,
          toc: merged.toc,
          lastLocation: merged.lastLocation,
          progress: merged.progress ?? existing.progress,
        };
        return {
          books: this.books.map(item => item.id === existing.id ? updated : item),
          result: updated,
          changedCatalogBook: updated,
        };
      }

      const book: BookMeta = {
        id: defaultId,
        title: title.trim() || online.tocUrl,
        filePath: online.tocUrl,
        ext: '.online',
        sourceType: 'online',
        online: merged.online,
        toc: merged.toc,
        progress: 0,
        lastReadAt: 0,
      };
      return { books: [...this.books, book], result: book, changedCatalogBook: book };
    });
  }

  /** 刷新已存在在线书籍的章节目录（按章节 ID 重映射阅读进度与 CFI，保留已回写的完整章节名） */
  updateOnlineBook(id: string, title: string, online: OnlineBookMeta): Promise<BookMeta | undefined> {
    return this.updateBook(id, book => {
      const merged = this.mergeOnlineChapters(book, online);
      return {
        ...book,
        title: title.trim() || book.title,
        filePath: online.tocUrl,
        sourceType: 'online',
        online: merged.online,
        toc: merged.toc,
        lastLocation: merged.lastLocation,
        progress: merged.progress ?? book.progress,
      };
    }, true);
  }

  /** 打开在线章节获取到正文页真实标题后，按需回写更新书架与章节目录 */
  async updateOnlineChapterTitle(id: string, chapterId: string, fetchedTitle: string): Promise<boolean> {
    let changed = false;
    const nextTitle = fetchedTitle.trim();
    if (!nextTitle) return false;

    await this.updateBook(id, book => {
      if (!isOnlineBook(book)) return book;
      const targetIndex = book.online.chapters.findIndex(chapter => chapter.id === chapterId);
      if (targetIndex === -1) return book;
      const current = book.online.chapters[targetIndex];
      if (!shouldUpdateOnlineChapterTitle(current.title, nextTitle)) return book;

      changed = true;
      const chapters = book.online.chapters.map((chapter, index) =>
        index === targetIndex ? { ...chapter, title: nextTitle } : chapter,
      );
      const toc = (book.toc ?? chapters.map(chapter => ({ label: chapter.title, href: chapter.id })))
        .map(item => item.href === chapterId ? { ...item, label: nextTitle } : item);

      return {
        ...book,
        online: { ...book.online, chapters },
        toc,
      };
    }, true);

    return changed;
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
    return this.writeBooks(() => ({
      books: this.books.filter(book => book.id !== id),
      result: undefined,
      deletedBookId: id,
    }));
  }

  getSidebarBookId(): string | undefined {
    return this.storage.get<string>(sidebarBookKey);
  }

  async setSidebarBookId(id: string | undefined): Promise<void> {
    await this.storage.update(sidebarBookKey, id);
  }

  private updateBook(
    id: string,
    update: (book: BookMeta) => BookMeta,
    catalogMayChange = false,
  ): Promise<BookMeta | undefined> {
    return this.writeBooks(() => {
      const book = this.getBook(id);
      if (!book) return { books: this.books, result: undefined };
      const updated = update(book);
      return {
        books: book === updated ? this.books : this.books.map(item => item.id === id ? updated : item),
        result: updated,
        changedCatalogBook: catalogMayChange && book !== updated ? updated : undefined,
      };
    });
  }

  private writeBooks<T>(edit: () => {
    books: readonly BookMeta[];
    result: T;
    changedCatalogBook?: BookMeta;
    deletedBookId?: string;
  }): Promise<T> {
    const write = this.pendingWrite.then(async () => {
      const { books, result, changedCatalogBook, deletedBookId } = edit();
      if (books !== this.books) {
        if (this.catalogStore && changedCatalogBook && isOnlineBook(changedCatalogBook)) {
          await this.catalogStore.write(changedCatalogBook.id, changedCatalogBook.online.chapters);
          this.persistedCatalogIds.add(changedCatalogBook.id);
        }
        // 持久化到 globalState 时剥离在线书镜像 toc；已落盘到独立目录文件的在线书同步清空 chapters，避免翻页存进度写大体积 JSON
        const persisted = books.map(book => {
          if (!isOnlineBook(book)) return book;
          if (this.catalogStore && this.persistedCatalogIds.has(book.id)) {
            return { ...book, toc: undefined, online: { ...book.online, chapters: [] } };
          }
          return { ...book, toc: undefined };
        });
        await this.storage.update(bookshelfKey, persisted);
        if (this.catalogStore && deletedBookId) {
          this.persistedCatalogIds.delete(deletedBookId);
          await this.catalogStore.delete(deletedBookId).catch(() => undefined);
        }
        this.books = books;
        this.change.fire();
      }
      return result;
    });
    this.pendingWrite = write.then(() => undefined, () => undefined);
    return write;
  }

  getResourceRoots(): vscode.Uri[] {
    const directories = new Set(
      this.books
        .filter(book => !isOnlineBook(book))
        .map(book => path.dirname(book.filePath)),
    );
    return Array.from(directories, directory => vscode.Uri.file(directory));
  }

  dispose(): void {
    this.change.dispose();
  }
}
