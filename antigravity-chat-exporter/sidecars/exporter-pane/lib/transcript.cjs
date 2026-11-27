'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_CANDIDATES = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isDirectory(targetPath) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(targetPath) {
  try {
    return fs.statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function resolveAppDataDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.ANTIGRAVITY_APP_DATA_DIR,
    ...APP_CANDIDATES.map((name) => path.join(os.homedir(), '.gemini', name)),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (isDirectory(path.join(dir, 'brain'))) {
      return dir;
    }
  }
  for (const dir of candidates) {
    if (isDirectory(dir)) {
      return dir;
    }
  }
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

function getTranscriptPaths(appDataDir, conversationId) {
  const safeId = String(conversationId || '').trim();
  if (!safeId || safeId.includes('..') || safeId.includes('/') || safeId.includes('\\')) {
    return null;
  }
  const logDir = path.join(appDataDir, 'brain', safeId, '.system_generated', 'logs');
  return {
    logDir,
    compactPath: path.join(logDir, 'transcript.jsonl'),
    fullPath: path.join(logDir, 'transcript_full.jsonl'),
  };
}

/**
 * 从原始 USER_INPUT 中提取干净的用户提问文本，剥离系统注入标签。
 */
function extractCleanUserText(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return '';

  const userReqMatch = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (userReqMatch) {
    return userReqMatch[1].trim();
  }

  // 纯系统通知消息不应被当作用户提问
  const stripped = rawContent
    .replace(/The following is a <SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();

  return stripped;
}

/**
 * 提取用户消息里的上传图片路径（若存在），供导出卡片提示或渲染。
 */
function extractUploadedImages(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return [];
  const metaMatch = rawContent.match(/<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/i);
  if (!metaMatch) return [];
  const images = [];
  const lines = metaMatch[1].split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*-\s+(.+\.(?:png|jpe?g|webp|gif))\s*$/i);
    if (m) images.push(m[1].trim());
  }
  return images;
}

function readFullTranscriptIndex(fullPath) {
  const byStep = new Map();
  if (!isFile(fullPath)) return byStep;
  const raw = fs.readFileSync(fullPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (typeof obj.step_index === 'number') {
        byStep.set(obj.step_index, obj);
      }
    } catch {
      // 忽略写入中的半截行
    }
  }
  return byStep;
}

/**
 * 解析单条会话 transcript.jsonl，返回按段落拆分的对话列表。
 */
function parseTranscriptFile(compactPath, fullPath) {
  if (!isFile(compactPath)) {
    return { messages: [], rawStepCount: 0, title: '' };
  }

  const raw = fs.readFileSync(compactPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  let fullIndex = null;

  const entries = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const truncated = Array.isArray(obj.truncated_fields) ? obj.truncated_fields : [];
    if (truncated.includes('content') && fullPath) {
      if (fullIndex === null) {
        fullIndex = readFullTranscriptIndex(fullPath);
      }
      const fullObj = fullIndex.get(obj.step_index);
      if (fullObj && typeof fullObj.content === 'string') {
        obj = { ...obj, content: fullObj.content, thinking: fullObj.thinking ?? obj.thinking };
      }
    }
    entries.push(obj);
  }

  const segments = [];
  let currentPrompt = '';
  let currentPromptTime = '';
  let currentPromptImages = [];
  let turnIndex = 0;
  let segmentIndex = 0;
  let firstUserTitle = '';

  for (const entry of entries) {
    if (entry.type === 'USER_INPUT' || entry.source === 'USER_EXPLICIT') {
      const cleaned = extractCleanUserText(entry.content);
      if (cleaned) {
        turnIndex += 1;
        currentPrompt = cleaned;
        currentPromptTime = entry.created_at || '';
        currentPromptImages = extractUploadedImages(entry.content);
        if (!firstUserTitle) {
          firstUserTitle = cleaned.replace(/\s+/g, ' ').slice(0, 80);
        }
      }
      continue;
    }

    if (entry.type === 'PLANNER_RESPONSE' && typeof entry.content === 'string' && entry.content.trim()) {
      segmentIndex += 1;
      const assistantMarkdown = entry.content.trim();
      const thinkingText = typeof entry.thinking === 'string' ? entry.thinking.trim() : '';

      segments.push({
        id: `seg-${entry.step_index ?? segmentIndex}`,
        segmentIndex,
        turnIndex: turnIndex || 1,
        stepIndex: entry.step_index ?? segmentIndex,
        prompt: currentPrompt,
        promptCreatedAt: currentPromptTime,
        promptImages: currentPromptImages,
        content: assistantMarkdown,
        thinking: thinkingText,
        model: entry.model || '',
        createdAt: entry.created_at || currentPromptTime || '',
        outputTokens: typeof entry.output_tokens === 'number' ? entry.output_tokens : null,
        preview: assistantMarkdown.replace(/\s+/g, ' ').slice(0, 140),
      });
    }
  }

  return {
    messages: segments,
    rawStepCount: entries.length,
    title: firstUserTitle || '未命名对话',
  };
}

function peekConversationTitle(compactPath) {
  try {
    const fd = fs.openSync(compactPath, 'r');
    const buf = Buffer.alloc(16384);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const chunk = buf.toString('utf8', 0, bytesRead);
    const lines = chunk.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
          const text = extractCleanUserText(obj.content);
          if (text) return text.replace(/\s+/g, ' ').slice(0, 72);
        }
      } catch {
        // 截断的最后一行忽略
      }
    }
  } catch {
    // 忽略读取异常
  }
  return '';
}

/**
 * 列出本地所有包含 transcript.jsonl 的对话（按更新时间倒序）。
 */
function listConversations(appDataDir, limit = 40) {
  const brainDir = path.join(appDataDir, 'brain');
  if (!isDirectory(brainDir)) return [];

  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    const convId = dirent.name;
    if (!UUID_RE.test(convId)) continue;
    const paths = getTranscriptPaths(appDataDir, convId);
    if (!paths || !isFile(paths.compactPath)) continue;

    try {
      const stat = fs.statSync(paths.compactPath);
      if (stat.size === 0) continue;
      results.push({
        id: convId,
        updatedAt: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        title: peekConversationTitle(paths.compactPath) || convId.slice(0, 8),
      });
    } catch {
      // 跳过无权或并发删除的目录
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, limit);
}

/**
 * 读取指定对话；若未指定 conversationId，自动回退到最近活跃会话。
 */
function loadConversation(appDataDir, requestedConversationId) {
  const conversations = listConversations(appDataDir, 50);
  let activeId = (requestedConversationId || '').trim();

  if (activeId) {
    const requestedPaths = getTranscriptPaths(appDataDir, activeId);
    if (!requestedPaths || !isFile(requestedPaths.compactPath)) {
      activeId = conversations[0]?.id || activeId;
    }
  } else {
    activeId = conversations[0]?.id || '';
  }

  if (!activeId) {
    return {
      conversationId: '',
      title: '',
      segments: [],
      conversations,
    };
  }

  const paths = getTranscriptPaths(appDataDir, activeId);
  const parsed = paths
    ? parseTranscriptFile(paths.compactPath, paths.fullPath)
    : { messages: [], title: '' };

  return {
    conversationId: activeId,
    title: parsed.title || activeId.slice(0, 8),
    segments: parsed.messages,
    conversations,
  };
}

/**
 * 将选中的一个或多个段落组装为标准 Markdown 文本。
 */
function composeMarkdown(segments, options = {}) {
  const includePrompt = options.includePrompt !== false;
  const includeThinking = Boolean(options.includeThinking);
  const includeMetadata = Boolean(options.includeMetadata);

  const blocks = [];
  let lastPrompt = null;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const parts = [];

    if (includeMetadata) {
      const meta = [
        `#${seg.segmentIndex}`,
        seg.model || null,
        seg.createdAt ? seg.createdAt.replace('T', ' ').replace('Z', ' UTC') : null,
      ].filter(Boolean);
      if (meta.length) {
        parts.push(`> ${meta.join(' · ')}`);
      }
    }

    if (includePrompt && seg.prompt && seg.prompt !== lastPrompt) {
      parts.push(`### 提问\n\n${seg.prompt}`);
      lastPrompt = seg.prompt;
    }

    if (includeThinking && seg.thinking) {
      const quotedThinking = seg.thinking
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n');
      parts.push(`<details>\n<summary>思考摘要</summary>\n\n${quotedThinking}\n\n</details>`);
    }

    if (includePrompt && segments.length > 1) {
      parts.push(`### 回复\n\n${seg.content}`);
    } else {
      parts.push(seg.content);
    }

    blocks.push(parts.join('\n\n'));
  }

  return blocks.join('\n\n---\n\n');
}

module.exports = {
  resolveAppDataDir,
  getTranscriptPaths,
  extractCleanUserText,
  parseTranscriptFile,
  listConversations,
  loadConversation,
  composeMarkdown,
};
