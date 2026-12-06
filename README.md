# Fusion（Canary/The First Version）

Fusion 是本机多模型协作工作台。它把 Codex、Antigravity 和豆包 CLI 的对话与工具操作放进统一界面，自动根据模型特长分配模型，**省钱，高效，好用**。按项目整理，并且支持画布+多鼠标（此版本所会有很多bug）

- 对话中直接显示可获取的命令、文件、网页、浏览器及插件活动。
- 读取 Codex 与 Antigravity 的本机项目目录，优先保留供应方的对话归属，再按工作目录归类。
- 通过豆包 CLI 的只读列表和导出命令同步历史。Fusion 使用已知工作目录和配置映射自动归类，其余对话可在「未归类」里分配项目。
- 画布支持形状、笔迹、连线、图层、选区交给模型和最多 160 个画布内指针。指针状态由 Fusion 在画布内同步。

[模型分工规则](AGENTS.md#模型自动分工) · [贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [GPL-3.0 许可](LICENSE)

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
FUSION_MODEL_CATALOG=off ./start-fusion.sh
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

### 常见启动问题

- **端口占用**。如果终端出现 `EADDRINUSE`，用 `FUSION_PORT=8936 FUSION_MODEL_CATALOG=off ./start-fusion.sh` 改用 8936 端口，再打开对应的本机地址。
- **脚本缺少执行权限**。如果终端显示 `permission denied`，用 `FUSION_MODEL_CATALOG=off bash ./start-fusion.sh` 启动。
- **浏览器只显示 API 服务提示**。在源码根目录重跑 `npm --prefix xpressclaw/frontend run build`，确认生成了 `xpressclaw/frontend/build/index.html`。
- **终端找不到 Node.js，或无法加载 `node:sqlite`**。先检查 `node --version`，将当前终端切换到 Node.js 22.15 或更高版本。
- **节点显示不可用**。在当前终端确认相应 CLI 的路径和登录状态，重启 Fusion 后到控制面板查看该节点。

## 本机数据与项目同步

Fusion 默认把状态和项目索引保存在 `~/.fusion-hub/`。用 `FUSION_DATA_DIR` 可以指定其他数据目录。用 `FUSION_WORKSPACE` 可以指定默认工作目录，默认是启动脚本所在的源码目录。

项目目录定期更新到数据目录下的 `projects.json`。「同步项目与对话」可以手动补录历史。文件里的 `manual`、`assignments` 和 `doubao` 字段分别记录手工项目、对话归属与豆包会话映射。首次手工配置可以参考 [示例](projects.example.json)。

如果首次启动时想先查看界面，可以暂时关闭两组后台历史同步。用 `FUSION_PROJECT_SYNC=off` 可以暂停定时项目检查。

~~~sh
FUSION_MODEL_CATALOG=off FUSION_CODEX_SYNC=off FUSION_PROVIDER_SYNC=off ./start-fusion.sh
~~~

## 在 Codex 中使用 Fusion 工具（可选）

先启动 Hub。在 Fusion 源码根目录里执行下面的命令，将本仓库的 MCP 服务注册到本机 Codex。重新打开 Codex 后，Fusion 工具可用于任务派发和共享上下文。[Codex MCP 配置文档](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

~~~sh
codex mcp add fusion-hub --env FUSION_MODEL_CATALOG=off -- "$(command -v node)" "$PWD/fusion-hub/src/mcp-server.mjs"
codex mcp list
~~~

如果 Hub 使用 8936 端口，在 `codex mcp add` 命令的 `--` 之前同时加上 `--env FUSION_HUB_URL=http://127.0.0.1:8936` 和 `--env FUSION_PORT=8936`。各模型使用各自配置的插件。

Antigravity 的桌面操作扩展和 macOS 改进发布在 [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use)。画布指针与桌面操作是独立功能。

## 许可

Fusion 使用 [GNU GPL v3.0](LICENSE)。前端基于 [XpressClaw](https://github.com/XpressAI/xpressclaw)，并保留其许可和[第三方声明](THIRD_PARTY_NOTICES.md)。本仓库发布 Fusion 所需的前端与本地 Hub 源码。各模型 CLI、原生运行时与本机配置由使用者各自安装。
