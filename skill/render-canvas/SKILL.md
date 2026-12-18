---
name: render-canvas
description: >-
  SS Render Canvas local infinite canvas desktop studio (Electron + Node) for architectural and
  interior design renderings: multi-model batch fan-in + atmosphere reference image (lighting,
  mood, material, weight controls) + linear upstream root-model lineage backtracing -> built-in
  Doubao/Jimeng 5.5 cloud auto-sync panel OR zero-chat sequential Nano Banana 3 / 4K rendering &
  red-box local refinement via Antigravity's built-in image-generator. Use when the user asks to
  open their rendering canvas ("打开效果图画板" / "打开 SS Render Canvas"), process queued Banana
  tasks ("处理画布队列"), add features, or export renderings locally.
---

# SS Render Canvas 桌面版效果图画板 Skill

应用路径自动读取 `~/.render-canvas-dir`（默认 `~/.gemini/antigravity/scratch/render-canvas`），本地数据服务端口 `http://127.0.0.1:43288`。

---

## 1. 启动画板并开启「零聊天全自动监听」（默认流程）

当用户说“打开效果图画板”时，同时执行两件事：
1. 启动桌面版 App（`IsDaemon: true`）：
```bash
APP_DIR=$(cat ~/.render-canvas-dir 2>/dev/null || echo "$HOME/.gemini/antigravity/scratch/render-canvas")
cd "$APP_DIR" && npm run desktop
```
2. 挂载事件驱动监听脚本（`IsDaemon: false`，`WaitMsBeforeAsync: 500`）：
```bash
node ~/.gemini/config/skills/render-canvas/scripts/watch_next_task.mjs
```
该脚本通过本地 SSE（`?role=agent`）静默等待，用户在画布里点生成/改词/画红框时自动唤醒 Antigravity 接单出图；每次跑完一批后请重新挂载 `watch_next_task.mjs`。

---

## 2. 处理 Banana 3 / 4K / 红框精修队列（顺序防 503 + 线性溯源）

### Step 1：读取待处理任务
```bash
node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs list-pending [projectId]
```
关键字段：
- `sourceImagePath`：当前底图（首次为模型图；迭代/局改为上一版效果图）
- `originModelImagePath`：**自动线性溯源出的最原始 3D/CAD 模型截图**（如非空且不等于 `sourceImagePath`，必须同时传入作 Ground Truth 核对真实结构与构件！）
- `referenceImagePath` & `referenceControls`：氛围参考图及参与维度 `{ lighting, atmosphere, material, furniture, strength }`
- `annotatedImagePath` & `annotations`：红框定位图与标注修改清单

### Step 2：严格顺序接力渲染（严防 503 并发报错）
- 多张任务时**逐张顺序接力**：每次只调用一个 `image-generator`，完成后推回画布再启动下一张。
- 每张开始前先执行：
```bash
node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs start <projectId> <taskId> 24
```
- **线性迭代与防幻觉铁律**：若存在 `originModelImagePath`，必须同时传入 `sourceImagePath`（保留已确认光影氛围）和 `originModelImagePath`（核对原始模型真实结构，消除幻觉多余元素）。
- **参考图边界铁律**：严格按 `referenceControls` 控制是否提取光影、氛围、材质、软装及强度百分比。
- **红框局改铁律**：同时传入干净底图与红框定位图，**输出图绝不能出现红框或数字编号**。

### Step 3：实时推送显影回画布
```bash
node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs complete <projectId> <taskId> <generatedImagePath> "<卡片标题>"
```
失败时调用 `fail` 子命令。全部完成后重新挂载 `watch_next_task.mjs`。
