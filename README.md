# CodeReader

在 VS Code 侧边栏和编辑器标签页阅读本地电子书。支持 EPUB、MOBI、AZW3、FB2、CBZ 和 TXT。TXT 自动识别 UTF-8、GBK 和 GB18030。

## 使用

1. 在 VS Code 1.96 或更新版本中运行 **Extensions: Install from VSIX...**，选择 `code-reader-0.0.3.vsix`。
2. 打开活动栏中的 **Code Scratchpad**，点击 **书架** 旁的 **＋**，导入本地电子书。
3. 展开书架条目查看目录，或点击阅读器中的 **在编辑器中打开**。同一本书的阅读位置在两端同步，重启后可恢复。
4. 用 **CodeReader: 切换阅读风格** 或 **CodeReader: Switch Display Mode** 切换代码注释、极简等宽或日志流样式。在设置中搜索 `codeReader` 可调整字号、行高、正文宽度、插图显示和标签页标题。

在设置里搜索 `codeReader.language` 可在 **简体中文** 和 **English** 之间切换，默认简体中文。书架、阅读器和扩展对话框会立即更新。命令面板里的命令名称和设置说明跟随 VS Code 的显示语言。

## 快捷键

在编辑器标签页里，先点一下正文再使用键盘翻页。点击正文左侧留白可翻到上一页，点击右侧留白可翻到下一页。

- **J / ↓** 向下滚动，**K / ↑** 向上滚动。分页视图中向对应方向翻页。
- **空格 / Page Down** 向后翻页，**Shift＋空格 / Page Up** 向前翻页。
- **[ / ←** 上一章或上一页，**] / →** 下一章或下一页。
- **Alt＋Q** 在阅读内容和 TypeScript 代码遮罩之间切换。

## 开发

```sh
npm ci
npm run lint
npm run build
npx @vscode/vsce package --skip-license
```

在本仓库按 **F5** 启动扩展开发窗口。阅读引擎使用 [foliate-js](https://github.com/johnfactotum/foliate-js)，构建时会将其源码及[上游 MIT 许可证](vendor/foliate-js/LICENSE)一起复制到扩展的运行目录。
