<div align="center">

<img src="docs/images/logo.svg" width="76" height="76" alt="Fusion Logo" />

# Fusion

**Local Multi-Model AI Coding Workspace for macOS**  
*Orchestrate **Codex (GPT)**, **Antigravity (Gemini)**, **DeepSeek**, and **17 ACP Agents** in one native window — with smart quota routing, live steering, and bidirectional desktop sync.*

English · [简体中文](README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/AustinPerfect/Fusion?style=flat-square&color=2563eb&label=Release)](https://github.com/AustinPerfect/Fusion/releases/latest)
[![Platform](https://img.shields.io/badge/macOS-14%2B%20Apple%20Silicon-111827?style=flat-square&logo=apple)](https://github.com/AustinPerfect/Fusion/releases/latest)
[![License](https://img.shields.io/github/license/AustinPerfect/Fusion?style=flat-square&color=0f766e)](LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/AustinPerfect/Fusion?style=flat-square&color=f59e0b)](https://github.com/AustinPerfect/Fusion/stargazers)

**[⬇️ Download macOS App (Latest DMG)](https://github.com/AustinPerfect/Fusion/releases/latest)** · [Quick Start](#quick-start) · [Smart Quota Routing](#2-smart-quota--credit-routing) · [Run from Source](#option-2-run-from-source)

</div>

<br />

<p align="center">
  <img src="docs/images/demo.gif" alt="Fusion interactive walkthrough: multi-model collaboration across Codex, Gemini 4 Neon & DeepSeek V4.1 Flash, Command Palette, Live Preview Browser, and instant theme switching" width="100%" />
</p>
<p align="center">
  <em>11-second walkthrough: Multi-model thread (Codex + Gemini 4 Neon + DeepSeek) · ⌘P Command Palette · Built-in Preview Browser · Instant Light/Dark Themes</em>
</p>

---

## Why Fusion?

If you already pay for **ChatGPT / Codex**, **Google Antigravity (Gemini)**, **Claude Code**, or **DeepSeek**, you usually end up copy-pasting context across three separate windows and burning expensive Plus/Pro limits on trivial prompts.

**Fusion fixes both problems on your own machine — zero cloud proxy, zero extra API markup, using the CLIs you already signed into.**

| Capability | Single-Agent Apps | **Fusion** |
| :--- | :--- | :--- |
| **Multi-Model Collaboration** | Locked to one vendor per window | Send one prompt — **Codex, Gemini & DeepSeek** split work and report back to the **same thread** |
| **Smart Quota Routing** | Burns Pro/Plus quota on translations & rewrites | Reads local Codex & Gemini quota in real time; routes light tasks to low-cost models automatically |
| **Native Desktop Sync** | Isolated history silos | Syncs conversations & workspace projects with **Codex Desktop**, **Antigravity Desktop**, **Claude Code** & **Doubao CLI** |
| **Mid-Turn Live Steering** | Cancel & re-type from scratch | Native **Codex `turn/steer`** hot-injection mid-turn + clean non-intrusive steering across other runners |
| **Extended Ecosystem** | Fixed model list | Connects **17 ACP runners** (Claude Code, GitHub Copilot, OpenCode, Kimi, Qwen, Cursor Agent, etc.) |

---

## Highlights

### 1. Multi-Model Orchestration + Dual-Model Review in One Thread
- **One prompt, parallel execution**: Your lead agent (Codex, Antigravity, or DeepSeek) automatically delegates bounded sub-tasks, shares scoped conversation notes/context, and brings every command, file diff, and final summary back into a single clean timeline.
- **Built-in Dual-Model Review**: Trigger an independent second opinion from **Antigravity + DeepSeek** directly from the composer; Codex synthesizes recommendations, consensus, disagreements, and items to verify back into the thread.
- **Per-conversation metrics**: Inspect runs, tool calls, changed files, and token/cache usage broken down by model, plus one-click **Export Markdown**, **Pin**, **Fork Thread**, and `⌘K` full-text search across titles, notes, and messages.

<p align="center">
  <img src="docs/images/hero-dark-en.png" alt="Multi-model collaboration inside one Fusion thread: Gemini 4 Neon, DeepSeek V4.1 Flash, and GPT-6.2 Sol reporting back together" width="100%" />
</p>
<p align="center">
  <em><strong>One thread, three models</strong> — Gemini 4 Neon polishes UI, DeepSeek V4.1 Flash adds edge-case tests, and GPT-6.2 Sol integrates &amp; verifies everything in one timeline.</em>
</p>

### 2. Smart Quota & Credit Routing
- Reads local quota read-only via **Codex App Server** (`account/rateLimits/read`) and **Antigravity CLI** (`agy usage --json`) — no extra LLM classifier calls.
- Automatically shifts lightweight text tasks (translation, proofreading, summaries) to **DeepSeek** or lighter GPT tiers when your Plus/Pro window runs low, explains *why* inline right above the composer, and lets you override with one click.
- Respects **Codex native Ultra & Persistent reasoning modes** (keeps native multi-agent behavior intact without interfering).

### 3. Native macOS Experience, Bilingual UI, Real `⌘P` Command Palette & Live Preview Browser
- **Full English & Simplified Chinese UI** (`Auto` system detection + instant switch in the bottom-left switcher, `⌘P`, and native macOS menu bar).
- **Actionable `⌘P` Command Palette**: Switch lead model, toggle Smart Routing, open Diff / Preview / Details, pin/fork/sync/export threads, switch language & themes, and run live full-text search across conversations.
- **Built-in Preview Browser**: Auto-detects running local dev servers (`5173`, `3000`, `8080`, etc.), offers Back/Forward history, Desktop/Tablet/Mobile viewports, 1-click **"Send URL to Chat"**, and native `WKWebView` escalation for external sites.
- Single-layer transparent macOS titlebar (`.fullSizeContentView`), native sidebar right-click menu, and **5 curated Light/Dark themes**: *Codex Native*, *Claude Warm Paper*, *Linear Geek*, *Sage Pine*, and *Nord Frost*.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/hero-light-en.png" alt="Fusion Claude Warm Paper light theme welcome screen in English" />
      <br />
      <em><strong>Claude Warm Paper (Light)</strong> — Editorial welcome cockpit &amp; unified vector brand</em>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/theme-linear-dark-en.png" alt="Fusion Linear Geek dark theme welcome screen in English" />
      <br />
      <em><strong>Linear Geek (Dark)</strong> — High-contrast engineering cockpit &amp; ⌘P command palette</em>
    </td>
  </tr>
</table>

---

## Quick Start

### Option 1: macOS App (Recommended)
1. Download the latest DMG from **[GitHub Releases](https://github.com/AustinPerfect/Fusion/releases/latest)** (macOS 14+ Apple Silicon, ad-hoc signed preview build).
2. Drag `Fusion.app` into **Applications** and open it. Fusion bundles Node.js, the frontend, and the local Hub — no extra build needed.
3. Make sure **at least one** local CLI you already use is installed and signed in (you don't need all three — start with just Codex, Antigravity, or Claude Code and add others anytime):

> [!TIP]
> **First launch on macOS (ad-hoc signed build)**: Because preview releases are not yet Apple-notarized, macOS Gatekeeper may warn on first open. Run this once after dragging to `/Applications` (or choose **System Settings → Privacy & Security → Open Anyway**):
> ```bash
> xattr -dr com.apple.quarantine /Applications/Fusion.app
> ```
> **Local-first & private**: Zero cloud proxy, zero extra API keys, zero telemetry — Fusion talks directly to the CLIs already signed in on your Mac.

| Provider | CLI Command | Capabilities |
| :--- | :--- | :--- |
| **Codex (OpenAI)** | `codex` | Native `app-server` (`turn/steer`), desktop sync, quota monitoring, MCP orchestration |
| **Antigravity (Google)** | `agy` | ACP (`systemPrompt.append`), desktop project & conversation sync, Gemini quota |
| **Doubao / DeepSeek** | `doubao` | Fast low-cost text & coding delegation, history sync |
| **17 ACP Runners** | `claude-agent-acp`, `copilot`, `opencode`, `kimi`, `qwen`, etc. | Connected via [Agent Client Protocol (ACP)](https://agentclientprotocol.com/protocol/v1/overview) |

### Option 2: Run from Source
Requires **Node.js 22.15+** (for built-in `node:sqlite`) and **Git**:

```bash
git clone https://github.com/AustinPerfect/Fusion.git
cd Fusion
npm --prefix xpressclaw/frontend ci
npm --prefix xpressclaw/frontend run build
./start-fusion.sh
```

Open **http://127.0.0.1:8935/conversations/new** (or build the native macOS window with `./macos/build-app.sh`).

---

## Detailed Guides & Configuration

<details>
<summary><b>📊 Smart Quota & Credit Routing Policy Matrix</b></summary>

Open **Quota & Credits → Model Scheduling** in the sidebar to match your ChatGPT plan and enable **Smart Detection**:

| Plan | Default Strategy | How Lightweight Tasks Are Routed |
| :--- | :--- | :--- |
| **Free / Go** | Max Savings | Routes translation, rewriting & short explanations to DeepSeek (or light GPT when eligible) |
| **Plus** | Quota First | Offloads translation/polishing by default; expands to general light text when remaining quota ≤ 10% |
| **Pro 100** | Balanced | Routes light rewrites to DeepSeek while keeping coding & analysis on your lead |
| **Pro 200** | Performance First | Keeps lead by default; offloads light text only under tight quota |
| **Pro 500** | Native First | Keeps lead unless unavailable or attachment-incompatible |

- **Credits-aware**: When a plan window hits 0% but purchased credits remain, Fusion still keeps coding/image tasks available on GPT (with an inline notice) or lets you prefer Gemini to preserve credits.
- **Manual override**: Clicking the model chip in the composer pins your chosen model for the thread; re-enabling Smart Detection resumes auto-routing.

</details>

<details>
<summary><b>⚙️ Enable Automatic Multi-Model Delegation Inside Codex CLI / Desktop</b></summary>

1. Sign in to native Codex and start Fusion (`./start-fusion.sh`). Optionally install the standalone macOS fallback gateway (`./macos/install-codex-gateway.sh`, port `8937`) so normal GPT turns keep working even if Fusion Hub is offline.
2. Add the provider and MCP server to your Codex `config.toml` (replacing absolute paths):

```toml
model_provider = "fusion"

[model_providers.fusion]
name = "Fusion (with ChatGPT)"
base_url = "http://127.0.0.1:8937/codex-proxy/v1"
model_catalog_url = "http://127.0.0.1:8937/codex-proxy/v1/models"
requires_openai_auth = true
wire_api = "responses"
supports_websockets = false

[mcp_servers.fusion-hub]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/Fusion/fusion-hub/src/mcp-server.mjs"]
env = { FUSION_HUB_URL = "http://127.0.0.1:8935", FUSION_PORT = "8935" }
```

Or register only the MCP delegation tools directly:

```bash
codex mcp add fusion-hub -- "$(command -v node)" "$PWD/fusion-hub/src/mcp-server.mjs"
```

</details>

<details>
<summary><b>🛠️ Environment Variables, Native App Packaging & Troubleshooting</b></summary>

- **Data & workspace paths**: Local state lives in `~/.fusion-hub/` (override with `FUSION_DATA_DIR`, `FUSION_WORKSPACE`, `FUSION_PORT`).
- **Custom CLI paths**: Set `FUSION_CODEX_BIN`, `FUSION_AGY_BIN`, or `FUSION_DOUBAO_BIN` if your CLIs live outside standard `PATH`.
- **Fast cold preview (skip background history sync)**:
  ```bash
  FUSION_MODEL_CATALOG=off FUSION_CODEX_SYNC=off FUSION_PROVIDER_SYNC=off ./start-fusion.sh
  ```
- **Build your own macOS DMG** (macOS 14+, Xcode CLT, Node.js 22.15+):
  ```bash
  npm --prefix xpressclaw/frontend ci
  ./macos/build-dmg.sh
  ```
- **Keyboard shortcuts**: `⌘K` full-text search · `⌘P` command palette & themes · `⌘⇧O` / `⌘N` new chat · `⌘\` toggle sidebar · `⌘L` built-in browser.

</details>

---

## Roadmap & Releases

`Earth` → **`Mars`** → `Jupiter` → `Saturn`

Latest release: **[Mars 0.9.3](https://github.com/AustinPerfect/Fusion/releases/tag/mars-0.9.3)** · [View Changelog & All Releases](https://github.com/AustinPerfect/Fusion/releases)

Related project: [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use) · [Multi-Model Orchestration Protocol](AGENTS.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License

Licensed under **[GNU GPL v3.0](LICENSE)**. Frontend builds on [XpressClaw](https://github.com/XpressAI/xpressclaw) (Svelte frontend served directly by Fusion Hub — no Rust build required); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
