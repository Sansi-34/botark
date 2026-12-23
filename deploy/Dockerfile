# BotArk Linux 服务器运行镜像（Xvfb + Fluxbox + x11vnc + noVNC + BotArk）
# 用于在无头 Linux 服务器上运行 BotArk，并通过 SSH 端口转发安全地访问 noVNC 完成首次账号登录。
# 生产环境请勿将 6080/5900 端口直接暴露到公网。

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DISPLAY=:99 \
    BOTARK_VERSION=0.25.0 \
    BOTARK_DATA_DIR=/data/botark \
    NOVNC_PORT=6080 \
    VNC_PORT=5900 \
    SCREEN_GEOMETRY=1440x900x24

ARG BOTARK_DEB_URL=""

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    dbus-x11 \
    fluxbox \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    libasound2t64 \
    libatk-bridge2.0-0t64 \
    libatk1.0-0t64 \
    libc6 \
    libcups2t64 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libglib2.0-0t64 \
    libgtk-3-0t64 \
    libnotify4 \
    libnspr4 \
    libnss3 \
    libsecret-1-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    libxss1 \
    libxtst6 \
    novnc \
    procps \
    python3-websockify \
    x11vnc \
    xdg-utils \
    xvfb \
  && rm -rf /var/lib/apt/lists/*

# 默认从上游 Release 下载对应版本 .deb；也可通过 build-arg BOTARK_DEB_URL 改为你 Fork Release 的地址
RUN set -eux; \
    DEB_URL="${BOTARK_DEB_URL:-https://github.com/qybaihe/botark/releases/download/v${BOTARK_VERSION}/BotArk-${BOTARK_VERSION}-linux-amd64.deb}"; \
    curl -fsSL "$DEB_URL" -o /tmp/botark.deb; \
    apt-get update && apt-get install -y --no-install-recommends /tmp/botark.deb; \
    rm -f /tmp/botark.deb && rm -rf /var/lib/apt/lists/*

# 可选：安装 cloudflared（如需临时 HTTPS 隧道暴露 MCP；私网推荐优先用 Tailscale/WireGuard）
ARG INSTALL_CLOUDFLARED=false
RUN if [ "$INSTALL_CLOUDFLARED" = "true" ]; then \
      curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb -o /tmp/cloudflared.deb \
      && apt-get update && apt-get install -y --no-install-recommends /tmp/cloudflared.deb \
      && rm -f /tmp/cloudflared.deb && rm -rf /var/lib/apt/lists/*; \
    fi

# 非 root 运行用户
RUN useradd -m -s /bin/bash botark \
    && mkdir -p /data/botark /home/botark/.vnc \
    && chown -R botark:botark /data /home/botark

COPY entrypoint.sh /usr/local/bin/botark-entrypoint.sh
RUN chmod +x /usr/local/bin/botark-entrypoint.sh

VOLUME ["/data/botark"]
EXPOSE 6080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD sh -c 'if [ "${BOTARK_DISPATCH_AUTOSTART:-0}" = "1" ]; then curl -fsS "http://127.0.0.1:${BOTARK_DISPATCH_PORT:-18765}/healthz" >/dev/null; else pgrep -f "[B]otArk|[b]otark" >/dev/null && pgrep -f "[X]vfb" >/dev/null; fi'

USER botark
WORKDIR /home/botark
ENTRYPOINT ["/usr/local/bin/botark-entrypoint.sh"]
