// Adapted from 数字生命卡兹克《都Agent时代了，我还是想分享给你这12个我最常用的Prompt》.
const prompts = [
	{ id: 'clarify', name: '苏格拉底式提问', category: '问清问题', when: '目标、事实或限制不明，且澄清会改变后续行动', method: '先查现有材料，区分事实、解释、偏好和目标。确定哪条未知信息最影响下一步。可以互动且现有材料无法判定时，一次问一个最关键的问题；否则写明合理假设后继续。' },
	{ id: 'two-levels', name: '双层解释法', category: '学习', when: '用户希望真正理解陌生或容易误解的概念', method: '先用具体情景或类比说明，再用准确术语解释机制、边界和类比失效之处。按用户需要补一两个自检问题。' },
	{ id: 'reverse-analysis', name: '反向拆解', category: '学习', when: '有明确范例，用户想知道为什么好用及如何借鉴', method: '先说明对象、目标和完成标准，再定位成品中影响结果的几项选择。提取能迁移的原则，并给一个可以独立尝试的练习。' },
	{ id: 'cross-axis', name: '横纵分析法', category: '学习', when: '需要系统研究一个对象并解释它与可比对象的差异', method: '沿时间找关键转折，沿同一标准横向比较。说明早期选择如何影响现状，标注证据、日期、推断和未核实处。' },
	{ id: 'fact-check', name: '事实核查', category: '学习', when: '材料有可核实的说法、数据或推断，准确性会影响结论', method: '逐项区分事实、推断和价值判断。用获准访问的一手来源核对日期、口径和上下文；为每条判断标出证据和不确定性，再检查事实是否支持原结论。' },
	{ id: 'expert-lenses', name: '专家会诊', category: '解决问题', when: '单一视角容易遗漏关键约束，且确实有互补的专业视角', method: '用两到三个互补视角分别提出路径、隐含假设和各自最担心的问题。交叉挑战后提炼共同点、分歧和会改变结论的证据。视角只是分析方式。' },
	{ id: 'first-principles', name: '第一性原理', category: '解决问题', when: '反复修补仍无进展，或现有做法依赖未经验证的假设', method: '列出确定的事实、目标、资源限制和可质疑的惯例。从确定的前提推导一个替代路径，并给可执行的首次验证。' },
	{ id: 'cross-domain', name: '跨领域借解', category: '解决问题', when: '常规解法已经用尽，且能明确问题的底层矛盾', method: '把问题改写成与领域无关的结构。从有依据的跨领域案例寻找相同机制，标出不可迁移的条件，再给一个小范围的可逆尝试。' },
	{ id: 'steelman', name: '双向钢人论证', category: '决策', when: '有两个现实可选、各有依据的方案，选择会影响后续投入', method: '为两方分别写出最强理由、适用条件和最难反驳的代价。指出什么事实或阈值会改变选择。若需要进一步验证，给出当前的条件式判断。' },
	{ id: 'small-experiment', name: '最小实验', category: '决策', when: '纸面分析不足以验证一条关键假设', method: '找出最影响选择、也能验证的一项假设。设计一个低成本、可逆的小实验，写清时限、成功指标、停止条件和开始动作。涉及外部操作时按实际授权执行。' },
	{ id: 'strengths', name: '挖掘隐藏天赋', category: '认识自己', when: '用户明确提出探索个人长处；已有具体经历或愿意进行对话', explicit: true, method: '回顾具体经历，辨认可重复的能力、动机和消耗模式。只用用户提供的事例支撑暂定判断，邀约验证，避免定性标签。' },
	{ id: 'life-design', name: '人生设计术', category: '认识自己', when: '用户明确提出探索人生或职业方向，且愿意投入多轮梳理', explicit: true, method: '区分现实约束和可设计的问题，整理用户重视的条件，提出几条不同的方向及其低成本原型。把选择留给用户。' },
];

export function listPrompts() {
	return prompts.map(({ id, name, category, when, explicit }) => ({ id, name, category, when, explicit: Boolean(explicit) }));
}

export function getPrompt(id) {
	return prompts.find((prompt) => prompt.id === id);
}

export function buildPromptOffer() {
	const recipes = prompts.map(({ name, when, method }) => `- ${name}（适用条件：${when}）：${method}`);
	return [
		'【可选分析提示词】',
		'仅对本次任务判断是否有一种方法能实质改善结果。简单任务直接完成；确有收益时最多选一种。用户对追问、时长和输出的约束始终优先。无需为选择方法再派发模型。仅当用户明确请求自我探索时才考虑个人类方法。',
		...recipes,
		'最后另起一行注明“提示词：所用方法的名称”或“提示词：未使用”。',
	].join('\n');
}
