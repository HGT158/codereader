import type { ReaderLanguage } from './types';

const en = {
  library: 'Library',
  reader: 'Reader',
  importBook: 'Import Book',
  ebookFilter: 'Ebooks',
  pickBook: 'Choose a book from Library',
  openInSidebar: 'Open in Sidebar',
  openChapter: 'Open Chapter',
  chooseLocalFile: 'Choose an ebook file on your local computer.',
  chooseSupportedFile: 'Choose a supported ebook file.',
  chooseFile: 'Choose an ebook file.',
  importError: (reason: string) => `CodeReader could not import the book. ${reason}`,
  openToSearch: 'Open a book to search its chapters.',
  noChapters: 'This book has no available chapter entries.',
  chaptersIn: (title: string) => `Chapters in ${title}`,
  searchChapters: 'Search chapters',
  jumpToChapter: 'Jump to Chapter',
  progress: 'CodeReader Progress',
  reimport: (title: string) => `Can't access “${title}”. Import it again from its current location.`,
  modes: { 'code-comment': 'Code Comments', 'clean-mono': 'Clean Monospace', 'log-stream': 'Log Stream' },
  currentMode: 'Current',
  chooseMode: 'Choose a reading style',
  empty: 'Import an ebook or select a book from Library.',
  bookContent: 'Book content',
  navigation: 'Book navigation',
  previous: 'Previous page',
  next: 'Next page',
  contents: 'Contents',
  openInEditor: 'Open in Editor',
  overlay: 'TypeScript source',
  opening: (title: string) => `Opening “${title}”…`,
  inaccessible: (title: string) => `Can't access “${title}”. It may have been moved or deleted. Import it again from its current location.`,
  openError: (title: string) => `Could not open “${title}”. Check the file and try again.`,
  navigationError: 'Could not turn to that page. Try again or choose a chapter from the table of contents.',
  addOnlineBook: 'Add Online Book (URL)',
  searchOnlineBook: 'Search Online Books',
  refreshOnlineBook: 'Refresh Chapters',
  manageOnlineSources: 'Manage Online Book Sources',
  enterTocUrlPrompt: 'Paste the table-of-contents URL of an online novel (e.g. a Biquge book page)',
  enterTocUrlPlaceholder: 'https://example.com/book/12345/',
  invalidUrl: 'Please enter a valid http:// or https:// URL.',
  fetchingToc: 'Fetching book table of contents…',
  onlineImportError: (reason: string) => `CodeReader could not fetch the online book. ${reason}`,
  enterSearchKeywordPrompt: 'Enter a novel title or author keyword to search configured sources',
  enterSearchKeywordPlaceholder: 'e.g. 诡秘之主',
  searchingBooks: (keyword: string) => `Searching online sources for “${keyword}”…`,
  pickSearchResult: 'Choose a novel to add to Library',
  noSearchResults: 'No matching novels found in configured sources.',
  noSearchSources: 'No searchable online sources configured yet.',
  configureSourcesNow: 'Add Template Source & Open Settings',
  useDirectUrlInstead: 'Paste Novel URL Instead',
  searchPartialFailure: (count: number) => `${count} source(s) failed to respond.`,
  refreshingToc: (title: string) => `Refreshing chapters for “${title}”…`,
  refreshedToc: (title: string, total: number, added: number) => added > 0
    ? `Updated “${title}”: ${added} new chapter(s) (${total} total).`
    : `“${title}” is up to date (${total} chapters).`,
  refreshTocError: (reason: string) => `Could not refresh chapters. ${reason}`,
  chapterLoadError: (reason: string) => `Failed to load chapter content: ${reason}`,
  retryChapter: 'Retry Chapter',
  reloadTransientChapter: 'Reload Chapter',
  transientChapterNotice: 'The source site returned a placeholder or missing-chapter notice (not cached locally).',
  chooseSourceAction: 'Manage Online Book Sources',
  openSourceSettings: 'Edit online sources in Settings (JSON)',
  insertTemplateSource: 'Insert Biquge custom source template',
  templateSourceAdded: 'Added Biquge template to codeReader.onlineSources. Replace the placeholder domain with a working site URL.',
  templateSourceExists: 'The Biquge template is already in codeReader.onlineSources.',
  currentSourcesCount: (count: number) => `${count} custom source(s) configured`,
  untrustedWorkspaceOnlineDisabled:
    'Online novel features and custom book sources are disabled in untrusted workspaces. Trust this workspace to use them.',
  noOnlineBooks: 'There are no online books in Library to refresh.',
  onlineErrors: {
    invalidUrl: (detail: string) => `Invalid URL: ${detail}`,
    unsupportedProtocol: (protocol: string) => `Only http/https URLs are supported (got ${protocol}).`,
    nonHtmlContent: (mime: string) => `The URL returned a non-webpage file (${mime}). Please enter a novel webpage URL.`,
    responseTooLarge: (limitMb: string, sizeMb?: string) => sizeMb
      ? `Response is too large (${sizeMb}MB, limit ${limitMb}MB); download aborted.`
      : `Response exceeded the ${limitMb}MB size limit; download aborted.`,
    blocked: (status: number) => `Access denied or anti-bot protection encountered (HTTP ${status}). Try another accessible source or URL.`,
    httpStatus: (status: number) => `Request failed (HTTP ${status}).`,
    cancelled: 'Request cancelled.',
    timeout: (seconds: number) => `Request timed out (>${seconds}s).`,
    network: (detail: string) => `Network request failed: ${detail}`,
    tocNotFound: 'Could not detect a chapter list on this page. Confirm it is a novel table-of-contents page or configure custom source selectors in Settings.',
    notOnlineBook: 'This book is not an online book.',
    chapterNotFound: 'The requested chapter could not be found.',
    contentNotFound: (title: string) => `Could not extract text for “${title}”. You may need a custom content selector.`,
  },
};

export type ReaderMessages = typeof en;

const zhCN: ReaderMessages = {
  library: '书架',
  reader: '阅读器',
  importBook: '导入书籍',
  ebookFilter: '电子书',
  pickBook: '从书架选择一本书',
  openInSidebar: '在侧栏打开',
  openChapter: '打开章节',
  chooseLocalFile: '请选择本机上的电子书文件。',
  chooseSupportedFile: '请选择受支持的电子书文件。',
  chooseFile: '请选择电子书文件。',
  importError: reason => `CodeReader 无法导入书籍。${reason}`,
  openToSearch: '请先打开一本书，再搜索章节。',
  noChapters: '这本书没有可用的章节目录。',
  chaptersIn: title => `《${title}》的章节`,
  searchChapters: '搜索章节',
  jumpToChapter: '跳转到章节',
  progress: 'CodeReader 阅读进度',
  reimport: title => `无法访问《${title}》。请从文件的新位置重新导入。`,
  modes: { 'code-comment': '代码注释', 'clean-mono': '极简等宽', 'log-stream': '日志流' },
  currentMode: '当前风格',
  chooseMode: '选择阅读风格',
  empty: '请导入电子书，或从书架选择一本书。',
  bookContent: '书籍正文',
  navigation: '书籍导航',
  previous: '上一页',
  next: '下一页',
  contents: '目录',
  openInEditor: '在编辑器中打开',
  overlay: 'TypeScript 源代码',
  opening: title => `正在打开《${title}》…`,
  inaccessible: title => `无法访问《${title}》。文件可能已移动或删除，请从当前位置重新导入。`,
  openError: title => `无法打开《${title}》。请检查文件后重试。`,
  navigationError: '无法翻到该页。请重试，或从目录选择章节。',
  addOnlineBook: '添加在线小说（粘贴网址）',
  searchOnlineBook: '搜索在线小说',
  refreshOnlineBook: '刷新目录',
  manageOnlineSources: '管理在线书源',
  enterTocUrlPrompt: '请输入小说目录页网址（支持笔趣阁类站点通用解析或自定义书源）',
  enterTocUrlPlaceholder: 'https://example.com/book/12345/',
  invalidUrl: '请输入有效的 http:// 或 https:// 网址。',
  fetchingToc: '正在拉取小说目录…',
  onlineImportError: reason => `CodeReader 无法拉取在线小说。${reason}`,
  enterSearchKeywordPrompt: '输入书名或作者关键词，在已配置的书源中搜索',
  enterSearchKeywordPlaceholder: '例如：诡秘之主',
  searchingBooks: keyword => `正在书源中搜索“${keyword}”…`,
  pickSearchResult: '选择要加入书架的小说',
  noSearchResults: '在已配置的书源中未搜索到相关小说。',
  noSearchSources: '尚未配置支持搜索的自定义书源。',
  configureSourcesNow: '插入笔趣阁书源模板并打开设置',
  useDirectUrlInstead: '改为粘贴小说目录页网址',
  searchPartialFailure: count => `有 ${count} 个书源请求失败，已展示其余结果。`,
  refreshingToc: title => `正在刷新《${title}》目录…`,
  refreshedToc: (title, total, added) => added > 0
    ? `《${title}》目录已更新：新增 ${added} 章（共 ${total} 章）。`
    : `《${title}》已是最新目录（共 ${total} 章）。`,
  refreshTocError: reason => `刷新目录失败：${reason}`,
  chapterLoadError: reason => `本章内容加载失败：${reason}`,
  retryChapter: '重试加载本章',
  reloadTransientChapter: '重新拉取本章',
  transientChapterNotice: '源站当前返回占位或缺失提示（未写入本地缓存，稍后可点击重新拉取）。',
  chooseSourceAction: '管理在线书源',
  openSourceSettings: '打开设置编辑自定义书源 (JSON)',
  insertTemplateSource: '插入笔趣阁风格书源模板',
  templateSourceAdded: '已在 codeReader.onlineSources 中插入笔趣阁模板，请将其中的示例域名替换为实际可用站点。',
  templateSourceExists: 'codeReader.onlineSources 中已存在笔趣阁示例模板。',
  currentSourcesCount: count => `当前已配置 ${count} 个自定义书源`,
  untrustedWorkspaceOnlineDisabled: '当前工作区不受信任，已禁用在线小说拉取与自定义书源；信任工作区后即可使用。',
  noOnlineBooks: '书架中暂无可刷新的在线小说。',
  onlineErrors: {
    invalidUrl: detail => `无效的网址：${detail}`,
    unsupportedProtocol: protocol => `仅支持 http/https 网址：${protocol}`,
    nonHtmlContent: mime => `目标网址返回了非网页文件（${mime}），请确认输入的是小说目录网页网址。`,
    responseTooLarge: (limitMb, sizeMb) => sizeMb
      ? `目标响应体积过大（${sizeMb}MB，上限 ${limitMb}MB），已中止读取。`
      : `目标响应体积超过上限（>${limitMb}MB），已中止读取。`,
    blocked: status => `目标站点拒绝访问或存在人机校验/防抓取保护 (HTTP ${status})，请更换可访问的书源或网址。`,
    httpStatus: status => `请求失败 (HTTP ${status})`,
    cancelled: '请求已取消',
    timeout: seconds => `请求超时（>${seconds}s）`,
    network: detail => `网络请求失败：${detail}`,
    tocNotFound: '未能从该页面识别到章节目录。请确认这是小说目录页，或在设置中配置对应书源的选择器规则。',
    notOnlineBook: '该书籍不是在线书籍。',
    chapterNotFound: '未找到对应章节。',
    contentNotFound: title => `未能提取《${title}》的正文内容，可能需要自定义正文选择器。`,
  },
};

export function getMessages(language: ReaderLanguage): ReaderMessages {
  return language === 'en' ? en : zhCN;
}

interface CodedOnlineError {
  code?: string;
  details?: {
    detail?: string;
    protocol?: string;
    mime?: string;
    sizeMb?: string;
    limitMb?: string;
    status?: number;
    seconds?: number;
    chapterTitle?: string;
  };
}

/** 按当前界面语言格式化在线请求与解析服务抛出的结构化错误 */
export function formatOnlineError(error: unknown, messages: ReaderMessages): string {
  if (error && typeof error === 'object') {
    const coded = error as CodedOnlineError;
    const d = coded.details ?? {};
    switch (coded.code) {
      case 'invalid-url':
        return messages.onlineErrors.invalidUrl(d.detail ?? '');
      case 'unsupported-protocol':
        return messages.onlineErrors.unsupportedProtocol(d.protocol ?? '');
      case 'non-html-content':
        return messages.onlineErrors.nonHtmlContent(d.mime ?? 'unknown');
      case 'response-too-large':
        return messages.onlineErrors.responseTooLarge(d.limitMb ?? '8', d.sizeMb);
      case 'blocked':
        return messages.onlineErrors.blocked(d.status ?? 403);
      case 'http-status':
        return messages.onlineErrors.httpStatus(d.status ?? 500);
      case 'cancelled':
        return messages.onlineErrors.cancelled;
      case 'timeout':
        return messages.onlineErrors.timeout(d.seconds ?? 15);
      case 'network':
        return messages.onlineErrors.network(d.detail ?? '');
      case 'toc-not-found':
        return messages.onlineErrors.tocNotFound;
      case 'not-online-book':
        return messages.onlineErrors.notOnlineBook;
      case 'chapter-not-found':
        return messages.onlineErrors.chapterNotFound;
      case 'content-not-found':
        return messages.onlineErrors.contentNotFound(d.chapterTitle ?? '');
    }
  }
  return error instanceof Error ? error.message : String(error);
}
