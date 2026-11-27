'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * 跨平台探测本机 Chromium 系无头浏览器（Edge / Chrome / Chromium）。
 */
function detectBrowserExecutable() {
  const envPath = (process.env.ANTIGRAVITY_EXPORTER_BROWSER || '').trim();
  if (envPath && isFile(envPath)) return envPath;

  const platform = process.platform;
  const candidates = [];

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/snap/bin/chromium'
    );
  }

  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

function httpRequestJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(new Error(`Invalid JSON from ${url}: ${raw.slice(0, 120)}`));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('DevTools HTTP timeout')));
    req.end();
  });
}

/**
 * 极简 CDP WebSocket 会话（基于 Node.js 原生 globalThis.WebSocket）。
 */
function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (typeof WS !== 'function') {
      return reject(new Error('Native WebSocket unavailable in this Node runtime'));
    }

    const ws = new WS(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();

    const cleanup = (err) => {
      for (const { reject: rej } of pending.values()) {
        rej(err || new Error('CDP connection closed'));
      }
      pending.clear();
    };

    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const id = nextId;
            nextId += 1;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP timeout: ${method}`));
            }, 30000);
            pending.set(id, {
              resolve: (val) => {
                clearTimeout(timer);
                res(val);
              },
              reject: (e) => {
                clearTimeout(timer);
                rej(e);
              },
            });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        waitEvent(method, timeoutMs = 15000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              listeners.delete(method);
              rej(new Error(`CDP event timeout: ${method}`));
            }, timeoutMs);
            listeners.set(method, (params) => {
              clearTimeout(timer);
              listeners.delete(method);
              res(params);
            });
          });
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      });
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject: rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          res(msg.result);
        }
      } else if (msg.method && listeners.has(msg.method)) {
        const cb = listeners.get(msg.method);
        cb(msg.params);
      }
    });

    ws.addEventListener('error', (err) => {
      cleanup(new Error(err?.message || 'CDP WebSocket error'));
      reject(new Error(err?.message || 'CDP WebSocket error'));
    });

    ws.addEventListener('close', () => cleanup(new Error('CDP socket closed')));
  });
}

async function withCdpPage(browserPath, fn) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exporter-cdp-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];

  const child = spawn(browserPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let cdp = null;
  try {
    const devToolsPort = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => reject(new Error('Timed out waiting for browser DevTools port')), 15000);
      const onData = (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)\//i);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      };
      child.stderr.on('data', onData);
      child.stdout.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (code ${code}): ${stderrBuf.slice(0, 300)}`));
      });
    });

    // 查找或新建一个干净页面目标
    let targets = await httpRequestJson(`http://127.0.0.1:${devToolsPort}/json/list`, 'GET');
    let pageTarget = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null;
    if (!pageTarget) {
      pageTarget = await httpRequestJson(`http://127.0.0.1:${devToolsPort}/json/new?about:blank`, 'PUT');
    }
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('No inspectable page target found');
    }

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    return await fn(cdp);
  } finally {
    if (cdp) cdp.close();
    try {
      child.kill('SIGTERM');
    } catch {}
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {}
    }, 300).unref?.();
  }
}

function runBrowserCli(browserPath, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    execFile(browserPath, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(`Browser CLI failed: ${err.message} ${stderr || ''}`.trim()));
      }
      resolve({ stdout, stderr });
    });
  });
}

function computeSafeSlices(totalHeight, maxSliceHeight, breakpoints) {
  if (!maxSliceHeight || maxSliceHeight <= 0 || totalHeight <= maxSliceHeight) {
    return [{ y: 0, height: Math.max(100, Math.ceil(totalHeight)) }];
  }

  const slices = [];
  const sortedBreaks = [...new Set(breakpoints.filter((b) => b > 0 && b < totalHeight))].sort((a, b) => a - b);
  let y = 0;

  while (y < totalHeight) {
    const idealEnd = Math.min(totalHeight, y + maxSliceHeight);
    if (idealEnd >= totalHeight) {
      slices.push({ y, height: Math.ceil(totalHeight - y) });
      break;
    }

    // 优先在安全块边界处分页，避免拦腰截断段落或代码块
    let chosenEnd = idealEnd;
    const minAcceptable = y + Math.floor(maxSliceHeight * 0.45);
    for (let idx = sortedBreaks.length - 1; idx >= 0; idx -= 1) {
      const bp = sortedBreaks[idx];
      if (bp <= idealEnd && bp >= minAcceptable) {
        chosenEnd = bp;
        break;
      }
    }
    const height = Math.max(100, Math.ceil(chosenEnd - y));
    slices.push({ y, height });
    y = chosenEnd;
  }

  return slices;
}

/**
 * 渲染导出 HTML 为 2x 高清 PNG（支持单长图或按 4000px 智能切卡）。
 */
async function renderHtmlToPng({ html, outputDir, baseName, width = 750, dpr = 2, splitHeight = 0 }) {
  const browserPath = detectBrowserExecutable();
  if (!browserPath) {
    throw new Error('未检测到本机 Microsoft Edge / Chrome / Chromium，请安装或设置环境变量 ANTIGRAVITY_EXPORTER_BROWSER');
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const tempHtml = path.join(os.tmpdir(), `agy-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
  fs.writeFileSync(tempHtml, html, 'utf8');
  const fileUrl = pathToFileURL(tempHtml).href;

  try {
    // 优先走原生 CDP，可精准测量页面高度、实现 2x Retina 零留白截图及智能分页
    if (typeof globalThis.WebSocket === 'function') {
      try {
        return await withCdpPage(browserPath, async (cdp) => {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width,
            height: 1000,
            deviceScaleFactor: dpr,
            mobile: false,
          });
          const loadWait = cdp.waitEvent('Page.loadEventFired', 15000);
          await cdp.send('Page.navigate', { url: fileUrl });
          await loadWait;

          // 等待字体就绪与布局稳定，并采集页面高度与内容块边界
          const evalRes = await cdp.send('Runtime.evaluate', {
            awaitPromise: true,
            returnByValue: true,
            expression: `(async () => {
              if (document.fonts && document.fonts.ready) {
                await document.fonts.ready;
              }
              await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
              const canvas = document.querySelector('.canvas') || document.body;
              const rect = canvas.getBoundingClientRect();
              const totalHeight = Math.ceil(Math.max(rect.height, document.documentElement.scrollHeight));
              const blocks = Array.from(document.querySelectorAll('.turn-section, .md-body > *, .code-block, .table-wrap'));
              const breaks = blocks.map(el => Math.round(el.getBoundingClientRect().top + window.scrollY));
              return { totalHeight, breaks };
            })()`,
          });

          const totalHeight = evalRes?.result?.value?.totalHeight || 1200;
          const breaks = evalRes?.result?.value?.breaks || [];
          const slices = computeSafeSlices(totalHeight, splitHeight, breaks);
          const files = [];

          for (let idx = 0; idx < slices.length; idx += 1) {
            const slice = slices[idx];
            const shot = await cdp.send('Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
              captureBeyondViewport: true,
              clip: {
                x: 0,
                y: slice.y,
                width,
                height: slice.height,
                scale: dpr,
              },
            });
            const suffix = slices.length > 1 ? `-part${idx + 1}` : '';
            const outFile = path.join(outputDir, `${baseName}${suffix}.png`);
            fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
            files.push({
              path: outFile,
              fileName: path.basename(outFile),
              width: width * dpr,
              height: slice.height * dpr,
              sizeBytes: fs.statSync(outFile).size,
            });
          }

          return { engine: 'cdp', browserPath, files };
        });
      } catch (cdpErr) {
        // CDP 不可用时降级为 CLI 截图
        const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exporter-cli-'));
        const outFile = path.join(outputDir, `${baseName}.png`);
        try {
          await runBrowserCli(browserPath, [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            `--user-data-dir=${profileDir}`,
            `--window-size=${width},1800`,
            `--force-device-scale-factor=${dpr}`,
            `--screenshot=${outFile}`,
            fileUrl,
          ]);
          return {
            engine: 'cli-fallback',
            fallbackReason: cdpErr.message,
            browserPath,
            files: [
              {
                path: outFile,
                fileName: path.basename(outFile),
                sizeBytes: fs.statSync(outFile).size,
              },
            ],
          };
        } finally {
          try {
            fs.rmSync(profileDir, { recursive: true, force: true });
          } catch {}
        }
      }
    }

    // 低版本 Node 无原生 WebSocket 时直接走 CLI
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exporter-cli-'));
    const outFile = path.join(outputDir, `${baseName}.png`);
    try {
      await runBrowserCli(browserPath, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${profileDir}`,
        `--window-size=${width},1800`,
        `--force-device-scale-factor=${dpr}`,
        `--screenshot=${outFile}`,
        fileUrl,
      ]);
      return {
        engine: 'cli',
        browserPath,
        files: [
          {
            path: outFile,
            fileName: path.basename(outFile),
            sizeBytes: fs.statSync(outFile).size,
          },
        ],
      };
    } finally {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {}
    }
  } finally {
    try {
      fs.rmSync(tempHtml, { force: true });
    } catch {}
  }
}

/**
 * 渲染导出 HTML 为文字可选中的矢量 PDF 文件。
 */
async function renderHtmlToPdf({ html, outputDir, baseName }) {
  const browserPath = detectBrowserExecutable();
  if (!browserPath) {
    throw new Error('未检测到本机 Microsoft Edge / Chrome / Chromium，请安装或设置环境变量 ANTIGRAVITY_EXPORTER_BROWSER');
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const tempHtml = path.join(os.tmpdir(), `agy-export-pdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
  const outFile = path.join(outputDir, `${baseName}.pdf`);
  fs.writeFileSync(tempHtml, html, 'utf8');
  const fileUrl = pathToFileURL(tempHtml).href;

  try {
    if (typeof globalThis.WebSocket === 'function') {
      try {
        return await withCdpPage(browserPath, async (cdp) => {
          const loadWait = cdp.waitEvent('Page.loadEventFired', 15000);
          await cdp.send('Page.navigate', { url: fileUrl });
          await loadWait;

          await cdp.send('Runtime.evaluate', {
            awaitPromise: true,
            expression: 'document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()',
          });

          const pdfRes = await cdp.send('Page.printToPDF', {
            printBackground: true,
            preferCSSPageSize: true,
            displayHeaderFooter: false,
          });
          fs.writeFileSync(outFile, Buffer.from(pdfRes.data, 'base64'));
          return {
            engine: 'cdp',
            browserPath,
            file: {
              path: outFile,
              fileName: path.basename(outFile),
              sizeBytes: fs.statSync(outFile).size,
            },
          };
        });
      } catch {
        // 降级到 CLI --print-to-pdf
      }
    }

    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-exporter-pdf-cli-'));
    try {
      await runBrowserCli(browserPath, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${profileDir}`,
        '--no-pdf-header-footer',
        '--print-to-pdf-no-header',
        `--print-to-pdf=${outFile}`,
        fileUrl,
      ]);
      return {
        engine: 'cli',
        browserPath,
        file: {
          path: outFile,
          fileName: path.basename(outFile),
          sizeBytes: fs.statSync(outFile).size,
        },
      };
    } finally {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {}
    }
  } finally {
    try {
      fs.rmSync(tempHtml, { force: true });
    } catch {}
  }
}

module.exports = {
  detectBrowserExecutable,
  computeSafeSlices,
  renderHtmlToPng,
  renderHtmlToPdf,
};
