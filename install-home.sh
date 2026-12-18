#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_DEST="$HOME/.gemini/config/skills/render-canvas"

echo "🚀 正在安装 SS Render Canvas 到当前电脑..."
echo "📁 仓库目录: $REPO_DIR"

# 1. 记录当前电脑上的仓库路径，供全局 Skill 脚本自动定位
echo "$REPO_DIR" > "$HOME/.render-canvas-dir"

# 2. 安装 Electron 等依赖
cd "$REPO_DIR"
npm install

# 3. 安装全局 Antigravity Skill
mkdir -p "$SKILL_DEST/scripts"
cp -f "$REPO_DIR/skill/render-canvas/SKILL.md" "$SKILL_DEST/SKILL.md"
cp -f "$REPO_DIR/skill/render-canvas/scripts/canvas_cli.mjs" "$SKILL_DEST/scripts/canvas_cli.mjs"
cp -f "$REPO_DIR/skill/render-canvas/scripts/watch_next_task.mjs" "$SKILL_DEST/scripts/watch_next_task.mjs"
chmod +x "$SKILL_DEST/scripts/canvas_cli.mjs" "$SKILL_DEST/scripts/watch_next_task.mjs"

echo ""
echo "✅ 安装完成！Skill 已同步到: $SKILL_DEST"
echo "👉 之后直接在 Antigravity 里说「打开效果图画板」，或运行 npm run desktop 即可使用！"
