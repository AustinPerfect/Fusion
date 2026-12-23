# Fusion Saturn

Fusion 是本机多模型协作工作台。一个任务只发一次，Codex、Antigravity 和豆包 CLI 的回复、命令和文件改动都能回到发起任务的对话。可以先接入 Codex，用熟悉的模型处理一个真实任务，再接入其他节点。

**[下载 macOS 版](https://github.com/AustinPerfect/Fusion/releases/latest)** · [从源码启动](#从源码安装和启动)

在「额度与积分 → 模型调度」里打开[智能检测](#为自己的套餐设置智能检测)。例如，用 Plus 写代码时，Fusion 可以把一句翻译交给轻量模型，下一轮调试仍用原来的 GPT。发送前能看到本轮选中的模型，也可以随时手动选择。

- 对话中直接显示可获取的命令、文件、网页、浏览器及插件活动。
- 读取 Codex、Claude Code 与 Antigravity 的本机项目目录，优先保留供应方的对话归属，再按工作目录归类。
- 通过豆包 CLI 的只读列表和导出命令同步历史。Fusion 使用已知工作目录和配置映射自动归类，其余对话可在「未归类」里分配项目。
- 画布默认隐藏。如需查看旧画布，在「设置」中打开「显示画布」，再回到原对话。关闭入口会保留已有内容。

[模型分工规则](AGENTS.md#模型自动分工) · [贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [GPL-3.0 许可](LICENSE)

## 版本路线

Earth → Mars → Jupiter → **Saturn**

当前版本为 [Saturn 0.9.0](https://github.com/AustinPerfect/Fusion/releases/tag/saturn-0.9.0)。[查看与 Mars 0.8.4 的代码差异](https://github.com/AustinPerfect/Fusion/compare/mars-0.8.4...saturn-0.9.0)。

## 从普通对话开始

启动后直接打开[新建对话](http://127.0.0.1:8935/conversations/new)。在输入框下方选择主控、模型和推理档位。第一条消息的选择只用于这条对话。按 Enter 发送，Shift + Enter 换行。用加号、粘贴或拖放添加图片。当前豆包 CLI 只接收文字。

默认 Codex 主控会根据任务和项目规则判断是否需要分工。开启智能检测时，输入栏会直接说明本轮换模原因并支持一键「沿用原主控」。回复过程实时流式输出，运行中可直接将后续消息加入待发队列，失败轮次支持一键重试，异常静默的 CLI 子进程会在空闲超时后自动终止并报错释放队列；也可直接在输入栏发起「双模型核对」（由 Antigravity 与 DeepSeek 独立复核，Codex 按推荐结论、一致意见、分歧与待验证事项结构化回写到本对话）。点击输入栏左下角目录名可在对话内切换工作目录或项目；「更多对话操作」支持重命名对话、置顶对话、「分支到新对话」以及一键导出 Markdown；每条消息支持一键复制。展开模型名旁的活动可核对命令和文件操作；「对话详情 → 活动」顶部汇总本对话各模型的执行次数、工具调用、改动文件与 Token / 缓存用量；顶部「改动」可查看 Git 差异并起草检查请求。

左侧搜索框（`⌘K`）支持按对话标题、项目名、工作目录、共享笔记与消息正文全文检索，并预览命中片段；已置顶的对话固定在侧栏顶部。续接同一模型会话时仅发送增量消息与发生变更的共享笔记，跨模型切换后切回也只桥接缺失轮次。各对话的共享上下文黑板按对话隔离并透传本对话共享笔记，可在「对话详情 → 共享笔记」里直接查看与增删本对话黑板条目；对话内派发的子节点也会按模型自动续接各自会话，减少重复交代与额外输入额度消耗。快捷键支持 `⌘K` 搜索会话、`⌘⇧O`（macOS 应用另支持 `⌘N`）新建对话、`⌘\` 收起或展开侧栏。

[旧任务记录](http://127.0.0.1:8935/conversations/conv-codex-main?archive=1)保留为只读。早期任务只有在能确认唯一来源时才会归入原对话。遇到原生会话占用，只有确认本轮尚未执行时才会用最近上下文在 Fusion 内续接，并标记该轮的保存位置。

### 原生推理与桌面同步

- GPT 选择 Ultra 时，同模型子任务由原生 Codex 多 Agent 处理。需要其他模型或平台时可通过 Fusion 分工。选择持续时由当前 GPT 负责主要推理，默认不派发子任务，明确要求协作时再调用其他模型。两个档位均保留手动选择，不按额度或文字特征自动换模。
- 从已归档对话续聊时，项目、标题和时间跟随已确认的桌面续聊。过往消息仍保留在原对话。项目优先使用手动归属和 Codex 的原生归属。多个项目共用同一目录时，优先匹配唯一的主目录。可在「项目 → 未归类」按来源筛选。

## 查看额度与积分

在侧栏或对话输入框下方点「额度与积分」。GPT 一栏显示 Codex 套餐的剩余额度、重置时间和可用积分，Gemini 一栏只显示 Antigravity 返回的 Gemini 模型组。时间按本机时区显示。积分到期日与套餐重置时间分开显示，服务未返回的数据会标明未知。点击刷新可以重新查询。后台标签页会暂停轮询。

- Fusion 在本机通过 [Codex App Server](https://learn.chatgpt.com/docs/app-server) 的 `account/rateLimits/read` 和 [Antigravity CLI](https://antigravity.google/docs/cli/commands/usage/) 的 `agy usage --json` 只读查询。需要对应的已登录客户端。没有读数时会说明原因，不用 CLI 安装状态推算用量。
- 套餐和积分分别判断。套餐用完但仍有可用积分时，GPT 仍可使用。服务明确限制消费，或确认套餐和积分均不可用时，才会标记 GPT 不可用。分工提示不含账号标识和具体积分余额。

### 为自己的套餐设置智能检测

打开「额度与积分 → 模型调度」，核对 ChatGPT 套餐，选择调度策略并打开「智能检测」。开关默认关闭，也可从新对话的推荐入口设置。设置保存在本机 Fusion Hub 并同步到浏览器和原生窗口，同时对齐后端分工建议，适用于 Fusion 普通对话。只返回 Pro 时可手动指定档位，无法识别的套餐默认采用智能均衡。手动指定只影响建议，不改变订阅或解锁模型。

| 套餐 | 默认建议 | 轻量任务如何处理 |
| --- | --- | --- |
| Free、Go | 极致节省 | 翻译、改写、简短解释等优先用 DeepSeek，条件合适时可用轻量 GPT |
| Plus | 额度优先 | 平时只分流翻译、润色等轻任务，套餐紧张时再分流简短解释等普通文字 |
| Pro 100 | 智能均衡 | 轻量改写优先 DeepSeek，其他工作沿用原主控 |
| Pro 200 | 性能优先 | 平时保留主控，套餐紧张时才考虑把轻量文字交给 DeepSeek |
| Pro 500 | 原生优先 | 保留主控，遇到确认不可用或附件不兼容时尝试其他节点 |

- 可以单独更改策略。「自定义」可为轻量文字指定当前主控、轻量 GPT、DeepSeek 或 Gemini。智能检测按本机文字规则、附件、节点和额度选择本轮模型，无需调用分类模型。图片不会自动交给纯文字的豆包 CLI。实际调用仍需对应客户端已登录。
- 不依赖 Astra。选择轻量 GPT 会检查本机 Codex 目录，优先使用已列出的 Luna，当前为 Astra 时也可用目录中的 Sol。只影响这一轮。原来手选的模型或档位已从目录移除时，按提示在「模型设置」重新选择。
- 套餐余量不超过 10% 时视为紧张。所有主额度窗口均剩余至少 25%，且其中一个在 30 分钟内重置时，前三种策略会暂时保留当前 GPT。读数过期或未知时不会据此换模型。
- 套餐用完但积分可用时，「按策略选择」只会为极致节省和额度优先分流更多轻量文字，代码、图片和复杂任务仍可继续用 GPT。手选「尽量保留积分」后，这些任务也会优先尝试有额度的 Gemini。选「可继续用 GPT」可取消额外分流。没有合适的替代节点时仍可能使用 GPT，输入框会提示可能扣积分。
- 点输入框内的模型名称可手动切换。手选会固定当前对话的主控，选择「智能检测」或重新打开开关即可恢复。回复进行中也能选下一轮的模型，当前任务继续执行。普通对话保留各模型的署名和活动，切换时传递近期上下文。
- 这是选型建议，无法限制供应方扣费。GPT 套餐耗尽后，继续使用 GPT 可能消耗积分。Fusion 不会自动购买积分或兑换额度重置券。

## macOS 安装包

本版 DMG 适用于 Apple 芯片的 Mac（macOS 14 或更高版本），使用临时签名，尚未经过 Apple 公证。

打开 DMG，把 `Fusion.app` 拖到「应用程序」，再启动 Fusion。应用内置 Node.js、前端和 Hub，启动时会复用同端口已运行的 Fusion 服务，或启动内置服务。默认工作区是「文稿」，数据写入 `~/.fusion-hub/`。关闭窗口后，已启动的 Hub 会留在本机处理后台任务。

升级后若侧栏仍显示旧版本，说明应用复用了此前启动的 Hub。请先等任务结束，再重启原来的 Hub。若一直使用 DMG 安装的应用，可在重启 Mac 后打开新版 Fusion。使用源码启动的服务需要同步更新源码并重新构建前端。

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

在普通对话的「更多对话操作」中选择「继续原生 Codex」，可以在当前页续接已有的原生会话，也可以随时返回对话记录。完整的「Codex 工作台」在左侧「工作区工具」里。工作台通过本机 Codex CLI 的 [App Server](https://learn.chatgpt.com/docs/app-server) 使用原对话 ID、工作目录和服务提供商。CLI 沿用本机配置和登录。

工作台可以协助你继续旧对话、查看实时活动与额度状态、应答权限请求、检查 Git 改动、暂存和撤回暂存，以及创建工作树。新建对话直接说需求，非 Ultra / 持续档会自动注入 Fusion 分工与额度建议，按任务和项目规则决定分工；Ultra 与持续档保留原生推理行为。各模型在原对话里署名汇报，展开活动可以查看实际记录的命令和文件。简单问题由主控直接回答。工作流里的「双模型核对」供需要第二份判断时使用，Antigravity 和 DeepSeek 分别检查，Codex 汇总。

桌面端专有插件、浏览器与 Computer Use 仍取决于本机 Codex 客户端和 App Server 暴露的接口。原生会话可从两边打开，同一会话有任务运行时请在发起任务的客户端操作。

## 定时任务

打开左侧「定时任务」，或在现有 Fusion 对话里打开日历按钮。任务投递到选定对话，可选择单次或重复计划、明确的时区，以及跟随对话主控或指定节点。列表支持暂停、立即执行和查看每次运行。调度需要本机 Fusion Hub 运行，离线期间的重复任务在恢复服务后按调度策略合并处理。

## 扩展模型

在 Codex 工作台打开「扩展模型」，或者从 Fusion 对话右上角的「更多」打开「扩展模型」，让新会话的提示与回复同步到对应的 Fusion 对话。Fusion 通过 [ACP](https://agentclientprotocol.com/protocol/v1/overview) 接入 [XpressClaw 运行器清单](https://github.com/XpressAI/xpressclaw/blob/9f6f0cd302d03152d2a8174af5cf31b949b7b082/harnesses/runner-versions.json) 中的 17 个运行器，包括 Claude Code、GitHub Copilot、OpenCode、Kimi 和 Qwen。一个运行器可以暴露多个模型，实际可选项由该运行器返回。

每个运行器使用对应的本机 ACP 可执行文件及该工具的登录状态。页面会显示运行器命令及可选的环境变量覆盖。已安装、已连接及实际收到回复分别显示。跨连接继续原会话需要运行器支持 `session/load`。

工作台也支持重命名、归档和恢复 Codex 对话。需要并行尝试时，可以复制同一上下文到分支对话。

## 自动同步对话

Fusion 扫描 Codex、Claude Code、Antigravity 和豆包 CLI 可读取的本机历史，按原始会话 ID 增量导入。「对话历史」显示来源与后台进度。打开一个对话时会优先检查该对话及已关联的原始记录；来源较慢时先显示本机已有消息，完成后自动更新。仍在补录的历史会分批处理。Codex 的分支历史按原生日志引用拼接；只有会话索引可读时，保留原会话入口并标记消息状态。子代理活动留在原会话，云端独有的会话需要原客户端提供可读记录。

在 Fusion 对话中，点击回形针、粘贴或拖入图片可在发送前预览。Codex 与支持图片的 Antigravity CLI 会收到图片数据，豆包 CLI 当前接收文字。Codex 历史中还可以恢复有原始数据的图片。Fusion 发起的嵌套派发记录和同步插件事件按任务编号回到发起的对话，底层原生会话仍各自保存。

## 插件互通

在「插件互通」输入本地插件包目录，可以检查 Codex、Claude Code 和 Agent Plugins 清单、技能以及 MCP 传输类型。也可读取本机 Codex 已安装插件以及 MCP 实际返回的工具和授权状态。

可复用的部分包括技能文件和 MCP 服务。两端各自声明插件清单、设置运行环境和登录授权。对依赖专属连接器、浏览器、钩子或平台界面的插件，需要按客户端适配。检查入口只读取结构和名称。参考 [OpenAI 插件打包](https://developers.openai.com/plugins/build/plugins)、[Claude 插件清单](https://code.claude.com/docs/en/plugins/manifest-reference) 和 [Claude 插件移植指引](https://developers.openai.com/plugins/guides/submit-claude-plugin)。

## 在 Codex 中启用自动分工

1. 用原生 Codex 登录 ChatGPT，再从 Fusion 源码目录运行 `./start-fusion.sh`。macOS 可运行 `./macos/install-codex-gateway.sh` 启用后备网关，默认监听 8937。
2. 想在 Codex 的同一个选择器里使用官方模型和 Fusion，可将下方提供商与 MCP 配置合并到现用配置，将 `model_provider` 设为 `fusion`，保留你日常使用的 `model`。备份后移除旧版 Fusion 使用的 `model_catalog_json`，让 Codex 走动态目录。想用独立入口，也可将配置写进 `~/.codex/fusion.config.toml`，另设 `model = "fusion-omni"` 再执行 `codex -p fusion`。设置了 `CODEX_HOME` 时用该目录。

~~~toml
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
~~~

3. 把 Node.js 与 Fusion 源码路径替换成实际路径。未装后备网关时，将提供商的 8937 改为 Hub 端口。重新打开 Codex 或刷新模型列表，确认当前账号的官方模型和「Fusion 全模型协同」都能选择。目录每次通过 Codex 原生刷新时向官方查询，开放范围取决于账号和 Codex 版本。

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

Antigravity 的桌面操作扩展和 macOS 改进发布在 [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use)。桌面操作沿用系统鼠标。Fusion 不再显示或同步模拟指针。

## 许可

Fusion 使用 [GNU GPL v3.0](LICENSE)。前端基于 [XpressClaw](https://github.com/XpressAI/xpressclaw)，并保留其许可和[第三方声明](THIRD_PARTY_NOTICES.md)。Fusion 使用 XpressClaw 的 Svelte 前端，由 Fusion Hub 提供接口。运行 Fusion 不需要构建或启动 XpressClaw 的 Rust 服务。Mac 应用和模型目录在本机生成，CLI、账号和个人项目数据由各自设备管理。
