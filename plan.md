# 项目开发指令：VS Code 代码风电子书阅读器插件（CodeReader）

你是一名资深 TypeScript 与 VS Code 插件开发工程师。请严格按照以下技术规格与分阶段计划，从零构建一个名为 **CodeReader** 的 VS Code 电子书阅读器插件。

## 1. 核心目标与产品形态

- **支持格式**：通过复用开源引擎 **`foliate-js`** 原生支持 `EPUB`、`MOBI`、`AZW3`、`FB2`、`CBZ`，并通过自定义适配器支持 `TXT`（自动兼容 UTF-8 / GBK / GB18030 中文编码）。
- **双阅读模式**：
  1. **侧边栏阅读**：在 Activity Bar 注册独立视图容器，包含「书架与目录 TreeView」和「侧边栏阅读器 WebviewView」。
  2. **独立标签页阅读**：支持将当前书籍在编辑器区域以独立 `WebviewPanel` 标签页打开，与侧边栏进度实时双向同步。
- **VS Code 代码风格伪装**：
  - 完全复用 VS Code 原生主题 CSS 变量（暗色/亮色/第三方主题自动无缝切换）。
  - 提供三种渲染风格：`code-comment`（代码注释风，带行号与 `//` 伪注释）、`clean-mono`（极简等宽代码风）、`log-stream`（终端日志流风）。
  - 支持伪装标签页标题（如显示为 `runtime_cache.ts`）、伪装状态栏进度（如 `Ln 142, 34.2%`）以及一键**老板键**（`Alt+Q` 切换为逼真的 TypeScript 代码遮罩）。

---

## 2. 技术栈与硬性约束（必须遵守）

1. **语言与构建**：TypeScript（`strict: true`）+ `esbuild` 双入口打包（`dist/extension.js` 为 Node/CJS，`dist/webview.js` 为 Browser/ESM）。
2. **禁止重型前端框架**：Webview 层仅使用 Vanilla TypeScript + 原生 DOM/CSS，禁止引入 React / Vue / Tailwind。
3. **禁止手写 EPUB/MOBI 解析器**：所有非 TXT 格式必须完全交由 `foliate-js` 解析和渲染。
4. **`foliate-js` 静态部署策略**：
   - 将 `https://github.com/johnfactotum/foliate-js` 的核心源码（含其内部 `vendor/` 目录，如 `zip.js`、`fflate.js` 等）引入本地 `vendor/foliate-js/` 目录。
   - 由于 `foliate-js` 内部依赖原生 ES Module 动态 `import()`，**不要**尝试用 esbuild 将其打成单文件；构建脚本应在打包时将 `vendor/foliate-js/` 原样拷贝至 `dist/foliate-js/`，Webview 中通过 `<script type="module">` 加载。
5. **零内存拷贝文件读取**：
   - 严禁在 Extension Host 将整本电子书转成 Base64 通过 `postMessage` 发送。
   - 必须动态将书架中书籍所在的父目录加入 Webview 的 `localResourceRoots`（每次导入新路径书籍时更新 `webview.options`），通过 `webview.asWebviewUri(vscode.Uri.file(filePath))` 传入 Webview，在 Webview 内用 `fetch(uri)` 获取 `Blob`，构造 `new File([blob], fileName)` 喂给 `foliate-view.open()`（`.txt` 则传入自定义 Book 对象）。
6. **严禁硬编码颜色**：Webview 外壳与注入样式必须动态读取 `var(--vscode-*)` 变量。
7. **分阶段交付**：每完成一个 Phase，先执行构建与自检，汇报改动文件清单与验证结果，**停下来等待我确认后**再进入下一个 Phase。

---

## 3. 目录结构规划

```text
vscode-code-reader/
├── package.json
├── tsconfig.json
├── esbuild.js                        # 打包 extension.ts、webview/index.ts，并复制 vendor/foliate-js -> dist/foliate-js
├── .vscodeignore
├── vendor/
│   └── foliate-js/                   # johnfactotum/foliate-js 源码
├── src/
│   ├── extension.ts                  # 插件激活、命令/视图/状态栏/快捷键注册
│   ├── shared/
│   │   ├── types.ts                  # BookMeta, TocItem, ReaderConfig 等数据结构
│   │   └── protocol.ts               # Host <-> Webview 强类型消息协议
│   ├── core/
│   │   └── bookManager.ts            # 书架增删查改、globalState 持久化、本地目录权限汇总
│   ├── providers/
│   │   ├── bookshelfTreeProvider.ts  # 原生侧边栏 TreeView（书架 + 展开章节目录）
│   │   ├── readerViewManager.ts      # 统一调度 Sidebar WebviewView 与 Editor Tab WebviewPanel，处理双向进度同步
│   │   └── webviewHtmlBuilder.ts     # 生成带正确 CSP 与 nonce 的 HTML
│   └── utils/
│       └── statusBar.ts              # 底部状态栏代码风进度条
└── webview/
    ├── index.ts                      # 初始化 <foliate-view>，消息收发、快捷键、老板键遮罩
    ├── txtBookAdapter.ts             # 实现 foliate-js Book 接口，支持编码探测与分章
    ├── codeThemeInjector.ts          # 抓取 VS Code CSS 变量，通过 setStyles() 注入代码伪装样式
    ├── bossOverlay.ts                # 老板键内置的逼真 TypeScript 源码遮罩组件
    └── styles/
        └── host.css                  # Webview 容器基础样式（无滚动条违和感、遮罩样式）
```

---

## 4. `package.json` 贡献点（Contributes）规格

- **Views Container (`activitybar`)**：
  - `id`: `codeReaderContainer`
  - `title`: `Code Scratchpad`（低存在感默认名）
  - `icon`: `$(file-code)`（或极简 SVG 图标）
- **Views (`codeReaderContainer`)**：
  1. `codeReader.bookshelf`（类型默认 `tree`，名称 `WORKSPACE FILES` 或 `Library`）
  2. `codeReader.sidebarReader`（`type: "webview"`，名称 `PREVIEW` 或 `Reader`）
- **Commands**：
  - `codeReader.importBook`（导入本地书籍：过滤 `.txt`, `.epub`, `.mobi`, `.azw3`, `.fb2`, `.cbz`）
  - `codeReader.openInSidebar`（在侧边栏打开）
  - `codeReader.openInTab`（在独立标签页打开）
  - `codeReader.removeBook`（从书架移除）
  - `codeReader.jumpToChapter`（弹出 QuickPick 搜索并跳转章节）
  - `codeReader.switchDisplayMode`（切换代码注释风 / 极简代码风 / 日志流风）
  - `codeReader.toggleBossMode`（老板键，绑定默认快捷键 `alt+q`）
- **Configuration (`codeReader.*`)**：
  - `codeReader.displayMode`: `'code-comment' | 'clean-mono' | 'log-stream'`，默认 `'code-comment'`
  - `codeReader.fontSize`: `number`，默认 `14`
  - `codeReader.lineHeight`: `number`，默认 `1.7`
  - `codeReader.maxWidth`: `number`（正文最大像素宽度，模拟代码 80/100 列标尺），默认 `760`
  - `codeReader.hideImages`: `boolean`（隐藏或极低透明度淡化插图，鼠标悬浮显示），默认 `true`
  - `codeReader.tabFlow`: `'scrolled' | 'paginated'`（标签页滚动或分页模式），默认 `'scrolled'`
  - `codeReader.disguiseTabTitle`: `string`（标签页伪装文件名，为空则显示真实书名），默认 `'runtime_cache.ts'`
  - `codeReader.txtChapterRegex`: `string`（TXT 自定义分章正则），默认 `^\\s*(第[零一二三四五六七八九十百千万0-9]+[章回节卷部集].*|Chapter\\s+\\d+.*)$`

---

## 5. 共享类型与通信协议（`src/shared/`）

请在 `src/shared/types.ts` 与 `src/shared/protocol.ts` 中严格落地以下契约（可按需补充字段，不可破坏结构）：

```typescript
// src/shared/types.ts
export type DisplayMode = 'code-comment' | 'clean-mono' | 'log-stream';
export type ViewTarget = 'sidebar' | 'tab';

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

export interface BookMeta {
  id: string;                // 基于 filePath 的稳定 hash
  title: string;
  filePath: string;
  ext: string;               // '.txt' | '.epub' | '.mobi' ...
  lastLocation?: string;     // foliate-js 的 CFI 或 section href
  progress: number;          // 0 ~ 1
  toc?: TocItem[];           // 缓存目录供侧边栏 TreeView 与 QuickPick 使用
  lastReadAt: number;
}

export interface ReaderConfig {
  displayMode: DisplayMode;
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  hideImages: boolean;
  tabFlow: 'scrolled' | 'paginated';
  disguiseTabTitle: string;
  txtChapterRegex: string;
}

// src/shared/protocol.ts
export type HostToWebviewMessage =
  | { type: 'OPEN_BOOK'; payload: { book: BookMeta; fileUri: string; config: ReaderConfig; target: ViewTarget } }
  | { type: 'SYNC_LOCATION'; payload: { bookId: string; location: string } }
  | { type: 'GO_TO_HREF'; payload: { href: string } }
  | { type: 'UPDATE_CONFIG'; payload: ReaderConfig }
  | { type: 'SET_BOSS_MODE'; payload: { active: boolean } }
  | { type: 'SHOW_EMPTY'; payload: { message: string } };

export type WebviewToHostMessage =
  | { type: 'READY'; payload: { target: ViewTarget } }
  | { type: 'BOOK_LOADED'; payload: { bookId: string; title?: string; toc: TocItem[] } }
  | { type: 'RELOCATE'; payload: { bookId: string; location: string; progress: number; chapterLabel?: string; source: ViewTarget } }
  | { type: 'REQUEST_OPEN_TAB'; payload: { bookId: string } }
  | { type: 'REQUEST_TOC_PICKER' }
  | { type: 'ERROR'; payload: { message: string } };
```

---

## 6. 核心模块实现细节要求

### 6.1 CSP 安全策略（`webviewHtmlBuilder.ts`）

`foliate-js` 依赖 Blob URL 加载章节 iframe 与内嵌图片，CSP 必须包含：

```text
default-src 'none';
frame-src blob: ${webview.cspSource};
img-src blob: data: ${webview.cspSource};
connect-src ${webview.cspSource} blob:;
script-src 'nonce-${nonce}' ${webview.cspSource};
style-src 'unsafe-inline' ${webview.cspSource};
font-src ${webview.cspSource} blob: data:;
```

### 6.2 TXT 适配器（`webview/txtBookAdapter.ts`）

实现 `foliate-js` 标准 `Book` 接口，使 TXT 复用完整阅读管线：

1. **零依赖编码探测**：读取 `ArrayBuffer` 后，优先用 `new TextDecoder('utf-8', { fatal: true }).decode(buf)`；若抛异常则回退 `new TextDecoder('gb18030').decode(buf)`。
2. **智能分章**：按配置的 `txtChapterRegex`（多行模式 `gm`）切分章节；若全书匹配少于 2 章，则每 4000 字符在换行符处自动切片为 `Section 1`, `Section 2`...
3. **按需生成 Blob HTML**：
   - 每个 `section` 提供 `id`、`load()`、`createDocument()`、`size`。
   - `load()` 将章节段落转义 HTML 特殊字符后包入极简 `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><h1>标题</h1><p>段落...</p></body></html>`，转为 `Blob URL` 返回并缓存。
   - 实现 `resolveHref(href)` 与 `destroy()`（释放所有创建的 Blob URL 防止内存泄漏）。
   - 提供 `toc` 数组与 `metadata: { title }`。

### 6.3 代码风样式注入器（`webview/codeThemeInjector.ts`）

由于 `foliate-js` 内容运行在隔离 iframe 中，无法直接访问外层 `--vscode-*` 变量：

1. **提取真实色值**：从外层 `getComputedStyle(document.documentElement)` 读取：
   - `--vscode-editor-background` / `--vscode-sideBar-background`（侧边栏模式取后者，标签页取前者）
   - `--vscode-editor-foreground`
   - `--vscode-editor-font-family`
   - `--vscode-editorLineNumber-foreground`
   - `--vscode-charts-green`（注释色，fallback `#6a9955`）
   - `--vscode-symbolIcon-keywordForeground`（标题关键字色，fallback `#569cd6`）
   - `--vscode-editorIndentGuide-background1`（参考线色）
2. **动态跟随主题**：用 `MutationObserver` 监听外层 `document.body` 的 `class` 与 `style` 变化，主题切换时自动重新提取色值并调用 `view.renderer.setStyles(css)`。
3. **三种伪装样式模板**（使用 `!important` 覆盖电子书原有排版）：
   - **`code-comment`**：
     - 等宽字体、背景前景与编辑器完全一致。
     - 通过 CSS `counter-reset: line` 与 `p::before { counter-increment: line; content: counter(line) "  // "; color: <lineNumColor>; ... }` 在每段前渲染行号槽与 `// ` 注释符号。
     - `h1, h2, h3` 渲染为 `// ===== ` + 标题 + ` =====`，颜色取关键字色。
   - **`clean-mono`**：保留等宽字体与左侧纯行号竖线（`border-left` 参考线），不显示 `// `。
   - **`log-stream`**：每段左侧渲染淡色伪日志前缀（如 `[INFO]` + 行号），极适合窄侧边栏阅读。
   - **插图隐蔽处理**：当 `hideImages: true` 时，`img, svg { opacity: 0.06 !important; max-height: 80px !important; transition: all 0.2s; } img:hover { opacity: 1 !important; max-height: 60vh !important; }`。

### 6.4 双端同步与防循环机制（`src/providers/readerViewManager.ts`）

- 侧边栏 `WebviewView` 必须配置 `webviewOptions: { retainContextWhenHidden: true }`，避免切换其他侧边栏面板时丢失阅读状态。
- 当 `sidebar` 上报 `RELOCATE`（防抖 300ms）：
  1. 更新 `BookManager` 中的 `lastLocation` 和 `progress` 并持久化至 `globalState`。
  2. 更新底部状态栏文字。
  3. 若 `tab` 视图已打开且正在阅读同一本书（`bookId` 相同），向 `tab` 发送 `SYNC_LOCATION`（注意 `tab` 收到 `SYNC_LOCATION` 后静默跳转，不触发反向广播，防止死循环）。反之亦然。

### 6.5 快捷键穿透与老板键

- 在 `<foliate-view>` 触发 `load` 事件（`({ detail: { doc } }) => ...`）时，必须将 `keydown` 监听器同时绑定到章节内部 `doc` 上，支持：
  - `j` / `ArrowDown`：向下滚动；`k` / `ArrowUp`：向上滚动
  - `Space` / `PageDown`：向下翻页；`Shift+Space` / `PageUp`：向上翻页
  - `[` / `ArrowLeft`：上一章/上一页；`]` / `ArrowRight`：下一章/下一页
  - `Alt+Q`：触发老板键（防止焦点在 iframe 内时 VS Code 全局快捷键捕获不到，同时由 Webview 兜底通知 Host 广播 `SET_BOSS_MODE`）。
- 老板键激活时：覆盖一个全屏绝对定位层，渲染带语法高亮配色的真实感 TypeScript 工具代码（如 `LRUCache` 或 `EventEmitter` 实现），并隐藏底部状态栏阅读进度；再次触发瞬间恢复。

---

## 7. 分阶段开发与验收计划

### Phase 1：项目初始化、构建链路与 `foliate-js` 最小跑通

- **任务**：
  1. 初始化 `package.json`、`tsconfig.json`、`esbuild.js` 及完整目录骨架。
  2. 拉取/引入 `johnfactotum/foliate-js` 至 `vendor/foliate-js/`，配置 `esbuild.js` 自动将其复制到 `dist/foliate-js/`。
  3. 编写 `src/shared/types.ts`、`src/shared/protocol.ts`、`src/core/bookManager.ts`、`src/providers/webviewHtmlBuilder.ts`。
  4. 注册侧边栏容器、基础书架 TreeView（支持导入按钮）和侧边栏 `WebviewView`，实现通过 `asWebviewUri` 加载本地 `.epub` 并在 `<foliate-view>` 中显示。
- **验收标准**：`npm run build` 零报错；F5 启动调试窗口，能导入并打开一本 `.epub` 正常滚动阅读，DevTools 控制台无 CSP 或模块加载错误。

### Phase 2：TXT 适配器、目录联动与双端（侧边栏/标签页）同步

- **任务**：
  1. 实现 `webview/txtBookAdapter.ts`（UTF-8/GB18030 自动识别 + 正则分章 + 4000字自动切片 + Blob URL 清理）。
  2. 完善 `BookshelfTreeProvider`：一级节点显示书名与进度百分比，展开二级节点显示 `BOOK_LOADED` 回传的章节目录，点击章节直接跳转到对应 `href`；添加右键菜单（在侧边栏打开 / 在标签页打开 / 移除书籍）。
  3. 实现 `ReaderViewManager`：支持编辑器独立标签页 `WebviewPanel`（含伪装标题配置），实现侧边栏与标签页阅读进度双向同步，以及重启 VS Code 后自动从 `lastLocation`（CFI）恢复。
  4. 实现 `codeReader.jumpToChapter` 章节搜索 QuickPick。
- **验收标准**：本地 UTF-8 / GBK 中文 TXT 与 EPUB 均可在侧边栏和独立标签页流畅打开；两处翻页进度同步；关闭重启后精确回到上次位置。

### Phase 3：“像读代码一样”的主题伪装引擎与状态栏

- **任务**：
  1. 实现 `webview/codeThemeInjector.ts`，完成 `code-comment`、`clean-mono`、`log-stream` 三种样式模板与 `hideImages` 隐蔽模式。
  2. 实现 `MutationObserver` 主题热跟随，以及 `vscode.workspace.onDidChangeConfiguration` 配置热更新（改字号、行高、宽度、伪装模式、标签页标题立即生效）。
  3. 实现 `src/utils/statusBar.ts`：右下角显示类似 `Ln 142, 34.2%` 的极简进度，点击呼出章节 QuickPick。
- **验收标准**：切换 VS Code 暗色/亮色/第三方主题时，阅读区配色与旁边编辑器完全融合，无残留电子书自带背景色或字体。

### Phase 4：键盘导航、老板键、边界容错与 VSIX 打包

- **任务**：
  1. 实现穿透 iframe 的键盘操作（`j`/`k`/`Space`/`[`/`]`/`Alt+Q`）。
  2. 实现 `webview/bossOverlay.ts` 逼真 TypeScript 代码遮罩及全窗口同步的老板键开关。
  3. 补齐边界异常处理：本地原书文件被删除/移动时友好提示；Webview 销毁时调用 `view.close()` 清理资源；清理所有 `Disposable`。
  4. 完善 `.vscodeignore` 与简明 `README.md`，测试 `npx @vscode/vsce package` 成功生成 `.vsix`。
- **验收标准**：编译、Lint 零错误；老板键在焦点位于正文 iframe 内外均可秒切秒回；生成的 `.vsix` 可正常安装使用。

---

## 8. 启动指令

请先检查当前工作区环境（Node 版本、是否已有文件），然后**立即开始执行 Phase 1**。完成 Phase 1 并验证 `npm run build` 通过后，停止并向我汇报：

1. 已创建/修改的文件列表
2. `foliate-js` 的引入方式与验证情况
3. 如何按 F5 验证 Phase 1 的具体步骤
