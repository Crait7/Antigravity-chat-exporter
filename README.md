# Antigravity Chat Exporter

**Antigravity 对话三合一导出侧边栏插件（Markdown / 高清图片 PNG / 矢量 PDF）**

一个面向 **Google Antigravity 2.0** 的零侵入、零外部运行依赖、0 Token 消耗的官方规范 `Plugin + Sidecar (aux_pane)` 扩展。打开辅助侧边栏即可自动锁定当前对话，让每段已完成的回复或多轮合并内容都能一键复制为 **Markdown**、**2x Retina 高清长图 PNG（支持防微信压缩自动切卡）** 或 **文字可选中的矢量 PDF 文件（直接写入剪贴板供 `Ctrl+V` 发送）**。

---

## 核心特性

- **官方规范，零侵入客户端**：基于 Antigravity `Plugin + Sidecar (SIDECAR_UI_ENTRYPOINT_AUX_PANE)` 机制，不修改 `app.asar` 或 `config.json`，官方版本升级永不失效。
- **0 Token 离线只读**：直接只读解析本地 `transcript.jsonl`（遇到超长截断时自动从 `transcript_full.jsonl` 按步号补全），绝不调用任何外部 API，不上传对话隐私。
- **每段对话三合一导出**：
  - **复制 MD / 下载 `.md`**：单段回复、问答成对或多选合并导出，可选是否附带用户提问与思考摘要。
  - **复制图片 / 下载 `.png`**：复用本机 Microsoft Edge / Chrome 无头 CDP 2x Retina 渲染，支持亮色纸张、暖纸质感、暗色极客 3 套导出主题；支持 `4000px` 智能边界分页切卡，防止微信/飞书压缩长图变糊。
  - **复制 PDF / 下载 `.pdf`**：生成文字可选中、带打印分页保护的矢量 PDF，并将 PDF 文件以系统文件对象（Windows `CF_HDROP` / macOS `POSIX file`）直接写入剪贴板，切到聊天框或文件夹按 `Ctrl+V` 即可发送文件。
- **零外部运行时依赖**：全部服务端与渲染逻辑基于 Node.js 内置标准库编写，克隆后无需 `npm install` 即可安装运行。

---

## 环境要求

- **Node.js** `>= 18`（推荐 `>= 22`，可启用原生 CDP 精准高度测量与自动分页切卡；低版本自动降级为 CLI 渲染模式）
- **Microsoft Edge / Google Chrome / Chromium**（用于图片与 PDF 渲染；Windows 10/11 默认自带 Edge，也可通过环境变量 `ANTIGRAVITY_EXPORTER_BROWSER` 手动指定浏览器路径）

---

## 快速安装

1. 克隆或下载本仓库到本地。
2. 在仓库根目录执行一键安装脚本：
   ```bash
   node scripts/install.mjs --install
   ```
   安装脚本会将插件文件同步至 `~/.gemini/config/plugins/chat-exporter`，并自动写入本机 Node.js 绝对路径，避免子进程找不到 PATH。
3. 运行体检确认状态：
   ```bash
   node scripts/install.mjs --check
   ```
4. 在 Antigravity 右侧辅助面板点击 `+` 选择 **「对话导出 (MD/图/PDF)」**，或在对话中输入“打开对话导出面板”通过胶囊一键唤出。

### 卸载
```bash
node scripts/install.mjs --uninstall
```

---

## 项目架构

```text
antigravity-chat-exporter/
├── plugin.json                              # Antigravity 插件清单（严格白名单字段）
├── package.json                             # 脚本与环境声明（零运行时依赖）
├── assets/logo.svg                          # 亮/暗主题矢量插件图标
├── skills/chat-exporter/SKILL.md            # 对话内唤出 sidecar:// 胶囊技能
├── sidecars/exporter-pane/
│   ├── sidecar.json                         # AUX_PANE 侧边栏声明
│   ├── server.cjs                           # 本地 loopback HTTP 服务与 Token 校验
│   ├── ui.html                              # 侧边栏交互界面（自动同步宿主亮暗主题）
│   └── lib/
│       ├── transcript.cjs                   # 会话扫描与 transcript.jsonl 截断补全解析
│       ├── markdown.cjs                     # 离线 Markdown 转 HTML + 轻量语法高亮
│       ├── html-template.cjs                # 三套卡片主题与打印分页 CSS 模板
│       ├── renderer.cjs                     # 无头 Edge/Chrome CDP + CLI 双通道渲染引擎
│       └── clipboard.cjs                    # 跨平台文本 / PNG 图片 / PDF 文件剪贴板桥接
├── scripts/install.mjs                      # 跨平台安装 / 体检 / 卸载脚本
├── tests/exporter.test.mjs                  # Node 内置单元测试与端到端导出测试
└── .github/workflows/ci.yml                 # GitHub Actions 自动化验证
```

---

## 本地测试与手动推送到 GitHub

运行自动化测试（包含解析、Markdown 安全渲染、HTTP 鉴权与真实 PNG/PDF 渲染验收）：
```bash
npm test
```

如果你准备将本地仓库手动推送到自己的 GitHub 仓库（假设已安装 Git）：
```bash
git init
git add .
git commit -m "feat: initial release v0.1.0 of Antigravity Chat Exporter"
git branch -M main
git remote add origin https://github.com/<你的用户名>/antigravity-chat-exporter.git
git push -u origin main
git tag v0.1.0
git push origin v0.1.0
```
*(推送后可按需在 `plugin.json` 中补充 `"repository"` 与 `"homepage"` 指向你的仓库链接。)*

---

## 许可证

基于 [MIT License](./LICENSE) 开源。
