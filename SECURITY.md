# 安全问题报告

## 私密提交

在 [Fusion 的 GitHub Security Advisories](https://github.com/AustinPerfect/Fusion/security/advisories) 登录后，选择 **Report a vulnerability**，把问题私密提交给仓库维护者。普通功能错误、安装和使用问题可在 [GitHub Issues](https://github.com/AustinPerfect/Fusion/issues) 讨论。[GitHub 私密报告说明](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately)

提交报告时可以附上这些信息。

- Fusion 的提交号、操作系统、Node.js 版本和涉及的 CLI 版本。
- 受影响的功能、发现问题的条件、观察到的结果和可能影响。
- 已脱敏的日志、截图或示例数据。请用占位符替代凭据、私人对话和本机路径。

维护者通过同一条私密报告跟进核实，并与报告者协调修复和披露。当前 `main` 分支是核实基线。

## 本机运行范围

Fusion 默认监听 `127.0.0.1:8935`，面向同一台电脑上的浏览器和模型 CLI。保持服务监听本机回环地址。验证问题时请使用你有权操作的环境和测试数据。
