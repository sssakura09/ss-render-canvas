const { app, BrowserWindow, session, ipcMain, clipboard, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.PORT || 43288);
const BASE_URL = `http://127.0.0.1:${PORT}`;
let serverProc = null;
let mainWindow = null;
let doubaoWebContents = null;
let ingestContext = { projectId: null, parentNodeId: null, engineLabel: '豆包 5.5', taskId: null };
let doubaoAutoSyncEnabled = true;
const seenDoubaoCloudUrls = new Set();
let doubaoPollTimer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkServerReady() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(800, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackendServer() {
  if (await checkServerReady()) return;
  serverProc = spawn(
    process.execPath.includes('Electron') ? 'node' : process.execPath,
    [path.join(__dirname, 'server.mjs')],
    {
      cwd: __dirname,
      env: { ...process.env, PORT: String(PORT) },
      stdio: 'ignore',
    }
  );
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    if (await checkServerReady()) return;
  }
}

function postJson(urlPath, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      `${BASE_URL}${urlPath}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            resolve({});
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function setupDoubaoPartition() {
  const doubaoSession = session.fromPartition('persist:doubao');
  const chromeUA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  doubaoSession.setUserAgent(chromeUA);

  // Intercept image downloads from embedded Doubao/Jimeng webview and drop straight onto canvas
  doubaoSession.on('will-download', (_event, item) => {
    const origName = item.getFilename() || `doubao_${Date.now()}.png`;
    const ext = path.extname(origName).toLowerCase();
    const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || item.getMimeType().startsWith('image/');
    const tmpDir = path.join(os.tmpdir(), 'render-canvas-downloads');
    fs.mkdirSync(tmpDir, { recursive: true });
    const savePath = path.join(tmpDir, `${Date.now()}_${origName}`);
    item.setSavePath(savePath);

    item.once('done', async (_e, state) => {
      if (state === 'completed' && isImage) {
        try {
          await postJson('/api/ingest-download', {
            filePath: savePath,
            filename: origName,
            projectId: ingestContext.projectId,
            parentNodeId: ingestContext.parentNodeId,
            engineLabel: ingestContext.engineLabel || '豆包 5.5',
          });
        } catch (err) {
          console.error('[RenderCanvas Desktop] ingest failed:', err);
        }
      }
    });
  });
}

// Focus the primary prompt input box in Doubao / Jimeng webview
async function focusComposerInWebview(wc) {
  return wc.executeJavaScript(`
    (() => {
      const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 100 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
        });
      if (!candidates.length) return { found: false };
      // Prefer the widest / bottom-most main prompt composer
      candidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
      });
      const target = candidates[0];
      target.focus();
      target.click();
      return { found: true, tag: target.tagName, placeholder: target.getAttribute('placeholder') || '' };
    })();
  `);
}

// Count current preview/uploaded images in composer area to verify if paste uploaded cleanly
async function countPreviewImages(wc) {
  return wc.executeJavaScript(`
    (() => {
      const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
        const src = img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        return r.width >= 28 && r.height >= 28 && (src.startsWith('blob:') || src.startsWith('data:') || src.includes('byteimg') || src.includes('tos-'));
      });
      return imgs.length;
    })();
  `);
}

// Fallback: attach files directly to <input type="file"> using Chromium CDP DOM.setFileInputFiles
async function uploadViaFileInputCDP(wc, filePaths) {
  let attachedHere = false;
  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attachedHere = true;
    }
    const { root } = await wc.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeIds } = await wc.debugger.sendCommand('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: 'input[type="file"]',
    });
    if (!nodeIds || nodeIds.length === 0) return { ok: false, reason: 'no_file_input' };

    // Prefer file input accepting images
    let chosenId = nodeIds[0];
    let supportsMultiple = false;
    for (const nid of nodeIds) {
      const { attributes } = await wc.debugger.sendCommand('DOM.getAttributes', { nodeId: nid });
      const attrMap = {};
      for (let i = 0; i < attributes.length; i += 2) {
        attrMap[attributes[i]] = attributes[i + 1];
      }
      const accept = (attrMap.accept || '').toLowerCase();
      if (accept.includes('image') || accept.includes('png') || accept.includes('jpg') || accept === '') {
        chosenId = nid;
        supportsMultiple = 'multiple' in attrMap;
        if (supportsMultiple) break;
      }
    }

    if (supportsMultiple || filePaths.length === 1) {
      await wc.debugger.sendCommand('DOM.setFileInputFiles', {
        nodeId: chosenId,
        files: filePaths,
      });
    } else {
      for (const fp of filePaths) {
        await wc.debugger.sendCommand('DOM.setFileInputFiles', {
          nodeId: chosenId,
          files: [fp],
        });
        await sleep(700);
      }
    }
    return { ok: true, count: filePaths.length };
  } catch (err) {
    return { ok: false, reason: err.message };
  } finally {
    if (attachedHere && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach();
      } catch {}
    }
  }
}

// Scan embedded Doubao / Jimeng page for high-res generated image URLs (cloud-only, zero local download!)
async function scanGeneratedImagesInWebview(wc) {
  if (!wc || wc.isDestroyed()) return [];
  return wc.executeJavaScript(`
    (() => {
      const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
        if (!img.complete) return false;
        const src = img.currentSrc || img.getAttribute('src') || '';
        if (!src || !src.startsWith('http')) return false;
        // Skip tiny icons, avatars, emojis, and composer input previews
        const nw = img.naturalWidth || 0;
        const nh = img.naturalHeight || 0;
        const r = img.getBoundingClientRect();
        if (nw < 512 || nh < 512 || r.width < 120 || r.height < 120) return false;
        // Exclude uploader preview thumbnails inside the prompt composer box
        if (img.closest('textarea, [contenteditable="true"], [class*="upload-preview"], [class*="attachment"]')) return false;
        // Skip obvious static marketing banners / logos
        const lower = src.toLowerCase();
        if (lower.includes('avatar') || lower.includes('logo') || lower.includes('icon')) return false;
        return true;
      });
      // Return in DOM order (latest generated image is typically last)
      return imgs.map((img) => ({
        url: img.currentSrc || img.getAttribute('src'),
        w: img.naturalWidth,
        h: img.naturalHeight,
        top: Math.round(img.getBoundingClientRect().top),
      }));
    })();
  `);
}

function startDoubaoAutoSyncWatcher(wc) {
  if (doubaoPollTimer) clearInterval(doubaoPollTimer);
  // Snapshot already-visible images so we don't spam old history on first open
  setTimeout(async () => {
    try {
      const initial = await scanGeneratedImagesInWebview(wc);
      for (const item of initial) seenDoubaoCloudUrls.add(item.url);
    } catch {}
  }, 2200);

  doubaoPollTimer = setInterval(async () => {
    if (!doubaoAutoSyncEnabled || !doubaoWebContents || doubaoWebContents.isDestroyed()) return;
    if (doubaoWebContents.isLoading()) return;
    try {
      const found = await scanGeneratedImagesInWebview(doubaoWebContents);
      const fresh = found.filter((item) => !seenDoubaoCloudUrls.has(item.url));
      if (fresh.length === 0) return;

      for (const item of fresh) {
        seenDoubaoCloudUrls.add(item.url);
        await postJson('/api/sync-cloud-image', {
          cloudUrl: item.url,
          engineLabel: ingestContext.engineLabel || '豆包 5.5',
          projectId: ingestContext.projectId,
          parentNodeId: ingestContext.parentNodeId,
          taskId: ingestContext.taskId || null,
        });
        // Clear taskId after first synced result for this run
        ingestContext.taskId = null;
      }
    } catch {
      // ignore transient navigation errors
    }
  }, 1800);
}

// In-page real File Paste / Drop upload (supports both local file paths and cloud URLs in RAM — zero local disk write!)
async function loadFilePayloads(sources) {
  const out = [];
  for (const src of sources) {
    if (!src) continue;
    if (/^https?:\/\//i.test(src)) {
      const resp = await fetch(src, { headers: { Referer: 'https://www.doubao.com/' } });
      if (!resp.ok) continue;
      const ct = resp.headers.get('content-type') || 'image/png';
      const ext = ct.includes('jpeg') || ct.includes('jpg') ? '.jpg' : ct.includes('webp') ? '.webp' : '.png';
      const buf = Buffer.from(await resp.arrayBuffer());
      out.push({ name: `cloud_${Date.now()}${ext}`, mime: ct.split(';')[0], b64: buf.toString('base64') });
    } else if (fs.existsSync(src)) {
      const ext = path.extname(src).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      out.push({ name: path.basename(src), mime, b64: fs.readFileSync(src).toString('base64') });
    }
  }
  return out;
}

async function uploadViaInPagePasteOrDrop(wc, sources) {
  const filePayloads = await loadFilePayloads(sources);
  if (!filePayloads.length) return { ok: false, reason: 'no_files' };

  return wc.executeJavaScript(`
    (async () => {
      const payloads = ${JSON.stringify(filePayloads)};
      const makeFiles = () => payloads.map((p) => {
        const bin = atob(p.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new File([bytes], p.name, { type: p.mime });
      });

      const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 100 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
        });
      candidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
      });
      const editor = candidates[0];
      if (!editor) return { ok: false, reason: 'no_editor' };

      editor.focus();
      editor.click();

      for (const file of makeFiles()) {
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        editor.dispatchEvent(ev);
        await new Promise((r) => setTimeout(r, 450));
      }
      return { ok: true, count: payloads.length, method: 'paste_event' };
    })();
  `);
}

async function uploadViaDropFallback(wc, sources) {
  const filePayloads = await loadFilePayloads(sources);
  if (!filePayloads.length) return { ok: false, reason: 'no_files' };

  return wc.executeJavaScript(`
    (async () => {
      const payloads = ${JSON.stringify(filePayloads)};
      const dt = new DataTransfer();
      for (const p of payloads) {
        const bin = atob(p.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], p.name, { type: p.mime }));
      }
      const editor = document.activeElement || document.querySelector('textarea, [contenteditable="true"]');
      const target = editor?.closest('form, [class*="input"], [class*="editor"], [class*="chat"]') || editor || document.body;
      target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return { ok: true, count: payloads.length };
    })();
  `);
}

// Try clicking the visible Generate / Send button in Doubao / Jimeng
async function clickGenerateButton(wc) {
  return wc.executeJavaScript(`
    (() => {
      const isVisibleEnabled = (el) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        const disabled = el.disabled || el.getAttribute('aria-disabled') === 'true' || st.pointerEvents === 'none' || Number(st.opacity) < 0.35;
        return r.width > 18 && r.height > 18 && st.visibility !== 'hidden' && st.display !== 'none' && !disabled;
      };
      const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisibleEnabled);

      // 1) Explicit Chinese Generate / Send labels
      const labelMatch = buttons.find((el) => {
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
        return /^(立即生成|开始生成|生成图片|生成|发送|创作)$/.test(txt);
      });
      if (labelMatch) {
        labelMatch.click();
        return { clicked: true, label: labelMatch.innerText?.trim() || 'btn' };
      }

      // 2) Send button by testid / class
      const sendBtn = buttons.find((el) => {
        const id = (el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.className || '').toString().toLowerCase();
        return id.includes('send') || id.includes('submit') || id.includes('generate');
      });
      if (sendBtn) {
        sendBtn.click();
        return { clicked: true, label: 'send-testid' };
      }

      // 3) Rightmost icon button inside the same composer card as the focused textarea/editor (Doubao circular up-arrow)
      const editor = document.querySelector('textarea, [contenteditable="true"], [role="textbox"]');
      if (editor) {
        let box = editor.parentElement;
        for (let i = 0; i < 6 && box; i++) {
          const r = box.getBoundingClientRect();
          if (r.width > 240 && r.height > 70 && r.height < 360) {
            const innerBtns = Array.from(box.querySelectorAll('button, [role="button"]')).filter(isVisibleEnabled);
            if (innerBtns.length >= 2) {
              innerBtns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
              innerBtns[0].click();
              return { clicked: true, label: 'composer-rightmost' };
            }
          }
          box = box.parentElement;
        }
      }
      return { clicked: false };
    })();
  `);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1560,
    height: 960,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0c0d10',
    title: 'SS Render Canvas',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 18 },
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  mainWindow.loadURL(BASE_URL);

  mainWindow.webContents.on('did-attach-webview', (_e, wc) => {
    doubaoWebContents = wc;
    startDoubaoAutoSyncWatcher(wc);
    wc.on('destroyed', () => {
      if (doubaoWebContents === wc) doubaoWebContents = null;
      if (doubaoPollTimer) {
        clearInterval(doubaoPollTimer);
        doubaoPollTimer = null;
      }
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http://') || url.startsWith('https://')) {
        wc.loadURL(url);
      }
      return { action: 'deny' };
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC: Auto-push Model Image + Reference Image (local OR cloud URL!) + Assembled Prompt into Doubao / Jimeng
ipcMain.handle('push-to-doubao', async (_e, payload) => {
  try {
    const { imagePaths = [], prompt = '', autoSubmit = false, taskId = null } = payload || {};
    const validSources = imagePaths.filter((p) => p && (/^https?:\/\//i.test(p) || fs.existsSync(p)));
    const localOnlyFiles = validSources.filter((p) => !/^https?:\/\//i.test(p));
    if (taskId) ingestContext.taskId = taskId;

    for (let i = 0; i < 15 && !doubaoWebContents; i++) {
      await sleep(250);
    }
    if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
      return { ok: false, error: '右侧豆包工作台尚未加载完成，请稍等 1 秒重试' };
    }

    const wc = doubaoWebContents;
    for (let i = 0; i < 20 && wc.isLoading(); i++) {
      await sleep(250);
    }

    // Snapshot existing generated images before sending so we detect the new output cleanly
    const existing = await scanGeneratedImagesInWebview(wc).catch(() => []);
    for (const item of existing) seenDoubaoCloudUrls.add(item.url);

    const focused = await focusComposerInWebview(wc);
    if (!focused?.found) {
      return {
        ok: false,
        needsLogin: true,
        error: '未找到输入框——请先在右侧完成豆包/即梦账号登录，进入生图界面后再点一次即可自动传图与填词！',
      };
    }

    let uploadedCount = 0;
    let uploadMethod = 'none';

    if (validSources.length > 0) {
      const beforeImgs = await countPreviewImages(wc).catch(() => 0);

      // Strategy 1: Native CDP DOM.setFileInputFiles (when all inputs are local files)
      if (localOnlyFiles.length === validSources.length) {
        const cdpRes = await uploadViaFileInputCDP(wc, localOnlyFiles);
        if (cdpRes.ok) {
          await sleep(900);
          const afterCdpImgs = await countPreviewImages(wc).catch(() => beforeImgs);
          if (afterCdpImgs > beforeImgs) {
            uploadedCount = cdpRes.count;
            uploadMethod = 'file_input';
          }
        }
      }

      // Strategy 2: In-page real File ClipboardEvent('paste') (works for BOTH local files and cloud URLs in RAM!)
      if (uploadedCount === 0) {
        await uploadViaInPagePasteOrDrop(wc, validSources);
        await sleep(900);
        const afterPasteImgs = await countPreviewImages(wc).catch(() => beforeImgs);
        if (afterPasteImgs > beforeImgs) {
          uploadedCount = validSources.length;
          uploadMethod = 'paste_event';
        }
      }

      // Strategy 3: In-page DragEvent('drop') fallback
      if (uploadedCount === 0) {
        await uploadViaDropFallback(wc, validSources);
        await sleep(900);
        uploadedCount = validSources.length;
        uploadMethod = 'drop_event';
      }
    }

    if (prompt) {
      await focusComposerInWebview(wc);
      wc.selectAll();
      await sleep(80);
      await wc.insertText(prompt);
      await sleep(250);
    }

    let submitted = false;
    if (autoSubmit) {
      await sleep(1200);
      const clickRes = await clickGenerateButton(wc).catch(() => ({ clicked: false }));
      submitted = Boolean(clickRes?.clicked);
    }

    return {
      ok: true,
      uploadedCount,
      uploadMethod,
      promptFilled: Boolean(prompt),
      submitted,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '自动推送失败' };
  }
});

ipcMain.handle('set-doubao-autosync', (_e, enabled) => {
  doubaoAutoSyncEnabled = Boolean(enabled);
  return { ok: true, enabled: doubaoAutoSyncEnabled };
});

ipcMain.handle('sync-latest-doubao', async () => {
  try {
    if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
      return { ok: false, error: '请先打开右侧豆包面板' };
    }
    const found = await scanGeneratedImagesInWebview(doubaoWebContents);
    if (!found.length) return { ok: false, error: '右侧豆包页面里暂未检测到已生成的大图' };
    const latest = found[found.length - 1];
    seenDoubaoCloudUrls.add(latest.url);
    const res = await postJson('/api/sync-cloud-image', {
      cloudUrl: latest.url,
      engineLabel: ingestContext.engineLabel || '豆包 5.5',
      projectId: ingestContext.projectId,
      parentNodeId: ingestContext.parentNodeId,
      taskId: ingestContext.taskId || null,
    });
    ingestContext.taskId = null;
    return { ok: true, node: res.node, duplicate: res.duplicate };
  } catch (err) {
    return { ok: false, error: err?.message || '同步失败' };
  }
});

ipcMain.handle('copy-image-to-clipboard', (_e, filePath) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: '文件不存在' };
    if (clipboard && typeof clipboard.writeImage === 'function') {
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) {
        clipboard.writeImage(img);
        return { ok: true };
      }
    }
    // macOS osascript fallback if clipboard.writeImage unavailable
    return { ok: false, error: '当前版本请直接用「一键自动传图 + 填词」' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('reveal-in-finder', (_e, filePath) => {
  if (filePath && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle('set-ingest-context', (_e, ctx) => {
  ingestContext = { ...ingestContext, ...(ctx || {}) };
  return { ok: true };
});

app.whenReady().then(async () => {
  await ensureBackendServer();
  setupDoubaoPartition();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (serverProc) {
    try {
      serverProc.kill();
    } catch {}
  }
  if (process.platform !== 'darwin') app.quit();
});
