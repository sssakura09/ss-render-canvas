#!/usr/bin/env node
/**
 * Event-driven zero-polling watcher for Antigravity Auto-Worker (Portable across any computer!)
 */
import http from 'node:http';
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
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 43288);

async function getPendingBananaTasks() {
  try {
    const cfg = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'config.json'), 'utf-8'));
    const projectId = cfg.activeProjectId || 'default-studio';
    const tasksPath = path.join(DATA_DIR, 'projects', projectId, 'tasks.json');
    const data = JSON.parse(await fsp.readFile(tasksPath, 'utf-8'));
    const pending = (data.tasks || []).filter((t) => t.status === 'pending' && t.engine !== 'doubao55');
    return { projectId, appDir: APP_DIR, tasks: pending };
  } catch {
    return { projectId: 'default-studio', appDir: APP_DIR, tasks: [] };
  }
}

const initial = await getPendingBananaTasks();
if (initial.tasks.length > 0) {
  console.log(JSON.stringify(initial, null, 2));
  process.exit(0);
}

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
