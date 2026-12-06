# Fusion

Fusion 是本机多模型协作工作台。它把 Codex、Antigravity 和豆包 CLI 的对话与工具操作放进统一界面，按项目整理，并提供一张可以交给模型修改的画布。

- 对话中直接显示可获取的命令、文件、网页、浏览器及插件活动。
- 读取 Codex 与 Antigravity 的本机项目目录，优先保留供应方的对话归属，再按工作目录归类。
- 通过豆包 CLI 的只读列表和导出命令同步历史。Fusion 使用已知工作目录和配置映射自动归类，其余对话可在「未归类」里分配项目。
- 画布支持形状、笔迹、连线、图层、选区交给模型和最多 160 个画布内指针。指针状态由 Fusion 在画布内同步。

## 启动

需要 Node.js 22.15 或更高版本。要调用某个模型或读取其历史，请先安装对应的 Codex、Antigravity 或豆包 CLI 并在本机登录。

~~~sh
npm --prefix xpressclaw/frontend ci
npm --prefix xpressclaw/frontend run build
FUSION_MODEL_CATALOG=off ./start-fusion.sh
~~~

启动后打开 [项目](http://127.0.0.1:8935/projects)。[控制面板](http://127.0.0.1:8935/dashboard)显示模型节点和协作记录。

当 CLI 不在 PATH 或默认安装目录时，可以设置 FUSION_CODEX_BIN、FUSION_AGY_BIN 和 FUSION_DOUBAO_BIN。FUSION_WORKSPACE 指定默认项目目录，FUSION_DATA_DIR 指定本机数据目录。用 FUSION_CODEX_SYNC=off 和 FUSION_PROVIDER_SYNC=off 可以暂停后台历史同步，用 FUSION_PROJECT_SYNC=off 可以暂停定时项目检查。

## 项目同步

项目目录定期更新到本机数据目录的 projects.json。「同步项目与对话」可以手动补录历史。这个文件的 manual、assignments 和 doubao 字段可以记录手工项目、对话归属与豆包会话映射。projects 字段保存同步后的索引。首次手工配置可以参考 [示例](projects.example.json)。

## 扩展

可以用 node fusion-hub/src/mcp-server.mjs 启动 Fusion MCP。服务默认使用本机 8935 端口，可通过 FUSION_HUB_URL 指向其他 Fusion 实例。各模型使用各自配置的插件。

Antigravity 的桌面操作扩展和 macOS 改进发布在 [Antigravity Computer Use](https://github.com/AustinPerfect/antigravity-computer-use)。画布指针与桌面操作是独立功能。

## 许可

Fusion 使用 GPL-3.0。前端基于 [XpressClaw](https://github.com/XpressAI/xpressclaw)，保留其 [许可](LICENSE) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。本仓库发布 Fusion 所需的前端与本地 Hub 源码。各模型 CLI、原生运行时与本机配置由使用者各自安装。
