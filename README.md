# Fusion Jupiter

Fusion 是本机多模型协作工作台。它把 Codex、Antigravity 和豆包 CLI 的对话与工具操作放进统一界面，自动根据模型特长分配模型，**省钱，高效，好用**。按项目整理，并且支持画布+多鼠标（此版本所会有很多bug）

- 对话中直接显示可获取的命令、文件、网页、浏览器及插件活动。
- 读取 Codex、Claude Code 与 Antigravity 的本机项目目录，优先保留供应方的对话归属，再按工作目录归类。
- 通过豆包 CLI 的只读列表和导出命令同步历史。Fusion 使用已知工作目录和配置映射自动归类，其余对话可在「未归类」里分配项目。
- 画布支持形状、笔迹、连线、图层、选区交给模型和最多 160 个画布内指针。指针状态由 Fusion 在画布内同步。

[模型分工规则](AGENTS.md#模型自动分工) · [贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [GPL-3.0 许可](LICENSE)

## 版本路线

Earth → Mars → **Jupiter** → Saturn

当前版本为 **Jupiter（0.6.1）**。[下载与更新说明](https://github.com/AustinPerfect/Fusion/releases/tag/jupiter-0.6.1)

## macOS 安装包

打开 DMG，把 `Fusion.app` 拖到「应用程序」，再启动 Fusion。应用内置 Node.js、前端和 Hub，启动时会复用同端口已运行的 Fusion 服务，或启动内置服务。默认工作区是「文稿」，数据写入 `~/.fusion-hub/`。关闭窗口后，已启动的 Hub 会留在本机处理后台任务。

各模型仍通过本机已安装并登录的 CLI 工作。要用 Codex 的自动分工入口，按本文后面的配置步骤操作。由安装包启动的 Hub 把模型目录写在 `~/.fusion-hub/fusion-models.json`。

### 构建安装包

在 macOS 14 或更新版本上准备 Xcode 命令行工具与 Node.js 22.15 或更新版本。在源码根目录运行以下两条命令。

~~~sh
npm --prefix xpressclaw/frontend ci
./macos/build-dmg.sh
~~~

脚本按当前 Mac 架构构建，在 `build/releases/` 生成 DMG。也可以把输出目录作为第一个参数传入。构建使用本地临时签名；对外发布应使用 Developer ID 签名和 Apple 公证。

## 从源码安装和启动

以下步骤以 macOS 的「终端」为例。准备 Git 和 Node.js 22.15 或更高版本，npm 随 Node.js 一起安装。先确认当前终端能找到它们。[Node.js 下载](https://nodejs.org/en/download)

~~~sh
git --version
node --version
npm --version
~~~

### 1. 下载源码并构建前端

在想保存项目的目录里执行。GitHub 的 **Code → Download ZIP** 也可以下载源码。使用 ZIP 时，解压后在终端进入解压目录，再执行两条 npm 命令。

~~~sh
git clone https://github.com/AustinPerfect/Fusion.git
cd Fusion
npm --prefix xpressclaw/frontend ci
npm --prefix xpressclaw/frontend run build
~~~

第一条 npm 命令按锁文件安装依赖，第二条把页面构建到 `xpressclaw/frontend/build/`。下面的启动命令从这个目录提供网页。

### 2. 启动 Fusion Hub

在同一个终端的仓库根目录运行下面的启动命令。

~~~sh
./start-fusion.sh
~~~

看到「主控制面板与协同引擎已启动」后，保持终端运行，再用浏览器打开 [项目](http://127.0.0.1:8935/projects)、[新建对话](http://127.0.0.1:8935/conversations/new)或[控制面板](http://127.0.0.1:8935/dashboard)。

也可以在另一个终端检查服务。返回 JSON 里的 `"status":"ok"` 表示 Hub 已就绪。

~~~sh
curl -fsS http://127.0.0.1:8935/api/health
~~~

在启动终端按 **Ctrl+C** 可以停止这次前台运行。下次使用时，进入同一个源码目录，再执行启动命令即可。升级源码后，先执行 `git pull --ff-only`，再重新安装依赖、构建和启动。

### 3. 接入需要的模型

Fusion 可以先启动网页，再接入模型。要发任务或同步某个来源的历史，请先准备对应的 CLI 并在本机登录。

| 来源 | CLI 命令 | 用途 |
| --- | --- | --- |
| Codex | `codex` | 对话历史和 Codex 执行节点 |
| Antigravity | `agy` | 项目、对话历史和 Antigravity 执行节点 |
| 豆包 CLI | `doubao` | 对话历史和豆包模型执行节点 |

用 `command -v codex`、`command -v agy` 或 `command -v doubao` 检查当前终端是否能找到对应程序。CLI 安装在自定义位置时，可用 `FUSION_CODEX_BIN`、`FUSION_AGY_BIN` 或 `FUSION_DOUBAO_BIN` 指定该程序的绝对路径，然后重启 Hub。

### macOS 原生窗口（可选）

先构建前端，再用 Xcode 命令行工具生成原生窗口。应用保存在源码目录。

~~~sh
./macos/build-app.sh
open "Fusion 主控制面板.app"
~~~

也可以双击「启动 Fusion 主控制面板.command」，从浏览器进入工作台。两个入口都会复用已运行的 Hub。服务未运行时，`./toggle-fusion-model.sh on` 会安装并启动当前用户的 LaunchAgent。用 `./toggle-fusion-model.sh status` 查看状态，或用 `./toggle-fusion-model.sh off` 停止后台服务。

### 常见启动问题

- **端口占用**。如果终端出现 `EADDRINUSE`，用 `FUSION_PORT=8936 ./start-fusion.sh` 改用 8936 端口，再打开对应的本机地址。
- **脚本缺少执行权限**。如果终端显示 `permission denied`，用 `bash ./start-fusion.sh` 启动。
- **浏览器只显示 API 服务提示**。在源码根目录重跑 `npm --prefix xpressclaw/frontend run build`，确认生成了 `xpressclaw/frontend/build/index.html`。
- **终端找不到 Node.js，或无法加载 `node:sqlite`**。先检查 `node --version`，将当前终端切换到 Node.js 22.15 或更高版本。
- **节点显示不可用**。在当前终端确认相应 CLI 的路径和登录状态，重启 Fusion 后到控制面板查看该节点。

### 内置浏览器

macOS 应用窗口顶部可以切换「工作台」和「浏览器」。按 `⌘L` 输入网址，支持前进、后退、刷新和用系统浏览器打开。网页使用独立的会话，切回工作台时原对话会保留。

## 本机数据与项目同步

Fusion 默认把状态和项目索引保存在 `~/.fusion-hub/`。用 `FUSION_DATA_DIR` 可以指定其他数据目录。用 `FUSION_WORKSPACE` 可以指定默认工作目录，默认是启动脚本所在的源码目录。

项目目录定期更新到数据目录下的 `projects.json`。「同步项目与对话」可以手动补录历史。文件里的 `manual`、`assignments` 和 `doubao` 字段分别记录手工项目、对话归属与豆包会话映射。首次手工配置可以参考 [示例](projects.example.json)。

如果首次启动时想先查看界面，可以暂时关闭两组后台历史同步。用 `FUSION_PROJECT_SYNC=off` 可以暂停定时项目检查。

~~~sh
FUSION_MODEL_CATALOG=off FUSION_CODEX_SYNC=off FUSION_PROVIDER_SYNC=off ./start-fusion.sh
~~~

## Codex 工作台

启动 Fusion 后，在左侧打开「Codex 工作台」，或者在已导入的 Codex 对话里点击「在原生对话继续」。工作台调用本机 Codex CLI 的 [App Server](https://learn.chatgpt.com/docs/app-server)，使用原对话 ID、工作目录和服务提供商。建议使用 Codex CLI 0.172 或更新版本。CLI 沿用本机配置和登录。

工作台可以协助你继续旧对话、查看实时活动、应答权限请求、检查 Git 改动、暂存和撤回暂存，以及创建工作树。协作与工作流面板提供验证清单、命令排查、原生代码审查、断点、单模型交接、交叉复核、共享笔记与 Markdown 导出。派发前可以在同一面板编辑要交接的内容。独立交叉复核由 Antigravity 和 DeepSeek 分别执行，Codex 汇总。

桌面端专有插件、浏览器与 Computer Use 仍取决于本机 Codex 客户端和 App Server 暴露的接口。原生会话可从两边打开，同一会话有任务运行时请在发起任务的客户端操作。

## 定时任务

打开左侧「定时任务」，或在现有 Fusion 对话里打开日历按钮。任务投递到选定对话，可选择单次或重复计划、明确的时区，以及跟随对话主控或指定节点。列表支持暂停、立即执行和查看每次运行。调度需要本机 Fusion Hub 运行，离线期间的重复任务在恢复服务后按调度策略合并处理。

## 扩展模型

在 Codex 工作台打开「扩展模型」，或者从一条 Fusion 对话点扩展模型按钮，让新会话的提示与回复同步到对应的 Fusion 对话。Fusion 通过 [ACP](https://agentclientprotocol.com/protocol/v1/overview) 接入 [XpressClaw 运行器清单](https://github.com/XpressAI/xpressclaw/blob/9f6f0cd302d03152d2a8174af5cf31b949b7b082/harnesses/runner-versions.json) 中的 17 个运行器，包括 Claude Code、GitHub Copilot、OpenCode、Kimi 和 Qwen。一个运行器可以暴露多个模型，实际可选项由该运行器返回。

每个运行器使用对应的本机 ACP 可执行文件及该工具的登录状态。页面会显示运行器命令及可选的环境变量覆盖。已安装、已连接及实际收到回复分别显示。跨连接继续原会话需要运行器支持 `session/load`。

工作台也支持重命名、归档和恢复 Codex 对话。需要并行尝试时，可以复制同一上下文到分支对话。

## 自动同步对话

Fusion 扫描 Codex、Claude Code、Antigravity 和豆包 CLI 可读取的本机历史，按原始会话 ID 增量导入。「对话历史」显示来源与后台进度。打开一个对话时会优先检查该对话及已关联的原始记录；来源较慢时先显示本机已有消息，完成后自动更新。仍在补录的历史会分批处理。Codex 的分支历史按原生日志引用拼接；只有会话索引可读时，保留原会话入口并标记消息状态。子代理活动留在原会话，云端独有的会话需要原客户端提供可读记录。

## 插件互通

在「工作区工具 → 插件互通」输入本地插件包目录，可以检查 Codex、Claude Code 和 Agent Plugins 清单、技能以及 MCP 传输类型。工作台也能读取本机 Codex 已安装插件。

可复用的部分包括技能文件和 MCP 服务。两端各自声明插件清单、设置运行环境和登录授权。对依赖专属连接器、浏览器、钩子或平台界面的插件，需要按客户端适配。检查入口只读取结构和名称。参考 [OpenAI 插件打包](https://developers.openai.com/plugins/build/plugins)、[Claude 插件清单](https://code.claude.com/docs/en/plugins/manifest-reference) 和 [Claude 插件移植指引](https://developers.openai.com/plugins/guides/submit-claude-plugin)。

## 在 Codex 中启用自动分工

1. 用原生 Codex 登录 ChatGPT 并打开一次会话，让 Codex 生成模型缓存。随后从 Fusion 源码目录运行 `./start-fusion.sh`。之前以 `FUSION_MODEL_CATALOG=off` 启动时，请停止旧进程并重新启动。终端会输出生成的模型目录路径。
2. 对支持独立配置文件的 Codex 版本（已用 0.172 验证），将下方内容保存为 `~/.codex/fusion.config.toml`。设置了 `CODEX_HOME` 时，将文件放在该目录。把源码路径改成实际路径，Node.js 路径使用 `command -v node` 的输出。如果修改了 Hub 端口，配置中的三处端口都要一起改。

~~~toml
model = "fusion-omni"
model_provider = "fusion"
model_catalog_json = "/绝对路径/Fusion/fusion-hub/fusion-models.json"

[model_providers.fusion]
name = "Fusion (with ChatGPT)"
base_url = "http://127.0.0.1:8935/codex-proxy/v1"
requires_openai_auth = true
wire_api = "responses"
supports_websockets = false

[mcp_servers.fusion-hub]
command = "/绝对路径/node"
args = ["/绝对路径/Fusion/fusion-hub/src/mcp-server.mjs"]
env = { FUSION_HUB_URL = "http://127.0.0.1:8935", FUSION_PORT = "8935" }
~~~

3. 保持 Hub 运行，执行 `codex -p fusion` 启动。用 `codex -p fusion mcp list` 检查 MCP 注册。要在桌面端使用，可把同样的设置合并进 `~/.codex/config.toml`，保留其他供应商与 MCP 设置。想保留原默认模型时，跳过首行 `model`，重新打开后手动选择「Fusion 全模型协同」。

选择 `fusion-omni` 后，Codex 会加载[分工规则](AGENTS.md#模型自动分工)，按任务决定是否派发。实际处理请求的 Codex 模型可在 Fusion 控制面板切换。各执行节点使用各自在本机安装、登录的 CLI 和插件。

如果只想使用派发与共享上下文工具，可在源码目录按下方方式注册 MCP。[Codex MCP 配置文档](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

~~~sh
codex mcp add fusion-hub -- "$(command -v node)" "$PWD/fusion-hub/src/mcp-server.mjs"
codex mcp list
~~~

使用自定义 Hub 端口时，在 `--` 前加入 `--env FUSION_HUB_URL=http://127.0.0.1:8936 --env FUSION_PORT=8936`，并换成实际端口。

### Fusion Hub 断开时继续使用普通 GPT

如果 Codex 已配置通过 Fusion 转发，macOS 上可启用独立后备网关。

~~~sh
./macos/install-codex-gateway.sh
~~~

网关就绪后，把 Codex 使用的 `[model_providers.fusion]` 下的 `base_url` 改成 `http://127.0.0.1:8937/codex-proxy/v1`，然后重新打开 Codex。保留原供应商名称和其他设置。Hub 在线时，网关按原方式同步活动。Hub 暂时离线时，网关将普通 GPT 请求直接送到 Codex 上游；`fusion-omni` 的协作仍需要 Hub。已发出的请求若中途断开，可以在当前对话重试该轮。

Antigravity 的桌面操作扩展和 macOS 改进发布在 [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use)。画布指针与桌面操作是独立功能。

## 许可

Fusion 使用 [GNU GPL v3.0](LICENSE)。前端基于 [XpressClaw](https://github.com/XpressAI/xpressclaw)，并保留其许可和[第三方声明](THIRD_PARTY_NOTICES.md)。Fusion 使用 XpressClaw 的 Svelte 前端，由 Fusion Hub 提供接口。运行 Fusion 不需要构建或启动 XpressClaw 的 Rust 服务。Mac 应用和模型目录在本机生成，CLI、账号和个人项目数据由各自设备管理。
