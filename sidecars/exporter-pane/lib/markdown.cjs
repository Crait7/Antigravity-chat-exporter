'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (/^(https?:|mailto:|file:|#)/i.test(url)) return url;
  if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(url)) return url;
  return '';
}

function resolveLocalImageDataUri(rawSrc) {
  const src = String(rawSrc || '').trim();
  if (!src) return '';
  if (/^(https?:|data:image\/)/i.test(src)) return src;

  let localPath = src;
  if (/^file:\/\//i.test(src)) {
    try {
      localPath = fileURLToPath(src);
    } catch {
      return '';
    }
  } else if (!path.isAbsolute(localPath)) {
    return '';
  }

  try {
    const stat = fs.statSync(localPath);
    // 限制单张本地图片内联体积不超过 8MB，防止内存膨胀
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return '';
    const ext = path.extname(localPath).toLowerCase();
    const mimeMap = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
    };
    const mime = mimeMap[ext];
    if (!mime) return '';
    const b64 = fs.readFileSync(localPath).toString('base64');
    return `data:${mime};base64,${b64}`;
  } catch {
    return '';
  }
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'def', 'default', 'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'from', 'function', 'if', 'import', 'in', 'interface', 'let', 'new',
  'null', 'None', 'pass', 'private', 'protected', 'public', 'raise', 'readonly', 'return',
  'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'True', 'False', 'try',
  'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'JOIN',
]);

/**
 * 轻量零依赖语法高亮（先做词法切分再 HTML 转义，确保安全不破坏代码内容）。
 */
function highlightCode(code, lang) {
  const normalizedLang = String(lang || '').toLowerCase().trim();
  const text = String(code ?? '');
  if (!text) return '';

  if (normalizedLang === 'json' || normalizedLang === 'jsonc') {
    const tokenRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) out += escapeHtml(text.slice(last, m.index));
      if (m[1]) {
        out += `<span class="tok-comment">${escapeHtml(m[1])}</span>`;
      } else if (m[2]) {
        const cls = m[3] ? 'tok-key' : 'tok-string';
        out += `<span class="${cls}">${escapeHtml(m[2])}</span>${escapeHtml(m[3] || '')}`;
      } else if (m[4]) {
        out += `<span class="tok-keyword">${escapeHtml(m[4])}</span>`;
      } else if (m[5]) {
        out += `<span class="tok-number">${escapeHtml(m[5])}</span>`;
      }
      last = tokenRe.lastIndex;
    }
    if (last < text.length) out += escapeHtml(text.slice(last));
    return out;
  }

  const tokenRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) out += escapeHtml(text.slice(last, m.index));
    if (m[1]) {
      // 仅对 # 注释语言（python/bash/yaml/powershell）高亮 #
      const isHashComment = m[1].startsWith('#');
      const allowHash = ['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'ps1', 'powershell', 'toml', 'dockerfile', ''].includes(normalizedLang);
      if (isHashComment && !allowHash) {
        out += escapeHtml(m[1]);
      } else {
        out += `<span class="tok-comment">${escapeHtml(m[1])}</span>`;
      }
    } else if (m[2]) {
      out += `<span class="tok-string">${escapeHtml(m[2])}</span>`;
    } else if (m[3]) {
      out += `<span class="tok-number">${escapeHtml(m[3])}</span>`;
    } else if (m[4]) {
      if (CODE_KEYWORDS.has(m[4])) {
        out += `<span class="tok-keyword">${escapeHtml(m[4])}</span>`;
      } else {
        out += escapeHtml(m[4]);
      }
    }
    last = tokenRe.lastIndex;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out;
}

/**
 * 渲染行内 Markdown 元素（代码、图片、链接、粗体、斜体、删除线、数学公式）。
 */
function renderInline(rawText) {
  const placeholders = [];
  const stash = (html) => {
    const key = `\u0000PH${placeholders.length}\u0000`;
    placeholders.push(html);
    return key;
  };

  let text = String(rawText ?? '');

  // 1. 行内代码 `...`
  text = text.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2. 图片 ![alt](src)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, alt, src, title) => {
    const resolved = resolveLocalImageDataUri(src);
    if (!resolved) {
      return stash(`<span class="md-img-fallback">[图片: ${escapeHtml(alt || src)}]</span>`);
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return stash(`<img class="md-image" src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}"${titleAttr} />`);
  });

  // 3. 链接 [label](href)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, label, href, title) => {
    const safeHref = sanitizeUrl(href);
    const renderedLabel = escapeHtml(label);
    if (!safeHref) return stash(renderedLabel);
    if (/^file:\/\//i.test(safeHref)) {
      return stash(`<span class="md-file-chip" title="${escapeHtml(safeHref)}">${renderedLabel}</span>`);
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return stash(`<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${renderedLabel}</a>`);
  });

  // 4. 转义字符处理（如 \$）
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!$])/g, (_, ch) => stash(escapeHtml(ch)));

  // 5. 行内数学 $...$ 或 \(...\)
  text = text.replace(/\\\((.+?)\\\)|\$([^\s$][^$\n]*?)\$/g, (_, m1, m2) => {
    const expr = m1 || m2;
    return stash(`<span class="md-math-inline">${escapeHtml(expr)}</span>`);
  });

  // 6. 转义剩余 HTML
  text = escapeHtml(text);

  // 7. 强调语法
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // 8. 自动链接裸 URL
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');

  // 9. 还原占位符
  text = text.replace(/\u0000PH(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || '');
  return text;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let current = '';
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line) {
  if (!line || !line.includes('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function parseTableAlignments(line) {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

const ALERT_META = {
  NOTE: { cls: 'alert-note', label: 'NOTE' },
  TIP: { cls: 'alert-tip', label: 'TIP' },
  IMPORTANT: { cls: 'alert-important', label: 'IMPORTANT' },
  WARNING: { cls: 'alert-warning', label: 'WARNING' },
  CAUTION: { cls: 'alert-caution', label: 'CAUTION' },
};

/**
 * 将 Markdown 字符串渲染为安全、结构化的 HTML。
 */
function renderMarkdownToHtml(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 围栏代码块 ``` 或 ````
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const fenceChar = fenceMarker[0];
      const fenceLen = fenceMarker.length;
      const lang = fenceMatch[2].trim().split(/\s+/)[0] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const rawCode = codeLines.join('\n');
      const badge = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : '';
      const highlighted = highlightCode(rawCode, lang);
      out.push(
        `<div class="code-block">${badge ? `<div class="code-header">${badge}</div>` : ''}<pre><code class="lang-${escapeHtml(lang || 'plain')}">${highlighted}</code></pre></div>`
      );
      continue;
    }

    // 独立数学块 $$...$$
    if (/^ {0,3}\$\$\s*$/.test(line)) {
      const mathLines = [];
      i += 1;
      while (i < lines.length && !/^ {0,3}\$\$\s*$/.test(lines[i])) {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(`<div class="md-math-block"><code>${escapeHtml(mathLines.join('\n'))}</code></div>`);
      continue;
    }

    // 标题 #..######
    const headingMatch = line.match(/^ {0,3}(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = headingMatch[2].replace(/\s+#+\s*$/, '');
      out.push(`<h${level}>${renderInline(content)}</h${level}>`);
      i += 1;
      continue;
    }

    // 水平分割线
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`)
        .join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(
          (row) =>
            `<tr>${headers
              .map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(row[idx] || '')}</td>`)
              .join('')}</tr>`
        )
        .join('')}</tbody>`;
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // 引用块与 GitHub Alerts
    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^ {0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}>\s?/, ''));
        i += 1;
      }
      const alertMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
      if (alertMatch) {
        const meta = ALERT_META[alertMatch[1].toUpperCase()];
        const bodyHtml = renderMarkdownToHtml(quoteLines.slice(1).join('\n'));
        out.push(`<div class="md-alert ${meta.cls}"><div class="md-alert-title">${meta.label}</div>${bodyHtml}</div>`);
      } else {
        out.push(`<blockquote>${renderMarkdownToHtml(quoteLines.join('\n'))}</blockquote>`);
      }
      continue;
    }

    // 有序 / 无序列表（支持缩进续行与任务列表）
    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const ordered = /^\d+\.$/.test(listMatch[2]);
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      while (i < lines.length) {
        const itemM = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!itemM) break;
        const itemOrdered = /^\d+\.$/.test(itemM[2]);
        if (itemOrdered !== ordered && itemM[1].length === listMatch[1].length) break;
        const itemLines = [itemM[3]];
        const baseIndent = itemM[1].length;
        i += 1;
        while (i < lines.length && lines[i].trim()) {
          const nextIsSibling = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+/);
          if (nextIsSibling && nextIsSibling[1].length <= baseIndent) break;
          if (!/^\s+/.test(lines[i])) break;
          itemLines.push(lines[i].trim());
          i += 1;
        }
        const itemText = itemLines.join('\n');
        const taskM = itemText.match(/^\[( |x|X)\]\s+([\s\S]*)$/);
        if (taskM) {
          const checked = taskM[1].toLowerCase() === 'x';
          items.push(
            `<li class="task-item"><span class="task-box ${checked ? 'checked' : ''}">${checked ? '✓' : ''}</span><span>${renderInline(taskM[2])}</span></li>`
          );
        } else {
          items.push(`<li>${renderInline(itemText).replace(/\n/g, '<br />')}</li>`);
        }
      }
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    // 普通段落
    const paraLines = [];
    while (i < lines.length && lines[i].trim()) {
      const cur = lines[i];
      if (
        /^ {0,3}(`{3,}|~{3,})/.test(cur) ||
        /^ {0,3}#{1,6}\s+/.test(cur) ||
        /^ {0,3}>\s?/.test(cur) ||
        /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(cur) ||
        /^(\s*)([-*+]|\d+\.)\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length) {
      out.push(`<p>${paraLines.map((p) => renderInline(p)).join('<br />')}</p>`);
    } else {
      i += 1;
    }
  }

  return out.join('\n');
}

module.exports = {
  escapeHtml,
  highlightCode,
  renderInline,
  renderMarkdownToHtml,
};
