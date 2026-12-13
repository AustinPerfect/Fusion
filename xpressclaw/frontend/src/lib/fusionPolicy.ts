import type { UsageAccountReport, UsageSnapshot } from './api';

export const planNames = {
	auto: '自动识别', free: 'Free', go: 'Go', plus: 'Plus',
	pro100: 'Pro 100', pro200: 'Pro 200', pro500: 'Pro 500',
};
export const modes = {
	auto: '跟随套餐', economy: '极致节省', save: '额度优先', balanced: '智能均衡',
	performance: '性能优先', native: '原生优先', custom: '自定义',
};
export const lightOptions = { current: '当前主控', codex: '轻量 GPT', deepseek: 'DeepSeek', gemini: 'Gemini' };
export const creditOptions = { follow: '按策略选择', prefer: '尽量保留积分', allow: '可继续用 GPT' };
export type Preferences = {
	plan: keyof typeof planNames;
	mode: keyof typeof modes;
	light: keyof typeof lightOptions;
	credits: keyof typeof creditOptions;
};
type Plan = Exclude<Preferences['plan'], 'auto'> | 'pro' | 'unknown';
type Mode = Exclude<Preferences['mode'], 'auto'>;
export const defaults: Preferences = { plan: 'auto', mode: 'auto', light: 'current', credits: 'follow' };
const recommendations: Record<Plan, Mode> = {
	free: 'economy', go: 'economy', plus: 'save', pro100: 'balanced', pro200: 'performance',
	pro500: 'native', pro: 'balanced', unknown: 'balanced',
};
export const descriptions: Record<Mode, string> = {
	economy: '普通文字尽量交给 DeepSeek 或轻量 GPT。代码和工具任务保留给原主控。',
	save: '翻译、润色等轻任务先用低成本模型。额度紧张时，普通文字也会分流。',
	balanced: '轻量改写优先用 DeepSeek，其他工作沿用当前主控。',
	performance: '优先沿用当前主控，套餐紧张时只分流轻量文字。',
	native: '沿用原模型。只有确认额度不可用、节点不可用或附件不兼容时才尝试其他节点。',
	custom: '为轻量文字指定首选模型。首选不可用时保留当前主控。',
};

export function readPreferences(raw: string | null): Preferences {
	try {
		const p = JSON.parse(raw || '{}');
		const valid = <T extends object>(options: T, key: unknown, fallback: keyof T): keyof T =>
			typeof key === 'string' && Object.hasOwn(options, key) ? key as keyof T : fallback;
		return {
			plan: valid(planNames, p.plan, 'auto'), mode: valid(modes, p.mode, 'auto'),
			light: valid(lightOptions, p.light, 'current'), credits: valid(creditOptions, p.credits, 'follow'),
		};
	} catch { return { ...defaults }; }
}

export function identifyPlan(label?: string | null): Plan {
	const key = (label || '').toLowerCase().replace(/^chatgpt[ _-]*/, '').replace(/[\s_$-]/g, '');
	return Object.hasOwn(recommendations, key) ? key as Plan : 'unknown';
}

export function routingPolicy(prefs: Preferences, account?: UsageAccountReport,
	route?: UsageSnapshot['routing'] | null, now = Date.now()) {
	const detected = identifyPlan(account?.status === 'available' ? account.plan_label : null);
	const plan = prefs.plan === 'auto' ? detected : prefs.plan;
	const mode = prefs.mode === 'auto' ? recommendations[plan] : prefs.mode;
	const windows = account?.windows.filter(w => w.summary) ?? [];
	// A near reset of one window does not cancel pressure on a second one.
	const relax = route?.gpt === 'ok' && route.gpt_allowance === 'ok' &&
		windows.every(w => (w.remaining_pct ?? 0) >= 25 && (!w.resets_at || Date.parse(w.resets_at) > now)) &&
		windows.some(w => !!w.resets_at && Date.parse(w.resets_at) - now <= 30 * 60_000);
	const tight = route?.gpt_allowance === 'low' || route?.gpt === 'low';
	const paid = route?.may_spend_credits === true && route.gpt === 'credits';
	const preserveCredits = !paid ? 'off' : prefs.credits === 'prefer' ? 'all' :
		prefs.credits === 'follow' && ['economy', 'save'].includes(mode) ? 'light' : 'off';
	return { detected, plan, recommended: recommendations[plan], mode, tight, relax, preserveCredits, light: prefs.light };
}
export type RoutingPolicy = ReturnType<typeof routingPolicy>;
