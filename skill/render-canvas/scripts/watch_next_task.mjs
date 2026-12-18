#!/usr/bin/env node
/**
 * Event-driven zero-polling watcher for Antigravity Auto-Worker.
 * Connects to RenderCanvas SSE (?role=agent) so the UI shows "全自动直出已就绪".
 * The instant any pending Banana task exists or arrives, prints the tasks JSON and exits 0
 * so Antigravity wakes up automatically and generates the rendering without the user typing in chat!
 */
import http from 'node:http';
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
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 43288);

async function getPendingBananaTasks() {
  try {
    const cfg = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'config.json'), 'utf-8'));
    const projectId = cfg.activeProjectId || 'default-studio';
    const tasksPath = path.join(DATA_DIR, 'projects', projectId, 'tasks.json');
    const data = JSON.parse(await fsp.readFile(tasksPath, 'utf-8'));
    const pending = (data.tasks || []).filter((t) => t.status === 'pending' && t.engine !== 'doubao55');
    return { projectId, tasks: pending };
  } catch {
    return { projectId: 'default-studio', tasks: [] };
  }
}

// 1) Check immediately if tasks are already waiting
const initial = await getPendingBananaTasks();
if (initial.tasks.length > 0) {
  console.log(JSON.stringify(initial, null, 2));
  process.exit(0);
}

// 2) Otherwise attach quietly to SSE as role=agent and exit immediately on the first pending Banana task
const req = http.get(
  {
    hostname: HOST,
    port: PORT,
    path: '/api/events?role=agent',
    headers: { Accept: 'text/event-stream' },
  },
  (res) => {
    let buffer = '';
    res.setEncoding('utf8');
    res.on('data', async (chunk) => {
      buffer += chunk;
      if (buffer.includes('event: tasks_updated')) {
        buffer = '';
        const check = await getPendingBananaTasks();
        if (check.tasks.length > 0) {
          console.log(JSON.stringify(check, null, 2));
          req.destroy();
          process.exit(0);
        }
      }
      if (buffer.length > 16384) buffer = buffer.slice(-2048);
    });
  }
);

req.on('error', (err) => {
  console.error('Watch error:', err.message);
  process.exit(1);
});
