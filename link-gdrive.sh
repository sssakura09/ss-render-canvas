#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
ACCOUNT="${1:-shuaisun97arch@gmail.com}"
CLOUD_ROOT="$HOME/Library/CloudStorage/GoogleDrive-$ACCOUNT"

if [ ! -d "$CLOUD_ROOT" ]; then
  echo "❌ 未找到 Google Drive 目录：$CLOUD_ROOT"
  echo "请确认本机已安装并登录 Google Drive ($ACCOUNT)，或传入邮箱：./link-gdrive.sh your@gmail.com"
  exit 1
fi

DRIVE_DIR=""
for candidate in "我的云端硬盘" "My Drive" "Il mio Drive"; do
  if [ -d "$CLOUD_ROOT/$candidate" ]; then
    DRIVE_DIR="$CLOUD_ROOT/$candidate"
    break
  fi
done

if [ -z "$DRIVE_DIR" ]; then
  echo "❌ 在 $CLOUD_ROOT 下未找到 My Drive / 我的云端硬盘"
  exit 1
fi

TARGET="$DRIVE_DIR/SS-Render-Canvas-Data/projects"
mkdir -p "$TARGET"
mkdir -p "$REPO_DIR/data"

LOCAL_PROJECTS="$REPO_DIR/data/projects"
if [ -L "$LOCAL_PROJECTS" ]; then
  rm -f "$LOCAL_PROJECTS"
elif [ -d "$LOCAL_PROJECTS" ]; then
  # Merge any local-only files into Google Drive before replacing with symlink
  cp -Rn "$LOCAL_PROJECTS/"* "$TARGET/" 2>/dev/null || true
  mv "$LOCAL_PROJECTS" "$REPO_DIR/data/projects.backup.$(date +%Y%m%d_%H%M%S)"
fi

ln -s "$TARGET" "$LOCAL_PROJECTS"
echo "✅ 已将画布数据目录关联至 Google Drive："
echo "   $LOCAL_PROJECTS -> $TARGET"
