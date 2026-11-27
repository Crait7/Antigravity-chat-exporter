# 贡献指南 (Contributing)

感谢你关注并参与 **Antigravity Chat Exporter** 的开发！

## 设计原则
1. **零外部运行时依赖**：`sidecars/exporter-pane/` 下后端与脚本仅使用 Node.js 内置标准库（`node:*`），确保用户克隆后无需额外安装依赖即可直接运行。
2. **零侵入官方客户端**：仅通过 Antigravity 官方 `Plugin + Sidecar (aux_pane)` 契约扩展能力，不修改 `app.asar` 或全局 `config.json`。
3. **离线与隐私优先**：仅以只读方式解析本地会话日志，不向外部服务上传任何对话内容。

## 本地开发与调试
1. 运行全量测试：
   ```bash
   npm test
   ```
2. 独立启动本地预览服务（自动探测或指定端口）：
   ```bash
   ANTIGRAVITY_SIDECAR_WEB_PORT=8192 node sidecars/exporter-pane/server.cjs
   ```
   随后在浏览器访问 `http://127.0.0.1:8192/ui.html` 即可调试前端界面。
3. 同步到本地 Antigravity 插件目录：
   ```bash
   node scripts/install.mjs --install
   node scripts/install.mjs --check
   ```

## 提交规范
- 建议使用 Conventional Commits（如 `feat:`、`fix:`、`docs:`、`test:`、`refactor:`）。
- 提交 PR 前请确保 `npm test` 与 `.github/workflows/ci.yml` 中的清单校验全部通过。
