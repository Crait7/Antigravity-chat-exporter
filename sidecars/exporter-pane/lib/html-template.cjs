'use strict';

const { escapeHtml, renderMarkdownToHtml } = require('./markdown.cjs');

const THEMES = {
  light: {
    pageBg: '#F1F5F9',
    cardBg: '#FFFFFF',
    text: '#0F172A',
    muted: '#64748B',
    border: '#E2E8F0',
    accent: '#2563EB',
    promptBg: '#EFF6FF',
    promptBorder: '#BFDBFE',
    codeBg: '#0F172A',
    codeHeaderBg: '#1E293B',
    codeText: '#E2E8F0',
    inlineCodeBg: '#F1F5F9',
    inlineCodeText: '#BE185D',
    tableHeadBg: '#F8FAFC',
    quoteBg: '#F8FAFC',
  },
  warm: {
    pageBg: '#EFEAE1',
    cardBg: '#FAF8F4',
    text: '#292524',
    muted: '#78716C',
    border: '#E5DEC9',
    accent: '#C2410C',
    promptBg: '#F5EFE6',
    promptBorder: '#DECBA8',
    codeBg: '#231F1D',
    codeHeaderBg: '#322C29',
    codeText: '#F5EFE6',
    inlineCodeBg: '#EFE8DC',
    inlineCodeText: '#9A3412',
    tableHeadBg: '#F3EDE2',
    quoteBg: '#F5F0E6',
  },
  dark: {
    pageBg: '#0B1120',
    cardBg: '#111827',
    text: '#E5E7EB',
    muted: '#94A3B8',
    border: '#1F2937',
    accent: '#38BDF8',
    promptBg: '#172554',
    promptBorder: '#1D4ED8',
    codeBg: '#030712',
    codeHeaderBg: '#0F172A',
    codeText: '#E2E8F0',
    inlineCodeBg: '#1F2937',
    inlineCodeText: '#F472B6',
    tableHeadBg: '#1E293B',
    quoteBg: '#162032',
  },
};

function formatTime(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return isoStr;
  }
}

/**
 * 构建用于高清截图或矢量 PDF 打印的自包含 HTML 文档。
 */
function buildExportHtml({ title, segments, options = {} }) {
  const themeKey = THEMES[options.theme] ? options.theme : 'light';
  const t = THEMES[themeKey];
  const mode = options.mode === 'pdf' ? 'pdf' : 'image';
  const width = Math.min(1200, Math.max(540, Number(options.width) || (mode === 'pdf' ? 860 : 750)));
  const includePrompt = options.includePrompt !== false;
  const includeThinking = Boolean(options.includeThinking);
  const includeFooter = options.includeFooter !== false;

  const cards = [];
  let lastPrompt = null;

  for (const seg of segments) {
    const promptHtml =
      includePrompt && seg.prompt && seg.prompt !== lastPrompt
        ? `<div class="turn-prompt">
            <div class="role-badge role-user">USER</div>
            <div class="prompt-body">${renderMarkdownToHtml(seg.prompt)}</div>
          </div>`
        : '';
    if (includePrompt && seg.prompt) lastPrompt = seg.prompt;

    const thinkingHtml =
      includeThinking && seg.thinking
        ? `<div class="turn-thinking">
            <div class="thinking-label">思考摘要</div>
            <div class="thinking-body">${escapeHtml(seg.thinking).replace(/\n/g, '<br />')}</div>
          </div>`
        : '';

    const metaParts = [
      `#${seg.segmentIndex}`,
      seg.model || '',
      formatTime(seg.createdAt),
    ].filter(Boolean);

    cards.push(`
      <section class="turn-section" data-export-block="turn">
        ${promptHtml}
        <article class="turn-assistant">
          <div class="assistant-meta">
            <span class="role-badge role-ai">ANTIGRAVITY</span>
            <span class="meta-text">${escapeHtml(metaParts.join(' · '))}</span>
          </div>
          ${thinkingHtml}
          <div class="md-body">${renderMarkdownToHtml(seg.content)}</div>
        </article>
      </section>
    `);
  }

  const nowStr = formatTime(new Date().toISOString());
  const footerHtml = includeFooter
    ? `<footer class="doc-footer">
        <span>Exported by Antigravity Chat Exporter</span>
        <span>${escapeHtml(nowStr)}</span>
      </footer>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title || 'Antigravity Conversation Export')}</title>
<style>
  :root {
    --page-bg: ${t.pageBg};
    --card-bg: ${t.cardBg};
    --text: ${t.text};
    --muted: ${t.muted};
    --border: ${t.border};
    --accent: ${t.accent};
    --prompt-bg: ${t.promptBg};
    --prompt-border: ${t.promptBorder};
    --code-bg: ${t.codeBg};
    --code-header-bg: ${t.codeHeaderBg};
    --code-text: ${t.codeText};
    --inline-code-bg: ${t.inlineCodeBg};
    --inline-code-text: ${t.inlineCodeText};
    --table-head-bg: ${t.tableHeadBg};
    --quote-bg: ${t.quoteBg};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: ${mode === 'pdf' ? 'var(--card-bg)' : 'var(--page-bg)'};
    color: var(--text);
    font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
    font-size: 15px;
    line-height: 1.72;
    -webkit-font-smoothing: antialiased;
    word-break: break-word;
  }
  .canvas {
    width: ${mode === 'pdf' ? '100%' : `${width}px`};
    margin: 0 auto;
    padding: ${mode === 'pdf' ? '0' : '24px'};
  }
  .card-shell {
    background: var(--card-bg);
    border: ${mode === 'pdf' ? 'none' : '1px solid var(--border)'};
    border-radius: ${mode === 'pdf' ? '0' : '18px'};
    box-shadow: ${mode === 'pdf' ? 'none' : '0 14px 36px rgba(15, 23, 42, 0.12)'};
    overflow: hidden;
  }
  .doc-header {
    padding: 20px 28px 16px;
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
  }
  .doc-title {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--text);
  }
  .doc-count {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }
  .doc-body {
    padding: 20px 28px 24px;
    display: flex;
    flex-direction: column;
    gap: 22px;
  }
  .turn-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .turn-section + .turn-section {
    padding-top: 20px;
    border-top: 1px dashed var(--border);
  }
  .turn-prompt {
    background: var(--prompt-bg);
    border: 1px solid var(--prompt-border);
    border-radius: 12px;
    padding: 12px 16px;
    break-inside: avoid;
  }
  .role-badge {
    display: inline-block;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 2px 7px;
    border-radius: 999px;
    margin-bottom: 6px;
  }
  .role-user {
    background: var(--accent);
    color: #FFFFFF;
  }
  .role-ai {
    background: var(--inline-code-bg);
    color: var(--accent);
    border: 1px solid var(--border);
    margin-bottom: 0;
  }
  .assistant-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;
  }
  .meta-text {
    font-size: 12px;
    color: var(--muted);
  }
  .turn-thinking {
    background: var(--quote-bg);
    border-left: 3px solid var(--muted);
    border-radius: 0 8px 8px 0;
    padding: 10px 14px;
    margin-bottom: 12px;
    font-size: 13px;
    color: var(--muted);
  }
  .thinking-label {
    font-weight: 600;
    margin-bottom: 4px;
    font-size: 12px;
  }
  .prompt-body > :first-child,
  .md-body > :first-child { margin-top: 0; }
  .prompt-body > :last-child,
  .md-body > :last-child { margin-bottom: 0; }

  .md-body h1, .md-body h2, .md-body h3, .md-body h4 {
    color: var(--text);
    line-height: 1.35;
    margin: 18px 0 8px;
    font-weight: 700;
    break-after: avoid;
  }
  .md-body h1 { font-size: 21px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  .md-body h2 { font-size: 18px; }
  .md-body h3 { font-size: 16px; }
  .md-body h4 { font-size: 15px; }
  .md-body p { margin: 8px 0; }
  .md-body ul, .md-body ol { margin: 8px 0; padding-left: 22px; }
  .md-body li { margin: 4px 0; }
  .md-body li.task-item { list-style: none; margin-left: -18px; display: flex; align-items: flex-start; gap: 8px; }
  .task-box {
    display: inline-flex; align-items: center; justify-content: center;
    width: 16px; height: 16px; margin-top: 4px; border-radius: 4px;
    border: 1.5px solid var(--muted); font-size: 11px; flex-shrink: 0;
  }
  .task-box.checked { background: var(--accent); border-color: var(--accent); color: #fff; }
  .md-body a { color: var(--accent); text-decoration: none; border-bottom: 1px dashed var(--accent); }
  .md-file-chip {
    display: inline-block; padding: 1px 6px; border-radius: 5px;
    background: var(--inline-code-bg); color: var(--accent);
    font-family: Consolas, "JetBrains Mono", monospace; font-size: 13px;
  }
  .md-body code {
    font-family: Consolas, "Cascadia Code", "JetBrains Mono", monospace;
    font-size: 13px;
    background: var(--inline-code-bg);
    color: var(--inline-code-text);
    padding: 1px 5px;
    border-radius: 5px;
  }
  .code-block {
    margin: 12px 0;
    border-radius: 10px;
    overflow: hidden;
    background: var(--code-bg);
    border: 1px solid rgba(148, 163, 184, 0.2);
    break-inside: avoid;
  }
  .code-header {
    background: var(--code-header-bg);
    padding: 5px 12px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.16);
    display: flex;
    justify-content: space-between;
  }
  .code-lang {
    font-family: Consolas, monospace;
    font-size: 11px;
    color: #94A3B8;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .code-block pre {
    margin: 0;
    padding: 12px 14px;
    overflow-x: hidden;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .code-block pre code {
    background: transparent;
    color: var(--code-text);
    padding: 0;
    font-size: 12.5px;
    line-height: 1.58;
  }
  .tok-comment { color: #64748B; font-style: italic; }
  .tok-string { color: #86EFAC; }
  .tok-keyword { color: #93C5FD; font-weight: 600; }
  .tok-key { color: #7DD3FC; }
  .tok-number { color: #FDBA74; }

  .table-wrap {
    margin: 12px 0;
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    break-inside: avoid;
  }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th, td { padding: 8px 11px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { background: var(--table-head-bg); font-weight: 600; }
  tr:last-child td { border-bottom: none; }

  blockquote {
    margin: 10px 0;
    padding: 8px 14px;
    background: var(--quote-bg);
    border-left: 3.5px solid var(--accent);
    border-radius: 0 8px 8px 0;
    color: var(--muted);
  }
  .md-alert {
    margin: 10px 0;
    padding: 10px 14px;
    border-radius: 8px;
    border-left: 4px solid var(--accent);
    background: var(--quote-bg);
    break-inside: avoid;
  }
  .md-alert-title { font-weight: 700; font-size: 12px; letter-spacing: 0.06em; margin-bottom: 4px; color: var(--accent); }
  .alert-warning { border-left-color: #D97706; }
  .alert-warning .md-alert-title { color: #D97706; }
  .alert-caution { border-left-color: #DC2626; }
  .alert-caution .md-alert-title { color: #DC2626; }
  .alert-tip { border-left-color: #059669; }
  .alert-tip .md-alert-title { color: #059669; }

  .md-math-inline {
    font-family: "Cambria Math", "Times New Roman", serif;
    font-style: italic;
    padding: 0 3px;
  }
  .md-math-block {
    margin: 12px 0;
    padding: 12px 16px;
    text-align: center;
    background: var(--quote-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
  }
  .md-image {
    max-width: 100%;
    height: auto;
    border-radius: 8px;
    border: 1px solid var(--border);
    margin: 8px 0;
  }
  hr { border: none; border-top: 1px solid var(--border); margin: 14px 0; }
  .doc-footer {
    padding: 12px 28px;
    border-top: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--muted);
  }
  @page {
    size: A4;
    margin: 12mm 11mm;
  }
  @media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .doc-header { padding: 4px 0 12px; }
    .doc-body { padding: 14px 0; }
    .doc-footer { padding: 10px 0 0; }
  }
</style>
</head>
<body>
  <main class="canvas">
    <div class="card-shell">
      <header class="doc-header">
        <h1 class="doc-title">${escapeHtml(title || 'Antigravity 对话导出')}</h1>
        <span class="doc-count">共 ${segments.length} 段</span>
      </header>
      <div class="doc-body">
        ${cards.join('\n')}
      </div>
      ${footerHtml}
    </div>
  </main>
</body>
</html>`;
}

module.exports = {
  THEMES,
  buildExportHtml,
};
