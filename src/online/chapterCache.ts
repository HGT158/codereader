import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

export interface CachedChapter {
  chapterId: string;
  title: string;
  paragraphs: string[];
  fetchedAt: number;
  transient?: boolean;
}

const maxMemoryEntries = 64;

/**
 * 章节内容两级缓存（内存 LRU + 本地磁盘 JSON）。
 * 缓存目录位于扩展的 globalStorageUri/online-cache/<bookId>/<chapterId>.json。
 */
export class ChapterCache {
  private readonly memory = new Map<string, CachedChapter>();

  constructor(private readonly rootDir: string) {}

  private cacheKey(bookId: string, chapterId: string): string {
    return `${bookId}:${chapterId}`;
  }

  private sanitizeSegment(value: string): string {
    return value.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  private filePath(bookId: string, chapterId: string): string {
    return path.join(this.rootDir, this.sanitizeSegment(bookId), `${this.sanitizeSegment(chapterId)}.json`);
  }

  private remember(key: string, chapter: CachedChapter): void {
    this.memory.delete(key);
    this.memory.set(key, chapter);
    if (this.memory.size > maxMemoryEntries) {
      const oldest = this.memory.keys().next();
      if (!oldest.done) this.memory.delete(oldest.value);
    }
  }

  async get(bookId: string, chapterId: string): Promise<CachedChapter | undefined> {
    const key = this.cacheKey(bookId, chapterId);
    const inMemory = this.memory.get(key);
    if (inMemory) {
      this.remember(key, inMemory);
      return inMemory;
    }

    try {
      const raw = await readFile(this.filePath(bookId, chapterId), 'utf8');
      const parsed = JSON.parse(raw) as Partial<CachedChapter>;
      if (typeof parsed.title === 'string' && Array.isArray(parsed.paragraphs)) {
        const chapter: CachedChapter = {
          chapterId,
          title: parsed.title,
          paragraphs: parsed.paragraphs.filter((line): line is string => typeof line === 'string'),
          fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : Date.now(),
        };
        this.remember(key, chapter);
        return chapter;
      }
    } catch {
      // 未命中或缓存文件损坏时视为缓存未命中
    }
    return undefined;
  }

  async set(bookId: string, chapter: CachedChapter): Promise<void> {
    const key = this.cacheKey(bookId, chapter.chapterId);
    this.remember(key, chapter);

    const targetPath = this.filePath(bookId, chapter.chapterId);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, JSON.stringify(chapter), 'utf8');
  }

  async delete(bookId: string, chapterId: string): Promise<void> {
    this.memory.delete(this.cacheKey(bookId, chapterId));
    await rm(this.filePath(bookId, chapterId), { force: true });
  }

  async clearBook(bookId: string): Promise<void> {
    const prefix = `${bookId}:`;
    for (const key of this.memory.keys()) {
      if (key.startsWith(prefix)) this.memory.delete(key);
    }
    await rm(path.join(this.rootDir, this.sanitizeSegment(bookId)), { recursive: true, force: true });
  }
}
