'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

function runPowerShellEncoded(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', encoded],
      { timeout: 15000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(stderr?.trim() || err.message));
        }
        resolve(stdout.trim());
      }
    );
  });
}

function runCmd(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve(stdout.trim());
    });
    if (input !== undefined && child.stdin) {
      child.stdin.end(input);
    }
  });
}

function escapePsSingle(str) {
  return String(str).replace(/'/g, "''");
}

/**
 * 将 UTF-8 Markdown 文本写入系统剪贴板。
 */
async function copyTextToClipboard(text) {
  const content = String(text ?? '');
  if (process.platform === 'win32') {
    const tmpFile = path.join(os.tmpdir(), `agy-clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`);
    fs.writeFileSync(tmpFile, content, 'utf8');
    try {
      const script = `
        Add-Type -AssemblyName System.Windows.Forms
        $text = [System.IO.File]::ReadAllText('${escapePsSingle(tmpFile)}', [System.Text.UTF8Encoding]::new($false))
        [System.Windows.Forms.Clipboard]::SetText($text)
      `;
      await runPowerShellEncoded(script);
    } finally {
      try {
        fs.rmSync(tmpFile, { force: true });
      } catch {}
    }
    return;
  }

  if (process.platform === 'darwin') {
    await runCmd('pbcopy', [], content);
    return;
  }

  try {
    await runCmd('wl-copy', [], content);
  } catch {
    await runCmd('xclip', ['-selection', 'clipboard'], content);
  }
}

/**
 * 将单张 PNG 图片写入系统剪贴板（微信/飞书/文档可直接 Ctrl+V）。
 */
async function copyImageToClipboard(pngPath) {
  if (process.platform === 'win32') {
    const script = `
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $src = [System.Drawing.Image]::FromFile('${escapePsSingle(pngPath)}')
      try {
        $bmp = New-Object System.Drawing.Bitmap($src)
        [System.Windows.Forms.Clipboard]::SetImage($bmp)
      } finally {
        $src.Dispose()
      }
    `;
    await runPowerShellEncoded(script);
    return;
  }

  if (process.platform === 'darwin') {
    const safePath = pngPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await runCmd('osascript', ['-e', `set the clipboard to (read (POSIX file "${safePath}") as «class PNGf»)`]);
    return;
  }

  const bytes = fs.readFileSync(pngPath);
  try {
    await runCmd('wl-copy', ['--type', 'image/png'], bytes);
  } catch {
    await runCmd('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i', pngPath]);
  }
}

/**
 * 将一个或多个本地文件（如 PDF / 多张 PNG 卡片）作为文件对象写入剪贴板（CF_HDROP），可直接 Ctrl+V 发送文件。
 */
async function copyFilesToClipboard(filePaths) {
  const list = (Array.isArray(filePaths) ? filePaths : [filePaths]).filter(Boolean);
  if (list.length === 0) throw new Error('No files provided for clipboard copy');

  if (process.platform === 'win32') {
    const addLines = list.map((p) => `[void]$col.Add('${escapePsSingle(p)}')`).join('\n');
    const script = `
      Add-Type -AssemblyName System.Windows.Forms
      $col = New-Object System.Collections.Specialized.StringCollection
      ${addLines}
      [System.Windows.Forms.Clipboard]::SetFileDropList($col)
    `;
    await runPowerShellEncoded(script);
    return;
  }

  if (process.platform === 'darwin') {
    const first = list[0].replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    await runCmd('osascript', ['-e', `set the clipboard to POSIX file "${first}"`]);
    return;
  }

  const uris = list.map((p) => `file://${encodeURI(p)}`).join('\n');
  try {
    await runCmd('wl-copy', ['--type', 'text/uri-list'], `${uris}\n`);
  } catch {
    await runCmd('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list'], `${uris}\n`);
  }
}

/**
 * 在系统文件管理器中定位并高亮指定文件或目录。
 */
async function revealPathInFileManager(targetPath) {
  const resolved = path.resolve(targetPath);
  if (process.platform === 'win32') {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      execFile('explorer.exe', [resolved], { windowsHide: true });
    } else {
      execFile('explorer.exe', [`/select,${resolved}`], { windowsHide: true });
    }
    return;
  }
  if (process.platform === 'darwin') {
    execFile('open', ['-R', resolved]);
    return;
  }
  const dir = fs.statSync(resolved).isDirectory() ? resolved : path.dirname(resolved);
  execFile('xdg-open', [dir]);
}

module.exports = {
  copyTextToClipboard,
  copyImageToClipboard,
  copyFilesToClipboard,
  revealPathInFileManager,
};
