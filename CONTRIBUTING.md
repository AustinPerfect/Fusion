# 贡献指南

欢迎提交修复、文档和功能改进。第一次使用可以按 [README 的源码安装步骤](README.md#从源码安装和启动)启动 Fusion。

## 报告问题

在 [GitHub Issues](https://github.com/AustinPerfect/Fusion/issues) 里说明你想完成什么、怎样看到这个问题，以及预期和实际结果。附上系统和 Node.js 版本、Fusion 提交号，以及相关 CLI 版本和已脱敏的日志或截图，方便复现。安全问题请走[私密报告流程](SECURITY.md)。

## 提交改进

1. Fork 仓库，从 `main` 创建分支。
2. 在一个 Pull Request 里解决一个清楚的问题。修改安装或使用流程时同步更新文档。
3. 在本机运行对应检查，打开受影响的页面或接口验证。会话同步与项目归类可以用示例数据复现。
4. 在 PR 描述里写清改动、验证结果和适用的平台。可以用截图说明界面变化，使用示例对话和目录。

## 本地检查

在仓库根目录执行。修改前端后，构建并用 README 的启动方式确认页面。修改 Hub 时，用 `node --check` 检查改过的 `.mjs` 文件，并验证对应 API 或 MCP 工具。

~~~sh
npm --prefix xpressclaw/frontend ci
npm --prefix xpressclaw/frontend run check
npm --prefix xpressclaw/frontend run build
node --check fusion-hub/src/server.mjs
~~~

- `fusion-hub/src/` 包含本地服务、项目和历史同步、模型调度与 MCP。
- `xpressclaw/frontend/` 包含 Svelte 前端。
- `macos/` 包含原生窗口入口源码。

提交以仓库的 [GPL-3.0 许可](LICENSE)发布。涉及上游代码和素材时，请保留相关署名与许可声明。[第三方声明](THIRD_PARTY_NOTICES.md)
