import { reportMetadata } from './conversation-work.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { executables } from './executables.mjs';

const DATA_DIR = process.env.FUSION_DATA_DIR || path.join(os.homedir(), '.fusion-hub');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

export function nowIso() {
	return new Date().toISOString();
}

export function uid(prefix = 'id') {
	return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

export const DEFAULT_WORKSPACE = process.env.FUSION_WORKSPACE || path.resolve(import.meta.dirname, '../..');

export const WORKER_DEFINITIONS = [
	{
		id: 'codex-orchestrator',
		name: 'codex-orchestrator',
		title: 'Codex 桌面主控',
		backend: 'codex',
		role: 'orchestrator',
		model: 'gpt-6.2-sol',
		description: '负责拆解需求、共享上下文、调用 Codex 插件并分配任务给各模型。',
		cli: executables.codex,
		accent: 'emerald',
	},
	{
		id: 'antigravity',
		name: 'antigravity',
		title: 'Antigravity',
		backend: 'antigravity',
		role: 'worker',
		model: 'gemini-4-neon-high',
		description: 'Google Antigravity 代理节点，擅长复杂代码理解、多步推理、前端与工具协作。',
		cli: executables.agy,
		accent: 'blue',
	},
	{
		id: 'deepseek-v4-1-flash',
		name: 'deepseek-v4-1-flash',
		title: 'DeepSeek V4.1 Flash (豆包 CLI)',
		backend: 'deepseek-harness',
		role: 'worker',
		model: 'person-deepseek-v4-1-flash-261017',
		description: '通过豆包 CLI 调用的 DeepSeek V4.1 Flash，高速并行检索、草稿实现、批量改写与辅助验证。',
		cli: executables.doubao,
		accent: 'violet',
	},
	{
		id: 'codex-worker',
		name: 'codex-worker',
		title: 'Codex 执行节点',
		backend: 'codex',
		role: 'worker',
		model: 'gpt-6.2-sol',
		description: '复刻本机 Codex 配置与插件的子执行节点，负责精准代码修改、测试与插件同步。',
		cli: executables.codex,
		accent: 'amber',
	},
];

function createInitialState() {
	const createdAt = nowIso();
	return {
		version: 1,
		workspace: DEFAULT_WORKSPACE,
		recordingStartedAt: createdAt,
		cursor: 1,
		revisions: {
			seq: 1,
			projects: 1,
			agents: 1,
			conversations: 1,
			tasks: 1,
			sessions: 1,
			schedules: 1,
			workflows: 1,
		},
		orchestrator: {
			model: 'gpt-6.2-sol',
			upstreamModel: 'gpt-6.2-sol',
			effort: 'high',
			status: 'idle',
			currentPlan: null,
			currentFocus: '等待在 Codex 中发起对话或任务分配',
			lastUpdatedAt: createdAt,
		},
		workerState: Object.fromEntries(
			WORKER_DEFINITIONS.map((w) => [
				w.id,
				{
					id: w.id,
					status: 'idle', // idle | running | queued | error
					currentTaskId: null,
					currentFocus: w.role === 'orchestrator' ? '在 Codex 对话中主控调度' : '待命，等待 gpt-6.2-sol 分配任务',
					sessionId: null,
					model: w.model,
					lastActivityAt: createdAt,
					totalRuns: 0,
					totalToolCalls: 0,
					totalTokens: 0,
					lastError: null,
				},
			]),
		),
		projects: [
			{
				id: 'fusion-main',
				name: 'Fusion 多模型协同',
				description: 'Codex (gpt-6.2-sol high) 主控调度 Antigravity、Codex 与豆包 DeepSeek V4.1 Flash 的共享上下文工作区',
				icon: '⚡',
				created_at: createdAt,
				updated_at: createdAt,
				agent_ids: WORKER_DEFINITIONS.map((w) => w.id),
				conversation_count: 0,
				task_count: 0,
			},
		],
		conversations: [],
		chatRooms: {},
		canvases: {},
		backgroundSessions: {},
		conversationMessages: {},
		delegations: [], // Each delegation represents a task assigned to a worker
		reviews: [],
		autoReviewEnabled: true,
		routingPreferences: {
			smartDetection: false,
			plan: 'auto',
			mode: 'auto',
			light: 'current',
			credits: 'follow',
			configured: false,
		},
		sharedContext: [
			{
				key: 'workspace_goal',
				title: '当前协作目标',
				value: '以 Codex (gpt-6.2-sol high) 为主对话入口与调度器，共享上下文协同 Antigravity、Codex 执行节点和豆包 DeepSeek V4.1 Flash，并在主控制面板实时展示进度、文件改动与插件调用。',
				author: 'system',
				updatedAt: createdAt,
			},
		],
		syncLog: [], // File edits, Codex plugin calls, narration updates from Codex
		feedEvents: [
			{
				cursor: 1,
				event_id: 'evt_boot',
				event_kind: 'agent_update',
				occurred_at: createdAt,
				project_id: 'fusion-main',
				project_name: 'Fusion 多模型协同',
				agent_id: 'codex-orchestrator',
				agent_name: 'Codex 主调度 (gpt-6.2-sol high)',
				source_kind: 'orchestrator',
				source_label: 'Fusion 主控中心',
				target_type: 'conversation',
				target_id: 'fusion-main',
				target_title: '多模型协同引擎已启动',
				href: '/dashboard',
				severity: 'success',
				needs_attention: false,
				preview: 'Antigravity (agy)、DeepSeek V4.1 Flash (doubao) 与 Codex 执行节点已接入共享上下文总线，等待 Codex 分配任务。',
				work_kind: null,
				work_id: null,
			},
		],
		tokenUsage: {
			total_tokens: 0,
			input_tokens: 0,
			output_tokens: 0,
			cached_read_tokens: 0,
			cached_write_tokens: 0,
			thought_tokens: 0,
			reported_responses: 0,
			unreported_responses: 0,
			unclassified_responses: 0,
			recording_started_at: createdAt,
		},
		series: [
			{
				timestamp: createdAt,
				context_used: 0,
				context_size: 200000,
				tool_calls: 0,
				code_additions: 0,
				code_deletions: 0,
				git_state: 'available',
			},
		],
	};
}

class FusionStore {
	constructor() {
		fs.mkdirSync(DATA_DIR, { recursive: true });
		this.state = this._load();
		this.dashboardStreams = new Set();
		this.fusionStreams = new Set();
		this.revisionStreams = new Set();
		this._saveTimer = null;
		this._saving = false;
		this._savePending = false;
		this._savePromise = null;
	}

	_load() {
		try {
			if (fs.existsSync(STATE_FILE)) {
				const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
				const base = createInitialState();
				const merged = {
					...base,
					...raw,
					orchestrator: { ...base.orchestrator, ...(raw.orchestrator || {}) },
					workerState: { ...base.workerState, ...(raw.workerState || {}) },
					revisions: { ...base.revisions, ...(raw.revisions || {}) },
					tokenUsage: { ...base.tokenUsage, ...(raw.tokenUsage || {}) },
					routingPreferences: { ...base.routingPreferences, ...(raw.routingPreferences || {}) },
				};
				// Recover any stale running states from previous crash
				for (const w of Object.values(merged.workerState)) {
					if (w.status === 'running' || w.status === 'queued') {
						w.status = 'idle';
						w.currentTaskId = null;
					}
				}
				for (const d of merged.delegations) {
					if (d.status === 'running' || d.status === 'queued') {
						d.status = 'interrupted';
						d.finishedAt = d.finishedAt || nowIso();
						d.currentActivity = '服务重启中断';
						if (d.conversationId && !d.isolatedReview && !d.canvasOnly) {
							const list = merged.conversationMessages[d.conversationId] ??= [];
							if (!list.some(m => m.linked_task_id === d.id && m.message_type !== 'delegation')) list.push({
								id: list.reduce((n,m) => Math.max(m.id,n),0) + 1, conversation_id: d.conversationId,
								sender_type: 'agent', sender_id: d.workerId, sender_name: d.workerTitle,
								content: '服务重启中断了本次执行，已保留执行记录。', linked_task_id: d.id,
								message_type: 'error', created_at: d.finishedAt, metadata: reportMetadata(d),
							});
						}
					}
				}
				for (const canvas of Object.values(merged.canvases)) {
					for (const run of canvas.runs) {
						if (!['queued', 'running'].includes(run.status)) continue;
						run.status = 'interrupted';
						run.error = '服务已重启，可重新发起此画布任务。';
					}
				}
				for (const room of Object.values(merged.chatRooms)) {
					if (Array.isArray(room.queuedTurns) && room.queuedTurns.length) room.queuedTurns = [];
					for (const turn of room.turns) {
						if (!['queued', 'running'].includes(turn.status)) continue;
						const delegation = merged.delegations.find((item) => item.conversationTurnId === turn.id && !item.parentDelegationId);
						const recorded = merged.conversationMessages[room.id]?.find((message) => message.metadata?.turnId === turn.id && message.linked_task_id === delegation?.id && message.message_type === 'response');
						turn.delegationId = delegation?.id || turn.delegationId;
						turn.finishedAt = delegation?.finishedAt || nowIso();
						if (recorded && delegation?.status === 'completed') {
							turn.status = 'completed';
							if (delegation.nativeSessionId && !delegation.ephemeralContinuation) room.sessions[turn.worker] = delegation.nativeSessionId;
						} else {
							turn.status = 'interrupted';
							turn.error = '服务重启，本轮已中断。原消息仍保留。';
						}
					}
				}
				for (const review of merged.reviews) {
					for (const round of review.rounds) {
						if (round.status !== 'reviewing' && round.status !== 'synthesizing') continue;
						round.status = 'interrupted';
						round.error = '服务重启，此轮已中断。已完成的产出仍可查看。';
						round.finishedAt = nowIso();
						review.updatedAt = round.finishedAt;
						for (const attempt of [...round.attempts, ...(round.synthesis ? [round.synthesis] : [])]) {
							if (attempt.status !== 'starting' && attempt.status !== 'running') continue;
							const d = merged.delegations.find((item) => item.id === attempt.delegationId);
							attempt.status = d?.status === 'completed' && d.output?.trim() ? 'completed' : 'interrupted';
							attempt.output = d?.output || '';
							attempt.error = attempt.status === 'interrupted' ? '服务重启，执行已中断。' : null;
						}
					}
				}
				return merged;
			}
		} catch (err) {
			console.error('[fusion-store] Failed to load state, resetting:', err.message);
		}
		return createInitialState();
	}

	saveNow() {
		if (this._saveTimer) {
			clearTimeout(this._saveTimer);
			this._saveTimer = null;
		}
		this._savePending = false;
		fs.mkdirSync(DATA_DIR, { recursive: true });
		const pendingFile = `${STATE_FILE}.pending`;
		fs.writeFileSync(pendingFile, JSON.stringify(this.state), { encoding: 'utf8', mode: 0o600 });
		fs.renameSync(pendingFile, STATE_FILE);
	}

	async flushSave() {
		if (this._saveTimer) {
			clearTimeout(this._saveTimer);
			this._saveTimer = null;
		}
		if (this._saving) {
			this._savePending = true;
			return this._savePromise;
		}
		this._saving = true;
		const run = (async () => {
			try {
				await fs.promises.mkdir(DATA_DIR, { recursive: true });
				do {
					this._savePending = false;
					const pendingFile = `${STATE_FILE}.pending`;
					const serialized = JSON.stringify(this.state);
					await fs.promises.writeFile(pendingFile, serialized, { encoding: 'utf8', mode: 0o600 });
					await fs.promises.rename(pendingFile, STATE_FILE);
				} while (this._savePending);
			} catch (err) {
				console.error('[fusion-store] Failed to persist state:', err.message);
			} finally {
				this._saving = false;
				this._savePromise = null;
			}
		})();
		this._savePromise = run;
		return run;
	}

	scheduleSave() {
		if (this._saving) {
			this._savePending = true;
			return;
		}
		if (this._saveTimer) return;
		this._saveTimer = setTimeout(() => {
			this._saveTimer = null;
			void this.flushSave();
		}, 800);
		this._saveTimer.unref?.();
	}

	bumpRevision(...domains) {
		this.state.revisions.seq += 1;
		for (const domain of domains) {
			if (domain in this.state.revisions) {
				this.state.revisions[domain] += 1;
			}
		}
		this.broadcastRevision();
		this.scheduleSave();
	}

	nextCursor() {
		this.state.cursor += 1;
		return this.state.cursor;
	}

	addFeedEvent(partial) {
		const cursor = this.nextCursor();
		const event = {
			cursor,
			event_id: partial.event_id || uid('evt'),
			event_kind: partial.event_kind || 'agent_update',
			occurred_at: partial.occurred_at || nowIso(),
			project_id: partial.project_id ?? 'fusion-main',
			project_name: partial.project_name ?? 'Fusion 多模型协同',
			agent_id: partial.agent_id ?? null,
			agent_name: partial.agent_name ?? null,
			source_kind: partial.source_kind || 'agent',
			source_label: partial.source_label || partial.agent_name || 'Fusion',
			target_type: partial.target_type || 'task',
			target_id: partial.target_id || 'fusion-main',
			target_title: partial.target_title || '协作动态',
			href: partial.href || '/dashboard',
			severity: partial.severity || 'info',
			needs_attention: Boolean(partial.needs_attention),
			preview: String(partial.preview || '').slice(0, 600),
			work_kind: partial.work_kind ?? null,
			work_id: partial.work_id ?? null,
		};
		this.state.feedEvents.unshift(event);
		if (this.state.feedEvents.length > 500) {
			this.state.feedEvents.length = 500;
		}
		this.broadcastDashboardEvent('dashboard', event);
		this.broadcastFusionEvent('feed', event);
		this.scheduleSave();
		return event;
	}

	addConversationMessage({ conversationId, senderType = 'agent', senderId, senderName, content, linkedTaskId = null, messageType = 'message', metadata = {} }) {
		// Unscoped jobs live in the task log. Only an exact origin may put them into a chat.
		if (!conversationId) return null;
		const list = this.state.conversationMessages[conversationId] || [];
		const id = list.reduce((highest, message) => Math.max(highest, message.id), 0) + 1;
		const msg = {
			id,
			conversation_id: conversationId,
			sender_type: senderType,
			sender_id: senderId,
			sender_name: senderName,
			content,
			message_type: messageType,
			linked_task_id: linkedTaskId,
			metadata,
			created_at: nowIso(),
		};
		list.push(msg);
		if (!this.state.chatRooms[conversationId] && list.length > 300) list.splice(0, list.length - 300);
		this.state.conversationMessages[conversationId] = list;
		const conv = this.state.conversations.find((item) => item.id === conversationId);
		if (conv) {
			conv.updated_at = msg.created_at;
			conv.last_message_at = msg.created_at;
		}
		this.bumpRevision('conversations');
		return msg;
	}

	recordSeriesPoint({ contextUsed = 0, contextSize = 200000, toolCalls = 0, codeAdditions = 0, codeDeletions = 0, gitState = 'available' }) {
		this.state.series.push({
			timestamp: nowIso(),
			context_used: contextUsed,
			context_size: contextSize,
			tool_calls: toolCalls,
			code_additions: codeAdditions,
			code_deletions: codeDeletions,
			git_state: gitState,
		});
		if (this.state.series.length > 240) {
			this.state.series.splice(0, this.state.series.length - 240);
		}
		this.scheduleSave();
	}

	recordTokenUsage(usage) {
		if (!usage) {
			this.state.tokenUsage.unreported_responses += 1;
			return;
		}
		const tu = this.state.tokenUsage;
		tu.reported_responses += 1;
		tu.total_tokens = (tu.total_tokens || 0) + (usage.total_tokens || 0);
		tu.input_tokens = (tu.input_tokens || 0) + (usage.input_tokens || 0);
		tu.output_tokens = (tu.output_tokens || 0) + (usage.output_tokens || 0);
		tu.cached_read_tokens = (tu.cached_read_tokens || 0) + (usage.cache_read_tokens || usage.cached_read_tokens || 0);
		tu.thought_tokens = (tu.thought_tokens || 0) + (usage.thinking_tokens || usage.thought_tokens || 0);
		this.scheduleSave();
	}

	upsertSharedContext({ key, title, value, author = 'codex-orchestrator', conversationId = null }) {
		const ts = nowIso();
		const cleanKey = String(key || uid('ctx')).trim();
		const scopeId = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : null;
		const idx = this.state.sharedContext.findIndex((item) => item.key === cleanKey && (item.conversationId || null) === scopeId);
		const entry = {
			key: cleanKey,
			title: title || cleanKey,
			value: String(value ?? ''),
			author,
			updatedAt: ts,
			...(scopeId ? { conversationId: scopeId } : {}),
		};
		if (idx >= 0) {
			this.state.sharedContext[idx] = entry;
		} else {
			this.state.sharedContext.unshift(entry);
		}
		if (this.state.sharedContext.length > 100) {
			this.state.sharedContext.length = 100;
		}
		this.broadcastFusionEvent('context_updated', entry);
		this.scheduleSave();
		return entry;
	}

	deleteSharedContext(key, conversationId = undefined) {
		const before = this.state.sharedContext.length;
		const scoped = conversationId !== undefined;
		const scopeId = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : null;
		this.state.sharedContext = this.state.sharedContext.filter((item) => !(item.key === key && (!scoped || (item.conversationId || null) === scopeId)));
		if (this.state.sharedContext.length !== before) {
			this.broadcastFusionEvent('context_deleted', { key, ...(scopeId ? { conversationId: scopeId } : {}) });
			this.scheduleSave();
			return true;
		}
		return false;
	}

	listSharedContext(conversationId = null) {
		if (!conversationId) return this.state.sharedContext;
		const scoped = [];
		const global = [];
		for (const item of this.state.sharedContext) {
			if (item.key.startsWith('result_')) continue;
			if (item.conversationId === conversationId) scoped.push(item);
			else if (!item.conversationId) global.push(item);
		}
		return [...scoped, ...global];
	}

	addSyncEvent({ kind, actor = 'codex-orchestrator', title, detail = '', files = [], plugin = null, status = 'completed',
		conversationId, conversationTurnId, parentDelegationId, model, nativeTurnId }) {
		const entry = {
			id: uid('sync'),
			kind, // 'plan' | 'file_edit' | 'plugin_call' | 'narration' | 'command' | 'context'
			actor,
			title,
			detail,
			files,
			plugin,
			status,
			createdAt: nowIso(),
			...(conversationId ? { conversationId } : {}),
		};
		this.state.syncLog.unshift(entry);
		if (this.state.syncLog.length > 200) {
			this.state.syncLog.length = 200;
		}
		this.broadcastFusionEvent('sync_event', entry);
		this.addFeedEvent({
			event_kind: kind === 'plugin_call' || kind === 'file_edit' ? 'agent_update' : 'agent_update',
			agent_id: actor,
			agent_name: this.getWorkerTitle(actor),
			source_label: this.getWorkerTitle(actor),
			target_type: 'conversation',
			target_id: conversationId || 'fusion-main',
			href: conversationId ? '/conversations/' + encodeURIComponent(conversationId) : '/dashboard',
			target_title: title,
			severity: status === 'error' ? 'error' : status === 'running' ? 'info' : 'success',
			preview: detail || (files.length ? `同步文件: ${files.join(', ')}` : plugin ? `调用插件: ${plugin}` : title),
		});
		if (conversationId) this.addConversationMessage({
			conversationId, senderId: actor, senderName: this.getWorkerTitle(actor), content: title, messageType: 'activity',
			metadata: { sync: entry, ...(model ? { model } : {}), ...(nativeTurnId ? { nativeTurnId } : {}), ...(conversationTurnId ? { turnId: conversationTurnId } : {}), parentDelegationId },
		});
		this.scheduleSave();
		return entry;
	}

	getWorkerDefinition(id) {
		return WORKER_DEFINITIONS.find((w) => w.id === id) || null;
	}

	getWorkerTitle(id) {
		return this.getWorkerDefinition(id)?.title || id || 'Fusion';
	}

	buildSharedContextPromptBlock(conversationId) {
		const items = this.listSharedContext(conversationId);
		const notes = conversationId ? (this.state.chatRooms[conversationId]?.notes || '').trim() : '';
		const recentSync = this.state.syncLog.filter((e) => !conversationId || e.conversationId === conversationId).slice(0, 8);
		if (!items.length && !notes && !recentSync.length) return '';
		const lines = [
			'=== Fusion 共享上下文 ===',
			`工作目录: ${this.state.chatRooms[conversationId]?.workspace || this.state.workspace}`,
		];
		if (!conversationId && this.state.orchestrator.currentPlan) {
			lines.push(`当前总控计划: ${this.state.orchestrator.currentPlan}`);
		}
		if (notes) {
			lines.push(`本对话共享笔记:\n${notes}`);
		}
		for (const item of items.slice(0, 18)) {
			lines.push(`- [${item.key}] ${item.title} (来源: ${item.author}): ${item.value}`);
		}
		if (recentSync.length > 0) {
			lines.push('最近同步的文件修改与插件动态:');
			for (const s of recentSync) {
				lines.push(`  * (${s.kind}) ${s.actor}: ${s.title}${s.files?.length ? ` [${s.files.join(', ')}]` : ''}`);
			}
		}
		lines.push('=== 共享上下文结束 ===\n');
		return lines.join('\n');
	}

	broadcastDashboardEvent(eventName, payload) {
		const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const res of this.dashboardStreams) {
			try {
				res.write(chunk);
			} catch {
				this.dashboardStreams.delete(res);
			}
		}
	}

	broadcastFusionEvent(eventName, payload) {
		const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const res of this.fusionStreams) {
			try {
				res.write(chunk);
			} catch {
				this.fusionStreams.delete(res);
			}
		}
	}

	broadcastRevision() {
		const chunk = `event: revisions\ndata: ${JSON.stringify(this.state.revisions)}\n\n`;
		for (const res of this.revisionStreams) {
			try {
				res.write(chunk);
			} catch {
				this.revisionStreams.delete(res);
			}
		}
	}
}

export const store = new FusionStore();
