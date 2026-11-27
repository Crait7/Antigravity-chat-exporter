---
name: chat-exporter
description: 打开 Chat Exporter 对话三合一导出侧边栏面板，将当前对话的任意单段或多段回复一键复制或导出为 Markdown、高清图片 PNG（支持长图切卡）或矢量 PDF 文件。
---

# Chat Exporter · 对话三合一导出

当用户希望把某段回复或整段对话复制/导出为 **Markdown**、**高清图片（PNG）** 或 **矢量 PDF 文件** 时：

1. 直接在回复中提供原生辅助面板一键胶囊链接：
   `[打开对话导出面板](sidecar://chat-exporter/exporter-pane/ui.html)`
2. 面板会自动锁定当前会话，纯离线只读本地 `transcript.jsonl`（0 Token 消耗），每段对话均提供：
   - **复制 MD**：直接复制原始 Markdown（可切换单段回复或问答成对）；
   - **复制图片 / 保存 PNG**：使用本机无头 Edge/Chrome 2x 高清渲染并写入剪贴板（支持 `4000px` 自动分页防压缩）；
   - **复制 PDF / 保存 PDF**：导出文字可选中的矢量 PDF，并将 PDF 文件写入系统剪贴板便于直接 `Ctrl+V` 发送。
3. 维护与体检指令（在项目仓库目录下执行）：
   - `node scripts/install.mjs --check` 检查本地插件安装与浏览器渲染依赖状态
   - `node scripts/install.mjs --install` 安装或更新插件到 `~/.gemini/config/plugins/chat-exporter`
   - `node scripts/install.mjs --uninstall` 干净卸载插件
