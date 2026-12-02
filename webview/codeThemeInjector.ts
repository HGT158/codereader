import type { DisplayMode, ReaderConfig, ViewTarget } from '../src/shared/types';

interface ThemedView extends HTMLElement {
  renderer: HTMLElement & {
    setStyles?(css: string): void;
    getContents?(): Array<{ doc?: Document | null }>;
  };
}

type ImageElement = HTMLElement | SVGElement;

const inlineThemeProperties = [
  'background', 'background-color', 'background-image', 'color',
  'font', 'font-family', 'font-size', 'line-height', 'text-shadow',
];

const modes: Record<DisplayMode, { prefix: string; gutter: string }> = {
  'code-comment': { prefix: 'counter(line) "  // "', gutter: '7ch' },
  'clean-mono': { prefix: 'counter(line)', gutter: '5ch' },
  'log-stream': { prefix: '"[INFO] " counter(line)', gutter: '11ch' },
};

function themeCss(config: ReaderConfig, target: ViewTarget, reflowable: boolean): string {
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const token = (name: string) => root.getPropertyValue(`--vscode-${name}`).trim()
    || body.getPropertyValue(`--vscode-${name}`).trim();
  const foreground = token('editor-foreground') || body.color;
  const background = (target === 'sidebar' ? token('sideBar-background') : '')
    || token('editor-background') || body.backgroundColor;
  const family = token('editor-font-family') || 'monospace';
  const lineNumber = token('editorLineNumber-foreground') || foreground;
  const comment = token('charts-green') || token('terminal-ansiGreen') || foreground;
  const keyword = token('symbolIcon-keywordForeground') || token('textLink-foreground') || foreground;
  const indent = token('editorIndentGuide-background1') || token('editorIndentGuide-background') || lineNumber;
  const link = token('textLink-foreground') || foreground;
  const { prefix, gutter } = modes[config.displayMode];
  const comments = config.displayMode === 'code-comment';
  const clean = config.displayMode === 'clean-mono';

  return `
    @layer codereader {
      html, body, body * {
        color: ${foreground} !important;
        background-color: transparent !important;
        background-image: none !important;
        font-family: ${family} !important;
        font-size: ${config.fontSize}px !important;
        line-height: ${config.lineHeight} !important;
        text-shadow: none !important;
      }
      html, body { background-color: ${background} !important; }
      body { counter-reset: line; overflow-wrap: anywhere !important; }
      ${reflowable ? `
        body p {
          position: relative !important;
          padding-inline-start: ${gutter} !important;
          text-indent: 0 !important;
          counter-increment: line;
          ${clean ? `border-inline-start: 1px solid ${indent} !important;` : ''}
        }
        body p::before {
          content: ${prefix} !important;
          position: absolute !important;
          inset-inline-start: 0.5ch !important;
          color: ${lineNumber} !important;
          white-space: pre !important;
          user-select: none;
        }
        ${comments ? `
          body p, body p * { color: ${comment} !important; }
          body :is(h1, h2, h3)::before { content: '// ===== ' !important; }
          body :is(h1, h2, h3)::after { content: ' =====' !important; }
        ` : ''}
        ${config.hideImages ? `
          body :is(img, svg) {
            opacity: 0.06 !important;
            max-height: 80px !important;
            transition: opacity 0.2s, max-height 0.2s !important;
          }
          body :is(img, svg):hover { opacity: 1 !important; max-height: 60vh !important; }
        ` : ''}
      ` : ''}
      body :is(h1, h2, h3), body :is(h1, h2, h3) * { color: ${keyword} !important; }
      body a, body a * { color: ${link} !important; }
    }
  `;
}

function removeInlineTheme(doc: Document): void {
  doc.querySelectorAll<HTMLElement | SVGElement>('[style]').forEach(element => {
    for (const property of inlineThemeProperties) {
      if (element.style?.getPropertyPriority(property) === 'important') element.style.removeProperty(property);
    }
  });
}

export class CodeThemeInjector {
  private readonly themeObserver: MutationObserver;
  private readonly imageObserver: MutationObserver;
  private readonly imageSizes = new Map<ImageElement, { value: string; priority: string }>();
  private readonly fixedStyles = new WeakMap<Document, HTMLStyleElement>();
  private chapter?: Document;
  private css = '';

  constructor(private readonly view: ThemedView, private readonly target: ViewTarget, private config: ReaderConfig) {
    this.themeObserver = new MutationObserver(() => this.apply());
    this.imageObserver = new MutationObserver(records => {
      for (const { target } of records) this.overrideImageLimit(target as ImageElement);
    });
    this.view.addEventListener('load', this.onLoad);
    const options = { attributes: true, attributeFilter: ['class', 'style'] };
    this.themeObserver.observe(document.documentElement, options);
    this.themeObserver.observe(document.body, options);
    this.apply();
  }

  update(config: ReaderConfig): void {
    const imagesChanged = this.config.hideImages !== config.hideImages;
    if (imagesChanged) {
      this.imageObserver.disconnect();
      for (const [image, { value, priority }] of this.imageSizes) image.style.setProperty('max-height', value, priority);
      this.imageSizes.clear();
    }
    this.config = config;
    this.apply();
    if (imagesChanged && config.hideImages && this.chapter) this.watchImages(this.chapter);
  }

  private apply(): void {
    const { renderer } = this.view;
    const css = themeCss(this.config, this.target, Boolean(renderer.setStyles));
    if (css !== this.css) {
      this.css = css;
      if (renderer.setStyles) renderer.setStyles(css);
      else {
        for (const { doc } of renderer.getContents?.() ?? []) {
          if (doc) this.applyFixedTheme(doc);
        }
      }
    }
    const width = `${this.config.maxWidth}px`;
    if (renderer.setStyles && renderer.getAttribute('max-inline-size') !== width) {
      renderer.setAttribute('max-inline-size', width);
    }
  }

  private applyFixedTheme(doc: Document): void {
    if (!doc.head) return;
    let style = this.fixedStyles.get(doc);
    if (!style) {
      style = doc.createElement('style');
      doc.head.append(style);
      this.fixedStyles.set(doc, style);
    }
    style.textContent = this.css;
  }

  private readonly onLoad = (event: Event): void => {
    const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
    removeInlineTheme(doc);
    if (!this.view.renderer.setStyles) {
      this.applyFixedTheme(doc);
      return;
    }

    this.imageObserver.disconnect();
    this.imageSizes.clear();
    this.chapter = doc;
    if (this.config.hideImages) this.watchImages(doc);
  };

  private watchImages(doc: Document): void {
    doc.querySelectorAll<ImageElement>('img, svg').forEach(image => {
      this.overrideImageLimit(image);
      this.imageObserver.observe(image, { attributes: true, attributeFilter: ['style'] });
    });
  }

  private overrideImageLimit(image: ImageElement): void {
    const value = image.style.getPropertyValue('max-height');
    if (!value) return;

    // Foliate sets this limit inline after the chapter's load event and on resize.
    this.imageSizes.set(image, { value, priority: image.style.getPropertyPriority('max-height') });
    image.style.removeProperty('max-height');
  }

  dispose(): void {
    this.themeObserver.disconnect();
    this.imageObserver.disconnect();
    this.imageSizes.clear();
    this.view.removeEventListener('load', this.onLoad);
  }
}
