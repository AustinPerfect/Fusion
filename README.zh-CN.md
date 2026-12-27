<div align="center">

<img src="docs/images/logo.svg" width="76" height="76" alt="Fusion Logo" />

# Fusion

**面向 macOS 的本机多模型 AI 编程协同工作台**  
*在一个原生窗口里统一调度 **Codex (GPT)**、**Antigravity (Gemini)**、**DeepSeek** 与 **17 个 ACP 运行器**——支持按套餐余量智能省额度路由、原生热引导与桌面端双向同步。*

[English](README.md) · **简体中文**

[![Latest Release](https://img.shields.io/github/v/release/AustinPerfect/Fusion?style=flat-square&color=2563eb&label=最新版本)](https://github.com/AustinPerfect/Fusion/releases/latest)
[![Platform](https://img.shields.io/badge/macOS-14%2B%20Apple%20Silicon-111827?style=flat-square&logo=apple)](https://github.com/AustinPerfect/Fusion/releases/latest)
[![License](https://img.shields.io/github/license/AustinPerfect/Fusion?style=flat-square&color=0f766e)](LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/AustinPerfect/Fusion?style=flat-square&color=f59e0b)](https://github.com/AustinPerfect/Fusion/stargazers)

**[⬇️ 下载 macOS 安装包（Latest DMG）](https://github.com/AustinPerfect/Fusion/releases/latest)** · [快速开始](#快速开始) · [智能省额度调度](#2-智能检测与省额度路由) · [从源码启动](#方式二从源码安装和启动)

</div>

<br />

<p align="center">
  <img src="docs/images/demo.gif" alt="Fusion 实机演示：多模型同对话协作（Codex + Gemini 4 Neon + DeepSeek）、⌘P 命令面板、内置预览浏览器与一键换主题" width="100%" />
</p>
<p align="center">
  <em>11 秒实机演示：Codex + Gemini 4 Neon + DeepSeek 同对话协作 · ⌘P 命令面板 · 内置预览浏览器（自动识别本机 Dev Server）· 一键切换浅色/深色主题</em>
</p>

---

## 为什么做 Fusion？

如果你同时在使用 **ChatGPT / Codex**、**Google Antigravity (Gemini)**、**Claude Code** 或 **豆包 / DeepSeek**，日常开发往往要面临两个痛点：
1. 在多个窗口间反复复制上下文和项目约束；
2. 随手做一句翻译、润色或批量改写，却白白消耗掉昂贵的 Plus / Pro 额度。

**Fusion 在你本机直接打通这些已登录的 CLI——零云端中转、零额外加价，一个任务只发一次，所有模型的命令、改动和结论都回到同一条对话里。**

| 能力 | 单一模型客户端 | **Fusion** |
| :--- | :--- | :--- |
| **多模型同对话协作** | 只能用单一厂商模型 | **Codex + Gemini + DeepSeek** 按擅长领域分工，全部过程与结果回流**同一线程** |
| **智能省额度路由** | 简单文字任务同样烧 Pro / Plus 额度 | 实时只读检测 Codex 与 Gemini 余量，自动把轻任务分流给低成本模型，并透明说明原因 |
| **桌面端历史与项目同步** | 各端对话孤立 | 同步 **Codex 桌面版**、**Antigravity 桌面版**（自动归入真实工作区项目）、**Claude Code** 与 **豆包 CLI** |
| **运行中实时引导（Steer）** | 只能干等或取消重来 | Codex 主对话走原生 `codex app-server` **`turn/steer`** 热注入，不中断当前轮次 |
| **扩展运行器生态** | 固定封闭 | 通过 [ACP 协议](https://agentclientprotocol.com/protocol/v1/overview) 接入 **17 个主流运行器**（Claude Code、Copilot、OpenCode、Kimi、Qwen 等） |

---

## 核心特性

### 1. 多模型按需协同 + 一键「双模型核对」
- **共享上下文与增量续聊**：续接同一模型仅发送增量消息与变更后的共享笔记；跨模型切换后只桥接缺失轮次，省去重复交代与多余输入额度。
- **双模型独立复核**：在输入框一键发起「双模型核对」，由 Antigravity 与 DeepSeek 分别独立检查，Codex 按「推荐结论 / 一致意见 / 分歧与判断 / 待验证事项」结构化回写本对话。
- **完整工程工具链**：对话级多模型用量与 Token/缓存统计、顶部 Git 改动 Diff 审阅、内置预览分屏、`⌘K` 全文搜索（标题 / 项目 / 笔记 / 消息正文）、置顶、分支对话与一键导出 Markdown。

<p align="center">
  <img src="docs/images/hero-dark.png" alt="Fusion 同对话多模型协作实景：Gemini 4 Neon、DeepSeek V4.1 Flash 与 GPT-6.2 Sol 在同一线程分工并汇总" width="100%" />
</p>
<p align="center">
  <em><strong>同一条对话，三个模型协同</strong> — Gemini 4 Neon 负责样式与对比度审计、DeepSeek V4.1 Flash 补齐并发单测、GPT-6.2 Sol 汇总验收并留存完整活动轨迹。</em>
</p>

### 2. 智能检测与省额度路由
- 本机只读查询 **Codex App Server**（`account/rateLimits/read`）和 **Antigravity CLI**（`agy usage --json`），零额外分类模型开销。
- 在「额度与积分 → 模型调度」核对 ChatGPT 套餐并打开「智能检测」：平时自动把翻译、润色、批量整理分流给 DeepSeek，复杂架构与调试留在主控；触发换模时在输入框单行说明原因，并支持一键「沿用原主控」。
- **尊重原生推理档位**：Codex 选择 Ultra 或持续档时，自动保留原生推理与原生多 Agent 行为，不强行改模。

### 3. 单层融合 macOS 原生窗口、中英双语、增强命令面板与内置预览浏览器
- **完整中英双语界面**：默认跟随系统语言，支持在左下角切换器、`⌘P` 命令面板中实时无缝切换，原生 macOS 菜单栏同步更新。
- **真正可用的 `⌘P` 命令面板**：直接切换主控模型、开关智能检测、打开 Diff / 预览 / 对话详情、置顶 / 分支 / 同步 / 导出 Markdown，并支持实时全文检索所有历史对话。
- **Codex 风格内置预览浏览器**：自动探测本机运行中的开发服务器（`5173` / `3000` / `8080` 等），支持前进/后退历史、桌面/平板/手机视口切换、一键**「引用到对话」**，外部站点支持一键切到原生 `WKWebView` 浏览器。
- 原生 `.fullSizeContentView` 透明单层标题栏、侧栏右键菜单、升级自动平滑切换新版 Hub，内置 **5 套浅色 / 深色 / 跟随系统主题**：*Codex 原生*、*Claude 暖纸*、*Linear 极客*、*青瓷松绿*、*北欧冰蓝*。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/hero-light.png" alt="Fusion Claude 暖纸浅色主题欢迎页" />
      <br />
      <em><strong>Claude 暖纸（浅色）</strong> — 温润编辑风欢迎页与全新矢量 Logo</em>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/theme-linear-dark.png" alt="Fusion Linear 极客暗色主题欢迎页" />
      <br />
      <em><strong>Linear 极客（暗色）</strong> — 高对比工程工作台与 ⌘P 命令面板</em>
    </td>
  </tr>
</table>

---

## 快速开始

### 方式一：直接安装 macOS 应用（推荐）
1. 前往 **[GitHub Releases](https://github.com/AustinPerfect/Fusion/releases/latest)** 下载最新版 DMG（macOS 14+ Apple 芯片，本地临时签名预览版）。
2. 把 `Fusion.app` 拖入 **应用程序（Applications）** 打开即可——内置 Node.js、前端与本机 Hub，升级安装后自动检测并切换到新版 Hub。
3. 提前在本机安装并登录**任意一个**你常用的 CLI 即可开始（不必三个全装，只装了 Codex 或 Claude Code 也能直接用，其余节点随时按需接入）：

> [!TIP]
> **macOS 首次打开提示（未公证预览版）**：若系统提示“无法验证开发者”或“应用已损坏”，拖入 `/Applications` 后在终端执行一次下方命令即可正常打开（或在「系统设置 → 隐私与安全性」点击「仍要打开」）：
> ```bash
> xattr -dr com.apple.quarantine /Applications/Fusion.app
> ```
> **纯本机运行，零中转、不收 API Key**：所有对话历史、项目索引与登录态全部留在本机，无遥测上报。

| 来源 | CLI 命令 | 用途 |
| :--- | :--- | :--- |
| **Codex (OpenAI)** | `codex` | 原生 `app-server`（`turn/steer` 热引导）、桌面同步、额度查询与 MCP 自动分工 |
| **Antigravity (Google)** | `agy` | ACP（`systemPrompt.append` 净化气泡）、桌面版项目与对话双向同步、Gemini 额度 |
| **豆包 / DeepSeek** | `doubao` | 超高速低成本文字/测试/文档协作与历史同步 |
| **17 个扩展运行器** | `claude-agent-acp`、`copilot`、`opencode`、`kimi`、`qwen` 等 | 通过 ACP 协议接入并在对话中统一协作 |

### 方式二：从源码安装和启动
需要 **Node.js 22.15+**（内置 `node:sqlite`）和 **Git**：

```bash
git clone https://github.com/AustinPerfect/Fusion.git
cd Fusion
npm --prefix xpressclaw/frontend ci
npm --prefix xpressclaw/frontend run build
./start-fusion.sh
```

浏览器打开 **http://127.0.0.1:8935/conversations/new**（也可运行 `./macos/build-app.sh` 编译原生窗口）。

---

## 进阶配置与文档

<details>
<summary><b>📊 智能省额度调度策略表</b></summary>

打开「额度与积分 → 模型调度」核对 ChatGPT 套餐并开启「智能检测」：

| 套餐 | 默认建议 | 轻量任务如何处理 |
| :--- | :--- | :--- |
| **Free、Go** | 极致节省 | 翻译、改写、简短解释等优先用 DeepSeek，条件合适时可用轻量 GPT |
| **Plus** | 额度优先 | 平时分流翻译、润色等轻任务，套餐余量 ≤ 10% 时再分流普通文字 |
| **Pro 100** | 智能均衡 | 轻量改写优先 DeepSeek，其他工作沿用原主控 |
| **Pro 200** | 性能优先 | 平时保留主控，套餐紧张时才把轻量文字交给 DeepSeek |
| **Pro 500** | 原生优先 | 保留主控，仅在确认不可用或附件不兼容时尝试其他节点 |

- 套餐窗口归零但仍有可用积分时，代码、图片与复杂任务仍可继续用 GPT（并给出温和提示），也可手选「尽量保留积分」优先尝试有额度的 Gemini。
- 点击输入框内的模型名可随时手动固定主控；图片不会自动交给纯文字的豆包 CLI。

</details>

<details>
<summary><b>⚙️ 在原生 Codex 中启用 Fusion 自动分工与后备网关</b></summary>

1. 用原生 Codex 登录 ChatGPT 并启动 Fusion（`./start-fusion.sh`）；macOS 可运行 `./macos/install-codex-gateway.sh` 启用 8937 端口后备网关（Hub 离线时普通 GPT 请求自动直连上游）。
2. 将下方配置合并到 `~/.codex/config.toml`（替换绝对路径）：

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
command = "/绝对路径/node"
args = ["/绝对路径/Fusion/fusion-hub/src/mcp-server.mjs"]
env = { FUSION_HUB_URL = "http://127.0.0.1:8935", FUSION_PORT = "8935" }
```

如果只想接入 MCP 派发与共享上下文工具：

```bash
codex mcp add fusion-hub -- "$(command -v node)" "$PWD/fusion-hub/src/mcp-server.mjs"
```

</details>

<details>
<summary><b>🛠️ 环境变量、DMG 自行构建、定时任务与快捷键</b></summary>

- **数据目录与端口**：状态与项目索引默认存于 `~/.fusion-hub/`，支持 `FUSION_DATA_DIR`、`FUSION_WORKSPACE`、`FUSION_PORT` 覆盖；CLI 在自定义路径时可设 `FUSION_CODEX_BIN`、`FUSION_AGY_BIN`、`FUSION_DOUBAO_BIN`。
- **首次快速预览（跳过后台历史同步）**：
  ```bash
  FUSION_MODEL_CATALOG=off FUSION_CODEX_SYNC=off FUSION_PROVIDER_SYNC=off ./start-fusion.sh
  ```
- **自行构建 macOS DMG**（macOS 14+、Xcode 命令行工具、Node.js 22.15+）：
  ```bash
  npm --prefix xpressclaw/frontend ci
  ./macos/build-dmg.sh
  ```
- **定时任务与插件互通**：侧栏「工作区与工具」内置定时任务（支持时区与单次/重复计划）、Codex 工作台、17 个扩展模型运行器与 Codex/Claude 插件互通检查。
- **快捷键**：`⌘K` 全文搜索 · `⌘P` 命令面板与主题切换 · `⌘⇧O` / `⌘N` 新建对话 · `⌘\` 收起侧栏 · `⌘L` 内置浏览器。

</details>

---

## 版本路线与相关项目

Earth → **Mars** → Jupiter → Saturn

当前最新版本：**[Mars 0.9.3](https://github.com/AustinPerfect/Fusion/releases/tag/mars-0.9.3)** · [查看全部发布记录](https://github.com/AustinPerfect/Fusion/releases)

[模型分工协议](AGENTS.md) · [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use) · [贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md)

## 许可

Fusion 使用 [GNU GPL v3.0](LICENSE)。前端基于 [XpressClaw](https://github.com/XpressAI/xpressclaw) 并保留其许可与[第三方声明](THIRD_PARTY_NOTICES.md)（由 Fusion Hub 直接提供接口，无需编译 Rust 服务）。
