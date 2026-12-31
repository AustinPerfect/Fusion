import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-test-'));
process.env.FUSION_DATA_DIR = tempDir;

const { store } = await import('../src/state.mjs');
const { buildTurnPrompt, cancelQueuedTurn, chatSnapshot, conversationMetrics, exportChatMarkdown, forkChat, listChats, sendChatMessage, updateChat } = await import('../src/chats.mjs');
const { formatReviewMessage } = await import('../src/reviews.mjs');
const { antigravityContinuationOwner, antigravityDesktopMessages, cleanAntigravityUserText } = await import('../src/conversation-work.mjs');
const { isBackgroundPrompt } = await import('../src/history-identity.mjs');
const { buildLeadToolPrompt, registerPendingApproval, rememberScopedWorkerSession, replaceProtobufStringAtPath, resolvePendingApproval, resolveScopedWorkerSession, selectAutoPermissionOption } = await import('../src/workers.mjs');
const { syncWorkbenchTurnPolicy, workbenchTurnPolicy } = await import('../src/codex-native.mjs');
const { codexQuota, geminiQuota, quotaRouting, sanitizeRoutingPreferences } = await import('../src/usage.mjs');

after(() => {
	clearTimeout(store._saveTimer);
	fs.rmSync(tempDir, { recursive: true, force: true });
});

test('non-Codex resumed turns send only the new message and notes delta instead of re-sending 20KB history', () => {
	const messages = [
		{ id: 1, sender_type: 'user', sender_name: '你', content: '第一轮问题', metadata: { turnId: 't1' } },
		{ id: 2, sender_type: 'agent', sender_name: 'DeepSeek', content: '第一轮回答', metadata: { turnId: 't1' } },
	];
	const room = {
		id: 'chat-a',
		notes: '仅用中文回答',
		turns: [{ id: 't1', worker: 'deepseek-v4-1-flash', status: 'completed', startedAt: '2026-12-20T01:00:00.000Z' }],
		sessions: { 'deepseek-v4-1-flash': 'ds-sess-1' },
		sessionNotes: { 'deepseek-v4-1-flash': '仅用中文回答' },
	};

	const turn2 = buildTurnPrompt({
		room, worker: 'deepseek-v4-1-flash', turnId: 't2', userMessage: '继续第二步',
		sessionId: 'ds-sess-1', messages, preferences: '简洁',
	});
	assert.equal(turn2.mode, 'resume');
	assert.equal(turn2.prompt, '继续第二步');
	assert.doesNotMatch(turn2.prompt, /第一轮问题|对话共享资料/);

	room.notes = '仅用中文回答，限制 200 字';
	const turn3 = buildTurnPrompt({
		room, worker: 'deepseek-v4-1-flash', turnId: 't3', userMessage: '总结一下',
		sessionId: 'ds-sess-1', messages,
	});
	assert.equal(turn3.mode, 'resume');
	assert.match(turn3.prompt, /\[Fusion 共享笔记\]\n仅用中文回答，限制 200 字/);
	assert.doesNotMatch(turn3.prompt, /第一轮问题/);
});

test('Codex resume after an intervening other-model turn bridges only the missed turn', () => {
	const messages = [
		{ id: 1, sender_type: 'user', sender_name: '你', content: '旧的 Codex 任务', metadata: { turnId: 't1' } },
		{ id: 2, sender_type: 'agent', sender_name: 'Codex', content: '旧的 Codex 回复', metadata: { turnId: 't1' } },
		{ id: 3, sender_type: 'user', sender_name: '你', content: '帮我翻译一句', metadata: { turnId: 't2' } },
		{ id: 4, sender_type: 'agent', sender_name: 'DeepSeek', content: '翻译结果', metadata: { turnId: 't2' } },
	];
	const room = {
		id: 'chat-b',
		notes: '',
		turns: [
			{ id: 't1', worker: 'codex-worker', status: 'completed', startedAt: '2026-12-20T01:00:00.000Z' },
			{ id: 't2', worker: 'deepseek-v4-1-flash', status: 'completed', startedAt: '2026-12-20T01:01:00.000Z' },
		],
		sessions: { 'codex-worker': 'codex-thread-1' },
		sessionNotes: { 'codex-worker': '' },
	};

	const turn3 = buildTurnPrompt({
		room, worker: 'codex-worker', turnId: 't3', userMessage: '回到代码修改',
		sessionId: 'codex-thread-1', messages,
	});
	assert.equal(turn3.mode, 'delta');
	assert.equal(isBackgroundPrompt(turn3.prompt), true);
	assert.match(turn3.prompt, /帮我翻译一句/);
	assert.match(turn3.prompt, /翻译结果/);
	assert.doesNotMatch(turn3.prompt, /旧的 Codex 任务|旧的 Codex 回复/);
	assert.match(turn3.withHistory(), /旧的 Codex 任务/);
});

test('shared context is isolated per conversation and includes room notes for sub-workers', () => {
	store.state.chatRooms['chat-iso-a'] = { id: 'chat-iso-a', workspace: '/tmp/proj-a', notes: '对话 A 禁止修改公开 API', turns: [], sessions: {} };
	store.state.chatRooms['chat-iso-b'] = { id: 'chat-iso-b', workspace: '/tmp/proj-b', notes: '', turns: [], sessions: {} };
	store.upsertSharedContext({ key: 'spec', title: 'A 约束', value: '仅改前端', author: 'codex-worker', conversationId: 'chat-iso-a' });
	store.upsertSharedContext({ key: 'spec', title: 'B 约束', value: '仅改后端', author: 'codex-worker', conversationId: 'chat-iso-b' });

	const blockA = store.buildSharedContextPromptBlock('chat-iso-a');
	assert.match(blockA, /本对话共享笔记:\n对话 A 禁止修改公开 API/);
	assert.match(blockA, /A 约束.*仅改前端/);
	assert.doesNotMatch(blockA, /B 约束|仅改后端/);

	const blockB = store.buildSharedContextPromptBlock('chat-iso-b');
	assert.match(blockB, /B 约束.*仅改后端/);
	assert.doesNotMatch(blockB, /A 约束|仅改前端|对话 A 禁止修改公开 API/);
});

test('conversation-scoped child dispatches persist and resume their worker session without colliding in parallel', () => {
	const mockState = { workspace: '/tmp/w', chatRooms: {}, delegations: [] };
	const childRun = {
		id: 'dlg_1', conversationId: 'chat-child', parentDelegationId: 'dlg_parent',
		conversationTurnId: 'turn_1', workerId: 'deepseek-v4-1-flash',
		model: 'person-deepseek-v4-1-flash-261017', nativeSessionId: 'ds-child-sess-1',
	};
	assert.equal(rememberScopedWorkerSession(mockState, childRun), true);

	// Same worker & model resumes saved session.
	assert.equal(resolveScopedWorkerSession(mockState, {
		conversationId: 'chat-child', workerId: 'deepseek-v4-1-flash', model: 'person-deepseek-v4-1-flash-261017', delegationId: 'dlg_2',
	}), 'ds-child-sess-1');

	// Different model does not resume mismatched session.
	assert.equal(resolveScopedWorkerSession(mockState, {
		conversationId: 'chat-child', workerId: 'deepseek-v4-1-flash', model: 'person-qwen4-max', delegationId: 'dlg_3',
	}), null);

	// Concurrent active dispatch on the same session avoids colliding.
	mockState.delegations.push({
		id: 'dlg_2', status: 'running', workerId: 'deepseek-v4-1-flash', resumedSessionId: 'ds-child-sess-1',
	});
	assert.equal(resolveScopedWorkerSession(mockState, {
		conversationId: 'chat-child', workerId: 'deepseek-v4-1-flash', model: 'person-deepseek-v4-1-flash-261017', delegationId: 'dlg_4',
	}), null);

	// Top-level lead turns are managed by chats.mjs, not child workerSessions.
	assert.equal(rememberScopedWorkerSession(mockState, {
		id: 'dlg_lead', conversationId: 'chat-child', conversationTurnId: 'turn_2',
		workerId: 'codex-worker', model: 'gpt-6.2-sol', nativeSessionId: 'lead-thread',
	}), false);
});

test('workbench syncs delegation and quota instructions on non-native turns and clears them for Ultra/persistent', async () => {
	assert.match(workbenchTurnPolicy('gpt-6.2-sol', 'high', '优先用 DeepSeek'), /fusion_dispatch[\s\S]*优先用 DeepSeek/);
	assert.equal(workbenchTurnPolicy('gpt-6.3-astra', 'ultra', '优先用 DeepSeek'), null);
	assert.equal(workbenchTurnPolicy('gpt-6.3-astra', 'persistent', '优先用 DeepSeek'), null);

	const calls = [];
	const threads = new Map([['th-1', { model: 'gpt-6.2-sol', effort: 'high', modelProvider: 'openai', appliedPolicy: null }]]);
	const request = async (method, params) => {
		calls.push({ method, params });
		return { thread: { id: params.threadId, modelProvider: 'openai' } };
	};

	// Turn 1 (high): injects leadInstructions + quota advice.
	await syncWorkbenchTurnPolicy({ threads, request, threadId: 'th-1', model: 'gpt-6.2-sol', effort: 'high', readAdvice: async () => 'GPT 仍可用' });
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'thread/resume');
	assert.match(calls[0].params.developerInstructions, /fusion_report_plan/);
	assert.match(calls[0].params.developerInstructions, /本轮额度建议：GPT 仍可用/);

	// Turn 2 (same policy): no redundant thread/resume call.
	await syncWorkbenchTurnPolicy({ threads, request, threadId: 'th-1', model: 'gpt-6.2-sol', effort: 'high', readAdvice: async () => 'GPT 仍可用' });
	assert.equal(calls.length, 1);

	// Turn 3 (switch to ultra): clears previously injected Fusion instructions.
	await syncWorkbenchTurnPolicy({ threads, request, threadId: 'th-1', model: 'gpt-6.3-astra', effort: 'ultra', readAdvice: async () => '不应读取' });
	assert.equal(calls.length, 2);
	assert.equal(calls[1].params.developerInstructions, '');

	// Fresh thread starting at persistent: untouched, zero RPC calls.
	threads.set('th-native', { model: 'gpt-6.3-astra', effort: 'persistent', modelProvider: 'openai', appliedPolicy: null });
	await syncWorkbenchTurnPolicy({ threads, request, threadId: 'th-native', model: 'gpt-6.3-astra', effort: 'persistent', readAdvice: async () => '不应读取' });
	assert.equal(calls.length, 2);
});

test('chat messages can queue while a turn is running and be cancelled cleanly', () => {
	const convId = 'chat-queue-test';
	store.state.conversations.push({
		id: convId, project_id: store.state.projects[0].id, title: '队列测试', created_at: '2026-12-20T01:00:00.000Z',
		updated_at: '2026-12-20T01:00:00.000Z', participants: [],
	});
	store.state.chatRooms[convId] = {
		id: convId, lead: 'deepseek-v4-1-flash', workspace: store.state.workspace, notes: '',
		turns: [{ id: 'turn_running', clientId: 'c0', worker: 'deepseek-v4-1-flash', model: 'person-deepseek-v4-1-flash-261017', status: 'running' }],
		sessions: {},
	};

	const queued = sendChatMessage(convId, { prompt: '下一条补充说明', clientId: 'q-client-1', turnLead: 'deepseek-v4-1-flash' });
	assert.equal(queued.queued, true);
	assert.equal(queued.status, 'queued');
	assert.equal(chatSnapshot(convId).queuedTurns.length, 1);

	// Idempotent by clientId.
	const duplicate = sendChatMessage(convId, { prompt: '下一条补充说明', clientId: 'q-client-1', turnLead: 'deepseek-v4-1-flash' });
	assert.equal(duplicate.id, queued.id);
	assert.equal(chatSnapshot(convId).queuedTurns.length, 1);

	// Non-queueable callers (such as scheduler) still receive 409 while busy.
	assert.throws(() => sendChatMessage(convId, { prompt: '定时任务', clientId: 'q-client-2', turnLead: 'deepseek-v4-1-flash' }, { allowQueue: false }), /仍在回复/);

	cancelQueuedTurn(convId, queued.id);
	assert.equal(chatSnapshot(convId).queuedTurns.length, 0);
});

test('routing preferences sanitize cleanly and align backend quotaRouting with credit preferences', () => {
	const sanitized = sanitizeRoutingPreferences({ smartDetection: true, plan: 'pro200', mode: 'bad', credits: 'prefer' });
	assert.deepEqual(sanitized, { smartDetection: true, plan: 'pro200', mode: 'auto', light: 'current', credits: 'prefer', configured: true });

	const now = Date.parse('2026-12-20T03:00:00Z');
	const codex = codexQuota({
		rateLimits: { planType: 'plus', credits: { balance: '25', hasCredits: true } },
		rateLimitsByLimitId: { codex: { primary: { usedPercent: 100 } } },
	}, new Date(now).toISOString());
	const gemini = geminiQuota({
		groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-4', window: '5h', remaining_fraction: 0.8 }] }],
	}, new Date(now).toISOString());

	const defaultRoute = quotaRouting([codex, gemini], now);
	assert.equal(defaultRoute.gpt, 'credits');
	assert.equal(defaultRoute.prefer, null);

	const preferRoute = quotaRouting([codex, gemini], now, { credits: 'prefer' });
	assert.equal(preferRoute.prefer, 'antigravity');
	assert.match(preferRoute.advice, /尽量保留积分/);

	const allowRoute = quotaRouting([codex, gemini], now, { credits: 'allow' });
	assert.equal(allowRoute.prefer, null);
	assert.match(allowRoute.advice, /已允许继续使用可用积分/);
});

test('dynamic lead-tool prompt reflects active peer models and full tool list', () => {
	const prompt = buildLeadToolPrompt('antigravity', null, {
		select: (id) => id === 'codex-worker'
			? { model: 'gpt-6.3-astra', effort: 'high' }
			: { model: 'person-qwen4-max', effort: 'medium' },
	});
	assert.match(prompt, /fusion_dispatch_parallel/);
	assert.match(prompt, /fusion_status/);
	assert.match(prompt, /codex-worker \/ gpt-6\.3-astra \(high\)/);
	assert.match(prompt, /deepseek-v4-1-flash \/ person-qwen4-max \(medium\)/);
	assert.doesNotMatch(prompt, /antigravity \//);
});

test('Antigravity image ACP auto-permission allows safe tools and blocks destructive commands', () => {
	const options = [
		{ id: 'deny', kind: 'reject_once', name: 'Reject' },
		{ id: 'once', kind: 'allow_once', name: 'Allow once' },
		{ id: 'always', kind: 'allow_always', name: 'Allow always' },
	];
	assert.equal(selectAutoPermissionOption({ title: 'Read src/App.svelte', options }), 'once');
	assert.equal(selectAutoPermissionOption({ title: 'Run rm -rf /tmp/workspace', options }), null);
	assert.equal(selectAutoPermissionOption({ title: 'Run git push --force origin main', options }), null);
	assert.equal(selectAutoPermissionOption({ title: 'Run sudo chmod 777 /etc', options }), null);
});

test('state store persists compact JSON asynchronously without pretty-print bloat', async () => {
	await store.flushSave();
	const raw = fs.readFileSync(path.join(tempDir, 'state.json'), 'utf8');
	assert.equal(raw.includes('\n  '), false);
	const parsed = JSON.parse(raw);
	assert.equal(parsed.version, 1);
	assert.equal(parsed.routingPreferences.credits, 'follow');
});

test('updateChat renames titles, switches validated workspaces and resets stale sessions', () => {
	const convId = 'chat-meta-edit';
	const dirA = fs.mkdtempSync(path.join(tempDir, 'ws-a-'));
	const dirB = fs.mkdtempSync(path.join(tempDir, 'ws-b-'));
	store.state.conversations.push({
		id: convId, project_id: store.state.projects[0].id, title: '旧标题', automaticTitle: true,
		created_at: '2026-12-23T01:00:00.000Z', updated_at: '2026-12-23T01:00:00.000Z', participants: [],
	});
	store.state.chatRooms[convId] = {
		id: convId, lead: 'codex-worker', workspace: dirA, notes: '保留笔记',
		turns: [], sessions: { 'codex-worker': 'old-thread' }, workerSessions: { antigravity: { id: 'old-ag', model: 'gemini-4-neon-high' } },
	};

	const renamed = updateChat(convId, { title: '发布前检查' });
	assert.equal(renamed.title, '发布前检查');
	assert.equal(store.state.conversations.find((c) => c.id === convId).automaticTitle, false);
	assert.equal(store.state.chatRooms[convId].sessions['codex-worker'], 'old-thread');

	const switched = updateChat(convId, { workspace: dirB });
	assert.equal(switched.workspace, fs.realpathSync(dirB));
	assert.deepEqual(store.state.chatRooms[convId].sessions, {});
	assert.deepEqual(store.state.chatRooms[convId].workerSessions, {});

	assert.throws(() => updateChat(convId, { workspace: 'relative/path' }), /绝对路径/);
	assert.throws(() => updateChat(convId, { workspace: path.join(tempDir, 'missing-dir') }), /不存在/);
});

test('forkChat copies notes, history and scoped sharedContext into an isolated branch conversation', () => {
	const parentId = 'chat-fork-src';
	const dir = fs.mkdtempSync(path.join(tempDir, 'ws-fork-'));
	store.state.conversations.push({
		id: parentId, project_id: store.state.projects[0].id, title: '主线开发',
		created_at: '2026-12-23T01:00:00.000Z', updated_at: '2026-12-23T01:00:00.000Z', participants: [],
	});
	store.state.chatRooms[parentId] = {
		id: parentId, lead: 'antigravity', workspace: dir, notes: '不要改动数据库 schema',
		modelSettings: { antigravity: { model: 'gemini-4-neon-high', effort: 'high' } },
		turns: [{ id: 't1', worker: 'antigravity', status: 'completed' }],
		sessions: { antigravity: 'parent-ag-session' },
	};
	store.state.conversationMessages[parentId] = [
		{ id: 1, conversation_id: parentId, sender_type: 'user', sender_id: 'user', sender_name: '你', content: '先看方案 A', message_type: 'message', created_at: '2026-12-23T01:01:00.000Z', metadata: { turnId: 't1' } },
		{ id: 2, conversation_id: parentId, sender_type: 'agent', sender_id: 'antigravity', sender_name: 'Antigravity', content: '方案 A 结论', message_type: 'response', created_at: '2026-12-23T01:02:00.000Z', metadata: { turnId: 't1', model: 'gemini-4-neon-high' } },
	];
	store.upsertSharedContext({ key: 'api-rule', title: '接口约束', value: '保持兼容 v1', author: 'codex-worker', conversationId: parentId });
	store.upsertSharedContext({ key: 'other-rule', title: '其他对话约束', value: '不应混入', author: 'codex-worker', conversationId: 'chat-unrelated' });

	const parentSnap = chatSnapshot(parentId);
	assert.deepEqual(parentSnap.sharedContext.map((item) => item.key), ['api-rule']);

	const summary = forkChat(parentId);
	assert.match(summary.id, /^chat-/);
	assert.equal(summary.title, '主线开发（分支）');

	const branchSnap = chatSnapshot(summary.id);
	assert.equal(branchSnap.workspace, dir);
	assert.equal(branchSnap.lead, 'antigravity');
	assert.equal(branchSnap.notes, '不要改动数据库 schema');
	assert.equal(branchSnap.messages.length, 2);
	assert.equal(branchSnap.messages[1].content, '方案 A 结论');
	assert.deepEqual(branchSnap.sharedContext.map((item) => item.key), ['api-rule']);
	assert.deepEqual(store.state.chatRooms[summary.id].sessions, {});
	assert.throws(() => forkChat('new'), /不支持派生分支/);
	assert.throws(() => forkChat('conv-codex-main'), /不支持派生分支/);
});

test('listChats supports full-text search across notes and messages and sorts pinned chats first', () => {
	const pinnedId = 'chat-saturn-pin';
	const bodyId = 'chat-saturn-body';
	const titleId = 'chat-saturn-title';
	store.state.conversations.push(
		{ id: pinnedId, project_id: store.state.projects[0].id, title: '日常入口', created_at: '2026-12-23T01:00:00.000Z', updated_at: '2026-12-23T01:00:00.000Z', participants: [] },
		{ id: bodyId, project_id: store.state.projects[0].id, title: '后端排查', created_at: '2026-12-23T02:00:00.000Z', updated_at: '2026-12-23T02:00:00.000Z', participants: [] },
		{ id: titleId, project_id: store.state.projects[0].id, title: 'Saturn 检索验证', created_at: '2026-12-23T01:30:00.000Z', updated_at: '2026-12-23T01:30:00.000Z', participants: [] },
	);
	store.state.chatRooms[pinnedId] = { id: pinnedId, lead: 'codex-worker', workspace: store.state.workspace, notes: '关键里程碑口令：saturn-note-key', turns: [], sessions: {} };
	store.state.chatRooms[bodyId] = { id: bodyId, lead: 'codex-worker', workspace: store.state.workspace, notes: '', turns: [], sessions: {} };
	store.state.chatRooms[titleId] = { id: titleId, lead: 'codex-worker', workspace: store.state.workspace, notes: '', turns: [], sessions: {} };
	store.state.conversationMessages[bodyId] = [
		{ id: 1, conversation_id: bodyId, sender_type: 'user', sender_id: 'user', sender_name: '你', content: '排查 Saturn 检索验证 的偶发超时', message_type: 'message', created_at: '2026-12-23T02:01:00.000Z' },
	];

	updateChat(pinnedId, { pinned: true });
	const recent = listChats('');
	assert.equal(recent[0].id, pinnedId);
	assert.equal(recent[0].pinned, true);

	const noteHits = listChats('saturn-note-key');
	assert.equal(noteHits.length, 1);
	assert.equal(noteHits[0].id, pinnedId);
	assert.match(noteHits[0].matchSnippet, /笔记：.*saturn-note-key/);

	const rankedHits = listChats('Saturn 检索验证');
	assert.equal(rankedHits[0].id, titleId);
	assert.equal(rankedHits[1].id, bodyId);
	assert.match(rankedHits[1].matchSnippet, /偶发超时/);
});

test('conversationMetrics deduplicates runs and aggregates per-worker tools, files and tokens', () => {
	const metrics = conversationMetrics(
		[
			{ id: 't1', delegationId: 'dlg-1', worker: 'codex-worker', model: 'gpt-6.2-sol', recordedRun: { toolCalls: 2, files: ['a.mjs'], usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } } },
			{ id: 't2', worker: 'deepseek-v4-1-flash', model: 'person-deepseek-v4-1-flash', recordedRun: { toolCalls: 1, files: ['b.mjs'], usage: { input_tokens: 40, output_tokens: 20 } } },
		],
		[
			{ id: 'dlg-1', workerId: 'codex-worker', model: 'gpt-6.2-sol', toolCalls: 2, changedFiles: ['a.mjs'], usage: { input_tokens: 100, output_tokens: 50, cached_read_tokens: 30, total_tokens: 150 } },
			{ id: 'dlg-2', workerId: 'antigravity', model: 'gemini-4-neon-high', toolCalls: 3, changedFiles: ['a.mjs', 'c.svelte'], usage: { input_tokens: 200, output_tokens: 100, cache_read_tokens: 50, total_tokens: 300 } },
		],
	);
	assert.equal(metrics.totalRuns, 3);
	assert.equal(metrics.totalToolCalls, 6);
	assert.deepEqual(metrics.changedFiles.sort(), ['a.mjs', 'b.mjs', 'c.svelte']);
	assert.equal(metrics.totalTokens, 510);
	assert.equal(metrics.cachedTokens, 80);
	const codex = metrics.workers.find((w) => w.worker === 'codex-worker');
	assert.equal(codex.runs, 1);
	assert.equal(codex.cachedTokens, 30);
});

test('exportChatMarkdown renders notes, scoped sharedContext, transcript and changed files', () => {
	const convId = 'chat-saturn-export';
	store.state.conversations.push({
		id: convId, project_id: store.state.projects[0].id, title: 'Saturn 发布记录',
		created_at: '2026-12-23T03:00:00.000Z', updated_at: '2026-12-23T03:00:00.000Z', participants: [],
	});
	store.state.chatRooms[convId] = { id: convId, lead: 'codex-worker', workspace: store.state.workspace, notes: '仅改前后端核心路径', turns: [], sessions: {} };
	store.upsertSharedContext({ key: 'release-tag', title: '发布标签', value: 'saturn-0.9.0', author: 'user', conversationId: convId });
	store.state.conversationMessages[convId] = [
		{ id: 1, conversation_id: convId, sender_type: 'user', sender_id: 'user', sender_name: '你', content: '生成变更摘要', message_type: 'message', created_at: '2026-12-23T03:01:00.000Z' },
		{ id: 2, conversation_id: convId, sender_type: 'agent', sender_id: 'codex-worker', sender_name: 'Codex', content: '已完成打包验证', message_type: 'response', created_at: '2026-12-23T03:02:00.000Z', metadata: { model: 'gpt-6.2-sol', files: ['README.md'] } },
	];
	const exported = exportChatMarkdown(convId);
	assert.equal(exported.filename, 'Saturn 发布记录.md');
	assert.match(exported.markdown, /# Saturn 发布记录/);
	assert.match(exported.markdown, /## 共享笔记[\s\S]*仅改前后端核心路径/);
	assert.match(exported.markdown, /发布标签.*saturn-0\.9\.0/);
	assert.match(exported.markdown, /### Codex · gpt-6\.2-sol[\s\S]*已完成打包验证[\s\S]*`README\.md`/);
});

test('formatReviewMessage formats structured dual-model conclusions cleanly', () => {
	const formatted = formatReviewMessage({
		recommendation: { text: '先合并 A 补丁', sources: ['a1'] },
		agreements: [{ text: '需要保留向后兼容', sources: ['a1', 'a2'] }],
		disagreements: [{ text: '缓存策略存在取舍', sources: ['a1', 'a2'] }],
		pending: [{ text: '补一条高并发压测', sources: ['a2'] }],
	});
	assert.match(formatted, /\*\*推荐结论\*\*[\s\S]*先合并 A 补丁/);
	assert.match(formatted, /\*\*一致意见\*\*[\s\S]*- 需要保留向后兼容/);
	assert.match(formatted, /\*\*分歧与判断\*\*[\s\S]*- 缓存策略存在取舍/);
	assert.match(formatted, /\*\*待验证事项\*\*[\s\S]*- 补一条高并发压测/);
	assert.equal(formatReviewMessage(null, '回退文本'), '回退文本');
});

test('listChats exposes live thread status, activeWorker and changedFileCount', () => {
	const convId = 'chat-live-status';
	store.state.conversations.push({
		id: convId, project_id: store.state.projects[0].id, title: '实时状态验证',
		created_at: '2026-12-24T10:00:00.000Z', updated_at: '2026-12-24T10:01:00.000Z', participants: [],
	});
	store.state.chatRooms[convId] = {
		id: convId, lead: 'codex-worker', workspace: store.state.workspace, notes: '', sessions: {},
		turns: [
			{ id: 't-done', worker: 'codex-worker', status: 'completed', run: { files: ['src/a.ts', 'src/b.ts'] } },
			{ id: 't-run', worker: 'antigravity', status: 'running', run: { files: ['src/b.ts', 'src/c.ts'] } },
		],
	};
	const live = listChats('').find((row) => row.id === convId);
	assert.equal(live.status, 'running');
	assert.equal(live.activeWorker, 'antigravity');
	assert.equal(live.changedFileCount, 3);
	store.state.chatRooms[convId].turns[1].status = 'completed';
	const idle = listChats('').find((row) => row.id === convId);
	assert.equal(idle.status, 'idle');
	assert.equal(idle.changedFileCount, 3);
});

test('sendChatMessage mode=steer prepends guidance and marks active turn steered', () => {
	const convId = 'chat-steer-verify';
	store.state.conversations.push({
		id: convId, project_id: store.state.projects[0].id, title: '中途引导测试',
		created_at: '2026-12-24T11:00:00.000Z', updated_at: '2026-12-24T11:00:00.000Z', participants: [],
	});
	store.state.chatRooms[convId] = {
		id: convId, lead: 'codex-worker', workspace: store.state.workspace, notes: '', sessions: {},
		turns: [{ id: 'turn-active', clientId: 'c-active', worker: 'codex-worker', model: 'gpt-6.2-sol', status: 'running', delegationId: null }],
		queuedTurns: [{ id: 'q-existing', clientId: 'c-old', prompt: '旧排队消息', worker: 'codex-worker', model: 'gpt-6.2-sol', queuedAt: '2026-12-24T11:00:01.000Z' }],
	};
	const steered = sendChatMessage(convId, { prompt: '先停一下，优先修滚动条', clientId: 'c-steer-1', mode: 'steer' });
	assert.equal(steered.steering, true);
	assert.equal(store.state.chatRooms[convId].turns[0].steered, true);
	assert.equal(store.state.chatRooms[convId].queuedTurns[0].prompt, '先停一下，优先修滚动条');
	assert.equal(store.state.chatRooms[convId].queuedTurns[0].steer, true);
	assert.equal(store.state.chatRooms[convId].queuedTurns[1].prompt, '旧排队消息');
});

test('buildTurnPrompt keeps Antigravity clean first turn free of internal wrappers', () => {
	const room = { id: 'chat-agy-clean', notes: '', turns: [], sessionNotes: {} };
	const built = buildTurnPrompt({
		room, worker: 'antigravity', turnId: 't1', userMessage: '帮我看看这个图标',
		sessionId: null, messages: [], preferences: '', scopedContext: [],
	});
	assert.equal(built.mode, 'clean');
	assert.equal(built.prompt, '帮我看看这个图标');
});

test('replaceProtobufStringAtPath safely re-encodes flat [18] and nested [17, 18] project_id fields', () => {
	// Field 1 (varint = 42), Field 18 (string = "default-cli-project"), Field 2 (string = "keep")
	const inner = Buffer.concat([
		Buffer.from([0x08, 42]),
		Buffer.from([0x92, 0x01, 19]), Buffer.from('default-cli-project', 'utf8'),
		Buffer.from([0x12, 4]), Buffer.from('keep', 'utf8'),
	]);
	const targetUuid = '2874a0c5-ec06-4724-91be-2b0c440ab402';
	const patchedFlat = replaceProtobufStringAtPath(inner, [18], 'default-cli-project', targetUuid);
	assert.ok(patchedFlat);
	assert.equal(patchedFlat.length, inner.length + (targetUuid.length - 'default-cli-project'.length));
	assert.ok(patchedFlat.includes(Buffer.from(targetUuid, 'utf8')));
	assert.ok(patchedFlat.includes(Buffer.from('keep', 'utf8')));
	// Round-trip back to original must be byte-for-byte identical
	const restoredFlat = replaceProtobufStringAtPath(patchedFlat, [18], targetUuid, 'default-cli-project');
	assert.deepEqual(restoredFlat, inner);

	// Wrap inside field 17 (tag = (17<<3)|2 = 0x8a 0x01) + trailing sibling field 3
	const outer = Buffer.concat([
		Buffer.from([0x8a, 0x01, inner.length]), inner,
		Buffer.from([0x1a, 3]), Buffer.from('end', 'utf8'),
	]);
	const patchedOuter = replaceProtobufStringAtPath(outer, [17, 18], 'default-cli-project', targetUuid);
	assert.ok(patchedOuter);
	const restoredOuter = replaceProtobufStringAtPath(patchedOuter, [17, 18], targetUuid, 'default-cli-project');
	assert.deepEqual(restoredOuter, outer);
});

test('antigravityContinuationOwner and antigravityDesktopMessages sync new Antigravity Desktop turns without duplicates', () => {
	const cleaned = cleanAntigravityUserText('<USER_REQUEST>\n[用户中途引导：上一轮已中止]\n帮我看看同步\n\n本轮额度建议：GPT 仍可用\n\n如需分工，用 shell 调工具\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-30\n</ADDITIONAL_METADATA>');
	assert.equal(cleaned, '帮我看看同步');

	const state = {
		conversations: [
			{
				id: 'history-orig-agy',
				imported: { source: 'antigravity-desktop', nativeThreadId: '45746ea9-4598-43c4-b53c-3b0a293b1ee5' },
				antigravityDesktopSessionId: 'a1bcc116-8547-4042-b45f-606257ff1afd',
			},
			{
				id: 'chat-native-agy',
			},
		],
		chatRooms: {
			'history-orig-agy': { sessions: { antigravity: 'a1bcc116-8547-4042-b45f-606257ff1afd' } },
			'chat-native-agy': { sessions: { antigravity: '3434b9dc-e3a9-48d4-b045-44df77b08be7' } },
		},
	};
	assert.equal(antigravityContinuationOwner(state, 'a1bcc116-8547-4042-b45f-606257ff1afd'), 'history-orig-agy');
	assert.equal(antigravityContinuationOwner(state, '3434b9dc-e3a9-48d4-b045-44df77b08be7'), 'chat-native-agy');
	assert.equal(antigravityContinuationOwner(state, '45746ea9-4598-43c4-b53c-3b0a293b1ee5'), undefined);

	const existing = [
		{ id: 1, sender_type: 'user', message_type: 'message', content: '现在读取对话速度也有点慢', created_at: '2026-12-25T12:45:18.620Z' },
		{ id: 2, sender_type: 'agent', message_type: 'response', content: '已优化为毫秒级秒开。', created_at: '2026-12-25T12:48:27.473Z' },
	];
	const desktopRows = [
		{ role: 'user', text: '<USER_REQUEST>\n[用户中途引导：已中止]\n现在读取对话速度也有点慢\n\n如需分工，用 shell\n</USER_REQUEST>', at: '2026-12-25T12:45:19.000Z' },
		{ role: 'assistant', text: '已优化为毫秒级秒开。', at: '2026-12-25T12:48:27.000Z', model: 'gemini-4-neon-high' },
		{ role: 'user', text: '<USER_REQUEST>\n软件是不是没有English\n</USER_REQUEST>', at: '2026-12-25T14:00:00.000Z' },
		{ role: 'assistant', text: '已经补齐中英双语界面并上线 Mars 0.9.3。', at: '2026-12-25T14:15:00.000Z', model: 'gemini-4-neon-high' },
	];
	const projected = antigravityDesktopMessages('a1bcc116-8547-4042-b45f-606257ff1afd', desktopRows, existing);
	assert.equal(projected.length, 2);
	assert.equal(projected[0].sender_type, 'user');
	assert.equal(projected[0].content, '软件是不是没有English');
	assert.equal(projected[1].sender_type, 'agent');
	assert.equal(projected[1].content, '已经补齐中英双语界面并上线 Mars 0.9.3。');
	assert.equal(projected[1].metadata.model, 'gemini-4-neon-high');
});

test('isBackgroundConversation hides duplicate antigravity-desktop imports already owned by a Fusion chat', async () => {
	const { isBackgroundConversation } = await import('../src/history-import.mjs');
	const ownedSession = '99999999-1111-2222-3333-444444444444';
	store.state.conversations.push({
		id: 'chat-fruit-demo',
		title: '给我生成一个水果垃圾箱',
		antigravityDesktopSessionId: ownedSession,
	});
	store.state.chatRooms['chat-fruit-demo'] = {
		id: 'chat-fruit-demo',
		lead: 'antigravity',
		workspace: store.state.workspace,
		sessions: { antigravity: ownedSession },
		turns: [],
	};
	const duplicateImport = {
		id: 'history-dup-fruit-demo',
		title: 'Design 3D fruit trash can',
		imported: { source: 'antigravity-desktop', nativeThreadId: ownedSession },
	};
	assert.equal(isBackgroundConversation(duplicateImport), true);
});

test('registerPendingApproval and resolvePendingApproval gate high-risk ACP tool calls cleanly', () => {
	const run = { id: 'dlg_apr_test', workerId: 'antigravity', model: 'gemini-4-neon-high', timeline: [] };
	let answered = undefined;
	const approval = registerPendingApproval(
		run,
		{
			title: 'Run shell command',
			kind: 'execute',
			rawInput: { command: 'rm -rf /tmp/fusion-build' },
			options: [
				{ optionId: 'opt_allow', name: 'Allow once', kind: 'allow_once' },
				{ optionId: 'opt_deny', name: 'Deny', kind: 'reject_once' },
			],
		},
		(choice) => { answered = choice; },
		{ timeoutMs: 60_000 },
	);
	assert.equal(run.pendingApproval.id, approval.id);
	assert.equal(approval.command, 'rm -rf /tmp/fusion-build');
	assert.equal(approval.options.length, 2);

	const resolved = resolvePendingApproval(approval.id, { optionId: 'opt_allow' });
	assert.equal(resolved.status, 'approved');
	assert.equal(answered, 'opt_allow');
	assert.equal(run.pendingApproval, null);
	// Second resolve returns null cleanly
	assert.equal(resolvePendingApproval(approval.id, { decision: 'deny' }), null);
});
