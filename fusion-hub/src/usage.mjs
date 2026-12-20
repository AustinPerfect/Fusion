import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { executables } from './executables.mjs';

const exec = promisify(execFile);
const LOW = 10;
const definitions = {
	codex: { id: 'codex-local', provider_label: 'GPT · Codex', harness: 'Codex' },
	antigravity: { id: 'antigravity-local', provider_label: 'Gemini', harness: 'Antigravity' },
	'deepseek-harness': { id: 'deepseek-doubao-local', provider_label: 'DeepSeek', harness: '豆包 CLI' },
};

function report(provider, now, error = null) {
	return { ...definitions[provider], provider, fetched_at: now, observed_at: error ? null : now,
		status: error ? 'unavailable' : 'available', windows: [], balances: [], details: [], error };
}

function numeric(value) {
	if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
	return Number.isFinite(Number(value)) ? Number(value) : null;
}

function timestamp(value) {
	const n = numeric(value);
	const date = new Date(n != null ? n * (n < 1e12 ? 1000 : 1) : typeof value === 'string' ? value : NaN);
	return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date.toISOString() : null;
}

function windowReport(id, label, mins, remaining, reset, summary = true) {
	const pct = remaining != null && remaining >= 0 && remaining <= 100 ? remaining : null;
	return {
		id, label, short_label: mins === 300 ? '5h' : mins === 10080 ? '周' : label, summary,
		duration_seconds: mins ? mins * 60 : null, resets_at: timestamp(reset),
		remaining_pct: pct, used_pct: pct == null ? null : 100 - pct,
		tone: pct == null ? 'default' : pct === 0 ? 'danger' : pct <= LOW ? 'warning' : 'ok',
	};
}

export function codexQuota(data, now) {
	const account = report('codex', now);
	const buckets = data?.rateLimitsByLimitId;
	const main = buckets?.codex ?? Object.values(buckets || {}).find(b => b?.limitId === 'codex') ?? data?.rateLimits;
	if (!main) return report('codex', now, '未获取 GPT 额度，请检查 Codex 登录状态。');
	const plan = main.planType ?? data.rateLimits?.planType;
	account.plan_label = typeof plan === 'string' ? plan : null;
	account.spending_blocked = main.spendControlReached === true;
	account.allowance_blocked = data.ordinaryUsageAllowed === false || account.spending_blocked;
	const entries = [[main.limitId || 'codex', main], ...Object.entries(buckets || {})
		.filter(([key, bucket]) => bucket && key !== (main.limitId || 'codex') && bucket !== main)];
	for (const [key, bucket] of entries) {
		for (const name of ['primary', 'secondary']) {
			const w = bucket[name];
			if (!w) continue;
			const mins = numeric(w.windowDurationMins);
			const label = mins === 300 ? '5 小时' : mins === 10080 ? '每周' : mins ? mins + ' 分钟' : name === 'primary' ? '主额度' : '附加额度';
			const used = numeric(w.usedPercent);
			account.windows.push(windowReport(key + '-' + name,
				bucket === main ? label : (bucket.limitName || key) + ' · ' + label,
				mins, used == null ? null : 100 - used, w.resetsAt, bucket === main));
		}
	}
	// Reset vouchers and recurring allowance resets are unrelated to the paid credit balance.
	const credits = main.credits ?? data.rateLimits?.credits;
	if (credits) {
		const balance = numeric(credits.balance);
		account.balances.push({
			id: 'codex-credits', label: '可用积分', unit: 'credits',
			remaining: credits.unlimited ? null : balance, unlimited: credits.unlimited === true,
			has_credits: typeof credits.hasCredits === 'boolean' ? credits.hasCredits : null,
			expires_at: timestamp(credits.expiresAt), tone: balance === 0 && !credits.unlimited ? 'warning' : 'default',
		});
	}
	if (!account.windows.length && !credits && !account.allowance_blocked) return report('codex', now, 'Codex 未返回额度信息。');
	return account;
}

export function geminiQuota(data, now) {
	const groups = data?.command?.data?.groups ?? data?.groups;
	const account = report('antigravity', now);
	for (const group of Array.isArray(groups) ? groups : []) {
		if (!Array.isArray(group?.buckets)) continue;
		const gemini = /\bgemini\b/i.test(group.name || '');
		for (const b of group.buckets) {
			if (!b || (!gemini && !/^gemini-/i.test(b.id))) continue;
			const mins = b.window === 'weekly' ? 10080 : b.window === '5h' ? 300 : null;
			const label = mins === 300 ? '5 小时' : mins === 10080 ? '每周' : b.name || '模型额度';
			const fraction = numeric(b.remaining_fraction);
			const prefix = /^gemini models?$/i.test(group.name) || !gemini ? '' : group.name + ' · ';
			account.windows.push(windowReport(b.id || 'gemini-' + account.windows.length, prefix + label, mins,
				fraction == null ? null : fraction * 100, b.reset_time));
		}
	}
	account.windows.sort((a, b) => (a.duration_seconds || Infinity) - (b.duration_seconds || Infinity));
	if (!account.windows.length) return report('antigravity', now, 'Antigravity 未返回 Gemini 额度。');
	return account;
}

function pressure(account, now) {
	if (account?.status !== 'available') return 'unknown';
	if (account.allowance_blocked) return 'empty';
	const current = account.windows.filter(w => w.summary && w.remaining_pct != null
		&& (!w.resets_at || Date.parse(w.resets_at) > now));
	const lowest = Math.min(...current.map(w => w.remaining_pct));
	if (lowest === 0) return 'empty';
	if (lowest <= LOW) return 'low';
	return current.length && current.length === account.windows.filter(w => w.summary).length ? 'ok' : 'unknown';
}

const PLAN_VALUES = new Set(['auto', 'free', 'go', 'plus', 'pro100', 'pro200', 'pro500']);
const MODE_VALUES = new Set(['auto', 'economy', 'save', 'balanced', 'performance', 'native', 'custom']);
const LIGHT_VALUES = new Set(['current', 'codex', 'deepseek', 'gemini']);
const CREDIT_VALUES = new Set(['follow', 'prefer', 'allow']);

export const DEFAULT_ROUTING_PREFERENCES = {
	smartDetection: false,
	plan: 'auto',
	mode: 'auto',
	light: 'current',
	credits: 'follow',
	configured: false,
};

export function sanitizeRoutingPreferences(input, fallback = DEFAULT_ROUTING_PREFERENCES) {
	const base = { ...DEFAULT_ROUTING_PREFERENCES, ...(fallback || {}) };
	if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
	const pick = (allowed, value, def) => (typeof value === 'string' && allowed.has(value) ? value : def);
	const next = {
		smartDetection: typeof input.smartDetection === 'boolean' ? input.smartDetection : Boolean(base.smartDetection),
		plan: pick(PLAN_VALUES, input.plan, base.plan),
		mode: pick(MODE_VALUES, input.mode, base.mode),
		light: pick(LIGHT_VALUES, input.light, base.light),
		credits: pick(CREDIT_VALUES, input.credits, base.credits),
		configured: typeof input.configured === 'boolean'
			? input.configured
			: Boolean(base.configured || input.plan !== undefined || input.mode !== undefined || input.light !== undefined || input.credits !== undefined),
	};
	return next;
}

// Only this qualitative signal is passed to a lead. No balance, account ID or raw CLI output.
export function quotaRouting(accounts, now = Date.now(), prefs = null) {
	const codex = accounts.find(a => a.provider === 'codex');
	const allowance = pressure(codex, now);
	const gemini = pressure(accounts.find(a => a.provider === 'antigravity'), now);
	const credits = codex?.balances.find(b => b.unit === 'credits');
	const expired = credits?.expires_at && Date.parse(credits.expires_at) <= now;
	const available = credits && !expired && (credits.unlimited || (credits.has_credits !== false &&
		(credits.remaining == null ? credits.has_credits === true : credits.remaining > 0)));
	const depleted = expired || credits?.has_credits === false || (credits?.remaining != null && credits.remaining <= 0);
	// ordinaryUsageAllowed describes the plan only. Credits are a separate source of capacity.
	let gpt = allowance;
	if (codex?.spending_blocked) gpt = 'empty';
	else if (allowance === 'empty') gpt = available ? 'credits' : depleted ? 'empty' : 'unknown';
	else if (allowance === 'low' && available) gpt = 'ok';
	let prefer = null;
	const paidCredits = gpt === 'credits' && !credits?.unlimited;
	if (gpt === 'empty' && ['ok', 'low'].includes(gemini)) prefer = 'antigravity';
	else if (paidCredits && prefs?.credits === 'prefer' && ['ok', 'low'].includes(gemini)) prefer = 'antigravity';
	if (gemini === 'empty' && ['ok', 'low', 'credits'].includes(gpt)) prefer = 'codex-worker';
	const reasons = [];
	if (gpt === 'credits') {
		if (credits.unlimited) reasons.push('GPT 可继续使用，积分不限量。');
		else if (prefs?.credits === 'prefer') reasons.push('GPT 套餐已用完且已设置尽量保留积分，适合的任务优先使用 Gemini 或 DeepSeek。');
		else if (prefs?.credits === 'allow') reasons.push('GPT 套餐已用完，已允许继续使用可用积分。');
		else reasons.push('GPT 仍可用，继续使用可能扣积分。');
	}
	if (codex?.spending_blocked) reasons.push('GPT 已达到消费限制。');
	else if (gpt === 'empty') reasons.push('GPT 暂无可用套餐额度或积分。');
	if (gemini === 'empty') reasons.push('Gemini 暂无可用额度。');
	if (prefer && !(paidCredits && prefs?.credits === 'prefer')) {
		reasons.push('可用' + (prefer === 'antigravity' ? ' Gemini' : ' GPT') + ' 处理适合的任务。');
	}
	if (gpt === 'unknown' || gemini === 'unknown') reasons.push('未确认的余量不作为换模型的依据。');
	return { gpt, gemini, gpt_allowance: allowance, prefer, may_spend_credits: paidCredits, advice: reasons.join('') };
}

async function fetchCodex() {
	const { readCodexRateLimits } = await import('./codex-native.mjs');
	return readCodexRateLimits();
}
async function fetchGemini() {
	const { stdout } = await exec(executables.agy, ['usage', '--json'], {
		timeout: 9500, maxBuffer: 1024 * 1024, env: { ...process.env, NO_COLOR: '1' },
	});
	return JSON.parse(stdout);
}

export function createUsageReader({ readCodex = fetchCodex, readGemini = fetchGemini, clock = Date.now, getPolicy = () => null } = {}) {
	let cached, pending, until = 0;
	const read = async (provider, fn, parse, failure) => {
		try { return parse(await fn(), new Date(clock()).toISOString()); }
		catch { return report(provider, new Date(clock()).toISOString(), failure); }
	};
	async function snapshot(force = false) {
		if (!force && cached && clock() < until) return cached;
		if (pending) return pending;
		const job = Promise.all([
			read('codex', readCodex, codexQuota, '暂时无法读取 GPT 额度，请检查 Codex 登录或稍后刷新。'),
			read('antigravity', readGemini, geminiQuota, '暂时无法读取 Gemini 额度，请检查 agy 登录和版本。'),
		]).then(accounts => {
			const now = clock();
			const fetched_at = new Date(now).toISOString();
			const expiry = Math.min(now + (accounts.some(a => a.error) ? 15_000 : 60_000),
				...accounts.flatMap(a => [...a.windows.map(w => w.resets_at), ...a.balances.map(b => b.expires_at)]
					.map(t => Date.parse(t)).filter(t => t > now)));
			const routing = quotaRouting(accounts, now, getPolicy());
			accounts.push(report('deepseek-harness', fetched_at, fs.existsSync(executables.doubao)
				? '已安装，豆包 CLI 未提供可核验的额度。' : '未检测到豆包 CLI。'));
			const result = { fetched_at, accounts, routing, deferred_automations: [] };
			if (job === pending) { cached = result; until = expiry; }
			return result;
		});
		pending = job;
		try { return await job; } finally { if (pending === job) pending = null; }
	}
	return {
		snapshot,
		invalidate({ initial = false } = {}) {
			if (!initial || cached) pending = null;
			cached = null;
			until = 0;
		},
	};
}

let policyReader = () => null;
export function setUsagePolicyReader(fn) {
	policyReader = typeof fn === 'function' ? fn : () => null;
	reader.invalidate();
}
const reader = createUsageReader({ getPolicy: () => policyReader() });
export const getHarnessUsageSnapshot = reader.snapshot;
export const invalidateUsage = reader.invalidate;

// Never stall a chat while a provider is offline. The shared read can finish in the background.
export async function quotaAdvice(waitMs = 1100) {
	let timer;
	try {
		const snapshot = await Promise.race([
			getHarnessUsageSnapshot(),
			new Promise(resolve => { timer = setTimeout(() => resolve(null), waitMs); }),
		]);
		return snapshot?.routing.advice || '';
	} catch { return ''; }
	finally { clearTimeout(timer); }
}
