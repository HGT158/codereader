/**
 * 轻量级容错 HTML 解析器与 CSS 选择器引擎。
 * 专为小说站点 HTML 抓取设计，零外部依赖，兼容常见不规范标签与实体编码。
 */

export interface TextNode {
  type: 'text';
  value: string;
  parent?: ElementNode;
}

export interface ElementNode {
  type: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: DomNode[];
  parent?: ElementNode;
}

export type DomNode = ElementNode | TextNode;

const voidTags = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const rawTextTags = new Set(['script', 'style', 'noscript', 'textarea', 'title']);

/** 同类不可嵌套的自关闭标签（如 <dd>、<dt>、<li>、<p>） */
const autoCloseSameTag = new Set(['p', 'li', 'dd', 'dt', 'option', 'tr', 'td', 'th']);

/** 遇到这些块级标签时自动闭合未关闭的 <p> */
const blockTagsClosingP = new Set([
  'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dd', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre',
  'section', 'table', 'ul',
]);

const blockTextTags = new Set([
  'p', 'div', 'section', 'article', 'blockquote', 'li', 'dd', 'dt',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'header', 'footer', 'main', 'pre', 'hr',
]);

const ignoredTextTags = new Set(['script', 'style', 'noscript', 'template', 'svg']);

const namedEntities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: '　',
  thinsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  bull: '•',
  laquo: '«',
  raquo: '»',
  times: '×',
  divide: '÷',
};

/** 解码 HTML 命名实体与数字实体（兼容部分老站漏写分号的 &nbsp 缩进） */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);|&(nbsp|ensp|emsp)(?![a-zA-Z0-9_;])/gi,
    (full, body: string | undefined, bareSpace: string | undefined) => {
      if (bareSpace) {
        return namedEntities[bareSpace.toLowerCase()] ?? full;
      }
      if (!body) return full;
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const code = Number.parseInt(body.slice(2), 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
      }
      if (body.startsWith('#')) {
        const code = Number.parseInt(body.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
      }
      return namedEntities[body.toLowerCase()] ?? full;
    },
  );
}

function parseAttributes(raw: string): { attrs: Record<string, string>; selfClosing: boolean } {
  const attrs: Record<string, string> = {};
  let i = 0;
  const len = raw.length;
  let selfClosing = false;

  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i++;
    if (i >= len) break;
    if (raw[i] === '/') {
      selfClosing = true;
      i++;
      continue;
    }

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(raw[i])) i++;
    const name = raw.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(raw[i])) i++;
    let value = '';
    if (raw[i] === '=') {
      i++;
      while (i < len && /\s/.test(raw[i])) i++;
      if (raw[i] === '"' || raw[i] === "'") {
        const quote = raw[i++];
        const valStart = i;
        while (i < len && raw[i] !== quote) i++;
        value = decodeHtmlEntities(raw.slice(valStart, i));
        if (i < len && raw[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(raw[i])) i++;
        let token = raw.slice(valStart, i);
        if (token.endsWith('/')) {
          selfClosing = true;
          token = token.slice(0, -1);
        }
        value = decodeHtmlEntities(token);
      }
    }
    attrs[name] = value;
  }

  return { attrs, selfClosing };
}

/** 将 HTML 字符串解析为容错 DOM 树 */
export function parseHtml(html: string): ElementNode {
  const root: ElementNode = { type: 'element', tag: '#document', attrs: {}, children: [] };
  const stack: ElementNode[] = [root];
  const len = html.length;
  let pos = 0;

  const appendText = (rawText: string) => {
    if (!rawText) return;
    const parent = stack[stack.length - 1];
    parent.children.push({ type: 'text', value: decodeHtmlEntities(rawText), parent });
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) {
      appendText(html.slice(pos));
      break;
    }
    if (lt > pos) {
      appendText(html.slice(pos, lt));
    }

    // 注释 <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      pos = end === -1 ? len : end + 3;
      continue;
    }

    // DOCTYPE 或声明 <! ... > / <? ... >
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = html.indexOf('>', lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    // 闭合标签 </tag>
    if (html[lt + 1] === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeTag = html.slice(lt + 2, gt).trim().toLowerCase();
      for (let idx = stack.length - 1; idx >= 1; idx--) {
        if (stack[idx].tag === closeTag) {
          stack.length = idx;
          break;
        }
      }
      pos = gt + 1;
      continue;
    }

    // 开始标签 <tag ...>
    const tagMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt));
    if (!tagMatch) {
      appendText('<');
      pos = lt + 1;
      continue;
    }

    const tag = tagMatch[1].toLowerCase();
    let i = lt + tagMatch[0].length;
    let quote: string | undefined;
    while (i < len) {
      const ch = html[i];
      if (quote) {
        if (ch === quote) quote = undefined;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      i++;
    }
    if (i >= len) {
      appendText(html.slice(lt));
      break;
    }

    const rawAttrs = html.slice(lt + tagMatch[0].length, i);
    const { attrs, selfClosing } = parseAttributes(rawAttrs);
    pos = i + 1;

    // 容错自动闭合
    const current = stack[stack.length - 1];
    if (current.tag === 'p' && blockTagsClosingP.has(tag)) {
      stack.pop();
    } else if (autoCloseSameTag.has(tag) && current.tag === tag) {
      stack.pop();
    } else if ((tag === 'dd' || tag === 'dt') && (current.tag === 'dd' || current.tag === 'dt')) {
      stack.pop();
    } else if (tag === 'a' && current.tag === 'a') {
      stack.pop();
    }

    const parent = stack[stack.length - 1];
    const element: ElementNode = { type: 'element', tag, attrs, children: [], parent };
    parent.children.push(element);

    if (rawTextTags.has(tag) && !selfClosing) {
      const closeRegex = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(pos);
      const closeMatch = closeRegex.exec(rest);
      const rawContent = closeMatch ? rest.slice(0, closeMatch.index) : rest;
      if (rawContent) {
        const value = tag === 'title' || tag === 'textarea' ? decodeHtmlEntities(rawContent) : rawContent;
        element.children.push({ type: 'text', value, parent: element });
      }
      pos = closeMatch ? pos + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (!selfClosing && !voidTags.has(tag)) {
      stack.push(element);
    }
  }

  return root;
}

/** 递归遍历所有子元素（前序遍历） */
export function walkElements(root: ElementNode, visitor: (el: ElementNode) => void | boolean): void {
  for (const child of root.children) {
    if (child.type !== 'element') continue;
    if (visitor(child) === false) continue;
    walkElements(child, visitor);
  }
}

/** 获取元素纯文本（忽略 script/style） */
export function getTextContent(node: DomNode): string {
  if (node.type === 'text') return node.value;
  if (ignoredTextTags.has(node.tag)) return '';
  let result = '';
  for (const child of node.children) {
    result += getTextContent(child);
  }
  return result;
}

/** 提取适合阅读的分段文本（保留 <br> 与块级标签边界） */
export function extractStructuredText(node: ElementNode): string {
  const chunks: string[] = [];

  const visit = (current: DomNode) => {
    if (current.type === 'text') {
      chunks.push(current.value);
      return;
    }
    if (ignoredTextTags.has(current.tag)) return;
    if (current.tag === 'br') {
      chunks.push('\n');
      return;
    }
    const isBlock = blockTextTags.has(current.tag);
    if (isBlock) chunks.push('\n');
    for (const child of current.children) visit(child);
    if (isBlock) chunks.push('\n');
  };

  visit(node);
  return chunks.join('');
}

/** 从 DOM 树中移除指定节点 */
export function removeNode(node: ElementNode): void {
  const parent = node.parent;
  if (!parent) return;
  const idx = parent.children.indexOf(node);
  if (idx !== -1) parent.children.splice(idx, 1);
  node.parent = undefined;
}

interface AttrCondition {
  name: string;
  operator?: '=' | '*=' | '^=' | '$=';
  value?: string;
}

interface PseudoCondition {
  kind: 'first-child' | 'last-child' | 'nth-child' | 'not';
  index?: number;
  parity?: 'odd' | 'even';
  negated?: SimpleSelector;
}

interface SimpleSelector {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: AttrCondition[];
  pseudos: PseudoCondition[];
}

interface SelectorPart {
  simple: SimpleSelector;
  combinator?: ' ' | '>';
}

function parseSimpleSelector(raw: string): SimpleSelector | undefined {
  const simple: SimpleSelector = { classes: [], attrs: [], pseudos: [] };
  let i = 0;
  const len = raw.length;
  let hasConstraint = false;

  while (i < len) {
    const ch = raw[i];
    if (ch === '#') {
      i++;
      const start = i;
      while (i < len && !/[#.[:\s]/.test(raw[i])) i++;
      const id = raw.slice(start, i);
      if (!id) return undefined;
      simple.id = id;
      hasConstraint = true;
    } else if (ch === '.') {
      i++;
      const start = i;
      while (i < len && !/[#.[:\s]/.test(raw[i])) i++;
      const cls = raw.slice(start, i);
      if (!cls) return undefined;
      simple.classes.push(cls);
      hasConstraint = true;
    } else if (ch === '[') {
      const end = raw.indexOf(']', i + 1);
      if (end === -1) return undefined;
      const body = raw.slice(i + 1, end).trim();
      const match = /^([a-zA-Z0-9_:-]+)\s*(?:([*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(body);
      if (!match) return undefined;
      simple.attrs.push({
        name: match[1].toLowerCase(),
        operator: match[2] as AttrCondition['operator'],
        value: match[3] ?? match[4] ?? match[5],
      });
      hasConstraint = true;
      i = end + 1;
    } else if (ch === ':') {
      i++;
      const start = i;
      while (i < len && !/[#.[(:]/.test(raw[i])) i++;
      const name = raw.slice(start, i).toLowerCase();
      if (!name) return undefined;
      let arg: string | undefined;
      if (raw[i] === '(') {
        let depth = 1;
        let cursor = i + 1;
        while (cursor < len && depth > 0) {
          if (raw[cursor] === '(') depth++;
          else if (raw[cursor] === ')') depth--;
          cursor++;
        }
        if (depth !== 0) return undefined;
        arg = raw.slice(i + 1, cursor - 1).trim();
        i = cursor;
      }
      if (name === 'first-child' && arg === undefined) {
        simple.pseudos.push({ kind: 'first-child' });
      } else if (name === 'last-child' && arg === undefined) {
        simple.pseudos.push({ kind: 'last-child' });
      } else if (name === 'nth-child' && arg) {
        const lowerArg = arg.toLowerCase();
        if (/^\d+$/.test(lowerArg)) {
          simple.pseudos.push({ kind: 'nth-child', index: Number.parseInt(lowerArg, 10) });
        } else if (lowerArg === 'odd' || lowerArg === 'even') {
          simple.pseudos.push({ kind: 'nth-child', parity: lowerArg });
        } else {
          return undefined;
        }
      } else if (name === 'not' && arg) {
        const negated = parseSimpleSelector(arg);
        if (!negated) return undefined;
        simple.pseudos.push({ kind: 'not', negated });
      } else {
        // 对未实现的伪类选择器安全拒绝匹配，避免静默忽略后误中全量标签
        return undefined;
      }
      hasConstraint = true;
    } else if (ch === '*') {
      simple.tag = '*';
      hasConstraint = true;
      i++;
    } else if (ch === '+' || ch === '~') {
      return undefined;
    } else {
      const start = i;
      while (i < len && !/[#.[:\s+~]/.test(raw[i])) i++;
      const tag = raw.slice(start, i).toLowerCase();
      if (!tag) return undefined;
      simple.tag = tag;
      hasConstraint = true;
    }
  }

  return hasConstraint ? simple : undefined;
}

function tokenizeComplexSelector(selector: string): SelectorPart[] | undefined {
  const parts: SelectorPart[] = [];
  let i = 0;
  const len = selector.length;
  let pendingCombinator: ' ' | '>' | undefined;

  while (i < len) {
    while (i < len && /\s/.test(selector[i])) {
      if (parts.length > 0 && pendingCombinator !== '>') pendingCombinator = ' ';
      i++;
    }
    if (i >= len) break;

    if (selector[i] === '>') {
      pendingCombinator = '>';
      i++;
      continue;
    }
    if (selector[i] === '+' || selector[i] === '~') {
      return undefined;
    }

    // 读取单个复合选择器 token（注意跳过 [...] 和 (...) 中的空格）
    const start = i;
    let bracketDepth = 0;
    let parenDepth = 0;
    let quote: string | undefined;
    while (i < len) {
      const ch = selector[i];
      if (quote) {
        if (ch === quote) quote = undefined;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (bracketDepth === 0 && parenDepth === 0 && (/\s/.test(ch) || ch === '>')) {
        break;
      }
      i++;
    }

    const token = selector.slice(start, i);
    const simple = parseSimpleSelector(token);
    if (!simple) return undefined;
    parts.push({ simple, combinator: parts.length > 0 ? (pendingCombinator ?? ' ') : undefined });
    pendingCombinator = undefined;
  }

  return parts.length > 0 ? parts : undefined;
}

function splitSelectorGroup(selector: string): string[] {
  const groups: string[] = [];
  let start = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: string | undefined;

  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      bracketDepth++;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
      const part = selector.slice(start, i).trim();
      if (part) groups.push(part);
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) groups.push(tail);
  return groups;
}

function matchesSimple(el: ElementNode, simple: SimpleSelector): boolean {
  if (simple.tag && simple.tag !== '*' && el.tag !== simple.tag) return false;
  if (simple.id && el.attrs.id !== simple.id) return false;

  if (simple.classes.length > 0) {
    const classList = (el.attrs.class ?? '').trim().split(/\s+/).filter(Boolean);
    for (const cls of simple.classes) {
      if (!classList.includes(cls)) return false;
    }
  }

  for (const attr of simple.attrs) {
    if (!(attr.name in el.attrs)) return false;
    if (!attr.operator) continue;
    const actual = el.attrs[attr.name] ?? '';
    const expected = attr.value ?? '';
    if (attr.operator === '=' && actual !== expected) return false;
    if (attr.operator === '*=' && !actual.includes(expected)) return false;
    if (attr.operator === '^=' && !actual.startsWith(expected)) return false;
    if (attr.operator === '$=' && !actual.endsWith(expected)) return false;
  }

  if (simple.pseudos.length > 0) {
    let siblings: ElementNode[] | undefined;
    let idx = -2;
    const ensureIndex = (): number => {
      if (idx === -2) {
        siblings = (el.parent?.children ?? []).filter((child): child is ElementNode => child.type === 'element');
        idx = siblings.indexOf(el);
      }
      return idx;
    };

    for (const pseudo of simple.pseudos) {
      if (pseudo.kind === 'not') {
        if (pseudo.negated && matchesSimple(el, pseudo.negated)) return false;
        continue;
      }
      const pos = ensureIndex();
      if (pos === -1 || !siblings) return false;
      if (pseudo.kind === 'first-child' && pos !== 0) return false;
      if (pseudo.kind === 'last-child' && pos !== siblings.length - 1) return false;
      if (pseudo.kind === 'nth-child') {
        const oneBased = pos + 1;
        if (pseudo.index !== undefined && oneBased !== pseudo.index) return false;
        if (pseudo.parity === 'odd' && oneBased % 2 !== 1) return false;
        if (pseudo.parity === 'even' && oneBased % 2 !== 0) return false;
      }
    }
  }

  return true;
}

function matchesParts(el: ElementNode, parts: SelectorPart[], scopeRoot: ElementNode): boolean {
  const last = parts[parts.length - 1];
  if (!matchesSimple(el, last.simple)) return false;
  if (parts.length === 1) return true;

  const matchAt = (current: ElementNode, partIndex: number): boolean => {
    if (partIndex === 0) return true;
    const combinator = parts[partIndex].combinator;
    const targetSimple = parts[partIndex - 1].simple;

    if (combinator === '>') {
      const parent = current.parent;
      if (!parent || parent === scopeRoot || parent.tag === '#document') return false;
      return matchesSimple(parent, targetSimple) && matchAt(parent, partIndex - 1);
    }

    let ancestor = current.parent;
    while (ancestor && ancestor !== scopeRoot && ancestor.tag !== '#document') {
      if (matchesSimple(ancestor, targetSimple) && matchAt(ancestor, partIndex - 1)) return true;
      ancestor = ancestor.parent;
    }
    return false;
  };

  return matchAt(el, parts.length - 1);
}

/** 在指定根节点下按 CSS 选择器查询全部匹配元素 */
export function querySelectorAll(root: ElementNode, selector: string): ElementNode[] {
  const trimmed = selector.trim();
  if (!trimmed) return [];

  const chains = splitSelectorGroup(trimmed)
    .map(tokenizeComplexSelector)
    .filter((chain): chain is SelectorPart[] => Boolean(chain));
  if (chains.length === 0) return [];

  const matched: ElementNode[] = [];
  walkElements(root, el => {
    for (const chain of chains) {
      if (matchesParts(el, chain, root)) {
        matched.push(el);
        break;
      }
    }
  });
  return matched;
}

/** 查询第一个匹配元素 */
export function querySelector(root: ElementNode, selector: string): ElementNode | undefined {
  return querySelectorAll(root, selector)[0];
}
