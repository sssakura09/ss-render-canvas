# SS Render Canvas · Muse ↔ Antigravity 协同开发指南

本仓库 `sssakura09/ss-render-canvas`（主分支 `main`）是 **SS 效果图无限画布** 的完整程序代码库，配套工程数据存放在 Google Drive `SS-Render-Canvas-Data/projects/`（本地通过软链 `data/projects` 挂载），主工作台与 3D 交互方案位于兄弟仓库 `sssakura09/antigravity-arch-workspace`。

---

## 1. Muse 与 Antigravity 分工

- **Muse 可以直接做的（吃 Muse 额度）**：
  - 修改画布前端 UI、节点卡片交互、快捷键、提示词面板、连线与红框批注界面（`public/index.html`、`public/app.js`、`public/styles.css`）；
  - 修改本地后端 API、节点管理、云端清理、与 SS STUDIO 的联动逻辑（`server.mjs`）；
  - 直接编辑 Google Drive `SS-Render-Canvas-Data/projects/<projectId>/canvas.json` 调整节点布局、批量润色提示词、清理不要的卡片（写入时务必保证 JSON 合法完整）。
- **回到 Mac 本地 App 执行的**：
  - 调用 **Antigravity 内置 Nano Banana / AI Studio 侧边浏览器** 或 **内置豆包 5.5** 实际生成渲染图。

---

## 2. 关键文件结构

- `server.mjs`：本地 Node 服务（默认 `http://127.0.0.1:43288`），提供画布 CRUD、图片存储与孤儿图清理（`POST /api/projects/:id/cleanup-images`）、SS STUDIO 3D 方案对接（`POST /api/studio/deliver-render`）。
- `public/index.html`、`public/app.js`、`public/styles.css`：纯原生 HTML/JS/CSS 无限画布前端，零构建步骤。
- `electron/main.cjs`：桌面壳入口（平时嵌入在 `SS AI STUDIO.app` 内运行）。
- `data/projects/`：已加入 `.gitignore`，统一通过 Google Drive `SS-Render-Canvas-Data/projects/` 同步，**切勿把 `data/projects/` 或图片提交进 Git**。

---

## 3. 同步方式

- Muse 修改代码后直接 `git pull --rebase origin main` 并推送到 `main`；
- 用户在 Mac 打开 `SS AI STUDIO.app` → **「SS · 老板」电脑** → 点击 **「🔄 与 Muse 全平台双向同步」** 即可同时拉取本仓库与 `antigravity-arch-workspace` 的全部更新，并在 Google Drive 自动清理画布中已删除的旧图。

## 4. 生成默认 4K（2026-12-31，Shuai：全景太糊）
- 画布手动生成默认 4K、记住上次选择；server 队列/Gemini 直连/豆包直连默认 4K（豆包最高 4K，400 降 2K；Gemini 8K→4K→2K 降档重试）。豆包网页接力无分辨率档位，界面已标注，要真 4K 用 Nano Banana。4K 更慢更耗额度，预计时长已按档位调整。合并勿改回 2K 默认。

## 5. 生成硬超时 + 档位上限 4K（2026-12-31，Shuai 餐厅全景卡 540s）
- 根因：接力任务靠外部 worker 回报 complete，无看门狗，worker 卡在 AI Studio 网页收尾就无限转；且档位被升到 8K。
- 档位上限 4K：入队/直连/前端选项一律钳 8K→4K，旧存 8K 回落 4K。勿加回 8K。
- server 看门狗每 15s 扫 running 接力任务：总上限 4K 420s/2K 300s/1K·豆包 240s，或 stage 180s 无心跳 → 自动降档重排（4K→2K→1K，最多 2 次）并 poke studio；仍卡标 failed，卡片显示原因+一键重试。直连 fetch 240s 硬超时。
- `POST /tasks/cancel` 手动取消卡住任务；运行卡有「取消任务」按钮。worker 须用 stage 接口报进展（心跳）。

## 6. AI Studio 网页接力（2026-12-31）
- 网页接力任务（channel=aistudio-web / stageLabel 含「AI Studio 网页」）看门狗只认总上限，超时同档重试不降档（会员不限量），失败注明卡住步名。
- finalize 校验成品实际像素（PNG/JPEG/WebP 头解析），未达档位标 resolutionWarning。

## 7. 放大默认 Muse（2026-12-31，Shuai 纠正）
- 所有放大入口默认 muse_upscale：节点「放大」按钮、批量栏默认选项、server 入队归一化（mode=upscale_4k 且无 manualEngine=banana 一律转 Muse）。Banana 4K 放大仅批量栏手动选。
- 已排队 pending 的旧 Banana 放大任务由看门狗自动迁移为 Muse（节点/连线同步改名），running 的不动。合并勿改回 Banana 默认。
