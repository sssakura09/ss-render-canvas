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
let doubaoFactory = null;
let ingestContext = { projectId: null, parentNodeId: null, engineLabel: '豆包 5.5', taskId: null };
let doubaoAutoSyncEnabled = true;
const seenDoubaoCloudUrls = new Set();
let doubaoPollTimer = null;

// Global state for active Doubao batch run (supports 1 combined message -> N output cards!)
const doubaoBatchQueue = [];
let doubaoBatchRunning = false;
let doubaoBatchCancelled = false;
let doubaoActiveTaskIds = [];
let doubaoActiveTaskId = null;
let doubaoActiveTaskResolved = false;
const recentlySubmittedDoubaoTaskIds = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function canonicalBaseKey(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/~tplv-[^/?#]+$/i, '')}`;
  } catch {
    return String(url);
  }
}

function isWatermarkedUrl(url) {
  const s = String(url || '');
  return /(?:lwm\d*|watermark)/i.test(s) && !/wm0/i.test(s);
}

function isThumbUrl(url) {
  return /cthumb|thumb/i.test(String(url || ''));
}

function cloudQualityRank(url) {
  return (!isThumbUrl(url) ? 10 : 0) + (!isWatermarkedUrl(url) ? 5 : 0);
}

function qualityKey(url) {
  return `${canonicalBaseKey(url)}|${isWatermarkedUrl(url) ? 'wm' : 'clean'}|${isThumbUrl(url) ? 'thumb' : 'full'}`;
}

function normalizeImageKey(url) {
  return canonicalBaseKey(url);
}

function getJson(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE_URL}${urlPath}`, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          resolve({});
        }
      });
    });
    req.on('error', reject);
  });
}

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


// Packaged Electron apps launched from Finder get a minimal PATH, so a bare
// spawn('node') throws ENOENT as an *async* 'error' event (try/catch cannot
// catch it) and crashes the main process. Resolve a real node binary by
// absolute path first (Homebrew /usr/local / nvm / volta / PATH dirs); as a
// last resort run the Electron binary itself as Node via
// ELECTRON_RUN_AS_NODE=1, which always exists. Every spawn gets an 'error'
// listener so a failed launch degrades to a log line, never a crash dialog.
function nodeLaunchCandidates() {
  const home = os.homedir();
  const fixed = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    path.join(home, '.local', 'bin', 'node'),
    path.join(home, '.volta', 'bin', 'node'),
    '/opt/local/bin/node',
  ];
  try {
    const nvmDir = path.join(home, '.nvm', 'versions', 'node');
    const versions = fs.readdirSync(nvmDir).sort().reverse();
    for (const v of versions) fixed.push(path.join(nvmDir, v, 'bin', 'node'));
  } catch {}
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (dir) fixed.push(path.join(dir, 'node'));
  }
  const seen = new Set();
  const candidates = [];
  for (const cmd of fixed) {
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    try { if (fs.existsSync(cmd)) candidates.push({ cmd, extraEnv: {} }); } catch {}
  }
  candidates.push({ cmd: process.execPath, extraEnv: { ELECTRON_RUN_AS_NODE: '1' } });
  return candidates;
}

async function spawnNodeServer({ args, cwd, env, detached = false, logLabel }) {
  for (const { cmd, extraEnv } of nodeLaunchCandidates()) {
    const proc = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(cmd, args, { cwd, env: { ...env, ...extraEnv }, stdio: 'ignore', detached });
      } catch (err) {
        console.error(`[${logLabel}] spawn ${cmd} threw:`, err);
        return resolve(null);
      }
      let settled = false;
      child.once('error', (err) => {
        // Persistent handler: an unhandled 'error' here is what crashed the
        // main process with "spawn node ENOENT".
        console.error(`[${logLabel}] spawn ${cmd} failed:`, err && err.message);
        if (!settled) { settled = true; resolve(null); }
      });
      child.once('spawn', () => { if (!settled) { settled = true; resolve(child); } });
    });
    if (proc) {
      if (detached) proc.unref();
      return proc;
    }
  }
  console.error(`[${logLabel}] could not start server with any node candidate`);
  return null;
}

async function ensureBackendServer() {
  if (await checkServerReady()) return;
  serverProc = await spawnNodeServer({
    args: [path.join(__dirname, 'server.mjs')],
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: String(PORT),
      PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
    },
    logLabel: 'SS Render Canvas',
  });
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
      const all = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'));
      const sized = all.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 100 && r.height >= 18 && !el.disabled;
      });
      const candidates = sized.filter((el) => {
        const st = getComputedStyle(el);
        return st.visibility !== 'hidden' && st.display !== 'none';
      });
      if (!candidates.length) {
        return {
          found: false,
          url: location.href,
          vis: document.visibilityState,
          hiddenCount: sized.length,
        };
      }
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

// Count preview/uploaded image thumbnails STRICTLY inside the composer box (never gallery/chat history!)
async function countPreviewImages(wc) {
  return wc.executeJavaScript(`
    (() => {
      const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width > 100 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
        });
      if (!candidates.length) return 0;
      candidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
      });
      const editor = candidates[0];
      let box = editor.parentElement;
      let composerBox = editor;
      for (let i = 0; i < 6 && box && box !== document.body; i++) {
        const r = box.getBoundingClientRect();
        if (r.width > 220 && r.height > 60 && r.height < 520) {
          composerBox = box;
        }
        box = box.parentElement;
      }
      const imgs = Array.from(composerBox.querySelectorAll('img')).filter((img) => {
        const src = img.currentSrc || img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        return r.width >= 24 && r.height >= 24 && (src.startsWith('blob:') || src.startsWith('data:') || src.includes('byteimg') || src.includes('tos-'));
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

// Scan embedded Doubao page STRICTLY for AI-generated assistant reply images (cloud-only, zero local download!)
// CRITICAL: Never scan /chat/create-image landing page Inspiration Gallery templates or user-sent upload bubbles!
async function scanGeneratedImagesInWebview(wc) {
  if (!wc || wc.isDestroyed()) return [];
  return wc.executeJavaScript(`
    (() => {
      const host = (location.hostname || '').toLowerCase();
      const pathname = (location.pathname || '').toLowerCase();
      const isDoubao = host.includes('doubao.com');

      if (isDoubao) {
        // 1) HARD BLOCK on /chat/create-image landing page (Inspiration Gallery masonry!) and homepage
        const isRealChatThread = /^\\/chat\\/\\d+/.test(pathname);
        const receiveContainers = Array.from(
          document.querySelectorAll('[data-testid*="receive_message"], [data-testid*="bot_message"], [class*="receive-message"], [class*="message-receive"], [class*="assistant-message"]')
        );
        if (!isRealChatThread && receiveContainers.length === 0) {
          return [];
        }
      }

      const isGalleryOrChrome = (el) => Boolean(
        el.closest(
          'textarea, [contenteditable="true"], header, nav, aside, ' +
          '[class*="upload"], [class*="attachment"], [class*="composer"], [class*="input-box"], [class*="editor"], ' +
          '[class*="sidebar"], [class*="sider"], [class*="inspiration"], [class*="gallery"], [class*="template"], ' +
          '[class*="recommend"], [class*="discover"], [class*="waterfall"], [class*="masonry"], [class*="plaza"], ' +
          '[class*="example"], [class*="suggest"], [class*="explore"], [class*="square"]'
        )
      );

      const isUserMessageBubble = (el) => {
        if (!el) return false;
        if (el.closest('[data-testid*="send_message"], [data-testid*="user_message"], [class*="send-message"], [class*="user-message"], [class*="message-send"], [class*="self-message"]')) {
          return true;
        }
        let cur = el.parentElement;
        for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
          const txt = (cur.innerText || '').trim();
          const hasUserPromptTag = txt.includes('【模型结构锁定】') || txt.includes('【设计要求】') || txt.includes('【参考约束');
          const hasReceiveTag = txt.includes('已生成') || Boolean(cur.querySelector('[data-testid*="receive_message"]'));
          if (hasUserPromptTag && !hasReceiveTag && txt.length < 3500) return true;
          cur = cur.parentElement;
        }
        return false;
      };

      const isInsideAssistantReply = (el) => {
        if (!isDoubao) return true;
        if (el.closest('[data-testid*="receive_message"], [data-testid*="bot_message"], [class*="receive-message"], [class*="message-receive"], [class*="assistant-message"]')) {
          return true;
        }
        // Fallback ONLY inside a real /chat/<digits> thread: image bubble must explicitly show "已生成" or assistant feedback controls
        if (!/^\\/chat\\/\\d+/.test(pathname)) return false;
        let cur = el.parentElement;
        for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
          const txt = (cur.innerText || '').trim();
          if (txt.includes('【模型结构锁定】') || txt.includes('【设计要求】')) return false;
          if (/已生成/.test(txt) && txt.length < 1200) return true;
          cur = cur.parentElement;
        }
        return false;
      };

      const isStillGeneratingCard = (img) => {
        const st = getComputedStyle(img);
        if (st.filter && st.filter.includes('blur')) return true;
        if (Number(st.opacity || 1) < 0.72) return true;
        const card = img.closest('[data-testid*="receive_message"], [data-testid*="image"], [class*="image-box"], [class*="image-card"], [class*="imagine"]');
        if (card) {
          const txt = (card.innerText || '');
          const inProgress = /(正在生成|图片生成中|努力生成中|绘制中|生成中\\.{0,3})/.test(txt);
          const done = /已生成/.test(txt);
          if (inProgress && !done) return true;
        }
        return false;
      };

      // Force eager decoding on any lazy-loaded images inside assistant replies so multi-image stacks don't stall off-screen
      for (const rc of document.querySelectorAll('[data-testid*="receive_message"], [data-testid*="bot_message"], [class*="receive-message"]')) {
        for (const lazyImg of rc.querySelectorAll('img[loading="lazy"]')) {
          try { lazyImg.loading = 'eager'; } catch {}
        }
      }

      const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
        if (!img.complete) return false;
        const src = img.currentSrc || img.getAttribute('src') || '';
        if (!src || !src.startsWith('http')) return false;

        const nw = img.naturalWidth || 0;
        const nh = img.naturalHeight || 0;
        const r = img.getBoundingClientRect();
        const st = getComputedStyle(img);
        if (st.visibility === 'hidden' || st.display === 'none') return false;

        // Support ultra-wide (2.6:1 / 3:1 / 4:1) panoramic renderings even inside a narrow 280px sidebar or multi-image grid,
        // while strictly requiring assistant-message context + >=200px long edge so icons/avatars (<=48px) never match.
        const maxDim = Math.max(nw, nh);
        const minDim = Math.min(nw, nh);
        if (maxDim < 200 || minDim < 64 || r.width < 36 || r.height < 20) return false;

        if (isGalleryOrChrome(img)) return false;

        // Skip avatars, logos, icons, emojis, skeletons (NOTE: keep "watermark" — Doubao CDN preview URLs include image_pre_watermark!)
        const lower = src.toLowerCase();
        if (/(avatar|logo|favicon|emoji|sticker|skeleton|placeholder|loading)/.test(lower)) return false;

        if (isUserMessageBubble(img)) return false;
        if (!isInsideAssistantReply(img)) return false;
        if (isStillGeneratingCard(img)) return false;

        return true;
      });

      const rankUrl = (u) => {
        const s = String(u || '');
        const isThumb = /cthumb|thumb/i.test(s);
        const isCleanStrong = /(?:wm0|ori_raw|raw_image|no_wm)/i.test(s);
        const isWm = /(?:lwm\\d*|watermark)/i.test(s) && !isCleanStrong;
        return (!isThumb ? 10 : 0) + (isCleanStrong ? 8 : !isWm ? 5 : 0);
      };

      const extractUuid = (u) => {
        const m = String(u || '').match(/rc_gen_image\\/([a-f0-9-]+)/i);
        return m ? m[1].toLowerCase() : '';
      };

      const scanObjectForCleanUrl = (obj, uuid, best, depth, seen) => {
        if (!obj || depth > 4 || seen.size > 140) return;
        if (typeof obj === 'string') {
          if (obj.startsWith('https://') && obj.includes('rc_gen_image/') && (!uuid || obj.toLowerCase().includes(uuid))) {
            const r = rankUrl(obj);
            if (r > best.rank) {
              best.url = obj;
              best.rank = r;
            }
          }
          return;
        }
        if (typeof obj !== 'object' || seen.has(obj)) return;
        seen.add(obj);
        if (Array.isArray(obj)) {
          const lim = Math.min(obj.length, 16);
          for (let i = 0; i < lim; i++) scanObjectForCleanUrl(obj[i], uuid, best, depth + 1, seen);
          return;
        }
        const keys = Object.keys(obj);
        const lim = Math.min(keys.length, 32);
        for (let i = 0; i < lim; i++) {
          const k = keys[i];
          if (k === 'return' || k === 'child' || k === 'sibling' || k === 'alternate' || k === 'stateNode' || k === '_owner') continue;
          try {
            scanObjectForCleanUrl(obj[k], uuid, best, depth + 1, seen);
          } catch {}
        }
      };

      const findFiberCleanUrl = (el, uuid, initialUrl, initialRank) => {
        const best = { url: initialUrl, rank: initialRank };
        if (!uuid) return best;
        // Check 1: Read-only fetch sniffer map populated from Doubao API JSON responses
        try {
          const sniffed = window.__rcCleanImageMap?.get(uuid);
          if (sniffed?.url && sniffed.rank > best.rank) {
            best.url = sniffed.url;
            best.rank = sniffed.rank;
          }
        } catch {}
        // Check 2: Walk up React Fiber props on up to 12 ancestors for image_ori_raw / wm0 URLs
        let cur = el;
        for (let hop = 0; hop < 12 && cur; hop++) {
          try {
            const pKey = Object.keys(cur).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$'));
            if (pKey) {
              const fiberOrProps = cur[pKey];
              if (fiberOrProps?.memoizedProps) {
                scanObjectForCleanUrl(fiberOrProps.memoizedProps, uuid, best, 0, new Set());
              } else {
                scanObjectForCleanUrl(fiberOrProps, uuid, best, 0, new Set());
              }
            }
          } catch {}
          cur = cur.parentElement;
        }
        return best;
      };

      const rawList = imgs.map((img) => {
        const domUrl = img.currentSrc || img.getAttribute('src');
        const domRank = rankUrl(domUrl);
        const uuid = extractUuid(domUrl);
        const upgraded = findFiberCleanUrl(img, uuid, domUrl, domRank);
        const url = upgraded.url || domUrl;
        const rank = upgraded.rank;
        let key = url;
        try {
          const u = new URL(url);
          key = u.origin + u.pathname.replace(/~tplv-[^/?#]+$/i, '');
        } catch {}
        const r = img.getBoundingClientRect();
        return {
          url,
          key,
          rank,
          w: img.naturalWidth,
          h: img.naturalHeight,
          rw: Math.round(r.width),
          rh: Math.round(r.height),
          top: Math.round(r.top),
        };
      });

      // Deduplicate by canonical base ID so low-res cthumb variants never duplicate full cgen renders
      const bestByBase = new Map();
      for (const item of rawList) {
        const prev = bestByBase.get(item.key);
        if (!prev || item.rank > prev.rank || (item.rank === prev.rank && item.w > prev.w)) {
          bestByBase.set(item.key, item);
        }
      }
      return Array.from(bestByBase.values());
    })();
  `);
}

function installDoubaoCleanUrlSniffer(wc) {
  if (!wc || wc.isDestroyed()) return;
  const inject = () => {
    if (wc.isDestroyed()) return;
    wc.executeJavaScript(`
      (() => {
        if (window.__rcCleanSnifferInstalled) return;
        window.__rcCleanSnifferInstalled = true;
        window.__rcCleanImageMap = window.__rcCleanImageMap || new Map();

        const rankUrl = (u) => {
          const s = String(u || '');
          const isThumb = /cthumb|thumb/i.test(s);
          const isCleanStrong = /(?:wm0|ori_raw|raw_image|no_wm)/i.test(s);
          const isWm = /(?:lwm\\d*|watermark)/i.test(s) && !isCleanStrong;
          return (!isThumb ? 10 : 0) + (isCleanStrong ? 8 : !isWm ? 5 : 0);
        };

        const recordUrlsFromText = (text) => {
          if (!text || text.indexOf('rc_gen_image') === -1) return;
          const norm = text
            .replace(/\\\\u0026/gi, '&')
            .replace(/\\u0026/gi, '&')
            .replace(/\\\\\\//g, '/')
            .replace(/\\\\"/g, '"');
          const re = /https:\\/\\/[^"'\\s<>\\\\]+rc_gen_image\\/([a-f0-9-]+)[^"'\\s<>\\\\]*/gi;
          let m;
          while ((m = re.exec(norm)) !== null) {
            const fullUrl = m[0];
            const uuid = (m[1] || '').toLowerCase();
            if (!uuid) continue;
            const rank = rankUrl(fullUrl);
            const prev = window.__rcCleanImageMap.get(uuid);
            if (!prev || rank > prev.rank) {
              window.__rcCleanImageMap.set(uuid, { url: fullUrl, rank });
            }
          }
        };

        const origFetch = window.fetch;
        if (typeof origFetch === 'function') {
          window.fetch = function (...args) {
            const reqUrl = String((args[0] && (args[0].url || args[0])) || '');
            const p = origFetch.apply(this, args);
            if (/doubao\\.com|jianying\\.com|\\/(samantha|chat|im|creation|image)\\//i.test(reqUrl)) {
              p.then((res) => {
                try {
                  const ct = (res && res.headers && res.headers.get('content-type')) || '';
                  if (/json|text|event-stream/i.test(ct)) {
                    res.clone().text().then(recordUrlsFromText).catch(() => {});
                  }
                } catch {}
              }).catch(() => {});
            }
            return p;
          };
        }
      })();
    `).catch(() => {});
  };
  inject();
  wc.on('dom-ready', inject);
  wc.on('did-finish-load', inject);
}

function startDoubaoAutoSyncWatcher(wc) {
  if (doubaoPollTimer) clearInterval(doubaoPollTimer);
  installDoubaoCleanUrlSniffer(wc);
  // Snapshot already-visible images so we don't spam old history on first open
  setTimeout(async () => {
    try {
      const initial = await scanGeneratedImagesInWebview(wc);
      for (const item of initial) seenDoubaoCloudUrls.add(qualityKey(item.url));
    } catch {}
  }, 2200);

  doubaoPollTimer = setInterval(async () => {
    if (!doubaoAutoSyncEnabled || !doubaoWebContents || doubaoWebContents.isDestroyed()) return;
    if (doubaoWebContents.isLoading()) return;
    // When the sequential batch relay is actively driving tasks, let it claim images for exact taskIds without racing!
    if (doubaoBatchRunning) return;
    try {
      const found = await scanGeneratedImagesInWebview(doubaoWebContents);
      const fresh = found.filter((item) => !seenDoubaoCloudUrls.has(qualityKey(item.url)));
      if (fresh.length === 0) return;

      for (const item of fresh) {
        seenDoubaoCloudUrls.add(qualityKey(item.url));
        await postJson('/api/sync-cloud-image', {
          cloudUrl: item.url,
          engineLabel: ingestContext.engineLabel || '豆包 5.5',
          projectId: ingestContext.projectId,
          parentNodeId: ingestContext.parentNodeId,
          taskId: ingestContext.taskId || null,
        });
        // Clear taskId after first synced result for this manual run
        ingestContext.taskId = null;
      }
    } catch {
      // ignore transient navigation errors
    }
  }, 1500);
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

async function getComposerTextLength(wc) {
  return wc
    .executeJavaScript(`
      (() => {
        const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return r.width > 100 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
          });
        if (!candidates.length) return 0;
        candidates.sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
        });
        const el = candidates[0];
        const val = el.tagName === 'TEXTAREA' ? el.value || '' : el.innerText || el.textContent || '';
        return val.trim().length;
      })();
    `)
    .catch(() => 0);
}

async function isComposerUploadBusy(wc) {
  return wc
    .executeJavaScript(`
      (() => {
        const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return r.width > 100 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
          });
        if (!candidates.length) return false;
        candidates.sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
        });
        const editor = candidates[0];
        let box = editor.parentElement;
        for (let i = 0; i < 6 && box && box !== document.body; i++) {
          const r = box.getBoundingClientRect();
          if (r.width > 240 && r.height > 70 && r.height < 520) {
            const spinners = box.querySelectorAll('[class*="loading"], [class*="spinner"], [class*="progress"], [aria-busy="true"]');
            for (const s of spinners) {
              const sr = s.getBoundingClientRect();
              const st = getComputedStyle(s);
              if (sr.width > 4 && sr.height > 4 && st.visibility !== 'hidden' && st.display !== 'none') return true;
            }
          }
          box = box.parentElement;
        }
        return false;
      })();
    `)
    .catch(() => false);
}

async function waitUntilDoubaoIdle(wc, maxWaitMs = 90000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!wc || wc.isDestroyed()) return false;
    const busy = await isDoubaoActivelyGenerating(wc);
    if (!busy) return true;
    await sleep(1500);
  }
  return false;
}

async function countUserMessages(wc) {
  return wc
    .executeJavaScript(`
      (() => {
        return document.querySelectorAll(
          '[data-testid*="send_message"], [data-testid*="user_message"], [class*="send-message"], [class*="user-message"]'
        ).length;
      })();
    `)
    .catch(() => 0);
}

async function waitForSendReadyAndSubmit(wc, imageCount = 1) {
  // Never attempt to click Send while Doubao is still actively generating a previous reply (Stop button visible!)
  await waitUntilDoubaoIdle(wc, 60000);

  // Wait for all uploaded images inside composer to finish uploading (up to ~20s for 6+ images)
  const maxChecks = Math.min(34, 10 + imageCount * 4);
  const minChecks = imageCount > 2 ? 3 : 2;
  for (let i = 0; i < maxChecks; i++) {
    await sleep(600);
    const busy = await isComposerUploadBusy(wc);
    if (!busy && i >= minChecks) break;
  }

  const beforeUserCount = await countUserMessages(wc);
  const confirmSubmitted = async () => {
    for (let j = 0; j < 8; j++) {
      await sleep(500);
      const [remainingLen, curUserCount, generating] = await Promise.all([
        getComposerTextLength(wc),
        countUserMessages(wc),
        isDoubaoActivelyGenerating(wc),
      ]);
      if (remainingLen < 25 || curUserCount > beforeUserCount || generating) {
        return true;
      }
    }
    return false;
  };

  let submitted = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const clickRes = await clickGenerateButton(wc).catch(() => ({ clicked: false }));
    if (clickRes?.clicked) {
      if (await confirmSubmitted()) {
        submitted = true;
        break;
      }
    }
    await sleep(400);
  }

  // Fallback: press Enter ONLY if composer is still full, no new user message appeared, and not generating
  if (!submitted) {
    const [remainingLen, curUserCount, generating] = await Promise.all([
      getComposerTextLength(wc),
      countUserMessages(wc),
      isDoubaoActivelyGenerating(wc),
    ]);
    if (remainingLen >= 25 && curUserCount === beforeUserCount && !generating) {
      try {
        await focusComposerInWebview(wc);
        await sleep(120);
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'char', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
        submitted = await confirmSubmitted();
      } catch {}
    } else if (curUserCount > beforeUserCount || generating || remainingLen < 25) {
      submitted = true;
    }
  }

  return submitted;
}

// Push ONE model (+ optional origin model + reference image) and prompt into the embedded Doubao / Jimeng composer
async function pushSingleItemToDoubao(wc, payload) {
  const { imagePaths = [], prompt = '', autoSubmit = false, taskId = null } = payload || {};
  const validSources = imagePaths.filter((p) => p && (/^https?:\/\//i.test(p) || fs.existsSync(p)));
  const localOnlyFiles = validSources.filter((p) => !/^https?:\/\//i.test(p));
  if (taskId) ingestContext.taskId = taskId;

  for (let i = 0; i < 40 && wc.isLoading(); i++) {
    await sleep(250);
  }

  // Wait for any previous generation turn to settle before uploading next card's images
  await waitUntilDoubaoIdle(wc, 90000);

  // Wait up to ~20s for Doubao's React composer input to mount/hydrate (handles cold boot even in stealth mode)
  let focused = { found: false };
  for (let i = 0; i < 40; i++) {
    focused = await focusComposerInWebview(wc).catch(() => ({ found: false }));
    if (focused?.found) break;
    await sleep(500);
  }
  if (!focused?.found) {
    console.warn('[RenderCanvas Desktop] focusComposerInWebview failed:', JSON.stringify(focused));
    return {
      ok: false,
      needsLogin: true,
      error: '豆包输入框仍在加载或需要确认登录——请点右上角「豆包 5.5」展开小窗看一眼，确认进入生图页面后再点一次即可！',
    };
  }

  // Snapshot already-visible images so we only detect newly generated outputs (using consistent qualityKey!)
  const existing = await scanGeneratedImagesInWebview(wc).catch(() => []);
  for (const item of existing) seenDoubaoCloudUrls.add(qualityKey(item.url));

  let uploadedCount = 0;
  let uploadMethod = 'none';

  if (validSources.length > 0) {
    // Strategy 1: Native CDP DOM.setFileInputFiles (when all inputs are local files).
    // IMPORTANT: When CDP succeeds, do NOT fall through to paste/drop — otherwise images get uploaded TWICE!
    if (localOnlyFiles.length === validSources.length) {
      const cdpRes = await uploadViaFileInputCDP(wc, localOnlyFiles);
      if (cdpRes.ok) {
        await sleep(Math.min(3500, 900 + localOnlyFiles.length * 350));
        uploadedCount = cdpRes.count;
        uploadMethod = 'file_input';
      }
    }

    // Strategy 2: In-page real File ClipboardEvent('paste') ONLY if CDP unavailable or cloud URLs present
    if (uploadedCount === 0) {
      const pasteRes = await uploadViaInPagePasteOrDrop(wc, validSources);
      if (pasteRes?.ok) {
        await sleep(Math.min(3500, 900 + validSources.length * 350));
        uploadedCount = pasteRes.count || validSources.length;
        uploadMethod = 'paste_event';
      }
    }

    // Strategy 3: In-page DragEvent('drop') fallback ONLY if both Strategy 1 and 2 failed
    if (uploadedCount === 0) {
      const dropRes = await uploadViaDropFallback(wc, validSources);
      if (dropRes?.ok) {
        await sleep(Math.min(3500, 900 + validSources.length * 350));
        uploadedCount = dropRes.count || validSources.length;
        uploadMethod = 'drop_event';
      }
    }
  }

  if (prompt) {
    await focusComposerInWebview(wc);
    wc.selectAll();
    await sleep(80);
    await wc.insertText(prompt);
    await sleep(300);
    // Fallback if background focus ever dropped wc.insertText()
    const insertedLen = await getComposerTextLength(wc);
    if (insertedLen < Math.min(10, prompt.trim().length)) {
      await wc
        .executeJavaScript(`
          ((text) => {
            const candidates = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
              .filter((el) => {
                const r = el.getBoundingClientRect();
                const st = getComputedStyle(el);
                return r.width > 100 && r.height >= 18 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled;
              });
            if (!candidates.length) return false;
            candidates.sort((a, b) => {
              const ra = a.getBoundingClientRect();
              const rb = b.getBoundingClientRect();
              return (rb.width * Math.min(rb.height, 200)) - (ra.width * Math.min(ra.height, 200));
            });
            const el = candidates[0];
            el.focus();
            el.click();
            if (el.tagName === 'TEXTAREA') {
              const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
              if (setter) setter.call(el, text);
              else el.value = text;
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return true;
            }
            document.execCommand('selectAll', false, null);
            const ok = document.execCommand('insertText', false, text);
            if (!ok) {
              el.textContent = text;
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
            }
            return true;
          })(${JSON.stringify(prompt)});
        `)
        .catch(() => {});
      await sleep(300);
    }
  }

  let submitted = false;
  if (autoSubmit) {
    submitted = await waitForSendReadyAndSubmit(wc, uploadedCount || validSources.length);
  }

  return {
    ok: true,
    uploadedCount,
    uploadMethod,
    promptFilled: Boolean(prompt),
    submitted,
  };
}

async function isDoubaoActivelyGenerating(wc) {
  return wc
    .executeJavaScript(`
      (() => {
        const isVis = (el) => {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          return r.width >= 12 && r.height >= 12 && st.visibility !== 'hidden' && st.display !== 'none';
        };
        const stopBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((el) => {
          if (!isVis(el)) return false;
          const label = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-testid') || '') + ' ' + (el.className || '')).toLowerCase();
          return /停止|stop|abort|cancel_generate/.test(label);
        });
        if (stopBtn) return true;
        // Also inspect composer container specifically for SVG stop icons
        const composerStop = Array.from(document.querySelectorAll('[data-testid*="stop"], [class*="stop-btn"], [class*="stop_btn"], [class*="composer"] [class*="stop"]')).find(isVis);
        if (composerStop) return true;
        const receives = document.querySelectorAll('[data-testid*="receive_message"], [data-testid*="bot_message"], [class*="receive-message"]');
        if (receives.length > 0) {
          const last = receives[receives.length - 1];
          const txt = last.innerText || '';
          if (/(正在生成|图片生成中|努力生成中|绘制中|思考中)/.test(txt) && !/已生成/.test(txt)) return true;
          const imgs = Array.from(last.querySelectorAll('img'));
          for (const img of imgs) {
            if (!img.complete) return true;
            const st = getComputedStyle(img);
            if (st.filter && st.filter.includes('blur')) return true;
            if (Number(st.opacity || 1) < 0.85) return true;
          }
          const spinners = Array.from(last.querySelectorAll('[class*="loading"], [class*="spinner"], [class*="skeleton"], [class*="generating"]'));
          for (const sp of spinners) {
            if (isVis(sp)) return true;
          }
        }
        return false;
      })();
    `)
    .catch(() => false);
}

// Hybrid All-in-One + Auto-Completion Relay for Doubao 5.5:
// Phase 1: Uploads ALL connected models (+ optional ref) in ONE message for full-house consistency and collects all outputs.
// Phase 2: If Doubao stopped early with fewer than N images (e.g. only 1 or 3 of 5), automatically sends each remaining
//          model screenshot 1-by-1 in the SAME chat thread so ALL N cards are guaranteed to finish unattended!
async function processDoubaoBatchQueue() {
  if (doubaoBatchRunning) return;
  doubaoBatchRunning = true;
  doubaoBatchCancelled = false;

  try {
    while (doubaoBatchQueue.length > 0 && !doubaoBatchCancelled) {
      const job = doubaoBatchQueue.shift();
      const {
        taskIds: rawTaskIds,
        taskEntries: rawEntries,
        taskId: singleTaskId,
        projectId,
        parentNodeId,
        engineLabel = '豆包 5.5',
        imagePaths = [],
        prompt = '',
        autoSubmit = true,
      } = job;

      const taskIds = Array.isArray(rawTaskIds) && rawTaskIds.length > 0
        ? [...rawTaskIds]
        : Array.isArray(rawEntries) && rawEntries.length > 0
          ? rawEntries.map((e) => e.taskId)
          : singleTaskId
            ? [singleTaskId]
            : [];
      const totalCards = taskIds.length;
      if (!totalCards) continue;

      const entriesByTaskId = new Map();
      if (Array.isArray(rawEntries)) {
        for (const e of rawEntries) {
          if (e?.taskId) entriesByTaskId.set(e.taskId, e);
        }
      }

      // Ensure embedded/docked Doubao webview is created & mounted
      if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
        try { doubaoFactory?.(); } catch {}
      }
      for (let i = 0; i < 32 && (!doubaoWebContents || doubaoWebContents.isDestroyed()); i++) {
        await sleep(250);
      }
      if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
        for (const tid of taskIds) {
          if (projectId && tid) {
            await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/complete`, {
              taskId: tid,
              error: '右侧豆包工作台未打开或已关闭',
            }).catch(() => {});
          }
        }
        doubaoBatchQueue.length = 0;
        break;
      }

      const wc = doubaoWebContents;
      const remainingTaskIds = [...taskIds];
      doubaoActiveTaskIds = remainingTaskIds;
      doubaoActiveTaskId = remainingTaskIds[0] || null;
      doubaoActiveTaskResolved = false;

      ingestContext = {
        ...ingestContext,
        projectId: projectId || ingestContext.projectId,
        parentNodeId: parentNodeId || ingestContext.parentNodeId,
        engineLabel,
        taskId: doubaoActiveTaskId,
      };

      // Helper to drain newly generated assistant images into remainingTaskIds
      let syncedCount = 0;
      const collectFreshImages = async () => {
        if (!doubaoWebContents || doubaoWebContents.isDestroyed() || doubaoWebContents.isLoading()) return 0;
        const found = await scanGeneratedImagesInWebview(doubaoWebContents).catch(() => []);
        const fresh = found.filter((x) => !seenDoubaoCloudUrls.has(qualityKey(x.url)));
        if (fresh.length === 0) return 0;

        await sleep(1200);
        const settled = await scanGeneratedImagesInWebview(doubaoWebContents).catch(() => found);
        const settledFresh = settled.filter((x) => !seenDoubaoCloudUrls.has(qualityKey(x.url)));
        const candidates = settledFresh.length > 0 ? settledFresh : fresh;
        let added = 0;

        for (const item of candidates) {
          const qk = qualityKey(item.url);
          if (seenDoubaoCloudUrls.has(qk)) continue;
          seenDoubaoCloudUrls.add(qk);

          const targetTaskId = remainingTaskIds.shift() || null;
          doubaoActiveTaskId = remainingTaskIds[0] || null;
          ingestContext.taskId = doubaoActiveTaskId;

          await postJson('/api/sync-cloud-image', {
            cloudUrl: item.url,
            engineLabel,
            projectId: projectId || ingestContext.projectId,
            parentNodeId: parentNodeId || ingestContext.parentNodeId,
            taskId: targetTaskId,
          });
          syncedCount++;
          added++;
          if (remainingTaskIds.length === 0) break;
        }

        if (added > 0 && remainingTaskIds.length > 0 && totalCards > 1) {
          const progLabel = `已同步 ${syncedCount}/${totalCards} 张 · 等待 ${engineLabel} 继续出图…`;
          for (const tid of remainingTaskIds) {
            if (projectId && tid) {
              await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/stage`, {
                taskId: tid,
                stageLabel: progLabel,
              }).catch(() => {});
            }
          }
        }
        return added;
      };

      // Mark ALL cards in this batch as actively running with live progress bar immediately
      const uploadLabel =
        totalCards > 1
          ? `正在一次上传 ${imagePaths.length} 张图并填词至 ${engineLabel}…`
          : `正在上传图片并填词至 ${engineLabel}…`;
      for (const tid of remainingTaskIds) {
        if (projectId && tid) {
          await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/start`, {
            taskId: tid,
            estimatedSec: totalCards > 1 ? 25 + totalCards * 12 : 24,
            stageLabel: uploadLabel,
          }).catch(() => {});
        }
      }

      // === PHASE 1: Send combined batch message ===
      const pushRes = await pushSingleItemToDoubao(wc, {
        imagePaths,
        prompt,
        autoSubmit,
        taskId: remainingTaskIds[0] || null,
      });

      if (!pushRes?.ok) {
        for (const tid of remainingTaskIds) {
          if (projectId && tid) {
            await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/complete`, {
              taskId: tid,
              error: pushRes?.error || '推送至豆包失败',
            }).catch(() => {});
          }
        }
        if (pushRes?.needsLogin) {
          doubaoBatchQueue.length = 0;
          break;
        }
        continue;
      }

      const waitStageLabel = pushRes.submitted
        ? totalCards > 1
          ? `${engineLabel} 正在批量生成 ${totalCards} 张图（出图自动逐张同步）…`
          : `${engineLabel} 正在生成中…`
        : totalCards > 1
          ? `已传 ${imagePaths.length} 张图与提示词 · 请在右侧点击发送`
          : '已传图填词 · 请在右侧点击发送生成';

      for (const tid of remainingTaskIds) {
        if (projectId && tid) {
          await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/stage`, {
            taskId: tid,
            estimatedSec: totalCards > 1 ? 25 + totalCards * 12 : 22,
            stageLabel: waitStageLabel,
          }).catch(() => {});
        }
      }

      // Give Doubao 4s after submit to transition from /chat/create-image to /chat/<id> and start generating
      await sleep(4000);

      const phase1Start = Date.now();
      const phase1Deadline = phase1Start + (totalCards > 1 ? 240 : 240) * 1000;
      let lastActivityAt = Date.now();
      let idleStreak = 0;

      while (Date.now() < phase1Deadline && remainingTaskIds.length > 0 && !doubaoBatchCancelled) {
        if (!doubaoWebContents || doubaoWebContents.isDestroyed()) break;
        const added = await collectFreshImages();
        if (added > 0) {
          lastActivityAt = Date.now();
          idleStreak = 0;
        }
        if (remainingTaskIds.length === 0) break;

        const streaming = await isDoubaoActivelyGenerating(doubaoWebContents);
        if (streaming) {
          lastActivityAt = Date.now();
          idleStreak = 0;
        } else {
          idleStreak++;
        }

        // Only move to Phase 2 when Doubao is genuinely IDLE for >=38s (never interrupt a 3+ image reply!)
        const elapsedSinceStart = Date.now() - phase1Start;
        const idleMs = Date.now() - lastActivityAt;
        if (
          totalCards > 1 &&
          entriesByTaskId.size > 0 &&
          autoSubmit &&
          !streaming &&
          ((syncedCount > 0 && idleStreak >= 28 && idleMs >= 38000) || (syncedCount === 0 && elapsedSinceStart >= 95000 && idleStreak >= 18))
        ) {
          // One last drain before deciding whether any card truly needs a follow-up!
          await collectFreshImages();
          if (remainingTaskIds.length > 0) break;
        }
        await sleep(1300);
      }

      // === PHASE 2: Automatic 1-by-1 completion for any remaining unfilled cards (strictly 1 pass!) ===
      if (remainingTaskIds.length > 0 && entriesByTaskId.size > 0 && autoSubmit && !doubaoBatchCancelled) {
        for (let pass = 0; pass < 1 && remainingTaskIds.length > 0 && !doubaoBatchCancelled; pass++) {
          const passTaskIds = [...remainingTaskIds];
          for (const tid of passTaskIds) {
            if (doubaoBatchCancelled || !doubaoWebContents || doubaoWebContents.isDestroyed()) break;
            if (!remainingTaskIds.includes(tid)) continue;

            // Always wait until Doubao is 100% idle & drain any late-arriving image from the previous turn FIRST!
            await waitUntilDoubaoIdle(doubaoWebContents, 90000);
            await sleep(3000);
            await collectFreshImages();
            if (!remainingTaskIds.includes(tid)) continue;

            const entry = entriesByTaskId.get(tid);
            if (!entry || !entry.imagePaths?.length) continue;

            const currentNum = totalCards - remainingTaskIds.length + 1;
            if (projectId) {
              await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/stage`, {
                taskId: tid,
                estimatedSec: 32,
                stageLabel: `第 ${currentNum}/${totalCards} 张 · 豆包自动补图传图中…`,
              }).catch(() => {});
            }

            await sleep(2000);
            const followPrompt = `【保持全屋统一风格补图】请保持上方已生成效果图完全一致的意式极简奶油风材质、米色哑光烤漆柜门、内嵌隐藏踢脚线、暖调色温与柔和光影，严格按本次上传的这张模型截图结构与相机视角，独立生成 1 张高清效果图。\n${entry.prompt || prompt}`;

            const followRes = await pushSingleItemToDoubao(doubaoWebContents, {
              imagePaths: entry.imagePaths,
              prompt: followPrompt,
              autoSubmit: true,
              taskId: tid,
            });

            if (!followRes?.ok || !followRes?.submitted) continue;

            if (projectId) {
              await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/stage`, {
                taskId: tid,
                estimatedSec: 28,
                stageLabel: `第 ${currentNum}/${totalCards} 张 · ${engineLabel} 正在补图生成中…`,
              }).catch(() => {});
            }

            await sleep(4000);
            // Allow up to 240s per image (peak-hour Doubao can take 140–180s!), and never abort early while still streaming!
            const itemStart = Date.now();
            const itemHardDeadline = itemStart + 240 * 1000;
            let itemIdleStreak = 0;
            while (Date.now() < itemHardDeadline && remainingTaskIds.includes(tid) && !doubaoBatchCancelled) {
              if (!doubaoWebContents || doubaoWebContents.isDestroyed()) break;
              const added = await collectFreshImages();
              if (added > 0 && !remainingTaskIds.includes(tid)) break;
              const streaming = await isDoubaoActivelyGenerating(doubaoWebContents);
              if (streaming) {
                itemIdleStreak = 0;
              } else {
                itemIdleStreak++;
                // If Doubao went idle for >25s after >=45s elapsed without producing a new image, break to retry cleanly
                if (Date.now() - itemStart >= 45000 && itemIdleStreak >= 20) break;
              }
              await sleep(1300);
            }
          }
        }
      }

      // If any cards still weren't filled after all phases, mark them errored so employee never stays stuck in 'working'!
      if (remainingTaskIds.length > 0 && !doubaoBatchCancelled) {
        const timeoutMsg = syncedCount > 0
          ? `已同步 ${syncedCount}/${totalCards} 张，其余超时 · 请点右上角「豆包 5.5」查看或点「同步成图」`
          : '豆包本次生成超时，请点右上角「豆包 5.5」查看或点「同步成图」';
        for (const tid of remainingTaskIds) {
          if (projectId && tid) {
            await postJson(`/api/projects/${encodeURIComponent(projectId)}/tasks/complete`, {
              taskId: tid,
              error: timeoutMsg,
            }).catch(() => {});
          }
        }
      }

      doubaoActiveTaskIds = [];
      doubaoActiveTaskId = null;
      ingestContext.taskId = null;
    }
  } finally {
    doubaoBatchRunning = false;
    doubaoBatchCancelled = false;
    doubaoActiveTaskIds = [];
    doubaoActiveTaskId = null;
    doubaoActiveTaskResolved = false;
  }
}

// IPC: Auto-push single Model Image + Reference Image + Assembled Prompt into Doubao / Jimeng
ipcMain.handle('push-to-doubao', async (_e, payload) => {
  try {
    if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
      try { doubaoFactory?.(); } catch {}
    }
    for (let i = 0; i < 15 && !doubaoWebContents; i++) {
      await sleep(250);
    }
    if (!doubaoWebContents || doubaoWebContents.isDestroyed()) {
      return { ok: false, error: '右侧豆包工作台尚未加载完成，请稍等 1 秒重试' };
    }
    return await pushSingleItemToDoubao(doubaoWebContents, payload);
  } catch (err) {
    return { ok: false, error: err?.message || '自动推送失败' };
  }
});

// IPC: Enqueue N tasks for sequential 1-by-1 auto-relay in embedded Doubao / Jimeng 5.5
ipcMain.handle('push-doubao-batch', async (_e, payload) => {
  try {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (!items.length) return { ok: false, error: '没有待推送的豆包任务' };

    // Deduplicate against currently running, queued, AND previously submitted taskIds so the same task can NEVER run twice!
    const existingIds = new Set([...(doubaoActiveTaskIds || []), ...recentlySubmittedDoubaoTaskIds]);
    for (const qItem of doubaoBatchQueue) {
      if (Array.isArray(qItem.taskIds)) qItem.taskIds.forEach((id) => existingIds.add(id));
      if (Array.isArray(qItem.taskEntries)) qItem.taskEntries.forEach((e) => e?.taskId && existingIds.add(e.taskId));
      if (qItem.taskId) existingIds.add(qItem.taskId);
    }

    const rememberSubmittedId = (id) => {
      if (!id) return;
      recentlySubmittedDoubaoTaskIds.add(id);
      if (recentlySubmittedDoubaoTaskIds.size > 500) {
        const oldest = recentlySubmittedDoubaoTaskIds.values().next().value;
        if (oldest) recentlySubmittedDoubaoTaskIds.delete(oldest);
      }
    };

    const freshItems = [];
    for (const item of items) {
      const ids = Array.isArray(item.taskIds) && item.taskIds.length
        ? item.taskIds
        : Array.isArray(item.taskEntries) && item.taskEntries.length
          ? item.taskEntries.map((e) => e.taskId)
          : item.taskId
            ? [item.taskId]
            : [];
      if (ids.length === 0 || ids.some((id) => !existingIds.has(id))) {
        const filteredIds = ids.filter((id) => !existingIds.has(id));
        if (ids.length > 0 && filteredIds.length > 0) {
          freshItems.push({
            ...item,
            taskIds: filteredIds,
            taskEntries: Array.isArray(item.taskEntries)
              ? item.taskEntries.filter((e) => filteredIds.includes(e?.taskId))
              : undefined,
          });
          filteredIds.forEach((id) => {
            existingIds.add(id);
            rememberSubmittedId(id);
          });
        } else {
          freshItems.push(item);
          ids.forEach((id) => {
            existingIds.add(id);
            rememberSubmittedId(id);
          });
        }
      }
    }

    if (!freshItems.length) {
      return { ok: true, queued: 0, running: doubaoBatchRunning, alreadyActive: true };
    }
    for (const item of freshItems) {
      doubaoBatchQueue.push(item);
    }
    // Kick off sequential relay loop asynchronously
    processDoubaoBatchQueue().catch((err) => {
      console.error('[RenderCanvas Desktop] Doubao batch error:', err);
    });
    return { ok: true, queued: freshItems.length, running: true };
  } catch (err) {
    return { ok: false, error: err?.message || '启动豆包批量接力失败' };
  }
});

ipcMain.handle('cancel-doubao-batch', async () => {
  doubaoBatchCancelled = true;
  doubaoBatchQueue.length = 0;
  return { ok: true };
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
    if (!found.length) return { ok: false, error: '右侧豆包对话里暂未检测到已生成的 AI 效果图' };

    // Compare against the ACTUAL canvas nodes (not just in-memory seen set) so missing images from a multi-image reply
    // or after an app restart are ALWAYS discovered and synced in one click!
    const activeProjId = ingestContext.projectId || 'default-studio';
    const canvasByBase = new Map();
    try {
      const projData = await getJson(`/api/projects/${encodeURIComponent(activeProjId)}`);
      for (const n of projData?.project?.nodes || []) {
        if (!n.cloudUrl) continue;
        const bk = canonicalBaseKey(n.cloudUrl);
        const r = cloudQualityRank(n.cloudUrl);
        const prev = canvasByBase.get(bk);
        if (!prev || r > prev.rank) canvasByBase.set(bk, { url: n.cloudUrl, rank: r });
      }
    } catch {}

    const eligible = found.filter((x) => {
      const bk = canonicalBaseKey(x.url);
      const existing = canvasByBase.get(bk);
      if (!existing) return true;
      return cloudQualityRank(x.url) > existing.rank;
    });
    const targets = eligible.length > 0 ? eligible : [found[found.length - 1]];
    let lastRes = null;
    let syncedCount = 0;
    let upgradedCount = 0;

    for (const item of targets) {
      seenDoubaoCloudUrls.add(qualityKey(item.url));
      const targetTaskId =
        (doubaoActiveTaskIds.length > 0 ? doubaoActiveTaskIds.shift() : null) ||
        doubaoActiveTaskId ||
        ingestContext.taskId ||
        null;
      doubaoActiveTaskId = doubaoActiveTaskIds[0] || null;
      ingestContext.taskId = doubaoActiveTaskId;

      lastRes = await postJson('/api/sync-cloud-image', {
        cloudUrl: item.url,
        engineLabel: ingestContext.engineLabel || '豆包 5.5',
        projectId: ingestContext.projectId,
        parentNodeId: ingestContext.parentNodeId,
        taskId: targetTaskId,
      });
      if (lastRes?.upgraded) upgradedCount++;
      else if (!lastRes?.duplicate) syncedCount++;
    }

    return {
      ok: true,
      node: lastRes?.node,
      duplicate: syncedCount === 0 && upgradedCount === 0 && Boolean(lastRes?.duplicate),
      syncedCount,
      upgradedCount,
    };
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

function setDoubaoWebContents(wc) {
  if (doubaoPollTimer) {
    clearInterval(doubaoPollTimer);
    doubaoPollTimer = null;
  }
  doubaoWebContents = wc || null;
  if (!wc) return;
  startDoubaoAutoSyncWatcher(wc);
  wc.on('destroyed', () => {
    if (doubaoWebContents === wc) doubaoWebContents = null;
    if (doubaoPollTimer) {
      clearInterval(doubaoPollTimer);
      doubaoPollTimer = null;
    }
  });
}

if (require.main === module) {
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
}

function setDoubaoFactory(fn) {
  doubaoFactory = typeof fn === 'function' ? fn : null;
}

module.exports = {
  setupDoubaoPartition,
  setDoubaoWebContents,
  setDoubaoFactory,
  getDoubaoWebContents: () => doubaoWebContents,
  ensureBackendServer,
};
