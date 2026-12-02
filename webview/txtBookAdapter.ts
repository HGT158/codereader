import type { TocItem } from '../src/shared/types';

interface Chapter {
  title: string;
  text: string;
}

const sectionLength = 4000;

function decode(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('gb18030').decode(buffer);
  }
}

function splitByLength(text: string): Chapter[] {
  const chapters: Chapter[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + sectionLength, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1);
      if (newline > start) {
        end = newline + 1;
      } else if (text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) {
        end--;
      }
    }
    chapters.push({ title: `Section ${chapters.length + 1}`, text: text.slice(start, end) });
    start = end;
  }
  return chapters;
}

function splitChapters(text: string, pattern: string): Chapter[] {
  if (!pattern.trim()) return splitByLength(text);
  let chapterRegex: RegExp;
  try {
    chapterRegex = new RegExp(pattern, 'gm');
  } catch {
    return splitByLength(text);
  }

  const headings: { start: number; end: number; title: string }[] = [];
  for (const match of text.matchAll(chapterRegex)) {
    const title = match[0].trim();
    if (title) headings.push({ start: match.index, end: match.index + match[0].length, title });
  }

  if (headings.length < 2) return splitByLength(text);

  const chapters = headings.map((heading, index) => ({
    title: heading.title,
    text: text.slice(heading.end, headings[index + 1]?.start ?? text.length),
  }));
  const introduction = text.slice(0, headings[0].start);
  if (introduction.trim()) chapters.unshift({ title: 'Introduction', text: introduction });
  return chapters;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function chapterHtml(chapter: Chapter): string {
  const paragraphs = chapter.text.split('\n')
    .filter(line => line.trim())
    .map(line => `<p>${escapeHtml(line)}</p>`)
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>${escapeHtml(chapter.title)}</h1>${paragraphs}</body></html>`;
}

export async function createTxtBook(blob: Blob, title: string, chapterPattern: string) {
  const text = decode(await blob.arrayBuffer()).replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new Error('The text file is empty.');

  const chapters = splitChapters(text, chapterPattern);
  const sections = chapters.map((chapter, index) => {
    let url: string | undefined;
    return {
      id: `section-${index + 1}`,
      size: chapter.title.length + chapter.text.length,
      load: () => url ??= URL.createObjectURL(new Blob([chapterHtml(chapter)], { type: 'text/html' })),
      createDocument: () => new DOMParser().parseFromString(chapterHtml(chapter), 'text/html'),
      unload: () => {
        if (url) URL.revokeObjectURL(url);
        url = undefined;
      },
    };
  });
  const sectionIndices = new Map(sections.map((section, index) => [section.id, index]));
  const toc: TocItem[] = chapters.map((chapter, index) => ({
    label: chapter.title,
    href: sections[index].id,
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
