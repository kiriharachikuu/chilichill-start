#!/usr/bin/env bash
# ============================================================
# ChiliChill Spaceport 自动更新守护脚本
# 检测 GitHub 新提交 → 自动调用 deploy-update.sh 增量部署
#
# 用法（Linux 服务器上，二选一）：
#   A. 计划任务（推荐，宝塔「计划任务 → Shell 脚本」每 1 分钟执行）：
#        /www/wwwroot/chilichill/scripts/deploy-watch.sh
#      或 crontab -e 添加：
#        * * * * * /www/wwwroot/chilichill/scripts/deploy-watch.sh
#   B. 常驻进程（pm2 守护，默认每 60 秒检测一次）：
#        pm2 start scripts/deploy-watch.sh --name spaceport-watch -- --loop 60
#        pm2 save
#
# 参数：
#   --loop [秒]     常驻循环模式，间隔默认 60 秒
#   --force         忽略「失败版本跳过」记录，强制检测并部署
#   /path/to/app    指定项目目录（默认按脚本位置推断）
#
# 行为说明：
#   - git ls-remote 轻量探测（不做完整 fetch），无新提交时立即退出
#   - 与 .deploy-state（上次成功发布）比对；上次中途失败的发布会自动续跑
#   - 某版本部署失败后记录 .deploy-watch-failed 并跳过该版本，
#     等新提交或手动执行 ./scripts/deploy-update.sh 修复，避免每分钟重复报错
#   - flock 防止并发执行（构建耗时超过轮询间隔时不会叠加）
#   - 部署输出写入 logs/deploy-watch.log（超 5MB 自动截断保留末尾）
#
# 首次安装请使用 scripts/deploy-init.sh；手动更新用 scripts/deploy-update.sh
# ============================================================
set -euo pipefail

BRANCH="main"
INTERVAL=60
LOOP=false
FORCE=false
APP_DIR=""

for arg in "$@"; do
  case "$arg" in
    --loop) LOOP=true ;;
    --loop=*) LOOP=true; INTERVAL="${arg#*=}" ;;
    --force) FORCE=true ;;
    *)
      if [ "$LOOP" = true ] && printf '%s' "$arg" | grep -Eq '^[0-9]+$'; then
        INTERVAL="$arg"        # --loop 60 的间隔参数
      else
        APP_DIR="$arg"
      fi
      ;;
  esac
done

if [ -z "$APP_DIR" ]; then
  APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fi
cd "$APP_DIR"

# cron 环境 PATH 极简，找不到 node/npm/pm2；加载系统 profile 补齐
# （宝塔 Node 版本管理器切换的命令行版本通常写在 /etc/profile）
set +u
# shellcheck disable=SC1091
[ -f /etc/profile ] && . /etc/profile >/dev/null 2>&1
[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc" >/dev/null 2>&1
set -u
export PATH="$PATH:/usr/local/bin"

STATE_FILE="$APP_DIR/.deploy-state"
FAILED_FILE="$APP_DIR/.deploy-watch-failed"
LOCK_FILE="$APP_DIR/.deploy-watch.lock"
LOG_DIR="$APP_DIR/logs"
LOG_FILE="$LOG_DIR/deploy-watch.log"
mkdir -p "$LOG_DIR"

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$1" >> "$LOG_FILE"; }

# 日志超过 5MB 时保留末尾 500 行，防止无限增长
rotate_log() {
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE")" -gt 5242880 ]; then
    tail -n 500 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
  fi
}

check_once() {
  rotate_log

  # 轻量探测远端分支头，不产生完整 fetch 流量
  local remote_sha
  remote_sha="$(git ls-remote origin "refs/heads/$BRANCH" 2>/dev/null | awk '{print $1}')" || remote_sha=""
  if [ -z "$remote_sha" ]; then
    log "⚠ 无法访问远端仓库（网络/权限问题），本轮跳过"
    return 0
  fi

  local last_ok failed
  last_ok="$(cat "$STATE_FILE" 2>/dev/null || true)"
  failed="$(cat "$FAILED_FILE" 2>/dev/null || true)"

  if [ "$remote_sha" = "$last_ok" ]; then
    rm -f "$FAILED_FILE"   # 远端即已发布版本，清掉历史失败记录
    return 0
  fi

  if [ "$FORCE" = false ] && [ "$remote_sha" = "$failed" ]; then
    return 0   # 该版本已失败过，静默跳过（等新提交或手动修复）
  fi

  log "检测到新提交 ${remote_sha:0:7}（上次成功发布 ${last_ok:0:7}），开始自动部署…"
  echo "检测到新提交 ${remote_sha:0:7}，开始自动部署（日志: $LOG_FILE）"

  if bash "$APP_DIR/scripts/deploy-update.sh" "$APP_DIR" >> "$LOG_FILE" 2>&1; then
    rm -f "$FAILED_FILE"
    log "✔ 自动部署完成（$(git rev-parse --short HEAD)）"
    echo "✔ 自动部署完成（$(git rev-parse --short HEAD)）"
  else
    printf '%s\n' "$remote_sha" > "$FAILED_FILE"
    log "✘ 自动部署失败，已记录失败版本 ${remote_sha:0:7}；修复后手动执行 ./scripts/deploy-update.sh 或加 --force 重试"
    echo "✘ 自动部署失败，详见 $LOG_FILE"
    return 1
  fi
}

# flock 独占：上一轮部署还在跑时本轮直接退出
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  exit 0
fi

if [ "$LOOP" = true ]; then
  echo "自动更新守护已启动（分支 $BRANCH，每 ${INTERVAL}s 检测，日志: $LOG_FILE）"
  log "守护启动（每 ${INTERVAL}s 检测）"
  while true; do
    check_once || true
    sleep "$INTERVAL"
  done
else
  check_once
fi