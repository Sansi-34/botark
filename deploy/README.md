# BotArk Linux 服务器部署与运维指南

> 本文档说明如何在无头 Linux 服务器上部署、登录、运维 BotArk，以及如何配合 MCP 调度接口对外提供单入口 Agent 调用能力。
> 上游 `qybaihe/botark` 自 **v0.22.1**（2026-12-19）起发布了 Linux **桌面版**安装包（`.deb` 与 `.AppImage`）；本目录（`deploy/`）是 **Sansi-34/botark** 补充的服务器部署与运维模板。

---

## 一、架构与现状说明（务必先看）

1. **当前可立即实现的形态：** 使用 `Xvfb`（虚拟显示）+ `Fluxbox` + `dbus-run-session` 在 Linux 服务器常驻运行 BotArk，通过 **SSH 端口转发 + noVNC** 完成首次账号登录，数据持久化到 `/data/botark`（或 `/var/lib/botark`）。
2. **统一调度接口现状：**
   - 项目已内置基于 MCP Streamable HTTP 的调度服务端（`src/main/mcp/dispatchServer.ts`），现已同步上游 `v0.29.0+`：提供 `list_agents`、`delegate_task`、`get_task_result`、`get_status`、房间检查与 `stop_run` 等工具，并支持多 Token 作用域隔离、按类别审批、审计日志、一键 Tailscale / Named Cloudflare Tunnel + Cloudflare Access JWT 校验与 `/healthz` 存活探针（含 `#213`、`#321` 已合入上游）。
   - **已在本 Fork 增强（REST API 兼容层）：** 在 `/mcp` 之外额外提供 `GET /api/agents`、`POST /api/tasks`、`GET /api/tasks/:task_id`，与 MCP 共用同一套 Bearer 鉴权、作用域、类别审批、审计日志、Cloudflare Access JWT 校验与中途撤销立即返回 `401`。
   - **已在本 Fork 增强（常驻网关模式环境变量）：** 支持 `BOTARK_DISPATCH_AUTOSTART=1`、`BOTARK_DISPATCH_PERSISTENT=1`（或 `BOTARK_DISPATCH_IDLE_TIMEOUT_MS`）、`BOTARK_DISPATCH_HOST`、`BOTARK_DISPATCH_PORT=18765`、`BOTARK_DISPATCH_TOKEN_SHA256=<64位哈希>`（仅在无头自启时生效，不干扰手动 UI 启动）。
   - **已在本 Fork 增强（多平台统一调度）：** 新增可插拔注册层 `src/main/mcp/dispatchProviders.ts`，目前统一接入 **Grok Bot**、**Hermes**、**Google Gemini (API)**、**ChatGPT Dot** 与 **Meta Muse** 五大平台（使用 `<platform>.<accountId>:<agentId>` 命名空间，保持原 Grok 目标 ID 100% 向后兼容；`list_agents` 会附带 `platform` 字段，单平台异常隔离且不暴露 API Key / Token）。
     - *说明：* ChatGPT Dot 基于其持久化 Calpico 房间收发消息（不是临时新会话）；Meta Muse 需先在桌面/noVNC 中打开并登录对应账号会话后才会出现在列表中（调度请求使用 `room-turn-*` 隔离前缀，不修改你的 1:1 选中会话）。
   - **后续可扩展：** 其余平台（Qwen、Today、Hark、Antigravity、Gemini Web、Cue、DS Bot、Orca）可按同一 `DispatchProvider` 接口逐个接入。
   - **说明：** REST API 与 5 平台统一注册层需使用基于本 Fork `main` 构建的安装包（`npm run dist:linux` 或 `linux-release.yml`）才会生效；若仅使用上游 `v0.25.0+` `.deb`，则内置 `#213`/`#231`/`#247`（常驻 + 审批 + Named Tunnel）但无 REST 层、无 5 平台扩展。
3. **合规与风控提示：**
   - 本仓库保留原项目 MIT 许可证（见根目录 `LICENSE`）。
   - 将消费级网页版 AI 账号放在机房服务器运行可能触发风控（验证码、异常登录或封禁），请优先评估官方 API 并遵守各平台服务条款。

---

## 二、方式 A：Docker Compose 部署（推荐）

> 说明：以下配置按 Ubuntu 24.04 + 上游已发布的 BotArk `.deb`（默认 `0.29.0`）编写，如需使用本 Fork 定制包（含 REST API 与 5 平台调度）请填写 `BOTARK_DEB_URL`。首次上线请在测试服务器验证后再投入长期使用。

### 1. 准备环境变量

```bash
cd deploy
cp .env.example .env
# 编辑 .env，设置一个强 VNC_PASSWORD（仅用于首次登录）
# 如需使用你自己 Fork 发布的定制版 .deb，可填写 BOTARK_DEB_URL
```

### 2. 构建并启动

```bash
docker compose up -d --build
docker compose logs -f
```

### 3. 通过 SSH 端口转发安全登录各平台账号

**切勿将 6080 / 5900 端口直接暴露到公网！** 在你本地电脑执行：

```bash
ssh -L 6080:127.0.0.1:6080 <你的用户名>@<服务器IP>
```

然后在本地浏览器打开 `http://127.0.0.1:6080/vnc.html`，输入 `.env` 中的 `VNC_PASSWORD`，在画面里的 BotArk 客户端完成各平台账号登录和 MCP 白名单配置。

### 4. 登录后加固

登录完成后，建议清空 `.env` 里的 `VNC_PASSWORD` 并重建容器以关闭 VNC/noVNC：

```bash
sed -i 's/^VNC_PASSWORD=.*/VNC_PASSWORD=/' .env
docker compose up -d
```

### 5. 常用运维命令

```bash
# 查看状态与日志
docker compose ps
docker compose logs --tail=100 botark

# 备份持久化数据卷（包含登录态与加密库，注意保密）
docker run --rm -v deploy_botark-data:/data -v "$(pwd)":/backup ubuntu:24.04 \
  tar czf /backup/botark-data-$(date +%F).tar.gz -C /data .

# 常驻调度网关存活检查（启用 BOTARK_DISPATCH_AUTOSTART=1 后）
curl -fsS http://127.0.0.1:18765/healthz

# REST API 调用示例（与 /mcp 共用同一 Bearer Token 和白名单，适合 n8n / Dify / 脚本）
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:18765/api/agents
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agent_id":"<id>","task":"汇总当前状态"}' \
  http://127.0.0.1:18765/api/tasks
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:18765/api/tasks/<task_id>

# 升级 BotArk 版本（修改 .env 中 BOTARK_VERSION 或 BOTARK_DEB_URL 后）
docker compose build --no-cache
docker compose up -d
```

### 6. 在你的 Fork 一键打包发布 Linux 定制版（`.deb` + `.AppImage`）

仓库已包含轻量工作流 [`.github/workflows/linux-release.yml`](../.github/workflows/linux-release.yml)（只打包 Linux，不跑 macOS/Windows，且不会与上游 `v*` 标签冲突）：

1. 在 GitHub 打开你的 Fork → **Actions**（首次需点击启用）→ 左侧选择 **Linux Build & Release** → **Run workflow**
2. `release_tag` 留空时仅输出 Actions Artifact（保留 14 天）；填写如 `linux-v0.22.1-custom.1` 时会自动在 **你的 Fork 仓库** 发布 Release 并附上 `.deb`、`.AppImage`、`latest-linux.yml` 和 `SHA256SUMS.txt`
3. 也可在本地打标签推送触发：`git tag linux-v0.22.1-custom.1 && git push fork linux-v0.22.1-custom.1`
4. 发布后，把 `.env` 中的 `BOTARK_DEB_URL` 指向你 Fork Release 的 `.deb` 链接即可让 `Dockerfile` 自动安装你的定制版（含常驻 MCP 网关模式与 `/healthz`）

---

## 三、方式 B：systemd 直接托管（非 Docker）

适合已经通过 `.deb` 或 `.AppImage` 直接安装到 Linux 服务器的环境：

1. 安装依赖（Ubuntu/Debian）：
   ```bash
   sudo apt-get update
   sudo apt-get install -y xvfb dbus-x11 libsecret-1-0
   ```
2. 创建专用用户与数据目录：
   ```bash
   sudo useradd -r -m -s /usr/sbin/nologin botark
   sudo mkdir -p /var/lib/botark /etc/botark
   sudo chown -R botark:botark /var/lib/botark
   ```
3. 确认可执行文件路径（`.deb` 通常位于 `/usr/bin/botark` 或 `/opt/BotArk/botark`）：
   ```bash
   which botark || ls -l /opt/BotArk/botark
   ```
4. 安装并启动服务（按需修改 `deploy/botark.service` 中的 `ExecStart` 路径）：
   ```bash
   sudo cp deploy/botark.service /etc/systemd/system/botark.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now botark
   sudo journalctl -u botark -f
   ```

> 如需使用 `.AppImage` 便携模式，可将 `.AppImage` 放在独立目录并在同目录放置 `BotArkData/` 或 `.botark-portable` 标记文件（已在 `Sansi-34/botark` 与上游 PR `#186` 中修复对 `APPIMAGE` 环境变量的识别）。

---

## 四、远程暴露统一调度接口（MCP）安全建议

1. **优先走私网（最推荐）：** 使用 **Tailscale** 或 **WireGuard** 将你的主控 Agent 所在机器与 Linux 服务器组入同一私网，不要直接把管理接口裸露到公网。
2. **公网反向代理：** 若确需公网访问，请在 `127.0.0.1` 前放置 Caddy/Nginx（强制 HTTPS + 强 Bearer Token + 限流 + 仅开放白名单智能体）；避免直接依赖无密码保护的临时隧道。
3. **无桌面钥匙串说明：** 服务器通常没有 GNOME Keyring / KWallet。`BOTARK_PASSWORD_STORE=basic` 仅做弱混淆、不等同于系统钥匙串加密，仅可在严格隔离的测试环境中使用；生产环境建议配置真实 Secret Service 或等待后续纯 Node.js Headless 网关模式。
