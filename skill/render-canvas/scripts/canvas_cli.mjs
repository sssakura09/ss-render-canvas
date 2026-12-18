#!/usr/bin/env node
/**
 * RenderCanvas CLI Bridge for Antigravity Skill
 * Commands:
 *   node canvas_cli.mjs list-pending [projectId]
 *   node canvas_cli.mjs start <projectId> <taskId> [estimatedSec] [stageLabel]
 *   node canvas_cli.mjs stage <projectId> <taskId> <stageLabel> [estimatedSec]
 *   node canvas_cli.mjs complete <projectId> <taskId> <imagePath> [title] [--provider "Label"]
 *   node canvas_cli.mjs fail <projectId> <taskId> <errorMessage>
 *   node canvas_cli.mjs quota-status
 *   node canvas_cli.mjs set-cooldown <minutes> [reason]
 *   node canvas_cli.mjs clear-cooldown
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function resolveAppDir() {
  if (process.env.RENDER_CANVAS_DIR) return process.env.RENDER_CANVAS_DIR;
  try {
    const saved = fs.readFileSync(path.join(os.homedir(), '.render-canvas-dir'), 'utf-8').trim();
    if (saved && fs.existsSync(saved)) return saved;
  } catch {}
  return path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'render-canvas');
}

const APP_DIR = resolveAppDir();
const DATA_DIR = path.join(APP_DIR, 'data');
const QUOTA_PATH = path.join(DATA_DIR, 'quota_state.json');
const SERVER_URL = process.env.RENDER_CANVAS_URL || 'http://127.0.0.1:43288';

async function getActiveProjectId(argId) {
  if (argId) return argId;
  try {
    const cfg = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'config.json'), 'utf-8'));
    return cfg.activeProjectId || 'default-studio';
  } catch {
    return 'default-studio';
  }
}

async function readQuotaState() {
  try {
    const raw = JSON.parse(await fsp.readFile(QUOTA_PATH, 'utf-8'));
    const now = Date.now();
    const resetMs = raw.builtinCooldownUntil ? Date.parse(raw.builtinCooldownUntil) : 0;
    const inCooldown = Boolean(resetMs && resetMs > now);
    const remainingMin = inCooldown ? Math.ceil((resetMs - now) / 60000) : 0;
    return {
      builtinAvailable: !inCooldown,
      inCooldown,
      builtinCooldownUntil: inCooldown ? raw.builtinCooldownUntil : null,
      remainingMin,
      reason: inCooldown ? raw.reason || '429 RESOURCE_EXHAUSTED' : null,
    };
  } catch {
    return { builtinAvailable: true, inCooldown: false, builtinCooldownUntil: null, remainingMin: 0, reason: null };
  }
}

async function listPending(projectIdArg) {
  const projectId = await getActiveProjectId(projectIdArg);
  const tasksPath = path.join(DATA_DIR, 'projects', projectId, 'tasks.json');
  const data = JSON.parse(await fsp.readFile(tasksPath, 'utf-8'));
  const pending = (data.tasks || []).filter((t) => t.status === 'pending' || t.status === 'running');
  const quota = await readQuotaState();
  console.log(
    JSON.stringify(
      {
        projectId,
        quota,
        pendingCount: pending.length,
        bananaTasks: pending.filter((t) => t.engine !== 'doubao55'),
        doubaoTasks: pending.filter((t) => t.engine === 'doubao55'),
      },
      null,
      2
    )
  );
}

async function startTask(projectId, taskId, estimatedSec = 22, stageLabel = '') {
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      taskId,
      estimatedSec: Number(estimatedSec) || 22,
      stageLabel: stageLabel || undefined,
    }),
  });
  console.log(await res.text());
}

async function stageTask(projectId, taskId, stageLabel, estimatedSec) {
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/stage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      taskId,
      stageLabel,
      estimatedSec: estimatedSec ? Number(estimatedSec) : undefined,
    }),
  });
  console.log(await res.text());
}

async function completeTask(projectId, taskId, imagePath, restArgs) {
  let title = '';
  let providerLabel = 'Antigravity · Nano Banana';
  for (let i = 0; i < restArgs.length; i++) {
    if (restArgs[i] === '--provider' && restArgs[i + 1]) {
      providerLabel = restArgs[++i];
    } else if (!title) {
      title = restArgs[i];
    }
  }
  const absImg = path.resolve(imagePath);
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      taskId,
      imagePath: absImg,
      title: title || undefined,
      providerLabel,
    }),
  });
  const out = await res.json();
  if (!res.ok) {
    console.error('Failed to complete task:', out);
    process.exit(1);
  }
  console.log(JSON.stringify(out, null, 2));
}

async function failTask(projectId, taskId, errorMsg) {
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId, error: errorMsg }),
  });
  console.log(await res.text());
}

const [, , cmd, ...args] = process.argv;
if (cmd === 'list-pending') {
  await listPending(args[0]);
} else if (cmd === 'start') {
  await startTask(args[0], args[1], args[2], args.slice(3).join(' '));
} else if (cmd === 'stage') {
  await stageTask(args[0], args[1], args[2], args[3]);
} else if (cmd === 'complete') {
  if (args.length < 3) {
    console.error('Usage: node canvas_cli.mjs complete <projectId> <taskId> <imagePath> [title] [--provider "Label"]');
    process.exit(1);
  }
  await completeTask(args[0], args[1], args[2], args.slice(3));
} else if (cmd === 'fail') {
  await failTask(args[0], args[1], args.slice(2).join(' ') || 'Unknown error');
} else if (cmd === 'quota-status') {
  console.log(JSON.stringify(await readQuotaState(), null, 2));
} else if (cmd === 'set-cooldown') {
  const mins = Math.max(1, Number(args[0]) || 180);
  const reason = args.slice(1).join(' ') || '429 RESOURCE_EXHAUSTED';
  const until = new Date(Date.now() + mins * 60000).toISOString();
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(QUOTA_PATH, JSON.stringify({ builtinCooldownUntil: until, reason, updatedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify(await readQuotaState(), null, 2));
} else if (cmd === 'clear-cooldown') {
  await fsp.rm(QUOTA_PATH, { force: true });
  console.log(JSON.stringify(await readQuotaState(), null, 2));
} else {
  console.log('Commands: list-pending | start | stage | complete | fail | quota-status | set-cooldown | clear-cooldown');
}
