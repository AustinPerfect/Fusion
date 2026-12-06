import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { nowIso, store, uid, WORKER_DEFINITIONS } from './state.mjs';
import { getWorkspaceGitSummary } from './system.mjs';
import { activityTitle, describeActivity, isToolItem, itemActivity, mergeInventory, upsertActivity } from './activities.mjs';
import { executables } from './executables.mjs';
import { workerSelection } from './model-options.mjs';
import { buildPromptOffer } from './prompt-library.mjs';
import { rememberBackgroundSession } from './history-import.mjs';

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

function buildWorkerCommand(workerId, prompt, { workspace, resumeSessionId, model, effort, isolatedReview, canvasOnly, conversationId, delegationId }) {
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
	const installed = executables.codex;
	const paired = path.resolve(import.meta.dirname, '../runtime/codex');
	const bin = !fs.existsSync(path.join(path.dirname(installed), 'codex-code-mode-host')) && fs.existsSync(paired) ? paired : installed;
	const args = ['exec', '-C', workspace];
	if (conversationId && resumeSessionId) args.push('resume');
	args.push('--json', '--skip-git-repo-check', '-m', model || 'gpt-6.2-sol');
	args.push('-c', `model_providers.fusion.http_headers.x-fusion-run=${JSON.stringify(delegationId)}`);
	if (isolatedReview) args.push('-s', 'read-only', '--ephemeral');
	if (canvasOnly) args.push('-s', 'read-only');
	if (effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
	if (conversationId && resumeSessionId) args.push(resumeSessionId);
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
		rememberBackgroundSession(delegation.workerId, delegation.nativeSessionId);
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
			delegation.output = item.text;
			delegation.updatedAt = nowIso();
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
		store.bumpRevision('tasks', 'agents');
		notifyWaiters(delegationId, delegation);
	}
	return delegation;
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
	const selection = workerSelection(workerId, null, true);
	const effectiveModel = model || selection.model;
	const effectiveEffort = effort === null && model ? null : (effort ?? selection.effort);
	const delegation = {
		id: uid('dlg'),
		workerId,
		workerTitle: def.title,
		assignedBy,
		isolatedReview,
		...(canvasOnly ? { canvasOnly } : {}),
		...(conversationId ? { conversationId, conversationTurnId } : {}),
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
	if (!conversationTurnId && !(conversationId && isolatedReview)) store.addConversationMessage({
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
	store.bumpRevision('tasks', 'agents');

	const contextBlock = includeSharedContext && !isolatedReview ? store.buildSharedContextPromptBlock() : '';
	const taskPrompt = contextBlock ? `${contextBlock}\n你的任务:\n${prompt}` : prompt;
	const fullPrompt = offerPrompts ? `${taskPrompt}\n\n${buildPromptOffer()}` : taskPrompt;
	const resumeSessionId = resumeSession && !isolatedReview ? (conversationId ? scopedSessionId : ws?.sessionId || null) : null;
	const gitBefore = await getWorkspaceGitSummary(workspace);
	if (delegation.status === 'cancelled') return delegation;

	const { bin, args, cwd } = buildWorkerCommand(workerId, fullPrompt, {
		workspace,
		resumeSessionId,
		model: delegation.model,
		effort: delegation.effort,
		delegationId: delegation.id,
		isolatedReview,
		canvasOnly,
		conversationId,
	});

	appendStep(delegation, {
		kind: 'status',
		title: `已派发至 ${def.title}`,
		detail: `工作区: ${cwd}${resumeSessionId ? ` · 续接会话 ${resumeSessionId.slice(0, 12)}` : ''}`,
	});

	const child = spawn(bin, args, {
		cwd,
		env: {
			...process.env,
			PATH: `${path.join(os.homedir(), '.local/bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`,
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	activeProcesses.set(delegation.id, child);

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
		activeProcesses.delete(delegation.id);
		if (delegation.status === 'cancelled') return;
		finalizeDelegation(delegation, {
			code: code ?? 1,
			errorMessage: spawnError || delegation.error || (signal ? `进程被 ${signal} 终止` : code !== 0 ? stderrTail.trim() || `进程退出码 ${code}` : null),
			gitBefore,
		});
	});

	return delegation;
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
			: delegation.conversationId ? '已完成，结果已回到协作对话' : '已完成并同步到共享上下文';

	const gitAfter = await getWorkspaceGitSummary(delegation.workspace);
	const beforeSet = new Set((gitBefore.files || []).map((f) => `${f.status}:${f.path}`));
	const diffFiles = (gitAfter.files || []).filter((f) => !beforeSet.has(`${f.status}:${f.path}`)).map((f) => f.path);
	delegation.changedFiles = [...new Set([...(delegation.changedFiles || []), ...diffFiles])];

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

	if (!delegation.conversationTurnId && !(delegation.conversationId && delegation.isolatedReview)) store.addConversationMessage({
		conversationId: delegation.conversationId,
		senderType: 'agent',
		senderId: delegation.workerId,
		senderName: delegation.workerTitle,
		content: failed ? `任务失败：${delegation.error}` : delegation.output.trim() || '任务已完成。',
		linkedTaskId: delegation.id,
		messageType: failed ? 'error' : 'response',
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

	store.broadcastFusionEvent('delegation_update', delegation);
	store.bumpRevision('tasks', 'agents');
	notifyWaiters(delegation.id, delegation);
}
