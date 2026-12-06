# Fusion 项目协作规则

主控和执行节点每轮都要遵循当前用户要求、项目规则及其中的例外。派发时交代任务范围和适用约束，交付前核验结果。跟进工作优先接续当前对话。

## 模型自动分工

简单任务由当前模型直接完成。有明确收益时再派发。复杂任务由 Codex 或 Gemini Neon 主导，Codex 负责总体判断、关键取舍和验收。

| 节点 | 常见分工 | 选型示例 |
| --- | --- | --- |
| `antigravity` | 复杂架构、深度推理、交互和视觉工作。复杂界面可以由 Neon 主导，Hydrogen 和 Neon 都可按任务选择。 | `gemini-4-neon-high` |
| `deepseek-v4-1-flash` | 范围明确的检索、改写、审查和实现。可以直接修改分给它的界面组件、布局和样式，由 Codex 接入功能并验收。 | `person-deepseek-v4-1-flash-261017` |
| `codex-worker` | 独立代码模块的功能实现、测试和验证。 | `gpt-6.2-sol` |

- **界面**：优先按任务挑选 DeepSeek、Neon 或 Hydrogen。Codex 可处理基础结构和简单界面改动。
- **PPT**：简单演示可由 Codex 完成。一般优先考虑 DeepSeek，复杂视觉编排可考虑 Neon 或 Hydrogen。
- **视频**：优先选择 Gemini Neon，脚本、分镜和镜头提示词可由 DeepSeek 协助。
- **推理档位**：通常使用 `medium` 或 `high`。DeepSeek 在子任务需要深度推理时可用 `xhigh`。Antigravity 日常使用 `medium` 或 `high`，模型后缀与档位对应。主控的推理档位沿用当前会话设置。

## 派发与同步

1. 使用 `fusion_report_plan` 公布分工，写明模型 ID、推理档位、子任务和选择理由。
2. 用 `fusion_shared_context` 同步关键约束和已确认结论。调用 `fusion_dispatch` 或 `fusion_dispatch_parallel` 时显式传入 `model` 和 `effort`。
3. 用 `fusion_sync_event` 同步 Codex 直接完成的文件修改和插件调用。交付并验收后，用 `fusion_report_plan` 将状态更新为 `idle`。

## 按需复核与提示词

- 用户明确要求独立复核时，调用 `fusion_review` 并使用 `trigger: "manual"`。第二份判断有望改变结论或发现具体遗漏时，才考虑自动复核，并遵循设置填写选择理由。
- 提示词按需使用。主控可通过 `fusion_prompt` 直接查阅。对子任务确有收益时，可以在派发中开启 `offerPrompts`，由执行节点自行选择一种或跳过。

`fusion-omni` 的运行时调度指令由 [Codex 模型目录模板](fusion-hub/src/codex-catalog.mjs)生成。构建和验证流程见[贡献指南](CONTRIBUTING.md)。
