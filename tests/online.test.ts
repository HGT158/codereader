import * as assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { OnlineCatalogStore } from '../src/core/onlineCatalogStore';
import { ChapterCache } from '../src/online/chapterCache';
import { decodeHtmlEntities, getTextContent, parseHtml, querySelector, querySelectorAll } from '../src/online/htmlDom';
import {
  decodeHtmlBytes,
  encodeQueryComponent,
  fetchHtml,
  normalizeHttpUrl,
  OnlineFetchError,
} from '../src/online/httpClient';
import { OnlineBookService, OnlineServiceError, sanitizeOnlineSources } from '../src/online/onlineBookService';
import {
  extractFoldedTocRequest,
  findTocEntryUrl,
  findTocNextPageUrl,
  isTransientChapterContent,
  mergeFoldedChapters,
  normalizeDescendingChapters,
  parseChapterPage,
  parseFoldedTocResponse,
  parseSearchPage,
  parseTocPage,
  shouldUpdateOnlineChapterTitle,
} from '../src/online/siteParser';
import { formatOnlineError, getMessages } from '../src/shared/i18n';
import { buildOnlineSectionCfi, remapOnlineCfi } from '../src/shared/onlineCfi';
import type { BookMeta, OnlineBookSource } from '../src/shared/types';
import { createOnlineBook } from '../webview/onlineBookAdapter';

describe('htmlDom', () => {
  it('解析不规范 HTML、实体并支持常用 CSS 选择器', () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>测试 &amp; &#x4e2d;&#25991;</title></head>
        <body>
          <script>if (a < b) { console.log("<div>ignore</div>"); }</script>
          <div id=list class="box main">
            <dl>
              <dt>最新章节
              <dd><a href="/book/1/99.html">第九十九章 大结局</a>
              <dt>正文卷
              <dd><a href="/book/1/1.html" data-idx="1">第一章 起点</a>
              <dd><a href="/book/1/2.html" data-idx="2">第二章 &ldquo;出发&rdquo;</a>
            </dl>
          </div>
        </body>
      </html>
    `;
    const doc = parseHtml(html);
    assert.equal(getTextContent(querySelector(doc, 'title')!), '测试 & 中文');
    assert.equal(querySelectorAll(doc, '#list.box.main > dl > dd a[href*="/book/1/"]').length, 3);
    assert.equal(getTextContent(querySelector(doc, 'dd:last-child a')!), '第二章 “出发”');
    assert.equal(decodeHtmlEntities('A&nbsp;B&#x2014;C'), 'A B—C');
  });

  it('兼容无分号 &nbsp 缩进、支持 :not/:nth-child(odd|even)，并对未知伪类或兄弟组合器安全拒绝匹配', () => {
    assert.equal(decodeHtmlEntities('&nbsp&nbsp段落开头'), '  段落开头');
    assert.equal(decodeHtmlEntities('https://a.com/?c=book&a=list&lt_id=1'), 'https://a.com/?c=book&a=list&lt_id=1');

    const doc = parseHtml(`
      <ul class="chapters">
        <li class="ad"><a href="/ad.html">广告</a></li>
        <li><a href="/1.html">第一章</a></li>
        <li><a href="/2.html">第二章</a></li>
        <li><a href="/3.html">第三章</a></li>
      </ul>
    `);
    assert.deepEqual(
      querySelectorAll(doc, 'ul.chapters > li:not(.ad) a').map(el => getTextContent(el)),
      ['第一章', '第二章', '第三章'],
    );
    assert.equal(querySelectorAll(doc, 'ul.chapters > li:nth-child(even)').length, 2);
    assert.equal(querySelectorAll(doc, 'ul.chapters > li:nth-child(odd)').length, 2);
    // 未实现的选择器语法不能静默退化为全量匹配
    assert.equal(querySelectorAll(doc, 'li:unsupported-pseudo(2)').length, 0);
    assert.equal(querySelectorAll(doc, 'li.ad + li').length, 0);
  });
});

describe('siteParser', () => {
  it('笔趣阁双 <dt> 目录页自动跳过最新章节区并提取正文目录', () => {
    const html = `
      <html>
        <head>
          <meta property="og:novel:book_name" content="深海余烬">
          <meta property="og:novel:author" content="远瞳">
        </head>
        <body>
          <div id="info">
            <h1>深海余烬</h1>
            <p>作&nbsp;&nbsp;者：远瞳</p>
          </div>
          <div id="list">
            <dl>
              <dt>《深海余烬》最新章节</dt>
              <dd><a href="/book/100/3.html">第三章 风暴</a></dd>
              <dd><a href="/book/100/2.html">第二章 迷雾</a></dd>
              <dt>《深海余烬》正文卷</dt>
              <dd><a href="/book/100/1.html">第一章 失乡号</a></dd>
              <dd><a href="/book/100/2.html">第二章 迷雾</a></dd>
              <dd><a href="/book/100/3.html">第三章 风暴</a></dd>
            </dl>
          </div>
        </body>
      </html>
    `;
    const parsed = parseTocPage(html, 'https://biquge.example/book/100/');
    assert.equal(parsed.title, '深海余烬');
    assert.equal(parsed.author, '远瞳');
    assert.deepEqual(
      parsed.chapters.map(c => ({ title: c.title, url: c.url })),
      [
        { title: '第一章 失乡号', url: 'https://biquge.example/book/100/1.html' },
        { title: '第二章 迷雾', url: 'https://biquge.example/book/100/2.html' },
        { title: '第三章 风暴', url: 'https://biquge.example/book/100/3.html' },
      ],
    );
  });

  it('通用正文提取会清洗脚本、广告行并识别同章下一页（含文案为“下一章”的拆页）', () => {
    const html = `
      <html>
        <body>
          <div class="bookname"><h1>第一章 失乡号</h1></div>
          <div id="content">
            <script>alert(1)</script>
            第(1/3)页<br>
            请记住本书首发域名：biquge.example<br><br>
            &nbsp;&nbsp;&nbsp;&nbsp;第一章 失乡号<br><br>
            &nbsp;&nbsp;&nbsp;&nbsp;迷雾笼罩着无垠之海。<br><br>
            &nbsp;&nbsp;&nbsp;&nbsp;邓肯在船长室中醒来。<br>
            <p class="ad">点击下载APP</p>
            本章未完，请点击下一页继续阅读
          </div>
          <div class="bottem2">
            <a href="/book/100/1_2.html">下一章</a>
          </div>
        </body>
      </html>
    `;
    const parsed = parseChapterPage(html, 'https://biquge.example/book/100/1.html');
    assert.equal(parsed.title, '第一章 失乡号');
    assert.deepEqual(parsed.paragraphs, ['迷雾笼罩着无垠之海。', '邓肯在船长室中醒来。']);
    assert.equal(parsed.nextPageUrl, 'https://biquge.example/book/100/1_2.html');
  });

  it('兼容老式 table 目录布局与 td 正文容器（如努努书坊）', () => {
    const tocHtml = `
      <html>
        <head><title>动物庄园 - 在线阅读</title></head>
        <body>
          <div class="nav">
            <a href="/files/1.html">文学</a>
            <a href="/files/2.html">历史</a>
            <a href="/files/3.html">科幻</a>
            <a href="/files/4.html">悬疑</a>
          </div>
          <table>
            <tbody>
              <tr>
                <td><a href="1001.html">第一章</a></td>
                <td><a href="1002.html">第二章</a></td>
                <td><a href="1003.html">第三章</a></td>
              </tr>
            </tbody>
          </table>
        </body>
      </html>
    `;
    const toc = parseTocPage(tocHtml, 'https://classic.example/book3/6879/');
    assert.deepEqual(
      toc.chapters.map(c => ({ title: c.title, url: c.url })),
      [
        { title: '第一章', url: 'https://classic.example/book3/6879/1001.html' },
        { title: '第二章', url: 'https://classic.example/book3/6879/1002.html' },
        { title: '第三章', url: 'https://classic.example/book3/6879/1003.html' },
      ],
    );

    const chHtml = `
      <html><body>
        <table><tr><td width="820">
          <p>故事发生在曼纳庄园里，这天晚上庄园主人琼斯先生锁好了鸡棚，但因为喝得醉意十足，忘了关上里面的小门。</p>
          <p>等到卧室灯光熄灭，整个庄园窝棚里泛起一阵骚动，动物们准备前往大谷仓集合聆听老麦哲的演说。</p>
        </td></tr></table>
      </body></html>
    `;
    const ch = parseChapterPage(chHtml, 'https://classic.example/book3/6879/1001.html');
    assert.equal(ch.paragraphs.length, 2);
    assert.ok(ch.paragraphs[0].startsWith('故事发生在曼纳庄园里'));
  });

  it('支持折叠目录展开合并、连续缺口补齐、分页目录与详情页入口识别', () => {
    const foldedHtml = `
      <html>
        <head>
          <script>
            function base64(_str){var staticchars="PXhw7UT1B0a9kQDKZsjIASmOezxYG4CHo5Jyfg2b8FLpEvRr3WtVnlqMidu6cN";}
            function load_more(book){}
            var callback='abc123';
          </script>
        </head>
        <body>
          <div class="more"><a onclick="load_more('1389')">[展开完整列表]</a></div>
          <a href="/n/demo/list_2.html">下一页</a>
        </body>
      </html>
    `;
    const foldedUrl = extractFoldedTocRequest(foldedHtml, 'https://demo.example/n/demo/list.html');
    assert.ok(foldedUrl?.includes('c=book&a=list.jsonp&callback=abc123&book_id=1389'));
    assert.equal(findTocNextPageUrl(foldedHtml, 'https://demo.example/n/demo/list.html'), 'https://demo.example/n/demo/list_2.html');

    const entryHtml = '<html><body><a href="/n/demo/list.html">章节列表</a></body></html>';
    assert.equal(findTocEntryUrl(entryHtml, 'https://demo.example/n/demo/'), 'https://demo.example/n/demo/list.html');
    // “点击阅读”常指向第一章正文页而非目录页，不可误判为目录入口
    const readNowHtml = '<html><body><a href="/n/demo/1.html">点击阅读</a></body></html>';
    assert.equal(findTocEntryUrl(readNowHtml, 'https://demo.example/n/demo/'), undefined);

    const expanded = parseFoldedTocResponse(
      'abc123({"content":"<ul><li><a href=\\"/n/demo/7.html\\">第7章</a></li><li><a href=\\"/n/demo/8.html\\">第8章</a></li><li><a href=\\"/n/demo/9.html\\">第9章</a></li></ul>"})',
      'https://demo.example/n/demo/list.html',
    );
    assert.equal(expanded.length, 3);

    const initial = [
      { id: 'c1', title: '第1章', url: 'https://demo.example/n/demo/1.html' },
      { id: 'c2', title: '第2章', url: 'https://demo.example/n/demo/2.html' },
      { id: 'c4', title: '第4章', url: 'https://demo.example/n/demo/4.html' },
      { id: 'c5', title: '第5章', url: 'https://demo.example/n/demo/5.html' },
      { id: 'c12', title: '第12章', url: 'https://demo.example/n/demo/12.html' },
    ];
    const expandedWithSkip = parseFoldedTocResponse(
      'abc123({"content":"<ul><li><a href=\\"/n/demo/8.html\\">第8章</a></li><li><a href=\\"/n/demo/9.html\\">第9章</a></li><li><a href=\\"/n/demo/11.html\\">第11章</a></li></ul>"})',
      'https://demo.example/n/demo/list.html',
    );
    const merged = mergeFoldedChapters(initial, expandedWithSkip);
    assert.deepEqual(
      merged.map(c => c.url),
      [1, 2, 4, 5, 6, 7, 8, 9, 11, 12].map(n => `https://demo.example/n/demo/${n}.html`),
    );

    // 验证拆页识别不会把 chapter-1.html -> chapter-2.html 误判为同章分页
    const chapter1Html = '<div id="content"><p>第一章正文内容充足。</p></div><a href="/book/chapter-2.html">下一章</a>';
    assert.equal(parseChapterPage(chapter1Html, 'https://demo.example/book/chapter-1.html').nextPageUrl, undefined);
    const splitPage1Html = '<div id="content"><p>第一章第一页。</p></div><a href="/book/499403_2.html">下一章</a>';
    assert.equal(parseChapterPage(splitPage1Html, 'https://demo.example/book/499403.html').nextPageUrl, 'https://demo.example/book/499403_2.html');

    // 验证章节真实标题回写策略：升级占位名（含短章名如“尾声”），但不反向污染带书名后缀或 404 错误页的标题
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '第25章 插柳成'), true);
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '第二十五章 教堂'), true);
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '尾声'), true);
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '第二十五章'), false);
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '404错误'), false);
    assert.equal(shouldUpdateOnlineChapterTitle('第25章', '系统提示'), false);
    assert.equal(shouldUpdateOnlineChapterTitle('1 第 1 章', '1 第 1 章-《二哥他超努力》'), false);
    assert.equal(shouldUpdateOnlineChapterTitle('第24章 惊魂定', '第24章 惊魂定'), false);
  });

  it('覆盖多卷 <dl>、同页双目录容器、1~2章新书、纯倒序目录、全角空格单块分段与拆页重复标题清洗', () => {
    // 1. 顶部“最新章节” + 多卷 <dt> 分栏：仅跳过最新章节预览，完整保留所有分卷
    const multiVolumeDl = `
      <div id="list">
        <dl>
          <dt>《凡人》最新章节</dt>
          <dd><a href="/book/1/4.html">第四章 突破</a></dd>
          <dd><a href="/book/1/3.html">第三章 筑基</a></dd>
          <dt>第一卷 七玄门风云</dt>
          <dd><a href="/book/1/1.html">第一章 山边小村</a></dd>
          <dd><a href="/book/1/2.html">第二章 青牛镇</a></dd>
          <dt>第二卷 初踏修仙路</dt>
          <dd><a href="/book/1/3.html">第三章 筑基</a></dd>
          <dd><a href="/book/1/4.html">第四章 突破</a></dd>
        </dl>
      </div>
    `;
    assert.deepEqual(
      parseTocPage(multiVolumeDl, 'https://biquge.example/book/1/').chapters.map(c => c.title),
      ['第一章 山边小村', '第二章 青牛镇', '第三章 筑基', '第四章 突破'],
    );

    // 2. 纯多卷 <dl>（无顶部最新章节预览区）：第一卷不可被误跳过
    const pureVolumesDl = `
      <div id="list">
        <dl>
          <dt>第一卷 序幕</dt>
          <dd><a href="/book/2/1.html">第一章 启程</a></dd>
          <dt>第二卷 远航</dt>
          <dd><a href="/book/2/2.html">第二章 彼岸</a></dd>
        </dl>
      </div>
    `;
    assert.deepEqual(
      parseTocPage(pureVolumesDl, 'https://biquge.example/book/2/').chapters.map(c => c.title),
      ['第一章 启程', '第二章 彼岸'],
    );

    // 3. 同页两个 .chapter-list（顶部最新倒序预览 + 下方完整正序目录）：自动剔除预览块
    const dualContainers = `
      <html><body>
        <ul class="chapter-list">
          <li><a href="/b/9/4.html">第4章 终局</a></li>
          <li><a href="/b/9/3.html">第3章 转折</a></li>
          <li><a href="/b/9/2.html">第2章 暗流</a></li>
        </ul>
        <ul class="chapter-list">
          <li><a href="/b/9/1.html">第1章 序曲</a></li>
          <li><a href="/b/9/2.html">第2章 暗流</a></li>
          <li><a href="/b/9/3.html">第3章 转折</a></li>
          <li><a href="/b/9/4.html">第4章 终局</a></li>
        </ul>
      </body></html>
    `;
    assert.deepEqual(
      parseTocPage(dualContainers, 'https://m.example/b/9/').chapters.map(c => c.title),
      ['第1章 序曲', '第2章 暗流', '第3章 转折', '第4章 终局'],
    );

    // 4. 仅 1 章的刚开书新书：正常识别不报错
    const singleChapterBook = `
      <div id="list"><dl><dd><a href="/new/1.html">第一章 楔子</a></dd></dl></div>
    `;
    assert.equal(parseTocPage(singleChapterBook, 'https://biquge.example/new/').chapters.length, 1);

    // 5. 纯倒序目录自动翻转为正序
    const descending = [4, 3, 2, 1].map(n => ({
      id: `c${n}`,
      title: `第${n}章 标题${n}`,
      url: `https://m.example/book/${n}.html`,
    }));
    assert.deepEqual(normalizeDescendingChapters(descending).map(c => c.id), ['c1', 'c2', 'c3', 'c4']);

    // 6. 拆页标题后缀 (1/2) 清洗 + 第 2 页首行重复主标题清洗 + 纯全角空格单块分段
    const page1 = parseChapterPage(
      `<div class="bookname"><h1>第十二章 风起（1/2）</h1></div>
       <div id="content">\u3000\u3000夜色深沉，山风呼啸着掠过青石古道，卷起满地枯黄的落叶。\u3000\u3000少年紧了紧背上的长剑，抬头望向远处灯火微明的山门，脚步愈发坚定。\u3000\u3000“终于到了！”他低声自语。</div>`,
      'https://biquge.example/book/1/12.html',
    );
    assert.equal(page1.title, '第十二章 风起');
    assert.equal(page1.paragraphs.length, 3);

    const page2 = parseChapterPage(
      `<div class="bookname"><h1>第十二章 风起 (2/2)</h1></div>
       <div id="content"><p>第12章 风起</p><p>推开山门后，迎面是一座古朴的钟楼。</p></div>`,
      'https://biquge.example/book/1/12_2.html',
      undefined,
      page1.title,
    );
    assert.deepEqual(page2.paragraphs, ['推开山门后，迎面是一座古朴的钟楼。']);

    // 7. 防盗占位与软 404 检测
    assert.equal(isTransientChapterContent(['正在手打中，请稍等片刻，内容更新后，请重新刷新页面，即可获取最新更新！']), true);
    assert.equal(isTransientChapterContent(['文章内容不存在，或已被删除！']), true);
    assert.equal(isTransientChapterContent(['正常小说正文段落，描述主角推门走入大殿。']), false);
  });

  it('按自定义书源规则解析搜索结果页', () => {
    const source: OnlineBookSource = {
      id: 'demo',
      name: '示例书源',
      baseUrl: 'https://biquge.example',
      search: {
        url: 'https://biquge.example/search?q={{keyword}}',
        listSelector: '.result-item',
        titleSelector: 'a.title',
        authorSelector: '.author',
      },
    };
    const html = `
      <div class="result-item">
        <a class="title" href="/book/100/">深海余烬</a>
        <span class="author">作者：远瞳</span>
      </div>
      <div class="result-item">
        <a class="title" href="/book/200/">黎明之剑</a>
        <span class="author">远瞳</span>
      </div>
    `;
    const results = parseSearchPage(html, 'https://biquge.example/search?q=test', source);
    assert.equal(results.length, 2);
    assert.deepEqual(results[0], {
      title: '深海余烬',
      url: 'https://biquge.example/book/100/',
      author: '远瞳',
      sourceId: 'demo',
      sourceName: '示例书源',
    });
  });
});

describe('onlineCfi & createOnlineBook 阅读状态边界', () => {
  it('目录展开或增删章节后按 chapterId 精确重映射 EPUB CFI，防止阅读进度跳章', () => {
    // 旧版折叠目录 47 章：下标 30 实际对应第 1420 章（旧伪 CFI: /6/62）
    const oldFolded = Array.from({ length: 47 }, (_, idx) => ({
      id: idx < 24 ? `ch-${idx + 1}` : `ch-${1417 + (idx - 24)}`,
    }));
    assert.equal(oldFolded[30].id, 'ch-1423');

    const expandedFull = Array.from({ length: 1440 }, (_, idx) => ({ id: `ch-${idx + 1}` }));
    const remappedFromLegacy = remapOnlineCfi('epubcfi(/6/62!/4/8:16)', expandedFull, oldFolded);
    assert.equal(remappedFromLegacy.chapterIndex, 1422);
    assert.equal(remappedFromLegacy.location, 'epubcfi(/6/2846[ch-1423]!/4/8:16)');

    // 新版已带 [ch-1423] 锚点的 CFI：即使在书首新插入了“序章”，无需旧目录也可自动修正下标
    const withInsertedPrologue = [{ id: 'ch-prologue' }, ...expandedFull];
    const remappedAnchored = remapOnlineCfi(remappedFromLegacy.location, withInsertedPrologue);
    assert.equal(remappedAnchored.chapterIndex, 1423);
    assert.equal(remappedAnchored.location, 'epubcfi(/6/2848[ch-1423]!/4/8:16)');

    // 若原本阅读的章节在源站刷新后被删号，平滑回退到相邻存活章节而非越界崩溃
    const deletedTarget = expandedFull.filter(ch => ch.id !== 'ch-1423');
    const fallback = remapOnlineCfi(remappedFromLegacy.location, deletedTarget, expandedFull);
    assert.equal(fallback.chapterIndex, 1421);
    assert.equal(fallback.location, buildOnlineSectionCfi(1421, 'ch-1422'));
  });

  it('章节拉取失败或返回临时占位页时不锁死 blobUrl，恢复后重新 load 即可获取真实正文并安全转义 HTML', async () => {
    let attempt = 0;
    const book = createOnlineBook(
      '边界测试书',
      {
        tocUrl: 'https://demo.example/book/1/',
        chapters: [{ id: 'ch-1', title: '第一章 <script>alert(1)</script>', url: 'https://demo.example/book/1/1.html' }],
      },
      async () => {
        attempt++;
        if (attempt === 1) throw new Error('模拟断网超时');
        if (attempt === 2) {
          return { title: '第一章', paragraphs: ['正在手打中，请稍等片刻'], transient: true };
        }
        return { title: '第一章 破晓', paragraphs: ['真正的正文内容 <img onerror=alert(1)>'] };
      },
      {
        loadFailedPrefix: reason => `加载失败：${reason}`,
        retryChapter: '重试加载本章',
        reloadTransientChapter: '重新拉取本章',
        transientChapterNotice: '源站占位提示',
      },
    );

    const section = book.sections[0];
    // 第 1 次：断网失败，返回带重试按钮与转义标题的错误 blob
    const errBlobUrl = await section.load();
    const errText = await (await fetch(errBlobUrl)).text();
    assert.ok(errText.includes('加载失败：模拟断网超时'));
    assert.ok(errText.includes('data-codereader-retry="ch-1"'));
    assert.ok(!errText.includes('<script>alert(1)</script>'));

    // 第 2 次：在未调用 unload() 的情况下直接重试 load()，不返回旧错误 blobUrl，拿到临时手打中提示
    const transientBlobUrl = await section.load();
    assert.notEqual(transientBlobUrl, errBlobUrl);
    const transientText = await (await fetch(transientBlobUrl)).text();
    assert.ok(transientText.includes('正在手打中'));
    assert.ok(transientText.includes('源站占位提示'));

    // 第 3 次：源站已补齐正文，再次 load() 拿到真实正文，且此后命中缓存复用同一 blobUrl
    const okBlobUrl = await section.load();
    assert.notEqual(okBlobUrl, transientBlobUrl);
    const okText = await (await fetch(okBlobUrl)).text();
    assert.ok(okText.includes('真正的正文内容 &lt;img onerror=alert(1)&gt;'));
    assert.equal(await section.load(), okBlobUrl);
    assert.equal(attempt, 3);

    book.destroy();
  });
});

describe('httpClient & OnlineBookService 端到端链路', () => {
  it('校验 URL 协议并正确编解码 UTF-8 / GB18030', () => {
    assert.equal(normalizeHttpUrl('https://a.com/book/1/#top'), 'https://a.com/book/1/');
    assert.throws(() => normalizeHttpUrl('file:///etc/passwd'), OnlineFetchError);

    // “中文”的 GBK/GB18030 字节序列：D6 D0 CE C4
    const gbkBytes = new Uint8Array([
      ...Buffer.from('<meta charset="gbk"><p>', 'ascii'),
      0xd6, 0xd0, 0xce, 0xc4,
      ...Buffer.from('</p>', 'ascii'),
    ]);
    assert.equal(decodeHtmlBytes(gbkBytes, 'auto', 'text/html'), '<meta charset="gbk"><p>中文</p>');
    // 即使服务端响应头错误标为 charset=utf-8，非法 UTF-8 的 GBK 字节流也能自动回退解码而不产生“”乱码
    const mislabeledGbk = new Uint8Array([
      ...Buffer.from('<p>', 'ascii'),
      0xd6, 0xd0, 0xce, 0xc4,
      ...Buffer.from('</p>', 'ascii'),
    ]);
    assert.equal(decodeHtmlBytes(mislabeledGbk, 'auto', 'text/html; charset=utf-8'), '<p>中文</p>');
    assert.equal(encodeQueryComponent('中文A1', 'gb18030'), '%D6%D0%CE%C4A1');
    assert.equal(encodeQueryComponent('中文A1', 'utf-8'), '%E4%B8%AD%E6%96%87A1');
  });

  it('完整覆盖搜索、目录拉取、拆页正文拼接、磁盘缓存与后台预取', async () => {
    const hits = new Map<string, number>();
    const server = createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      hits.set(reqUrl, (hits.get(reqUrl) ?? 0) + 1);

      if (reqUrl.startsWith('/search')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`
          <div class="item"><a href="/book/1/">测试小说</a><span class="author">测试作者</span></div>
        `);
        return;
      }
      if (reqUrl === '/book/1/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`
          <div id="info"><h1>测试小说</h1><p>作者：测试作者</p></div>
          <div id="list"><dl>
            <dd><a href="/book/1/1.html">第一章 开篇</a></dd>
            <dd><a href="/book/1/2.html">第二章 续篇</a></dd>
            <dd><a href="/book/1/3.html">第三章 尾声</a></dd>
          </dl></div>
        `);
        return;
      }
      if (reqUrl === '/book/1/1.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`
          <div class="bookname"><h1>第一章 开篇</h1></div>
          <div id="content"><p>第一页内容。</p></div>
          <a href="/book/1/1_2.html">下一页</a>
        `);
        return;
      }
      if (reqUrl === '/book/1/1_2.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`
          <div class="bookname"><h1>第一章 开篇</h1></div>
          <div id="content"><p>第二页内容。</p></div>
        `);
        return;
      }
      if (reqUrl === '/book/1/2.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<div id="content"><p>第二章正文。</p></div>');
        return;
      }
      if (reqUrl === '/book/1/3.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<div id="content"><p>第三章正文。</p></div>');
        return;
      }
      if (reqUrl === '/blocked') {
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body>Just a moment...</body></html>');
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const cacheDir = await mkdtemp(path.join(tmpdir(), 'codereader-online-test-'));
    try {
      const sources = sanitizeOnlineSources([
        {
          id: 'local-biquge',
          name: '本地模拟笔趣阁',
          baseUrl,
          search: {
            url: `${baseUrl}/search?q={{keyword}}`,
            listSelector: '.item',
            titleSelector: 'a',
            authorSelector: '.author',
          },
        },
      ]);
      assert.equal(sources.length, 1);

      const cache = new ChapterCache(cacheDir);
      const service = new OnlineBookService(cache, {
        getSources: () => sources,
        prefetchCount: 2,
      });

      // 1. 测试防抓取 403 明确报错
      await assert.rejects(
        () => fetchHtml(`${baseUrl}/blocked`),
        (err: unknown) => err instanceof OnlineFetchError && err.kind === 'blocked',
      );

      // 2. 搜索小说
      const searchOut = await service.searchBooks('测试');
      assert.equal(searchOut.results.length, 1);
      assert.equal(searchOut.results[0].url, `${baseUrl}/book/1/`);

      // 3. 拉取目录
      const fetched = await service.fetchBookByUrl(searchOut.results[0].url, searchOut.results[0].sourceId);
      assert.equal(fetched.title, '测试小说');
      assert.equal(fetched.online.chapters.length, 3);

      const book: BookMeta = {
        id: 'book-test-1',
        title: fetched.title,
        filePath: fetched.online.tocUrl,
        ext: '.online',
        sourceType: 'online',
        online: fetched.online,
        progress: 0,
        lastReadAt: 0,
      };

      // 4. 拉取第一章（含拆页拼接）
      const ch1 = await service.getChapter(book, fetched.online.chapters[0].id);
      assert.deepEqual(ch1.paragraphs, ['第一页内容。', '第二页内容。']);

      // 等待后台预取第 2、3 章完成
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(hits.get('/book/1/2.html'), 1);
      assert.equal(hits.get('/book/1/3.html'), 1);

      // 5. 二次读取第 1 章与第 2 章命中缓存，不产生额外网络请求
      const ch1Again = await service.getChapter(book, fetched.online.chapters[0].id);
      const ch2Cached = await service.getChapter(book, fetched.online.chapters[1].id);
      assert.deepEqual(ch1Again.paragraphs, ['第一页内容。', '第二页内容。']);
      assert.deepEqual(ch2Cached.paragraphs, ['第二章正文。']);
      assert.equal(hits.get('/book/1/1.html'), 1);
      assert.equal(hits.get('/book/1/2.html'), 1);

      // 6. 重建新的 ChapterCache 实例验证磁盘缓存持久化
      const freshCache = new ChapterCache(cacheDir);
      const fromDisk = await freshCache.get(book.id, fetched.online.chapters[1].id);
      assert.deepEqual(fromDisk?.paragraphs, ['第二章正文。']);

      // 7. 清理缓存（验证原实例内存与磁盘均已清理）
      await service.clearBookCache(book.id);
      assert.equal(await cache.get(book.id, fetched.online.chapters[1].id), undefined);
      assert.equal(await new ChapterCache(cacheDir).get(book.id, fetched.online.chapters[1].id), undefined);
    } finally {
      server.closeAllConnections?.();
      server.close();
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('拦截非网页二进制响应与超大流、区分用户取消信号、支持 GBK 搜索且不将手打中占位写入磁盘缓存', async () => {
    let chapter4Ready = false;
    let lastGbkQuery = '';

    const server = createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      if (reqUrl.startsWith('/gbk-search?q=')) {
        lastGbkQuery = reqUrl.slice('/gbk-search?q='.length);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<div class="item"><a href="/book/9/">中文小说</a></div>');
        return;
      }
      if (reqUrl === '/binary.zip') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        res.end(Buffer.alloc(128, 0x50));
        return;
      }
      if (reqUrl === '/oversize-stream') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.write('<html><body>');
        res.write('A'.repeat(4096));
        res.end('</body></html>');
        return;
      }
      if (reqUrl === '/slow') {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<html>ok</html>');
          }
        }, 2000);
        return;
      }
      if (reqUrl === '/book/9/4.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        if (!chapter4Ready) {
          res.end('<div class="bookname"><h1>第四章 新章</h1></div><div id="content"><p>正在手打中，请稍等片刻，内容更新后，请重新刷新页面！</p></div>');
        } else {
          res.end('<div class="bookname"><h1>第四章 风起云涌</h1></div><div id="content"><p>源站已正式更新的完整章节正文内容。</p></div>');
        }
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'codereader-boundary-test-'));

    try {
      // 1. 拒绝二进制文件直链
      await assert.rejects(
        () => fetchHtml(`${baseUrl}/binary.zip`),
        (err: unknown) => err instanceof OnlineFetchError && err.kind === 'http' && err.message.includes('application/zip'),
      );

      // 2. 流式拦截超出 maxBytes 的响应
      await assert.rejects(
        () => fetchHtml(`${baseUrl}/oversize-stream`, { maxBytes: 2048 }),
        (err: unknown) => err instanceof OnlineFetchError && err.kind === 'http' && err.message.includes('体积'),
      );

      // 3. 外部 AbortSignal 主动取消应精准抛出 kind === 'cancelled'
      const abortController = new AbortController();
      setTimeout(() => abortController.abort(), 40);
      await assert.rejects(
        () => fetchHtml(`${baseUrl}/slow`, { signal: abortController.signal, timeoutMs: 5000 }),
        (err: unknown) => err instanceof OnlineFetchError && err.kind === 'cancelled',
      );

      // 4. GB18030 书源搜索使用 GBK 百分号编码
      const cache = new ChapterCache(cacheDir);
      const service = new OnlineBookService(cache, {
        getSources: () => [
          {
            id: 'gbk-src',
            name: '老牌GBK书源',
            baseUrl,
            charset: 'gb18030',
            search: {
              url: `${baseUrl}/gbk-search?q={{keyword}}`,
              listSelector: '.item',
              titleSelector: 'a',
            },
          },
        ],
        prefetchCount: 0,
      });
      const searchOut = await service.searchBooks('中文');
      assert.equal(lastGbkQuery, '%D6%D0%CE%C4');
      assert.equal(searchOut.results.length, 1);

      // 5. “正在手打中”不写入磁盘缓存，源站更新后再次读取直接获取新正文
      const book: BookMeta = {
        id: 'book-transient-test',
        title: '连载测试书',
        filePath: `${baseUrl}/book/9/`,
        ext: '.online',
        sourceType: 'online',
        online: {
          tocUrl: `${baseUrl}/book/9/`,
          chapters: [{ id: 'ch-4', title: '第4章', url: `${baseUrl}/book/9/4.html` }],
        },
        progress: 0,
        lastReadAt: 0,
      };
      const firstRead = await service.getChapter(book, 'ch-4');
      assert.equal(firstRead.transient, true);
      assert.equal(await cache.get(book.id, 'ch-4'), undefined);

      chapter4Ready = true;
      const secondRead = await service.getChapter(book, 'ch-4');
      assert.equal(secondRead.transient, undefined);
      assert.equal(secondRead.title, '第四章 风起云涌');
      assert.deepEqual(secondRead.paragraphs, ['源站已正式更新的完整章节正文内容。']);
      assert.ok(await cache.get(book.id, 'ch-4'));
    } finally {
      server.closeAllConnections?.();
      server.close();
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it('覆盖多语言错误格式化、429/502 退避重试、主机限速、独立目录存储与删书防孤儿缓存竞态', async () => {
    // 1. 英文与中文错误格式化不泄漏跨语言硬编码文案
    const enMessages = getMessages('en');
    const zhMessages = getMessages('zh-CN');
    const blockedErr = new OnlineFetchError('raw', 'blocked', 403, undefined, 'blocked', { status: 403 });
    const tocErr = new OnlineServiceError('raw', 'toc-not-found');
    assert.ok(!/[\u4e00-\u9fff]/.test(formatOnlineError(blockedErr, enMessages)));
    assert.ok(!/[\u4e00-\u9fff]/.test(formatOnlineError(tocErr, enMessages)));
    assert.ok(formatOnlineError(blockedErr, zhMessages).includes('403'));
    assert.ok(formatOnlineError(tocErr, zhMessages).includes('章节目录'));

    // 2. 独立目录文件原子写入、同步读取与删除
    const tempDir = await mkdtemp(path.join(tmpdir(), 'codereader-catalog-test-'));
    const cacheDir = path.join(tempDir, 'cache');
    const catalogDir = path.join(tempDir, 'catalogs');
    const catalogStore = new OnlineCatalogStore(catalogDir);
    const sampleChapters = [
      { id: 'ch-1', title: '第一章', url: 'https://demo.example/1.html' },
      { id: 'ch-2', title: '第二章', url: 'https://demo.example/2.html' },
    ];
    await catalogStore.write('book-a', sampleChapters);
    assert.deepEqual(catalogStore.readSync('book-a'), sampleChapters);
    await catalogStore.delete('book-a');
    assert.equal(catalogStore.readSync('book-a'), undefined);

    // 3. 429/502 退避重试 + 主机限速 + 移除书籍时阻断在途章节回写孤儿缓存
    let flakyCount = 0;
    const hitTimestamps: number[] = [];
    const server = createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      if (reqUrl === '/flaky-429') {
        flakyCount++;
        if (flakyCount === 1) {
          res.writeHead(429, { 'retry-after': '0' });
          res.end('Too Many Requests');
          return;
        }
        if (flakyCount === 2) {
          res.writeHead(502);
          res.end('Bad Gateway');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body>recovered</body></html>');
        return;
      }
      if (reqUrl.startsWith('/paced/')) {
        hitTimestamps.push(Date.now());
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html>ok</html>');
        return;
      }
      if (reqUrl === '/slow-chapter') {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end('<div id="content"><p>迟到的正文不应写回已删除书籍的缓存目录。</p></div>');
          }
        }, 120);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const recovered = await fetchHtml(`${baseUrl}/flaky-429`, { retryBaseDelayMs: 20 });
      assert.equal(flakyCount, 3);
      assert.ok(recovered.html.includes('recovered'));

      await Promise.all([
        fetchHtml(`${baseUrl}/paced/1`, { minHostIntervalMs: 80 }),
        fetchHtml(`${baseUrl}/paced/2`, { minHostIntervalMs: 80 }),
      ]);
      assert.equal(hitTimestamps.length, 2);
      assert.ok(hitTimestamps[1] - hitTimestamps[0] >= 60);

      const cache = new ChapterCache(cacheDir);
      const service = new OnlineBookService(cache, { getSources: () => [], prefetchCount: 0 });
      const book: BookMeta = {
        id: 'book-race-remove',
        title: '删书竞态测试',
        filePath: `${baseUrl}/book/`,
        ext: '.online',
        sourceType: 'online',
        online: {
          tocUrl: `${baseUrl}/book/`,
          chapters: [{ id: 'ch-slow', title: '第一章', url: `${baseUrl}/slow-chapter` }],
        },
        progress: 0,
        lastReadAt: 0,
      };
      const pendingFetch = service.getChapter(book, 'ch-slow', false);
      const rejectionCheck = assert.rejects(
        pendingFetch,
        (err: unknown) => err instanceof OnlineFetchError && err.kind === 'cancelled',
      );
      await new Promise(resolve => setTimeout(resolve, 30));
      await service.clearBookCache(book.id);
      await rejectionCheck;
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(await cache.get(book.id, 'ch-slow'), undefined);
    } finally {
      server.closeAllConnections?.();
      server.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
