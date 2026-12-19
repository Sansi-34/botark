#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${BOTARK_DATA_DIR:-/data/botark}"
GEOM="${SCREEN_GEOMETRY:-1440x900x24}"
VNC_PORT="${VNC_PORT:-5900}"
NOVNC_PORT="${NOVNC_PORT:-6080}"
DISPLAY_NUM="${DISPLAY:-:99}"

export DISPLAY="$DISPLAY_NUM"
mkdir -p "$DATA_DIR" "$HOME/.vnc"

# 清理残留 X 锁文件（容器异常重启后可能残留）
LOCK_FILE="/tmp/.X${DISPLAY_NUM#:}-lock"
rm -f "$LOCK_FILE"

Xvfb "$DISPLAY_NUM" -screen 0 "$GEOM" -nolisten tcp &
XVFB_PID=$!

# 等待 X server 就绪
for _ in $(seq 1 30); do
  if [ -S "/tmp/.X11-unix/X${DISPLAY_NUM#:}" ]; then
    break
  fi
  sleep 0.2
done

fluxbox >/tmp/fluxbox.log 2>&1 &

# 仅在提供了 VNC_PASSWORD 时启用带密码的 VNC/noVNC（首次登录用）；
# 仍建议通过 SSH 端口转发访问，不要直接监听公网网卡。
if [ -n "${VNC_PASSWORD:-}" ]; then
  x11vnc -storepasswd "$VNC_PASSWORD" "$HOME/.vnc/passwd" >/dev/null
  x11vnc -display "$DISPLAY_NUM" -rfbauth "$HOME/.vnc/passwd" -localhost \
    -rfbport "$VNC_PORT" -forever -shared -bg -o /tmp/x11vnc.log
  websockify --web /usr/share/novnc/ "127.0.0.1:${NOVNC_PORT}" "127.0.0.1:${VNC_PORT}" >/tmp/novnc.log 2>&1 &
  echo "[botark-server] noVNC listening on container loopback 127.0.0.1:${NOVNC_PORT} (use SSH tunnel or compose port bind to host 127.0.0.1)."
else
  echo "[botark-server] VNC_PASSWORD is empty; VNC/noVNC disabled."
fi

# 优先使用 .deb 安装的 botark；找不到时尝试 /opt/BotArk/botark
BOTARK_BIN="$(command -v botark || true)"
if [ -z "$BOTARK_BIN" ] && [ -x /opt/BotArk/botark ]; then
  BOTARK_BIN=/opt/BotArk/botark
fi
if [ -z "$BOTARK_BIN" ]; then
  echo "[botark-server] ERROR: botark binary not found" >&2
  exit 1
fi

EXTRA_ARGS=()
# 容器内无 user-namespace 沙盒或无 GPU 时按需开启（可通过环境变量关闭）
if [ "${BOTARK_DISABLE_SANDBOX:-true}" = "true" ]; then
  EXTRA_ARGS+=(--no-sandbox)
fi
if [ "${BOTARK_DISABLE_GPU:-true}" = "true" ]; then
  EXTRA_ARGS+=(--disable-gpu)
fi
# 可选：显式指定 Electron safeStorage 后端（例如无桌面 keyring 时设为 basic）
if [ -n "${BOTARK_PASSWORD_STORE:-}" ]; then
  EXTRA_ARGS+=("--password-store=${BOTARK_PASSWORD_STORE}")
fi

# 收到停止信号时清理子进程
trap 'kill "$XVFB_PID" 2>/dev/null || true' TERM INT

exec dbus-run-session -- "$BOTARK_BIN" \
  --user-data-dir="$DATA_DIR" \
  "${EXTRA_ARGS[@]}"
