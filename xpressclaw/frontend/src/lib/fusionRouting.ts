import type { UsageSnapshot } from './api';
import { defaults, routingPolicy, type RoutingPolicy } from './fusionPolicy';

export type CodexChoice = { id: string; efforts: string[]; defaultEffort: string | null };
export type Model = { id: string; model: string; available: boolean; effort?: string | null };
type Routing = UsageSnapshot['routing'] | null;
const textTask = /^(?:(?:请|帮我|麻烦|给我|先|再|直接|简单|一下|把|将|这段话|这句话|这段(?!话)|下面|以下|文字|内容|文本|文案|的|\s)*)(?:翻译|译成|翻成|润色|优化措辞|校对|改写|精简|摘录|提取要点|总结|整理成|写一段|写一封|起个标题|写个标题|列出要点|概括|纠错|改错别字)|^(?:please\s+)?(?:translate|proofread|rewrite|summari[sz]e|paraphrase|shorten)\b/i;
const toolsOrCode = /代码|编译|部署|调试|执行|运行|命令|仓库|网页|插件|文件|截图|视频|脚本|测试|上传|发布|发送|联网|搜索|打开|下载|浏览器|终端|调研|架构|重构|接口|修复|排查|数据库|https?:\/\/|\x60\x60\x60|\b(code|git|deploy|debug|script|file|test|plugin|browser)\b/i;
const namedModel = /codex|gpt|astra|\b(?:sol|luna)\b|gemini|antigravity|deepseek|neon|carbon|hydrogen|qwen|claude|豆包|深度求索|千问/i;

const simpleText = /^(?:请|帮我|麻烦|给我|简单|一下|用中文|这句话|这段话|\s)*(?:解释|介绍|举例|列举|写个|写一份|起草|回答|想几个|取个|换个|怎么说|你好|早上好)|^(?:please\s+)?(?:explain|describe|draft|write|hello)\b/i;
const complexTask = /深入|复杂|推理|数学|证明|分析|方案|审计|合同|诊断|算法|设计|实现|开发|修改|工程|项目|\b(?:design|implement|develop|calculate|proof|refactor|analyze)\b/i;

export function supported(choice: Pick<Model, 'model' | 'effort'>, choices?: CodexChoice[] | null) {
	return !choices || choices.some(c => c.id === choice.model &&
		(!choice.effort || choice.effort === 'auto' || c.efforts.includes(choice.effort)));
}

// Choose locally before sending. No prompt goes to a classifier or another provider for scoring.
export function detectLead(models: Model[], current: string, text: string, hasImages: boolean,
	routing: Routing, policy: RoutingPolicy = routingPolicy(defaults, undefined, routing), choices?: CodexChoice[] | null) {
	const original = models.find(m => m.id === current);
	if (current === 'codex-worker' && original?.model.startsWith('gpt-') &&
		['ultra', 'persistent'].includes(original.effort ?? '')) return original;
	const codex = models.find(m => m.available && m.id === 'codex-worker');
	const gpt = routing?.gpt !== 'empty' && codex && supported(codex, choices) ? codex : undefined;
	const gemini = routing?.gemini === 'empty' ? undefined :
		models.find(m => m.available && m.id === 'antigravity' && m.model.startsWith('gemini-'));
	const ds = hasImages ? undefined : models.find(m => m.available && m.id === 'deepseek-v4-1-flash' && /deepseek/i.test(m.model));
	const prompt = text.trim();
	const tools = toolsOrCode.test(prompt);
	const canUseGemini = routing?.gemini === 'ok' || routing?.gemini === 'low' ? gemini : undefined;
	const capable = gpt ?? gemini;
	const onCodex = current === 'codex-worker';
	if (hasImages && current === 'deepseek-v4-1-flash') return capable;
	if (namedModel.test(prompt)) return undefined;
	// A removed explicit model needs correction, not a silent cross-provider handoff.
	if (onCodex && codex && !supported(codex, choices) && choices?.length) return undefined;
	if (onCodex && choices?.length === 0) return gemini ?? (!tools ? ds : undefined);
	if (!original?.available) return capable ?? (!tools ? ds : undefined);
	if (current === 'codex-worker' && routing?.gpt === 'empty') return canUseGemini ?? (!tools ? ds : undefined);
	if (current === 'antigravity' && original.model.startsWith('gemini-') && routing?.gemini === 'empty') {
		return (routing.prefer === 'codex-worker' ? gpt : undefined) ?? (!tools ? ds : undefined);
	}
	if (current === 'deepseek-v4-1-flash' && tools) return capable;
	if (!hasImages && !prompt) return undefined;
	const plainText = !hasImages && !tools && !complexTask.test(prompt);
	const simple = plainText && textTask.test(prompt);
	const basic = simple || (plainText && prompt.length <= 600 && simpleText.test(prompt));
	if (!basic) return onCodex && policy.preserveCredits === 'all' ? canUseGemini : undefined;
	const lightChoice = choices?.find(c => /^gpt-[\d.]+-luna$/.test(c.id)) ??
		(gpt?.model.endsWith('-astra') ? choices?.find(c => /^gpt-[\d.]+-sol$/.test(c.id)) : undefined);
	const lightGpt = gpt && lightChoice && !gpt.model.endsWith('-luna') && !['ultra', 'persistent'].includes(gpt.effort ?? '')
		? { ...gpt, model: lightChoice.id, effort: lightChoice.efforts.includes('medium') ? 'medium' : lightChoice.defaultEffort }
		: gpt?.model.endsWith('-luna') ? gpt : undefined;
	const { mode, tight, relax } = policy;
	if (onCodex && policy.preserveCredits !== 'off') return ds ?? canUseGemini ?? lightGpt;
	if (mode === 'custom') {
		if (!simple) return undefined;
		return { current: undefined, codex: lightGpt, gemini, deepseek: ds }[policy.light];
	}
	if (mode === 'native' || (onCodex && relax)) return undefined;
	if (mode === 'performance') return onCodex && tight && simple ? ds : undefined;
	if (mode === 'balanced') return simple ? ds : undefined;
	if (mode === 'economy' || simple || (onCodex && tight)) {
		return ds ?? (onCodex ? (tight && canUseGemini ? canUseGemini : lightGpt) : undefined);
	}
	return undefined;
}
