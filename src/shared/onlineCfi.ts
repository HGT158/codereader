/**
 * 在线书籍 EPUB CFI 章节锚定与重映射工具。
 *
 * Foliate 默认对虚拟书籍使用纯序号伪 CFI（如 `epubcfi(/6/62!/4/2:0)`，其中 62 = (index + 1) * 2）。
 * 当折叠目录展开或连载目录增删导致章节数组下标变化时，纯序号 CFI 会指向错误的章节。
 * 通过在 spine 节点写入标准 ID 断言 `[ch-xxxx]`，并在目录刷新或打开书籍时按 chapterId 动态重算序号，
 * 可在目录增删后依然精确保留用户原先阅读的章节与段落偏移。
 */

export function buildOnlineSectionCfi(index: number, chapterId: string): string {
  return `epubcfi(/6/${(index + 1) * 2}[${chapterId}])`;
}

export interface RemappedOnlineLocation {
  location?: string;
  chapterIndex?: number;
}

const onlineCfiPattern = /^epubcfi\(\/6\/(\d+)(?:\[([a-zA-Z0-9_-]+)\])?((?:[!,)][\s\S]*)?\))$/;

export function remapOnlineCfi(
  rawLocation: string | undefined,
  newChapters: readonly { id: string }[],
  oldChapters?: readonly { id: string }[],
): RemappedOnlineLocation {
  if (!rawLocation || newChapters.length === 0) {
    return { location: rawLocation };
  }

  // 若传入的是直接的 chapterId href（如 ch-a1b2c3d4e5f6）
  const directIdx = newChapters.findIndex(ch => ch.id === rawLocation);
  if (directIdx !== -1) {
    return { location: rawLocation, chapterIndex: directIdx };
  }

  const match = onlineCfiPattern.exec(rawLocation);
  if (!match) {
    return { location: rawLocation };
  }

  const spineNumber = Number.parseInt(match[1], 10);
  const embeddedId = match[2];
  const tail = match[3]; // 例如 `!/4/4:0)` 或 `)`
  const oldIndex = spineNumber / 2 - 1;

  let targetChapterId = embeddedId;
  if (!targetChapterId && oldChapters && Number.isInteger(oldIndex) && oldIndex >= 0 && oldIndex < oldChapters.length) {
    targetChapterId = oldChapters[oldIndex].id;
  }

  if (targetChapterId) {
    const newIndex = newChapters.findIndex(ch => ch.id === targetChapterId);
    if (newIndex !== -1) {
      return {
        location: `epubcfi(/6/${(newIndex + 1) * 2}[${targetChapterId}]${tail}`,
        chapterIndex: newIndex,
      };
    }

    // 若原章节在站点刷新后被删除，回退到旧目录中最邻近且仍存在的章节开头
    if (oldChapters) {
      const originIdx = Number.isInteger(oldIndex) && oldIndex >= 0 && oldIndex < oldChapters.length
        ? oldIndex
        : oldChapters.findIndex(ch => ch.id === targetChapterId);
      if (originIdx !== -1) {
        const indexById = new Map(newChapters.map((ch, idx) => [ch.id, idx]));
        for (let offset = 1; offset < oldChapters.length; offset++) {
          const prevId = originIdx - offset >= 0 ? oldChapters[originIdx - offset].id : undefined;
          if (prevId && indexById.has(prevId)) {
            const fallbackIdx = indexById.get(prevId)!;
            return {
              location: buildOnlineSectionCfi(fallbackIdx, prevId),
              chapterIndex: fallbackIdx,
            };
          }
          const nextId = originIdx + offset < oldChapters.length ? oldChapters[originIdx + offset].id : undefined;
          if (nextId && indexById.has(nextId)) {
            const fallbackIdx = indexById.get(nextId)!;
            return {
              location: buildOnlineSectionCfi(fallbackIdx, nextId),
              chapterIndex: fallbackIdx,
            };
          }
        }
      }
    }
  }

  return { location: rawLocation };
}
