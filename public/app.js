import { RedBoxAnnotator } from './annotator.js';
import { CompareViewer } from './compare.js';

const IS_DESKTOP = Boolean(window.renderCanvasDesktop?.isDesktop);
const IS_DOCKED_DOUBAO = Boolean(window.renderCanvasDesktop?.isDockedDoubao);
if (IS_DESKTOP) document.body.classList.add('is-desktop');

// Restore minimalist dark/light theme preference
const savedTheme = localStorage.getItem('rc_theme') || 'dark';
document.documentElement.setAttribute('data-theme', savedTheme);

const PROMPT_PRESETS = [
  {
    title: '现代极简原木',
    text: '室内建筑摄影效果图，严格保持原模型空间结构、门窗比例与家具布局不变，温润天然白橡木饰面搭配浅米色微水泥墙面，哑光柔光砖地面，大面积自然采光漫反射，写实材质质感',
  },
  {
    title: '侘寂微水泥美学',
    text: '高端侘寂风室内实景摄影，严格保持原白模体块与视角不变，肌理感浅灰米色微水泥墙顶地一体，亚麻布艺低矮沙发，局部温润胡桃木点缀，柔和自然斜射阳光与真实阴影',
  },
  {
    title: '法式复古奶油风',
    text: '法式中古奶油风室内实景图，严格保持原模型硬装与家具位置，奶白色石膏线条墙面，人字拼橡木地板，焦糖色软装与黄铜细节，轻纱窗帘透入柔和日光',
  },
  {
    title: '意式轻奢夜景暖光',
    text: '意式极简轻奢室内夜景效果图，严格保持原空间结构与家具布局，深色木饰面与哑光石材背景墙，3000K 隐藏式线性洗墙灯带与重点射灯层次，窗外暮色蓝调',
  },
  {
    title: '忠实超清放大（Muse 默认）',
    text: '严格保持原图构图、建筑结构、家具款式与光影关系完全不变，进行 4K 超高清建筑摄影级细节重构，增强天然木纹、布艺织物、石材肌理与柔和阴影过渡，去除AI塑料感',
  },
  {
    title: '4K 光影去油腻增强',
    text: '严格保留原图空间结构与全部家具陈设不变，升级为 4K 移轴建筑摄影实拍质感，修正生硬假光，增强自然漫反射、环境光遮蔽（AO）与物理级反射真实度',
  },
];

const MODEL_OPTIONS = [
  { id: 'doubao55', label: '豆包生图 · 网页自动接力', modelId: 'doubao-seedream-5-5', engine: 'doubao55', mode: 'doubao_render' },
  { id: 'banana3', label: 'Nano Banana 3 · 旗舰（1K–8K）', modelId: 'gemini-nano-banana-3', engine: 'banana4k', mode: 'banana_render' },
];

const RESOLUTION_OPTIONS = ['1K', '2K', '4K']; // 上限4K：8K接力收尾易卡死
// Shuai 2026-12-31: 全景太糊，默认 4K；记住上次选择（手动切 2K 推敲后新方案跟随）
const DEFAULT_RESOLUTION = '4K';
function lastResolution() {
  try {
    const v = localStorage.getItem('ss-canvas-last-resolution');
    return RESOLUTION_OPTIONS.includes(v) ? v : DEFAULT_RESOLUTION; // 旧存的8K自动回落4K
  } catch { return DEFAULT_RESOLUTION; }
}
function rememberResolution(v) {
  try { if (RESOLUTION_OPTIONS.includes(v)) localStorage.setItem('ss-canvas-last-resolution', v); } catch {}
}
const RATIO_OPTIONS = [
  { id: 'auto', label: 'Auto' },
  { id: '16:9', label: '16:9' },
  { id: '4:3', label: '4:3' },
  { id: '3:4', label: '3:4' },
  { id: '1:1', label: '1:1' },
  { id: '9:16', label: '9:16' },
];
const THINKING_OPTIONS = [
  { id: 'minimal', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
];

const state = {
  config: null,
  projects: [],
  projectId: null,
  projectName: '',
  linkedArchProjectId: '',
  viewport: { x: 80, y: 60, scale: 0.9 },
  nodes: [],
  edges: [],
  tasks: [],
  selectedIds: new Set(),
  tool: 'pan', // DEFAULT: left-click blank canvas to pan! (Shift+drag for marquee)
  spaceDown: false,
  watching: false,
  activeHubId: null,
  doubaoPanelOpen: false,
  doubaoCurrentLabel: '豆包 5.5',
  doubaoCurrentUrl: 'https://www.doubao.com/chat/create-image',
};

let saveTimer = null;
let historyTypingTimer = null;
let dragState = null;
let wireState = null;
let replaceTargetNodeId = null;
let webviewMounted = false;
let minimapBounds = null;
const nodeMetricsCache = new Map();
if (window.self !== window.top) document.body.classList.add('is-embedded');
const revealingNodeIds = new Set(); // tracks nodes that should play blur-to-sharp reveal animation

// Canvas Undo / Redo History Stack (tracks nodes & edges across deletions, wires, moves, prompt edits, pastes!)
const MAX_HISTORY_STEPS = 60;
let historyStack = [];
let historyIndex = -1;

// Multi-Node Copy / Paste Buffer (preserves relative layout + internal connecting wires!)
let clipboardNodesBuffer = { nodes: [], edges: [], pasteCount: 0, copiedAt: 0 };

// DOM refs
const viewportEl = document.getElementById('viewport');
const worldEl = document.getElementById('canvasWorld');
const nodesLayer = document.getElementById('nodesLayer');
const edgesLayer = document.getElementById('edgesLayer');
const marqueeBox = document.getElementById('marqueeBox');
const emptyStateEl = document.getElementById('emptyState');
const zoomLabel = document.getElementById('zoomLabel');
const projectSelect = document.getElementById('projectSelect');
const batchDock = document.getElementById('batchDock');
const batchCountEl = document.getElementById('batchCount');
const batchCompareBtn = document.getElementById('batchCompare');
const queueBadge = document.getElementById('queueBadge');
const queueDrawer = document.getElementById('queueDrawer');
const taskListEl = document.getElementById('taskList');
const fileInputModel = document.getElementById('fileInputModel');
const fileInputRef = document.getElementById('fileInputRef');
const fileInputReplace = document.getElementById('fileInputReplace');
const watchBtn = document.getElementById('btnWatchToggle');
const doubaoPanel = document.getElementById('doubaoPanel');
const doubaoDockBtn = document.getElementById('btnDoubaoDock');
const doubaoWebviewWrap = document.getElementById('doubaoWebviewWrap');
const bridgeTargetName = document.getElementById('bridgeTargetName');
const minimapCanvas = document.getElementById('minimapCanvas');
const minimapCtx = minimapCanvas.getContext('2d');

function toast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function snapshotCanvas() {
  return JSON.stringify({ nodes: state.nodes, edges: state.edges });
}

function updateUndoRedoButtons() {
  const undoBtn = document.getElementById('btnUndo');
  const redoBtn = document.getElementById('btnRedo');
  if (undoBtn) undoBtn.disabled = historyIndex <= 0;
  if (redoBtn) redoBtn.disabled = historyIndex < 0 || historyIndex >= historyStack.length - 1;
}

function resetHistory() {
  historyStack = [snapshotCanvas()];
  historyIndex = 0;
  updateUndoRedoButtons();
}

function pushHistorySnapshot() {
  const snap = snapshotCanvas();
  if (historyIndex >= 0 && historyStack[historyIndex] === snap) return;
  if (historyIndex < historyStack.length - 1) {
    historyStack.length = historyIndex + 1;
  }
  historyStack.push(snap);
  if (historyStack.length > MAX_HISTORY_STEPS) {
    historyStack.shift();
  }
  historyIndex = historyStack.length - 1;
  updateUndoRedoButtons();
}

function restoreHistoryIndex(idx) {
  if (idx < 0 || idx >= historyStack.length) return false;
  try {
    const parsed = JSON.parse(historyStack[idx]);
    historyIndex = idx;
    state.nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
    state.edges = Array.isArray(parsed.edges) ? parsed.edges : [];
    const validIds = new Set(state.nodes.map((n) => n.id));
    for (const id of [...state.selectedIds]) {
      if (!validIds.has(id)) state.selectedIds.delete(id);
    }
    renderNodes();
    renderMinimap();
    updateUndoRedoButtons();
    scheduleSave({ skipHistory: true });
    return true;
  } catch {
    return false;
  }
}

function undoCanvas() {
  // Flush any pending typed text change first so undo reverts cleanly
  if (historyTypingTimer) {
    clearTimeout(historyTypingTimer);
    historyTypingTimer = null;
    pushHistorySnapshot();
  }
  if (historyIndex <= 0) {
    toast('已经撤回到最早一步了', 'info');
    return;
  }
  if (restoreHistoryIndex(historyIndex - 1)) {
    toast(`已撤回（可继续撤回 ${historyIndex} 步）`, 'info');
  }
}

function redoCanvas() {
  if (historyIndex >= historyStack.length - 1) {
    toast('已经是最新的状态了', 'info');
    return;
  }
  if (restoreHistoryIndex(historyIndex + 1)) {
    toast('已重做', 'info');
  }
}

function copySelectedNodes() {
  if (state.selectedIds.size === 0) return false;
  const selectedNodes = state.nodes.filter((n) => state.selectedIds.has(n.id));
  if (!selectedNodes.length) return false;
  const selSet = new Set(selectedNodes.map((n) => n.id));
  const internalEdges = state.edges.filter((ed) => selSet.has(ed.from) && selSet.has(ed.to));

  clipboardNodesBuffer = {
    nodes: JSON.parse(JSON.stringify(selectedNodes)),
    edges: JSON.parse(JSON.stringify(internalEdges)),
    pasteCount: 0,
    copiedAt: Date.now(),
  };

  // Write a lightweight sentinel to OS clipboard so an older OS screenshot won't hijack Cmd+V
  try {
    navigator.clipboard?.writeText?.(`render-canvas-nodes:${clipboardNodesBuffer.copiedAt}`).catch?.(() => {});
  } catch {}

  const edgeNote = internalEdges.length ? `（含 ${internalEdges.length} 条连线）` : '';
  toast(`已复制 ${selectedNodes.length} 张卡片${edgeNote}，按 ⌘V / Ctrl+V 粘贴`, 'success');
  return true;
}

function pasteCopiedNodes() {
  if (!clipboardNodesBuffer.nodes || clipboardNodesBuffer.nodes.length === 0) return false;
  clipboardNodesBuffer.pasteCount += 1;
  const step = clipboardNodesBuffer.pasteCount;
  const ts = Date.now();

  // Compute bounding box of copied nodes to decide clean cascade offset vs viewport center
  const minX = Math.min(...clipboardNodesBuffer.nodes.map((n) => Number(n.x || 0)));
  const minY = Math.min(...clipboardNodesBuffer.nodes.map((n) => Number(n.y || 0)));
  const maxX = Math.max(...clipboardNodesBuffer.nodes.map((n) => Number(n.x || 0) + Number(n.width || 300)));
  const maxY = Math.max(...clipboardNodesBuffer.nodes.map((n) => Number(n.y || 0) + 320));

  const vrect = viewportEl.getBoundingClientRect();
  const viewMinX = -state.viewport.x / state.viewport.scale;
  const viewMinY = -state.viewport.y / state.viewport.scale;
  const viewMaxX = (vrect.width - state.viewport.x) / state.viewport.scale;
  const viewMaxY = (vrect.height - state.viewport.y) / state.viewport.scale;
  const overlapsView = maxX >= viewMinX && minX <= viewMaxX && maxY >= viewMinY && minY <= viewMaxY;

  let dx = 48 * step;
  let dy = 48 * step;
  if (!overlapsView) {
    const cx = (viewMinX + viewMaxX) / 2;
    const cy = (viewMinY + viewMaxY) / 2;
    dx = Math.round(cx - (minX + maxX) / 2 + 24 * (step - 1));
    dy = Math.round(cy - (minY + maxY) / 2 + 24 * (step - 1));
  }

  const idMap = new Map();
  const newNodes = clipboardNodesBuffer.nodes.map((orig, idx) => {
    const copy = JSON.parse(JSON.stringify(orig));
    const newId = `node_${ts}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    idMap.set(orig.id, newId);
    copy.id = newId;
    copy.x = Math.round(Number(orig.x || 0) + dx);
    copy.y = Math.round(Number(orig.y || 0) + dy);
    copy.createdAt = new Date().toISOString();
    // Clear transient running/task fields so copied cards never spawn stuck loading spinners
    if (copy.status === 'running' || copy.status === 'waiting_turn' || copy.status === 'queued') {
      copy.status = copy.imageUrl ? 'done' : undefined;
    }
    delete copy.taskId;
    delete copy.startedAt;
    delete copy.stageLabel;
    delete copy.error;
    delete copy.revealToken;
    if (copy.parentId && idMap.has(copy.parentId)) copy.parentId = idMap.get(copy.parentId);
    else if (copy.parentId && !clipboardNodesBuffer.nodes.some((n) => n.id === copy.parentId)) copy.parentId = null;
    return copy;
  });

  // Remap parentId / sourceNodeId / originModelNodeId if inside the copied group
  for (const n of newNodes) {
    if (n.parentId && idMap.has(n.parentId)) n.parentId = idMap.get(n.parentId);
    if (n.sourceNodeId && idMap.has(n.sourceNodeId)) n.sourceNodeId = idMap.get(n.sourceNodeId);
    if (n.originModelNodeId && idMap.has(n.originModelNodeId)) n.originModelNodeId = idMap.get(n.originModelNodeId);
  }

  const newEdges = (clipboardNodesBuffer.edges || [])
    .filter((ed) => idMap.has(ed.from) && idMap.has(ed.to))
    .map((ed, idx) => ({
      ...JSON.parse(JSON.stringify(ed)),
      id: `edge_${ts}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      from: idMap.get(ed.from),
      to: idMap.get(ed.to),
    }));

  state.nodes.push(...newNodes);
  state.edges.push(...newEdges);
  state.selectedIds.clear();
  for (const n of newNodes) state.selectedIds.add(n.id);

  renderNodes();
  scheduleSave();
  toast(`已粘贴 ${newNodes.length} 张卡片${newEdges.length ? `（保留 ${newEdges.length} 条连线）` : ''}`, 'success');
  return true;
}

function scheduleSave(opts = {}) {
  const skipHistory = Boolean(opts?.skipHistory);
  if (!skipHistory) {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
      if (historyTypingTimer) clearTimeout(historyTypingTimer);
      historyTypingTimer = setTimeout(() => {
        historyTypingTimer = null;
        pushHistorySnapshot();
      }, 450);
    } else {
      pushHistorySnapshot();
    }
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!state.projectId) return;
    const payload = JSON.stringify({
      name: state.projectName,
      viewport: state.viewport,
      nodes: state.nodes,
      edges: state.edges,
    });
    const doSave = () => api(`/api/projects/${state.projectId}`, { method: 'PUT', body: payload });
    try {
      await doSave();
    } catch (err) {
      // Transient retry once in case local server restarted briefly
      if (/failed to fetch|network/i.test(String(err?.message || ''))) {
        await new Promise((r) => setTimeout(r, 700));
        try {
          await doSave();
          return;
        } catch (retryErr) {
          toast(`保存失败：${retryErr.message}`, 'warn');
          return;
        }
      }
      toast(`保存失败：${err.message}`, 'warn');
    }
  }, 260);
}

let cachedViewportRect = null;
let lastAppliedScale = null;
let viewportRafId = 0;
let navIdleTimer = null;
let minimapTimer = null;
let lastMinimapAt = 0;
let nodeDragRafId = 0;
let pendingNodeDragDelta = null;

function getViewportRect() {
  if (!cachedViewportRect) {
    cachedViewportRect = viewportEl.getBoundingClientRect();
  }
  return cachedViewportRect;
}

function invalidateViewportRect() {
  cachedViewportRect = null;
}

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => invalidateViewportRect()).observe(viewportEl);
}
window.addEventListener('resize', invalidateViewportRect);

function scheduleMinimap() {
  const now = performance.now();
  const wait = 90 - (now - lastMinimapAt);
  if (wait <= 0) {
    if (minimapTimer) {
      clearTimeout(minimapTimer);
      minimapTimer = null;
    }
    lastMinimapAt = now;
    renderMinimap();
  } else if (!minimapTimer) {
    minimapTimer = setTimeout(() => {
      minimapTimer = null;
      lastMinimapAt = performance.now();
      renderMinimap();
    }, wait);
  }
}

function syncBackgroundGrid() {
  const { x, y, scale } = state.viewport;
  viewportEl.style.backgroundPosition = `${x}px ${y}px`;
  viewportEl.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
}

function markNavigating() {
  viewportEl.classList.add('is-navigating');
  if (navIdleTimer) clearTimeout(navIdleTimer);
  navIdleTimer = setTimeout(() => {
    navIdleTimer = null;
    viewportEl.classList.remove('is-navigating');
    syncBackgroundGrid();
    renderMinimap();
  }, 140);
}

function applyViewport({ fast = false } = {}) {
  const { x, y, scale } = state.viewport;
  worldEl.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;

  if (scale !== lastAppliedScale) {
    lastAppliedScale = scale;
    zoomLabel.textContent = scale < 0.1 ? `${(scale * 100).toFixed(1)}%` : `${Math.round(scale * 100)}%`;
    // Adaptive edge stroke: fine & crisp when zoomed in, bold & high-contrast when zoomed out
    const s = Math.max(0.15, scale || 1);
    const targetScreenStroke = s < 1 ? Math.min(3.8, 1.75 + (1 - s) * 2.8) : Math.max(1.25, 1.75 / Math.pow(s, 0.35));
    const worldStroke = Number((targetScreenStroke / s).toFixed(2));
    const dashOn = Number(Math.max(5, 6 / s).toFixed(1));
    const dashOff = Number(Math.max(4, 4.5 / s).toFixed(1));
    edgesLayer.style.setProperty('--edge-w', `${worldStroke}px`);
    edgesLayer.style.setProperty('--edge-dash', `${dashOn} ${dashOff}`);
    edgesLayer.classList.toggle('is-zoomed-out', s < 0.72);
    if (!fast) viewportEl.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
  }

  if (fast) {
    markNavigating();
    scheduleMinimap();
  } else {
    syncBackgroundGrid();
    renderMinimap();
  }
}

function scheduleApplyViewport() {
  if (viewportRafId) return;
  viewportRafId = requestAnimationFrame(() => {
    viewportRafId = 0;
    applyViewport({ fast: true });
  });
}

function screenToWorld(clientX, clientY) {
  const rect = getViewportRect();
  return {
    x: (clientX - rect.left - state.viewport.x) / state.viewport.scale,
    y: (clientY - rect.top - state.viewport.y) / state.viewport.scale,
  };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Minimap Rendering (Huobao-Canvas style)
function renderMinimap() {
  const w = minimapCanvas.width;
  const h = minimapCanvas.height;
  minimapCtx.clearRect(0, 0, w, h);

  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const rect = getViewportRect();
  const viewMinX = -state.viewport.x / state.viewport.scale;
  const viewMinY = -state.viewport.y / state.viewport.scale;
  const viewW = rect.width / state.viewport.scale;
  const viewH = rect.height / state.viewport.scale;

  let minX = viewMinX;
  let minY = viewMinY;
  let maxX = viewMinX + viewW;
  let maxY = viewMinY + viewH;

  for (const n of state.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + (n.width || 300));
    maxY = Math.max(maxY, n.y + 340);
  }

  const pad = 260;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  const spanX = Math.max(800, maxX - minX);
  const spanY = Math.max(600, maxY - minY);
  const scale = Math.min((w - 14) / spanX, (h - 14) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;

  minimapBounds = { minX, minY, scale, offX, offY };

  // Draw nodes
  for (const n of state.nodes) {
    const nx = offX + (n.x - minX) * scale;
    const ny = offY + (n.y - minY) * scale;
    const nw = Math.max(6, (n.width || 300) * scale);
    const nh = Math.max(5, 290 * scale);
    const selected = state.selectedIds.has(n.id);

    minimapCtx.fillStyle = selected
      ? isLight
        ? '#111827'
        : '#ffffff'
      : n.kind === 'reference'
        ? 'rgba(244, 114, 182, 0.55)'
        : n.kind === 'banana4k'
          ? 'rgba(245, 185, 66, 0.65)'
          : n.kind === 'doubao'
            ? 'rgba(34, 211, 238, 0.6)'
            : isLight
              ? 'rgba(15, 23, 42, 0.28)'
              : 'rgba(255, 255, 255, 0.25)';

    minimapCtx.beginPath();
    minimapCtx.roundRect(nx, ny, nw, nh, 2);
    minimapCtx.fill();
  }

  // Draw viewport frame
  const vx = offX + (viewMinX - minX) * scale;
  const vy = offY + (viewMinY - minY) * scale;
  const vw = viewW * scale;
  const vh = viewH * scale;
  minimapCtx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.5)' : 'rgba(255, 255, 255, 0.45)';
  minimapCtx.lineWidth = 1;
  minimapCtx.strokeRect(vx, vy, vw, vh);
}

// Reference Controls Constraint Builder
function describeRefControls(refNode, index = 0, total = 1) {
  if (!refNode) return '';
  const c = refNode.refControls || { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 };
  const include = [];
  const exclude = [];
  if (c.lighting) include.push('光影方向与明暗层次');
  else exclude.push('不要照搬光影');
  if (c.atmosphere) include.push('整体画面氛围感与色温情绪');
  else exclude.push('不要照搬氛围色调');
  if (c.material) include.push('核心表面材质与肌理质感');
  else exclude.push('材质不照搬参考图（严格以文字提示词与原模型设定为准）');
  if (c.furniture) include.push('软装风格与造型语言');
  else exclude.push('软装造型与家具布局严格保持原模型截图不变');

  const strength = Number(c.strength ?? 70);
  const strengthText = strength >= 85 ? '高强度' : strength >= 55 ? '中等强度' : '轻度';
  const note = refNode.refNote?.trim() ? `；补充说明：${refNode.refNote.trim()}` : '';
  const prefix = total > 1 ? `参考图${index + 1}（${refNode.title || `参考${index + 1}`}）约束` : '参考约束';
  return `${prefix}（${strength}% · ${strengthText}）：仅提取${include.join('、') || '视觉情绪'}；排除：${exclude.join('，')}${note}。`;
}

// Trace upstream lineage from any card back to its Root Original 3D/CAD Model Screenshot
function traceOriginModelNode(startNodeId) {
  const visited = new Set();
  let cur = state.nodes.find((n) => n.id === startNodeId);
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    if (cur.kind === 'source' && cur.imageUrl) return cur;
    if (cur.originModelNodeId) {
      const direct = state.nodes.find((n) => n.id === cur.originModelNodeId);
      if (direct && direct.imageUrl) return direct;
    }
    if (cur.sourceNodeId) {
      const src = state.nodes.find((n) => n.id === cur.sourceNodeId);
      if (src) {
        cur = src;
        continue;
      }
    }
    if (cur.parentId) {
      const parent = state.nodes.find((n) => n.id === cur.parentId);
      if (parent) {
        cur = parent;
        continue;
      }
    }
    if (cur.kind === 'prompt_hub') {
      const modelEdge = state.edges.find((e) => e.to === cur.id && e.edgeType === 'model');
      if (modelEdge) {
        cur = state.nodes.find((n) => n.id === modelEdge.from);
        continue;
      }
    }
    const inEdge = state.edges.find((e) => e.to === cur.id && (e.edgeType === 'model' || e.edgeType === 'output'));
    if (inEdge) {
      cur = state.nodes.find((n) => n.id === inEdge.from);
      continue;
    }
    break;
  }
  return null;
}

function getHubConnections(hubNode) {
  const modelEdges = state.edges.filter((e) => e.to === hubNode.id && e.edgeType === 'model');
  const modelNodes = modelEdges
    .map((edge) => ({ edge, node: state.nodes.find((n) => n.id === edge.from) }))
    .filter((item) => Boolean(item.node));
  const refEdges = state.edges.filter((e) => e.to === hubNode.id && e.edgeType === 'reference');
  const refNodes = refEdges
    .map((edge) => ({ edge, node: state.nodes.find((n) => n.id === edge.from) }))
    .filter((item) => Boolean(item.node));
  return {
    modelNodes, // array of { edge, node } for multi-image batch fan-in!
    modelNode: modelNodes[0]?.node || null,
    modelEdge: modelNodes[0]?.edge || null,
    refNodes, // array of { edge, node } for multi-reference fan-in!
    refNode: refNodes[0]?.node || null,
    refEdge: refNodes[0]?.edge || null,
  };
}

function assembleHubPrompt(hubNode) {
  const { modelNode, refNodes } = getHubConnections(hubNode);
  const originModel = modelNode && modelNode.kind !== 'source' ? traceOriginModelNode(modelNode.id) : null;
  const parts = [];
  if (originModel && originModel.id !== modelNode.id) {
    parts.push(
      '【线性双图溯源】已同时关联「上一版效果图」与「最原始模型截图」：保留上一版已确认的光影与未改动部分，同时严格核对最原始模型截图中的真实墙体、门窗、柜体与结构细节，修正任何原模型不存在的多余幻觉元素。'
    );
  } else if (modelNode) {
    parts.push('【模型结构锁定】以模型截图为严格空间基准，100%保留墙体、门窗比例、家具轮廓与相机视角不变。');
  }
  const readyRefs = (refNodes || []).map((r) => r.node).filter((n) => Boolean(n.imageUrl));
  readyRefs.forEach((rNode, idx) => {
    parts.push(`【${describeRefControls(rNode, idx, readyRefs.length)}】`);
  });
  const userText = (hubNode.prompt || '').trim();
  parts.push(`【设计要求】${userText || PROMPT_PRESETS[0].text}`);
  return parts.join('\n');
}

function getRefShortSummary(refNode) {
  const c = refNode?.refControls || { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 };
  const on = [];
  if (c.lighting) on.push('光影');
  if (c.atmosphere) on.push('氛围');
  if (c.material) on.push('材质');
  if (c.furniture) on.push('软装');
  const offMat = c.material ? '' : ' · 不改材质';
  return `${on.join('+') || '基础'} ${c.strength ?? 70}%${offMat}`;
}

function refreshNodeMetricsCache() {
  nodeMetricsCache.clear();
  nodesLayer.querySelectorAll('.node-card').forEach((cardEl) => {
    const id = cardEl.dataset.nodeId;
    if (!id) return;
    const modelPortEl = cardEl.querySelector('.port-in-model');
    const refPortEl = cardEl.querySelector('.port-in-ref');
    nodeMetricsCache.set(id, {
      w: cardEl.offsetWidth,
      h: cardEl.offsetHeight,
      modelPortY: modelPortEl ? modelPortEl.offsetTop + modelPortEl.offsetHeight / 2 : 75,
      refPortY: refPortEl ? refPortEl.offsetTop + refPortEl.offsetHeight / 2 : 125,
    });
  });
}

// Render Bezier Edges
function renderEdges({ useCache = false } = {}) {
  const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
  const parts = [];

  for (const edge of state.edges) {
    const from = nodeMap.get(edge.from);
    const to = nodeMap.get(edge.to);
    if (!from || !to) continue;

    let fw;
    let fh;
    let th;
    let modelPortY;
    let refPortY;
    if (useCache) {
      const fm = nodeMetricsCache.get(from.id);
      const tm = nodeMetricsCache.get(to.id);
      fw = fm ? fm.w : from.width || 296;
      fh = fm ? fm.h : 280;
      th = tm ? tm.h : 280;
      modelPortY = tm ? tm.modelPortY : 75;
      refPortY = tm ? tm.refPortY : 125;
    } else {
      const fromEl = nodesLayer.querySelector(`[data-node-id="${from.id}"]`);
      const toEl = nodesLayer.querySelector(`[data-node-id="${to.id}"]`);
      fw = fromEl ? fromEl.offsetWidth : from.width || 296;
      fh = fromEl ? fromEl.offsetHeight : 280;
      th = toEl ? toEl.offsetHeight : 280;
      const fModelPort = fromEl?.querySelector('.port-in-model');
      const fRefPort = fromEl?.querySelector('.port-in-ref');
      if (fromEl) {
        nodeMetricsCache.set(from.id, {
          w: fw,
          h: fh,
          modelPortY: fModelPort ? fModelPort.offsetTop + fModelPort.offsetHeight / 2 : 75,
          refPortY: fRefPort ? fRefPort.offsetTop + fRefPort.offsetHeight / 2 : 125,
        });
      }
      const refPortEl = toEl?.querySelector('.port-in-ref');
      const modelPortEl = toEl?.querySelector('.port-in-model');
      modelPortY = modelPortEl ? modelPortEl.offsetTop + modelPortEl.offsetHeight / 2 : 75;
      refPortY = refPortEl ? refPortEl.offsetTop + refPortEl.offsetHeight / 2 : 125;
      if (toEl) {
        nodeMetricsCache.set(to.id, {
          w: toEl.offsetWidth,
          h: th,
          modelPortY,
          refPortY,
        });
      }
    }

    const x1 = from.x + fw;
    const y1 = from.y + fh * 0.5;
    const x2 = to.x;
    let y2 = to.y + th * 0.5;
    if (to.kind === 'prompt_hub') {
      y2 = edge.edgeType === 'reference' ? to.y + refPortY : to.y + modelPortY;
    }

    const dx = Math.max(68, Math.abs(x2 - x1) * 0.48);
    const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

    let cls = '';
    if (edge.edgeType === 'model') cls = 'edge-model';
    else if (edge.edgeType === 'reference') cls = 'edge-reference';
    else if (to.kind === 'banana4k' || to.kind === 'banana_render') cls = 'edge-banana';
    else if (to.kind === 'doubao') cls = 'edge-doubao';

    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const label =
      edge.label ||
      (edge.edgeType === 'model'
        ? '模型'
        : edge.edgeType === 'reference'
          ? '氛围参考'
          : to.kind === 'banana4k'
            ? 'Banana 4K'
            : to.kind === 'banana_render'
              ? 'Banana 3'
              : '豆包 5.5');

    parts.push(`<path class="edge-path ${cls}" d="${d}" />`);
    parts.push(`<rect class="edge-label-bg" x="${mx - 31}" y="${my - 9}" width="62" height="18" rx="9" />`);
    parts.push(`<text class="edge-label-text" x="${mx}" y="${my}">${escapeHtml(label)}</text>`);
  }

  if (wireState) {
    const from = nodeMap.get(wireState.fromId);
    if (from) {
      const fm = useCache ? nodeMetricsCache.get(from.id) : null;
      const fromEl = useCache ? null : nodesLayer.querySelector(`[data-node-id="${from.id}"]`);
      const fw = fm ? fm.w : (fromEl ? fromEl.offsetWidth : from.width || 296);
      const fh = fm ? fm.h : (fromEl ? fromEl.offsetHeight : 280);
      const x1 = from.x + fw;
      const y1 = from.y + fh * 0.5;
      const x2 = wireState.curX;
      const y2 = wireState.curY;
      const dx = Math.max(60, Math.abs(x2 - x1) * 0.5);
      parts.push(`<path class="edge-path edge-temp" d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" />`);
    }
  }

  edgesLayer.innerHTML = parts.join('');
}

async function syncActiveTarget(explicitParentId = null) {
  if (!state.projectId) return;
  let targetId = explicitParentId;
  if (!targetId && state.selectedIds.size === 1) targetId = [...state.selectedIds][0];
  if (!targetId && state.activeHubId && state.nodes.some((n) => n.id === state.activeHubId)) targetId = state.activeHubId;
  const targetNode = targetId ? state.nodes.find((n) => n.id === targetId) : null;
  if (targetNode?.kind === 'prompt_hub') state.activeHubId = targetNode.id;

  bridgeTargetName.textContent = targetNode ? targetNode.title || '未命名节点' : '空白画布（建议选中提示词节点）';

  if (IS_DESKTOP) {
    window.renderCanvasDesktop.setActiveIngestContext({
      projectId: state.projectId,
      parentNodeId: targetNode ? targetNode.id : null,
      engineLabel: state.doubaoCurrentLabel,
    });
  }
  try {
    await api('/api/watch-target', {
      method: 'POST',
      body: JSON.stringify({ projectId: state.projectId, parentNodeId: targetNode ? targetNode.id : null }),
    });
  } catch {
    // ignore
  }
}

function updateSelectionUI() {
  nodesLayer.querySelectorAll('.node-card').forEach((el) => {
    el.classList.toggle('selected', state.selectedIds.has(el.dataset.nodeId));
  });
  const count = state.selectedIds.size;
  if (count > 0) {
    batchDock.classList.remove('hidden');
    batchCountEl.textContent = `已选 ${count}`;
    const imgCount = [...state.selectedIds].filter((id) => state.nodes.find((n) => n.id === id)?.imageUrl).length;
    batchCompareBtn.classList.toggle('hidden', count !== 2 || imgCount !== 2);
  } else {
    batchDock.classList.add('hidden');
  }
  renderMinimap();
  syncActiveTarget();
}

// Render Nodes
function renderNodes() {
  emptyStateEl.classList.toggle('hidden', state.nodes.length > 0);
  nodesLayer.innerHTML = '';

  for (const node of state.nodes) {
    const card = document.createElement('div');
    card.className = `node-card kind-${node.kind || 'source'}${state.selectedIds.has(node.id) ? ' selected' : ''}`;
    card.dataset.nodeId = node.id;
    card.style.left = `${node.x}px`;
    card.style.top = `${node.y}px`;
    card.style.width = `${node.kind === 'prompt_hub' ? node.width || 356 : node.width || 296}px`;

    if (node.kind === 'prompt_hub') renderPromptHubCard(card, node);
    else if (node.kind === 'reference') renderReferenceCard(card, node);
    else renderImageCard(card, node);

    // Attach 6-point corner & edge resize handles to every card (Figma / Lovart style)
    attachResizeHandles(card, node);

    card.addEventListener('pointerdown', (e) => {
      if (state.spaceDown || e.button !== 0) return;
      if (e.target.closest('button, input, textarea, select, .port, .ref-chip, .node-upload-placeholder, .resize-handle')) return;
      e.stopPropagation();

      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        if (state.selectedIds.has(node.id)) state.selectedIds.delete(node.id);
        else state.selectedIds.add(node.id);
      } else if (!state.selectedIds.has(node.id)) {
        state.selectedIds.clear();
        state.selectedIds.add(node.id);
      }
      updateSelectionUI();

      const movingNodes = state.nodes.filter((n) => state.selectedIds.has(n.id));
      refreshNodeMetricsCache();
      dragState = {
        type: 'nodes',
        startX: e.clientX,
        startY: e.clientY,
        origins: movingNodes.map((n) => ({
          node: n,
          x: n.x,
          y: n.y,
          el: nodesLayer.querySelector(`[data-node-id="${n.id}"]`),
        })),
      };
    });

    nodesLayer.appendChild(card);
  }

  requestAnimationFrame(() => {
    refreshNodeMetricsCache();
    renderEdges({ useCache: true });
    renderMinimap();
  });
  updateSelectionUI();
}

function renderImageCard(card, node) {
  const metaMap = {
    source: { dot: 'dot-model', label: '模型图' },
    doubao: { dot: 'dot-cyan', label: '豆包 5.5' },
    banana_render: { dot: 'dot-hub', label: 'Banana 3' },
    banana4k: { dot: 'dot-gold', label: 'Banana 4K' },
    muse_upscale: { dot: 'dot-gold', label: 'Muse 放大' },
  };
  const meta = metaMap[node.kind] || metaMap.source;
  const statusTag = node.status === 'queued' ? '<span class="node-status-tag">排队中</span>' : '';
  const annBadge =
    Array.isArray(node.annotations) && node.annotations.length > 0
      ? `<span class="node-ann-badge">批注 ${node.annotations.length}</span>`
      : '';
  const deliveredBadge = node.deliveredTo?.roomName
    ? `<span class="node-delivered-badge">✓ 已同步 · ${escapeHtml(node.deliveredTo.floor || '')} ${escapeHtml(node.deliveredTo.roomName)}</span>`
    : '';

  let hoverBtns = '';
  if (node.kind === 'source') {
    hoverBtns = `
      <button class="hover-btn" data-act="toggle-reference" title="转为参考图并显示光影/氛围/材质/百分比面板">设为参考图</button>
      <button class="hover-btn" data-act="upload-slot">换图</button>
      <button class="hover-btn" data-act="annotate">红框</button>
      <button class="hover-btn hover-btn-primary" data-act="spawn-hub">连提示词</button>
      ${node.imageUrl ? '<button class="hover-btn" data-act="deliver-arch" title="发送给 3D 交互师并同步到指定房间">发给交互师</button>' : ''}
      ${IS_DESKTOP && node.imagePath ? '<button class="hover-btn" data-act="copy-img">复制</button>' : ''}
    `;
  } else if (node.kind === 'doubao' || node.kind === 'banana_render') {
    hoverBtns = `
      <button class="hover-btn hover-btn-primary" data-act="deliver-arch" title="确认定稿并直接同步给 3D 交互师对应空间">发给交互师</button>
      <button class="hover-btn" data-act="muse-upscale" title="跑 Muse 额度放大（全景约3008×1504），放大完自动交交互师">放大</button>
      <button class="hover-btn" data-act="annotate">红框局改</button>
      <button class="hover-btn" data-act="spawn-hub">改词迭代</button>
      <button class="hover-btn" data-act="toggle-reference">作参考图</button>
      <button class="hover-btn" data-act="compare">对比</button>
      <button class="hover-btn" data-act="download">保存</button>
    `;
  } else {
    hoverBtns = `
      <button class="hover-btn hover-btn-primary" data-act="deliver-arch" title="确认定稿并直接同步给 3D 交互师对应空间">发给交互师</button>
      <button class="hover-btn" data-act="muse-upscale" title="跑 Muse 额度放大，放大完自动交交互师">放大</button>
      <button class="hover-btn" data-act="compare">4K 对比</button>
      <button class="hover-btn" data-act="annotate">红框再改</button>
      <button class="hover-btn" data-act="spawn-hub">迭代</button>
      <button class="hover-btn" data-act="toggle-reference">作参考图</button>
      <button class="hover-btn" data-act="download">保存</button>
    `;
  }

  const isGenerating = node.status === 'running' || node.status === 'waiting_turn' || node.status === 'queued';
  const isFailed = node.status === 'failed';

  let mediaHtml = '';
  if (isGenerating && !node.imageUrl) {
    const ghostSrc = node.previewImageUrl || node.sourceImageUrl || '';
    const isRunning = node.status === 'running';
    const isWaitingTurn = node.status === 'waiting_turn';
    const waitPos = Math.max(1, Number(node.queuePosition || 1));
    mediaHtml = `
      <div class="node-media-wrap">
        <div class="node-gen-stage" data-gen-node="${node.id}">
          ${ghostSrc ? `<img class="node-gen-ghost" src="${ghostSrc}" alt="" />` : ''}
          ${isRunning || isWaitingTurn ? '<div class="node-gen-shimmer"></div>' : ''}
          <div class="node-gen-hud">
            <div class="gen-hud-title">
              <span class="gen-pulse" style="${isRunning ? '' : isWaitingTurn ? 'background:#60a5fa;' : 'background:#9ca3af;animation:none;'}"></span>
              <span>${isRunning ? escapeHtml(node.stageLabel || '正在渲染高清效果图') : isWaitingTurn ? `自动接力排队中 · 第 ${waitPos + 1} 张` : '已在画布就绪 · 等待触发'}</span>
            </div>
            <div class="gen-countdown" data-countdown-for="${node.id}">
              ${
                isRunning
                  ? `预计还剩 ~${node.estimatedSec || 22}s`
                  : isWaitingTurn
                    ? `前一张完成后自动接力开始（预计 ~${waitPos * (node.estimatedSec || 22)}s）`
                    : '聊天框说「处理画布队列」或填 AI Studio Key 秒出图'
              }
            </div>
            ${
              isRunning
                ? `<div class="gen-bar-track"><div class="gen-bar-fill" data-bar-for="${node.id}"></div></div>
                   <div class="gen-queued-actions"><button class="hover-btn" data-act="cancel-node">取消任务</button></div>`
                : isWaitingTurn
                  ? `<div class="gen-bar-track"><div class="gen-bar-fill" style="width:6%;opacity:0.45;"></div></div>`
                  : `<div class="gen-queued-actions">
                       <button class="hover-btn hover-btn-primary" data-act="copy-trigger">复制触发指令</button>
                       <button class="hover-btn" data-act="open-api-settings">填 API Key</button>
                     </div>`
            }
          </div>
        </div>
      </div>`;
  } else if (isFailed && !node.imageUrl) {
    mediaHtml = `
      <div class="node-media-wrap">
        <div class="node-gen-stage">
          <div class="node-gen-hud">
            <div class="gen-hud-title" style="color:#fca5a5;">生成失败</div>
            <div class="gen-error-text">${escapeHtml(node.error || '请检查 API Key 或重试')}</div>
            <div class="gen-queued-actions">
              <button class="hover-btn hover-btn-primary" data-act="retry-node">一键重试</button>
              <button class="hover-btn" data-act="open-api-settings">检查设置</button>
            </div>
          </div>
        </div>
      </div>`;
  } else if (node.imageUrl) {
    const shouldReveal = revealingNodeIds.has(node.id);
    if (shouldReveal) {
      setTimeout(() => revealingNodeIds.delete(node.id), 1500);
    }
    const customH = node.mediaHeight ? `style="height:${node.mediaHeight}px;"` : '';
    mediaHtml = `<div class="node-media-wrap">
         <div class="node-media ${node.mediaHeight ? 'custom-sized' : ''}" ${customH} title="双击细节对比">
           <img class="${shouldReveal ? 'reveal-sharp' : ''}" src="${node.annotatedImageUrl || node.imageUrl}" alt="" />
           ${annBadge}
           ${deliveredBadge}
           <div class="media-hover-bar">${hoverBtns}</div>
         </div>
       </div>`;
  } else {
    mediaHtml = `<div class="node-media-wrap">
         <div class="node-upload-placeholder" data-act="upload-slot">
           <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
           <span>点击上传或拖入模型截图</span>
         </div>
       </div>`;
  }

  // AI Studio-style elapsed time & token telemetry footer
  let telemetryHtml = '';
  if (node.imageUrl && (node.elapsedMs || node.tokenCount || node.providerLabel)) {
    const timeStr = node.elapsedMs ? `${(node.elapsedMs / 1000).toFixed(1)}s` : '';
    const tokenStr = typeof node.tokenCount === 'number' ? `${node.tokenCount.toLocaleString()} tokens` : '';
    telemetryHtml = `
      <div class="node-telemetry">
        <div class="telemetry-pills">
          ${timeStr ? `<span class="telemetry-stat">用时 ${timeStr}</span>` : ''}
          ${tokenStr ? `<span class="telemetry-stat">${tokenStr}</span>` : ''}
        </div>
        <span>${escapeHtml(node.providerLabel || '')}</span>
      </div>`;
  }

  card.innerHTML = `
    <div class="port port-out" data-port-out="model" title="拖出连线到提示词节点">+</div>
    <div class="node-header">
      <span class="dot ${meta.dot}"></span>
      <input class="node-title-input" type="text" value="${escapeHtml(node.title || '未命名')}" />
      <span class="node-type-label">${meta.label}</span>
      ${statusTag}
    </div>
    ${mediaHtml}
    ${telemetryHtml}
  `;

  bindCommonCardEvents(card, node);
  card.querySelector('.node-media')?.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    openCompareForNode(node);
  });
}

function renderReferenceCard(card, node) {
  if (!node.refControls) {
    node.refControls = { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 };
  }
  const c = node.refControls;

  const hoverBtns = `
    <button class="hover-btn" data-act="toggle-reference" title="切回普通模型图卡片">转为模型图</button>
    <button class="hover-btn" data-act="upload-slot">换参考图</button>
    ${IS_DESKTOP && node.imagePath ? '<button class="hover-btn" data-act="copy-img">复制图</button>' : ''}
  `;

  const customH = node.mediaHeight ? `style="height:${node.mediaHeight}px;"` : '';
  const mediaHtml = node.imageUrl
    ? `<div class="node-media-wrap">
         <div class="node-media ${node.mediaHeight ? 'custom-sized' : ''}" ${customH}>
           <img src="${node.imageUrl}" alt="" />
           <div class="media-hover-bar">${hoverBtns}</div>
         </div>
       </div>`
    : `<div class="node-media-wrap">
         <div class="node-upload-placeholder" data-act="upload-slot">
           <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
           <span>点击上传光影 / 氛围参考图</span>
         </div>
       </div>`;

  card.innerHTML = `
    <div class="port port-out" data-port-out="reference" title="拖出连线到提示词节点的参考图输入口">+</div>
    <div class="node-header">
      <span class="dot dot-ref"></span>
      <input class="node-title-input" type="text" value="${escapeHtml(node.title || '氛围参考')}" />
      <span class="node-type-label">参考图</span>
    </div>
    ${mediaHtml}
    <div class="node-body">
      <div class="ref-controls">
        <div class="ref-controls-title">
          <span>参考参与维度</span>
          <span class="ref-pct-label">${c.strength ?? 70}%</span>
        </div>
        <div class="ref-chips">
          <button class="ref-chip ${c.lighting ? 'on' : ''}" data-ref-key="lighting">光影明暗</button>
          <button class="ref-chip ${c.atmosphere ? 'on' : ''}" data-ref-key="atmosphere">氛围色温</button>
          <button class="ref-chip ${c.material ? 'on' : ''}" data-ref-key="material">材质一致</button>
          <button class="ref-chip ${c.furniture ? 'on' : ''}" data-ref-key="furniture">软装风格</button>
        </div>
        <div class="ref-slider-row">
          <span>强度</span>
          <input type="range" min="20" max="100" step="5" value="${c.strength ?? 70}" class="ref-strength-slider" />
        </div>
        <input type="text" class="ref-note-input" placeholder="补充说明（例：只要日落光感，材质按词走）" value="${escapeHtml(node.refNote || '')}" />
      </div>
    </div>
  `;

  bindCommonCardEvents(card, node);

  card.querySelectorAll('.ref-chip').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      node.refControls[chip.dataset.refKey] = !node.refControls[chip.dataset.refKey];
      renderNodes();
      scheduleSave();
    });
  });

  const slider = card.querySelector('.ref-strength-slider');
  const pctLabel = card.querySelector('.ref-pct-label');
  slider.addEventListener('input', (e) => {
    node.refControls.strength = Number(e.target.value);
    pctLabel.textContent = `${node.refControls.strength}%`;
    scheduleSave();
    state.edges
      .filter((ed) => ed.from === node.id)
      .forEach((ed) => {
        const hub = state.nodes.find((n) => n.id === ed.to && n.kind === 'prompt_hub');
        if (hub) updateHubPreviewOnly(hub);
      });
  });

  card.querySelector('.ref-note-input').addEventListener('input', (e) => {
    node.refNote = e.target.value;
    scheduleSave();
    state.edges
      .filter((ed) => ed.from === node.id)
      .forEach((ed) => {
        const hub = state.nodes.find((n) => n.id === ed.to && n.kind === 'prompt_hub');
        if (hub) updateHubPreviewOnly(hub);
      });
  });
}

function renderPromptHubCard(card, node) {
  const { modelNodes, refNodes } = getHubConnections(node);
  // Migrate legacy model IDs cleanly to the streamlined Doubao + Nano Banana 3 options
  if (node.selectedModel === 'jimeng55') node.selectedModel = 'doubao55';
  if (['banana4k', 'banana21', 'banana2', 'banana1'].includes(node.selectedModel)) {
    if (node.selectedModel === 'banana4k' && !node.resolution) node.resolution = '4K';
    node.selectedModel = 'banana3';
  }
  const selectedModel = node.selectedModel || 'doubao55';
  const resolution = node.resolution || lastResolution();
  const aspectRatio = node.aspectRatio || 'auto';
  const thinkingLevel = node.thinkingLevel || 'medium';
  const statusTag = node.status === 'queued' ? '<span class="node-status-tag">排队中</span>' : '';
  const readyModels = modelNodes.filter((m) => Boolean(m.node.imageUrl));
  const modelCount = modelNodes.length;
  const refCount = refNodes.length;
  const readyRefs = refNodes.map((r) => r.node).filter((n) => Boolean(n.imageUrl));

  let modelListHtml = '';
  if (modelCount > 0) {
    modelListHtml = modelNodes
      .map(({ edge, node: mNode }, idx) => {
        const thumb =
          mNode.annotatedImageUrl || mNode.imageUrl
            ? `<img class="hub-slot-thumb" src="${mNode.annotatedImageUrl || mNode.imageUrl}" alt="" />`
            : `<div class="hub-slot-thumb hub-slot-thumb-empty"><span class="dot dot-model"></span></div>`;
        return `
          <div class="hub-slot connected">
            ${thumb}
            <div class="hub-slot-meta">
              <div class="hub-slot-name">${modelCount > 1 ? `#${idx + 1} ` : ''}${escapeHtml(mNode.title)}</div>
              <div class="hub-slot-sub">${mNode.imageUrl ? '模型结构已连入' : '已连线 · 待上传模型图'}</div>
            </div>
            <button class="hub-unlink-btn" data-unlink="${edge.id}" title="断开连线">✕</button>
          </div>`;
      })
      .join('');
  } else {
    modelListHtml = `
      <div class="hub-slot">
        <div class="hub-slot-meta">
          <div class="hub-slot-name">模型底图输入（支持多张并发）</div>
          <div class="hub-slot-sub">可把多张模型卡片的 + 都连到这里同时出图</div>
        </div>
      </div>`;
  }

  let refListHtml = '';
  if (refCount > 0) {
    refListHtml =
      refNodes
        .map(({ edge, node: rNode }, idx) => {
          const thumb = rNode.imageUrl
            ? `<img class="hub-slot-thumb" src="${rNode.imageUrl}" alt="" />`
            : `<div class="hub-slot-thumb hub-slot-thumb-empty"><span class="dot dot-ref"></span></div>`;
          return `
            <div class="hub-slot connected" data-ref-slot-id="${rNode.id}">
              ${thumb}
              <div class="hub-slot-meta">
                <div class="hub-slot-name">${refCount > 1 ? `参考#${idx + 1} · ` : ''}${escapeHtml(rNode.title || '参考图')}</div>
                <div class="hub-slot-sub" data-ref-sub-for="${rNode.id}">${escapeHtml(getRefShortSummary(rNode))}</div>
              </div>
              <button class="hub-unlink-btn" data-unlink="${edge.id}" title="断开连线">✕</button>
            </div>`;
        })
        .join('') +
      `<div class="hub-ref-add-hint">+ 可继续拖线到此处添加更多参考图（自动转为参考图）</div>`;
  } else {
    refListHtml = `
      <div class="hub-slot">
        <div class="hub-slot-meta">
          <div class="hub-slot-name">参考图输入（支持多张 · 可选）</div>
          <div class="hub-slot-sub">任意图片拖线连到此处或左侧粉色圆点，自动转为参考图并可调光影/材质/百分比</div>
        </div>
      </div>`;
  }

  const optionsHtml = MODEL_OPTIONS.map(
    (m) => `<option value="${m.id}" ${selectedModel === m.id ? 'selected' : ''}>${m.label}</option>`
  ).join('');
  const resHtml = RESOLUTION_OPTIONS.map(
    (r) => `<option value="${r}" ${resolution === r ? 'selected' : ''}>${r}${r === '2K' ? ' (推敲·快)' : r === '4K' ? ' (默认·精修)' : r === '8K' ? ' (最慢)' : ''}</option>`
  ).join('');
  const ratioHtml = RATIO_OPTIONS.map(
    (r) => `<option value="${r.id}" ${aspectRatio === r.id ? 'selected' : ''}>${r.label}</option>`
  ).join('');
  const thinkHtml = THINKING_OPTIONS.map(
    (t) => `<option value="${t.id}" ${thinkingLevel === t.id ? 'selected' : ''}>${t.label}</option>`
  ).join('');

  // Check if any connected input is a downstream rendering that traces back to an original 3D model screenshot
  const tracedOrigins = [];
  const seenOriginIds = new Set();
  for (const { node: mNode } of modelNodes) {
    if (mNode.kind !== 'source') {
      const origin = traceOriginModelNode(mNode.id);
      if (origin && origin.id !== mNode.id && !seenOriginIds.has(origin.id)) {
        seenOriginIds.add(origin.id);
        tracedOrigins.push(origin);
      }
    }
  }

  const originAnchorHtml = tracedOrigins.length
    ? `<div class="hub-origin-anchor" title="修改效果图时会自动同时带上最原始的模型截图核对真实结构，防止 AI 乱加元素">
         <img src="${tracedOrigins[0].imageUrl}" alt="" />
         <span>已线性溯源原模型 <strong>${escapeHtml(tracedOrigins[0].title)}</strong>（防幻觉核对）</span>
       </div>`
    : '';

  const refPreview = readyRefs.map((r, idx) => describeRefControls(r, idx, readyRefs.length)).join('\n');
  const refPortTop = 74 + Math.max(1, modelCount) * 48 + (tracedOrigins.length ? 36 : 0);
  const runLabel = readyModels.length > 1 ? `同时生成 ${readyModels.length} 张效果图` : '生成效果图';

  card.innerHTML = `
    <div class="port port-in port-in-model ${modelCount > 0 ? 'port-connected' : ''}" data-port-in="model" title="模型图输入口（支持同时连入多张模型图批量出图）">•</div>
    <div class="port port-in port-in-ref ${refCount > 0 ? 'port-connected' : ''}" data-port-in="reference" style="top:${refPortTop}px;" title="参考图输入口（支持多张参考图，任意图连入此处自动转为参考图）">•</div>
    <div class="port port-out" data-port-out="output" title="效果图输出">+</div>

    <div class="node-header">
      <span class="dot dot-hub"></span>
      <input class="node-title-input" type="text" value="${escapeHtml(node.title || '出图方案')}" />
      <span class="node-type-label">提示词 & 模型${readyModels.length > 1 ? `<span class="hub-batch-badge">×${readyModels.length}</span>` : ''}</span>
      ${statusTag}
    </div>

    <div class="node-body">
      <div class="hub-inputs">
        <div class="hub-model-list" data-drop-port="model">${modelListHtml}</div>
        ${originAnchorHtml}
        <div class="hub-ref-list" data-drop-port="reference">${refListHtml}</div>
      </div>

      <select class="hub-model-select" title="选择生图模型">${optionsHtml}</select>

      <div class="hub-params-row ${(node.selectedModel || 'doubao55') === 'doubao55' ? 'hidden' : ''}">
        <div class="hub-param-box">
          <span class="hub-param-label">画质 Resolution</span>
          <select class="hub-param-select hub-res-select" title="默认 4K（全景不糊）；4K 更慢、更耗额度，快速推敲可切 2K">${resHtml}</select>
        </div>
        <div class="hub-param-box">
          <span class="hub-param-label">比例 Ratio</span>
          <select class="hub-param-select hub-ratio-select" title="画幅比例">${ratioHtml}</select>
        </div>
        <div class="hub-param-box">
          <span class="hub-param-label">思考 Thinking</span>
          <select class="hub-param-select hub-think-select" title="思考深度">${thinkHtml}</select>
        </div>
      </div>

      <textarea class="node-prompt" style="${node.promptHeight ? `height:${node.promptHeight}px;max-height:none;` : ''}" placeholder="输入风格、材质、光影要求…">${escapeHtml(node.prompt || '')}</textarea>

      <div class="hub-assembled-preview ${refPreview ? '' : 'hidden'}" data-hub-preview>${escapeHtml(refPreview)}</div>

      <div class="hub-route-hint" title="${(node.selectedModel || 'doubao55') === 'doubao55' ? '豆包自动接力：逐张上传模型图+参考图与提示词到右侧豆包，出图后自动同步上墙' : '免绑卡双通道：优先使用 Antigravity 内置免费额度，耗尽时自动切换侧边 AI Studio 网页版接力出图并回传画布'}">
        <span class="route-dot"></span>
        <span>${(node.selectedModel || 'doubao55') === 'doubao55' ? '豆包自动接力：网页版无分辨率档位，按原图回传（全景偏糊，要 4K 请选 Nano Banana）' : `智能路由：Antigravity 内置优先 → 耗尽自动切换 AI Studio 网页接力 · 当前 ${resolution}（4K 更慢更耗额度）`}</span>
      </div>

      <div class="hub-footer">
        <button class="btn-solid" data-act="hub-run">${runLabel}</button>
        <button class="btn-outline" data-act="hub-copy-prompt" title="复制融合提示词">复制词</button>
      </div>
    </div>
  `;

  bindCommonCardEvents(card, node);

  card.querySelector('.hub-model-select').addEventListener('change', (e) => {
    node.selectedModel = e.target.value;
    renderNodes();
    scheduleSave();
  });

  card.querySelector('.hub-res-select').addEventListener('change', (e) => {
    node.resolution = e.target.value;
    rememberResolution(e.target.value);
    scheduleSave();
  });

  card.querySelector('.hub-ratio-select').addEventListener('change', (e) => {
    node.aspectRatio = e.target.value;
    scheduleSave();
  });

  card.querySelector('.hub-think-select').addEventListener('change', (e) => {
    node.thinkingLevel = e.target.value;
    scheduleSave();
  });

  card.querySelector('.node-prompt').addEventListener('input', (e) => {
    node.prompt = e.target.value;
    scheduleSave();
  });

  card.querySelectorAll('.hub-unlink-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.edges = state.edges.filter((ed) => ed.id !== btn.dataset.unlink);
      renderNodes();
      scheduleSave();
    });
  });

  // Input ports: drag from a connected input circle to blank space to unplug/detach the wire (ComfyUI/Blender style!),
  // or drop onto another Prompt Hub to re-wire it!
  card.querySelectorAll('.port-in').forEach((portEl) => {
    portEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const portType = portEl.dataset.portIn;
      const matchingEdges = state.edges.filter((ed) => ed.to === node.id && ed.edgeType === portType);
      if (matchingEdges.length === 0) return;

      // Pick up the latest connected edge from this port
      const pickedEdge = matchingEdges[matchingEdges.length - 1];
      state.edges = state.edges.filter((ed) => ed.id !== pickedEdge.id);
      const pt = screenToWorld(e.clientX, e.clientY);
      refreshNodeMetricsCache();
      wireState = {
        fromId: pickedEdge.from,
        fromPortType: pickedEdge.edgeType,
        unplugged: true,
        curX: pt.x,
        curY: pt.y,
      };
      renderEdges({ useCache: true });
    });

    portEl.addEventListener('pointerup', (e) => {
      if (!wireState) return;
      e.stopPropagation();
      completeWire(wireState.fromId, node.id, portEl.dataset.portIn);
    });
  });
}

function updateHubPreviewOnly(hubNode) {
  const el = nodesLayer.querySelector(`[data-node-id="${hubNode.id}"]`);
  if (!el) return;
  const { refNodes } = getHubConnections(hubNode);
  const readyRefs = (refNodes || []).map((r) => r.node).filter((n) => Boolean(n.imageUrl));
  for (const { node: rNode } of refNodes || []) {
    const sub = el.querySelector(`[data-ref-sub-for="${rNode.id}"]`);
    if (sub) sub.textContent = getRefShortSummary(rNode);
  }
  const prev = el.querySelector('[data-hub-preview]');
  if (prev) {
    if (readyRefs.length > 0) {
      prev.textContent = readyRefs.map((r, idx) => describeRefControls(r, idx, readyRefs.length)).join('\n');
      prev.classList.remove('hidden');
    } else {
      prev.textContent = '';
      prev.classList.add('hidden');
    }
  }
}

function attachResizeHandles(card, node) {
  const dirs = ['se', 'sw', 'ne', 'nw'];
  for (const dir of dirs) {
    const h = document.createElement('div');
    h.className = `resize-handle resize-${dir}`;
    h.title = '拖动四角自由调整宽高（双击还原原图比例）';
    h.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      node.mediaHeight = null;
      node.promptHeight = null;
      renderNodes();
      scheduleSave();
      toast('已还原默认比例', 'info');
    });
    h.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      state.selectedIds.clear();
      state.selectedIds.add(node.id);
      updateSelectionUI();
      card.classList.add('resizing');

      const mediaEl = card.querySelector('.node-media, .node-gen-stage');
      const promptEl = card.querySelector('.node-prompt');
      const origMediaH = mediaEl ? mediaEl.offsetHeight : 0;
      const origPromptH = promptEl ? promptEl.offsetHeight : 0;

      const pill = document.createElement('div');
      pill.className = 'node-size-pill';
      pill.textContent = `${Math.round(card.offsetWidth)} × ${Math.round(card.offsetHeight)}`;
      card.appendChild(pill);

      dragState = {
        type: 'resize',
        dir,
        node,
        card,
        mediaEl,
        promptEl,
        pill,
        startX: e.clientX,
        startY: e.clientY,
        origX: node.x,
        origY: node.y,
        origW: node.width || card.offsetWidth || 310,
        origH: card.offsetHeight || 260,
        origMediaH,
        origPromptH,
      };
    });
    card.appendChild(h);
  }
}

function bindCommonCardEvents(card, node) {
  card.querySelector('.node-title-input')?.addEventListener('input', (e) => {
    node.title = e.target.value;
    scheduleSave();
  });
  card.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleNodeAction(node, btn.dataset.act);
    });
  });
  card.querySelectorAll('.port-out').forEach((portEl) => {
    portEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const pt = screenToWorld(e.clientX, e.clientY);
      refreshNodeMetricsCache();
      wireState = { fromId: node.id, fromPortType: portEl.dataset.portOut, curX: pt.x, curY: pt.y };
    });
  });
}

function completeWire(fromId, toHubId, edgeType) {
  if (!fromId || !toHubId || fromId === toHubId) {
    wireState = null;
    renderEdges();
    return;
  }
  const fromNode = state.nodes.find((n) => n.id === fromId);
  const toNode = state.nodes.find((n) => n.id === toHubId);
  if (!fromNode || !toNode || toNode.kind !== 'prompt_hub') {
    wireState = null;
    renderEdges();
    return;
  }
  const resolvedType = edgeType || (fromNode.kind === 'reference' ? 'reference' : 'model');

  let convertedToRef = false;
  if (resolvedType === 'reference') {
    // Support MULTIPLE reference images connected to the SAME prompt hub!
    const exists = state.edges.some((e) => e.from === fromId && e.to === toHubId && e.edgeType === 'reference');
    if (exists) {
      wireState = null;
      renderEdges();
      return toast('这张参考图已经连入该提示词节点了', 'info');
    }
    // If previously wired to the same hub as a model, remove the old model edge cleanly
    state.edges = state.edges.filter((e) => !(e.from === fromId && e.to === toHubId && e.edgeType === 'model'));
    // Automatically convert any ordinary image node wired into the reference port into a Reference Card!
    if (fromNode.kind !== 'reference') {
      fromNode.prevKind = fromNode.kind;
      fromNode.kind = 'reference';
      if (!fromNode.refControls) {
        fromNode.refControls = { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 };
      }
      convertedToRef = true;
    }
  } else {
    // Model input supports MULTIPLE models connected to the SAME prompt hub for batch rendering!
    const exists = state.edges.some((e) => e.from === fromId && e.to === toHubId && e.edgeType === 'model');
    if (exists) {
      wireState = null;
      renderEdges();
      return toast('这张模型图已经连入该提示词节点了', 'info');
    }
    state.edges = state.edges.filter((e) => !(e.from === fromId && e.to === toHubId && e.edgeType === 'reference'));
  }

  const totalRefsAfter =
    resolvedType === 'reference' ? state.edges.filter((e) => e.to === toHubId && e.edgeType === 'reference').length + 1 : 0;

  state.edges.push({
    id: `edge_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    from: fromId,
    to: toHubId,
    edgeType: resolvedType,
    label: resolvedType === 'reference' ? (totalRefsAfter > 1 ? `参考#${totalRefsAfter}` : '氛围参考') : '模型',
  });
  wireState = null;
  renderNodes();
  scheduleSave();
  const totalModels = state.edges.filter((e) => e.to === toHubId && e.edgeType === 'model').length;
  const totalRefs = state.edges.filter((e) => e.to === toHubId && e.edgeType === 'reference').length;
  toast(
    resolvedType === 'reference'
      ? convertedToRef
        ? `已自动转为参考图并连入（共 ${totalRefs} 张），可在卡片下方勾选光影/氛围/材质/软装与百分比！`
        : totalRefs > 1
          ? `已连入第 ${totalRefs} 张参考图，可分别调节光影/材质/软装与百分比！`
          : '已连入参考图'
      : totalModels > 1
        ? `已连入第 ${totalModels} 张模型图！点击生成将同时并行出 ${totalModels} 张效果图`
        : '已连入模型底图',
    'success'
  );
}

async function handleNodeAction(node, action) {
  if (action === 'deliver-arch') {
    await openDeliverArchModal(node);
    return;
  }
  if (action === 'upload-slot') {
    replaceTargetNodeId = node.id;
    fileInputReplace.click();
  } else if (action === 'toggle-reference') {
    if (node.kind === 'reference') {
      node.kind = node.prevKind || 'source';
      state.edges.forEach((ed) => {
        if (ed.from === node.id && ed.edgeType === 'reference') {
          ed.edgeType = 'model';
          ed.label = '模型';
        }
      });
      renderNodes();
      scheduleSave();
      toast('已切回模型图卡片', 'info');
    } else {
      node.prevKind = node.kind;
      node.kind = 'reference';
      if (!node.refControls) {
        node.refControls = { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 };
      }
      state.edges.forEach((ed) => {
        if (ed.from === node.id && ed.edgeType === 'model') {
          ed.edgeType = 'reference';
          ed.label = '氛围参考';
        }
      });
      renderNodes();
      scheduleSave();
      toast('已设为参考图！可在卡片下方勾选光影/氛围/材质/软装并调节百分比', 'success');
    }
  } else if (action === 'copy-img') {
    if (IS_DESKTOP && node.imagePath) {
      const res = await window.renderCanvasDesktop.copyImageToClipboard(node.imagePath);
      toast(res.ok ? '已复制图片到剪贴板，在右侧豆包 Cmd+V 即可粘贴' : res.error, res.ok ? 'success' : 'warn');
    }
  } else if (action === 'spawn-hub') {
    const hub = {
      id: `node_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: 'prompt_hub',
      title: `迭代 · ${node.title || '方案'}`,
      prompt: node.prompt || '',
      selectedModel: 'doubao55',
    resolution: lastResolution(),
      x: node.x + (node.width || 296) + 100,
      y: node.y,
      width: 356,
      createdAt: new Date().toISOString(),
    };
    state.nodes.push(hub);
    state.edges.push({
      id: `edge_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      from: node.id,
      to: hub.id,
      edgeType: 'model',
      label: '底图',
    });
    state.selectedIds.clear();
    state.selectedIds.add(hub.id);
    renderNodes();
    scheduleSave();
  } else if (action === 'hub-copy-prompt') {
    await copyText(assembleHubPrompt(node));
    toast('已复制融合提示词', 'success');
  } else if (action === 'hub-run') {
    await runPromptHub(node);
  } else if (action === 'muse-upscale' || action === 'banana-4k') {
    // Shuai 2026-12-31: 放大跑 Muse 额度（全景上限约3008×1504、单图约2864×1616），
    // 任务随 Drive 同步到 Muse 端处理，放大完自动交接交互师对应空间。
    await enqueueTasks([
      {
        sourceNodeId: node.id,
        engine: 'muse_upscale',
        mode: 'muse_upscale',
        channel: 'muse',
        prompt: '忠实放大：构图/家具/材质/光影不变，只提升分辨率与细节；全景保持2:1等距柱状、左右接缝无缝。',
        assembledPrompt: '忠实放大：构图/家具/材质/光影不变，只提升分辨率与细节；全景保持2:1等距柱状、左右接缝无缝。',
        title: node.title,
        archProjectId: node.deliveredTo?.projectId || state.linkedArchProjectId || '',
        floor: node.deliveredTo?.floor || '',
        roomName: node.deliveredTo?.roomName || '',
        sourceCloudUrl: node.cloudUrl || '',
      },
    ]);
    openQueueDrawer();
    toast('已加入 Muse 放大队列，同步后自动放大并交交互师', 'success');
  } else if (action === 'annotate') {
    annotator.open(node);
  } else if (action === 'compare') {
    openCompareForNode(node);
  } else if (action === 'copy-trigger') {
    const pending = state.tasks.filter((t) => t.status === 'pending' && t.engine !== 'doubao55').length;
    await copyText(
      `请使用 render-canvas skill 处理当前方案（projectId: ${state.projectId}）中所有待处理的 Banana 任务（共 ${Math.max(1, pending)} 个，按模型图、氛围参考图参与度与提示词并发生成并回传画布）。`
    );
    toast('已复制触发指令，直接粘贴发给 Antigravity 立即开始出图', 'success');
  } else if (action === 'cancel-node') {
    await api(`/api/projects/${state.projectId}/tasks/cancel`, { method: 'POST', body: JSON.stringify({ nodeId: node.id, taskId: node.taskId || '' }) });
    toast('任务已取消，卡片上可一键重试', 'warn');
  } else if (action === 'retry-node') {
    const oldTask = state.tasks.find((t) => t.id === node.taskId || t.resultNodeId === node.id);
    if (!oldTask) return toast('未找到原任务参数，请从提示词节点重新生成', 'warn');
    // Remove the failed placeholder card and re-enqueue cleanly
    state.nodes = state.nodes.filter((n) => n.id !== node.id);
    state.edges = state.edges.filter((e) => e.to !== node.id && e.from !== node.id);
    await api(`/api/projects/${state.projectId}`, {
      method: 'PUT',
      body: JSON.stringify({ name: state.projectName, viewport: state.viewport, nodes: state.nodes, edges: state.edges }),
    });
    const enqRes = await enqueueTasks([
      {
        hubNodeId: oldTask.hubNodeId,
        sourceNodeId: oldTask.sourceNodeId,
        sourceCloudUrl: oldTask.sourceCloudUrl || '',
        referenceNodeId: oldTask.referenceNodeId,
        referenceControls: oldTask.referenceControls,
        referenceNodes: oldTask.referenceNodes || [],
        engine: oldTask.engine,
        mode: oldTask.mode,
        modelId: oldTask.modelId,
        resolution: oldTask.resolution,
        aspectRatio: oldTask.aspectRatio,
        thinkingLevel: oldTask.thinkingLevel,
        prompt: oldTask.prompt,
        assembledPrompt: oldTask.assembledPrompt,
        title: oldTask.title,
      },
    ]);
    const retriedTask = enqRes?.created?.[0];
    if (
      retriedTask &&
      retriedTask.engine === 'doubao55' &&
      !state.config?.providers?.doubaoApi?.apiKey?.trim() &&
      IS_DESKTOP &&
      window.renderCanvasDesktop?.pushDoubaoBatch
    ) {
      const imgs = [];
      if (retriedTask.sourceImagePath || retriedTask.sourceCloudUrl) imgs.push(retriedTask.sourceImagePath || retriedTask.sourceCloudUrl);
      if (retriedTask.annotatedImagePath && !imgs.includes(retriedTask.annotatedImagePath)) {
        imgs.push(retriedTask.annotatedImagePath);
      }
      if (!retriedTask.annotatedImagePath && retriedTask.originModelImagePath && retriedTask.originModelImagePath !== retriedTask.sourceImagePath) {
        imgs.push(retriedTask.originModelImagePath);
      }
      const refPaths = Array.isArray(retriedTask.referenceImagePaths) && retriedTask.referenceImagePaths.length
        ? retriedTask.referenceImagePaths
        : retriedTask.referenceImagePath
          ? [retriedTask.referenceImagePath]
          : [];
      for (const rp of refPaths) {
        if (rp && !imgs.includes(rp)) imgs.push(rp);
      }
      const wasUnmounted = !webviewMounted;
      const preferStealth = localStorage.getItem('rc_doubao_stealth') === '1';
      openDoubaoPanel('https://www.doubao.com/chat/create-image', '豆包 5.5', { stealth: preferStealth });
      if (wasUnmounted && !IS_DOCKED_DOUBAO) await new Promise((r) => setTimeout(r, 900));
      await window.renderCanvasDesktop.pushDoubaoBatch({
        items: [
          {
            taskIds: [retriedTask.id],
            taskEntries: [{ taskId: retriedTask.id, imagePaths: imgs, prompt: retriedTask.assembledPrompt || retriedTask.prompt }],
            projectId: state.projectId,
            parentNodeId: retriedTask.hubNodeId || null,
            engineLabel: '豆包 5.5',
            imagePaths: imgs,
            prompt: retriedTask.assembledPrompt || retriedTask.prompt,
            autoSubmit: Boolean(document.getElementById('chkDoubaoAutoSubmit')?.checked),
          },
        ],
      });
    }
    toast('已重新提交生成！', 'success');
  } else if (action === 'open-api-settings') {
    document.getElementById('btnSettings').click();
  } else if (action === 'download') {
    if (window.renderCanvasDesktop?.saveImageAs) {
      const res = await window.renderCanvasDesktop.saveImageAs({
        imagePath: node.imagePath || '',
        imageUrl: node.imageUrl || '',
        cloudUrl: node.cloudUrl || '',
        title: node.title || 'render',
      });
      if (res?.ok) {
        toast(`已保存到本地：${res.filename}`, 'success');
      } else if (!res?.canceled) {
        toast(`保存失败：${res?.error || '无法读取原图'}`, 'warn');
      }
      return;
    }
    const extMatch = [node.imagePath, node.imageUrl, node.cloudUrl]
      .filter(Boolean)
      .map((s) => String(s).split(/[?#]/)[0].match(/\.(jpe?g|webp|png)$/i)?.[0]?.toLowerCase())
      .find(Boolean);
    const ext = extMatch || '.png';
    const rawUrl = node.imageUrl || node.cloudUrl || '';
    const dlUrl = /^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith(location.origin)
      ? `/api/proxy-image?url=${encodeURIComponent(rawUrl)}`
      : rawUrl;
    const baseName = (node.title || 'render').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'render';
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = baseName.toLowerCase().endsWith(ext) ? baseName : `${baseName}${ext}`;
    a.click();
  }
}

function buildDoubaoUploadPrompt(modelCount, refCount, totalUploaded, assembled) {
  if (modelCount > 1) {
    const refPart =
      refCount > 1
        ? `，后 ${refCount} 张（图${modelCount + 1}至图${totalUploaded}）分别为参考图1至参考图${refCount}`
        : refCount === 1
          ? `，最后 1 张（图${totalUploaded}）为全屋统一参考图`
          : '';
    return `【多视角批量出图指令】本次共上传 ${totalUploaded} 张图：前 ${modelCount} 张（图1至图${modelCount}）分别为同一空间的 ${modelCount} 个不同视角模型截图${refPart}。请严格分别对应图1至图${modelCount}各自的建筑结构、家具轮廓与相机视角，并按下方各参考图约束一次性连续生成 ${modelCount} 张独立的高清效果图（共输出 ${modelCount} 张图，全屋材质、色温与光影保持高度统一）。\n${assembled}`;
  }
  if (refCount > 1) {
    return `【多参考图出图指令】本次共上传 ${totalUploaded} 张图：第 1 张为模型结构底图（100%保留建筑与家具轮廓不变），第 2 张至第 ${totalUploaded} 张依次为参考图1至参考图${refCount}，请严格按下方每张参考图各自的参与维度与强度百分比融合生成 1 张高清效果图。\n${assembled}`;
  }
  return assembled;
}

const hubSubmitGuard = new Map();

async function runPromptHub(hubNode) {
  const now = Date.now();
  const lastAt = hubSubmitGuard.get(hubNode.id) || 0;
  if (now - lastAt < 2000) return;
  hubSubmitGuard.set(hubNode.id, now);
  try {
    return await _runPromptHubInner(hubNode);
  } finally {
    setTimeout(() => {
      if (hubSubmitGuard.get(hubNode.id) === now) hubSubmitGuard.delete(hubNode.id);
    }, 2000);
  }
}

async function _runPromptHubInner(hubNode) {
  const { modelNodes, refNodes } = getHubConnections(hubNode);
  const readyModels = modelNodes.map((m) => m.node).filter((n) => Boolean(n.imageUrl));
  const readyRefs = (refNodes || []).map((r) => r.node).filter((n) => Boolean(n.imageUrl));
  const primaryRef = readyRefs[0] || null;
  const referenceNodesPayload = readyRefs.map((r) => ({
    nodeId: r.id,
    title: r.title || '参考图',
    imagePath: r.imagePath || '',
    imageUrl: r.imageUrl || '',
    cloudUrl: r.cloudUrl || '',
    refControls: r.refControls || null,
    refNote: r.refNote || '',
  }));
  if (readyModels.length === 0) {
    toast('请先上传并连入至少一张模型截图', 'warn');
    return;
  }
  const modelOpt = MODEL_OPTIONS.find((m) => m.id === (hubNode.selectedModel || 'doubao55')) || MODEL_OPTIONS[0];
  const assembled = assembleHubPrompt(hubNode);
  state.activeHubId = hubNode.id;
  await syncActiveTarget(hubNode.id);

  if (modelOpt.engine === 'doubao55') {
    // Direct Volcano Ark API supports full multi-image parallel batching!
    if (state.config?.providers?.doubaoApi?.apiKey?.trim()) {
      const batchTasks = readyModels.map((mNode) => ({
        hubNodeId: hubNode.id,
        sourceNodeId: mNode.id,
        sourceCloudUrl: mNode.cloudUrl || '',
        referenceNodeId: primaryRef ? primaryRef.id : null,
        referenceControls: primaryRef ? primaryRef.refControls : null,
        referenceNodes: referenceNodesPayload,
        engine: 'doubao55',
        mode: 'doubao_render',
        prompt: hubNode.prompt?.trim() || PROMPT_PRESETS[0].text,
        assembledPrompt: assembled,
        title: readyModels.length > 1 ? `${hubNode.title} · ${mNode.title}` : hubNode.title || mNode.title,
      }));
      await enqueueTasks(batchTasks);
      toast(`已直连豆包 5.5 并发生成 ${batchTasks.length} 张效果图…`, 'success');
      return;
    }

    const targetUrl = 'https://www.doubao.com/chat/create-image';
    const label = '豆包 5.5';

    // Fan out ALL connected model screenshots into live output cards on canvas!
    const batchTasks = readyModels.map((mNode) => ({
      hubNodeId: hubNode.id,
      sourceNodeId: mNode.id,
      sourceCloudUrl: mNode.cloudUrl || '',
      referenceNodeId: primaryRef ? primaryRef.id : null,
      referenceControls: primaryRef ? primaryRef.refControls : null,
      referenceNodes: referenceNodesPayload,
      engine: 'doubao55',
      mode: 'doubao_render',
      prompt: hubNode.prompt?.trim() || PROMPT_PRESETS[0].text,
      assembledPrompt: assembled,
      title: readyModels.length > 1 ? mNode.title : hubNode.title || mNode.title,
    }));

    const enqRes = await enqueueTasks(batchTasks);
    const createdTasks = enqRes?.created || [];

    // Bundle ALL connected model screenshots + ALL reference images into ONE single Doubao message!
    const allImagePaths = [];
    const seenPathSet = new Set();
    const pushUniquePath = (p) => {
      if (!p || seenPathSet.has(p)) return;
      seenPathSet.add(p);
      allImagePaths.push(p);
    };
    for (const mNode of readyModels) {
      pushUniquePath(mNode.imagePath || mNode.cloudUrl || '');
      const originModel = mNode.kind !== 'source' ? traceOriginModelNode(mNode.id) : null;
      if (originModel && originModel.id !== mNode.id && originModel.imagePath) {
        pushUniquePath(originModel.imagePath);
      }
    }
    const refPaths = [];
    for (const rNode of readyRefs) {
      const rp = rNode.imagePath || rNode.cloudUrl || '';
      if (rp) {
        refPaths.push(rp);
        pushUniquePath(rp);
      }
    }

    const modelCount = readyModels.length;
    const totalUploaded = allImagePaths.length;
    const doubaoPrompt = buildDoubaoUploadPrompt(modelCount, refPaths.length, totalUploaded, assembled);

    const wasUnmounted = !webviewMounted;
    const preferStealth = IS_DESKTOP && localStorage.getItem('rc_doubao_stealth') === '1';
    openDoubaoPanel(targetUrl, label, { stealth: preferStealth });
    if (IS_DESKTOP && window.renderCanvasDesktop?.pushDoubaoBatch && createdTasks.length > 0) {
      if (wasUnmounted && !IS_DOCKED_DOUBAO) await new Promise((r) => setTimeout(r, 900));
      const autoSubmitChecked = Boolean(document.getElementById('chkDoubaoAutoSubmit')?.checked);
      const taskEntries = createdTasks.map((t, idx) => {
        const mNode = readyModels[idx] || state.nodes.find((n) => n.id === t.sourceNodeId);
        const originModel = mNode && mNode.kind !== 'source' ? traceOriginModelNode(mNode.id) : null;
        const perImgs = [];
        if (mNode?.imagePath || mNode?.cloudUrl) perImgs.push(mNode.imagePath || mNode.cloudUrl);
        if (originModel && originModel.id !== mNode?.id && originModel.imagePath) perImgs.push(originModel.imagePath);
        for (const rp of refPaths) {
          if (!perImgs.includes(rp)) perImgs.push(rp);
        }
        return { taskId: t.id, imagePaths: perImgs, prompt: buildDoubaoUploadPrompt(1, refPaths.length, perImgs.length, assembled) };
      });
      const batchRes = await window.renderCanvasDesktop.pushDoubaoBatch({
        items: [
          {
            taskIds: createdTasks.map((t) => t.id),
            taskEntries,
            projectId: state.projectId,
            parentNodeId: hubNode.id,
            engineLabel: label,
            imagePaths: allImagePaths,
            prompt: doubaoPrompt,
            autoSubmit: autoSubmitChecked,
          },
        ],
      });
      if (!batchRes?.ok) {
        await copyText(doubaoPrompt);
        toast(batchRes?.error || '推送至豆包失败（已复制提示词备用）', 'warn');
      } else if (modelCount > 1) {
        toast(`已将全部 ${totalUploaded} 张图与批量提示词一次发给豆包，出图后将自动同步到 ${modelCount} 张卡片！`, 'success');
      } else {
        toast(`已推送至右侧 ${label}，出图完成后将自动云端同步回画布！`, 'success');
      }
    } else if (IS_DESKTOP) {
      if (wasUnmounted && !IS_DOCKED_DOUBAO) await new Promise((r) => setTimeout(r, 900));
      await pushHubToEmbeddedDoubao(hubNode, createdTasks[0]?.id || null);
    } else {
      await copyText(doubaoPrompt);
      toast(`已创建 ${batchTasks.length} 张连线占位卡片并复制提示词，请在桌面版体验自动同步`, 'info');
    }
    return;
  }

  // Banana 1 / 2 / 2.1 / 3: Fan out ALL connected model screenshots with exact AI Studio Playground params!
  const chosenRes = hubNode.resolution || lastResolution();
  const chosenRatio = hubNode.aspectRatio || 'auto';
  const chosenThink = hubNode.thinkingLevel || 'medium';
  const batchTasks = readyModels.map((mNode) => {
    const hasAnn = Array.isArray(mNode.annotations) && mNode.annotations.length > 0;
    const resolvedMode = hasAnn ? 'redbox_refine_4k' : chosenRes === '4K' ? 'upscale_4k' : 'banana_render';
    return {
      hubNodeId: hubNode.id,
      sourceNodeId: mNode.id,
      sourceCloudUrl: mNode.cloudUrl || '',
      referenceNodeId: primaryRef ? primaryRef.id : null,
      referenceControls: primaryRef ? primaryRef.refControls : null,
      referenceNodes: referenceNodesPayload,
      engine: 'banana4k',
      modelId: modelOpt.modelId || 'gemini-nano-banana-3',
      resolution: chosenRes,
      aspectRatio: chosenRatio,
      thinkingLevel: chosenThink,
      mode: resolvedMode,
      prompt: hubNode.prompt?.trim() || PROMPT_PRESETS[0].text,
      assembledPrompt: assembled,
      title: readyModels.length > 1 ? `${mNode.title} (${chosenRes})` : `${hubNode.title || mNode.title} (${chosenRes})`,
    };
  });

  const enqRes = await enqueueTasks(batchTasks);
  if (enqRes?.autoRunning) {
    toast(
      batchTasks.length > 1
        ? `已同时启动 ${batchTasks.length} 张效果图并行生成，右侧正在实时倒计时…`
        : '已自动启动生成，画布卡片正在实时倒计时…',
      'success'
    );
  } else {
    toast(`已连线创建 ${batchTasks.length} 张出图卡片`, 'info');
  }
}

async function pushHubToEmbeddedDoubao(hubNode, taskId = null) {
  if (!IS_DESKTOP || !window.renderCanvasDesktop?.pushToDoubao) {
    toast('自动传图与填词需在 RenderCanvas 桌面版窗口中使用', 'warn');
    return;
  }
  const { modelNodes, refNodes } = getHubConnections(hubNode);
  const readyModels = modelNodes.map((m) => m.node).filter((n) => Boolean(n.imageUrl));
  const readyRefs = (refNodes || []).map((r) => r.node).filter((n) => Boolean(n.imageUrl));
  const imagePaths = [];
  const seen = new Set();
  const pushUnique = (p) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    imagePaths.push(p);
  };
  for (const mNode of readyModels) {
    pushUnique(mNode.imagePath || mNode.cloudUrl || '');
    const originModel = mNode.kind !== 'source' ? traceOriginModelNode(mNode.id) : null;
    if (originModel && originModel.id !== mNode.id && originModel.imagePath) {
      pushUnique(originModel.imagePath);
    }
  }
  let refCount = 0;
  for (const rNode of readyRefs) {
    const rp = rNode.imagePath || rNode.cloudUrl || '';
    if (rp) {
      pushUnique(rp);
      refCount++;
    }
  }

  if (imagePaths.length === 0) {
    toast('请先给该节点连入并上传模型截图（可选配多张参考图）', 'warn');
    return;
  }

  const assembled = assembleHubPrompt(hubNode);
  const modelCount = readyModels.length;
  const totalUploaded = imagePaths.length;
  const doubaoPrompt = buildDoubaoUploadPrompt(modelCount, refCount, totalUploaded, assembled);

  const autoSubmit = Boolean(document.getElementById('chkDoubaoAutoSubmit')?.checked);
  state.activeHubId = hubNode.id;
  await syncActiveTarget(hubNode.id);

  toast(`正在一次性上传全部 ${imagePaths.length} 张图并填入提示词…`, 'info');
  const res = await window.renderCanvasDesktop.pushToDoubao({
    imagePaths,
    prompt: doubaoPrompt,
    autoSubmit,
    taskId,
  });

  if (!res?.ok) {
    await copyText(doubaoPrompt);
    toast(res?.error || '推送失败（已自动复制提示词备用）', 'warn');
    return;
  }

  if (res.submitted) {
    toast(`已上传 ${imagePaths.length} 张图并触发豆包生成！出图完成后将自动云端同步到画布`, 'success');
  } else {
    toast(`已自动上传 ${imagePaths.length} 张图并填入提示词！在右侧点生成，出图后将自动同步回画布`, 'success');
  }
}

function createWorkflowTemplate() {
  const baseY = state.nodes.length === 0 ? 80 : Math.max(...state.nodes.map((n) => n.y)) + 440;
  const idx = state.nodes.filter((n) => n.kind === 'prompt_hub').length + 1;
  const ts = Date.now();

  const modelNode = {
    id: `node_${ts}_m`,
    kind: 'source',
    title: `模型截图 ${idx}`,
    imageUrl: '',
    imagePath: '',
    x: 100,
    y: baseY,
    width: 296,
    createdAt: new Date().toISOString(),
  };

  const refNode = {
    id: `node_${ts}_r`,
    kind: 'reference',
    title: `光影氛围参考 ${idx}`,
    imageUrl: '',
    imagePath: '',
    refControls: { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 },
    refNote: '',
    x: 100,
    y: baseY + 240,
    width: 296,
    createdAt: new Date().toISOString(),
  };

  const hubNode = {
    id: `node_${ts}_h`,
    kind: 'prompt_hub',
    title: `出图方案 ${idx}`,
    prompt: PROMPT_PRESETS[0].text,
    selectedModel: 'doubao55',
    resolution: lastResolution(),
    x: 486,
    y: baseY + 95,
    width: 356,
    createdAt: new Date().toISOString(),
  };

  state.nodes.push(modelNode, refNode, hubNode);
  state.edges.push(
    { id: `edge_${ts}_1`, from: modelNode.id, to: hubNode.id, edgeType: 'model', label: '模型' },
    { id: `edge_${ts}_2`, from: refNode.id, to: hubNode.id, edgeType: 'reference', label: '氛围参考' }
  );
  state.activeHubId = hubNode.id;
  state.selectedIds.clear();
  state.selectedIds.add(hubNode.id);

  renderNodes();
  scheduleSave();
  fitView();
}

function syncDockedDoubaoBounds(forceVisible = null) {
  if (!IS_DOCKED_DOUBAO || window.parent === window) return;
  const modalBlocking = Boolean(
    document.querySelector('.modal:not(.hidden), .lightbox:not(.hidden), #deliverArchModal:not(.hidden), #nodeContextMenu:not(.hidden)')
  );
  const visible =
    forceVisible !== null
      ? Boolean(forceVisible)
      : !modalBlocking &&
        state.doubaoPanelOpen &&
        !doubaoPanel.classList.contains('hidden') &&
        !doubaoPanel.classList.contains('is-stealth');
  const r = doubaoWebviewWrap.getBoundingClientRect();
  window.parent.postMessage(
    {
      type: 'rc-doubao-rect',
      visible,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      url: state.doubaoCurrentUrl,
    },
    '*'
  );
}

function setDoubaoPanelWidth(w) {
  const clamped = Math.round(Math.min(540, Math.max(276, Number(w) || 320)));
  document.documentElement.style.setProperty('--doubao-w', `${clamped}px`);
  doubaoPanel.style.width = `${clamped}px`;
  localStorage.setItem('rc_doubao_width', String(clamped));
  requestAnimationFrame(() => {
    renderMinimap();
    syncDockedDoubaoBounds();
  });
}

// Restore saved Doubao compact width on boot
(() => {
  const savedW = Number(localStorage.getItem('rc_doubao_width') || 320);
  const clamped = Math.round(Math.min(540, Math.max(276, savedW || 320)));
  document.documentElement.style.setProperty('--doubao-w', `${clamped}px`);
})();

function openDoubaoPanel(url = null, label = null, opts = {}) {
  const stealth = Boolean(opts?.stealth) && IS_DESKTOP;
  if (url) state.doubaoCurrentUrl = url;
  if (label) state.doubaoCurrentLabel = label;

  if (IS_DESKTOP && IS_DOCKED_DOUBAO) {
    if (!webviewMounted) {
      doubaoWebviewWrap.innerHTML = `
        <div class="browser-fallback-box" style="opacity:.72">
          <strong>豆包 5.5 桌面面板已接管</strong>
          <p>正在加载豆包网页，若未登录请直接在此面板登录账号</p>
        </div>
      `;
      webviewMounted = true;
    }
    if (url) window.renderCanvasDesktop.navigateDoubao?.(url);
  } else if (IS_DESKTOP) {
    if (!webviewMounted) {
      doubaoWebviewWrap.innerHTML = `<webview id="doubaoWebview" src="${state.doubaoCurrentUrl}" partition="persist:doubao" allowpopups></webview>`;
      webviewMounted = true;
    } else if (url) {
      const wv = document.getElementById('doubaoWebview');
      const curSrc = wv?.getAttribute('src') || wv?.src || '';
      // Avoid forcefully resetting an active /chat/<id> thread back to /chat/create-image unless explicitly navigated
      if (wv && curSrc && !curSrc.includes('doubao.com')) wv.loadURL(url);
    }
  } else {
    doubaoWebviewWrap.innerHTML = `
      <div class="browser-fallback-box">
        <strong>内置豆包面板需在桌面 App 模式运行</strong>
        <p>普通浏览器出于安全策略无法直接内嵌豆包网页。<br/>请打开 RenderCanvas 桌面窗口使用内置登录与自动收图。</p>
        <code>npm run desktop</code>
        <button class="btn-outline" id="btnFallbackOpenExt">新标签页打开 ${state.doubaoCurrentLabel}</button>
      </div>
    `;
    document.getElementById('btnFallbackOpenExt')?.addEventListener('click', () => {
      window.open(state.doubaoCurrentUrl, '_blank');
    });
  }

  doubaoPanel.classList.remove('hidden');
  if (stealth) {
    doubaoPanel.classList.add('is-stealth');
    document.body.classList.remove('doubao-floating-open');
    doubaoDockBtn.classList.remove('active');
    doubaoDockBtn.classList.add('is-stealth-running');
    doubaoDockBtn.title = '豆包正在后台静默运行（点击展开小窗查看）';
    state.doubaoPanelOpen = false;
    localStorage.setItem('rc_doubao_stealth', '1');
  } else {
    doubaoPanel.classList.remove('is-stealth');
    document.body.classList.add('doubao-floating-open');
    doubaoDockBtn.classList.add('active');
    doubaoDockBtn.classList.remove('is-stealth-running');
    doubaoDockBtn.title = '点击将豆包转入后台静默运行';
    state.doubaoPanelOpen = true;
    localStorage.setItem('rc_doubao_stealth', '0');
  }

  syncActiveTarget();
  requestAnimationFrame(() => {
    renderMinimap();
    syncDockedDoubaoBounds(!stealth);
  });
}

function closeDoubaoPanel(silent = false) {
  if (IS_DESKTOP && webviewMounted) {
    // Keep Doubao alive off-screen in stealth background mode so auto-upload & auto-sync never break!
    openDoubaoPanel(null, null, { stealth: true });
    syncDockedDoubaoBounds(false);
    if (!silent) toast('豆包已转入后台静默运行，点右上角「豆包 5.5」可随时呼出小窗', 'info');
    return;
  }
  doubaoPanel.classList.add('hidden');
  doubaoPanel.classList.remove('is-stealth');
  document.body.classList.remove('doubao-floating-open');
  doubaoDockBtn.classList.remove('active', 'is-stealth-running');
  state.doubaoPanelOpen = false;
  syncDockedDoubaoBounds(false);
  requestAnimationFrame(renderMinimap);
}

function viewCenterWorld(){const r=getViewportRect();return screenToWorld(r.left+r.width/2,r.top+r.height/2);}
async function uploadImageFiles(files, kind = 'source', anchor = null) {
  const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
  if (!list.length) return;
  const center = anchor || viewCenterWorld();
  const cols = Math.ceil(Math.sqrt(list.length));
  const addedIds = [];
  for (let idx = 0; idx < list.length; idx++) {
    const file = list[idx];
    const dataUrl = await fileToDataUrl(file);
    const uploaded = await api(`/api/projects/${state.projectId}/upload`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl, prefix: kind }),
    });
    const baseName = (file.name || '').replace(/\.[^.]+$/, '') || (kind === 'reference' ? '氛围参考' : '模型截图');
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const rows = Math.ceil(list.length / cols);
    const nodeId = `node_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    addedIds.push(nodeId);
    state.nodes.push({
      id: nodeId,
      kind,
      title: baseName.slice(0, 24),
      imageUrl: uploaded.imageUrl,
      imagePath: uploaded.imagePath,
      refControls:
        kind === 'reference'
          ? { lighting: true, atmosphere: true, material: false, furniture: false, strength: 70 }
          : undefined,
      refNote: '',
      x: Math.round(center.x - 148 + (col - (cols - 1) / 2) * 330),
      y: Math.round(center.y - 160 + (row - (rows - 1) / 2) * 360),
      width: 296,
      createdAt: new Date().toISOString(),
    });
  }
  state.selectedIds.clear();
  for (const id of addedIds) state.selectedIds.add(id);
  renderNodes();
  scheduleSave();
  toast(`已添加 ${list.length} 张图片（在当前视野）`, 'success');
}

async function replaceNodeImage(nodeId, file) {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node || !file) return;
  const dataUrl = await fileToDataUrl(file);
  const uploaded = await api(`/api/projects/${state.projectId}/upload`, {
    method: 'POST',
    body: JSON.stringify({ dataUrl, prefix: node.kind || 'img' }),
  });
  node.imageUrl = uploaded.imageUrl;
  node.imagePath = uploaded.imagePath;
  if (file.name && (!node.title || node.title.startsWith('模型截图') || node.title.startsWith('光影氛围参考'))) {
    node.title = file.name.replace(/\.[^.]+$/, '').slice(0, 24);
  }
  renderNodes();
  scheduleSave();
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

function openCompareForNode(node) {
  let beforeUrl = '';
  let beforeLabel = '原图';
  if (node.parentId) {
    const parent = state.nodes.find((n) => n.id === node.parentId);
    if (parent?.kind === 'prompt_hub') {
      const { modelNode } = getHubConnections(parent);
      if (modelNode?.imageUrl) {
        beforeUrl = modelNode.imageUrl;
        beforeLabel = modelNode.title || '模型底图';
      }
    } else if (parent?.imageUrl) {
      beforeUrl = parent.imageUrl;
      beforeLabel = parent.title || '原图';
    }
  }
  if (!beforeUrl && node.sourceImageUrl) {
    beforeUrl = node.sourceImageUrl;
    beforeLabel = '模型原图';
  }
  compareViewer.open({
    beforeUrl: beforeUrl || node.imageUrl,
    afterUrl: node.imageUrl,
    beforeLabel,
    afterLabel: node.title || '效果图',
    title: `${beforeLabel} → ${node.title}`,
  });
}

async function enqueueTasks(tasks) {
  const res = await api(`/api/projects/${state.projectId}/tasks`, {
    method: 'POST',
    body: JSON.stringify({ tasks }),
  });
  state.tasks = res.tasks || [];
  if (Array.isArray(res.nodes)) state.nodes = res.nodes;
  if (Array.isArray(res.edges)) state.edges = res.edges;
  renderNodes();
  renderTasks();
  return res;
}

function renderTasks() {
  const pendingCount = state.tasks.filter((t) => t.status === 'pending' || t.status === 'running').length;
  queueBadge.textContent = String(pendingCount);
  taskListEl.innerHTML = '';
  if (!state.tasks.length) {
    taskListEl.innerHTML = '<div style="color:var(--text-muted);text-align:center;padding:24px 8px;">暂无任务</div>';
    return;
  }
  const modeMap = {
    banana_render: 'Banana 3 直出',
    upscale_4k: 'Banana 4K 放大（手动）',
    muse_upscale: 'Muse 放大',
    photo_enhance_4k: '4K 光影增强',
    redbox_refine_4k: '红框局改 + 4K',
    doubao_render: '豆包 5.5',
  };
  const statusMap = { pending: '待处理', running: '生成中', done: '已完成', failed: '失败' };

  for (const t of state.tasks) {
    const item = document.createElement('div');
    item.className = 'task-item';
    const refCount = Array.isArray(t.referenceImagePaths) && t.referenceImagePaths.length
      ? t.referenceImagePaths.length
      : t.referenceImagePath
        ? 1
        : 0;
    const refTag = refCount > 1 ? ` · 含 ${refCount} 张参考图` : refCount === 1 ? ' · 含参考图' : '';
    item.innerHTML = `
      <img class="task-thumb" src="${t.annotatedImageUrl || t.sourceImageUrl || ''}" alt="" />
      <div class="task-info">
        <div class="task-top">
          <span class="task-engine">${modeMap[t.mode] || t.mode}${refTag}</span>
          <span class="task-status ${t.status}">${statusMap[t.status] || t.status}</span>
        </div>
        <div class="task-prompt">${escapeHtml(t.prompt || t.title)}</div>
        <div class="task-btns">
          <button class="task-mini-btn" data-tact="focus">定位</button>
          <button class="task-mini-btn" data-tact="remove">删除</button>
        </div>
      </div>
    `;
    item.querySelector('[data-tact="focus"]').addEventListener('click', () => {
      const target = state.nodes.find((n) => n.id === (t.resultNodeId || t.hubNodeId || t.sourceNodeId));
      if (target) focusNode(target);
    });
    item.querySelector('[data-tact="remove"]').addEventListener('click', async () => {
      const res = await api(`/api/projects/${state.projectId}/tasks/${t.id}`, { method: 'DELETE' });
      state.tasks = res.tasks || [];
      renderTasks();
    });
    taskListEl.appendChild(item);
  }
}

function focusNode(node) {
  const rect = getViewportRect();
  state.viewport.scale = 0.95;
  state.viewport.x = Math.round(rect.width / 2 - node.x - (node.width || 300) / 2);
  state.viewport.y = Math.round(rect.height / 2 - node.y - 150);
  applyViewport();
  state.selectedIds.clear();
  state.selectedIds.add(node.id);
  updateSelectionUI();
}

function autoLayout() {
  const hubs = state.nodes.filter((n) => n.kind === 'prompt_hub');
  const placed = new Set();
  let curY = 80;

  for (const hub of hubs) {
    const { modelNode, refNode } = getHubConnections(hub);
    if (modelNode && !placed.has(modelNode.id)) {
      modelNode.x = 100;
      modelNode.y = curY;
      placed.add(modelNode.id);
    }
    if (refNode && !placed.has(refNode.id)) {
      refNode.x = 100;
      refNode.y = curY + 250;
      placed.add(refNode.id);
    }
    hub.x = 480;
    hub.y = curY + 95;
    placed.add(hub.id);

    const outputs = state.nodes.filter((n) => n.parentId === hub.id && !placed.has(n.id));
    let outY = curY;
    for (const out of outputs) {
      out.x = 920;
      out.y = outY;
      placed.add(out.id);
      const ups = state.nodes.filter((n) => n.parentId === out.id && !placed.has(n.id));
      ups.forEach((u, i) => {
        u.x = 1300;
        u.y = outY + i * 320;
        placed.add(u.id);
      });
      outY += Math.max(320, ups.length * 320);
    }
    curY = Math.max(curY + 560, outY + 70);
  }

  state.nodes
    .filter((n) => !placed.has(n.id))
    .forEach((n, i) => {
      n.x = n.kind === 'banana4k' ? 1300 : n.kind === 'doubao' || n.kind === 'banana_render' ? 920 : 100;
      n.y = curY + i * 320;
    });

  renderNodes();
  scheduleSave();
  fitView();
}

function fitView() {
  if (!state.nodes.length) {
    state.viewport = { x: 80, y: 60, scale: 0.9 };
    applyViewport();
    return;
  }
  const rect = getViewportRect();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of state.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + (n.width || 320));
    maxY = Math.max(maxY, n.y + 360);
  }
  const pad = 90;
  const w = Math.max(300, maxX - minX);
  const h = Math.max(300, maxY - minY);
  const scale = Math.min(1.05, Math.max(0.25, Math.min((rect.width - pad * 2) / w, (rect.height - pad * 2) / h)));
  state.viewport.scale = scale;
  state.viewport.x = Math.round((rect.width - w * scale) / 2 - minX * scale);
  state.viewport.y = Math.round((rect.height - h * scale) / 2 - minY * scale);
  applyViewport();
  scheduleSave();
}

function openQueueDrawer(tab = 'queue') {
  queueDrawer.classList.remove('hidden');
  document.querySelectorAll('.drawer-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('tabQueue').classList.toggle('hidden', tab !== 'queue');
  document.getElementById('tabPresets').classList.toggle('hidden', tab !== 'presets');
}

const annotator = new RedBoxAnnotator({
  onSave: async ({ node, cleanDataUrl, annotatedDataUrl, annotations, annotationNote, combinedPrompt, queueRender, queueBanana, engine = 'banana4k', resolution = '4K' }) => {
    const uploaded = await api(`/api/projects/${state.projectId}/upload`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: annotatedDataUrl, prefix: 'annotated' }),
    });
    let cleanBasePath = node.imagePath || '';
    if (!cleanBasePath && cleanDataUrl) {
      const cleanUploaded = await api(`/api/projects/${state.projectId}/upload`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl: cleanDataUrl, prefix: 'clean_base' }),
      });
      cleanBasePath = cleanUploaded.imagePath || '';
    }
    node.annotatedImageUrl = uploaded.imageUrl;
    node.annotatedImagePath = uploaded.imagePath;
    node.annotations = annotations;
    node.annotationNote = annotationNote;
    if (combinedPrompt) node.prompt = combinedPrompt;
    renderNodes();
    scheduleSave();

    const shouldQueue = Boolean(queueRender ?? queueBanana);
    if (!shouldQueue) {
      toast('红框批注已保存', 'success');
      return;
    }

    const basePrompt = combinedPrompt || node.prompt || '按红框标注精确修改局部并优化材质与光影细节';
    if (engine === 'doubao55') {
      const doubaoRedboxPrompt = `【局部精准精修指令】本次上传 2 张图：第 1 张为无标注原图，第 2 张为红框/箭头定位标注图。请严格以第 1 张无标注原图为基础，仅修改第 2 张图红框/箭头标出的对应局部区域，保持画面其余所有建筑结构、家具摆放、材质与光影 100% 不变，最终成图绝对禁止出现任何红框、箭头或编号数字。\n修改要求：${basePrompt}`;
      const imagePaths = [];
      const firstImg = cleanBasePath || node.cloudUrl || '';
      if (firstImg) imagePaths.push(firstImg);
      if (uploaded.imagePath && !imagePaths.includes(uploaded.imagePath)) imagePaths.push(uploaded.imagePath);

      const enqRes = await enqueueTasks([
        {
          sourceNodeId: node.id,
          sourceImagePath: cleanBasePath,
          sourceCloudUrl: node.cloudUrl || '',
          engine: 'doubao55',
          mode: 'redbox_refine_4k',
          annotatedImagePath: uploaded.imagePath,
          annotatedImageUrl: uploaded.imageUrl,
          annotations,
          prompt: basePrompt,
          assembledPrompt: doubaoRedboxPrompt,
          title: `${node.title || '效果图'} · 局改`,
        },
      ]);

      if (state.config?.providers?.doubaoApi?.apiKey?.trim()) {
        toast('红框批注已直连豆包 5.5 生成精修版…', 'success');
        return;
      }

      const createdTask = enqRes?.created?.[0];
      const wasUnmounted = !webviewMounted;
      const preferStealth = IS_DESKTOP && localStorage.getItem('rc_doubao_stealth') === '1';
      openDoubaoPanel('https://www.doubao.com/chat/create-image', '豆包 5.5', { stealth: preferStealth });
      if (IS_DESKTOP && window.renderCanvasDesktop?.pushDoubaoBatch && createdTask) {
        if (wasUnmounted && !IS_DOCKED_DOUBAO) await new Promise((r) => setTimeout(r, 900));
        const autoSubmitChecked = Boolean(document.getElementById('chkDoubaoAutoSubmit')?.checked);
        const batchRes = await window.renderCanvasDesktop.pushDoubaoBatch({
          items: [
            {
              taskIds: [createdTask.id],
              taskEntries: [{ taskId: createdTask.id, imagePaths, prompt: doubaoRedboxPrompt }],
              projectId: state.projectId,
              parentNodeId: node.id,
              engineLabel: '豆包 5.5',
              imagePaths,
              prompt: doubaoRedboxPrompt,
              autoSubmit: autoSubmitChecked,
            },
          ],
        });
        if (!batchRes?.ok) {
          await copyText(doubaoRedboxPrompt);
          toast(batchRes?.error || '推送至豆包失败（已复制精修提示词备用）', 'warn');
        } else {
          toast('已将无标注原图 + 红框标注图推送给豆包，精修完成将自动同步回画布！', 'success');
        }
      } else {
        await copyText(doubaoRedboxPrompt);
        toast('已创建豆包精修卡片并复制提示词，请在桌面版体验自动同步', 'info');
      }
      return;
    }

    const chosenRes = RESOLUTION_OPTIONS.includes(resolution) ? resolution : '4K';
    await enqueueTasks([
      {
        sourceNodeId: node.id,
        sourceImagePath: cleanBasePath,
        sourceCloudUrl: node.cloudUrl || '',
        engine: 'banana4k',
        mode: 'redbox_refine_4k',
        modelId: 'gemini-nano-banana-3',
        resolution: chosenRes,
        annotatedImagePath: uploaded.imagePath,
        annotatedImageUrl: uploaded.imageUrl,
        annotations,
        prompt: basePrompt,
        assembledPrompt: basePrompt,
        title: `${node.title || '效果图'} · 局改`,
      },
    ]);
    openQueueDrawer();
    toast(`红框批注已加入 Nano Banana (${chosenRes}) 精修队列`, 'success');
  },
});

const compareViewer = new CompareViewer();

function connectSSE() {
  const es = new EventSource('/api/events');
  es.addEventListener('connected', (e) => {
    const payload = JSON.parse(e.data || '{}');
    updateAgentStatusDot(Boolean(payload.agentConnected));
  });
  es.addEventListener('agent_status', (e) => {
    const payload = JSON.parse(e.data || '{}');
    updateAgentStatusDot(Boolean(payload.connected));
  });
  es.addEventListener('canvas_updated', async (e) => {
    const payload = JSON.parse(e.data || '{}');
    if (payload.projectId !== state.projectId) return;
    if ((payload.reason === 'task_completed' || payload.reason === 'doubao_cloud_synced') && payload.revealNodeId) {
      revealingNodeIds.add(payload.revealNodeId);
    }
    const data = await api(`/api/projects/${state.projectId}`);
    state.nodes = data.project.nodes || [];
    state.edges = data.project.edges || [];
    state.tasks = data.tasks || [];
    pushHistorySnapshot();
    renderNodes();
    renderTasks();
    if (payload.reason === 'doubao_cloud_synced') {
      const sec = payload.elapsedMs ? `（用时 ${(payload.elapsedMs / 1000).toFixed(1)}s）` : '';
      toast(`豆包 5.5 效果图已云端自动同步上墙${sec}（不占本地空间）`, 'success');
    } else if (payload.reason === 'doubao_embedded_import') toast(`已自动吸入豆包效果图：${payload.filename}`, 'success');
    else if (payload.reason === 'watch_import') toast(`已自动导入新图：${payload.filename}`, 'success');
    else if (payload.reason === 'task_completed') {
      const sec = payload.elapsedMs ? `（用时 ${(payload.elapsedMs / 1000).toFixed(1)}s${payload.tokenCount ? ` · ${payload.tokenCount} tokens` : ''}）` : '';
      toast(`效果图生成完成${sec}`, 'success');
    } else if (payload.reason === 'task_failed') {
      toast('生成任务失败，请在卡片上查看报错信息', 'warn');
    }
  });
  es.addEventListener('tasks_updated', (e) => {
    const payload = JSON.parse(e.data || '{}');
    if (payload.projectId !== state.projectId) return;
    state.tasks = payload.tasks || [];
    renderTasks();
  });
}

function updateAgentStatusDot(connected) {
  const btn = document.getElementById('btnQueueDrawer');
  const dot = btn?.querySelector('.dot');
  if (!dot) return;
  if (connected) {
    dot.style.background = 'var(--green)';
    dot.style.boxShadow = '0 0 8px var(--green)';
    btn.title = '全自动引擎在线：画布点击生成/改词后自动出图，无需切回聊天框';
  } else {
    dot.style.background = 'var(--dot-gold)';
    dot.style.boxShadow = 'none';
    btn.title = 'Banana 3 / 4K 任务队列';
  }
}

// Live 100ms countdown & progress bar ticker for any running placeholder cards
setInterval(() => {
  const runningNodes = state.nodes.filter((n) => n.status === 'running' && !n.imageUrl);
  if (!runningNodes.length) return;
  const now = Date.now();
  for (const n of runningNodes) {
    const started = n.startedAt ? new Date(n.startedAt).getTime() : now;
    const elapsed = Math.max(0.1, (now - started) / 1000);
    const est = Number(n.estimatedSec || 15);
    const remaining = Math.max(0.5, est - elapsed);
    const pct = Math.min(94, Math.round((1 - Math.exp(-elapsed / (est * 0.65))) * 96));

    const cdEl = nodesLayer.querySelector(`[data-countdown-for="${n.id}"]`);
    if (cdEl) {
      cdEl.textContent =
        elapsed < est
          ? `已用 ${elapsed.toFixed(1)}s · 预计还剩 ~${remaining.toFixed(1)}s`
          : elapsed > 420 ? `已用 ${elapsed.toFixed(0)}s · 超过上限，系统将自动降档重试或标失败（也可点取消任务）` : `已用 ${elapsed.toFixed(1)}s · 收尾中（无进展 180s 将自动降档重试）`;
    }
    const barEl = nodesLayer.querySelector(`[data-bar-for="${n.id}"]`);
    if (barEl) barEl.style.width = `${pct}%`;
  }
}, 100);

function bindEvents() {
  document.getElementById('btnNewWorkflow').addEventListener('click', createWorkflowTemplate);
  document.getElementById('btnEmptyWorkflow').addEventListener('click', createWorkflowTemplate);
  document.getElementById('btnUploadModel').addEventListener('click', () => fileInputModel.click());
  document.getElementById('btnEmptyUpload').addEventListener('click', () => fileInputModel.click());
  document.getElementById('btnUploadRef').addEventListener('click', () => fileInputRef.click());

  document.getElementById('btnAddHub').addEventListener('click', () => {
    const hub = {
      id: `node_${Date.now()}_h`,
      kind: 'prompt_hub',
      title: `出图方案 ${state.nodes.filter((n) => n.kind === 'prompt_hub').length + 1}`,
      prompt: PROMPT_PRESETS[0].text,
      selectedModel: 'doubao55',
    resolution: lastResolution(),
      x: 440 + (state.nodes.length % 3) * 36,
      y: 120 + (state.nodes.length % 3) * 36,
      width: 356,
      createdAt: new Date().toISOString(),
    };
    state.nodes.push(hub);
    state.selectedIds.clear();
    state.selectedIds.add(hub.id);
    renderNodes();
    scheduleSave();
  });

  // Theme Toggle (Minimal Dark / Light)
  document.getElementById('btnThemeToggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('rc_theme', next);
    renderMinimap();
  });

  fileInputModel.addEventListener('change', async (e) => {
    if (e.target.files?.length) {
      await uploadImageFiles(e.target.files, 'source');
      fileInputModel.value = '';
    }
  });
  fileInputRef.addEventListener('change', async (e) => {
    if (e.target.files?.length) {
      await uploadImageFiles(e.target.files, 'reference');
      fileInputRef.value = '';
    }
  });
  fileInputReplace.addEventListener('change', async (e) => {
    if (e.target.files?.[0] && replaceTargetNodeId) {
      await replaceNodeImage(replaceTargetNodeId, e.target.files[0]);
      replaceTargetNodeId = null;
      fileInputReplace.value = '';
    }
  });

  // Drag & Drop files onto canvas or empty card
  viewportEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    viewportEl.classList.add('drag-over');
  });
  viewportEl.addEventListener('dragleave', () => viewportEl.classList.remove('drag-over'));
  viewportEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    viewportEl.classList.remove('drag-over');
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    const cardEl = e.target.closest('.node-card');
    if (cardEl && files.length === 1) {
      const targetNode = state.nodes.find((n) => n.id === cardEl.dataset.nodeId);
      if (targetNode && (targetNode.kind === 'source' || targetNode.kind === 'reference')) {
        await replaceNodeImage(targetNode.id, files[0]);
        return;
      }
    }
    await uploadImageFiles(files, 'source', screenToWorld(e.clientX, e.clientY));
  });

  // Paste external screenshots OR copied multi-select canvas cards (Cmd/Ctrl + V)
  window.addEventListener('paste', async (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const items = Array.from(e.clipboardData?.items || []);
    const imgFiles = items.filter((i) => i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
    if (imgFiles.length > 0) {
      e.preventDefault();
      if (state.selectedIds.size === 1) {
        const sel = state.nodes.find((n) => n.id === [...state.selectedIds][0]);
        if (sel && (sel.kind === 'source' || sel.kind === 'reference') && !sel.imageUrl) {
          await replaceNodeImage(sel.id, imgFiles[0]);
          return;
        }
      }
      await uploadImageFiles(imgFiles, 'source');
      return;
    }
    if (clipboardNodesBuffer.nodes.length > 0) {
      e.preventDefault();
      pasteCopiedNodes();
    }
  });

  // =========================================================================
  // UNIFIED CAD/DESIGNER CANVAS NAVIGATION:
  // 1) Left-click & drag on blank canvas -> Arrow Marquee Box-Select (click cards to edit/drag)
  // 2) Right-click hold & drag ANYWHERE (outside text inputs) -> Hand Pan canvas!
  //    (Middle-click drag & Space + Left-drag also pan as trackpad fallbacks)
  // 3) Scroll wheel (plain wheel) -> Zoom centered on cursor!
  // =========================================================================
  viewportEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, textarea')) return;
    e.preventDefault();
    // Reliable macOS right-click menu trigger on any image/render card (including trackpad two-finger click)
    if (!dragState?.moved) {
      const cardEl = e.target.closest('.node-card');
      if (cardEl) {
        const hitNode = state.nodes.find((n) => n.id === cardEl.dataset.nodeId);
        if (hitNode && (hitNode.imageUrl || hitNode.annotatedImageUrl || hitNode.cloudUrl)) {
          openNodeContextMenu(hitNode, e.clientX, e.clientY);
        }
      } else {
        closeNodeContextMenu();
      }
    }
  });

  viewportEl.addEventListener('pointerdown', (e) => {
    const inTextInput = Boolean(e.target.closest('input, textarea'));
    const wantsPan =
      (e.button === 2 && !inTextInput) ||
      e.button === 1 ||
      (state.spaceDown && e.button === 0 && !inTextInput);

    if (wantsPan) {
      e.preventDefault();
      viewportEl.classList.add('panning');
      setUnifiedPanVisual(true);
      dragState = {
        type: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origX: state.viewport.x,
        origY: state.viewport.y,
        moved: false,
      };
      return;
    }

    // Left-click on blank canvas -> Arrow Marquee Box-Select!
    if (e.button !== 0) return;
    if (e.target !== viewportEl && e.target !== worldEl && e.target !== edgesLayer) return;

    if (!e.shiftKey) {
      state.selectedIds.clear();
      updateSelectionUI();
    }
    dragState = { type: 'marquee', startX: e.clientX, startY: e.clientY };
    marqueeBox.style.left = `${e.clientX}px`;
    marqueeBox.style.top = `${e.clientY}px`;
    marqueeBox.style.width = '0px';
    marqueeBox.style.height = '0px';
    marqueeBox.classList.remove('hidden');
  });

  window.addEventListener('pointermove', (e) => {
    if (wireState) {
      const pt = screenToWorld(e.clientX, e.clientY);
      wireState.curX = pt.x;
      wireState.curY = pt.y;
      renderEdges({ useCache: true });
      return;
    }
    if (!dragState) return;
    if (dragState.type === 'pan') {
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragState.moved = true;
      state.viewport.x = dragState.origX + dx;
      state.viewport.y = dragState.origY + dy;
      scheduleApplyViewport();
    } else if (dragState.type === 'nodes') {
      viewportEl.classList.add('is-navigating');
      const dx = (e.clientX - dragState.startX) / state.viewport.scale;
      const dy = (e.clientY - dragState.startY) / state.viewport.scale;
      pendingNodeDragDelta = { dx, dy, origins: dragState.origins };
      if (!nodeDragRafId) {
        nodeDragRafId = requestAnimationFrame(() => {
          nodeDragRafId = 0;
          const job = pendingNodeDragDelta;
          if (!job) return;
          const rdx = Math.round(job.dx);
          const rdy = Math.round(job.dy);
          for (const item of job.origins) {
            item.node.x = Math.round(item.x + job.dx);
            item.node.y = Math.round(item.y + job.dy);
            const nodeEl = item.el || nodesLayer.querySelector(`[data-node-id="${item.node.id}"]`);
            if (nodeEl) {
              nodeEl.style.transform = `translate3d(${rdx}px, ${rdy}px, 0)`;
            }
          }
          renderEdges({ useCache: true });
          scheduleMinimap();
        });
      }
    } else if (dragState.type === 'resize') {
      const dx = (e.clientX - dragState.startX) / state.viewport.scale;
      const dy = (e.clientY - dragState.startY) / state.viewport.scale;
      const { dir, node, card, mediaEl, promptEl, pill, origX, origY, origW, origH, origMediaH, origPromptH } = dragState;
      const minW = node.kind === 'prompt_hub' ? 300 : 220;
      const maxW = 1600;

      // Free 2D X resizing (left/right)
      const deltaW = dir === 'se' || dir === 'ne' ? dx : -dx;
      const nextW = Math.round(Math.min(maxW, Math.max(minW, origW + deltaW)));
      const appliedDeltaW = nextW - origW;
      node.width = nextW;
      card.style.width = `${nextW}px`;

      // Free 2D Y resizing (up/down)
      const deltaH = dir === 'se' || dir === 'sw' ? dy : -dy;
      if (node.kind === 'prompt_hub' && promptEl && origPromptH > 0) {
        const nextPH = Math.round(Math.min(600, Math.max(68, origPromptH + deltaH)));
        node.promptHeight = nextPH;
        promptEl.style.height = `${nextPH}px`;
        promptEl.style.maxHeight = 'none';
      } else if (mediaEl && origMediaH > 0) {
        const nextMH = Math.round(Math.min(1200, Math.max(130, origMediaH + deltaH)));
        node.mediaHeight = nextMH;
        mediaEl.classList.add('custom-sized');
        mediaEl.style.height = `${nextMH}px`;
      }

      // Anchor opposite edges cleanly
      if (dir === 'sw' || dir === 'nw') {
        node.x = Math.round(origX - appliedDeltaW);
        card.style.left = `${node.x}px`;
      }
      if (dir === 'ne' || dir === 'nw') {
        const newH = card.offsetHeight || origH;
        node.y = Math.round(origY - (newH - origH));
        card.style.top = `${node.y}px`;
      }

      if (pill) pill.textContent = `${nextW} × ${Math.round(card.offsetHeight)}`;
      renderEdges();
      renderMinimap();
    } else if (dragState.type === 'marquee') {
      const left = Math.min(dragState.startX, e.clientX);
      const top = Math.min(dragState.startY, e.clientY);
      const width = Math.abs(e.clientX - dragState.startX);
      const height = Math.abs(e.clientY - dragState.startY);
      marqueeBox.style.left = `${left}px`;
      marqueeBox.style.top = `${top}px`;
      marqueeBox.style.width = `${width}px`;
      marqueeBox.style.height = `${height}px`;
      const p1 = screenToWorld(left, top);
      const p2 = screenToWorld(left + width, top + height);
      state.selectedIds.clear();
      for (const n of state.nodes) {
        if (n.x < p2.x && n.x + (n.width || 300) > p1.x && n.y < p2.y && n.y + 320 > p1.y) {
          state.selectedIds.add(n.id);
        }
      }
      updateSelectionUI();
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (wireState) {
      const cardEl = e.target.closest('.node-card.kind-prompt_hub');
      if (cardEl) {
        const dropZoneEl = e.target.closest('[data-drop-port], .port-in');
        const targetPort = dropZoneEl?.dataset?.dropPort || dropZoneEl?.dataset?.portIn || null;
        completeWire(wireState.fromId, cardEl.dataset.nodeId, targetPort || (wireState.unplugged ? wireState.fromPortType : null));
      } else {
        const wasUnplugged = Boolean(wireState.unplugged);
        wireState = null;
        if (wasUnplugged) {
          renderNodes();
          scheduleSave();
          toast('连线已断开脱落', 'info');
        } else {
          renderEdges();
        }
      }
      return;
    }
    if (!dragState) return;
    if (dragState.type === 'pan') {
      viewportEl.classList.remove('panning', 'is-navigating');
      if (viewportRafId) {
        cancelAnimationFrame(viewportRafId);
        viewportRafId = 0;
      }
      applyViewport();
      setUnifiedPanVisual(false);
      if (dragState.moved) {
        scheduleSave();
      } else if (e.button === 2) {
        const cardEl = e.target.closest('.node-card');
        if (cardEl) {
          const hitNode = state.nodes.find((n) => n.id === cardEl.dataset.nodeId);
          if (hitNode && (hitNode.imageUrl || hitNode.annotatedImageUrl || hitNode.cloudUrl)) {
            openNodeContextMenu(hitNode, e.clientX, e.clientY);
          }
        } else {
          closeNodeContextMenu();
        }
      }
    } else if (dragState.type === 'nodes') {
      if (nodeDragRafId) {
        cancelAnimationFrame(nodeDragRafId);
        nodeDragRafId = 0;
      }
      const dx = (e.clientX - dragState.startX) / state.viewport.scale;
      const dy = (e.clientY - dragState.startY) / state.viewport.scale;
      pendingNodeDragDelta = null;
      for (const item of dragState.origins) {
        item.node.x = Math.round(item.x + dx);
        item.node.y = Math.round(item.y + dy);
        const nodeEl = item.el || nodesLayer.querySelector(`[data-node-id="${item.node.id}"]`);
        if (nodeEl) {
          nodeEl.style.transform = '';
          nodeEl.style.left = `${item.node.x}px`;
          nodeEl.style.top = `${item.node.y}px`;
        }
      }
      viewportEl.classList.remove('is-navigating');
      renderEdges({ useCache: true });
      renderMinimap();
      scheduleSave();
    } else if (dragState.type === 'resize') {
      dragState.card?.classList.remove('resizing');
      dragState.pill?.remove();
      refreshNodeMetricsCache();
      renderEdges({ useCache: true });
      renderMinimap();
      scheduleSave();
    } else if (dragState.type === 'marquee') {
      marqueeBox.classList.add('hidden');
    }
    dragState = null;
  });

  // Global Canvas Zoom: Wheel & Trackpad Pinch ALWAYS zoom centered on cursor anywhere over the canvas
  // (including hovering over cards, prompt textareas, inputs, buttons, and floating tool islands).
  // Only independent side panels / drawers / modals keep their own scroll; hold Shift+Wheel to scroll inside a long textarea.
  window.addEventListener(
    'wheel',
    (e) => {
      if (e.target.closest('#doubaoPanel, .modal, .drawer')) return;
      if (e.shiftKey && !e.ctrlKey && e.target.closest('textarea')) return;
      e.preventDefault();
      const rect = getViewportRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const isPinch = Boolean(e.ctrlKey);
      const delta = isPinch
        ? Math.max(-60, Math.min(60, e.deltaY))
        : Math.max(-120, Math.min(120, e.deltaY));
      const factor = Math.exp(-delta * (isPinch ? 0.01 : 0.0022));
      const prev = state.viewport.scale;
      const next = Math.min(50, Math.max(0.02, prev * factor)); // 近乎无限缩放，极值防数值爆炸
      const wx = (cx - state.viewport.x) / prev;
      const wy = (cy - state.viewport.y) / prev;
      state.viewport.scale = next;
      state.viewport.x = cx - wx * next;
      state.viewport.y = cy - wy * next;
      scheduleApplyViewport();
      scheduleSave();
    },
    { passive: false, capture: true }
  );

  // Minimap click-to-jump
  const jumpMinimap = (e) => {
    if (!minimapBounds) return;
    const rect = minimapCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const wx = minimapBounds.minX + (mx - minimapBounds.offX) / minimapBounds.scale;
    const wy = minimapBounds.minY + (my - minimapBounds.offY) / minimapBounds.scale;
    const vrect = getViewportRect();
    state.viewport.x = Math.round(vrect.width / 2 - wx * state.viewport.scale);
    state.viewport.y = Math.round(vrect.height / 2 - wy * state.viewport.scale);
    scheduleApplyViewport();
  };
  let mmDrag = false;
  minimapCanvas.addEventListener('pointerdown', (e) => {
    mmDrag = true;
    minimapCanvas.setPointerCapture(e.pointerId);
    jumpMinimap(e);
  });
  minimapCanvas.addEventListener('pointermove', (e) => {
    if (mmDrag) jumpMinimap(e);
  });
  minimapCanvas.addEventListener('pointerup', () => {
    mmDrag = false;
    scheduleSave();
  });

  // Doubao Floating Panel & Stealth Background Mode
  doubaoDockBtn.addEventListener('click', () => (state.doubaoPanelOpen ? closeDoubaoPanel() : openDoubaoPanel()));
  document.getElementById('btnDpClose')?.addEventListener('click', () => closeDoubaoPanel());
  document.getElementById('btnDpStealth')?.addEventListener('click', () => closeDoubaoPanel());
  document.getElementById('btnDpCompact')?.addEventListener('click', () => {
    const curW = doubaoPanel.getBoundingClientRect().width || 320;
    setDoubaoPanelWidth(curW > 360 ? 300 : 430);
  });
  document.getElementById('btnDpReload')?.addEventListener('click', () => {
    if (IS_DOCKED_DOUBAO) {
      window.renderCanvasDesktop.reloadDoubao?.();
      return;
    }
    const wv = document.getElementById('doubaoWebview');
    if (wv) wv.reload();
  });

  if (IS_DOCKED_DOUBAO) {
    let dockedSyncRaf = 0;
    const scheduleDockedSync = () => {
      if (dockedSyncRaf) return;
      dockedSyncRaf = requestAnimationFrame(() => {
        dockedSyncRaf = 0;
        syncDockedDoubaoBounds();
      });
    };
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(scheduleDockedSync).observe(doubaoWebviewWrap);
    }
    window.addEventListener('resize', scheduleDockedSync);
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'studio-request-doubao-rect') scheduleDockedSync();
    });
    const overlayObserver = new MutationObserver(scheduleDockedSync);
    overlayObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    setTimeout(scheduleDockedSync, 200);
  }

  const resolveActiveHub = () => {
    if (state.selectedIds.size === 1) {
      const sel = state.nodes.find((n) => n.id === [...state.selectedIds][0]);
      if (sel?.kind === 'prompt_hub') return sel;
    }
    return state.nodes.find((n) => n.id === state.activeHubId) || state.nodes.find((n) => n.kind === 'prompt_hub') || null;
  };

  document.getElementById('btnBridgePushAll').addEventListener('click', async () => {
    const hub = resolveActiveHub();
    if (!hub) return toast('请先在画布选中或创建一个「提示词 & 模型」节点', 'warn');
    await pushHubToEmbeddedDoubao(hub);
  });

  document.getElementById('chkDoubaoAutoSync')?.addEventListener('change', (e) => {
    if (IS_DESKTOP && window.renderCanvasDesktop?.setDoubaoAutoSync) {
      window.renderCanvasDesktop.setDoubaoAutoSync(e.target.checked);
      toast(e.target.checked ? '已开启豆包云端自动同步（出图即上墙，不存本地）' : '已关闭豆包自动同步');
    }
  });

  document.getElementById('btnBridgeSyncLatest')?.addEventListener('click', async () => {
    if (!IS_DESKTOP || !window.renderCanvasDesktop?.syncLatestDoubao) {
      return toast('请在桌面 App 中使用一键云端同步', 'info');
    }
    const r = await window.renderCanvasDesktop.syncLatestDoubao();
    if (!r?.ok) toast(r?.error || '未检测到豆包最新大图', 'warn');
    else if (r.upgradedCount > 0) toast(`✓ 已将 ${r.upgradedCount} 张效果图更新为无水印高清版！`, 'success');
    else if (r.duplicate) toast('最新一张豆包图已经在画布上了（若刚关闭水印，请先点右侧 ↻ 刷新豆包再点同步）', 'info');
    else toast('已将豆包最新成品云端同步到画布（不占本地空间）', 'success');
  });

  document.getElementById('btnBridgeCopyPrompt').addEventListener('click', async () => {
    const hub = resolveActiveHub();
    if (!hub) return toast('请先创建一个提示词节点', 'warn');
    await copyText(assembleHubPrompt(hub));
    toast('已复制融合提示词', 'success');
  });

  const resizer = document.getElementById('doubaoResizer');
  let resizing = false;
  resizer.addEventListener('pointerdown', (e) => {
    resizing = true;
    resizer.setPointerCapture(e.pointerId);
  });
  resizer.addEventListener('pointermove', (e) => {
    if (!resizing) return;
    setDoubaoPanelWidth(window.innerWidth - e.clientX - 16);
  });
  resizer.addEventListener('pointerup', () => (resizing = false));

  // Keyboard shortcuts (Undo/Redo, Copy/Paste/Duplicate multi-select cards, Select All, Fit, Delete)
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const inTextInput = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (inTextInput) return;

    // Undo / Redo (Cmd+Z / Ctrl+Z, Cmd+Shift+Z / Ctrl+Shift+Z / Ctrl+Y)
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoCanvas();
      else undoCanvas();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      redoCanvas();
      return;
    }

    // Multi-select Copy (Cmd+C / Ctrl+C) — skip if user highlighted prose text
    if (mod && key === 'c') {
      const textSel = window.getSelection?.()?.toString?.() || '';
      if (!textSel && state.selectedIds.size > 0) {
        e.preventDefault();
        copySelectedNodes();
      }
      return;
    }

    // macOS Ctrl+V fallback (native paste event only fires on Cmd+V on macOS)
    if (e.ctrlKey && !e.metaKey && key === 'v') {
      if (clipboardNodesBuffer.nodes.length > 0) {
        e.preventDefault();
        pasteCopiedNodes();
      }
      return;
    }

    // Quick Duplicate (Cmd+D / Ctrl+D)
    if (mod && key === 'd' && state.selectedIds.size > 0) {
      e.preventDefault();
      if (copySelectedNodes()) pasteCopiedNodes();
      return;
    }

    // Select All cards (Cmd+A / Ctrl+A)
    if (mod && key === 'a') {
      e.preventDefault();
      state.selectedIds.clear();
      for (const n of state.nodes) state.selectedIds.add(n.id);
      renderNodes();
      return;
    }

    if (e.code === 'Space') {
      state.spaceDown = true;
      setUnifiedPanVisual(true);
    } else if (!mod && key === 'f') {
      fitView();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedIds.size > 0) {
      e.preventDefault();
      deleteSelectedNodes();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      state.spaceDown = false;
      if (!dragState || dragState.type !== 'pan') setUnifiedPanVisual(false);
    }
  });

  document.getElementById('btnUndo')?.addEventListener('click', undoCanvas);
  document.getElementById('btnRedo')?.addEventListener('click', redoCanvas);

  document.getElementById('toolUnified')?.addEventListener('click', () => {
    toast('左键：点选 / 拖空白框选 ｜ 右键按住：小手拖拽画布 ｜ 滚轮：缩放', 'info');
  });
  document.getElementById('railFit').addEventListener('click', fitView);
  document.getElementById('btnAutoLayout').addEventListener('click', autoLayout);
  document.getElementById('railZoomIn').addEventListener('click', () => zoomCenter(1.18));
  document.getElementById('railZoomOut').addEventListener('click', () => zoomCenter(0.84));

  // Client Project Switch / Create / Rename / Delete Modal (replaces window.prompt which Electron disables!)
  const projModal = document.getElementById('projectModal');
  const projModalTitle = document.getElementById('projectModalTitle');
  const projNameInput = document.getElementById('projectNameInput');
  const btnDelProjModal = document.getElementById('btnDeleteProjectInModal');
  let projModalMode = 'create'; // 'create' | 'rename'

  const openProjectModal = (mode) => {
    projModalMode = mode;
    if (mode === 'create') {
      projModalTitle.textContent = '新建客户方案（独立画布）';
      projNameInput.value = '';
      projNameInput.placeholder = `例如：客户方案 ${state.projects.length + 1} · 万科翡翠大平层`;
      btnDelProjModal.classList.add('hidden');
    } else {
      projModalTitle.textContent = '重命名当前客户方案';
      projNameInput.value = state.projectName || '';
      btnDelProjModal.classList.toggle('hidden', state.projects.length <= 1);
    }
    projModal.classList.remove('hidden');
    setTimeout(() => {
      projNameInput.focus();
      projNameInput.select();
    }, 30);
  };

  const closeProjectModal = () => projModal.classList.add('hidden');

  const submitProjectModal = async () => {
    const name = projNameInput.value.trim();
    if (!name) return toast('请输入方案名称', 'warn');
    if (projModalMode === 'create') {
      const res = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
      await loadProject(res.project.id);
      await refreshProjectsDropdown();
      toast(`已新建独立方案画布：${name}`, 'success');
    } else {
      state.projectName = name;
      await api(`/api/projects/${state.projectId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: state.projectName,
          viewport: state.viewport,
          nodes: state.nodes,
          edges: state.edges,
        }),
      });
      await refreshProjectsDropdown();
      toast(`方案已重命名为：${name}`, 'success');
    }
    closeProjectModal();
  };

  projectSelect.addEventListener('change', async () => {
    await loadProject(projectSelect.value);
    await refreshProjectsDropdown();
    toast(`已切换客户画布：${state.projectName}`);
  });
  document.getElementById('btnNewProject').addEventListener('click', () => openProjectModal('create'));
  document.getElementById('btnRenameProject').addEventListener('click', () => openProjectModal('rename'));
  document.getElementById('btnCloseProjectModal').addEventListener('click', closeProjectModal);
  document.getElementById('btnCancelProjectModal').addEventListener('click', closeProjectModal);
  projModal.querySelector('.modal-backdrop').addEventListener('click', closeProjectModal);
  document.getElementById('btnConfirmProjectModal').addEventListener('click', submitProjectModal);
  projNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitProjectModal();
    else if (e.key === 'Escape') { closeNodeContextMenu(); closeDeliverArchModal(); closeProjectModal(); }
  });
  btnDelProjModal.addEventListener('click', async () => {
    try {
      const res = await api(`/api/projects/${state.projectId}`, { method: 'DELETE' });
      closeProjectModal();
      await loadProject(res.activeProjectId);
      await refreshProjectsDropdown();
      toast('已删除该客户方案并切换至上一个画布');
    } catch (err) {
      toast(err.message, 'warn');
    }
  });

  watchBtn.addEventListener('click', async () => {
    const res = await api('/api/config', { method: 'PUT', body: JSON.stringify({ watchEnabled: !state.watching }) });
    state.config = res.config;
    state.watching = Boolean(res.watching);
    watchBtn.classList.toggle('watching', state.watching);
    toast(state.watching ? `已开启监听 ${state.config.watchFolder}` : '已关闭下载文件夹监听');
  });

  // Batch Dock
  document.getElementById('batchEditPrompt').addEventListener('click', openBatchPromptModal);
  document.getElementById('batchBananaRun').addEventListener('click', async () => {
    const selected = state.nodes.filter((n) => state.selectedIds.has(n.id));
    const mode = document.getElementById('batchBananaMode').value;
    const tasks = [];
    for (const n of selected) {
      if (n.kind === 'prompt_hub') {
        const { modelNode, refNode } = getHubConnections(n);
        if (!modelNode?.imageUrl) continue;
        tasks.push({
          hubNodeId: n.id,
          sourceNodeId: modelNode.id,
          referenceNodeId: refNode?.imageUrl ? refNode.id : null,
          referenceControls: refNode?.imageUrl ? refNode.refControls : null,
          engine: mode === 'muse_upscale' ? 'muse_upscale' : 'banana4k',
          mode,
          channel: mode === 'muse_upscale' ? 'muse' : '',
          manualEngine: mode === 'upscale_4k' ? 'banana' : '',
          resolution: n.resolution || lastResolution(),
          prompt: n.prompt?.trim() || PROMPT_PRESETS[0].text,
          assembledPrompt: assembleHubPrompt(n),
          title: n.title,
        });
      } else if (n.imageUrl) {
        tasks.push({
          sourceNodeId: n.id,
          engine: mode === 'muse_upscale' ? 'muse_upscale' : 'banana4k',
          mode,
          channel: mode === 'muse_upscale' ? 'muse' : '',
          manualEngine: mode === 'upscale_4k' ? 'banana' : '',
          archProjectId: n.deliveredTo?.projectId || state.linkedArchProjectId || '',
          floor: n.deliveredTo?.floor || '',
          roomName: n.deliveredTo?.roomName || '',
          sourceCloudUrl: n.cloudUrl || '',
          resolution: lastResolution(),
          prompt: n.prompt?.trim() || (mode === 'banana_render' ? PROMPT_PRESETS[0].text : PROMPT_PRESETS[4].text),
          assembledPrompt: n.prompt?.trim() || '',
          title: n.title,
        });
      }
    }
    if (!tasks.length) return toast('选中节点中没有可用底图', 'warn');
    await enqueueTasks(tasks);
    openQueueDrawer();
    toast(`已加入 ${tasks.length} 个任务`, 'success');
  });

  batchCompareBtn.addEventListener('click', () => {
    const [a, b] = [...state.selectedIds].map((id) => state.nodes.find((n) => n.id === id));
    if (a?.imageUrl && b?.imageUrl) {
      compareViewer.open({
        beforeUrl: a.imageUrl,
        afterUrl: b.imageUrl,
        beforeLabel: a.title || '图 A',
        afterLabel: b.title || '图 B',
        title: `${a.title} vs ${b.title}`,
      });
    }
  });
  document.getElementById('batchExport').addEventListener('click', () => exportNodes([...state.selectedIds]));
  document.getElementById('btnExportLocal').addEventListener('click', () =>
    exportNodes(state.selectedIds.size > 0 ? [...state.selectedIds] : [])
  );
  document.getElementById('batchDelete').addEventListener('click', deleteSelectedNodes);

  // Queue Drawer
  document.getElementById('btnQueueDrawer').addEventListener('click', () =>
    queueDrawer.classList.contains('hidden') ? openQueueDrawer('queue') : queueDrawer.classList.add('hidden')
  );
  document.getElementById('btnCloseDrawer').addEventListener('click', () => queueDrawer.classList.add('hidden'));
  document.querySelectorAll('.drawer-tab').forEach((btn) =>
    btn.addEventListener('click', () => openQueueDrawer(btn.dataset.tab))
  );
  document.getElementById('btnClearDoneTasks').addEventListener('click', async () => {
    const res = await api(`/api/projects/${state.projectId}/tasks/clear-done`, { method: 'POST' });
    state.tasks = res.tasks || [];
    renderTasks();
  });
  document.getElementById('btnCopyBananaCmd').addEventListener('click', async () => {
    const pending = state.tasks.filter((t) => t.status === 'pending' && t.engine !== 'doubao55').length;
    await copyText(
      `请使用 render-canvas skill 处理当前方案（projectId: ${state.projectId}）中所有待处理的 Banana 任务（共 ${pending} 个，按模型图、氛围参考图参与度与提示词并发生成并回传画布）。`
    );
    toast('已复制批量指令', 'success');
  });

  // Modals
  const bpModal = document.getElementById('batchPromptModal');
  const bpAction = document.getElementById('batchPromptAction');
  bpAction.addEventListener('change', () =>
    document.getElementById('batchFindWrap').classList.toggle('hidden', bpAction.value !== 'findReplace')
  );
  document.getElementById('btnCloseBatchPrompt').addEventListener('click', () => bpModal.classList.add('hidden'));
  document.getElementById('btnCancelBatchPrompt').addEventListener('click', () => bpModal.classList.add('hidden'));
  bpModal.querySelector('.modal-backdrop').addEventListener('click', () => bpModal.classList.add('hidden'));
  document.getElementById('btnApplyBatchPrompt').addEventListener('click', () => {
    const act = bpAction.value;
    const text = document.getElementById('batchPromptText').value;
    const findStr = document.getElementById('batchFindInput').value;
    for (const n of state.nodes) {
      if (!state.selectedIds.has(n.id)) continue;
      if (act === 'replace') n.prompt = text;
      else if (act === 'append') n.prompt = n.prompt ? `${n.prompt}，${text}` : text;
      else if (act === 'findReplace' && findStr) n.prompt = (n.prompt || '').split(findStr).join(text);
    }
    bpModal.classList.add('hidden');
    renderNodes();
    scheduleSave();
  });

  const sModal = document.getElementById('settingsModal');
  document.getElementById('btnSettings').addEventListener('click', () => {
    if (!state.config) return;
    document.getElementById('cfgWatchFolder').value = state.config.watchFolder || '';
    document.getElementById('cfgExportDir').value = state.config.exportDir || '';
    document.getElementById('cfgDoubaoUrl').value = state.config.doubaoWebUrl || '';
    document.getElementById('cfgJimengUrl').value = state.config.jimengWebUrl || '';
    document.getElementById('cfgDoubaoBaseUrl').value = state.config.providers?.doubaoApi?.baseUrl || '';
    document.getElementById('cfgDoubaoKey').value = state.config.providers?.doubaoApi?.apiKey || '';
    document.getElementById('cfgDoubaoModel').value = state.config.providers?.doubaoApi?.model || 'doubao-seedream-5-5';
    document.getElementById('cfgGeminiKey').value = state.config.providers?.geminiApi?.apiKey || '';
    document.getElementById('cfgGeminiModel').value =
      state.config.providers?.geminiApi?.model || 'gemini-nano-banana-3';
    sModal.classList.remove('hidden');
  });
  document.getElementById('btnCloseSettings').addEventListener('click', () => sModal.classList.add('hidden'));
  document.getElementById('btnCancelSettings').addEventListener('click', () => sModal.classList.add('hidden'));
  sModal.querySelector('.modal-backdrop').addEventListener('click', () => sModal.classList.add('hidden'));
  document.getElementById('btnSaveSettings').addEventListener('click', async () => {
    const res = await api('/api/config', {
      method: 'PUT',
      body: JSON.stringify({
        watchFolder: document.getElementById('cfgWatchFolder').value.trim(),
        exportDir: document.getElementById('cfgExportDir').value.trim(),
        doubaoWebUrl: document.getElementById('cfgDoubaoUrl').value.trim(),
        jimengWebUrl: document.getElementById('cfgJimengUrl').value.trim(),
        providers: {
          doubaoApi: {
            baseUrl: document.getElementById('cfgDoubaoBaseUrl').value.trim(),
            apiKey: document.getElementById('cfgDoubaoKey').value.trim(),
            model: document.getElementById('cfgDoubaoModel').value.trim() || 'doubao-seedream-5-5',
          },
          geminiApi: {
            apiKey: document.getElementById('cfgGeminiKey').value.trim(),
            model: document.getElementById('cfgGeminiModel').value.trim() || 'gemini-nano-banana-3',
          },
        },
      }),
    });
    state.config = res.config;
    sModal.classList.add('hidden');
    toast('设置已保存！填好 API Key 后点击生成即可自动实时出图', 'success');
  });

  window.addEventListener('resize', renderMinimap);
}

function setUnifiedPanVisual(isPanning) {
  document.getElementById('toolIconArrow')?.classList.toggle('hidden', isPanning);
  document.getElementById('toolIconHand')?.classList.toggle('hidden', !isPanning);
}

function zoomCenter(factor) {
  const rect = getViewportRect();
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  const prev = state.viewport.scale;
  const next = Math.min(2.8, Math.max(0.18, prev * factor));
  const wx = (cx - state.viewport.x) / prev;
  const wy = (cy - state.viewport.y) / prev;
  state.viewport.scale = next;
  state.viewport.x = cx - wx * next;
  state.viewport.y = cy - wy * next;
  applyViewport();
  scheduleSave();
}

function deleteSelectedNodes() {
  const ids = new Set(state.selectedIds);
  state.nodes = state.nodes.filter((n) => !ids.has(n.id));
  state.edges = state.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to));
  state.selectedIds.clear();
  renderNodes();
  scheduleSave();
}

async function exportNodes(nodeIds) {
  try {
    const res = await api(`/api/projects/${state.projectId}/export`, {
      method: 'POST',
      body: JSON.stringify({ nodeIds }),
    });
    toast(`已导出 ${res.count} 张到本地：${res.exportDir}`, 'success');
  } catch (err) {
    toast(`导出失败：${err.message}`, 'warn');
  }
}

function openBatchPromptModal() {
  const chipsEl = document.getElementById('batchQuickChips');
  chipsEl.innerHTML = '';
  for (const p of PROMPT_PRESETS) {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.textContent = p.title;
    chip.addEventListener('click', () => (document.getElementById('batchPromptText').value = p.text));
    chipsEl.appendChild(chip);
  }
  document.getElementById('batchPromptModal').classList.remove('hidden');
}

function renderPresetsDrawer() {
  const el = document.getElementById('presetList');
  el.innerHTML = '';
  for (const p of PROMPT_PRESETS) {
    const card = document.createElement('div');
    card.className = 'preset-card';
    card.innerHTML = `<div class="preset-card-title">${p.title}</div><div class="preset-card-text">${p.text}</div>`;
    card.addEventListener('click', async () => {
      if (state.selectedIds.size > 0) {
        for (const n of state.nodes) if (state.selectedIds.has(n.id)) n.prompt = p.text;
        renderNodes();
        scheduleSave();
        toast('已应用到选中节点', 'success');
      } else {
        await copyText(p.text);
        toast('已复制提示词');
      }
    });
    el.appendChild(card);
  }
}

async function loadProject(projectId) {
  const data = await api(`/api/projects/${projectId}`);
  state.projectId = data.project.id;
  state.projectName = data.project.name;
  state.linkedArchProjectId = data.project.linkedArchProjectId || '';
  state.viewport = data.project.viewport || { x: 80, y: 60, scale: 0.9 };
  state.nodes = data.project.nodes || [];
  state.edges = data.project.edges || [];
  state.tasks = data.tasks || [];
  state.selectedIds.clear();
  resetHistory();
  applyViewport();
  renderNodes();
  renderTasks();
}

async function refreshProjectsDropdown() {
  const data = await api('/api/projects');
  state.projects = data.projects || [];
  projectSelect.innerHTML = '';
  for (const p of state.projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.nodeCount})`;
    if (p.id === state.projectId) opt.selected = true;
    projectSelect.appendChild(opt);
  }
}

async function autoResumePendingDoubaoTasks() {
  if (!IS_DESKTOP || !window.renderCanvasDesktop?.pushDoubaoBatch) return;
  if (state.config?.providers?.doubaoApi?.apiKey?.trim()) return;

  const unfinished = [...(state.tasks || [])]
    .reverse() // oldest first
    .filter((t) => {
      if (t.engine !== 'doubao55') return false;
      // NEVER auto-resubmit tasks that were already sent to Doubao (status === 'running' or startedAt set)!
      // Re-opening the canvas modal / reloading must only wait for auto-sync, never send a duplicate batch.
      if (t.status !== 'pending' || t.startedAt) return false;
      const ts = Date.parse(t.createdAt || '') || 0;
      if (ts && Date.now() - ts >= 10 * 60 * 1000) return false;
      const card = state.nodes.find((n) => n.id === t.resultNodeId);
      return Boolean(card && !card.imageUrl);
    });
  if (unfinished.length === 0) return;

  // Group by hubNodeId so each batch uploads all its models + ref together and auto-completes every card
  const groups = new Map();
  for (const t of unfinished) {
    const key = t.hubNodeId || '__standalone__';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }

  const jobs = [];
  for (const [hubKey, list] of groups.entries()) {
    const allImagePaths = [];
    const seen = new Set();
    const pushUnique = (p) => {
      if (!p || seen.has(p)) return;
      seen.add(p);
      allImagePaths.push(p);
    };
    const taskEntries = [];
    const batchRefImgs = [];
    for (const t of list) {
      const mImg = t.sourceImagePath || t.sourceCloudUrl || '';
      const perImgs = [];
      if (mImg) {
        pushUnique(mImg);
        perImgs.push(mImg);
      }
      if (t.annotatedImagePath && t.annotatedImagePath !== mImg) {
        pushUnique(t.annotatedImagePath);
        perImgs.push(t.annotatedImagePath);
      } else if (t.originModelImagePath && t.originModelImagePath !== mImg) {
        pushUnique(t.originModelImagePath);
        perImgs.push(t.originModelImagePath);
      }
      const tRefs = Array.isArray(t.referenceImagePaths) && t.referenceImagePaths.length
        ? t.referenceImagePaths
        : t.referenceImagePath
          ? [t.referenceImagePath]
          : [];
      for (const rp of tRefs) {
        if (!rp) continue;
        if (!batchRefImgs.includes(rp)) batchRefImgs.push(rp);
        if (!perImgs.includes(rp)) perImgs.push(rp);
      }
      taskEntries.push({ taskId: t.id, imagePaths: perImgs, prompt: t.assembledPrompt || t.prompt });
    }
    for (const rp of batchRefImgs) pushUnique(rp);

    const basePrompt = list[0]?.assembledPrompt || list[0]?.prompt || PROMPT_PRESETS[0].text;
    const modelCount = list.length;
    const totalUploaded = allImagePaths.length;
    const doubaoPrompt = buildDoubaoUploadPrompt(modelCount, batchRefImgs.length, totalUploaded, basePrompt);

    jobs.push({
      taskIds: list.map((t) => t.id),
      taskEntries,
      projectId: state.projectId,
      parentNodeId: hubKey === '__standalone__' ? null : hubKey,
      engineLabel: '豆包 5.5',
      imagePaths: allImagePaths,
      prompt: doubaoPrompt,
      autoSubmit: true,
    });
  }

  if (!jobs.length) return;
  const preferStealth = localStorage.getItem('rc_doubao_stealth') === '1';
  openDoubaoPanel('https://www.doubao.com/chat/create-image', '豆包 5.5', { stealth: preferStealth });
  await new Promise((r) => setTimeout(r, IS_DOCKED_DOUBAO ? 300 : 1400));
  const res = await window.renderCanvasDesktop.pushDoubaoBatch({ items: jobs });
  if (!res?.alreadyActive && res?.queued > 0) {
    toast(`已自动接力恢复 ${unfinished.length} 张未完成的豆包排队任务！`, 'success');
  }
}

async function boot() {
  bindEvents();
  renderPresetsDrawer();
  const cfgData = await api('/api/config');
  state.config = cfgData.config;
  state.watching = Boolean(cfgData.watching);
  watchBtn.classList.toggle('watching', state.watching);
  await loadProject(state.config.activeProjectId || 'default-studio');
  await refreshProjectsDropdown();
  connectSSE();
  autoResumePendingDoubaoTasks().catch(() => {});
}

// =========================================================================
// Studio Pipeline: Right-Click Context Menu & Direct Delivery to 3D Rooms
// =========================================================================
const nodeContextMenu = document.getElementById('nodeContextMenu');
const ctxDeliverToArchBtn = document.getElementById('ctxDeliverToArch');
const ctxDownloadNodeBtn = document.getElementById('ctxDownloadNode');
const deliverArchModal = document.getElementById('deliverArchModal');
const deliverPreviewImg = document.getElementById('deliverPreviewImg');
const deliverPreviewTitle = document.getElementById('deliverPreviewTitle');
const deliverProjectSelect = document.getElementById('deliverProjectSelect');
const deliverRoomSelect = document.getElementById('deliverRoomSelect');
const deliverCustomRoomRow = document.getElementById('deliverCustomRoomRow');
const deliverCustomFloor = document.getElementById('deliverCustomFloor');
const deliverCustomRoom = document.getElementById('deliverCustomRoom');
const deliverLabelInput = document.getElementById('deliverLabelInput');
const deliverModeSelect = document.getElementById('deliverModeSelect');
const deliverReplacePicker = document.getElementById('deliverReplacePicker');
const deliverExistingGrid = document.getElementById('deliverExistingGrid');
const btnConfirmDeliverModal = document.getElementById('btnConfirmDeliverModal');

let ctxTargetNode = null;
let deliverTargetNode = null;
let cachedArchProjects = [];
let selectedReplaceIndex = 0;

function openNodeContextMenu(node, x, y) {
  if (!nodeContextMenu) return;
  ctxTargetNode = node;
  nodeContextMenu.classList.remove('hidden');
  const maxX = window.innerWidth - 250;
  const maxY = window.innerHeight - 105;
  nodeContextMenu.style.left = `${Math.max(8, Math.min(maxX, x))}px`;
  nodeContextMenu.style.top = `${Math.max(8, Math.min(maxY, y))}px`;
}

function closeNodeContextMenu() {
  nodeContextMenu?.classList.add('hidden');
  ctxTargetNode = null;
}

function closeDeliverArchModal() {
  deliverArchModal?.classList.add('hidden');
  deliverTargetNode = null;
}

function populateDeliverRooms(archProjId, preselectRoomKey = '') {
  if (!deliverRoomSelect) return;
  const proj = cachedArchProjects.find((p) => p.id === archProjId);
  deliverRoomSelect.innerHTML = '';
  let totalRooms = 0;
  if (proj && Array.isArray(proj.floors)) {
    for (const fl of proj.floors) {
      if (!fl.rooms?.length) continue;
      const og = document.createElement('optgroup');
      og.label = fl.floor;
      for (const r of fl.rooms) {
        const opt = document.createElement('option');
        opt.value = r.key;
        opt.dataset.floor = r.floor;
        opt.dataset.roomName = r.name;
        opt.textContent = `${r.floor} · ${r.name}${r.renderCount ? ` (已有 ${r.renderCount} 张)` : ' (待传图)'}`;
        if (preselectRoomKey && r.key === preselectRoomKey) opt.selected = true;
        og.appendChild(opt);
        totalRooms++;
      }
      deliverRoomSelect.appendChild(og);
    }
  }
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = '＋ 自定义楼层 / 空间名称...';
  deliverRoomSelect.appendChild(customOpt);
  if (totalRooms === 0) customOpt.selected = true;
  deliverCustomRoomRow?.classList.toggle('hidden', deliverRoomSelect.value !== '__custom__');
  renderDeliverReplacePicker();
}

function getSelectedDeliverRoomObj() {
  const proj = cachedArchProjects.find((p) => p.id === deliverProjectSelect.value);
  if (!proj || !Array.isArray(proj.floors)) return null;
  for (const fl of proj.floors) {
    const found = (fl.rooms || []).find((r) => r.key === deliverRoomSelect.value);
    if (found) return found;
  }
  return null;
}

function renderDeliverReplacePicker() {
  if (!deliverReplacePicker || !deliverExistingGrid) return;
  const shouldShow = deliverModeSelect.value === 'replace' && deliverRoomSelect.value !== '__custom__';
  deliverReplacePicker.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) return;

  const room = getSelectedDeliverRoomObj();
  const images = Array.isArray(room?.images) ? room.images : [];
  if (images.length === 0) {
    selectedReplaceIndex = 0;
    deliverExistingGrid.innerHTML = `<div class="deliver-empty-hint">该空间暂无原有效果图，确认后将作为首张新增</div>`;
    return;
  }
  if (selectedReplaceIndex < 0 || selectedReplaceIndex >= images.length) selectedReplaceIndex = 0;
  deliverExistingGrid.innerHTML = images
    .map(
      (im, idx) => `
      <button type="button" class="deliver-existing-card ${idx === selectedReplaceIndex ? 'active' : ''}" data-replace-idx="${idx}">
        <div class="deliver-existing-thumb-wrap">
          <img src="${escapeHtml(im.thumbUrl || '')}" alt="" />
          <span class="deliver-existing-idx">#${idx + 1}</span>
          ${im.hasCam ? '<span class="deliver-existing-cam">✓ 保留精准机位</span>' : ''}
        </div>
        <div class="deliver-existing-label">${escapeHtml(im.label || `视角 ${idx + 1}`)}</div>
      </button>`
    )
    .join('');
}

async function openDeliverArchModal(node) {
  closeNodeContextMenu();
  if (!deliverArchModal || !(node?.imageUrl || node?.annotatedImageUrl || node?.cloudUrl)) {
    toast('当前节点暂无可发送的效果图', 'warn');
    return;
  }
  deliverTargetNode = node;
  deliverPreviewImg.src =
    node.imageUrl ||
    node.annotatedImageUrl ||
    (node.cloudUrl ? `/api/proxy-image?url=${encodeURIComponent(node.cloudUrl)}` : '');
  deliverPreviewTitle.textContent = node.title || '定稿效果图';
  deliverLabelInput.value = node.deliveredTo?.label || '';
  deliverModeSelect.value = 'append';
  selectedReplaceIndex = 0;

  const res = await api('/api/studio/arch-projects').catch(() => ({ ok: false, projects: [] }));
  cachedArchProjects = Array.isArray(res.projects) ? res.projects : [];
  if (!cachedArchProjects.length) {
    toast('未检测到可用的 3D 交互方案，请确认 SS AI 办公室正在运行', 'warn');
    return;
  }

  deliverProjectSelect.innerHTML = '';
  const preferredId =
    node.deliveredTo?.projectId ||
    state.linkedArchProjectId ||
    (state.projectId === 'default-studio' || /luca/i.test(state.projectName || '') ? 'lucaa-3d' : '') ||
    cachedArchProjects.find((p) => (state.projectName || '').toLowerCase().includes(p.id.toLowerCase()))?.id ||
    cachedArchProjects[0].id;

  for (const p of cachedArchProjects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.displayName} (${p.renderCount} 张效果图)`;
    if (p.id === preferredId) opt.selected = true;
    deliverProjectSelect.appendChild(opt);
  }
  // preselect the node's known room: deliveredTo first, else match title/prompt
  // against the project's real rooms (e.g. title "1F 餐厅 全景点位2" -> 1F::餐厅)
  let preselectKey = node.deliveredTo?.roomKey || '';
  if (!preselectKey) {
    const proj = cachedArchProjects.find((p) => p.id === deliverProjectSelect.value);
    const hay = `${node.title || ''} ${node.prompt || ''} ${node.deliveredTo?.floor || ''} ${node.deliveredTo?.roomName || ''}`;
    const floorM = hay.match(/([0-9]f|b1)/i);
    const allRooms = (proj?.floors || []).flatMap((fl) => fl.rooms || []);
    const hit = allRooms
      .filter((r) => hay.includes(r.name))
      .sort((a, b) => (floorM && b.floor === floorM[1].toUpperCase() ? 1 : 0) - (floorM && a.floor === floorM[1].toUpperCase() ? 1 : 0)
        || b.name.length - a.name.length)[0];
    if (hit) preselectKey = hit.key;
  }
  populateDeliverRooms(deliverProjectSelect.value, preselectKey);
  deliverArchModal.classList.remove('hidden');
}

window.addEventListener('pointerdown', (e) => {
  if (nodeContextMenu && !nodeContextMenu.classList.contains('hidden') && !e.target.closest('#nodeContextMenu')) {
    closeNodeContextMenu();
  }
});
ctxDeliverToArchBtn?.addEventListener('click', () => {
  const n = ctxTargetNode;
  closeNodeContextMenu();
  if (n) openDeliverArchModal(n);
});
ctxDownloadNodeBtn?.addEventListener('click', () => {
  const n = ctxTargetNode;
  closeNodeContextMenu();
  if (n) handleNodeAction(n, 'download');
});
deliverProjectSelect?.addEventListener('change', () => {
  populateDeliverRooms(deliverProjectSelect.value, '');
});
deliverRoomSelect?.addEventListener('change', () => {
  deliverCustomRoomRow?.classList.toggle('hidden', deliverRoomSelect.value !== '__custom__');
  selectedReplaceIndex = 0;
  renderDeliverReplacePicker();
});
deliverModeSelect?.addEventListener('change', () => {
  renderDeliverReplacePicker();
});
deliverExistingGrid?.addEventListener('click', (e) => {
  const card = e.target.closest('[data-replace-idx]');
  if (!card) return;
  selectedReplaceIndex = Number(card.dataset.replaceIdx) || 0;
  renderDeliverReplacePicker();
});
document.getElementById('btnCloseDeliverModal')?.addEventListener('click', closeDeliverArchModal);
document.getElementById('btnCancelDeliverModal')?.addEventListener('click', closeDeliverArchModal);
deliverArchModal?.querySelector('.modal-backdrop')?.addEventListener('click', closeDeliverArchModal);
btnConfirmDeliverModal?.addEventListener('click', async () => {
  if (!deliverTargetNode) return;
  const targetProjectId = deliverProjectSelect.value;
  let floor = '1F';
  let roomName = '';
  if (deliverRoomSelect.value === '__custom__') {
    floor = deliverCustomFloor.value.trim() || '1F';
    roomName = deliverCustomRoom.value.trim();
  } else {
    const selOpt = deliverRoomSelect.selectedOptions[0];
    floor = selOpt?.dataset?.floor || '1F';
    roomName = selOpt?.dataset?.roomName || '';
  }
  if (!targetProjectId || !roomName) {
    toast('请填写或选择目标空间名称', 'warn');
    return;
  }

  btnConfirmDeliverModal.disabled = true;
  try {
    const payload = {
      projectId: state.projectId,
      nodeId: deliverTargetNode.id,
      imageUrl: deliverTargetNode.imageUrl || deliverTargetNode.annotatedImageUrl || '',
      imagePath: deliverTargetNode.imagePath || '',
      cloudUrl: deliverTargetNode.cloudUrl || '',
      targetProjectId,
      floor,
      roomName,
      label: deliverLabelInput.value.trim(),
      mode: deliverModeSelect.value,
      replaceIndex: selectedReplaceIndex,
    };
    const res = await api('/api/studio/deliver-render', { method: 'POST', body: JSON.stringify(payload) });
    deliverTargetNode.deliveredTo = {
      projectId: res.targetProjectId,
      projectName: res.displayName,
      floor: res.floor,
      roomName: res.roomName,
      roomKey: res.roomKey,
      label: payload.label,
      deliveredAt: new Date().toISOString(),
    };
    renderNodes();
    scheduleSave();
    toast(
      res.preservedCam
        ? `✅ 已更新《${res.displayName}》${res.floor} · ${res.roomName} 第 ${(res.replacedIndex ?? 0) + 1} 张效果图（已原样保留精准机位，白模配色将自动同步）`
        : `✅ 已添加到《${res.displayName}》${res.floor} · ${res.roomName}（打开交互方案将自动更新白模配色与校准视角）`,
      'success'
    );
    try {
      window.parent?.postMessage({ type: 'ss-pipeline-delivered', ...res }, '*');
    } catch {}
    closeDeliverArchModal();
  } catch (err) {
    toast(`同步失败：${err.message}`, 'warn');
  } finally {
    btnConfirmDeliverModal.disabled = false;
  }
});

boot();
