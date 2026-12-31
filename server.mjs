import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 43288);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.join(__dirname, 'data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

// SSE clients & live Antigravity auto-worker tracking
const sseClients = new Set();
const agentWatchClients = new Set();

function broadcast(event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function ensureDirs() {
  await fsp.mkdir(PROJECTS_DIR, { recursive: true });
}

function defaultConfig() {
  return {
    activeProjectId: 'default-studio',
    watchFolder: path.join(os.homedir(), 'Downloads'),
    watchEnabled: false,
    exportDir: path.join(os.homedir(), 'Desktop', 'RenderCanvas导出'),
    doubaoWebUrl: 'https://jimeng.jianying.com/ai-tool/image/generate',
    jimengWebUrl: 'https://jimeng.jianying.com/ai-tool/image/generate',
    // Optional API overrides for future extensibility
    providers: {
      doubaoApi: {
        enabled: false,
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: '',
        model: 'doubao-seedream-5-5',
      },
      geminiApi: {
        enabled: false,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: '',
        model: 'gemini-nano-banana-3',
      },
    },
  };
}

async function loadConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    const def = defaultConfig();
    return {
      ...def,
      ...parsed,
      providers: {
        doubaoApi: { ...def.providers.doubaoApi, ...(parsed.providers?.doubaoApi || {}) },
        geminiApi: { ...def.providers.geminiApi, ...(parsed.providers?.geminiApi || {}) },
      },
    };
  } catch {
    const def = defaultConfig();
    await saveConfig(def);
    return def;
  }
}

const fileWriteQueues = new Map();

async function writeJsonAtomic(filePath, data) {
  const prev = fileWriteQueues.get(filePath) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
      await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
      await fsp.rename(tmpPath, filePath);
    });
  fileWriteQueues.set(filePath, next);
  try {
    await next;
  } finally {
    if (fileWriteQueues.get(filePath) === next) {
      fileWriteQueues.delete(filePath);
    }
  }
}

function parseJsonSelfHealing(raw) {
  try {
    return { data: JSON.parse(raw), repaired: false };
  } catch (err) {
    // Recover valid root JSON object if a prior non-atomic write left trailing bytes
    let depth = 0;
    let inStr = false;
    let esc = false;
    let started = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '{') {
          depth++;
          started = true;
        } else if (ch === '}') {
          depth--;
          if (started && depth === 0) {
            const candidate = raw.slice(0, i + 1);
            return { data: JSON.parse(candidate), repaired: true };
          }
        }
      }
    }
    throw err;
  }
}

async function saveConfig(cfg) {
  await writeJsonAtomic(CONFIG_FILE, cfg);
}

function sanitizeId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function projectDir(projectId) {
  const safe = sanitizeId(projectId);
  if (!safe) throw new Error('Invalid project id');
  return path.join(PROJECTS_DIR, safe);
}

function projectImagesDir(projectId) {
  return path.join(projectDir(projectId), 'images');
}

function projectStateFile(projectId) {
  return path.join(projectDir(projectId), 'canvas.json');
}

function projectTasksFile(projectId) {
  return path.join(projectDir(projectId), 'tasks.json');
}

async function ensureProject(projectId, name = '默认效果图方案', extra = {}) {
  const safe = sanitizeId(projectId);
  const dir = projectDir(safe);
  await fsp.mkdir(path.join(dir, 'images'), { recursive: true });
  const statePath = projectStateFile(safe);
  try {
    await fsp.access(statePath);
  } catch {
    const initial = {
      id: safe,
      name,
      linkedArchProjectId: extra.linkedArchProjectId || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      viewport: { x: 80, y: 80, scale: 1 },
      nodes: [],
      edges: [],
    };
    await fsp.writeFile(statePath, JSON.stringify(initial, null, 2), 'utf-8');
  }
  const tasksPath = projectTasksFile(safe);
  try {
    await fsp.access(tasksPath);
  } catch {
    await fsp.writeFile(tasksPath, JSON.stringify({ tasks: [] }, null, 2), 'utf-8');
  }
  return safe;
}

// Cross-machine portability: if a project was synced via Git to another computer with a different username,
// automatically re-bind any stale absolute image paths using their project-relative imageUrl filename!
function normalizeNodePathsForMachine(projectId, state) {
  const imgDir = projectImagesDir(projectId);
  const fixPath = (storedPath, urlHint) => {
    if (storedPath && fs.existsSync(storedPath)) return storedPath;
    if (urlHint && urlHint.startsWith(`/projects/${projectId}/images/`)) {
      const candidate = path.join(imgDir, path.basename(urlHint));
      if (fs.existsSync(candidate)) return candidate;
    }
    if (storedPath) {
      const candidate = path.join(imgDir, path.basename(storedPath));
      if (fs.existsSync(candidate)) return candidate;
    }
    return storedPath || '';
  };

  for (const n of state.nodes || []) {
    if (n.imagePath || n.imageUrl) n.imagePath = fixPath(n.imagePath, n.imageUrl);
    if (n.annotatedImagePath || n.annotatedImageUrl) {
      n.annotatedImagePath = fixPath(n.annotatedImagePath, n.annotatedImageUrl);
    }
    if (n.originModelImagePath || n.originModelImageUrl) {
      n.originModelImagePath = fixPath(n.originModelImagePath, n.originModelImageUrl);
    }
  }
  return state;
}

async function loadProject(projectId) {
  await ensureProject(projectId);
  const stateFile = projectStateFile(projectId);
  const raw = await fsp.readFile(stateFile, 'utf-8');
  const { data, repaired } = parseJsonSelfHealing(raw);
  const normalized = normalizeNodePathsForMachine(projectId, data);
  if (repaired) {
    await writeJsonAtomic(stateFile, normalized);
  }
  return normalized;
}

async function saveProject(projectId, state) {
  await ensureProject(projectId);
  state.updatedAt = new Date().toISOString();
  await writeJsonAtomic(projectStateFile(projectId), state);
  return state;
}

async function loadTasks(projectId) {
  await ensureProject(projectId);
  const tasksFile = projectTasksFile(projectId);
  const raw = await fsp.readFile(tasksFile, 'utf-8');
  const { data, repaired } = parseJsonSelfHealing(raw);
  if (repaired) {
    await writeJsonAtomic(tasksFile, data);
  }
  return data;
}

async function saveTasks(projectId, data) {
  await ensureProject(projectId);
  await writeJsonAtomic(projectTasksFile(projectId), data);
  return data;
}

// ---- 生成任务硬超时（绝不无限卡）----
// 档位上限 4K：8K 网页接力收尾极易卡死，老板要的是 4K，任何来源的 8K 一律钳到 4K
const clampResolution = (r) => (r === '8K' ? '4K' : ['1K', '2K', '4K'].includes(r) ? r : '4K');
const downgradeResolution = (r) => (r === '4K' ? '2K' : r === '2K' ? '1K' : null);
// 单任务总上限（秒）：含接力网页操作；收尾/无进展单独上限 180s（stage 不更新即判卡）
const taskHardCapSec = (t) => (t.engine === 'doubao55' ? 240 : t.resolution === '4K' ? 420 : t.resolution === '2K' ? 300 : 240);
const STAGE_STALE_SEC = 180;
const MAX_AUTO_RETRIES = 2;
function pokeStudioBanana(projectId) {
  fetch('http://127.0.0.1:43388/api/pipeline/trigger-banana', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId }), signal: AbortSignal.timeout(2500),
  }).catch(() => {});
}
// 看门狗：running 任务超总上限或 stage 180s 无进展 → 自动降档重排（最多2次）→ 仍卡标失败
async function taskWatchdogTick() {
  let projects = [];
  try { projects = await listProjects(); } catch { return; }
  for (const proj of projects) {
    const projectId = proj.id || proj;
    let taskData, state;
    try { taskData = await loadTasks(projectId); state = await loadProject(projectId); } catch { continue; }
    let changed = false;
    // Shuai 2026-12-31: 放大默认 Muse。旧入口排队的 Banana 放大（pending、无手动标记）自动迁移 muse_upscale
    for (const task of taskData.tasks || []) {
      if (task.status === 'pending' && task.mode === 'upscale_4k' && task.engine !== 'muse_upscale' && task.manualEngine !== 'banana') {
        task.engine = 'muse_upscale'; task.mode = 'muse_upscale'; task.channel = 'muse'; task.modelId = '';
        task.stageLabel = '等待 Muse 放大（同步后处理，放大完自动交交互师）'; task.error = null;
        const node = task.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;
        if (node) { node.kind = 'muse_upscale'; node.model = 'Muse 放大'; node.title = node.title.replace(/^Banana 4K/, 'Muse 放大'); node.stageLabel = task.stageLabel; node.status = 'queued'; }
        for (const e of state.edges || []) if (e.to === task.resultNodeId) e.label = 'Muse 放大';
        changed = true;
        console.log(`[upscale-migrate] ${projectId} ${task.id} Banana放大 -> Muse放大`);
      }
    }
    for (const task of taskData.tasks || []) {
      if (task.status !== 'running' || task.runner === 'direct' || task.engine === 'muse_upscale') continue; // Muse放大等同步处理，不判卡
      const startedMs = task.startedAt ? new Date(task.startedAt).getTime() : 0;
      if (!startedMs) continue;
      const now = Date.now();
      const elapsedSec = (now - startedMs) / 1000;
      const stageMs = task.lastStageAt ? new Date(task.lastStageAt).getTime() : startedMs;
      const staleSec = (now - stageMs) / 1000;
      const overCap = elapsedSec > taskHardCapSec(task);
      // AI Studio 网页接力：browser 子代理执行期间主代理被阻塞、无法 stage 心跳，
      // 故不以 stage 无进展判卡，只认总上限；且网页端会员额度不限，超时同档重试不降档
      const isWebRelay = task.channel === 'aistudio-web' || /AI Studio 网页/.test(task.stageLabel || '');
      const stale = !isWebRelay && staleSec > STAGE_STALE_SEC && elapsedSec > STAGE_STALE_SEC;
      if (!overCap && !stale) continue;
      const node = task.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;
      const reason = overCap
        ? `生成超时（已用 ${Math.round(elapsedSec)}s，上限 ${taskHardCapSec(task)}s，${task.resolution || '4K'}）`
        : `接力无进展超时（${Math.round(staleSec)}s 未回报，卡在「${task.stageLabel || '生成中'}」）`;
      const nextRes = isWebRelay ? (task.resolution || '4K') : downgradeResolution(task.resolution || '4K');
      task.retryCount = Number(task.retryCount || 0);
      if (task.retryCount < MAX_AUTO_RETRIES && nextRes) {
        task.retryCount += 1;
        task.resolution = nextRes;
        task.status = 'pending';
        task.startedAt = null;
        task.lastStageAt = null;
        task.stageLabel = isWebRelay
          ? `${reason}，卡在「${task.stageLabel || '生成中'}」· 已同档 ${nextRes} 新开会话重排（第 ${task.retryCount} 次，网页端额度不限不降档）`
          : `${reason} · 已自动降档 ${nextRes} 重排（第 ${task.retryCount} 次）`;
        task.error = null;
        if (node) { node.status = 'queued'; node.resolution = nextRes; node.startedAt = null; node.stageLabel = task.stageLabel; node.error = null; }
        console.log(`[watchdog] ${projectId} ${task.id} ${reason} -> retry ${nextRes} #${task.retryCount}`);
      } else {
        task.status = 'failed';
        task.error = `${reason}，已自动重试 ${task.retryCount} 次仍未完成。点卡片「一键重试」再试，或换豆包。`;
        task.finishedAt = new Date().toISOString();
        if (node) { node.status = 'failed'; node.error = task.error; }
        console.log(`[watchdog] ${projectId} ${task.id} ${reason} -> failed`);
      }
      changed = true;
    }
    if (changed) {
      await saveProject(projectId, state);
      await saveTasks(projectId, taskData);
      broadcast('canvas_updated', { projectId, reason: 'task_watchdog' });
      broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      if ((taskData.tasks || []).some((t) => t.status === 'pending' && t.engine !== 'doubao55' && t.engine !== 'muse_upscale')) pokeStudioBanana(projectId);
    }
  }
}
setInterval(() => { taskWatchdogTick().catch(() => {}); }, 15000);

// Auto-cleanup deleted canvas images (with 45s Undo grace period so Cmd+Z still restores cleanly!)
const pendingImageDeletions = new Map(); // fullPath -> timeoutId
const IMAGE_DELETE_GRACE_MS = 45 * 1000;

function collectReferencedImageFiles(state, taskData) {
  const used = new Set();
  const addRef = (v) => {
    if (typeof v !== 'string' || !v || /^https?:\/\//i.test(v)) return;
    const clean = v.split('?')[0];
    const base = path.basename(clean);
    if (base && base !== '.' && base !== '..') used.add(base);
  };
  for (const n of state?.nodes || []) {
    addRef(n.imageUrl);
    addRef(n.imagePath);
    addRef(n.annotatedImageUrl);
    addRef(n.annotatedImagePath);
    addRef(n.sourceImageUrl);
    addRef(n.previewImageUrl);
    addRef(n.originModelImagePath);
    addRef(n.originModelImageUrl);
  }
  for (const t of taskData?.tasks || []) {
    if (t.status !== 'pending' && t.status !== 'running') continue;
    addRef(t.sourceImagePath);
    addRef(t.sourceImageUrl);
    addRef(t.referenceImagePath);
    addRef(t.referenceImageUrl);
    addRef(t.annotatedImagePath);
    addRef(t.annotatedImageUrl);
    addRef(t.originModelImagePath);
    addRef(t.originModelImageUrl);
    addRef(t.resultImagePath);
    for (const rp of t.referenceImagePaths || []) addRef(rp);
  }
  return used;
}

async function pruneOrphanImagesNow(projectId, minAgeMs = 0) {
  const imgDir = projectImagesDir(projectId);
  if (!fs.existsSync(imgDir)) return { removedCount: 0, freedBytes: 0 };
  let state, taskData;
  try {
    state = await loadProject(projectId);
    taskData = await loadTasks(projectId);
  } catch (err) {
    return { skipped: true, reason: `invalid-json: ${err.message}`, removedCount: 0, freedBytes: 0 };
  }
  if (!state || !Array.isArray(state.nodes)) {
    return { skipped: true, reason: 'invalid-canvas-nodes', removedCount: 0, freedBytes: 0 };
  }
  const used = collectReferencedImageFiles(state, taskData);
  const files = await fsp.readdir(imgDir);
  const now = Date.now();
  let removedCount = 0;
  let freedBytes = 0;
  for (const file of files) {
    if (file.startsWith('.')) continue;
    if (used.has(file)) continue;
    const full = path.join(imgDir, file);
    try {
      const st = await fsp.stat(full);
      if (!st.isFile()) continue;
      if (minAgeMs > 0 && now - st.mtimeMs < minAgeMs) continue;
      const timer = pendingImageDeletions.get(full);
      if (timer) {
        clearTimeout(timer);
        pendingImageDeletions.delete(full);
      }
      await fsp.unlink(full);
      removedCount++;
      freedBytes += st.size;
    } catch {}
  }
  return { removedCount, freedBytes };
}

function scheduleRemovedImagesCleanup(projectId, prevState, nextState) {
  const imgDir = projectImagesDir(projectId);
  const prevRefs = collectReferencedImageFiles(prevState, { tasks: [] });
  const nextRefs = collectReferencedImageFiles(nextState, { tasks: [] });

  // Cancel scheduled deletion if user hit Cmd+Z Undo and restored the card!
  for (const base of nextRefs) {
    const full = path.join(imgDir, base);
    const timer = pendingImageDeletions.get(full);
    if (timer) {
      clearTimeout(timer);
      pendingImageDeletions.delete(full);
    }
  }

  // Schedule deletion for any image removed from canvas (also sync-deletes from Google Drive)
  for (const base of prevRefs) {
    if (nextRefs.has(base)) continue;
    const full = path.join(imgDir, base);
    if (pendingImageDeletions.has(full)) continue;
    const timer = setTimeout(async () => {
      pendingImageDeletions.delete(full);
      try {
        const latestState = await loadProject(projectId);
        const latestTasks = await loadTasks(projectId);
        const stillUsed = collectReferencedImageFiles(latestState, latestTasks);
        if (!stillUsed.has(base) && fs.existsSync(full)) {
          await fsp.unlink(full);
          console.log(`[RenderCanvas GC] Deleted unreferenced image: ${base}`);
        }
      } catch {}
    }, IMAGE_DELETE_GRACE_MS);
    pendingImageDeletions.set(full, timer);
  }
}

async function listProjects() {
  await ensureDirs();
  const entries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true });
  const projects = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const sf = path.join(PROJECTS_DIR, ent.name, 'canvas.json');
    try {
      const data = JSON.parse(await fsp.readFile(sf, 'utf-8'));
      projects.push({
        id: data.id || ent.name,
        name: data.name || ent.name,
        linkedArchProjectId: data.linkedArchProjectId || '',
        nodeCount: Array.isArray(data.nodes) ? data.nodes.length : 0,
        updatedAt: data.updatedAt || data.createdAt || '',
      });
    } catch {
      // ignore corrupted
    }
  }
  if (projects.length === 0) {
    await ensureProject('default-studio', '默认效果图方案');
    return listProjects();
  }
  projects.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return projects;
}

// Parse JSON body (up to 60MB for base64 4K images)
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const limit = 60 * 1024 * 1024;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function decodeDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) throw new Error('Invalid image data URL');
  const mime = m[1];
  const extMap = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
  };
  const ext = extMap[mime] || '.png';
  const buf = Buffer.from(m[2], 'base64');
  return { ext, buf, mime };
}

function findNextFreePosition(nodes, parentNode = null) {
  if (parentNode) {
    const x = Math.round((parentNode.x || 0) + (parentNode.width || 356) + 110);
    let y = Math.round((parentNode.y || 0) - 60);
    // Avoid overlap with existing sibling result cards (account for 520px wide gallery cards ~420px tall)
    const occupied = (cx, cy) =>
      nodes.some((n) => Math.abs((n.x || 0) - cx) < 220 && Math.abs((n.y || 0) - cy) < 420);
    let tries = 0;
    while (occupied(x, y) && tries < 25) {
      y += 450;
      tries++;
    }
    return { x, y };
  }
  const col = nodes.length % 4;
  const row = Math.floor(nodes.length / 4);
  return { x: 80 + col * 380, y: 80 + row * 440 };
}

// Watch folder logic for auto-importing Doubao 5.5 web downloads
let activeWatcher = null;
let watchTargetContext = { projectId: 'default-studio', parentNodeId: null };
const seenWatchedFiles = new Map();

async function stopWatchFolder() {
  if (activeWatcher) {
    try {
      activeWatcher.close();
    } catch {
      // ignore
    }
    activeWatcher = null;
  }
}

async function startWatchFolder(folderPath, projectId) {
  await stopWatchFolder();
  if (!folderPath) return { ok: false, error: 'Watch folder empty' };
  const resolved = folderPath.startsWith('~')
    ? path.join(os.homedir(), folderPath.slice(1))
    : path.resolve(folderPath);

  try {
    const st = await fsp.stat(resolved);
    if (!st.isDirectory()) return { ok: false, error: 'Not a directory' };
  } catch {
    return { ok: false, error: `目录不存在: ${resolved}` };
  }

  watchTargetContext.projectId = projectId;
  // Snapshot existing files so we only import newly saved files
  const existing = await fsp.readdir(resolved).catch(() => []);
  const now = Date.now();
  seenWatchedFiles.clear();
  for (const f of existing) {
    seenWatchedFiles.set(f, now);
  }

  activeWatcher = fs.watch(resolved, async (_eventType, filename) => {
    if (!filename) return;
    const ext = path.extname(filename).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) return;
    if (filename.startsWith('.') || filename.endsWith('.crdownload') || filename.endsWith('.part')) return;

    const fullPath = path.join(resolved, filename);
    const lastSeen = seenWatchedFiles.get(filename) || 0;
    if (Date.now() - lastSeen < 3000) return;

    // Wait briefly for browser download flush
    setTimeout(async () => {
      try {
        const st = await fsp.stat(fullPath);
        if (!st.isFile() || st.size < 1024) return;
        if (seenWatchedFiles.has(filename)) return;
        seenWatchedFiles.set(filename, Date.now());

        const targetProject = watchTargetContext.projectId;
        const state = await loadProject(targetProject);
        const imgId = `img_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const destName = `${imgId}${ext}`;
        const destPath = path.join(projectImagesDir(targetProject), destName);
        await fsp.copyFile(fullPath, destPath);

        const parentNode = watchTargetContext.parentNodeId
          ? state.nodes.find((n) => n.id === watchTargetContext.parentNodeId)
          : null;
        const pos = findNextFreePosition(state.nodes, parentNode);
        const newNode = {
          id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          kind: 'doubao',
          title: `豆包 5.5 出图 · ${path.basename(filename, ext).slice(0, 18)}`,
          imageUrl: `/projects/${targetProject}/images/${destName}`,
          imagePath: destPath,
          prompt: parentNode?.prompt || '',
          model: '豆包 Seedream 5.5',
          status: 'done',
          tags: ['豆包5.5', '自动导入'],
          parentId: parentNode ? parentNode.id : null,
          x: pos.x,
          y: pos.y,
          width: 320,
          createdAt: new Date().toISOString(),
        };
        state.nodes.push(newNode);
        if (parentNode) {
          state.edges.push({
            id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            from: parentNode.id,
            to: newNode.id,
            label: '豆包 5.5',
          });
        }
        await saveProject(targetProject, state);
        broadcast('canvas_updated', {
          projectId: targetProject,
          reason: 'watch_import',
          nodeId: newNode.id,
          filename,
        });
      } catch {
        // file may have been temporary
      }
    }, 800);
  });

  return { ok: true, watching: resolved };
}

// Linear Lineage Backtracer: walks upstream from any rendered card back to the original 3D/CAD model screenshot!
function traceOriginModelNode(state, startNodeId) {
  const visited = new Set();
  let cur = state.nodes.find((n) => n.id === startNodeId);
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    if (cur.kind === 'source' && (cur.imagePath || cur.imageUrl)) {
      return cur;
    }
    // Check explicit originModelNodeId first (fastest)
    if (cur.originModelNodeId) {
      const direct = state.nodes.find((n) => n.id === cur.originModelNodeId);
      if (direct && (direct.imagePath || direct.imageUrl)) return direct;
    }
    // Check explicit sourceNodeId on generated card
    if (cur.sourceNodeId) {
      const src = state.nodes.find((n) => n.id === cur.sourceNodeId);
      if (src) {
        cur = src;
        continue;
      }
    }
    // Check parentId (e.g. render -> prompt_hub -> model edge -> source)
    if (cur.parentId) {
      const parent = state.nodes.find((n) => n.id === cur.parentId);
      if (parent) {
        cur = parent;
        continue;
      }
    }
    // If we landed on a prompt_hub, follow its incoming model edge
    if (cur.kind === 'prompt_hub') {
      const modelEdge = (state.edges || []).find((e) => e.to === cur.id && e.edgeType === 'model');
      if (modelEdge) {
        cur = state.nodes.find((n) => n.id === modelEdge.from);
        continue;
      }
    }
    // Fallback: follow any incoming output/model edge
    const inEdge = (state.edges || []).find((e) => e.to === cur.id && (e.edgeType === 'model' || e.edgeType === 'output'));
    if (inEdge) {
      cur = state.nodes.find((n) => n.id === inEdge.from);
      continue;
    }
    break;
  }
  return null;
}

// Helper: finalize a task & update its live placeholder card (or create one if missing)

// 解析成品图实际像素（PNG/JPEG/WebP 头），防低清截图冒充 4K 交付
function imageDimensions(buf) {
  try {
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG')
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const fmt = buf.toString('ascii', 12, 16);
      if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (fmt === 'VP8L') { const b = buf.readUInt32LE(21); return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
      if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) break;
        const marker = buf[off + 1], len = buf.readUInt16BE(off + 2);
        if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))
          return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
        off += 2 + len;
      }
    }
  } catch {}
  return null;
}
const RES_LONG_EDGE = { '1K': 1024, '2K': 2048, '4K': 3840 };
// 失败提示可操作化：原始 ENOENT 老板看不懂，补上该做什么
function actionableError(error) {
  const msg = String(error || '');
  if (/DevToolsActivePort|无法连接浏览器|browser.*(connect|连接)/i.test(msg) && !/专用 Chrome|一键重试/.test(msg)) {
    return msg + '｜怎么办：这是接力浏览器没连上，不是额度问题。点「一键重试」会先新开浏览器会话、再自动拉起专用 Chrome 窗口打开 AI Studio；若弹出 Google 登录，请在那个专用窗口登录一次（会员账号）后重试。';
  }
  if (/image-generator|1344|低清充/.test(msg) && !/一键重试/.test(msg)) {
    return msg + '｜怎么办：全景/4K 不走内置生图（只出 16:9 低清），点「一键重试」将直接走 AI Studio 网页端 4K。';
  }
  return msg;
}

async function finalizeTaskResult(projectId, taskId, { imagePath, imageBuf, ext = '.png', title, model, tags, note, error, elapsedMs, tokenCount, providerLabel }) {
  const state = await loadProject(projectId);
  const taskData = await loadTasks(projectId);
  const task = (taskData.tasks || []).find((t) => t.id === taskId);
  const anchorId = task?.hubNodeId || task?.sourceNodeId || null;
  const parentNode = anchorId ? state.nodes.find((n) => n.id === anchorId) : null;
  const placeholderNode = task?.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;

  if (error) {
    if (task) {
      task.status = 'failed';
      task.error = actionableError(error);
      task.finishedAt = new Date().toISOString();
    }
    if (placeholderNode) {
      placeholderNode.status = 'failed';
      placeholderNode.error = actionableError(error);
    }
    if (parentNode) parentNode.status = 'done';
    await saveProject(projectId, state);
    await saveTasks(projectId, taskData);
    broadcast('canvas_updated', { projectId, reason: 'task_failed', nodeId: placeholderNode?.id || null });
    broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
    return { ok: true, task, node: placeholderNode };
  }

  const finalExt = imagePath ? path.extname(imagePath).toLowerCase() || '.png' : ext;
  const destName = `gen_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${finalExt}`;
  const destPath = path.join(projectImagesDir(projectId), destName);
  if (imageBuf) {
    await fsp.writeFile(destPath, imageBuf);
  } else if (imagePath && fs.existsSync(imagePath)) {
    await fsp.copyFile(imagePath, destPath);
  } else {
    throw new Error(`Result image not found: ${imagePath}`);
  }

  const dims = imageDimensions(await fsp.readFile(destPath).catch(() => Buffer.alloc(0)));
  const wantRes = clampResolution(task?.resolution || '4K');
  const longEdge = dims ? Math.max(dims.width, dims.height) : 0;
  const underRes = !!(dims && task?.engine !== 'doubao55' && task?.engine !== 'muse_upscale' && longEdge < RES_LONG_EDGE[wantRes] * 0.8); // Muse放大上限约3008长边，不按4K判低清
  const resNote = dims ? `实际 ${dims.width}×${dims.height}${underRes ? `，未达 ${wantRes}（疑似截图取图）` : ''}` : '';
  if (underRes && providerLabel && !providerLabel.includes('实际')) providerLabel = `${providerLabel} · ${resNote}`;

  const isDoubao = task?.engine === 'doubao55';
  const isMuseUpscale = task?.engine === 'muse_upscale';
  const isBananaDirect = task?.mode === 'banana_render';
  const nodeKind = isMuseUpscale ? 'muse_upscale' : isDoubao ? 'doubao' : isBananaDirect ? 'banana_render' : 'banana4k';
  const edgeLabel = isMuseUpscale ? 'Muse 放大' : isDoubao ? '豆包 5.5' : isBananaDirect ? 'Banana 3' : 'Banana 4K';
  const computedElapsedMs =
    typeof elapsedMs === 'number'
      ? elapsedMs
      : task?.startedAt
        ? Math.max(1000, Date.now() - new Date(task.startedAt).getTime())
        : null;

  let targetNode = placeholderNode;
  if (targetNode) {
    targetNode.kind = nodeKind;
    targetNode.title = title || targetNode.title;
    targetNode.imageUrl = `/projects/${projectId}/images/${destName}`;
    targetNode.imagePath = destPath;
    targetNode.status = 'done';
    targetNode.error = null;
    targetNode.elapsedMs = computedElapsedMs;
    targetNode.tokenCount = typeof tokenCount === 'number' ? tokenCount : null;
    targetNode.providerLabel = providerLabel || targetNode.providerLabel || (isDoubao ? '豆包 5.5' : 'Nano Banana');
    targetNode.completedAt = new Date().toISOString();
    targetNode.revealToken = Date.now();
  } else {
    const siblingCount = parentNode ? state.nodes.filter((n) => n.parentId === parentNode.id).length : 0;
    const pos = findNextFreePosition(state.nodes, parentNode);
    targetNode = {
      id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      kind: nodeKind,
      title:
        title ||
        (isDoubao
          ? `豆包 5.5 · ${parentNode?.title || '效果图'} v${siblingCount + 1}`
          : isBananaDirect
            ? `Banana 3 · ${parentNode?.title || '效果图'} v${siblingCount + 1}`
            : `Banana 4K · ${parentNode?.title || '高清精修'} v${siblingCount + 1}`),
      imageUrl: `/projects/${projectId}/images/${destName}`,
      imagePath: destPath,
      prompt: task?.prompt || parentNode?.prompt || '',
      model: model || (isDoubao ? '豆包 Seedream 5.5' : isBananaDirect ? 'Nano Banana 3' : 'Nano Banana 4K'),
      status: 'done',
      tags: tags || (isDoubao ? ['豆包 5.5'] : isBananaDirect ? ['Banana 3'] : ['Banana 4K']),
      note: note || '',
      parentId: parentNode ? parentNode.id : null,
      sourceImageUrl: task?.sourceImageUrl || parentNode?.imageUrl || '',
      elapsedMs: computedElapsedMs,
      tokenCount: typeof tokenCount === 'number' ? tokenCount : null,
      providerLabel: providerLabel || (isDoubao ? '豆包 5.5' : 'Nano Banana'),
      completedAt: new Date().toISOString(),
      revealToken: Date.now(),
      x: pos.x,
      y: pos.y,
      width: 520,
      createdAt: new Date().toISOString(),
    };
    state.nodes.push(targetNode);
    if (parentNode) {
      state.edges.push({
        id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        from: parentNode.id,
        to: targetNode.id,
        edgeType: 'output',
        label: edgeLabel,
      });
    }
  }

  if (dims) { targetNode.actualWidth = dims.width; targetNode.actualHeight = dims.height; }
  targetNode.resolutionWarning = underRes ? resNote : null;
  if (parentNode) parentNode.status = 'done';
  if (task) {
    task.status = 'done';
    if (dims) { task.actualWidth = dims.width; task.actualHeight = dims.height; }
    task.resolutionWarning = underRes ? resNote : null;
    task.resultNodeId = targetNode.id;
    task.resultImagePath = destPath;
    task.elapsedMs = computedElapsedMs;
    task.tokenCount = typeof tokenCount === 'number' ? tokenCount : null;
    task.finishedAt = new Date().toISOString();
  }

  await saveProject(projectId, state);
  await saveTasks(projectId, taskData);
  broadcast('canvas_updated', {
    projectId,
    reason: 'task_completed',
    nodeId: targetNode.id,
    revealNodeId: targetNode.id,
    elapsedMs: computedElapsedMs,
    tokenCount: targetNode.tokenCount,
  });
  broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
  // Muse 放大完成 → 自动交接交互师对应空间（已知空间时替换同点位/同图，未知则等老板手动发）
  if (isMuseUpscale && task?.archProjectId && task?.roomName) {
    try {
      const r = await fetch('http://127.0.0.1:43388/api/pipeline/deliver-render', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePath: destPath, targetProjectId: task.archProjectId, floor: task.floor, roomName: task.roomName, label: targetNode.title, canvasProjectId: projectId, nodeId: targetNode.id, mode: 'append' }),
        signal: AbortSignal.timeout(8000),
      });
      const d = await r.json().catch(() => ({}));
      task.autoDelivered = r.ok && d.ok !== false;
      targetNode.deliveredTo = task.autoDelivered ? { projectId: task.archProjectId, floor: task.floor, roomName: task.roomName } : targetNode.deliveredTo;
      await saveProject(projectId, state); await saveTasks(projectId, taskData);
    } catch { task.autoDelivered = false; }
  }
  return { ok: true, node: targetNode, task };
}

// Direct Google AI Studio (Nano Banana 1 / 2 / 2.1 / 3) API runner with 1:1 AI Studio Playground controls
async function runGeminiDirectTask(projectId, task, geminiCfg) {
  const started = Date.now();
  try {
    const modelName = task.modelId || geminiCfg.model || 'gemini-nano-banana-3';
    const resolution = clampResolution(task.resolution); // 默认/上限4K，8K钳到4K防收尾卡死
    const aspectRatio = task.aspectRatio && task.aspectRatio !== 'auto' ? task.aspectRatio : null;
    const thinkingLevel = task.thinkingLevel || 'medium';
    const baseUrl = (geminiCfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
    const endpoint = `${baseUrl}/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(geminiCfg.apiKey)}`;

    const parts = [];
    const pushImg = async (imgPath) => {
      if (!imgPath || !fs.existsSync(imgPath)) return;
      const ext = path.extname(imgPath).toLowerCase();
      const mimeType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      const data = (await fsp.readFile(imgPath)).toString('base64');
      parts.push({ inlineData: { mimeType, data } });
    };

    await pushImg(task.sourceImagePath);
    if (task.originModelImagePath && task.originModelImagePath !== task.sourceImagePath) {
      await pushImg(task.originModelImagePath);
    }
    if (task.annotatedImagePath && task.annotatedImagePath !== task.sourceImagePath) {
      await pushImg(task.annotatedImagePath);
    }
    const refPaths = Array.isArray(task.referenceImagePaths) && task.referenceImagePaths.length
      ? task.referenceImagePaths
      : task.referenceImagePath
        ? [task.referenceImagePath]
        : [];
    for (const rp of refPaths) {
      await pushImg(rp);
    }
    let promptText = task.assembledPrompt || task.prompt || 'Render photorealistic architectural interior image';
    if (task.originModelImagePath && task.originModelImagePath !== task.sourceImagePath) {
      promptText =
        `【线性双图溯源基准】附带了两张结构对照图：第 1 张是上一版效果图（保留已确认的氛围与未改动区域的写实质感），第 2 张是最原始的 3D/CAD 模型截图（作为建筑结构、门窗、墙面材质区域与真实构件的唯一 Ground Truth 基准，严禁保留或添加与原始模型矛盾的幻觉元素）。请严格对照原始模型截图落实本次修改要求：\n` +
        promptText;
    }
    parts.push({ text: promptText });

    const imageConfig = { imageSize: resolution };
    if (aspectRatio) imageConfig.aspectRatio = aspectRatio;
    const generationConfig = {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig,
    };
    if (modelName.includes('banana-3') && thinkingLevel) {
      generationConfig.thinkingConfig = { thinkingLevel };
    }

    const callOnce = async (genCfg) => {
      const resp = await fetch(endpoint, {
        signal: AbortSignal.timeout(240000), // 直连硬超时，绝不无限等
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: genCfg,
        }),
      });
      const json = await resp.json().catch(() => ({}));
      return { resp, json };
    };

    let { resp, json } = await callOnce(generationConfig);
    // Graceful fallback if an older model rejects thinkingConfig or high imageSize (8K→4K→2K)
    if (!resp.ok && resp.status === 400 && (generationConfig.thinkingConfig || resolution === '8K' || resolution === '4K')) {
      const fallbackCfg = { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { imageSize: resolution === '8K' ? '4K' : resolution === '4K' ? '2K' : resolution } };
      if (aspectRatio) fallbackCfg.imageConfig.aspectRatio = aspectRatio;
      ({ resp, json } = await callOnce(fallbackCfg));
    }
    if (!resp.ok && (resp.status === 503 || resp.status === 429)) {
      await new Promise((r) => setTimeout(r, 3500));
      ({ resp, json } = await callOnce(generationConfig));
    }
    if (!resp.ok) {
      throw new Error(json?.error?.message || `Gemini API HTTP ${resp.status}`);
    }

    const resParts = json?.candidates?.[0]?.content?.parts || [];
    const imgPart = resParts.find((p) => p.inlineData?.data);
    if (!imgPart) {
      throw new Error(`Google AI Studio (${modelName}) 未返回图片，请检查提示词或更换模型`);
    }

    const mime = imgPart.inlineData.mimeType || 'image/png';
    const ext = mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : mime.includes('webp') ? '.webp' : '.png';
    const buf = Buffer.from(imgPart.inlineData.data, 'base64');
    const tokens = json?.usageMetadata?.totalTokenCount ?? null;

    await finalizeTaskResult(projectId, task.id, {
      imageBuf: buf,
      ext,
      elapsedMs: Date.now() - started,
      tokenCount: tokens,
      providerLabel: `${modelName.replace(/^gemini-/, '')} · ${resolution}`,
    });
  } catch (err) {
    await finalizeTaskResult(projectId, task.id, { error: err?.message || 'Gemini 直连生成失败' });
  }
}

// Direct Volcano Engine Ark (Doubao Seedream) API runner when user configures an API Key
async function runDoubaoDirectTask(projectId, task, doubaoCfg) {
  const started = Date.now();
  try {
    const baseUrl = (doubaoCfg.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '');
    const body = {
      model: doubaoCfg.model || 'doubao-seedream-5-5',
      prompt: task.assembledPrompt || task.prompt || '室内建筑摄影效果图',
      // 豆包 Seedream 最高 4K（无 8K）；默认 4K，接口拒绝时下方降 2K 重试
      size: ['1K', '2K', '4K'].includes(task.resolution) ? task.resolution : '4K',
      response_format: 'b64_json',
    };
    if (task.sourceImagePath && fs.existsSync(task.sourceImagePath)) {
      const ext = path.extname(task.sourceImagePath).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
      const b64 = (await fsp.readFile(task.sourceImagePath)).toString('base64');
      body.image = `data:${mime};base64,${b64}`;
    }

    const postDoubao = (b) => fetch(`${baseUrl}/images/generations`, {
      signal: AbortSignal.timeout(240000),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${doubaoCfg.apiKey}`,
      },
      body: JSON.stringify(b),
    });
    let resp = await postDoubao(body);
    if (!resp.ok && resp.status === 400 && body.size === '4K') {
      body.size = '2K'; // 账号/模型不支持 4K 时降档，不让任务直接失败
      resp = await postDoubao(body);
    }
    const json = await resp.json();
    if (!resp.ok) throw new Error(json?.error?.message || `豆包 API HTTP ${resp.status}`);

    const first = json?.data?.[0];
    let buf = null;
    if (first?.b64_json) {
      buf = Buffer.from(first.b64_json, 'base64');
    } else if (first?.url) {
      const imgResp = await fetch(first.url);
      buf = Buffer.from(await imgResp.arrayBuffer());
    }
    if (!buf) throw new Error('豆包 API 未返回有效图片');

    await finalizeTaskResult(projectId, task.id, {
      imageBuf: buf,
      ext: '.png',
      elapsedMs: Date.now() - started,
      tokenCount: json?.usage?.total_tokens ?? null,
      providerLabel: `火山方舟 · ${body.model} · ${body.size}`,
    });
  } catch (err) {
    await finalizeTaskResult(projectId, task.id, { error: err?.message || '豆包直连生成失败' });
  }
}

async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;
  const method = req.method || 'GET';

  // SSE stream (supports ?role=agent for Antigravity zero-chat auto-worker)
  if (pathname === '/api/events' && method === 'GET') {
    const isAgent = parsedUrl.searchParams.get('role') === 'agent';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    sseClients.add(res);
    if (isAgent) {
      agentWatchClients.add(res);
      broadcast('agent_status', { connected: agentWatchClients.size > 0 });
    }
    res.write(
      `event: connected\ndata: ${JSON.stringify({ ok: true, time: Date.now(), agentConnected: agentWatchClients.size > 0 })}\n\n`
    );
    req.on('close', () => {
      sseClients.delete(res);
      if (isAgent) {
        agentWatchClients.delete(res);
        broadcast('agent_status', { connected: agentWatchClients.size > 0 });
      }
    });
    return;
  }

  // Health & paths info
  if (pathname === '/api/health' && method === 'GET') {
    const cfg = await loadConfig();
    return sendJson(res, 200, {
      ok: true,
      port: PORT,
      dataDir: DATA_DIR,
      projectsDir: PROJECTS_DIR,
      activeProjectId: cfg.activeProjectId,
      watching: Boolean(activeWatcher),
      agentConnected: agentWatchClients.size > 0,
    });
  }

  // Zero-disk Cloud Image Proxy (streams Doubao/Jimeng CDN images directly with CORS for Canvas & Red-Box Annotator!)
  if (pathname === '/api/proxy-image' && method === 'GET') {
    const targetUrl = parsedUrl.searchParams.get('url');
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      res.writeHead(400);
      res.end('Invalid url');
      return;
    }
    try {
      const referer = targetUrl.includes('jianying') || targetUrl.includes('jimeng')
        ? 'https://jimeng.jianying.com/'
        : 'https://www.doubao.com/';
      const upstream = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: referer,
        },
      });
      if (!upstream.ok) {
        res.writeHead(upstream.status);
        res.end('Upstream fetch failed');
        return;
      }
      const contentType = upstream.headers.get('content-type') || 'image/png';
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    } catch (err) {
      res.writeHead(502);
      res.end(err?.message || 'Proxy error');
    }
    return;
  }

  // Cloud Sync from Embedded Doubao / Jimeng 5.5 (ZERO local disk file saved!)
  if (pathname === '/api/sync-cloud-image' && method === 'POST') {
    const body = await readJsonBody(req);
    const { cloudUrl, engineLabel, taskId, projectId: reqProjId, parentNodeId: reqParentId } = body;
    if (!cloudUrl || !/^https?:\/\//i.test(cloudUrl)) {
      return sendJson(res, 400, { error: 'Invalid cloud image URL' });
    }
    const cfg = await loadConfig();
    const targetProject = sanitizeId(reqProjId) || watchTargetContext.projectId || cfg.activeProjectId || 'default-studio';
    const state = await loadProject(targetProject);
    const taskData = await loadTasks(targetProject);
    const proxiedUrl = `/api/proxy-image?url=${encodeURIComponent(cloudUrl)}`;
    const label = engineLabel || '豆包 5.5';

    // 1) If there is an active waiting/running Doubao placeholder card (by taskId, or active running, or oldest pending), fill it in place!
    const allTasks = taskData.tasks || [];
    let task = taskId
      ? allTasks.find((t) => t.id === taskId)
      : allTasks.find((t) => t.engine === 'doubao55' && t.status === 'running') ||
        [...allTasks].reverse().find((t) => t.engine === 'doubao55' && t.status === 'pending');

    let targetNode = task?.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;

    // Prevent duplicate sync of the exact same cloudUrl AND auto-upgrade watermarked/thumb URLs in-place!
    const canonicalCloudBaseKey = (rawUrl) => {
      try {
        const u = new URL(rawUrl);
        return `${u.origin}${u.pathname.replace(/~tplv-[^/?#]+$/i, '')}`;
      } catch {
        return String(rawUrl || '');
      }
    };
    const cloudQualityRank = (rawUrl) => {
      const s = String(rawUrl || '');
      const isThumb = /cthumb|thumb/i.test(s);
      const isWatermarked = /(?:lwm\d*|watermark)/i.test(s) && !/wm0/i.test(s);
      return (!isThumb ? 10 : 0) + (!isWatermarked ? 5 : 0);
    };
    const cloudKey = canonicalCloudBaseKey(cloudUrl);
    const nextRank = cloudQualityRank(cloudUrl);
    const alreadySynced = state.nodes.find((n) => {
      if (!n.cloudUrl) return false;
      if (n.cloudUrl === cloudUrl) return true;
      return canonicalCloudBaseKey(n.cloudUrl) === cloudKey;
    });
    if (alreadySynced) {
      const prevRank = cloudQualityRank(alreadySynced.cloudUrl);
      if (nextRank > prevRank) {
        alreadySynced.cloudUrl = cloudUrl;
        alreadySynced.imageUrl = proxiedUrl;
        alreadySynced.revealToken = Date.now();
        alreadySynced.updatedAt = new Date().toISOString();
        let taskUpdated = false;
        for (const t of allTasks) {
          if (t.resultNodeId === alreadySynced.id) {
            t.cloudUrl = cloudUrl;
            taskUpdated = true;
          }
        }
        if (taskUpdated) {
          await saveTasks(targetProject, taskData);
          broadcast('tasks_updated', { projectId: targetProject, tasks: taskData.tasks });
        }
        await saveProject(targetProject, state);
        broadcast('canvas_updated', {
          projectId: targetProject,
          reason: 'doubao_watermark_upgraded',
          nodeId: alreadySynced.id,
          revealNodeId: alreadySynced.id,
        });
        return sendJson(res, 200, { ok: true, upgraded: true, node: alreadySynced });
      }
      return sendJson(res, 200, { ok: true, duplicate: true, node: alreadySynced });
    }

    const elapsedMs = task?.startedAt ? Math.max(1200, Date.now() - new Date(task.startedAt).getTime()) : null;

    if (targetNode) {
      targetNode.kind = 'doubao';
      targetNode.imageUrl = proxiedUrl;
      targetNode.cloudUrl = cloudUrl;
      targetNode.imagePath = ''; // Cloud-only: zero local disk storage!
      targetNode.storageMode = 'cloud';
      targetNode.status = 'done';
      targetNode.error = null;
      targetNode.elapsedMs = elapsedMs;
      targetNode.providerLabel = `${label} · 云端直连`;
      targetNode.completedAt = new Date().toISOString();
      targetNode.revealToken = Date.now();
    } else {
      const parentId = reqParentId || task?.hubNodeId || watchTargetContext.parentNodeId || null;
      const parentNode = parentId ? state.nodes.find((n) => n.id === parentId) : null;
      const siblingCount = parentNode ? state.nodes.filter((n) => n.parentId === parentNode.id).length : 0;
      const pos = findNextFreePosition(state.nodes, parentNode);
      targetNode = {
        id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        kind: 'doubao',
        title: `${label} · ${parentNode?.title || '效果图'} v${siblingCount + 1}`,
        imageUrl: proxiedUrl,
        cloudUrl,
        imagePath: '', // Cloud-only!
        storageMode: 'cloud',
        prompt: parentNode?.prompt || '',
        model: label,
        status: 'done',
        elapsedMs,
        providerLabel: `${label} · 云端直连`,
        parentId: parentNode ? parentNode.id : null,
        sourceImageUrl: parentNode?.imageUrl || '',
        x: pos.x,
        y: pos.y,
        width: 310,
        createdAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        revealToken: Date.now(),
      };
      state.nodes.push(targetNode);
      if (parentNode) {
        parentNode.status = 'done';
        state.edges.push({
          id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          from: parentNode.id,
          to: targetNode.id,
          edgeType: 'output',
          label,
        });
      }
    }

    if (task) {
      task.status = 'done';
      task.resultNodeId = targetNode.id;
      task.cloudUrl = cloudUrl;
      task.elapsedMs = elapsedMs;
      task.finishedAt = new Date().toISOString();
      await saveTasks(targetProject, taskData);
      broadcast('tasks_updated', { projectId: targetProject, tasks: taskData.tasks });
    }

    await saveProject(targetProject, state);
    broadcast('canvas_updated', {
      projectId: targetProject,
      reason: 'doubao_cloud_synced',
      nodeId: targetNode.id,
      revealNodeId: targetNode.id,
      elapsedMs,
    });
    return sendJson(res, 200, { ok: true, node: targetNode, elapsedMs });
  }

  // Config
  if (pathname === '/api/config' && method === 'GET') {
    const cfg = await loadConfig();
    return sendJson(res, 200, { config: cfg, watching: Boolean(activeWatcher) });
  }

  if (pathname === '/api/config' && method === 'PUT') {
    const body = await readJsonBody(req);
    const current = await loadConfig();
    const next = {
      ...current,
      ...body,
      providers: {
        doubaoApi: { ...current.providers.doubaoApi, ...(body.providers?.doubaoApi || {}) },
        geminiApi: { ...current.providers.geminiApi, ...(body.providers?.geminiApi || {}) },
      },
    };
    await saveConfig(next);
    if (next.watchEnabled) {
      await startWatchFolder(next.watchFolder, next.activeProjectId);
    } else {
      await stopWatchFolder();
    }
    broadcast('config_updated', { config: next, watching: Boolean(activeWatcher) });
    return sendJson(res, 200, { ok: true, config: next, watching: Boolean(activeWatcher) });
  }

  // Set watch target parent node (so newly downloaded Doubao images auto-link to selected model/prompt node)
  if (pathname === '/api/watch-target' && method === 'POST') {
    const body = await readJsonBody(req);
    watchTargetContext = {
      projectId: sanitizeId(body.projectId) || watchTargetContext.projectId,
      parentNodeId: body.parentNodeId || null,
    };
    return sendJson(res, 200, { ok: true, watchTarget: watchTargetContext });
  }

  // Ingest image directly intercepted from Electron embedded Doubao/Jimeng webview
  if (pathname === '/api/ingest-download' && method === 'POST') {
    const body = await readJsonBody(req);
    const { filePath, filename, engineLabel } = body;
    if (!filePath || !fs.existsSync(filePath)) {
      return sendJson(res, 400, { error: 'Downloaded file missing' });
    }
    const cfg = await loadConfig();
    const targetProject = sanitizeId(body.projectId) || watchTargetContext.projectId || cfg.activeProjectId || 'default-studio';
    const state = await loadProject(targetProject);
    const ext = path.extname(filename || filePath).toLowerCase() || '.png';
    const destName = `doubao_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${ext}`;
    const destPath = path.join(projectImagesDir(targetProject), destName);
    await fsp.copyFile(filePath, destPath);

    const parentId = body.parentNodeId || watchTargetContext.parentNodeId || null;
    const parentNode = parentId ? state.nodes.find((n) => n.id === parentId) : null;
    const siblingCount = parentNode ? state.nodes.filter((n) => n.parentId === parentNode.id).length : 0;
    const pos = findNextFreePosition(state.nodes, parentNode);
    const label = engineLabel || '豆包 5.5';
    const newNode = {
      id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      kind: 'doubao',
      title: `${label} · ${parentNode?.title || '效果图'} v${siblingCount + 1}`,
      imageUrl: `/projects/${targetProject}/images/${destName}`,
      imagePath: destPath,
      prompt: parentNode?.prompt || '',
      model: label,
      status: 'done',
      tags: [label, '内置自动收图'],
      parentId: parentNode ? parentNode.id : null,
      x: pos.x,
      y: pos.y,
      width: 330,
      createdAt: new Date().toISOString(),
    };
    state.nodes.push(newNode);
    if (parentNode) {
      parentNode.status = 'done';
      state.edges.push({
        id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        from: parentNode.id,
        to: newNode.id,
        edgeType: 'output',
        label,
      });
    }
    await saveProject(targetProject, state);
    broadcast('canvas_updated', {
      projectId: targetProject,
      reason: 'doubao_embedded_import',
      nodeId: newNode.id,
      filename: filename || destName,
    });
    return sendJson(res, 200, { ok: true, node: newNode });
  }

  // Studio Bridge: list 3D arch schemes & rooms from SS STUDIO (43388)
  if (pathname === '/api/studio/arch-projects' && method === 'GET') {
    try {
      const r = await fetch('http://127.0.0.1:43388/api/pipeline/arch-projects', { signal: AbortSignal.timeout(2500) });
      if (!r.ok) return sendJson(res, 200, { ok: false, projects: [] });
      return sendJson(res, 200, await r.json());
    } catch {
      return sendJson(res, 200, { ok: false, projects: [], error: 'SS STUDIO 工作台未连接' });
    }
  }

  // Studio Bridge: deliver a finalized render directly into a 3D arch project room (supports both local & cloud-only nodes!)
  if (pathname === '/api/studio/deliver-render' && method === 'POST') {
    const body = await readJsonBody(req);
    const projectId = sanitizeId(body.projectId || '');
    let node = null;
    if (projectId && body.nodeId) {
      try {
        const state = await loadProject(projectId);
        node = (state.nodes || []).find((n) => n.id === body.nodeId) || null;
      } catch {}
    }

    let sourcePath = '';
    const urlCandidates = [body.imageUrl, node?.imageUrl, body.annotatedImageUrl, node?.annotatedImageUrl].filter(Boolean);
    for (const u of urlCandidates) {
      const us = String(u);
      if (us.includes('/images/')) {
        const fname = path.basename(decodeURIComponent(us.split('?')[0]));
        const candidate = path.join(projectImagesDir(projectId), fname);
        if (fs.existsSync(candidate)) {
          sourcePath = candidate;
          break;
        }
      }
    }
    if (!sourcePath) {
      for (const p of [body.imagePath, node?.imagePath]) {
        if (p && fs.existsSync(p)) {
          sourcePath = p;
          break;
        }
      }
    }

    // Cloud-only Doubao 5.5 / Jimeng / proxy-image fallback: download once into project images/ so 3D scheme receives a real local file!
    if (!sourcePath) {
      let remoteUrl = '';
      if (body.cloudUrl && /^https?:\/\//i.test(String(body.cloudUrl))) {
        remoteUrl = String(body.cloudUrl);
      } else if (node?.cloudUrl && /^https?:\/\//i.test(String(node.cloudUrl))) {
        remoteUrl = String(node.cloudUrl);
      }
      if (!remoteUrl) {
        for (const u of urlCandidates) {
          const us = String(u);
          if (us.startsWith('/api/proxy-image')) {
            try {
              const qp = new URL(us, 'http://127.0.0.1').searchParams.get('url');
              if (qp && /^https?:\/\//i.test(qp)) {
                remoteUrl = qp;
                break;
              }
            } catch {}
          } else if (/^https?:\/\//i.test(us)) {
            remoteUrl = us;
            break;
          }
        }
      }
      if (remoteUrl) {
        try {
          const referer = remoteUrl.includes('jianying') || remoteUrl.includes('jimeng')
            ? 'https://jimeng.jianying.com/'
            : 'https://www.doubao.com/';
          const upstream = await fetch(remoteUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              Referer: referer,
            },
            signal: AbortSignal.timeout(25000),
          });
          if (!upstream.ok) {
            return sendJson(res, 502, { ok: false, error: `拉取云端效果图失败 (HTTP ${upstream.status})，可能链接已过期` });
          }
          const ct = (upstream.headers.get('content-type') || '').toLowerCase();
          const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg';
          const buf = Buffer.from(await upstream.arrayBuffer());
          const imgDir = projectImagesDir(projectId);
          await fsp.mkdir(imgDir, { recursive: true });
          const suffix = sanitizeId(body.nodeId || 'img').slice(-6) || 'img';
          const destPath = path.join(imgDir, `delivered_${Date.now()}_${suffix}${ext}`);
          await fsp.writeFile(destPath, buf);
          sourcePath = destPath;
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: `下载云端效果图失败：${err.message}` });
        }
      }
    }

    if (!sourcePath) return sendJson(res, 400, { ok: false, error: '未在本地画布目录找到该效果图文件' });
    try {
      const r = await fetch('http://127.0.0.1:43388/api/pipeline/deliver-render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourcePath,
          targetProjectId: body.targetProjectId,
          floor: body.floor,
          roomName: body.roomName,
          label: body.label,
          canvasProjectId: projectId,
          nodeId: body.nodeId,
          mode: body.mode || 'append',
          replaceIndex: body.replaceIndex,
        }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await r.json().catch(() => ({ ok: false, error: '同步响应异常' }));
      return sendJson(res, r.status, data);
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: `连接 SS STUDIO 失败：${err.message}` });
    }
  }

  // Projects list
  if (pathname === '/api/projects' && method === 'GET') {
    const projects = await listProjects();
    const cfg = await loadConfig();
    return sendJson(res, 200, { projects, activeProjectId: cfg.activeProjectId });
  }

  // Create project
  if (pathname === '/api/projects' && method === 'POST') {
    const body = await readJsonBody(req);
    const name = String(body.name || '未命名方案').trim() || '未命名方案';
    const requestedId = sanitizeId(body.id || '');
    const id = requestedId && !fs.existsSync(path.join(PROJECTS_DIR, requestedId))
      ? requestedId
      : `proj_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    const shouldActivate = body.activate !== false;
    await ensureProject(id, name, { linkedArchProjectId: String(body.linkedArchProjectId || '') });
    if (shouldActivate) {
      const cfg = await loadConfig();
      cfg.activeProjectId = id;
      await saveConfig(cfg);
      watchTargetContext.projectId = id;
    }
    const state = await loadProject(id);
    broadcast('projects_updated', { activeProjectId: shouldActivate ? id : (await loadConfig()).activeProjectId });
    return sendJson(res, 201, { ok: true, project: state });
  }

  // Project-specific routes: /api/projects/:id/...
  const projMatch = pathname.match(/^\/api\/projects\/([a-zA-Z0-9_-]+)(\/.*)?$/);
  if (projMatch) {
    const projectId = sanitizeId(projMatch[1]);
    const sub = projMatch[2] || '';

    // GET project state + tasks
    if (sub === '' && method === 'GET') {
      const state = await loadProject(projectId);
      const taskData = await loadTasks(projectId);
      const cfg = await loadConfig();
      if (cfg.activeProjectId !== projectId) {
        cfg.activeProjectId = projectId;
        await saveConfig(cfg);
      }
      watchTargetContext.projectId = projectId;
      return sendJson(res, 200, { project: state, tasks: taskData.tasks || [] });
    }

    // PUT save full canvas state
    if (sub === '' && method === 'PUT') {
      const body = await readJsonBody(req);
      const existing = await loadProject(projectId);
      // Stale-tab shrink-guard: block overwriting a richer canvas with a drastically smaller stale client snapshot
      if (
        Array.isArray(existing.nodes) &&
        existing.nodes.length >= 15 &&
        Array.isArray(body.nodes) &&
        !body.forceShrink &&
        existing.nodes.length - body.nodes.length >= 10 &&
        body.nodes.length <= existing.nodes.length * 0.4
      ) {
        return sendJson(res, 409, {
          ok: false,
          conflict: true,
          error: '检测到云端画布节点数远多于当前页，已拦截覆盖，请刷新画布加载最新节点',
          serverNodeCount: existing.nodes.length,
        });
      }
      const next = {
        ...existing,
        name: body.name ?? existing.name,
        linkedArchProjectId: body.linkedArchProjectId ?? existing.linkedArchProjectId ?? '',
        viewport: body.viewport ?? existing.viewport,
        nodes: Array.isArray(body.nodes) ? body.nodes : existing.nodes,
        edges: Array.isArray(body.edges) ? body.edges : existing.edges,
      };
      await saveProject(projectId, next);
      scheduleRemovedImagesCleanup(projectId, existing, next);
      return sendJson(res, 200, { ok: true, updatedAt: next.updatedAt });
    }

    // POST immediate orphan image cleanup (frees local + Google Drive cloud space immediately)
    if (sub === '/cleanup-images' && method === 'POST') {
      const result = await pruneOrphanImagesNow(projectId, 0);
      return sendJson(res, 200, { ok: true, ...result });
    }

    // DELETE project
    if (sub === '' && method === 'DELETE') {
      const all = await listProjects();
      if (all.length <= 1) {
        return sendJson(res, 400, { error: '至少保留一个画布项目' });
      }
      await fsp.rm(projectDir(projectId), { recursive: true, force: true });
      const remaining = await listProjects();
      const cfg = await loadConfig();
      cfg.activeProjectId = remaining[0].id;
      await saveConfig(cfg);
      return sendJson(res, 200, { ok: true, activeProjectId: cfg.activeProjectId });
    }

    // POST upload image (base64 dataUrl)
    if (sub === '/upload' && method === 'POST') {
      const body = await readJsonBody(req);
      await ensureProject(projectId);
      const { ext, buf } = decodeDataUrl(body.dataUrl);
      const prefix = sanitizeId(body.prefix || 'img');
      const filename = `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${ext}`;
      const destPath = path.join(projectImagesDir(projectId), filename);
      await fsp.writeFile(destPath, buf);
      return sendJson(res, 201, {
        ok: true,
        filename,
        imageUrl: `/projects/${projectId}/images/${filename}`,
        imagePath: destPath,
      });
    }

    // GET tasks
    if (sub === '/tasks' && method === 'GET') {
      const taskData = await loadTasks(projectId);
      return sendJson(res, 200, { tasks: taskData.tasks || [] });
    }

    // POST enqueue batch tasks (immediately creates connected live placeholder card + runs direct API if key configured!)
    if (sub === '/tasks' && method === 'POST') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.tasks) ? body.tasks : [body];
      const cfg = await loadConfig();
      const state = await loadProject(projectId);
      const taskData = await loadTasks(projectId);
      const created = [];
      const directRunners = [];

      const hasGeminiKey = Boolean(cfg.providers?.geminiApi?.apiKey?.trim());
      const hasDoubaoKey = Boolean(cfg.providers?.doubaoApi?.apiKey?.trim());

      // Sequential queue index so batch card #1 ticks immediately and cards #2..N show clean "waiting_turn" relay status!
      let runningCountAlready = (taskData.tasks || []).filter((t) => t.status === 'running').length;

      for (const item of items) {
        const sourceNode = state.nodes.find((n) => n.id === item.sourceNodeId);
        const refNode = item.referenceNodeId ? state.nodes.find((n) => n.id === item.referenceNodeId) : null;
        const resolvedRefNodes = [];
        const rawRefItems = Array.isArray(item.referenceNodes) && item.referenceNodes.length
          ? item.referenceNodes
          : refNode
            ? [{ nodeId: refNode.id, refControls: item.referenceControls || refNode.refControls || null, refNote: refNode.refNote || '' }]
            : [];
        for (const rItem of rawRefItems) {
          const rn = rItem?.nodeId ? state.nodes.find((n) => n.id === rItem.nodeId) : null;
          const imgPath = rn?.imagePath || rItem?.imagePath || '';
          const imgUrl = rn?.imageUrl || rItem?.imageUrl || '';
          const cUrl = rn?.cloudUrl || rItem?.cloudUrl || '';
          if (!imgPath && !imgUrl && !cUrl) continue;
          resolvedRefNodes.push({
            nodeId: rn?.id || rItem?.nodeId || null,
            title: rn?.title || rItem?.title || '参考图',
            imagePath: imgPath,
            imageUrl: imgUrl,
            cloudUrl: cUrl,
            refControls: rItem?.refControls || rn?.refControls || null,
            refNote: rItem?.refNote ?? rn?.refNote ?? '',
          });
        }
        const primaryRef = resolvedRefNodes[0] || null;
        const hubNode = item.hubNodeId ? state.nodes.find((n) => n.id === item.hubNodeId) : null;
        const anchorNode = hubNode || sourceNode || null;
        // Automatically backtrace linear lineage to the root original 3D/CAD model screenshot!
        const originModelNode = sourceNode ? traceOriginModelNode(state, sourceNode.id) : null;
        const hasDistinctOrigin = Boolean(originModelNode && sourceNode && originModelNode.id !== sourceNode.id);

        // 放大默认 Muse：mode=upscale_4k 且未显式 manualEngine=banana 的一律 muse_upscale（Banana 仅手动可选）
        const isUpscaleReq = !item.mode || item.mode === 'upscale_4k' || item.mode === 'muse_upscale';
        const engine = isUpscaleReq && item.manualEngine !== 'banana' ? 'muse_upscale' : (item.engine || 'banana4k');
        const mode = engine === 'muse_upscale' ? 'muse_upscale' : (item.mode || 'upscale_4k');
        const isMuseUpscale = engine === 'muse_upscale';
        const directApiReady = !isMuseUpscale && ((engine === 'doubao55' && hasDoubaoKey) || (engine !== 'doubao55' && hasGeminiKey));
        const agentAutoReady = !isMuseUpscale && engine !== 'doubao55' && agentWatchClients.size > 0;
        const doubaoCloudWait = engine === 'doubao55' && !hasDoubaoKey;
        const willAutoRun = directApiReady || agentAutoReady || doubaoCloudWait;
        const taskResolution = clampResolution(item.resolution || hubNode?.resolution); // 8K自动钳4K
        const estimatedSec = engine === 'doubao55' ? 30 : taskResolution === '4K' ? 90 : 30; // 4K更慢更耗额度

        // First card starts running right away; subsequent cards in a batch enter clean 'waiting_turn' relay state
        const isFirstInRelay = runningCountAlready === 0;
        const initialNodeStatus = !willAutoRun ? 'queued' : isFirstInRelay ? 'running' : 'waiting_turn';
        const queuePosition = isFirstInRelay ? 0 : runningCountAlready;
        if (willAutoRun) runningCountAlready++;

        // Immediately create a connected live Output Placeholder Card on the canvas!
        const siblingCount = anchorNode ? state.nodes.filter((n) => n.parentId === anchorNode.id).length : 0;
        const pos = findNextFreePosition(state.nodes, anchorNode);
        const isDoubao = engine === 'doubao55';
        const isBananaDirect = mode === 'banana_render';
        const nodeKind = isMuseUpscale ? 'muse_upscale' : isDoubao ? 'doubao' : isBananaDirect ? 'banana_render' : 'banana4k';
        const edgeLabel = isMuseUpscale ? 'Muse 放大' : isDoubao ? '豆包 5.5' : isBananaDirect ? 'Banana 3' : 'Banana 4K';

        const placeholderNode = {
          id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          kind: nodeKind,
          title: `${isMuseUpscale ? 'Muse 放大' : isDoubao ? '豆包 5.5' : isBananaDirect ? 'Banana 3' : 'Banana 4K'} · ${item.title || anchorNode?.title || '效果图'} v${siblingCount + 1}`,
          imageUrl: '',
          imagePath: '',
          previewImageUrl: sourceNode?.annotatedImageUrl || sourceNode?.imageUrl || item.sourceImageUrl || '',
          sourceImageUrl: sourceNode?.imageUrl || item.sourceImageUrl || '',
          sourceNodeId: sourceNode?.id || null,
          originModelNodeId: originModelNode?.id || (sourceNode?.kind === 'source' ? sourceNode.id : null),
          originModelImagePath: originModelNode?.imagePath || '',
          originModelImageUrl: originModelNode?.imageUrl || '',
          prompt: item.prompt || hubNode?.prompt || sourceNode?.prompt || '',
          model: isMuseUpscale ? 'Muse 放大' : isDoubao ? '豆包 5.5' : isBananaDirect ? 'Nano Banana 3' : 'Nano Banana 4K',
          stageLabel: isMuseUpscale ? '等待 Muse 放大（同步后处理，放大完自动交交互师）' : '',
          resolution: taskResolution,
          status: initialNodeStatus,
          queuePosition,
          startedAt: initialNodeStatus === 'running' ? new Date().toISOString() : null,
          estimatedSec,
          parentId: anchorNode ? anchorNode.id : null,
          x: pos.x,
          y: pos.y,
          width: 520,
          createdAt: new Date().toISOString(),
        };
        state.nodes.push(placeholderNode);
        if (anchorNode) {
          state.edges.push({
            id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            from: anchorNode.id,
            to: placeholderNode.id,
            edgeType: 'output',
            label: edgeLabel,
          });
        }

        const task = {
          id: `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          projectId,
          engine,
          mode,
          status: directApiReady || doubaoCloudWait ? (isFirstInRelay ? 'running' : 'pending') : 'pending',
          runner: directApiReady ? 'direct' : 'relay',
          retryCount: 0,
          lastStageAt: initialNodeStatus === 'running' ? new Date().toISOString() : null,
          startedAt: initialNodeStatus === 'running' ? new Date().toISOString() : null,
          estimatedSec,
          hubNodeId: hubNode?.id || item.hubNodeId || null,
          sourceNodeId: item.sourceNodeId || null,
          sourceImagePath: sourceNode?.imagePath || item.sourceImagePath || '',
          sourceImageUrl: sourceNode?.imageUrl || item.sourceImageUrl || '',
          sourceCloudUrl: sourceNode?.cloudUrl || item.sourceCloudUrl || '',
          originModelNodeId: hasDistinctOrigin ? originModelNode.id : null,
          originModelImagePath: hasDistinctOrigin ? originModelNode.imagePath || '' : '',
          originModelImageUrl: hasDistinctOrigin ? originModelNode.imageUrl || '' : '',
          originModelTitle: hasDistinctOrigin ? originModelNode.title || '' : '',
          referenceNodeId: primaryRef?.nodeId || refNode?.id || item.referenceNodeId || null,
          referenceImagePath: primaryRef?.imagePath || refNode?.imagePath || item.referenceImagePath || '',
          referenceImageUrl: primaryRef?.imageUrl || refNode?.imageUrl || item.referenceImageUrl || '',
          referenceControls: primaryRef?.refControls || item.referenceControls || refNode?.refControls || null,
          referenceNodes: resolvedRefNodes,
          referenceImagePaths: resolvedRefNodes.map((r) => r.imagePath || r.cloudUrl).filter(Boolean),
          annotatedImagePath: item.annotatedImagePath || sourceNode?.annotatedImagePath || '',
          annotatedImageUrl: item.annotatedImageUrl || sourceNode?.annotatedImageUrl || '',
          annotations: item.annotations || sourceNode?.annotations || [],
          prompt: item.prompt || hubNode?.prompt || sourceNode?.prompt || '',
          assembledPrompt: item.assembledPrompt || item.prompt || '',
          modelId: item.modelId || '',
          resolution: taskResolution, // 默认4K（见上 taskResolution）
          aspectRatio: item.aspectRatio || hubNode?.aspectRatio || sourceNode?.aspectRatio || 'auto',
          thinkingLevel: item.thinkingLevel || hubNode?.thinkingLevel || 'medium',
          title: item.title || hubNode?.title || sourceNode?.title || '效果图任务',
          createdAt: new Date().toISOString(),
          resultNodeId: placeholderNode.id,
          resultImagePath: null,
          channel: isMuseUpscale ? 'muse' : item.channel || '',
          manualEngine: item.manualEngine || '',
          archProjectId: item.archProjectId || sourceNode?.deliveredTo?.projectId || '',
          floor: item.floor || sourceNode?.deliveredTo?.floor || '',
          roomName: item.roomName || sourceNode?.deliveredTo?.roomName || '',
          deliveredTo: sourceNode?.deliveredTo || null,
          error: null,
        };
        placeholderNode.taskId = task.id;
        taskData.tasks.unshift(task);
        created.push(task);

        if (directApiReady) {
          directRunners.push(task);
        }
      }

      await saveTasks(projectId, taskData);
      await saveProject(projectId, state);
      broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      broadcast('canvas_updated', { projectId, reason: 'tasks_enqueued' });

      // Poke SS AI STUDIO immediately if any Nano Banana task needs zero-click Antigravity execution
      const hasPendingBanana = created.some((t) => t.engine !== 'doubao55' && t.engine !== 'muse_upscale' && !hasGeminiKey);
      if (hasPendingBanana) {
        fetch('http://127.0.0.1:43388/api/pipeline/trigger-banana', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId }),
          signal: AbortSignal.timeout(2500),
        }).catch(() => {});
      }

      // Run direct API tasks STRICTLY SEQUENTIALLY (1-by-1) so multi-image batches never trigger 503 concurrency spikes!
      if (directRunners.length > 0) {
        (async () => {
          for (const t of directRunners) {
            // Flip this card to active 'running' with fresh start timer right before executing
            const stNow = await loadProject(projectId);
            const tdNow = await loadTasks(projectId);
            const curTask = (tdNow.tasks || []).find((x) => x.id === t.id);
            const curNode = curTask?.resultNodeId ? stNow.nodes.find((n) => n.id === curTask.resultNodeId) : null;
            const nowIso = new Date().toISOString();
            if (curTask) {
              curTask.status = 'running';
              curTask.startedAt = nowIso;
            }
            if (curNode) {
              curNode.status = 'running';
              curNode.startedAt = nowIso;
            }
            await saveProject(projectId, stNow);
            await saveTasks(projectId, tdNow);
            broadcast('canvas_updated', { projectId, reason: 'task_started', nodeId: curNode?.id || null });

            if (t.engine === 'doubao55') {
              await runDoubaoDirectTask(projectId, curTask || t, cfg.providers.doubaoApi);
            } else {
              await runGeminiDirectTask(projectId, curTask || t, cfg.providers.geminiApi);
            }
          }
        })();
      }

      return sendJson(res, 201, {
        ok: true,
        autoRunning: directRunners.length > 0 || agentWatchClients.size > 0,
        created,
        tasks: taskData.tasks,
        nodes: state.nodes,
        edges: state.edges,
      });
    }

    // POST mark a queued task as running (triggers live countdown animation on canvas!)
    if (sub === '/tasks/start' && method === 'POST') {
      const body = await readJsonBody(req);
      const { taskId, estimatedSec, stageLabel } = body;
      const state = await loadProject(projectId);
      const taskData = await loadTasks(projectId);
      const task = (taskData.tasks || []).find((t) => t.id === taskId);
      if (task) {
        task.status = 'running';
        task.startedAt = new Date().toISOString();
        task.lastStageAt = task.startedAt;
        task.resolution = clampResolution(task.resolution);
        if (estimatedSec) task.estimatedSec = Number(estimatedSec);
        if (stageLabel) task.stageLabel = String(stageLabel);

        // Find or create placeholder card so user sees live countdown immediately
        let pNode = task.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;
        if (!pNode) {
          const anchorId = task.hubNodeId || task.sourceNodeId || null;
          const anchorNode = anchorId ? state.nodes.find((n) => n.id === anchorId) : null;
          const siblingCount = anchorNode ? state.nodes.filter((n) => n.parentId === anchorNode.id).length : 0;
          const pos = findNextFreePosition(state.nodes, anchorNode);
          const isBananaDirect = task.mode === 'banana_render';
          pNode = {
            id: `node_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            kind: isBananaDirect ? 'banana_render' : 'banana4k',
            title: `${isBananaDirect ? 'Banana 3' : 'Banana 4K'} · ${task.title || '效果图'} v${siblingCount + 1}`,
            imageUrl: '',
            imagePath: '',
            previewImageUrl: task.annotatedImageUrl || task.sourceImageUrl || '',
            sourceImageUrl: task.sourceImageUrl || '',
            prompt: task.prompt || '',
            status: 'running',
            stageLabel: stageLabel ? String(stageLabel) : '',
            startedAt: task.startedAt,
            estimatedSec: task.estimatedSec || 16,
            parentId: anchorNode ? anchorNode.id : null,
            taskId: task.id,
            x: pos.x,
            y: pos.y,
            width: 520,
            createdAt: new Date().toISOString(),
          };
          state.nodes.push(pNode);
          if (anchorNode) {
            state.edges.push({
              id: `edge_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
              from: anchorNode.id,
              to: pNode.id,
              edgeType: 'output',
              label: isBananaDirect ? 'Banana 3' : 'Banana 4K',
            });
          }
          task.resultNodeId = pNode.id;
        } else {
          pNode.status = 'running';
          pNode.startedAt = task.startedAt;
          pNode.estimatedSec = task.estimatedSec || pNode.estimatedSec || 16;
          if (stageLabel !== undefined) pNode.stageLabel = String(stageLabel);
        }

        await saveProject(projectId, state);
        await saveTasks(projectId, taskData);
        broadcast('canvas_updated', { projectId, reason: 'task_started', nodeId: pNode.id });
        broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      }
      return sendJson(res, 200, { ok: true, task });
    }

    // POST live stage label update for a running task (e.g. automatic failover to AI Studio Web side-browser)
    if (sub === '/tasks/stage' && method === 'POST') {
      const body = await readJsonBody(req);
      const { taskId, stageLabel, estimatedSec, channel } = body;
      const state = await loadProject(projectId);
      const taskData = await loadTasks(projectId);
      const task = (taskData.tasks || []).find((t) => t.id === taskId);
      if (task) {
        if (channel) task.channel = String(channel);
        if (stageLabel !== undefined) task.stageLabel = String(stageLabel);
        task.lastStageAt = new Date().toISOString(); // 进展心跳，看门狗据此判卡
        if (estimatedSec) task.estimatedSec = Number(estimatedSec);
        const pNode = task.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;
        if (pNode) {
          if (stageLabel !== undefined) pNode.stageLabel = String(stageLabel);
          if (estimatedSec) pNode.estimatedSec = Number(estimatedSec);
        }
        await saveProject(projectId, state);
        await saveTasks(projectId, taskData);
        broadcast('canvas_updated', { projectId, reason: 'task_stage', nodeId: pNode?.id || null });
      }
      return sendJson(res, 200, { ok: true, task });
    }

    // POST cancel a stuck running/pending task (老板手动解卡)
    if (sub === '/tasks/cancel' && method === 'POST') {
      const body = await readJsonBody(req);
      const state = await loadProject(projectId);
      const taskData = await loadTasks(projectId);
      const task = (taskData.tasks || []).find((t) => t.id === body.taskId || t.resultNodeId === body.nodeId);
      if (task && (task.status === 'running' || task.status === 'pending')) {
        task.status = 'failed';
        task.error = '已手动取消。可点卡片「一键重试」重新生成（默认 4K）。';
        task.finishedAt = new Date().toISOString();
        const pNode = task.resultNodeId ? state.nodes.find((n) => n.id === task.resultNodeId) : null;
        if (pNode) { pNode.status = 'failed'; pNode.error = task.error; }
        await saveProject(projectId, state);
        await saveTasks(projectId, taskData);
        broadcast('canvas_updated', { projectId, reason: 'task_failed', nodeId: pNode?.id || null });
        broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      }
      return sendJson(res, 200, { ok: true, task });
    }

    // DELETE single task or clear completed
    const taskDelMatch = sub.match(/^\/tasks\/([a-zA-Z0-9_-]+)$/);
    if (taskDelMatch && method === 'DELETE') {
      const taskId = taskDelMatch[1];
      const taskData = await loadTasks(projectId);
      taskData.tasks = (taskData.tasks || []).filter((t) => t.id !== taskId);
      await saveTasks(projectId, taskData);
      broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      return sendJson(res, 200, { ok: true, tasks: taskData.tasks });
    }

    if (sub === '/tasks/clear-done' && method === 'POST') {
      const taskData = await loadTasks(projectId);
      taskData.tasks = (taskData.tasks || []).filter((t) => t.status === 'pending' || t.status === 'running');
      await saveTasks(projectId, taskData);
      broadcast('tasks_updated', { projectId, tasks: taskData.tasks });
      return sendJson(res, 200, { ok: true, tasks: taskData.tasks });
    }

    // POST complete task (used by Skill script / external worker to push generated image live onto canvas)
    if (sub === '/tasks/complete' && method === 'POST') {
      const body = await readJsonBody(req);
      try {
        const result = await finalizeTaskResult(projectId, body.taskId, {
          imagePath: body.imagePath,
          title: body.title,
          model: body.model,
          tags: body.tags,
          note: body.note,
          error: body.error,
          elapsedMs: body.elapsedMs,
          tokenCount: body.tokenCount,
          providerLabel: body.providerLabel,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 400, { error: err?.message || 'Complete failed' });
      }
    }

    // POST batch export selected (or all) nodes to a local folder
    if (sub === '/export' && method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const state = await loadProject(projectId);
      const nodeIds = Array.isArray(body.nodeIds) && body.nodeIds.length > 0 ? new Set(body.nodeIds) : null;
      const onlyKind = body.onlyKind || null;

      const rawTargets = state.nodes.filter((n) => (n.imagePath && fs.existsSync(n.imagePath)) || n.cloudUrl);
      let targets = rawTargets;
      if (nodeIds) targets = targets.filter((n) => nodeIds.has(n.id));
      if (onlyKind) targets = targets.filter((n) => n.kind === onlyKind);

      if (targets.length === 0) {
        return sendJson(res, 400, { error: '没有可导出的图片节点' });
      }

      const rawBase = body.exportDir || cfg.exportDir || path.join(os.homedir(), 'Desktop', 'RenderCanvas导出');
      const baseDir = rawBase.startsWith('~') ? path.join(os.homedir(), rawBase.slice(1)) : path.resolve(rawBase);
      const safeProjName = (state.name || projectId).replace(/[\\/:*?"<>|]/g, '_');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      const outDir = path.join(baseDir, `${safeProjName}_${stamp}`);
      await fsp.mkdir(outDir, { recursive: true });

      const exported = [];
      let idx = 1;
      for (const node of targets) {
        const kindLabel = node.kind === 'banana4k' ? 'Banana4K' : node.kind === 'doubao' ? '豆包5.5' : '白模原图';
        const cleanTitle = (node.title || '图').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 32);
        if (node.imagePath && fs.existsSync(node.imagePath)) {
          const ext = path.extname(node.imagePath) || '.png';
          const filename = `${String(idx).padStart(2, '0')}_${kindLabel}_${cleanTitle}${ext}`;
          const dest = path.join(outDir, filename);
          await fsp.copyFile(node.imagePath, dest);
          exported.push(dest);
        } else if (node.cloudUrl) {
          const resp = await fetch(node.cloudUrl, { headers: { Referer: 'https://www.doubao.com/' } });
          if (resp.ok) {
            const ct = resp.headers.get('content-type') || '';
            const ext = ct.includes('jpeg') || ct.includes('jpg') ? '.jpg' : ct.includes('webp') ? '.webp' : '.png';
            const filename = `${String(idx).padStart(2, '0')}_${kindLabel}_${cleanTitle}${ext}`;
            const dest = path.join(outDir, filename);
            await fsp.writeFile(dest, Buffer.from(await resp.arrayBuffer()));
            exported.push(dest);
          }
        }
        idx++;
      }

      return sendJson(res, 200, {
        ok: true,
        count: exported.length,
        exportDir: outDir,
        files: exported,
      });
    }
  }

  return sendJson(res, 404, { error: 'API route not found' });
}

async function serveStatic(req, res, parsedUrl) {
  let pathname = decodeURIComponent(parsedUrl.pathname);

  // Serve project images: /projects/:projectId/images/:filename
  const imgMatch = pathname.match(/^\/projects\/([a-zA-Z0-9_-]+)\/images\/([^/]+)$/);
  if (imgMatch) {
    const projId = sanitizeId(imgMatch[1]);
    const file = path.basename(imgMatch[2]);
    const full = path.join(projectImagesDir(projId), file);
    if (!fs.existsSync(full)) {
      res.writeHead(404);
      res.end('Image not found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(full).pipe(res);
    return;
  }

  if (pathname === '/') pathname = '/index.html';
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (parsedUrl.pathname.startsWith('/api/')) {
      await handleApi(req, res, parsedUrl);
    } else {
      await serveStatic(req, res, parsedUrl);
    }
  } catch (err) {
    console.error('[RenderCanvas Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
    }
  }
});

await ensureDirs();
const initCfg = await loadConfig();
await ensureProject(initCfg.activeProjectId || 'default-studio', '默认效果图方案');
if (initCfg.watchEnabled && initCfg.watchFolder) {
  await startWatchFolder(initCfg.watchFolder, initCfg.activeProjectId);
}

server.listen(PORT, HOST, () => {
  console.log(`\n✨ RenderCanvas 本地效果图画板已启动: http://${HOST}:${PORT}`);
  console.log(`📁 数据目录: ${DATA_DIR}\n`);
});
