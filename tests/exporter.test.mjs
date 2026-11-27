import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const {
  extractCleanUserText,
  parseTranscriptFile,
  loadConversation,
  composeMarkdown,
} = require('../sidecars/exporter-pane/lib/transcript.cjs');
const { renderMarkdownToHtml } = require('../sidecars/exporter-pane/lib/markdown.cjs');
const { buildExportHtml } = require('../sidecars/exporter-pane/lib/html-template.cjs');
const { detectBrowserExecutable, computeSafeSlices } = require('../sidecars/exporter-pane/lib/renderer.cjs');
const clipboard = require('../sidecars/exporter-pane/lib/clipboard.cjs');
const { ChatExporterServer } = require('../sidecars/exporter-pane/server.cjs');

test('plugin.json 与 sidecar.json 严格符合 Antigravity 官方规范', () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const allowed = new Set([
    'name',
    'displayName',
    'version',
    'description',
    'logo',
    'suggestedPrompts',
    'author',
    'homepage',
    'repository',
    'disabled',
  ]);
  for (const key of Object.keys(plugin)) {
    assert.ok(allowed.has(key), `发现非白名单顶层字段: ${key}`);
  }
  assert.equal(plugin.name, 'chat-exporter');
  assert.equal(plugin.suggestedPrompts.length, 3);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, plugin.logo)), 'logo 文件必须存在');

  const sidecar = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'exporter-pane', 'sidecar.json'), 'utf8')
  );
  assert.equal(sidecar.has_web_ui, true);
  assert.equal(sidecar.ui_config?.views?.[0]?.entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
  assert.equal(sidecar.ui_config?.views?.[0]?.path, '/ui.html');
});

test('transcript.cjs 能准确清洗用户输入、过滤系统消息并从 transcript_full.jsonl 补全截断正文', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exp-test-'));
  const convId = '11111111-2222-3333-4444-555555555555';
  const logDir = path.join(tmpRoot, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });

  const compactLines = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-11-27T14:00:00Z',
      content: '<USER_REQUEST>\n帮我总结表格与代码\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-27T14:00:05Z',
      model: 'gemini-4',
      tool_calls: [{ name: 'read_file', args: {} }],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'SYSTEM',
      type: 'USER_INPUT',
      created_at: '2026-11-27T14:00:06Z',
      content: 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>notice</SYSTEM_MESSAGE>',
    }),
    JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-27T14:00:10Z',
      model: 'gemini-4',
      content: '截断预览...',
      thinking: '简要思考过程',
      truncated_fields: ['content'],
    }),
  ];

  const fullLines = [
    ...compactLines.slice(0, 3),
    JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-27T14:00:10Z',
      model: 'gemini-4',
      content: '## 完整结论\n\n| 项目 | 状态 |\n| --- | --- |\n| 解析 | **通过** |\n\n```js\nconst ok = true;\n```',
      thinking: '完整思考过程',
    }),
  ];

  const compactPath = path.join(logDir, 'transcript.jsonl');
  const fullPath = path.join(logDir, 'transcript_full.jsonl');
  fs.writeFileSync(compactPath, compactLines.join('\n'), 'utf8');
  fs.writeFileSync(fullPath, fullLines.join('\n'), 'utf8');

  try {
    assert.equal(extractCleanUserText('<USER_REQUEST>\n你好\n</USER_REQUEST>'), '你好');
    const parsed = parseTranscriptFile(compactPath, fullPath);
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].prompt, '帮我总结表格与代码');
    assert.match(parsed.messages[0].content, /## 完整结论/);
    assert.equal(parsed.messages[0].thinking, '完整思考过程');

    const loaded = loadConversation(tmpRoot, convId);
    assert.equal(loaded.conversationId, convId);
    assert.equal(loaded.segments.length, 1);

    const md = composeMarkdown(loaded.segments, { includePrompt: true, includeThinking: true });
    assert.match(md, /### 提问/);
    assert.match(md, /<summary>思考摘要<\/summary>/);
    assert.match(md, /## 完整结论/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('markdown.cjs 正确渲染 GFM 表格、代码块、告警块并拦截 XSS', () => {
  const md = [
    '# 标题 <script>alert(1)</script>',
    '',
    '> [!TIP]',
    '> 优先复用开源组件',
    '',
    '- [x] 已完成任务',
    '- [ ] 待办任务',
    '',
    '| 名称 | 得分 |',
    '| :--- | ---: |',
    '| 表格 | `100` |',
    '',
    '[危险链接](javascript:alert(1)) [本地文件](file:///C:/demo/test.md)',
    '',
    '```json',
    '{"name": "chat-exporter", "ok": true, "count": 3}',
    '```',
  ].join('\n');

  const html = renderMarkdownToHtml(md);
  assert.ok(!html.includes('<script>'), '必须转义原始 script 标签');
  assert.ok(!html.includes('javascript:alert'), '必须过滤危险协议链接');
  assert.match(html, /md-alert alert-tip/);
  assert.match(html, /task-box checked/);
  assert.match(html, /text-align:right/);
  assert.match(html, /md-file-chip/);
  assert.match(html, /tok-key/);

  const fullDoc = buildExportHtml({
    title: '测试文档',
    segments: [{ segmentIndex: 1, prompt: '问一下', content: md, createdAt: '2026-11-27T14:00:00Z' }],
    options: { theme: 'warm', mode: 'image', width: 750 },
  });
  assert.match(fullDoc, /--card-bg: #FAF8F4/);
});

test('computeSafeSlices 能在块边界安全分页而不腰斩内容', () => {
  const slices = computeSafeSlices(9000, 4000, [800, 1900, 3600, 4200, 7400, 8100]);
  assert.equal(slices.length, 3);
  assert.deepEqual(slices[0], { y: 0, height: 3600 });
  assert.deepEqual(slices[1], { y: 3600, height: 3800 });
  assert.deepEqual(slices[2], { y: 7400, height: 1600 });
});

test('clipboard.cjs 导出所有跨平台剪贴板接口', () => {
  assert.equal(typeof clipboard.copyTextToClipboard, 'function');
  assert.equal(typeof clipboard.copyImageToClipboard, 'function');
  assert.equal(typeof clipboard.copyFilesToClipboard, 'function');
  assert.equal(typeof clipboard.revealPathInFileManager, 'function');
});

test('端到端 HTTP Sidecar 服务端 + 鉴权 + Markdown/PNG/PDF 真实渲染测试', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exp-e2e-'));
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const logDir = path.join(tmpRoot, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });

  const transcript = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-11-27T15:00:00Z',
      content: '<USER_REQUEST>\n请输出一段包含代码和表格的中文测试内容\n</USER_REQUEST>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-11-27T15:00:05Z',
      model: 'gemini-4-neon',
      content:
        '## 测试验收报告\n\n这是一段用于验证 **PNG 高清长图** 与 **矢量 PDF** 渲染能力的中文段落。\n\n| 格式 | 状态 |\n| :--- | :---: |\n| Markdown | 正常 |\n| PNG 2x | 正常 |\n| PDF 矢量 | 正常 |\n\n```js\nfunction hello(name) {\n  return `Hello, ${name}`;\n}\n```',
    }),
  ].join('\n');
  fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), transcript, 'utf8');

  const secretToken = 'test-secret-token-123';
  const server = new ChatExporterServer({
    port: 0,
    token: secretToken,
    appDataDir: tmpRoot,
    dataDir: path.join(tmpRoot, 'sidecar_data'),
  });

  await server.start();
  const baseUrl = `http://127.0.0.1:${server.port}`;

  try {
    // 1. 健康检查
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    // 2. 无 Token 必须返回 401
    const unauthRes = await fetch(`${baseUrl}/api/conversation`);
    assert.equal(unauthRes.status, 401);

    // 3. UI 页面注入 __SIDECAR_BOOT__
    const uiRes = await fetch(`${baseUrl}/ui.html?conversationId=${convId}&token=${secretToken}`);
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.match(uiHtml, /window\.__SIDECAR_BOOT__/);
    assert.match(uiHtml, new RegExp(convId));

    // 4. 拉取会话数据
    const convRes = await fetch(`${baseUrl}/api/conversation?conversationId=${convId}`, {
      headers: { 'X-Sidecar-Token': secretToken },
    });
    assert.equal(convRes.status, 200);
    const convData = await convRes.json();
    assert.equal(convData.segments.length, 1);
    const segId = convData.segments[0].id;

    // 5. 导出 Markdown 并验证下载
    const mdRes = await fetch(`${baseUrl}/api/export/markdown`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': secretToken,
      },
      body: JSON.stringify({
        conversationId: convId,
        segmentIds: [segId],
        copyToClipboard: false,
        saveFile: true,
      }),
    });
    assert.equal(mdRes.status, 200);
    const mdJson = await mdRes.json();
    assert.equal(mdJson.ok, true);
    assert.ok(mdJson.file?.fileName.endsWith('.md'));

    const dlMd = await fetch(`${baseUrl}${mdJson.file.downloadUrl}`, {
      headers: { 'X-Sidecar-Token': secretToken },
    });
    assert.equal(dlMd.status, 200);
    const dlText = await dlMd.text();
    assert.match(dlText, /测试验收报告/);

    // 6. 路径穿越防护校验
    const traversal = await fetch(`${baseUrl}/api/download?file=../../plugin.json`, {
      headers: { 'X-Sidecar-Token': secretToken },
    });
    assert.equal(traversal.status, 404);

    // 7. 若本机存在无头浏览器，真实校验 PNG 与 PDF 渲染产物二进制魔数
    const browser = detectBrowserExecutable();
    if (browser) {
      const pngRes = await fetch(`${baseUrl}/api/export/image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sidecar-Token': secretToken,
        },
        body: JSON.stringify({
          conversationId: convId,
          segmentIds: [segId],
          copyToClipboard: false,
          options: { theme: 'light', width: 750, dpr: 2, splitHeight: 4000 },
        }),
      });
      assert.equal(pngRes.status, 200);
      const pngJson = await pngRes.json();
      assert.equal(pngJson.ok, true);
      assert.ok(pngJson.files.length >= 1);
      const pngBytes = fs.readFileSync(pngJson.files[0].path);
      assert.ok(pngBytes.length > 2000, 'PNG 文件体积极小，可能渲染异常');
      assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], '必须为有效 PNG 魔数');

      const pdfRes = await fetch(`${baseUrl}/api/export/pdf`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sidecar-Token': secretToken,
        },
        body: JSON.stringify({
          conversationId: convId,
          segmentIds: [segId],
          copyToClipboard: false,
          options: { theme: 'light' },
        }),
      });
      assert.equal(pdfRes.status, 200);
      const pdfJson = await pdfRes.json();
      assert.equal(pdfJson.ok, true);
      const pdfBytes = fs.readFileSync(pdfJson.file.path);
      assert.ok(pdfBytes.length > 2000, 'PDF 文件体积极小，可能渲染异常');
      assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-', '必须为有效 PDF 魔数');
    }
  } finally {
    await server.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('install.mjs 支持安装到隔离目标目录、检查与卸载', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-install-test-'));
  const targetDir = path.join(tmpBase, 'chat-exporter');
  try {
    const installOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'install.mjs'), '--install', '--target', targetDir], {
      encoding: 'utf8',
    });
    assert.match(installOut, /\[OK\] 已安装 Antigravity 插件/);
    assert.ok(fs.existsSync(path.join(targetDir, 'plugin.json')));
    assert.ok(fs.existsSync(path.join(targetDir, 'sidecars', 'exporter-pane', 'server.cjs')));

    const installedSidecar = JSON.parse(
      fs.readFileSync(path.join(targetDir, 'sidecars', 'exporter-pane', 'sidecar.json'), 'utf8')
    );
    assert.equal(installedSidecar.command, process.execPath.replace(/\\/g, '/'));

    const checkOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'install.mjs'), '--check', '--target', targetDir], {
      encoding: 'utf8',
    });
    assert.match(checkOut, /已安装且清单有效/);

    execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'install.mjs'), '--uninstall', '--target', targetDir], {
      encoding: 'utf8',
    });
    assert.ok(!fs.existsSync(targetDir));
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
