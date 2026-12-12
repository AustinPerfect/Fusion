import backlogProcessorYaml from './templates/backlog-processor.yaml?raw';
import blankYaml from './templates/blank.yaml?raw';
import codeReviewYaml from './templates/code-review.yaml?raw';
import goalLoopYaml from './templates/goal-loop.yaml?raw';
import repositoryCaretakerYaml from './templates/repository-caretaker.yaml?raw';
import requirementsSpecificationYaml from './templates/requirements-specification.yaml?raw';
import chooseBestYaml from './templates/choose-best.yaml?raw';

export type WorkflowTemplateId =
	| 'goal-loop'
	| 'code-review'
	| 'repository-caretaker'
	| 'backlog-processor'
	| 'requirements-specification'
	| 'choose-best';

export interface WorkflowTemplateDefinition {
	id: WorkflowTemplateId | 'blank';
	title: string;
	description: string;
	defaultName: string;
	apiDescription: string;
	roleGuidance: string;
	yaml: string;
	schedule?: {
		defaultCron: string;
		description: string;
	};
}

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplateDefinition[] = [
	{
		id: 'goal-loop',
		title: '目标迭代',
		description: '在设定范围内分步执行和验证，直到节点确认目标完成。',
		defaultName: '目标迭代',
		apiDescription: '在有限轮次内执行并验证结果。',
		roleGuidance: '每次运行选择一个执行节点，可跨项目复用。',
		yaml: goalLoopYaml,
	},
	{
		id: 'code-review',
		title: '实现与代码检查',
		description: '通过草稿 PR 实现方案，由另一模型检查后等待人工反馈。',
		defaultName: '代码复核流程',
		apiDescription: '实现、代码检查和人工验收的工作流。',
		roleGuidance: '选择实现节点和复核节点。双方通过草稿 PR 交接，可各自在独立目录工作。',
		yaml: codeReviewYaml,
	},
	{
		id: 'repository-caretaker',
		title: '定期维护代码仓库',
		description: '定期检查 CI、依赖、安全和文档，报告状态及阻塞。',
		defaultName: '定期维护',
		apiDescription: '定期检查仓库运行情况，给出维护建议。',
		roleGuidance: '选择负责定期检查的节点及其仓库与工具。手动运行时可另选执行节点。',
		yaml: repositoryCaretakerYaml,
		schedule: {
			defaultCron: '0 9 * * 1',
			description: '每周一 09:00，使用服务端时间。',
		},
	},
	{
		id: 'backlog-processor',
		title: '定期处理待办事项',
		description: '从已配置的问题跟踪服务取出一批待办，排序、处理并总结。',
		defaultName: '待办处理',
		apiDescription: '分批处理待办事项，支持不同的问题跟踪服务。',
		roleGuidance: '选择已通过 MCP 接入 GitHub、Jira、Linear 等问题跟踪服务的节点。',
		yaml: backlogProcessorYaml,
		schedule: {
			defaultCron: '0 9 * * 1-5',
			description: '每个工作日 09:00，使用服务端时间。',
		},
	},
	{
		id: 'requirements-specification',
		title: '从需求到详细规格',
		description: '收集背景，起草设计，请另一模型核对假设并形成可执行规格。',
		defaultName: '详细规格',
		apiDescription: '将需求分析与核对结果汇总成详细规格。',
		roleGuidance: '一名节点起草，一名节点独立质疑。适用于代码库和其他资料。',
		yaml: requirementsSpecificationYaml,
	},
	{
		id: 'choose-best',
		title: '并行尝试与择优',
		description: '用统一标准验证两个方案，选出更合适的实现，再复核后续改进。',
		defaultName: '方案择优',
		apiDescription: '独立实现、统一验证、择优并输出依据。',
		roleGuidance: '分配协调、两项实现和验收角色。各候选方案在独立目录执行，最后由验收节点验证选中的方案。',
		yaml: chooseBestYaml,
	},
] as const;

export const BLANK_WORKFLOW_TEMPLATE: WorkflowTemplateDefinition = {
	id: 'blank',
	title: '空白模板',
	description: '从一个可执行步骤开始，在编辑器中按需扩展。',
	defaultName: '新工作流',
	apiDescription: '一个可复用的工作流。',
	roleGuidance: '每次运行可选择不同执行节点，供多个项目复用。',
	yaml: blankYaml,
};

export function workflowTemplate(id: WorkflowTemplateDefinition['id']): WorkflowTemplateDefinition {
	if (id === 'blank') return BLANK_WORKFLOW_TEMPLATE;
	const definition = WORKFLOW_TEMPLATES.find((candidate) => candidate.id === id);
	if (!definition) throw new Error(`Unknown workflow template: ${id}`);
	return definition;
}

export function uniqueWorkflowName(base: string, existingNames: ReadonlySet<string>): string {
	if (!existingNames.has(base)) return base;
	let suffix = 2;
	while (existingNames.has(`${base} ${suffix}`)) suffix += 1;
	return `${base} ${suffix}`;
}

export function renderWorkflowTemplate(
	definition: WorkflowTemplateDefinition,
	name: string,
	options: { scheduleAgentId?: string; scheduleCron?: string } = {},
): string {
	const slug = name.trim().toLowerCase().replace(/\s+/g, '-');
	let yaml = definition.yaml.replaceAll('__WORKFLOW_NAME__', JSON.stringify(slug));
	if (!definition.schedule) return yaml;

	const scheduleAgentId = options.scheduleAgentId?.trim();
	if (!scheduleAgentId) throw new Error('请选择自动运行的执行节点。');
	const scheduleCron = options.scheduleCron?.trim() || definition.schedule.defaultCron;
	yaml = yaml
		.replaceAll('__SCHEDULE_AGENT_ID__', JSON.stringify(scheduleAgentId))
		.replaceAll('__SCHEDULE_CRON__', JSON.stringify(scheduleCron));
	return yaml;
}
