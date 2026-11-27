# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-11-27

### Added
- Antigravity `Plugin + Sidecar (aux_pane)` 零侵入侧边栏插件结构，符合官方 `plugin.json` 与 `sidecar.json` 规范。
- 离线只读会话日志解析器：自动锁定当前 `conversationId`，支持 `transcript.jsonl` 与 `transcript_full.jsonl` 截断字段补全，并支持下拉切换历史会话。
- 三合一单段/多段导出能力：复制 Markdown、2x Retina 高清长图 PNG（含 `4000px` 智能分页切卡）、矢量 PDF 文件生成与系统剪贴板文件复制。
- 零外部运行时依赖的 Markdown 渲染与亮色/暗色/暖纸三套导出卡片模板，支持代码语法高亮、GFM 表格、引用告警块与本地图片内联。
- 跨平台无头浏览器（Edge/Chrome/Chromium）CDP + CLI 双通道渲染引擎与原生剪贴板桥接。
- 跨平台安装/检查/卸载脚本（`scripts/install.mjs`）、Node 原生单元测试与 GitHub Actions CI 工作流。
