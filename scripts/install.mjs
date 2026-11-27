#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { detectBrowserExecutable } = require('../sidecars/exporter-pane/lib/renderer.cjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR_NAME = 'chat-exporter';

const ALLOWED_PLUGIN_FIELDS = new Set([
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

function parseArgs(argv) {
  const opts = { action: 'check', target: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--install') opts.action = 'install';
    else if (arg === '--check') opts.action = 'check';
    else if (arg === '--uninstall') opts.action = 'uninstall';
    else if (arg === '--target' && argv[i + 1]) {
      opts.target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.action = 'help';
    }
  }
  return opts;
}

function getDefaultInstallDir() {
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_DIR_NAME);
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function validateManifests(rootDir) {
  const issues = [];
  const pluginJsonPath = path.join(rootDir, 'plugin.json');
  const sidecarJsonPath = path.join(rootDir, 'sidecars', 'exporter-pane', 'sidecar.json');

  if (!fs.existsSync(pluginJsonPath)) {
    issues.push(`缺少 plugin.json: ${pluginJsonPath}`);
  } else {
    const manifest = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
    for (const key of Object.keys(manifest)) {
      if (!ALLOWED_PLUGIN_FIELDS.has(key)) {
        issues.push(`plugin.json 包含未在官方白名单内的顶层字段: ${key}`);
      }
    }
    if (!manifest.name || !manifest.description) {
      issues.push('plugin.json 缺少必填字段 name 或 description');
    }
  }

  if (!fs.existsSync(sidecarJsonPath)) {
    issues.push(`缺少 sidecar.json: ${sidecarJsonPath}`);
  } else {
    const sidecar = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
    if (!sidecar.has_web_ui) issues.push('sidecar.json 缺少 has_web_ui: true');
    const view = sidecar.ui_config?.views?.[0];
    if (!view || view.entrypoint !== 'SIDECAR_UI_ENTRYPOINT_AUX_PANE') {
      issues.push('sidecar.json 缺少 SIDECAR_UI_ENTRYPOINT_AUX_PANE 视图声明');
    }
  }

  return issues;
}

function runInstall(installDir) {
  const issues = validateManifests(REPO_ROOT);
  if (issues.length > 0) {
    console.error('[ERROR] 源码清单校验未通过：');
    for (const item of issues) console.error(`  - ${item}`);
    process.exit(1);
  }

  fs.mkdirSync(installDir, { recursive: true });
  const itemsToCopy = ['plugin.json', 'README.md', 'LICENSE', 'assets', 'skills', 'sidecars'];
  for (const item of itemsToCopy) {
    const src = path.join(REPO_ROOT, item);
    if (fs.existsSync(src)) {
      copyRecursive(src, path.join(installDir, item));
    }
  }

  // 将已安装目录下的 sidecar.json 中 command 写入当前 Node 绝对路径，避免子进程 PATH 丢失
  const installedSidecarJson = path.join(installDir, 'sidecars', 'exporter-pane', 'sidecar.json');
  const sidecarCfg = JSON.parse(fs.readFileSync(installedSidecarJson, 'utf8'));
  sidecarCfg.command = process.execPath.replace(/\\/g, '/');
  fs.writeFileSync(installedSidecarJson, `${JSON.stringify(sidecarCfg, null, 2)}\n`, 'utf8');

  console.log(`[OK] 已安装 Antigravity 插件到: ${installDir}`);
  console.log(`[OK] Sidecar Node 可执行路径: ${sidecarCfg.command}`);
  const browser = detectBrowserExecutable();
  console.log(browser ? `[OK] 已探测无头渲染浏览器: ${browser}` : '[WARN] 未探测到 Edge/Chrome，图片与 PDF 导出需先安装浏览器');
  console.log('[TIP] Antigravity 会自动发现新插件，你可以在右侧辅助面板 "+" 中打开「对话导出 (MD/图/PDF)」。');
}

function runCheck(installDir) {
  const repoIssues = validateManifests(REPO_ROOT);
  const installed = fs.existsSync(path.join(installDir, 'plugin.json'));
  const installIssues = installed ? validateManifests(installDir) : ['插件尚未安装到目标目录'];
  const browser = detectBrowserExecutable();

  console.log('=== Antigravity Chat Exporter 状态检查 ===');
  console.log(`Node.js 版本 : ${process.version}`);
  console.log(`源码清单校验 : ${repoIssues.length === 0 ? '通过' : `失败 (${repoIssues.join('; ')})`}`);
  console.log(`安装目标路径 : ${installDir}`);
  console.log(`本地安装状态 : ${installed && installIssues.length === 0 ? '已安装且清单有效' : installIssues.join('; ')}`);
  console.log(`无头渲染引擎 : ${browser || '未检测到（仅 Markdown 复制可用）'}`);

  if (installed) {
    const installedSidecar = JSON.parse(
      fs.readFileSync(path.join(installDir, 'sidecars', 'exporter-pane', 'sidecar.json'), 'utf8')
    );
    console.log(`Sidecar 命令 : ${installedSidecar.command}`);
  }

  if (repoIssues.length > 0) process.exit(1);
}

function runUninstall(installDir) {
  const normalized = path.resolve(installDir);
  if (path.basename(normalized) !== PLUGIN_DIR_NAME) {
    console.error(`[ERROR] 拒绝删除非 ${PLUGIN_DIR_NAME} 目录: ${normalized}`);
    process.exit(1);
  }
  if (!fs.existsSync(normalized)) {
    console.log(`[INFO] 插件目录不存在，无需卸载: ${normalized}`);
    return;
  }
  fs.rmSync(normalized, { recursive: true, force: true });
  console.log(`[OK] 已卸载插件目录: ${normalized}`);
}

const opts = parseArgs(process.argv.slice(2));
const installDir = opts.target || getDefaultInstallDir();

if (opts.action === 'help') {
  console.log('Usage: node scripts/install.mjs [--install | --check | --uninstall] [--target <dir>]');
} else if (opts.action === 'install') {
  runInstall(installDir);
} else if (opts.action === 'uninstall') {
  runUninstall(installDir);
} else {
  runCheck(installDir);
}
