# 摸鱼阅读器 · CodeReader

上班摸鱼想看几页书？在 VS Code 的侧边栏或编辑器标签页就能打开本地电子书，也支持粘贴在线小说目录页网址按章在线阅读。正文可以切换成代码注释、极简等宽或日志流样式。

支持 EPUB、MOBI、AZW3、FB2、CBZ、TXT 以及用户自行提供网址的在线小说站点。TXT 与在线网页均支持自动识别 UTF-8、GBK 和 GB18030。

![VS Code 中展开书架目录，在侧边栏和编辑器标签页以代码注释样式阅读同一本书](media/reading-preview.jpg)

## 安装与使用

1. 使用 VS Code 桌面版 1.96 或更新版本。从 Marketplace 安装时，在扩展视图中用 `@id:Guichen.moyu-code-reader` 查找。手动安装时，在命令面板中运行 **Extensions: Install from VSIX...** 并选择 `.vsix`。公开发布的安装包可在 [GitHub Releases](https://github.com/HGT158/codereader/releases) 查看。
2. 打开活动栏中的 **Code Scratchpad**，点击空书架里的 **导入书籍** 或 **添加在线小说（粘贴网址）**。书架已有书时，可通过标题栏的 **＋** 导入本地书、**🌐** 粘贴在线目录网址、**🔍** 在自定义书源中搜索。
3. 从书架打开书籍，展开条目可查看目录；对在线小说可右键 **刷新在线目录** 获取连载更新并保留当前阅读进度。点击阅读器中的 **在编辑器中打开** 可切换到编辑器标签页。阅读进度在两端同步，重启后可接着读。

## 在线小说与自定义书源

- **粘贴网址直连**：运行 **CodeReader: 添加在线小说（粘贴网址）**，粘贴小说目录页或简介页的 `http://` / `https://` 网址即可通用解析目录并按章懒加载阅读（自动预取后续章节并做本地章节缓存）。
- **自定义书源搜索**：本扩展**不内置**任何第三方盗版书源。如需站内搜索或适配特殊页面，可通过 **CodeReader: 管理在线书源** 插入笔趣阁风格模板，在用户级设置 `codeReader.onlineSources` 中配置 `search` / `toc` / `content` 的 CSS 选择器。
- **安全与隐私提示**：`codeReader.onlineSources` 与 `codeReader.onlineRequestTimeout` 仅在用户级生效，并在不受信任的工作区中自动禁用在线拉取，防止恶意仓库通过 `.vscode/settings.json` 注入书源或请求头。请勿在书源 `headers` 中明文写入敏感 Cookie 或 Token，以免随 VS Code Settings Sync 同步。
- **内容与版权声明**：本扩展仅作为本地阅读与通用网页解析工具，按用户自行输入的网址或规则在本地发起请求，不提供、不存储也不分发任何小说资源。请仅用于合法合规且已获授权的公开阅读内容，并遵守目标站点的服务条款与当地法律法规。

如果已安装 `HGT158.code-reader` 或 `Guichen.code-reader` 测试包，请先禁用旧扩展，再安装 `Guichen.moyu-code-reader` 并重新导入书籍。已使用 `Guichen.moyu-code-reader` 的读者可以直接升级，原书架和阅读进度会自动保留。

## 快捷键

在编辑器标签页里，先点一下正文再使用键盘翻页。点击正文左侧留白可翻到上一页，点击右侧留白可翻到下一页。

跨章时如果提示无法翻页，当前页会保留。再翻一次即可重试，也可以用目录跳转。

- **J / ↓** 向下滚动，**K / ↑** 向上滚动。分页视图中向对应方向翻页。
- **空格 / Page Down** 向后翻页，**Shift＋空格 / Page Up** 向前翻页。
- **[ / ←** 上一章或上一页，**] / →** 下一章或下一页。
- **Alt＋Q** 在阅读内容和 TypeScript 代码遮罩之间切换。

## 设置

在 VS Code 设置中搜索 `codeReader`，可调整字号、行高、正文宽度、插图显示和标签页标题，也可以选择编辑器标签页中的滚动或分页布局。命令面板中的 **CodeReader: 切换阅读风格**（**CodeReader: Switch Display Mode**）可快速切换正文样式。

对于可重排版的电子书，`codeReader.hideImages` 默认淡化封面和插图。鼠标悬停时，图片会按阅读区大小放大并恢复亮度。

`codeReader.language` 默认使用简体中文，也可切换为 English。书架、阅读器和扩展对话框会立即更新。命令面板里的命令名称和设置说明跟随 VS Code 的显示语言。

## 数据与支持

本地书正文从原始文件读取；在线书章节目录与已读章节缓存保存在 VS Code 扩展存储目录（`globalStorageUri`）中，书架元数据与阅读进度保存在扩展状态中。移除在线书籍时会自动清理对应目录与章节缓存。扩展不上传用户数据，也不发送使用统计。

遇到导入、翻页或进度恢复问题，可以先查看[使用帮助与反馈](SUPPORT.md)。

## 开发

```sh
npm ci
npm test
npm run lint
npm run build
npx @vscode/vsce package
```

在本仓库按 **F5** 启动扩展开发窗口。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。阅读引擎使用 [foliate-js](https://github.com/johnfactotum/foliate-js)，构建时会将其源码和[上游 MIT 许可证](vendor/foliate-js/LICENSE)一起复制到扩展的运行目录。
