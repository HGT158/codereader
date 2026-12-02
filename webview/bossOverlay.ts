const cacheExample = `export class LRUCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError('Capacity must be positive.');
    }
  }

  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;

    // Refresh the insertion order on a cache hit.
    const value = this.entries.get(key)!;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);

    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}`;

const tokens = /\/\/.*|'[^']*'|\b(?:export|class|private|readonly|constructor|new|if|throw|return|const|void|undefined)\b|\b(?:LRUCache|Map|RangeError|Number)\b/g;

function highlightedLine(line: string): DocumentFragment {
  const content = document.createDocumentFragment();
  let end = 0;
  for (const match of line.matchAll(tokens)) {
    const token = match[0];
    content.append(line.slice(end, match.index));
    const span = document.createElement('span');
    span.className = token.startsWith('//') ? 'boss-comment'
      : token.startsWith("'") ? 'boss-string'
        : /^[A-Z]/.test(token) ? 'boss-type' : 'boss-keyword';
    span.textContent = token;
    content.append(span);
    end = match.index + token.length;
  }
  content.append(line.slice(end));
  return content;
}

export function createBossOverlay(): HTMLElement {
  const overlay = document.createElement('section');
  overlay.className = 'boss-overlay';
  overlay.setAttribute('aria-label', 'TypeScript source');
  overlay.tabIndex = -1;
  overlay.hidden = true;

  const pre = document.createElement('pre');
  const code = document.createElement('code');
  cacheExample.split('\n').forEach((line, index) => {
    const row = document.createElement('span');
    const gutter = document.createElement('span');
    gutter.className = 'boss-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    gutter.textContent = String(index + 1);
    row.append(gutter, highlightedLine(line), '\n');
    code.append(row);
  });
  pre.append(code);
  overlay.append(pre);
  document.body.append(overlay);
  return overlay;
}
