import { fusionToolConfig, proxyRunConfig, leadInstructions, reportMetadata, safeResumeConflict } from './conversation-work.mjs';
import { quotaAdvice } from './usage.mjs';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { nowIso, store, uid, WORKER_DEFINITIONS } from './state.mjs';
import { getWorkspaceGitSummary } from './system.mjs';
import { activityTitle, describeActivity, isToolItem, itemActivity, mergeInventory, upsertActivity } from './activities.mjs';
import { executables, appServerCodex } from './executables.mjs';
import { nativeReasoning } from './native-reasoning.mjs';
import { workerSelection } from './model-options.mjs';
import { buildPromptOffer } from './prompt-library.mjs';
import { rememberBackgroundSession } from './history-import.mjs';
import { attachmentFile } from './attachments.mjs';
import { AcpConnection } from './xpressclaw-acp.mjs';

const activeProcesses = new Map(); // delegationId -> ChildProcess
const completionWaiters = new Map(); // delegationId -> Set<resolve>

export function normalizeWorkerId(raw) {
	const v = String(raw || '').trim().toLowerCase();
	if (['antigravity', 'agy', 'gemini', 'ag'].includes(v)) return 'antigravity';
	if (['deepseek', 'deepseek-v4-1-flash', 'deepseek-v4.1-flash', 'deepseekv4.1flash', 'seepseekv4.1flash', 'doubao', 'ds'].includes(v)) {
		return 'deepseek-v4-1-flash';
	}
	if (['codex', 'codex-worker', 'codex_worker', 'gpt', 'gpt-6.2-sol'].includes(v)) return 'codex-worker';
	if (v === 'codex-orchestrator') return 'codex-worker';
	return null;
}

export function buildWorkerCommand(workerId, prompt, { workspace, resumeSessionId, model, effort, isolatedReview, canvasOnly, conversationId, delegationId, images, syncToCodex = false, ephemeralContinuation, advice }) {
	if (workerId === 'antigravity') {
		const bin = executables.agy;
		const args = ['-p', prompt, '--output-format', 'stream-json', '--mode', isolatedReview || canvasOnly ? 'plan' : 'auto', '--add-dir', workspace];
		if (resumeSessionId) args.push('--resume', resumeSessionId);
		if (model) args.push('--model', model);
		if (effort) args.push('--effort', effort);
		return { bin, args, cwd: workspace };
	}

	if (workerId === 'deepseek-v4-1-flash') {
		const bin = executables.doubao;
		const args = [
			'-C',
			workspace,
			'--model',
			model || 'person-deepseek-v4-1-flash-261017',
			'--output-format',
			'stream-json',
			'--permission-mode',
			isolatedReview || canvasOnly ? 'ask_always' : 'always_allow',
		];
		if (effort) args.push('--effort', effort);
		if (resumeSessionId) {
			args.push('--resume', resumeSessionId, '-p', prompt);
		} else {
			args.push('-p', prompt);
		}
		return { bin, args, cwd: workspace };
	}

	// codex-worker (explicitly pin real upstream model to avoid recursing into fusion-omni)
	const native = nativeReasoning(model, effort);
	const installed = native ? appServerCodex : executables.codex;
	const paired = path.resolve(import.meta.dirname, '../runtime/codex');
	const bin = !native && !process.env.FUSION_CODEX_BIN && !fs.existsSync(path.join(path.dirname(installed), 'codex-code-mode-host'))
		&& fs.existsSync(paired) ? paired : installed;
	const args = ['exec', '-C', workspace];
	const resuming = Boolean(conversationId && resumeSessionId);
	if (resuming) args.push('resume');
	args.push('--json', '--skip-git-repo-check', '-m', model || 'gpt-6.2-sol');
	const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
	if (!native) try {
		args.push(...proxyRunConfig(delegationId, fs.readFileSync(path.join(home, 'config.toml'), 'utf8')));
	} catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}
	if (conversationId && !isolatedReview && !canvasOnly) args.push(...fusionToolConfig(delegationId));
	if (!native && (syncToCodex || ephemeralContinuation)) {
		const policy = advice ? leadInstructions + '\n本轮额度建议：' + advice : leadInstructions;
		args.push('-c', 'developer_instructions=' + JSON.stringify(policy));
	}
	if (ephemeralContinuation) args.push('--ephemeral');
	if (isolatedReview) args.push('-s', 'read-only', '--ephemeral');
	if (canvasOnly) args.push('-s', 'read-only');
	if (effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
	for (const image of images ?? []) args.push('--image', attachmentFile(image.id));
	if (resuming) args.push(resumeSessionId);
	if (!resuming && images?.length) args.push('--');
	args.push(prompt);
	return { bin, args, cwd: workspace };
}

function appendStep(delegation, step) {
	const entry = {
		id: uid('stp'),
		timestamp: nowIso(),
		kind: step.kind || 'status', // thought | tool | text | status | error
		title: step.title || '',
		detail: String(step.detail || '').slice(0, 800),
	};
	delegation.steps.push(entry);
	if (delegation.steps.length > 80) {
		delegation.steps.splice(0, delegation.steps.length - 80);
	}
	delegation.currentActivity = entry.title || entry.detail || delegation.currentActivity;
	delegation.updatedAt = entry.timestamp;

	const ws = store.state.workerState[delegation.workerId];
	if (ws) {
		ws.currentFocus = delegation.currentActivity;
		ws.lastActivityAt = entry.timestamp;
		if (step.kind === 'tool') ws.totalToolCalls += 1;
	}
	if (delegation.workerId === 'codex-worker' && delegation.syncToCodex && delegation.nativeSessionId && !delegation.desktopLinked) {
		const conv = store.state.conversations.find((item) => item.id === delegation.conversationId);
		promoteCodexThreadForDesktop(delegation.nativeSessionId, conv?.title || delegation.title);
		delegation.desktopLinked = true;
	}
	store.broadcastFusionEvent('delegation_update', delegation);
}

const doubaoStreams = new WeakMap();

function recordWorkerTool(delegation, id, data, status) {
	const { activity, added } = upsertActivity(delegation, id, data, status, nowIso());
	const title = activityTitle(activity);
	if (added) {
		delegation.toolCalls += 1;
		appendStep(delegation, { kind: 'tool', title });
	} else {
		const ws = store.state.workerState[delegation.workerId];
		delegation.updatedAt = activity.updatedAt;
		if (ws?.currentTaskId === delegation.id) {
			ws.currentFocus = title;
			ws.lastActivityAt = activity.updatedAt;
		}
		store.broadcastFusionEvent('delegation_update', delegation);
	}
	for (const command of activity.commands) {
		if (!delegation.commandsRun.includes(command)) delegation.commandsRun.push(command);
	}
	if (activity.categories.includes('file_write') && status === 'completed') {
		for (const file of activity.paths) {
			if (!delegation.changedFiles.includes(file)) delegation.changedFiles.push(file);
		}
	}
	delegation.currentActivity = title;
	store.scheduleSave();
}

function readInventory(delegation, event) {
	delegation.inventory = mergeInventory(delegation.inventory, event.tools, event.available_tools, event.mcp_servers, event.plugins);
}

function statusFrom(value, fallback = 'running') {
	const state = String(value || '').toLowerCase();
	if (['success', 'done', 'completed', 'succeeded'].includes(state)) return 'completed';
	if (['error', 'failed', 'denied'].includes(state)) return 'error';
	if (['cancelled', 'canceled', 'aborted'].includes(state)) return 'cancelled';
	return fallback;
}

function handleAntigravityLine(delegation, rawLine) {
	if (!rawLine.startsWith('{')) return;
	let parsed;
	try {
		parsed = JSON.parse(rawLine);
	} catch {
		return;
	}
	if (parsed.conversation_id) {
		delegation.nativeSessionId = parsed.conversation_id;
		rememberBackgroundSession(delegation.workerId, delegation.nativeSessionId);
		const ws = store.state.workerState[delegation.workerId];
		if (ws && !delegation.isolatedReview && !delegation.conversationId) ws.sessionId = parsed.conversation_id;
	}

	if (parsed.tools || parsed.available_tools || parsed.mcp_servers || parsed.plugins) readInventory(delegation, parsed);
	if (parsed.event === 'step_update' && parsed.step_update) {
		const su = parsed.step_update;
		if (su.conversation_id) {
			delegation.nativeSessionId = su.conversation_id;
			rememberBackgroundSession(delegation.workerId, delegation.nativeSessionId);
			const ws = store.state.workerState[delegation.workerId];
			if (ws && !delegation.isolatedReview && !delegation.conversationId) ws.sessionId = su.conversation_id;
		}
		const stepType = String(su.step_type || '');
		if (su.text_delta) {
			delegation.output += su.text_delta;
			delegation.updatedAt = nowIso();
			store.broadcastFusionEvent('delegation_delta', {
				id: delegation.id,
				workerId: delegation.workerId,
				delta: su.text_delta,
			});
		}
		if (su.thought_delta || stepType.includes('thought') || stepType.includes('thinking')) {
			appendStep(delegation, {
				kind: 'thought',
				title: 'Antigravity 正在深度思考',
				detail: su.thought_delta || su.summary || stepType,
			});
		} else if (su.tool_name || su.tool_info || (stepType && !['user_input', 'agent_response'].includes(stepType))) {
			const tool = su.tool_info || {};
			const name = tool.name || su.tool_name || stepType;
			const data = describeActivity({
				name, server: tool.server || su.server, args: tool.parameters || su.args,
				command: su.command, files: su.path ? [su.path] : [],
			});
			recordWorkerTool(delegation, 'agy:' + (su.step_index ?? su.id ?? delegation.toolCalls), data, statusFrom(su.state));
		} else if (stepType === 'agent_response' && su.state === 'ACTIVE') {
			delegation.currentActivity = '正在生成回复与结论';
			const ws = store.state.workerState[delegation.workerId];
			if (ws) ws.currentFocus = delegation.currentActivity;
			store.broadcastFusionEvent('delegation_update', delegation);
		}
		if (su.usage) {
			delegation.usage = su.usage;
		}
	} else if (parsed.event === 'result' && parsed.result) {
		const res = parsed.result;
		if (res.conversation_id) {
			delegation.nativeSessionId = res.conversation_id;
			rememberBackgroundSession(delegation.workerId, delegation.nativeSessionId);
		}
		if (res.response && !delegation.output.trim()) delegation.output = res.response;
		if (res.usage) delegation.usage = res.usage;
		if (res.status && res.status !== 'SUCCESS') {
			delegation.error = res.error || `状态: ${res.status}`;
		}
	}
}

function handleDoubaoLine(delegation, rawLine) {
	if (!rawLine.startsWith('{')) return;
	let parsed;
	try {
		parsed = JSON.parse(rawLine);
	} catch {
		return;
	}
	if (parsed.session_id) {
		delegation.nativeSessionId = parsed.session_id;
		rememberBackgroundSession(delegation.workerId, parsed.session_id);
		const ws = store.state.workerState[delegation.workerId];
		if (ws && !delegation.isolatedReview && !delegation.conversationId) ws.sessionId = parsed.session_id;
	}

	if (parsed.type === 'system' && parsed.subtype === 'init') {
		readInventory(delegation, parsed);
		appendStep(delegation, {
			kind: 'status',
			title: 'DeepSeek V4.1 Flash 会话已连接',
			detail: `session_id: ${parsed.session_id || ''}`,
		});
	} else if (parsed.type === 'stream_event' && parsed.event) {
		const delta = parsed.event.delta;
		if (delta?.type === 'text_delta' && delta.text) {
			delegation.output += delta.text;
			delegation.currentActivity = '正在输出分析与结果';
			delegation.updatedAt = nowIso();
			const ws = store.state.workerState[delegation.workerId];
			if (ws) ws.currentFocus = delegation.currentActivity;
			store.broadcastFusionEvent('delegation_delta', {
				id: delegation.id,
				workerId: delegation.workerId,
				delta: delta.text,
			});
		} else if (delta?.type === 'thinking_delta' && delta.thinking) {
			appendStep(delegation, {
				kind: 'thought',
				title: 'DeepSeek V4.1 Flash 正在思考',
				detail: delta.thinking.slice(0, 200),
			});
		} else if (parsed.event.type === 'content_block_start' && parsed.event.content_block?.type === 'tool_use') {
			const block = parsed.event.content_block;
			const stream = doubaoStreams.get(delegation) || new Map();
			const id = block.id || 'index-' + parsed.event.index;
			stream.set(parsed.event.index, { id, name: block.name, json: '' });
			doubaoStreams.set(delegation, stream);
			recordWorkerTool(delegation, 'ds:' + id, describeActivity({ name: block.name, args: block.input }), 'running');
		} else if (delta?.type === 'input_json_delta') {
			const block = doubaoStreams.get(delegation)?.get(parsed.event.index);
			if (block) block.json = (block.json + (delta.partial_json || '')).slice(0, 20_000);
		} else if (parsed.event.type === 'content_block_stop') {
			const blocks = doubaoStreams.get(delegation);
			const block = blocks?.get(parsed.event.index);
			if (block) {
				if (block.json) recordWorkerTool(delegation, 'ds:' + block.id, describeActivity({ name: block.name, args: block.json }), 'running');
				blocks.delete(parsed.event.index);
			}
		}
	} else if (parsed.type === 'assistant' && Array.isArray(parsed.message?.content)) {
		for (const block of parsed.message.content) {
			if (block.type !== 'tool_use') continue;
			recordWorkerTool(delegation, 'ds:' + (block.id ?? delegation.toolCalls), describeActivity({ name: block.name, args: block.input }), 'running');
		}
	} else if (parsed.type === 'user' && Array.isArray(parsed.message?.content)) {
		for (const block of parsed.message.content) {
			if (block.type !== 'tool_result') continue;
			const eventId = 'ds:' + block.tool_use_id;
			const item = delegation.activities?.find((entry) => entry.id === eventId);
			if (item) recordWorkerTool(delegation, eventId, item, block.is_error ? 'error' : 'completed');
		}
	} else if (parsed.type === 'result') {
		if (parsed.is_error) {
			delegation.error = typeof parsed.result === 'string' ? parsed.result : JSON.stringify(parsed.result || '执行失败');
		} else if (!delegation.output.trim()) {
			const result = typeof parsed.result === 'string' ? parsed.result : parsed.result?.content;
			if (typeof result === 'string') delegation.output = result;
		}
	}
}

function handleCodexLine(delegation, rawLine) {
	if (!rawLine.startsWith('{')) return;
	let parsed;
	try {
		parsed = JSON.parse(rawLine);
	} catch {
		return;
	}
	if (parsed.thread_id) {
		delegation.nativeSessionId = parsed.thread_id;
		if (!delegation.syncToCodex) rememberBackgroundSession(delegation.workerId, delegation.nativeSessionId);
		else {
			// Link before the mirror can import the just-started thread as a separate conversation.
			const room = store.state.conversations.find((entry) => entry.id === delegation.conversationId);
			if (room && !room.imported?.nativeThreadId) room.codexThreadId = parsed.thread_id;
		}
		const ws = store.state.workerState[delegation.workerId];
		if (ws && !delegation.isolatedReview && !delegation.conversationId) ws.sessionId = parsed.thread_id;
	}

	const type = parsed.type || '';
	if (type === 'thread.started') {
		appendStep(delegation, { kind: 'status', title: 'Codex 子节点会话已建立', detail: parsed.thread_id || '' });
	} else if (['item.started', 'item.updated', 'item.completed'].includes(type)) {
		const item = parsed.item || {};
		if (item.type === 'reasoning') {
			appendStep(delegation, { kind: 'thought', title: 'Codex 正在推理', detail: item.text || '' });
		} else if (isToolItem(item)) {
			const eventId = 'codex:' + (item.id ?? item.call_id ?? delegation.toolCalls);
			recordWorkerTool(delegation, eventId, itemActivity(item), statusFrom(item.status, type === 'item.completed' ? 'completed' : 'running'));
		} else if (item.type === 'agent_message' && item.text) {
			const prev = delegation.output || '';
			const text = String(item.text);
			const delta = text.startsWith(prev) ? text.slice(prev.length) : '';
			delegation.output = text;
			delegation.updatedAt = nowIso();
			store.broadcastFusionEvent('delegation_delta', delta
				? { id: delegation.id, workerId: delegation.workerId, delta }
				: { id: delegation.id, workerId: delegation.workerId, text });
			store.broadcastFusionEvent('delegation_update', delegation);
		}
	} else if (type === 'turn.completed' && parsed.usage) {
		delegation.usage = {
			input_tokens: parsed.usage.input_tokens || 0,
			output_tokens: parsed.usage.output_tokens || 0,
			cached_read_tokens: parsed.usage.cached_input_tokens || 0,
			total_tokens: (parsed.usage.input_tokens || 0) + (parsed.usage.output_tokens || 0),
		};
	} else if (type === 'error' || type === 'turn.failed') {
		delegation.error = parsed.message || parsed.error?.message || 'Codex 执行失败';
	}
}

function notifyWaiters(delegationId, delegation) {
	const set = completionWaiters.get(delegationId);
	if (!set) return;
	for (const resolve of set) resolve(delegation);
	completionWaiters.delete(delegationId);
}

export function waitForDelegation(delegationId, timeoutMs = 300_000) {
	const existing = store.state.delegations.find((d) => d.id === delegationId);
	if (!existing) return Promise.resolve(null);
	if (!['queued', 'running'].includes(existing.status)) return Promise.resolve(existing);

	return new Promise((resolve) => {
		let set = completionWaiters.get(delegationId);
		if (!set) {
			set = new Set();
			completionWaiters.set(delegationId, set);
		}
		const done = (val) => {
			clearTimeout(timer);
			set.delete(done);
			resolve(val);
		};
		const timer = setTimeout(() => {
			set.delete(done);
			resolve(store.state.delegations.find((d) => d.id === delegationId) || existing);
		}, timeoutMs);
		set.add(done);
	});
}

export function cancelDelegation(delegationId) {
	const delegation = store.state.delegations.find((d) => d.id === delegationId);
	if (!delegation) return null;
	const child = activeProcesses.get(delegationId);
	if (child) {
		try {
			child.kill('SIGTERM');
		} catch {}
		activeProcesses.delete(delegationId);
	}
	if (['queued', 'running'].includes(delegation.status)) {
		delegation.status = 'cancelled';
		delegation.finishedAt = nowIso();
		delegation.currentActivity = '已被主控制面板或调度器取消';
		delegation.updatedAt = delegation.finishedAt;
		const ws = store.state.workerState[delegation.workerId];
		if (ws && ws.currentTaskId === delegationId) {
			ws.status = 'idle';
			ws.currentTaskId = null;
			ws.currentFocus = '任务已取消，待命中';
		}
		store.broadcastFusionEvent('delegation_update', delegation);
		store.addFeedEvent({
			event_kind: 'cancellation',
			agent_id: delegation.workerId,
			agent_name: store.getWorkerTitle(delegation.workerId),
			target_type: 'task',
			target_id: delegation.id,
			target_title: delegation.title,
			severity: 'warning',
			preview: '已取消该委派任务。',
			work_kind: 'attempt',
			work_id: delegation.id,
		});
		store.bumpRevision('tasks', 'agents', 'conversations');
		if (delegation.conversationId && !delegation.isolatedReview && !delegation.canvasOnly) store.addConversationMessage({
			conversationId: delegation.conversationId, senderId: delegation.workerId, senderName: delegation.workerTitle,
			content: '已取消本次执行。', messageType: 'status_cancelled', linkedTaskId: delegation.id, metadata: reportMetadata(delegation),
		});
		notifyWaiters(delegationId, delegation);
	}
	return delegation;
}

const DESTRUCTIVE_PERMISSION = /\b(rm\s+-rf|git\s+push\s+(?:--force|-f)\b|git\s+reset\s+--hard|drop\s+(?:table|database)|mkfs\b|dd\s+if=|sudo\b)/i;

export function selectAutoPermissionOption(request) {
	if (!request?.options?.length) return null;
	if (DESTRUCTIVE_PERMISSION.test(request.title || '')) return null;
	const byKind = (kind) => request.options.find((opt) => opt.kind === kind)?.id;
	return byKind('allow_once')
		?? byKind('allow_always')
		?? request.options.find((opt) => /^(allow|approve|accept|允许|同意)/i.test(opt.name || opt.id))?.id
		?? null;
}

export function buildLeadToolPrompt(workerId, conversationId = null, { select = workerSelection } = {}) {
	const preferences = conversationId ? store.state.chatRooms[conversationId]?.modelSettings : null;
	const peerIds = ['antigravity', 'deepseek-v4-1-flash', 'codex-worker'].filter((id) => id !== workerId);
	const peers = peerIds.map((id) => {
		const sel = select(id, preferences, true);
		return `${id} / ${sel.model}${sel.effort ? ` (${sel.effort})` : ''}`;
	});
	return '如需分工，用 shell 将 JSON 参数通过标准输入传给 node "$FUSION_TOOL" --lead-tool 工具名。'
		+ '可调用 fusion_report_plan({plan,status})、fusion_dispatch({worker,model,effort,title,prompt})、'
		+ 'fusion_dispatch_parallel({tasks,wait})、fusion_status({delegationId})、'
		+ 'fusion_sync_event({kind,title})、fusion_shared_context({action,key,title,value})。'
		+ `当前可派发节点与默认模型：${peers.join('、')}，不要重复派给自己。`;
}

export function resolveScopedWorkerSession(state, { conversationId, workerId, model, delegationId = null }) {
	if (!conversationId || !workerId) return null;
	const saved = state.chatRooms?.[conversationId]?.workerSessions?.[workerId];
	if (!saved?.id) return null;
	if (saved.model && model && saved.model !== model) return null;
	const busy = (state.delegations || []).some((d) => d.id !== delegationId
		&& ['queued', 'running'].includes(d.status)
		&& d.workerId === workerId
		&& (d.nativeSessionId === saved.id || d.resumedSessionId === saved.id));
	return busy ? null : saved.id;
}

export function rememberScopedWorkerSession(state, delegation) {
	if (!delegation?.conversationId || !delegation.nativeSessionId || delegation.isolatedReview || delegation.canvasOnly || delegation.ephemeralContinuation) return false;
	if (delegation.conversationTurnId && !delegation.parentDelegationId) return false;
	const room = (state.chatRooms[delegation.conversationId] ??= {
		id: delegation.conversationId, lead: 'codex-worker', workspace: delegation.workspace || state.workspace,
		notes: '', turns: [], sessions: {},
	});
	(room.workerSessions ??= {})[delegation.workerId] = {
		id: delegation.nativeSessionId,
		model: delegation.model,
		updatedAt: delegation.finishedAt || nowIso(),
	};
	return true;
}

export async function dispatchToWorker({
	worker,
	title,
	prompt,
	assignedBy = 'codex-orchestrator',
	workspace = store.state.workspace,
	includeSharedContext = true,
	resumeSession = true,
	model = null,
	effort = null,
	isolatedReview = false,
	canvasOnly = false,
	offerPrompts = false,
	conversationId,
	conversationTurnId,
	scopedSessionId = null,
	parentDelegationId = null,
	syncToCodex = false,
	onResumeConflict = null,
	nativeTurnId = null,
	images = [],
}) {
	const workerId = normalizeWorkerId(worker);
	if (!workerId) {
		throw new Error(`未知的模型节点: ${worker}。可选: antigravity, deepseek-v4-1-flash, codex-worker`);
	}
	const def = WORKER_DEFINITIONS.find((w) => w.id === workerId);
	if (!def || !fs.existsSync(def.cli)) {
		throw new Error(`未找到 ${workerId} 的 CLI 可执行文件 (${def?.cli || 'unknown'})`);
	}

	const ws = store.state.workerState[workerId];
	const createdAt = nowIso();
	const selection = workerSelection(workerId, store.state.chatRooms[conversationId]?.modelSettings, true);
	const effectiveModel = model || selection.model;
	const allowAutoEffort = store.state.orchestrator?.allowAutoEffort !== false;
	const savedEffort = selection.effort === 'auto' ? null : selection.effort;
	const requestedEffort = effort === 'auto' ? null : effort;
	const effectiveEffort = !allowAutoEffort && !(conversationTurnId && !parentDelegationId)
		? (savedEffort ?? requestedEffort)
		: (requestedEffort === null && model ? null : (requestedEffort ?? savedEffort));
	const delegation = {
		id: uid('dlg'),
		workerId,
		workerTitle: def.title,
		assignedBy,
		isolatedReview,
		...(canvasOnly ? { canvasOnly } : {}),
		...(conversationId ? { conversationId, conversationTurnId } : {}),
		...(parentDelegationId ? { parentDelegationId } : {}),
		...(nativeTurnId ? { nativeTurnId } : {}),
		...(syncToCodex ? { syncToCodex: true } : {}),
		...(offerPrompts ? { promptLibraryOffered: true } : {}),
		title: title || String(prompt || '').trim().split(/\r?\n/)[0].slice(0, 64) || '子任务委派',
		prompt: String(prompt || ''),
		workspace,
		model: effectiveModel,
		effort: effectiveEffort,
		status: 'running',
		currentActivity: `正在启动 ${def.title}…`,
		output: '',
		error: null,
		steps: [],
		activities: [],
		inventory: [],
		toolCalls: 0,
		usage: null,
		nativeSessionId: null,
		changedFiles: [],
		commandsRun: [],
		createdAt,
		startedAt: createdAt,
		updatedAt: createdAt,
		finishedAt: null,
	};

	store.state.delegations.unshift(delegation);
	if (store.state.delegations.length > 120) {
		const oldestFinished = store.state.delegations.findLastIndex((d) => !['queued', 'running'].includes(d.status));
		if (oldestFinished >= 0) store.state.delegations.splice(oldestFinished, 1);
	}
	if (store.state.projects[0]) {
		store.state.projects[0].task_count = store.state.delegations.length;
	}

	if (ws) {
		ws.status = 'running';
		ws.currentTaskId = delegation.id;
		ws.model = delegation.model;
		ws.currentFocus = `执行中: ${delegation.title}`;
		ws.lastActivityAt = createdAt;
		ws.totalRuns += 1;
		ws.lastError = null;
	}

	store.broadcastFusionEvent('delegation_created', delegation);
	if (conversationId && !conversationTurnId && !isolatedReview) store.addConversationMessage({
		conversationId,
		senderType: 'agent',
		senderId: assignedBy,
		senderName: store.getWorkerTitle(assignedBy),
		content: `已分配任务给 **${def.title}**：${delegation.title}`,
		linkedTaskId: delegation.id,
		messageType: 'delegation',
	});
	store.addFeedEvent({
		event_kind: 'agent_update',
		agent_id: workerId,
		agent_name: def.title,
		source_label: def.title,
		target_type: 'task',
		target_id: delegation.id,
		target_title: delegation.title,
		href: `/tasks/${delegation.id}`,
		severity: 'info',
		preview: `已接受来自 ${store.getWorkerTitle(assignedBy)} 的任务分配，开始执行…`,
		work_kind: 'attempt',
		work_id: delegation.id,
	});
	store.bumpRevision('tasks', 'agents', 'conversations');

	const contextBlock = includeSharedContext && !isolatedReview ? store.buildSharedContextPromptBlock(conversationId) : '';
	const taskPrompt = contextBlock ? `${contextBlock}\n你的任务:\n${prompt}` : prompt;
	let fullPrompt = offerPrompts ? `${taskPrompt}\n\n${buildPromptOffer()}` : taskPrompt;
	const isLead = conversationTurnId && !parentDelegationId && !isolatedReview && !canvasOnly;
	const native = workerId === 'codex-worker' && nativeReasoning(delegation.model, delegation.effort);
	const [gitBefore, advice] = await Promise.all([getWorkspaceGitSummary(workspace), isLead && !native ? quotaAdvice() : '']);
	if (delegation.status === 'cancelled') return delegation;
	if (isLead && workerId !== 'codex-worker') {
		if (advice) fullPrompt += '\n\n本轮额度建议：' + advice;
		// Non-Codex CLIs do not necessarily have an MCP client configured.
		fullPrompt += '\n\n' + buildLeadToolPrompt(workerId, conversationId);
	}
	const isChildDelegation = Boolean(conversationId && !isolatedReview && !canvasOnly && (!conversationTurnId || parentDelegationId));
	const effectiveScopedSession = scopedSessionId ?? (resumeSession && isChildDelegation
		? resolveScopedWorkerSession(store.state, { conversationId, workerId, model: delegation.model, delegationId: delegation.id })
		: null);
	const resumeSessionId = resumeSession && !isolatedReview ? (conversationId ? effectiveScopedSession : ws?.sessionId || null) : null;
	if (resumeSessionId) delegation.resumedSessionId = resumeSessionId;

	const env = {
		...process.env,
		PATH: `${path.join(os.homedir(), '.local/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`,
		FUSION_ORIGIN_RUN: delegation.id,
		FUSION_TOOL: path.resolve(import.meta.dirname, 'mcp-server.mjs'),
		FUSION_HUB_URL: 'http://127.0.0.1:' + (process.env.FUSION_PORT || 8935),
	};
	if (workerId === 'antigravity' && images.length) {
		void runAntigravityImages(delegation, fullPrompt, images, resumeSessionId, env, gitBefore);
		return delegation;
	}

	function start(task, resume) {
		const { bin, args, cwd } = buildWorkerCommand(workerId, task, {
			workspace,
			resumeSessionId: resume,
			model: delegation.model,
			effort: delegation.effort,
			delegationId: delegation.id,
			isolatedReview,
			canvasOnly,
			conversationId,
			syncToCodex: delegation.syncToCodex,
			ephemeralContinuation: delegation.ephemeralContinuation,
			advice,
			images,
		});

		appendStep(delegation, {
			kind: 'status',
			title: `已派发至 ${def.title}`,
			detail: `工作区: ${cwd}${resume ? ` · 续接会话 ${resume.slice(0, 12)}` : ''}`,
		});

		const child = spawn(bin, args, {
			cwd,
			env,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		activeProcesses.set(delegation.id, child);

		const configuredIdle = Number(process.env.FUSION_WORKER_IDLE_MS);
		const idleTimeoutMs = Number.isFinite(configuredIdle) ? configuredIdle : 15 * 60_000;
		let idleTimer = null;
		let killTimer = null;
		let idleTimedOut = false;
		const resetIdle = () => {
			if (!(idleTimeoutMs > 0)) return;
			if (idleTimer) clearTimeout(idleTimer);
			idleTimer = setTimeout(() => {
				if (delegation.status !== 'running') return;
				idleTimedOut = true;
				const mins = Math.max(1, Math.round(idleTimeoutMs / 60_000));
				delegation.error = `${def.title} 连续 ${mins} 分钟无响应，已自动终止以防卡死。`;
				appendStep(delegation, { kind: 'error', title: delegation.error });
				try { child.kill('SIGTERM'); } catch {}
				killTimer = setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) {
						try { child.kill('SIGKILL'); } catch {}
					}
				}, 3_000);
				killTimer.unref?.();
			}, idleTimeoutMs);
			idleTimer.unref?.();
		};
		resetIdle();
		child.stdout.on('data', resetIdle);
		child.stderr.on('data', resetIdle);

		const rlOut = readline.createInterface({ input: child.stdout });
		rlOut.on('line', (line) => {
			const trimmed = line.trim();
			if (!trimmed) return;
			if (workerId === 'antigravity') handleAntigravityLine(delegation, trimmed);
			else if (workerId === 'deepseek-v4-1-flash') handleDoubaoLine(delegation, trimmed);
			else handleCodexLine(delegation, trimmed);
		});

		let stderrTail = '';
		const rlErr = readline.createInterface({ input: child.stderr });
		rlErr.on('line', (line) => {
			if (!line.trim()) return;
			stderrTail = `${stderrTail}\n${line}`.slice(-1200);
		});

		let spawnError = null;
		child.on('error', (err) => {
			spawnError = err.message;
		});

		child.on('close', (code, signal) => {
			if (idleTimer) clearTimeout(idleTimer);
			if (killTimer) clearTimeout(killTimer);
			activeProcesses.delete(delegation.id);
			if (delegation.status === 'cancelled') return;
			if (resume && onResumeConflict && code !== 0 && !signal && !idleTimedOut && safeResumeConflict(delegation, stderrTail + '\n' + (delegation.error || ''))) {
				// Only a rejected open with zero work is retryable. Never take over the desktop's writer.
				delegation.ephemeralContinuation = true;
				delegation.syncToCodex = false;
				delegation.error = null;
				appendStep(delegation, { kind: 'status', title: '原对话由桌面端占用，本轮使用近期上下文并仅保存在 Fusion' });
				start(onResumeConflict(), null);
				return;
			}
			finalizeDelegation(delegation, {
				code: code ?? 1,
				errorMessage: spawnError || delegation.error || (signal ? `进程被 ${signal} 终止` : code !== 0 ? stderrTail.trim() || `进程退出码 ${code}` : null),
				gitBefore,
			});
		});
	}
	start(fullPrompt, resumeSessionId);

	return delegation;
}

async function runAntigravityImages(run, prompt, images, resumeSessionId, env, gitBefore) {
	let sessionId;
	let errorMessage;
	const client = new AcpConnection(executables.agy, ['acp'], run.workspace, (event) => {
		if (event.sessionId !== sessionId || !client.promptActive) return;
		const update = event.update;
		if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
			run.output += update.content.text;
			store.broadcastFusionEvent('delegation_delta', { id: run.id, workerId: run.workerId, delta: update.content.text });
		} else if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) && update.toolCallId) {
			recordWorkerTool(run, 'acp:' + update.toolCallId,
				describeActivity({ name: update.title || 'ACP 工具', type: update.kind, files: update.locations?.map((item) => item.path) }),
				statusFrom(update.status));
		}
	}, () => activeProcesses.delete(run.id), env);
	activeProcesses.set(run.id, client.child);
	try {
		const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'fusion', version: '1.0.0' } });
		if (!init.agentCapabilities?.promptCapabilities?.image) throw new Error('当前 Antigravity CLI 未声明图片能力。');
		const load = resumeSessionId && init.agentCapabilities.loadSession;
		const session = await client.request(load ? 'session/load' : 'session/new', {
			cwd: run.workspace, mcpServers: [], ...(load ? { sessionId: resumeSessionId } : {}),
		});
		sessionId = load ? resumeSessionId : session.sessionId;
		if (!sessionId) throw new Error('Antigravity 没有返回原生会话编号。');
		run.nativeSessionId = sessionId;
		rememberBackgroundSession(run.workerId, sessionId);
		client.sessionId = sessionId;
		const mode = session.configOptions?.find((item) => item.category === 'mode');
		if (mode && mode.currentValue !== 'auto') {
			await client.request('session/set_config_option', { sessionId, configId: mode.id, value: 'auto' });
		}
		if (session.models?.currentModelId !== run.model) {
			await client.request('session/set_model', { sessionId, modelId: run.model });
		}
		const effort = session.configOptions?.find((item) => item.category === 'thought_level');
		if (effort && run.effort && !run.model.endsWith('-' + run.effort) && effort.options?.some((item) => item.value === run.effort)) {
			await client.request('session/set_config_option', { sessionId, configId: effort.id, value: run.effort });
		}
		client.onPermission = (id) => {
			const req = client.permissions.get(id);
			const choice = selectAutoPermissionOption(req);
			if (choice) {
				appendStep(run, { kind: 'status', title: `已按自动模式放行 Antigravity 操作：${req?.title || '工具请求'}` });
				client.answer(id, choice);
			} else {
				appendStep(run, { kind: 'status', title: `已拦截高风险或需确认操作（${req?.title || '工具请求'}），请在扩展模型会话中继续` });
				client.answer(id, null);
			}
		};
		appendStep(run, { kind: 'status', title: '已向 Antigravity 发送图片' });
		client.promptActive = true;
		await client.request('session/prompt', { sessionId, prompt: [
			{ type: 'text', text: prompt },
			...images.map((image) => ({ type: 'image', mimeType: image.mime_type, data: fs.readFileSync(attachmentFile(image.id), 'base64') })),
		] }, 15 * 60_000);
	} catch (error) {
		errorMessage = error.message;
	} finally {
		client.close();
	}
	if (run.status !== 'cancelled') await finalizeDelegation(run, { code: errorMessage ? 1 : 0, errorMessage, gitBefore });
}

function promoteCodexThreadForDesktop(threadId, title) {
	if (!threadId || !/^[a-z0-9-]+$/i.test(threadId)) return;
	const dbPath = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'state_5.sqlite');
	if (!fs.existsSync(dbPath)) return;
	const safeTitle = String(title || '').trim().slice(0, 120).replace(/'/g, "''");
	const setName = safeTitle ? `, name = CASE WHEN COALESCE(name, '') = '' THEN '${safeTitle}' ELSE name END` : '';
	const sql = `UPDATE threads SET source = 'vscode', thread_source = 'user', originator = 'Codex Desktop', recency_at = updated_at, recency_at_ms = updated_at_ms${setName} WHERE id = '${threadId}';`;
	execFile('sqlite3', [dbPath, sql], () => {});
}

async function finalizeDelegation(delegation, { code, errorMessage, gitBefore }) {
	const finishedAt = nowIso();
	const failed = code !== 0 || Boolean(errorMessage);
	delegation.status = failed ? 'failed' : 'completed';
	delegation.finishedAt = finishedAt;
	delegation.updatedAt = finishedAt;
	if (errorMessage) delegation.error = errorMessage;
	delegation.currentActivity = failed ? `执行失败: ${delegation.error}`
		: delegation.isolatedReview ? '已完成，结果记录在复核任务内'
			: delegation.conversationId ? '已完成，结果已回到原对话' : '已完成并同步到共享上下文';

	const gitAfter = await getWorkspaceGitSummary(delegation.workspace);
	const beforeSet = new Set((gitBefore.files || []).map((f) => `${f.status}:${f.path}`));
	const diffFiles = (gitAfter.files || []).filter((f) => !beforeSet.has(`${f.status}:${f.path}`)).map((f) => f.path);
	// A workspace diff cannot identify its author when several workers run together.
	if (!delegation.conversationId) delegation.changedFiles = [...new Set([...(delegation.changedFiles || []), ...diffFiles])];

	const ws = store.state.workerState[delegation.workerId];
	if (ws) {
		if (ws.currentTaskId === delegation.id) {
			ws.status = failed ? 'error' : 'idle';
			ws.currentTaskId = null;
			ws.currentFocus = failed ? `上次任务出错: ${delegation.title}` : `已完成: ${delegation.title}`;
		}
		ws.lastActivityAt = finishedAt;
		ws.lastError = failed ? delegation.error : null;
		if (delegation.usage?.total_tokens) {
			ws.totalTokens += delegation.usage.total_tokens;
		}
	}

	store.recordTokenUsage(delegation.usage);
	store.recordSeriesPoint({
		contextUsed: delegation.usage?.total_tokens || delegation.output.length * 2,
		contextSize: 200000,
		toolCalls: delegation.toolCalls,
		codeAdditions: Math.max(0, (gitAfter.additions || 0) - (gitBefore.additions || 0)),
		codeDeletions: Math.max(0, (gitAfter.deletions || 0) - (gitBefore.deletions || 0)),
		gitState: gitAfter.repository ? 'available' : 'unavailable',
	});

	if (!failed) {
		rememberScopedWorkerSession(store.state, delegation);
	}
	if (!failed && delegation.output.trim() && !delegation.isolatedReview && !delegation.conversationId) {
		const summary = delegation.output.trim().slice(0, 600);
		store.upsertSharedContext({
			key: `result_${delegation.workerId}`,
			title: `${delegation.workerTitle} 最新产出 (${delegation.title})`,
			value: `${summary}${diffFiles.length ? `\n改动文件: ${diffFiles.join(', ')}` : ''}`,
			author: delegation.workerId,
		});
		if (diffFiles.length > 0) {
			store.addSyncEvent({
				kind: 'file_edit',
				actor: delegation.workerId,
				title: `${delegation.workerTitle} 修改了 ${diffFiles.length} 个文件`,
				detail: diffFiles.join(', '),
				files: diffFiles,
			});
		}
	}

	const preview = failed
		? delegation.error || '任务失败'
		: delegation.output.trim().slice(0, 280) || '任务已完成';

	if (delegation.conversationId && (!delegation.conversationTurnId || delegation.parentDelegationId) && !delegation.isolatedReview) store.addConversationMessage({
		conversationId: delegation.conversationId,
		senderType: 'agent',
		senderId: delegation.workerId,
		senderName: delegation.workerTitle,
		content: failed ? `任务失败：${delegation.error}` : delegation.output.trim() || '任务已完成。',
		linkedTaskId: delegation.id,
		messageType: failed ? 'error' : 'response',
		metadata: reportMetadata(delegation),
	});

	store.addFeedEvent({
		event_kind: failed ? 'failure' : 'agent_response',
		agent_id: delegation.workerId,
		agent_name: delegation.workerTitle,
		source_label: delegation.workerTitle,
		target_type: 'task',
		target_id: delegation.id,
		target_title: delegation.title,
		href: `/tasks/${delegation.id}`,
		severity: failed ? 'error' : 'success',
		needs_attention: failed,
		preview,
		work_kind: 'attempt',
		work_id: delegation.id,
	});

	if (delegation.workerId === 'codex-worker' && delegation.syncToCodex && delegation.nativeSessionId) {
		const conv = store.state.conversations.find((item) => item.id === delegation.conversationId);
		promoteCodexThreadForDesktop(delegation.nativeSessionId, conv?.title || delegation.title);
	}
	store.broadcastFusionEvent('delegation_update', delegation);
	store.bumpRevision('tasks', 'agents', 'conversations');
	notifyWaiters(delegation.id, delegation);
}
