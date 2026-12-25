import { test, expect } from '@playwright/test';
import { defaults, identifyPlan, routingPolicy, readPreferences, type Preferences } from '../src/lib/fusionPolicy';
import type { UsageAccountReport } from '../src/lib/api';
import { detectLead, explainLead, supported } from '../src/lib/fusionRouting';

const gpt = { id: 'codex-worker', available: true, model: 'gpt' };
const gemini = { id: 'antigravity', available: true, model: 'gemini-4-neon-high' };
const ds = { id: 'deepseek-v4-1-flash', available: true, model: 'person-deepseek-v4-1-flash' };
const models = [gpt, gemini, ds];
const credits = { gpt: 'credits', gpt_allowance: 'empty', gemini: 'ok', prefer: null, may_spend_credits: true, advice: '' } as const;

test('usable credits preserve GPT for normal work and allow low-cost text routing', () => {
	for (const text of ['', '运行测试', '润色这个文件', '整理成表格并上传', '请总结 GPT 的进展']) {
		expect(detectLead(models, gpt.id, text, false, credits)).toBeUndefined();
	}
	for (const text of ['帮我把这段话翻译成英文', '请总结下面的内容', 'Please rewrite this sentence']) {
		expect(detectLead(models, gpt.id, text, false, credits)).toEqual(ds);
		expect(detectLead([gpt, gemini], gpt.id, text, false, credits)).toBeUndefined();
	}
});

test('images never auto-route to a text-only worker', () => {
	expect(detectLead(models, gpt.id, '翻译', true, credits)).toBeUndefined();
	expect(detectLead(models, ds.id, '翻译', true, credits)).toEqual(gpt);
	expect(detectLead(models, ds.id, '检查代码', false, credits)).toEqual(gpt);
});

test('only confirmed depletion causes a quota-driven switch', () => {
	expect(detectLead(models, gpt.id, '执行测试', false, null)).toBeUndefined();
	expect(detectLead(models, gpt.id, '执行测试', false, { ...credits, gpt: 'empty', prefer: 'antigravity', may_spend_credits: false })).toEqual(gemini);
	expect(detectLead(models, gpt.id, '执行测试', false, { ...credits, gpt: 'unknown' })).toBeUndefined();
});

for (const effort of ['ultra', 'persistent']) {
	test('preserve GPT ' + effort + ' for a light task even with a different quota suggestion', () => {
		const native = { ...gpt, model: 'gpt-6.3-astra', effort };
		const choice = detectLead([native, gemini, ds], native.id, '翻译一下', false,
			{ ...credits, gpt: 'empty', prefer: 'antigravity', may_spend_credits: false });
		expect(choice).toEqual(native);
	});
}

const ok = { ...credits, gpt: 'ok', gpt_allowance: 'ok', may_spend_credits: false } as const;
const low = { ...ok, gpt_allowance: 'low' } as const;
const sol = { ...gpt, model: 'gpt-6.2-sol', effort: 'high' };
const directory = [sol.model, 'gpt-6-luna'].map(id => ({ id, efforts: ['low', 'medium', 'high'], defaultEffort: 'low' }));
const now = Date.parse('2026-12-13T10:00:00Z');
function account(label: string, pct = 50, minutes = 60): UsageAccountReport {
	return { id: 'test', harness: 'Codex', provider: 'codex', provider_label: 'Codex', plan_label: label,
		status: 'available', fetched_at: new Date(now).toISOString(), balances: [], details: [],
		windows: [{ id: 'plan', label: 'window', summary: true, remaining_pct: pct, tone: 'default',
			resets_at: new Date(now + minutes * 60000).toISOString() }] };
}
const plan = (label: string, change: Partial<Preferences> = {}) =>
	routingPolicy({ ...defaults, ...change }, account(label), ok, now);

test('only identifiable plans get tier-specific rules and manual overrides survive bad storage', () => {
	for (const [name, expected] of Object.entries({ free: 'economy', go: 'economy', Plus: 'save',
		'Pro 100': 'balanced', 'pro_200': 'performance', 'chatgpt-pro-500': 'native', Pro: 'balanced', enterprise: 'balanced' })) {
		expect(plan(name).mode).toBe(expected);
	}
	expect(identifyPlan('pro')).toBe('pro');
	expect(identifyPlan('Pro 10x')).toBe('unknown');
	expect(plan('plus', { plan: 'pro200' }).mode).toBe('performance');
	expect(plan('pro_200', { mode: 'save' }).mode).toBe('save');
	expect(readPreferences('not-json')).toEqual(defaults);
	expect(readPreferences('{"mode":"__proto__","plan":"unsupported"}')).toEqual(defaults);
});

test('routing changes with plan, quota pressure and manual policy', () => {
	const decide = (label: string, text: string, route: typeof ok | typeof low = ok) =>
		detectLead(models, gpt.id, text, false, route, routingPolicy(defaults, account(label), route, now));
	expect(decide('Free', '请解释这个短语')).toEqual(ds);
	expect(decide('Plus', '请解释这个短语')).toBeUndefined();
	expect(decide('Plus', '请解释这个短语', low)).toEqual(ds);
	expect(decide('Pro 100', '请翻译')).toEqual(ds);
	expect(decide('Pro 200', '请翻译')).toBeUndefined();
	expect(decide('Pro 200', '请翻译', low)).toEqual(ds);
	expect(decide('Pro 500', '请翻译', low)).toBeUndefined();
	for (const text of ['翻译这个文件', '翻译 Astra 的介绍', '用英文写代码', '请解释这个算法']) {
		expect(decide('Free', text)).toBeUndefined();
	}
	expect(detectLead(models, gpt.id, '翻译', false, ok, plan('Pro 200', { mode: 'custom', light: 'gemini' }))).toEqual(gemini);
	expect(detectLead(models, gpt.id, '翻译', true, ok, plan('Plus'))).toBeUndefined();
});

test('Plus can use an available lighter GPT without Astra or another CLI', () => {
	const picked = detectLead([sol], gpt.id, '翻译短句', false, ok, plan('Plus'), directory);
	expect(picked).toMatchObject({ id: gpt.id, model: 'gpt-6-luna', effort: 'medium' });
	expect(sol.effort).toBe('high');
	expect(detectLead([sol], gpt.id, '调试代码', false, ok, plan('Plus'), directory)).toBeUndefined();
	expect(supported({ model: 'gpt-6.3-astra' }, directory)).toBe(false);
	expect(supported({ ...sol, effort: 'persistent' }, directory)).toBe(false);
	expect(supported(sol, null)).toBe(true);
	expect(detectLead([{ ...sol, available: false }, gemini], gpt.id, '调试代码', false, ok, plan('Plus'))).toEqual(gemini);
});

test('an approaching reset relaxes routing only if all relevant windows have room', () => {
	const a = account('Plus', 60, 10);
	const choose = () => detectLead(models, gpt.id, '总结一下', false, ok, routingPolicy(defaults, a, ok, now));
	expect(choose()).toBeUndefined();
	a.windows.push(account('Plus', 11, 360).windows[0]);
	expect(choose()).toEqual(ds);
	expect(routingPolicy(defaults, account('Plus', 60, -1), ok, now).relax).toBe(false);
	expect(routingPolicy(defaults, a, null, now).relax).toBe(false);
});

test('paid credits are usable and credit preferences never substitute for missing usage', () => {
	const policy = (p: Preferences['credits']) => routingPolicy({ ...defaults, credits: p }, account('Plus'), credits, now);
	expect(detectLead(models, gpt.id, '运行测试', false, credits, policy('allow'))).toBeUndefined();
	expect(detectLead(models, gpt.id, '运行测试', false, credits, policy('prefer'))).toEqual(gemini);
	expect(detectLead([gpt, ds], gpt.id, '运行测试', false, credits, policy('prefer'))).toBeUndefined();
	expect(detectLead(models, gpt.id, '翻译', true, credits, policy('prefer'))).toEqual(gemini);
	expect(detectLead(models, gpt.id, '请用 GPT 运行测试', false, credits, policy('prefer'))).toBeUndefined();
	expect(routingPolicy(defaults, account('Plus'), null, now).preserveCredits).toBe('off');
});

test('Plus with credits keeps complex work on GPT and limits automatic savings to light text', () => {
	const policy = routingPolicy(defaults, account('Plus'), credits, now);
	const choose = (text: string, image = false) => detectLead(models, gpt.id, text, image, credits, policy);
	expect(choose('运行测试')).toBeUndefined();
	expect(choose('请解释这个算法')).toBeUndefined();
	expect(choose('翻译', true)).toBeUndefined();
	expect(choose('解释这个词')).toEqual(ds);
	expect(detectLead([sol], sol.id, '翻译', false, credits, policy, directory)?.model).toBe('gpt-6-luna');
});

test('a custom light GPT preference cannot switch another provider to an unlisted or expensive GPT', () => {
	const policy = plan('Plus', { mode: 'custom', light: 'codex' });
	const choose = (options: typeof directory | null) =>
		detectLead([sol, gemini], gemini.id, '翻译', false, ok, policy, options);
	expect(choose(null)).toBeUndefined();
	expect(choose([directory[0]])).toBeUndefined();
	expect(choose(directory)?.model).toBe('gpt-6-luna');
});

test('the new chat picker previews the actual turn and keeps local preferences and manual pins', async ({ page }) => {
	const chat = {
		id: 'new', lead: sol.id, workspace: '/demo', messages: [], turns: [], reviews: [], linkedRuns: [],
		codexChoices: directory, models: [{ ...sol, name: 'Codex' }, { ...ds, name: 'DeepSeek' }, { ...gemini, name: 'Antigravity' }],
	};
	let used = false;
	let sent: Record<string, unknown> | undefined;
	await page.route('**/api/**', async r => {
		const path = new URL(r.request().url()).pathname;
		if (path === '/api/auth/bootstrap') return r.fulfill({ json: { instance_id: 'fusion-local', authentication_enabled: false } });
		if (path === '/api/usage') return r.fulfill({ json: {
			fetched_at: new Date().toISOString(), accounts: [{ ...account('plus'), windows: [] }],
			routing: used ? credits : ok, deferred_automations: [],
		} });
		if (path === '/api/fusion/chats/new') return r.fulfill({ json: chat });
		if (path === '/api/fusion/chats' && r.request().method() === 'POST') {
			sent = r.request().postDataJSON();
			return r.fulfill({ json: { id: 'chat-demo' } });
		}
		if (path === '/api/fusion/chats/chat-demo') return r.fulfill({ json: { ...chat, id: 'chat-demo' } });
		return r.fulfill({ json: [] });
	});
	await page.goto('/conversations/new');
	await page.getByRole('button', { name: /设置智能检测/ }).click();
	const dialog = page.getByRole('dialog', { name: '额度与积分' });
	const select = (name: string) => dialog.getByRole('combobox', { name });
	await expect(select('ChatGPT 套餐').locator('option:checked')).toHaveText('自动 · Plus');
	await select('ChatGPT 套餐').selectOption('pro200');
	await expect(select('调度策略').locator('option:checked')).toHaveText('推荐 · 性能优先');
	await select('调度策略').selectOption('custom');
	await select('轻量文字首选').selectOption('codex');
	await select('套餐用完后').selectOption('allow');
	await dialog.getByRole('switch').click();
	await dialog.getByRole('button', { name: '关闭额度窗口' }).click();
	await page.reload();
	const input = page.getByRole('textbox', { name: '发给当前主控' });
	const button = page.getByRole('button', { name: '模型设置' });
	await input.fill('请翻译短句');
	await expect(button).toContainText('Luna');
	await page.getByRole('combobox', { name: '切换主控' }).selectOption('codex-worker');
	await expect(button).toContainText('Sol');
	await page.getByRole('combobox', { name: '切换主控' }).selectOption('auto');
	await expect(button).toContainText('Luna');
	await page.getByRole('button', { name: '发送', exact: true }).click();
	await expect(page).toHaveURL(/chat-demo/);
	expect(sent).toMatchObject({ turnLead: sol.id, turnModel: { model: 'gpt-6-luna', effort: 'medium' } });
	await expect(button).toContainText('Sol');
	used = true;
	await page.getByRole('button', { name: '查看额度与积分' }).click();
	await expect(select('ChatGPT 套餐')).toHaveValue('pro200');
	await expect(select('套餐用完后')).toHaveValue('allow');
	await dialog.getByRole('button', { name: '刷新额度' }).click();
	await dialog.getByRole('button', { name: '关闭额度窗口' }).click();
	await expect(page.getByText(/本轮继续使用 GPT 可能消耗积分/)).toBeVisible();
});

test('explainLead provides concise reasons matching detectLead decisions', () => {
	expect(explainLead(models, ds.id, '翻译', true, credits)).toMatchObject({ pick: gpt, reason: /含图片/ });
	expect(explainLead(models, gpt.id, '执行测试', false, { ...credits, gpt: 'empty', prefer: 'antigravity', may_spend_credits: false }))
		.toMatchObject({ pick: gemini, reason: /GPT 额度已耗尽/ });
	expect(explainLead(models, gpt.id, '帮我翻译一下', false, ok, plan('Pro 100')))
		.toMatchObject({ pick: ds, reason: /轻量文字分流/ });
	expect(explainLead([sol], sol.id, '翻译短句', false, ok, plan('Plus'), directory))
		.toMatchObject({ pick: { id: gpt.id, model: 'gpt-6-luna' }, reason: /轻量 GPT/ });
});

test('Saturn chat UI shows routing reason, pinned sidebar group, search snippets, export link and metrics', async ({ page }) => {
	let pinned = false;
	const makeChat = () => ({
		id: 'chat-saturn-ui',
		canonicalId: 'chat-saturn-ui',
		title: 'Saturn 验证对话',
		pinned,
		lead: sol.id,
		workspace: '/demo',
		notes: '不要改动公开接口',
		sharedContext: [],
		protected: false,
		trashAt: null,
		imported: null,
		codexChoices: directory,
		models: [
			{ ...sol, name: 'Codex', hasSession: true },
			{ ...ds, name: 'DeepSeek', hasSession: false },
			{ ...gemini, name: 'Antigravity', hasSession: true },
		],
		metrics: {
			totalRuns: 3,
			totalToolCalls: 5,
			changedFiles: ['a.mjs', 'b.svelte'],
			inputTokens: 1200,
			outputTokens: 600,
			cachedTokens: 400,
			totalTokens: 1800,
			workers: [
				{ worker: 'codex-worker', models: ['gpt-6.2-sol'], runs: 2, toolCalls: 4, fileCount: 2, inputTokens: 900, outputTokens: 400, cachedTokens: 400, totalTokens: 1300 },
				{ worker: 'deepseek-v4-1-flash', models: ['person-deepseek-v4-1-flash'], runs: 1, toolCalls: 1, fileCount: 0, inputTokens: 300, outputTokens: 200, cachedTokens: 0, totalTokens: 500 },
			],
		},
		messages: [],
		hasEarlier: false,
		turns: [],
		queuedTurns: [],
		reviews: [],
		linkedRuns: [],
		relatedRuns: [],
	});

	await page.route('**/api/**', async r => {
		const url = new URL(r.request().url());
		const path = url.pathname;
		if (path === '/api/auth/bootstrap') return r.fulfill({ json: { instance_id: 'fusion-local', authentication_enabled: false } });
		if (path === '/api/health') return r.fulfill({ json: { status: 'ok', release: 'Saturn', version: '0.9.0' } });
		if (path === '/api/usage') return r.fulfill({ json: {
			fetched_at: new Date().toISOString(), accounts: [{ ...account('plus'), windows: [] }],
			routing: ok, deferred_automations: [],
		} });
		if (path === '/api/fusion/routing-preferences') {
			return r.fulfill({ json: { smartDetection: true, plan: 'plus', mode: 'save', light: 'current', credits: 'follow', configured: true } });
		}
		if (path === '/api/fusion/chats') {
			const q = url.searchParams.get('q') || '';
			if (q) {
				return r.fulfill({ json: [{ id: 'chat-saturn-ui', title: 'Saturn 验证对话', updatedAt: '2026-12-23T01:00:00Z', source: null, projectId: 'p1', projectName: 'Fusion', pinned, matchSnippet: '命中正文片段 preview' }] });
			}
			return r.fulfill({ json: [
				{ id: 'chat-saturn-ui', title: 'Saturn 验证对话', updatedAt: '2026-12-23T01:00:00Z', source: null, projectId: 'p1', projectName: 'Fusion', pinned },
				{ id: 'chat-other', title: '普通对话', updatedAt: '2026-12-23T00:00:00Z', source: null, projectId: 'p1', projectName: 'Fusion', pinned: false },
			] });
		}
		if (path === '/api/fusion/chats/chat-saturn-ui') {
			if (r.request().method() === 'PATCH') {
				const body = r.request().postDataJSON();
				if (typeof body.pinned === 'boolean') pinned = body.pinned;
			}
			return r.fulfill({ json: makeChat() });
		}
		return r.fulfill({ json: [] });
	});

	await page.goto('/conversations/chat-saturn-ui');
	await expect(page.getByText('Saturn 0.9.0')).toBeVisible();

	// Explainable routing reason + one-click revert.
	await page.getByRole('textbox', { name: '发给当前主控' }).fill('请把这段话翻译成英文');
	await expect(page.getByText(/智能检测 · 轻量文字分流/)).toBeVisible();
	await page.getByRole('button', { name: '沿用原主控' }).click();
	await expect(page.getByText(/智能检测 · 轻量文字分流/)).toBeHidden();

	// Pin conversation & verify export Markdown link in menu.
	await page.locator('.fusion-chat-more summary').click();
	await expect(page.getByRole('link', { name: '导出 Markdown' })).toHaveAttribute('href', '/api/fusion/chats/chat-saturn-ui/export');
	await page.getByRole('button', { name: '置顶对话' }).click();
	await expect(page.locator('h1').getByLabel('已置顶')).toBeVisible();

	// Search sidebar shows snippet preview.
	const search = page.getByRole('searchbox', { name: '搜索会话' });
	await search.fill('preview');
	await expect(page.getByText('命中正文片段 preview')).toBeVisible();
	await page.getByRole('button', { name: '清除搜索' }).click();
	await expect(page.locator('.fusion-pinned-label')).toHaveText('已置顶');

	// Activity panel shows multi-model metrics card.
	await page.getByRole('button', { name: '对话详情' }).click();
	const metrics = page.getByRole('region', { name: '本对话多模型统计' });
	await expect(metrics).toContainText('3 次执行');
	await expect(metrics).toContainText('工具 5 次 · 改动 2 个文件 · 1.8K tokens（缓存 400）');
});

test('Saturn desktop shell supports multi-theme switching, command palette, live status badges and preview split pane', async ({ page }) => {
	const makeNewChat = () => ({
		id: 'new',
		title: '新对话',
		lead: sol.id,
		workspace: '/demo',
		notes: '',
		sharedContext: [],
		protected: false,
		trashAt: null,
		imported: null,
		codexChoices: directory,
		models: [
			{ ...sol, name: 'Codex', hasSession: false },
			{ ...ds, name: 'DeepSeek', hasSession: false },
			{ ...gemini, name: 'Antigravity', hasSession: false },
		],
		messages: [],
		hasEarlier: false,
		turns: [],
		queuedTurns: [],
		reviews: [],
		linkedRuns: [],
		relatedRuns: [],
	});

	await page.route('**/api/**', async r => {
		const url = new URL(r.request().url());
		const path = url.pathname;
		if (path === '/api/auth/bootstrap') return r.fulfill({ json: { instance_id: 'fusion-local', authentication_enabled: false } });
		if (path === '/api/health') return r.fulfill({ json: { status: 'ok', release: 'Saturn', version: '0.9.1' } });
		if (path === '/api/usage') return r.fulfill({ json: {
			fetched_at: new Date().toISOString(), accounts: [{ ...account('plus'), windows: [] }],
			routing: ok, deferred_automations: [],
		} });
		if (path === '/api/fusion/chats') {
			return r.fulfill({ json: [
				{ id: 'chat-running', title: '正在重构 UI', updatedAt: '2026-12-24T10:00:00Z', source: null, projectId: 'p1', projectName: 'Fusion', pinned: false, status: 'running', activeWorker: 'antigravity', changedFileCount: 0 },
				{ id: 'chat-files', title: '已改文件线程', updatedAt: '2026-12-24T09:00:00Z', source: null, projectId: 'p1', projectName: 'Fusion', pinned: false, status: 'idle', lead: 'codex-worker', changedFileCount: 4 },
			] });
		}
		if (path === '/api/fusion/chats/new') return r.fulfill({ json: makeNewChat() });
		return r.fulfill({ json: [] });
	});

	await page.goto('/conversations/new');
	await expect(page.getByText('Saturn 0.9.1')).toBeVisible();
	await expect(page.getByText('运行中')).toBeVisible();
	await expect(page.getByText('4f')).toBeVisible();

	// Starter prompt card prefills the composer.
	await page.getByRole('button', { name: /审查当前改动/ }).click();
	await expect(page.getByRole('textbox', { name: '发给当前主控' })).toHaveValue(/只读审查当前仓库/);

	// Live preview split pane opens from unified toolbar.
	await page.getByRole('button', { name: '实时预览' }).click();
	await expect(page.getByRole('region', { name: '实时预览' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Vite :5173' })).toBeVisible();

	// Theme picker popover switches visual theme & dark mode and persists across reload.
	await page.getByRole('button', { name: '切换主题与外观' }).click();
	const picker = page.getByRole('dialog', { name: '切换主题与外观' });
	await expect(picker).toBeVisible();
	await picker.locator('[data-fusion-mode="dark"]').click();
	await picker.locator('[data-fusion-style-option="claude"]').click();
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(page.locator('html')).toHaveAttribute('data-fusion-style', 'claude');

	await page.reload();
	await expect(page.locator('html')).toHaveClass(/dark/);
	await expect(page.locator('html')).toHaveAttribute('data-fusion-style', 'claude');

	// Command palette switches to Linear light theme instantly.
	await page.getByRole('button', { name: '命令面板' }).click();
	const palette = page.getByRole('dialog', { name: '命令面板' });
	await expect(palette).toBeVisible();
	await palette.getByRole('textbox', { name: '搜索命令或主题' }).fill('Linear');
	await palette.getByRole('option', { name: /Linear 极客/ }).click();
	await expect(page.locator('html')).toHaveAttribute('data-fusion-style', 'linear');
});

test('running chat renders per-model live summary cards, steer button, single scrollbar and pinned composer', async ({ page }) => {
	let lastTurnPost: Record<string, unknown> | null = null;
	const longMessages = Array.from({ length: 30 }, (_, i) => ({
		id: i + 1,
		conversation_id: 'chat-live-board',
		sender_type: i % 2 === 0 ? 'user' : 'agent',
		sender_id: i % 2 === 0 ? 'user' : 'antigravity',
		sender_name: i % 2 === 0 ? '你' : 'Antigravity',
		content: `第 ${i + 1} 条测试消息，用于验证长对话不会产生双滚动条或底部空白。`,
		message_type: i % 2 === 0 ? 'message' : 'response',
		created_at: '2026-12-24T11:00:00.000Z',
		metadata: {},
	}));
	await page.route('**/api/**', async r => {
		const url = new URL(r.request().url());
		const path = url.pathname;
		if (path === '/api/auth/bootstrap') return r.fulfill({ json: { instance_id: 'fusion-local', authentication_enabled: false } });
		if (path === '/api/health') return r.fulfill({ json: { status: 'ok', release: 'Saturn', version: '0.9.1' } });
		if (path === '/api/usage') return r.fulfill({ json: {
			fetched_at: new Date().toISOString(), accounts: [], routing: ok, deferred_automations: [],
		} });
		if (path === '/api/fusion/chats') return r.fulfill({ json: [] });
		if (path === '/api/fusion/chats/chat-live-board/turns' && r.request().method() === 'POST') {
			lastTurnPost = r.request().postDataJSON();
			return r.fulfill({ json: { id: 'q-1', status: 'queued', steering: lastTurnPost?.mode === 'steer' } });
		}
		if (path === '/api/fusion/chats/chat-live-board') {
			return r.fulfill({ json: {
				id: 'chat-live-board',
				canonicalId: 'chat-live-board',
				title: '多模型摘要与引导验证',
				lead: gemini.id,
				workspace: '/demo',
				notes: '',
				sharedContext: [],
				protected: false,
				trashAt: null,
				imported: null,
				codexChoices: directory,
				models: [
					{ ...sol, name: 'Codex', hasSession: true },
					{ ...ds, name: 'DeepSeek', hasSession: false },
					{ ...gemini, name: 'Antigravity', hasSession: true },
				],
				messages: longMessages,
				hasEarlier: false,
				turns: [{
					id: 'turn-run-1',
					worker: gemini.id,
					model: gemini.model,
					status: 'running',
					delegationId: 'dlg-live-1',
					error: null,
					run: {
						worker: gemini.id,
						delegationId: 'dlg-live-1',
						status: 'running',
						model: gemini.model,
						summary: '正在修改 FusionChat.svelte',
						timeline: [
							{ id: 'tl-1', kind: 'thought', text: '先检查滚动容器与底部输入框约束' },
							{ id: 'tl-2', kind: 'step', text: '正在修改 FusionChat.svelte' },
						],
						toolCalls: 3,
						files: ['FusionChat.svelte'],
						steps: [],
						activities: [],
					},
				}],
				queuedTurns: [],
				reviews: [],
				linkedRuns: [],
				relatedRuns: [],
			} });
		}
		return r.fulfill({ json: [] });
	});

	await page.setViewportSize({ width: 1280, height: 780 });
	await page.goto('/conversations/chat-live-board');

	// Verify per-model live summary card renders milestones cleanly.
	const liveBoard = page.getByRole('region', { name: '各模型实时进展' });
	await expect(liveBoard).toContainText('先检查滚动容器与底部输入框约束');
	await expect(liveBoard).toContainText('正在修改 FusionChat.svelte');
	await expect(liveBoard).toContainText('3 工具');

	// Verify zero double scrollbar & composer locked to viewport bottom.
	const layout = await page.evaluate(() => {
		const view = document.querySelector('.fusion-view') as HTMLElement;
		const composerArea = document.querySelector('.fusion-composer-area') as HTMLElement;
		return {
			viewOverflow: view.scrollHeight - view.clientHeight,
			composerBottomGap: Math.abs(window.innerHeight - composerArea.getBoundingClientRect().bottom),
		};
	});
	expect(layout.viewOverflow).toBeLessThanOrEqual(2);
	expect(layout.composerBottomGap).toBeLessThanOrEqual(4);

	// Verify mid-turn immediate steering works with Enter / button.
	await page.getByRole('textbox', { name: '发给当前主控' }).fill('先别改别的，立刻修滚动条');
	await page.getByRole('button', { name: '立即引导' }).click();
	expect(lastTurnPost).toMatchObject({ prompt: '先别改别的，立刻修滚动条', mode: 'steer' });
});
