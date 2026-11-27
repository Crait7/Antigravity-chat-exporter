'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const {
  resolveAppDataDir,
  loadConversation,
  composeMarkdown,
} = require('./lib/transcript.cjs');
const { buildExportHtml } = require('./lib/html-template.cjs');
const {
  detectBrowserExecutable,
  renderHtmlToPng,
  renderHtmlToPdf,
} = require('./lib/renderer.cjs');
const {
  copyTextToClipboard,
  copyImageToClipboard,
  copyFilesToClipboard,
  revealPathInFileManager,
} = require('./lib/clipboard.cjs');

const BIND_HOST = '127.0.0.1';
const DEFAULT_PORT = 8192;
const UI_HTML_PATH = path.join(__dirname, 'ui.html');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function safeFileSlug(title) {
  const cleaned = String(title || 'chat')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return cleaned || 'antigravity-chat';
}

function timestampTag() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

class ChatExporterServer {
  constructor(options = {}) {
    const envPort = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '', 10);
    this.port =
      options.port !== undefined
        ? options.port
        : Number.isFinite(envPort)
          ? envPort
          : DEFAULT_PORT;

    this.token =
      options.token ??
      process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ??
      process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ??
      process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ??
      '';

    this.appDataDir = resolveAppDataDir(options.appDataDir);
    const dataRoot =
      options.dataDir ||
      (process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '').trim() ||
      path.join(this.appDataDir, 'sidecar_data', 'chat-exporter-pane');
    this.dataDir = dataRoot;
    this.exportsDir = options.exportsDir || path.join(this.dataDir, 'exports');
    fs.mkdirSync(this.exportsDir, { recursive: true });
    this.server = null;
  }

  isAuthorized(req, urlObj) {
    if (!this.token) return true;
    const headerTok = String(req.headers['x-sidecar-token'] || '').trim();
    const queryTok = String(urlObj.searchParams.get('token') || '').trim();
    return headerTok === this.token || queryTok === this.token;
  }

  resolveSelectedSegments(body) {
    const state = loadConversation(this.appDataDir, body.conversationId);
    const requestedIds = Array.isArray(body.segmentIds) ? body.segmentIds : [];
    const selected =
      requestedIds.length > 0
        ? state.segments.filter((s) => requestedIds.includes(s.id))
        : state.segments.slice(-1);

    if (selected.length === 0) {
      throw new Error('未找到可导出的对话段落');
    }
    return { state, selected };
  }

  async handleRequest(req, res) {
    const urlObj = new URL(req.url || '/', `http://${BIND_HOST}:${this.port || DEFAULT_PORT}`);
    const pathname = urlObj.pathname;

    // 健康检查端点
    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, {
        ok: true,
        port: this.port,
        browser: Boolean(detectBrowserExecutable()),
      });
    }

    // 静态 UI 页面（注入 __SIDECAR_BOOT__ 与安全 token）
    if (req.method === 'GET' && (pathname === '/' || pathname === '/ui.html')) {
      const reqToken =
        urlObj.searchParams.get('token')?.trim() ||
        String(req.headers['x-sidecar-token'] || '').trim() ||
        this.token;
      const reqConvId =
        urlObj.searchParams.get('conversationId')?.trim() ||
        process.env.ANTIGRAVITY_CONVERSATION_ID ||
        '';
      const bootPayload = {
        token: reqToken || '',
        conversationId: reqConvId,
        platform: process.platform,
        browserPath: detectBrowserExecutable() || '',
        exportsDir: this.exportsDir,
      };
      const rawHtml = fs.readFileSync(UI_HTML_PATH, 'utf8');
      const bootScript = `<script>window.__SIDECAR_BOOT__ = ${JSON.stringify(bootPayload).replace(/</g, '\\u003c')};</script>`;
      const injected = rawHtml.includes('<!--SIDECAR_BOOT-->')
        ? rawHtml.replace('<!--SIDECAR_BOOT-->', bootScript)
        : rawHtml.replace('</head>', `${bootScript}</head>`);

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(injected);
      return;
    }

    // API 路由均需校验 token
    if (!this.isAuthorized(req, urlObj)) {
      return sendJson(res, 401, { error: 'Unauthorized sidecar token' });
    }

    // 1. 拉取当前会话段落与历史会话列表
    if (req.method === 'GET' && pathname === '/api/conversation') {
      const convId = urlObj.searchParams.get('conversationId') || '';
      const data = loadConversation(this.appDataDir, convId);
      return sendJson(res, 200, {
        ...data,
        browserDetected: Boolean(detectBrowserExecutable()),
        exportsDir: this.exportsDir,
      });
    }

    // 2. 导出 / 复制 Markdown
    if (req.method === 'POST' && pathname === '/api/export/markdown') {
      const body = await readJsonBody(req);
      const { state, selected } = this.resolveSelectedSegments(body);
      const markdown = composeMarkdown(selected, body.options || {});
      let copied = false;
      let clipboardError = '';

      if (body.copyToClipboard !== false) {
        try {
          await copyTextToClipboard(markdown);
          copied = true;
        } catch (err) {
          clipboardError = err.message;
        }
      }

      let savedFile = null;
      if (body.saveFile) {
        const baseName = `${safeFileSlug(state.title)}-${timestampTag()}`;
        const outPath = path.join(this.exportsDir, `${baseName}.md`);
        fs.writeFileSync(outPath, markdown, 'utf8');
        savedFile = {
          path: outPath,
          fileName: path.basename(outPath),
          downloadUrl: `/api/download?file=${encodeURIComponent(path.basename(outPath))}`,
        };
      }

      return sendJson(res, 200, {
        ok: true,
        markdown,
        copied,
        clipboardError,
        file: savedFile,
      });
    }

    // 3. 渲染高清图片 PNG 并可选写入系统剪贴板
    if (req.method === 'POST' && pathname === '/api/export/image') {
      const body = await readJsonBody(req);
      const { state, selected } = this.resolveSelectedSegments(body);
      const opts = body.options || {};
      const width = Math.min(1200, Math.max(540, Number(opts.width) || 750));
      const dpr = Math.min(3, Math.max(1, Number(opts.dpr) || 2));
      const splitHeight = Number(opts.splitHeight) > 0 ? Number(opts.splitHeight) : 0;

      const html = buildExportHtml({
        title: state.title,
        segments: selected,
        options: { ...opts, mode: 'image', width },
      });

      const baseName = `${safeFileSlug(state.title)}-s${selected[0].segmentIndex}-${timestampTag()}`;
      const result = await renderHtmlToPng({
        html,
        outputDir: this.exportsDir,
        baseName,
        width,
        dpr,
        splitHeight,
      });

      let copied = false;
      let copyMode = 'none';
      let clipboardError = '';
      if (body.copyToClipboard) {
        try {
          if (result.files.length === 1) {
            await copyImageToClipboard(result.files[0].path);
            copyMode = 'image';
          } else {
            await copyFilesToClipboard(result.files.map((f) => f.path));
            copyMode = 'files';
          }
          copied = true;
        } catch (err) {
          clipboardError = err.message;
        }
      }

      return sendJson(res, 200, {
        ok: true,
        engine: result.engine,
        copied,
        copyMode,
        clipboardError,
        files: result.files.map((f) => ({
          ...f,
          downloadUrl: `/api/download?file=${encodeURIComponent(f.fileName)}`,
        })),
      });
    }

    // 4. 渲染矢量 PDF 并可选将 PDF 文件对象写入系统剪贴板（CF_HDROP）
    if (req.method === 'POST' && pathname === '/api/export/pdf') {
      const body = await readJsonBody(req);
      const { state, selected } = this.resolveSelectedSegments(body);
      const opts = body.options || {};

      const html = buildExportHtml({
        title: state.title,
        segments: selected,
        options: { ...opts, mode: 'pdf' },
      });

      const baseName = `${safeFileSlug(state.title)}-s${selected[0].segmentIndex}-${timestampTag()}`;
      const result = await renderHtmlToPdf({
        html,
        outputDir: this.exportsDir,
        baseName,
      });

      let copied = false;
      let clipboardError = '';
      if (body.copyToClipboard) {
        try {
          await copyFilesToClipboard([result.file.path]);
          copied = true;
        } catch (err) {
          clipboardError = err.message;
        }
      }

      return sendJson(res, 200, {
        ok: true,
        engine: result.engine,
        copied,
        clipboardError,
        file: {
          ...result.file,
          downloadUrl: `/api/download?file=${encodeURIComponent(result.file.fileName)}`,
        },
      });
    }

    // 5. 下载已导出的文件（严格限制在 exportsDir 内部）
    if (req.method === 'GET' && pathname === '/api/download') {
      const fileName = path.basename(urlObj.searchParams.get('file') || '');
      if (!fileName) return sendJson(res, 400, { error: 'Missing file name' });
      const target = path.resolve(this.exportsDir, fileName);
      if (!target.startsWith(path.resolve(this.exportsDir) + path.sep) || !fs.existsSync(target)) {
        return sendJson(res, 404, { error: 'Exported file not found' });
      }
      const ext = path.extname(fileName).toLowerCase();
      const mime =
        ext === '.pdf'
          ? 'application/pdf'
          : ext === '.png'
            ? 'image/png'
            : ext === '.md'
              ? 'text/markdown; charset=utf-8'
              : 'application/octet-stream';

      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(target).pipe(res);
      return;
    }

    // 6. 在文件管理器中打开导出目录或选中文件
    if (req.method === 'POST' && pathname === '/api/reveal') {
      const body = await readJsonBody(req);
      let target = this.exportsDir;
      if (body.fileName) {
        const candidate = path.resolve(this.exportsDir, path.basename(String(body.fileName)));
        if (candidate.startsWith(path.resolve(this.exportsDir) + path.sep) && fs.existsSync(candidate)) {
          target = candidate;
        }
      }
      await revealPathInFileManager(target);
      return sendJson(res, 200, { ok: true, path: target });
    }

    sendJson(res, 404, { error: 'Not Found' });
  }

  start() {
    if (this.server) return Promise.resolve(this.server);
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
        });
      });

      const listenOn = (port, allowFallback) => {
        srv.once('error', (err) => {
          if (err.code === 'EADDRINUSE' && allowFallback) {
            listenOn(0, false);
          } else {
            reject(err);
          }
        });
        srv.listen(port, BIND_HOST, () => {
          this.server = srv;
          const addr = srv.address();
          if (addr && typeof addr === 'object') {
            this.port = addr.port;
          }
          resolve(srv);
        });
      };

      const envLocked = Boolean((process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '').trim());
      listenOn(this.port, !envLocked && this.port !== 0);
    });
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}

if (require.main === module) {
  const instance = new ChatExporterServer();
  instance
    .start()
    .then(() => {
      console.log(`[chat-exporter] Listening on http://${BIND_HOST}:${instance.port}/ui.html`);
    })
    .catch((err) => {
      console.error('[chat-exporter] Fatal startup error:', err);
      process.exit(1);
    });

  const shutdown = () => {
    instance.stop().finally(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = {
  ChatExporterServer,
  safeFileSlug,
};
