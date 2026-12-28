---
name: render-canvas
description: >-
  Local infinite canvas desktop studio (Electron + Node) for architectural/interior renderings:
  Model Screenshot + Atmosphere Reference Image (with fine-grained lighting/mood/material/weight
  controls) wired into Prompt & Model Hub -> Built-in persistent-login Doubao/Jimeng 5.5 side panel
  (auto-captures downloads straight onto canvas) OR zero-card Dual-Tier Nano Banana auto-rendering
  (Priority 1: Antigravity built-in image-generator; Priority 2: Automatic failover to AI Studio Web
  Playground side-browser auto-pilot with exact Model/Resolution/Ratio/Thinking controls). Use when
  the user asks to open their rendering canvas ("打开效果图画板" / "启动桌面画板"), process queued
  Banana tasks ("处理画布队列"), add features, or export renderings locally.
---

# SS Render Canvas 桌面版效果图画板 Skill（免绑卡双通道自动接力）

项目目录由 `~/.render-canvas-dir` 自动记录（默认 `~/.gemini/antigravity/scratch/render-canvas`，本地数据服务端口 `http://127.0.0.1:43288`）。

核心节点连线流：
`[模型截图] + [氛围参考图（光影/氛围/材质/软装勾选 + 强度%）] ──▶ [提示词 & 模型选择节点] ──▶ [效果图 v1/v2] ──▶ [红框局改 / 4K放大]`

---

## 1. 启动画板并开启「零聊天全自动监听」（推荐默认流程）

当用户说“打开效果图画板”时，同时做两件事：
1. 启动桌面版 App（设置 `IsDaemon: true`）：
```bash
cd "$(cat ~/.render-canvas-dir 2>/dev/null || echo ~/.gemini/antigravity/scratch/render-canvas)" && npm run desktop
```
2. 挂载事件驱动监听脚本（设置 `IsDaemon: false`、`WaitMsBeforeAsync: 500`）：
```bash
node ~/.gemini/config/skills/render-canvas/scripts/watch_next_task.mjs
```
该脚本通过本地 SSE（`?role=agent`）静默等待（零轮询、零 CPU 占用），用户在画布上改完提示词或画完红框点击「生成效果图」时，脚本立即退出并唤醒 Antigravity 自动出图回传，**用户全程只需在画布页面等待出图**；每次出图完成后请重新挂载一次 `watch_next_task.mjs` 保持无缝连贯。

---

## 2. 免绑卡双通道智能路由（Antigravity 内置优先 → 耗尽自动切换 AI Studio 网页接力）

当监听被唤醒或用户说“处理画布队列”时，按以下双通道顺序执行：

### Step 1：读取待处理任务 & 检查内置额度冷却状态
```bash
node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs list-pending [projectId]
```

检查返回结果中的：
- `quota.builtinAvailable`（`true` 表示内置额度可用；`false` 表示内置额度正处于冷却倒计时中，直接跳至 **Priority 2**，不浪费时间撞 429）。
- `bananaTasks` 数组，每个任务包含：
  - `id`、`mode`（`banana_render` | `upscale_4k` | `photo_enhance_4k` | `redbox_refine_4k`）
  - `modelId`（`gemini-nano-banana-3` | `gemini-nano-banana-2.1` | `gemini-3.1-flash-image` | `gemini-2.5-flash-image`）
  - `resolution`（`1K` | `2K` | `4K` | `8K`）、`aspectRatio`、`thinkingLevel`（`low` | `medium` | `high`）
  - `sourceImagePath`（当前底图）、`originModelImagePath`（自动线性溯源的最原始 3D/CAD 模型截图）、`referenceImagePath`（氛围参考图）、`annotatedImagePath` & `annotations`（红框批注）
  - `prompt` & `assembledPrompt`

> **重要并发防 503 策略**：当同一批次包含 2 张以上任务时，**严格逐张顺序接力执行**（每张完成并推回画布后再发起下一张）。

---

### Step 2A：Priority 1 — 优先使用 Antigravity 内置 `image-generator` 免费额度
若 `quota.builtinAvailable === true`：
1. 先标记任务开始：
   ```bash
   node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs start <projectId> <taskId> 22 "Antigravity 内置额度优先渲染中"
   ```
2. 调用 `invoke_subagent`（`TypeName: "image-generator"`），严格遵守以下生图铁律：
   - **线性溯源防幻觉铁律**：若 `originModelImagePath` 非空且不等于 `sourceImagePath`，**必须同时传入 `sourceImagePath`（上一版效果图）与 `originModelImagePath`（最原始模型截图）**，明确后者为结构与构件的唯一 Ground Truth，严禁保留或凭空添加与原模型矛盾的元素。
   - **双图参考控制**：若存在 `referenceImagePath`，严格按照 `referenceControls`（`lighting`/`atmosphere`/`material`/`furniture`/`strength`%）写明只借用光影氛围还是同步材质。
   - **红框局改**：若 `mode === "redbox_refine_4k"`，同时传入干净底图与 `annotatedImagePath`，严禁输出图中出现红框、箭头或编号。
3. **成功时**：直接跳到 **Step 3** 推回画布。
4. **若返回 `429 RESOURCE_EXHAUSTED`（额度用完）**：
   - 立刻记录冷却时间（按报错中的重置分钟数，默认 180 分钟）：
     ```bash
     node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs set-cooldown <minutes> "429 RESOURCE_EXHAUSTED"
     ```
   - **不要把卡片标为失败！** 直接无缝转入 **Step 2B（Priority 2）** 自动接力出图！

---

### Step 2B：Priority 2 — 自动切换「侧边 AI Studio 网页版」全自动接力出图（0 绑卡，吃 Google AI Pro 网页大额度）
当 `quota.builtinAvailable === false` 或 Step 2A 刚触发 429 时执行：

1. 先更新画布卡片实时阶段状态（让用户看到无缝自动接力，而不是报错）：
   ```bash
   node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs stage <projectId> <taskId> "内置额度冷却中 · 已自动切换 AI Studio 网页端 (${resolution})" 38
   ```
2. **准备待上传图片到浏览器沙盒**（绝对不要直接传宿主机路径给 browser）：
   - 将任务所需图片复制到 `<Artifact Directory Path>/browser_sandbox/uploads/` 下（使用单段干净文件名，例如 `source.png`、`origin_model.png`、`reference.png`、`annotated.png`）。
3. **调用或复用 Antigravity 内置 `browser` 子代理（外挂侧边浏览器全自动操作）**：
   - 若本会话尚未打开 AI Studio 浏览器子代理，调用 `invoke_subagent`（`TypeName: "browser"`, `Model: "flash"`, `Role: "AI Studio Auto Renderer"`）；
   - **若本会话已有一个登录好的 `AI Studio Auto Renderer` 浏览器子代理，直接用 `send_message` 复用同一个标签页，无需重复登录！**
   - 给 `browser` 子代理的明确操作步骤（**极速零弹窗实战配方**）：
     1. **直达模型页（不绕 `/images` 404）**：直接打开 `https://aistudio.google.com/prompts/new_chat?model=<modelId>`（默认 `https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3`）；若页面跳到 Google 登录页或人机验证，立即暂停并回报，由用户在侧边浏览器窗口亲自完成登录（仅需一次），然后 `send_message` 恢复。
     2. **铁律：绝对不要点 `No API key selected` / 绝对不要关联任何付费 API 密钥！** 底部工具栏显示带斜杠的钥匙图标（`key_off`）才是 Google AI Pro 网页端免费无限大额度的正常状态；关联付费密钥反而会把免费额度顶掉并切去扣费项目！
     3. 在右侧 **Run settings** 面板中，精确设置用户在画布上选的参数：
        - **Model**：已在 URL 中指定（或确认右侧为对应模型 `Nano Banana 3` / `2.1` / `2` / `Nano Banana`）；
        - **Resolution**：选择 `1K` / `2K` / `4K` / `8K`；
        - **Aspect ratio**：若非 `auto`，选择对应画幅比例；
        - **Thinking level**：按 `thinkingLevel` 选择 `Low` / `Medium` / `High`。
     4. 点击底部输入框左侧的上传按钮（`+`），使用 `setInputFiles` / `fileChooser.setFiles` 上传暂存在 `browser_sandbox/uploads/` 中的图片（按顺序：底图、如有原模型溯源图则一并上传、如有参考图/红框图则一并上传），**等待所有附件 token 加载完成**。
     5. 将完整的渲染提示词（含线性溯源指令与参考图约束）填入提示词输入框，点击 **Run**（若未触发则聚焦输入框按 `Meta+Enter`），等待新效果图渲染完成（2K + High 思考通常需 20~90 秒）。
     6. **临时 429 自动防抖重试铁律**：AI Studio 网页端遇到短暂每分钟并发限流（RPM）时经常会误弹通用提示（`user has exceeded quota` / `limit for the day`），**切勿直接放弃或标失败！** 静默等待 **30~45 秒** 后直接重试点击 **Run**（最多重试 3 次），连续多张出图之间间隔 10~15 秒即可稳稳持续白嫖。
     7. **严禁点网页 Download 按钮（会卡下载权限弹窗）！** 改为：设视口为 `1920x1200`，点击生成图打开全屏 Lightbox，对 Lightbox 内的生成 `<img>` 元素直接执行 **`locator.screenshot()` 高清无边框元素直采**，返回该截图绝对路径（核对 `BROWSER_HOST_FACTS`），全程零弹窗、0.2 秒取图！
   - 严禁绕过登录或验证码；遇登录/验证时通知用户在侧边窗口点一下即可继续。

---

### Step 3：实时推送回画布并重新挂载监听
拿到成品图本地路径后，立刻推回画布触发**由模糊到清晰显影动画 + 计时显示**：
```bash
node ~/.gemini/config/skills/render-canvas/scripts/canvas_cli.mjs complete <projectId> <taskId> <generatedImagePath> "<卡片标题>" --provider "<Antigravity 内置 · Nano Banana | AI Studio 网页端 · Nano Banana 3 (2K)>"
```
所有待处理任务完成后，立刻重新启动后台监听 `watch_next_task.mjs`（`WaitMsBeforeAsync: 500`），等待用户下一次点击。

---

## 3. 内置豆包 / 即梦 5.5 桌面分屏说明
- 在 Electron 桌面版中，用户点右上角 **「豆包 5.5」** 即可同屏滑出内置豆包 / 即梦 5.5 面板（持久化分区 `persist:doubao`，登录一次永久生效）。
- 画布点击豆包 5.5 生成时自动传图传词，出图后零本地落盘云端自动同步回画布并连线。
