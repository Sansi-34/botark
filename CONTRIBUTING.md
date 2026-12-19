# Contributing to This Fork (Sansi-34/botark)

This repository is a customized fork of [BotArk](https://github.com/qybaihe/botark) (MIT licensed), maintained under **Sansi-34/botark**. Whether you're fixing a UI bug, improving Linux desktop support, stabilizing platform login/streaming, or adding a new agent platform, contributions are welcome.

---

## Quick Local Setup

1. **Prerequisites**: Node.js `22.19+` (Node `24` recommended — matches [`.nvmrc`](.nvmrc) and CI).
2. **Clone this fork, install & start hot reload**:

```bash
git clone https://github.com/Sansi-34/botark.git
cd botark
git remote add upstream https://github.com/qybaihe/botark.git
npm ci
npm run dev
```

3. **Before pushing changes or opening a Pull Request**, make sure checks pass locally:

```bash
npm run typecheck
npm test
npm run test:e2e
npm run build
```

4. **Additional build & packaging scripts**:

```bash
npm run build:site  # Build the showcase website in site/
npm run dist:linux  # Package Linux AppImage + deb
npm run dist:win    # Package Windows installers
npm run dist:mac    # Package macOS dmg + zip
```

---

## Architecture at a Glance

| Directory | Responsibility |
| :--- | :--- |
| `src/adapters/` | Renderer-side `PlatformAdapter` implementations (`antigravity`, `cue`, `dot`, `dsbot`, `gemini`, `gemini-web`, `grokbot`, `hark`, `hermes`, `meta-muse`, `orca`) and platform catalog |
| `src/main/` | Electron main process: session partitions, login windows, protocol clients, proxy routing, Keychain storage, MCP, mobile sync, and updater |
| `src/preload/` | Minimal, strictly typed `window.electron` bridge (`contextIsolation: true`, `sandbox: true`) |
| `src/shared/` | Shared IPC channel contracts, TypeScript types, and `ja`/`es`/`ko` localization dictionaries |
| `src/renderer/` | React 19 + Tailwind CSS v4 + Zustand UI (Sidebar, ChatArea, Right-Side Workbench, Settings, Onboarding Guide) |
| `tests/e2e/` | End-to-end integration tests run via `npm run test:e2e` |
| `site/` | Static showcase website source built via `npm run build:site` |
| `docs/` | Multi-language READMEs and wire-protocol reference docs for each platform |

---

## Adding or Extending a Platform

1. **Keep secrets in Main**: Never expose raw OAuth access/refresh tokens to the renderer process or commit any real tokens, cookies, or user identifiers in tests or sample JSON files.
2. **Honor Account Isolation & Proxy Routing**: Route HTTP/WebSocket traffic through `proxyFetch` / `proxyWsAgent` (`src/main/proxyTransport.ts`) and partition sessions via `applyProxyToPartition` (`src/main/muse/accountProxy.ts`).
3. **Tailor the Right-Side Workbench**: Register only real, working tabs and panels in `src/renderer/src/components/info/platformInspector.ts` and `InfoPanel.tsx` — avoid placeholder buttons.
4. **Add Unit Tests**: Place `<module>.test.ts` alongside new parsers, protocol clients, or store logic so `npm test` covers edge cases.

---

## Pull Request Tips

- Keep PRs focused on one clear improvement or fix.
- Include a short before/after summary (and a screenshot if touching UI).
- Ensure `npm run typecheck && npm test` passes cleanly.
