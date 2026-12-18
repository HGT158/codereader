import { buildOnlineSectionCfi } from '../src/shared/onlineCfi';
import type { OnlineBookMeta, TocItem } from '../src/shared/types';

export interface OnlineChapterPayload {
  title: string;
  paragraphs: string[];
  transient?: boolean;
}

export interface OnlineAdapterLabels {
  loadFailedPrefix: (reason: string) => string;
  retryChapter: string;
  reloadTransientChapter: string;
  transientChapterNotice: string;
  noChapters?: string;
}

export type ChapterFetcher = (chapterId: string) => Promise<OnlineChapterPayload>;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildRetryButtonHtml(chapterId: string, label: string): string {
  return `<p><button type="button" data-codereader-retry="${escapeHtml(chapterId)}">${escapeHtml(label)}</button></p>`;
}

function buildChapterHtml(
  chapterId: string,
  title: string,
  paragraphs: string[],
  transient: boolean,
  labels: OnlineAdapterLabels,
): string {
  const body = paragraphs
    .filter(line => line.trim())
    .map(line => `<p>${escapeHtml(line)}</p>`)
    .join('\n');
  const transientFooter = transient
    ? `\n<p><em>${escapeHtml(labels.transientChapterNotice)}</em></p>\n${buildRetryButtonHtml(chapterId, labels.reloadTransientChapter)}`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>${escapeHtml(title)}</h1>${body}${transientFooter}</body></html>`;
}

function buildErrorHtml(chapterId: string, title: string, message: string, retryLabel: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${buildRetryButtonHtml(chapterId, retryLabel)}</body></html>`;
}

/**
 * 将在线小说章节列表适配为 foliate-js 兼容的虚拟 Book 对象。
 * - 每个 section 写入绑定 chapterId 的 EPUB CFI，避免目录刷新增删章节后阅读位置漂移；
 * - 加载失败或源站返回“手打中/软 404”占位结果时不锁定 cachedHtml 与 blobUrl，并提供页内重试按钮。
 */
export function createOnlineBook(
  title: string,
  online: OnlineBookMeta,
  fetchChapter: ChapterFetcher,
  labels: OnlineAdapterLabels,
) {
  if (!online.chapters.length) {
    throw new Error(labels.noChapters ?? 'This book has no available chapter entries.');
  }

  const sections = online.chapters.map((chapter, index) => {
    let blobUrl: string | undefined;
    let cachedHtml: string | undefined;

    const loadHtml = async (): Promise<string> => {
      if (cachedHtml) return cachedHtml;
      try {
        const loaded = await fetchChapter(chapter.id);
        const transient = Boolean(loaded.transient);
        const html = buildChapterHtml(
          chapter.id,
          loaded.title || chapter.title,
          loaded.paragraphs,
          transient,
          labels,
        );
        if (!transient) {
          cachedHtml = html;
        }
        return html;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return buildErrorHtml(chapter.id, chapter.title, labels.loadFailedPrefix(reason), labels.retryChapter);
      }
    };

    return {
      id: chapter.id,
      cfi: buildOnlineSectionCfi(index, chapter.id),
      // 给每个未加载章节均衡的估算字数，使整书进度百分比平滑反映章节位置
      size: 4000,
      load: async () => {
        // 仅当正文成功缓存时才复用 blobUrl，避免断网报错或临时占位页锁死当前章节
        if (blobUrl && cachedHtml) return blobUrl;
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          blobUrl = undefined;
        }
        const html = await loadHtml();
        blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        return blobUrl;
      },
      createDocument: async () => {
        const html = await loadHtml();
        return new DOMParser().parseFromString(html, 'text/html');
      },
      unload: () => {
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          blobUrl = undefined;
        }
      },
    };
  });

  const sectionIndices = new Map(sections.map((section, index) => [section.id, index]));
  const toc: TocItem[] = online.chapters.map(chapter => ({
    label: chapter.title,
    href: chapter.id,
  }));

  return {
    metadata: { title },
    sections,
    toc,
    resolveHref(href: string) {
      const index = sectionIndices.get(href);
      return index === undefined ? undefined : { index, anchor: () => 0 };
    },
    splitTOCHref: (href: string) => [href],
    getTOCFragment: (doc: Document, fragment: string) => doc.getElementById(fragment),
    destroy: () => sections.forEach(section => section.unload()),
  };
}
