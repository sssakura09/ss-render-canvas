#!/usr/bin/env node
/**
 * SS Render Canvas CLI Bridge (Portable across any Mac/computer!)
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function resolveAppDir() {
  if (process.env.RENDER_CANVAS_DIR && fs.existsSync(process.env.RENDER_CANVAS_DIR)) {
    return process.env.RENDER_CANVAS_DIR;
  }
  const ptrFile = path.join(os.homedir(), '.render-canvas-dir');
  if (fs.existsSync(ptrFile)) {
    const p = fs.readFileSync(ptrFile, 'utf-8').trim();
    if (p && fs.existsSync(p)) return p;
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'render-canvas');
}

const APP_DIR = resolveAppDir();
const DATA_DIR = path.join(APP_DIR, 'data');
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

async function listPending(projectIdArg) {
  const projectId = await getActiveProjectId(projectIdArg);
  const tasksPath = path.join(DATA_DIR, 'projects', projectId, 'tasks.json');
  const data = JSON.parse(await fsp.readFile(tasksPath, 'utf-8'));
  const pending = (data.tasks || []).filter((t) => t.status === 'pending' || t.status === 'running');
  console.log(
    JSON.stringify(
      {
        projectId,
        appDir: APP_DIR,
        pendingCount: pending.length,
        bananaTasks: pending.filter((t) => t.engine !== 'doubao55'),
        doubaoTasks: pending.filter((t) => t.engine === 'doubao55'),
      },
      null,
      2
    )
  );
}

async function startTask(projectId, taskId, estimatedSec = 24) {
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId, estimatedSec: Number(estimatedSec) }),
  });
  console.log(await res.text());
}

async function completeTask(projectId, taskId, imagePath, title) {
  const absImg = path.resolve(imagePath);
  const res = await fetch(`${SERVER_URL}/api/projects/${projectId}/tasks/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      taskId,
      imagePath: absImg,
      title: title || undefined,
      providerLabel: 'Antigravity · Nano Banana',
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
  await startTask(args[0], args[1], args[2]);
} else if (cmd === 'complete') {
  if (args.length < 3) {
    console.error('Usage: node canvas_cli.mjs complete <projectId> <taskId> <imagePath> [title]');
    process.exit(1);
  }
  await completeTask(args[0], args[1], args[2], args[3]);
} else if (cmd === 'fail') {
  await failTask(args[0], args[1], args.slice(2).join(' ') || 'Unknown error');
} else {
  console.log('Commands: list-pending | start | complete | fail');
}
