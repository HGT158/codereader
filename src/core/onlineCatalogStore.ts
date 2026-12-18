import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { OnlineChapterMeta } from '../shared/types';

interface StoredCatalogPayload {
  version: 1;
  chapters: OnlineChapterMeta[];
}

/**
 * 在线书籍章节目录独立文件存储。
 * 将可能包含数千章节的 `online.chapters` 从 VS Code `globalState` 剥离到
 * `globalStorageUri/online-catalogs/<bookId>.json`，避免每次 300ms 阅读进度保存都全量重写整书架。
 */
export class OnlineCatalogStore {
  constructor(private readonly rootDir: string) {}

  private sanitize(bookId: string): string {
    return bookId.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  private filePath(bookId: string): string {
    return path.join(this.rootDir, `${this.sanitize(bookId)}.json`);
  }

  /** 启动时同步读取单本书目录文件，保证 BookManager 与书架视图同步初始化无闪烁 */
  readSync(bookId: string): OnlineChapterMeta[] | undefined {
    try {
      const raw = readFileSync(this.filePath(bookId), 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredCatalogPayload>;
      if (!Array.isArray(parsed.chapters)) return undefined;
      return parsed.chapters.filter(
        (ch): ch is OnlineChapterMeta =>
          Boolean(ch)
          && typeof ch.id === 'string'
          && typeof ch.title === 'string'
          && typeof ch.url === 'string',
      );
    } catch {
      return undefined;
    }
  }

  /** 以临时文件 + 原子重命名方式落盘单本书目录，避免中途异常损坏文件 */
  async write(bookId: string, chapters: readonly OnlineChapterMeta[]): Promise<void> {
    const target = this.filePath(bookId);
    await mkdir(this.rootDir, { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    const payload: StoredCatalogPayload = { version: 1, chapters: [...chapters] };
    await writeFile(tmp, JSON.stringify(payload), 'utf8');
    try {
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  /** 移除书籍时同步清理对应目录文件 */
  async delete(bookId: string): Promise<void> {
    await rm(this.filePath(bookId), { force: true });
  }
}
