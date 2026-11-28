<div align="center">
  <img src="dist/assets/yuansi-brand.png" width="420" alt="Ysneuro 元思科技">
  <h1>票据台 · Ysneuro</h1>
  <p>把零散票据整理成一份可核对、可追溯的报销材料。</p>
  <p><a href="https://sunnymark7.github.io/invoice-desk/">打开网页版</a> · <a href="https://github.com/Sunnymark7/invoice-desk/releases/latest">下载 Windows 版</a> · <a href="docs/known-issues.md">已知问题</a></p>
</div>

票据在本机解析，支持 **PDF、OFD、JPG、PNG、WebP**。浏览器打开即可使用，也提供 Windows 桌面版。当前发布者标识为 **Ysneuro**。

## 从导入到导出

导入票据 → 对照原件核对 → 调整顺序与配对 → 导出 PDF 和明细

![整理工作台：金额汇总、票据卡片与导出入口](docs/images/workbench.jpg)

*实际界面截图；全部票据、公司和号码均为虚构示例，不含用户真实发票。*

1. **导入或继续添加**：选择文件、拖入窗口，或按 `Ctrl+V` 粘贴图片。追加文件不会清掉已有批次。
2. **核对信息**：点击票面，检查金额、日期、类别、购买方和销售方；信息不全的项目保留待核对。
3. **排好顺序**：默认按导入顺序。可主动选择日期、金额、销售方排序，或拖动调整、自动配对相关凭证。
4. **导出材料**：整批合并，或只合并选中票据；明细支持查看、按需复制和 CSV 导出。

## 看原件，改数据

![票面核对：左侧原件，右侧识别字段](docs/images/original-review.jpg)

原件支持拖动、滚轮缩放、逆时针旋转及左右切换。识别数据放在票面旁边，修改后同步更新汇总。

- 合并 PDF 按发票拆分整理；多页属于同一张发票时整体保留，金额只算一次。
- 票号等证据用于去重；识别不确定时保留待核对，不从文件名猜金额。
- 分类优先看票面服务项目，打车发票不会因备注中出现酒店而优先归为住宿。
- 卡片大小、标题、销售方和日期可按需调整显示，票据滚动时顶部批次信息保持可见。

| 操作 | 作用范围 |
| --- | --- |
| 导出整批 PDF | 当前批次全部保留页面，包括附件，使用当前排列顺序 |
| 合并选中 | 仅导出选中票据，按当前排列顺序合并 |
| 替换整票 | 替换一张发票的全部保留页；保留位置，可撤销 |
| 票面叉号 | 只删除该页；可撤销 |
| 查看 / 导出明细 | 查看、选列复制或导出 CSV |
| 清空本批 | 清除本机批次和草稿，无法撤销；磁盘原文件不变 |

合并文件名：`导出时间-张数-总金额-合并发票.pdf`。附件不计入金额，多页同票不重复累计。

## 独立财务审查

![财务审查：票据列表、原件和财务字段并排核对](docs/images/finance-review.jpg)

财务页与整理页共用本机批次，可按专票、普票、铁路或航空客票筛选，逐票核对税率、不含税金额和税额，并导出财务明细。

**专票候选税额与财务确认抵扣额分开显示。** 候选数不等于已经满足抵扣条件；普通发票不自动抵扣，特殊凭证交由财务核定。

查验流程：打开税务总局官网 → 按要求填写查验字段及验证码 → 返回登记官方结果。当前未接入自动验真 API，OCR 和金额勾稽不能证明发票真实。

“下载未改动原文件”保留独立 PDF/OFD 的原始字节；“导出票面副本”用于人工核对，不能代替签名电子原票验真。

## Windows 下载与更新

从 [最新 Release](https://github.com/Sunnymark7/invoice-desk/releases/latest) 下载 `invoice-desk_版本号_x64-setup.exe` 并安装。网页版右上角也有下载入口。

- 每次启动桌面版都会检查更新；没有更新时右上角只显示版本号，有更新则弹窗提示。正在核对票据时，提示会等核对窗口关闭后再出现。
- 安装器使用 Ysneuro Logo，软件图标保持原样。首次安装优先选择可用的本机 D 盘：`D:\Ysneuro\InvoiceDesk`；没有可用 D 盘时使用当前用户的默认目录。升级保留原安装路径，也可手动选择。
- 展示更新说明、下载进度，并校验更新包签名。
- 安装前先保存完整本机批次；未保存的修改、正在识别或导出、草稿保存失败都会阻止安装。
- 安装时程序会退出并重新打开。0.2.0 没有更新功能，需要先手动安装支持更新的版本。

**发布者标识为 Ysneuro，更新包有 Tauri 签名。Windows Authenticode 证书签名尚未配置**，不能将发布者名称或更新签名理解为 Windows 已验证身份。[签名机制说明](https://v2.tauri.app/distribute/sign/windows/)

## 数据与当前边界

发票识别在本机运行。扫描件使用站内 PP-OCRv4 模型，失败时尝试本地中文 Tesseract；首次加载 OCR 资源约 41 MB。

原文件、人工修改和顺序自动保存到当前浏览器或桌面端的本机草稿中。网页与桌面端不自动同步；清除浏览器数据可能移除草稿，重要批次请及时导出。

新版标签页之间增加草稿版本检查，遇到冲突会阻止覆盖并提示先导出本页修改。更新后请刷新所有旧标签页，让保护在各窗口生效。

网页“今日访客”由不蒜子按访问 IP 和站点地址估算，不上传票据。桌面端及本机预览不参与统计。

今日访客会在北京时间跨日后自动刷新；独立成列的税率会结合票面不含税金额和税额进行校核。扫描件仍需人工核对，桌面应用内升级及原生保存的完整交互仍待验收。财务页面也不是角色权限系统。具体证据和建议见 [当前问题与验证边界](docs/known-issues.md)。

## 本机开发

需要 Node.js；Windows 打包还需要 Rust MSVC、Visual Studio C++ Build Tools 和 WebView2。

```powershell
npm ci
npm run dev
```

打开 `http://127.0.0.1:4173/`。

```powershell
npm run check       # 语法检查
npm test            # 本机回归
npm run desktop     # 桌面开发模式
```

签名构建前，设置 `TAURI_SIGNING_PRIVATE_KEY` 为现有私钥文件路径，并设置对应的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，然后运行：

```powershell
npm run desktop:build
node scripts/prepare-update.mjs <生成的安装包绝对路径>
```

安装包位于默认的 `src-tauri/target/release/bundle/nsis/`；设置 `CARGO_TARGET_DIR` 时以实际输出为准。准备脚本在忽略的 `delivery/update-版本号/` 生成 EXE、`.sig`、`latest.json` 和 `SHA256.txt`，不自动上传。

私钥须保存在仓库外并安全备份，后续版本沿用同一密钥。源码、文档在 `main`，网页由 GitHub Actions 发布到 Pages；安装包和更新清单通过 Releases 分发。不将用户发票、草稿或签名私钥上传到仓库。

## 项目与致谢

技术栈：原生 JavaScript、PDF.js、pdf-lib、本地 OCR、Tauri 2 / Rust。桌面主打包环境为 Windows x64，当前验收以桌面界面为主。

更新交互参考 [岛仔](https://github.com/Renly1994/xiaotang-daozai)，采用独立实现及 Tauri 官方 updater 插件。图标来自 Bootstrap Icons，许可见 [图标许可](dist/vendor/icons/LICENSE.txt)。
