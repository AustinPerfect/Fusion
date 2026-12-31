import { leadInstructions, recoveredReports } from './conversation-work.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { store, nowIso, uid, WORKER_DEFINITIONS } from './state.mjs';
import { canSteerDelegation, cancelDelegation, dispatchToWorker, steerDelegation, waitForDelegation } from './workers.mjs';
import { createReview } from './reviews.mjs';
import { modelSettings, validateWorkerSelection, workerSelection, codexChoices } from './model-options.mjs';
import { conversationHistoryStatus, isBackgroundConversation, continuationMessages, visibleHistory } from './history-import.mjs';
import { canonicalConversation, conversationSources, linksForView, workConversation } from './conversation-links.mjs';
import { visibleConversationMessage } from './conversation-content.mjs';
import { getProject, projectFor, nativeSelection } from './projects.mjs';
import { currentCodexActivities } from './live-codex.mjs';
import { saveUploads } from './attachments.mjs';
import { activeAcpRuns } from './xpressclaw-models.mjs';
import { conversationId } from './history-identity.mjs';

const leaders = [
	{ id: 'codex-worker', name: 'Codex' },
	{ id: 'antigravity', name: 'Antigravity' },
	{ id: 'deepseek-v4-1-flash', name: 'DeepSeek' },
];
const inProgress = (turn) => turn.status === 'queued' || turn.status === 'running';
const protectedConversation = (entry) => !entry.id.startsWith('chat-') || Boolean(entry.imported);
const visibleTitle = (entry) => entry.id === 'conv-codex-main' ? '旧任务记录' : entry.title;

export class ChatError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

function chatLiveMeta(conversationId) {
	const room = store.state.chatRooms[conversationId];
	const turns = room?.turns ?? [];
	const activeTurn = turns.findLast(inProgress);
	const reviewing = store.state.reviews.find((review) => review.conversationId === conversationId
		&& ['reviewing', 'synthesizing'].includes(review.rounds.at(-1)?.status));
	const activeDelegation = store.state.delegations.find((run) => run.conversationId === conversationId && inProgress(run));
	const liveCodex = currentCodexActivities(conversationId, store.state.conversations.find((c) => c.id === conversationId)?.imported ?? null)
		.some((item) => item.generating);

	let status = 'idle';
	let activeWorker = room?.lead ?? null;
	if (activeTurn?.status === 'running' || activeDelegation?.status === 'running' || liveCodex) {
		status = 'running';
		activeWorker = activeTurn?.worker ?? activeDelegation?.worker ?? activeWorker;
	} else if (reviewing) {
		status = 'reviewing';
	} else if (activeTurn?.status === 'queued' || activeDelegation?.status === 'queued' || room?.queuedTurns?.length) {
		status = 'queued';
		activeWorker = activeTurn?.worker ?? activeDelegation?.worker ?? activeWorker;
	} else if (turns.at(-1)?.status === 'failed') {
		status = 'failed';
	}

	const files = new Set();
	for (const turn of turns.slice(-6)) {
		for (const f of turn.run?.files ?? []) files.add(f);
	}
	for (const run of store.state.delegations) {
		if (run.conversationId === conversationId) {
			for (const f of run.files ?? []) files.add(f);
		}
	}

	return {
		status,
		activeWorker,
		lead: room?.lead ?? null,
		changedFileCount: files.size,
	};
}

function chatSummary(conversation, match = null) {
	const project = projectFor(conversation);
	const live = chatLiveMeta(conversation.id);
	return {
		id: conversation.id,
		title: visibleTitle(conversation) || '新对话',
		updatedAt: conversation.updated_at ?? conversation.created_at,
		source: conversation.imported?.source ?? null,
		projectId: project?.id ?? null,
		projectName: project?.name ?? null,
		pinned: Boolean(conversation.pinned),
		pinnedAt: conversation.pinnedAt ?? null,
		trashAt: conversation.trashAt ?? null,
		protected: protectedConversation(conversation),
		status: live.status,
		activeWorker: live.activeWorker,
		lead: live.lead,
		changedFileCount: live.changedFileCount,
		...(match?.snippet ? { matchSnippet: match.snippet } : {}),
	};
}

function snippetForMatch(raw, needle) {
	const text = String(raw || '').replace(/\s+/g, ' ').trim();
	if (!text) return '';
	const idx = text.toLocaleLowerCase().indexOf(needle);
	if (idx < 0) return '';
	const start = Math.max(0, idx - 20);
	const end = Math.min(text.length, idx + needle.length + 44);
	return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

export function listChats(query, trash = false, projectId = undefined, limit = undefined) {
	const search = query.trim().slice(0, 160).toLocaleLowerCase();
	const config = linksForView();
	const rows = store.state.conversations.map(visibleHistory);
	const matches = new Map();
	if (search) {
		for (const entry of rows) {
			const canonical = trash ? entry.id : canonicalConversation(entry.id, config);
			const title = (visibleTitle(entry) || '').toLocaleLowerCase();
			const projectName = (projectFor(entry)?.name || '').toLocaleLowerCase();
			const room = store.state.chatRooms[entry.id];
			const workspace = (room?.workspace || entry.imported?.workspace || '').toLocaleLowerCase();
			if (title.includes(search) || projectName.includes(search) || workspace.includes(search)) {
				matches.set(canonical, { rank: 2, snippet: '' });
				continue;
			}
			if (matches.get(canonical)?.rank === 2) continue;
			if (room?.notes && room.notes.toLocaleLowerCase().includes(search)) {
				matches.set(canonical, { rank: 1, snippet: '笔记：' + snippetForMatch(room.notes, search) });
				continue;
			}
			const list = store.state.conversationMessages[entry.id] ?? [];
			for (let i = list.length - 1; i >= 0; i -= 1) {
				const msg = list[i];
				if (!msg?.content || ['status', 'delegation'].includes(msg.message_type)) continue;
				const content = visibleConversationMessage(msg).content;
				if (content.toLocaleLowerCase().includes(search)) {
					matches.set(canonical, { rank: 1, snippet: snippetForMatch(content, search) });
					break;
				}
			}
		}
	}
	return rows
		.filter((conversation) => conversation.id !== 'conv-codex-main' && Boolean(conversation.trashAt) === trash
			&& !isBackgroundConversation(conversation)
			&& (trash || canonicalConversation(conversation.id, config) === conversation.id)
			&& (!search || matches.has(conversation.id)))
		.map((conversation) => chatSummary(conversation, search ? matches.get(conversation.id) : null))
		.filter((entry) => projectId === undefined || entry.projectId === projectId)
		.sort((a, b) => {
			if (search) {
				const rankDiff = (matches.get(b.id)?.rank ?? 0) - (matches.get(a.id)?.rank ?? 0);
				if (rankDiff !== 0) return rankDiff;
			} else if (!trash) {
				if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
				if (a.pinned && b.pinned) {
					const pinDiff = (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '');
					if (pinDiff !== 0) return pinDiff;
				}
			}
			return (b.trashAt ?? b.updatedAt ?? '').localeCompare(a.trashAt ?? a.updatedAt ?? '');
		})
		.slice(0, limit ?? (trash || search ? 100 : 28));
}

export function createChat(body) {
	const clientId = body?.clientId;
	if (typeof clientId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId)) {
		throw new ChatError(400, '缺少有效的对话编号。');
	}
	const { operation, lead = leaders[0].id } = body;
	if (!['turns', 'reviews'].includes(operation)) throw new ChatError(400, '请先输入第一条消息。');
	const prompt = messagePrompt(body, operation);
	if (!leaders.some((leader) => leader.id === lead)) throw new ChatError(400, '请选择有效的主控模型。');
	const id = 'chat-' + clientId.toLowerCase();
	const existing = store.state.conversations.find((entry) => entry.id === id);
	if (existing) {
		if (existing.trashAt) throw new ChatError(409, '请先从已移除对话中恢复此对话。');
		return chatSummary(existing);
	}
	const requested = body.projectId == null ? null : getProject(body.projectId);
	if (body.projectId != null && !requested) throw new ChatError(404, '指定的项目已不存在。');
	const preferences = {};
	if (body.workerModels !== undefined) {
		if (!Array.isArray(body.workerModels) || body.workerModels.length > leaders.length) throw new ChatError(400, '模型选择无效。');
		for (const input of body.workerModels) {
			try {
				const { worker, model, effort } = validateWorkerSelection(input);
				preferences[worker] = { model, effort };
			} catch (error) { throw new ChatError(400, error.message); }
		}
	}
	const project = store.state.projects[0];
	const date = nowIso();
	const conversation = {
		id, project_id: requested?.id ?? project.id, title: '新对话', icon: null, created_at: date,
		updated_at: date, last_message_at: null, participants: [], automaticTitle: true,
	};
	store.state.conversations.push(conversation);
	project.conversation_count += 1;
	const { room } = openRoom(id, true);
	room.lead = lead;
	if (Object.keys(preferences).length) room.modelSettings = preferences;
	if (body.workspace !== undefined && body.workspace !== null && String(body.workspace).trim()) {
		try { room.workspace = validateWorkspaceDir(body.workspace); }
		catch (error) {
			store.state.conversations.pop();
			delete store.state.chatRooms[id];
			project.conversation_count -= 1;
			throw error;
		}
	} else if (requested?.roots[0] && fs.existsSync(requested.roots[0])) {
		room.workspace = requested.roots[0];
	}
	try {
		const run = operation === 'turns' ? sendChatMessage : startChatReview;
		run(id, { prompt, clientId, images: body.images, turnLead: body.turnLead, turnModel: body.turnModel });
	} catch (error) {
		store.state.conversations.pop();
		delete store.state.chatRooms[id];
		project.conversation_count -= 1;
		throw error;
	}
	store.bumpRevision('conversations', 'projects');
	return chatSummary(conversation);
}

function setTitleFromFirstMessage(conversation, prompt) {
	if (!conversation.automaticTitle) return;
	const firstLine = prompt.split(/\r?\n/).find((line) => line.trim());
	conversation.title = firstLine ? Array.from(firstLine.trim()).slice(0, 48).join('') : '图片对话';
	conversation.automaticTitle = false;
}

function openRoom(id, save = false) {
	if (id === 'new' && !save) return { conversation: { id, title: '新对话' }, room: defaultRoom(id) };
	const conversation = store.state.conversations.find((item) => item.id === id);
	if (!conversation) throw new ChatError(404, '未找到此 Fusion 对话。');
	if (save && conversation.trashAt) throw new ChatError(409, '请先恢复这条对话。');
	const room = store.state.chatRooms[id] ?? defaultRoom(id);
	if (save) store.state.chatRooms[id] = room;
	return { conversation, room };
}

function defaultRoom(id) {
	return { id, lead: leaders[0].id, workspace: store.state.workspace, notes: '', turns: [], sessions: {} };
}

export function setChatTrash(id, trash) {
	const { conversation, room } = openRoom(id);
	if (protectedConversation(conversation)) throw new ChatError(403, '这条对话受保存保护。');
	const { sources } = linksForView();
	if (trash && (sources[id] || Object.values(sources).includes(id))) {
		throw new ChatError(409, '请先在设置中解除此对话的关联。');
	}
	const reviewing = store.state.reviews.some((review) => review.conversationId === id
		&& ['reviewing', 'synthesizing'].includes(review.rounds.at(-1)?.status));
	const delegating = store.state.delegations.some((run) => run.conversationId === id && inProgress(run));
	const drawing = store.state.canvases[id]?.runs.some(inProgress);
	if (trash && (room.turns.some(inProgress) || reviewing || delegating || drawing)) throw new ChatError(409, '对话仍在执行，请先等待结束。');
	if (trash === Boolean(conversation.trashAt)) return chatSummary(conversation);
	conversation.trashAt = trash ? nowIso() : null;
	const project = store.state.projects.find((item) => item.id === conversation.project_id);
	if (project) project.conversation_count += trash ? -1 : 1;
	store.bumpRevision('conversations', 'projects');
	return chatSummary(conversation);
}

function messagesBefore(id, beforeId, beforeSource = id, config = linksForView()) {
	const ids = [id, ...conversationSources(id, config)];
	const runsById = new Map(store.state.delegations.map((run) => [run.id, run]));
	const members = new Set(ids);
	const streams = ids.map((source) => {
		let date = '';
		const messages = store.state.conversationMessages[source] ?? [];
		return messages.flatMap((message) => {
			const work = message.linked_task_id && (runsById.get(message.linked_task_id) ?? { id: message.linked_task_id });
			const home = work && workConversation(work, config);
			if (config.enabled && home && !members.has(home)) return [];
			date = message.created_at || date;
			return [{ date, message }];
		});
	});
	for (const source of ids) {
		const continued = continuationMessages(source).filter(m => !members.has(m.conversation_id));
		if (continued.length) streams.push(continued.map(message => ({ date: message.created_at, message })));
	}
	const recovered = recoveredReports(store.state, members, config);
	if (recovered.length) streams.push(recovered.map((message) => ({ date: message.created_at || '', message })));
	const list = (streams.length === 1 ? streams[0] : streams.flat().sort((a, b) => a.date.localeCompare(b.date)))
		.map((entry) => entry.message);
	if (beforeId === Infinity) return list;
	const anchor = list.findIndex((message) => message.id === beforeId && message.conversation_id === beforeSource);
	return anchor < 0 ? [] : list.slice(0, anchor);
}

function text(value, label, max, optional = false) {
	if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max) {
		throw new ChatError(400, `${label}${optional ? '' : '不能为空，'}最多 ${max} 个字符。`);
	}
	return value.trim();
}

function validateWorkspaceDir(value) {
	if (typeof value !== 'string' || !path.isAbsolute(value.trim())) {
		throw new ChatError(400, '请填写有效的工作目录绝对路径。');
	}
	try {
		const canonical = fs.realpathSync(value.trim());
		if (fs.statSync(canonical).isDirectory()) return canonical;
	} catch {}
	throw new ChatError(400, '指定的工作目录不存在或无法访问。');
}

function messagePrompt(body, operation = 'turns') {
	const hasImages = Array.isArray(body.images) && body.images.length > 0;
	if (hasImages && operation !== 'turns') throw new ChatError(400, '独立复核暂时接收文字。请先发送图片，让主控读取。');
	return text(body.prompt, '消息', 8_000, hasImages);
}

function history(room, beforeId = Infinity) {
	return messagesBefore(room.id, beforeId)
		.filter((message) => ['user', 'agent'].includes(message.sender_type)
			&& !['status', 'delegation', 'error', 'activity'].includes(message.message_type));
}

function packMessages(messages, maxChars = 20_000, maxCount = 28) {
	const recent = [];
	let remaining = maxChars;
	for (const message of messages.slice(-maxCount).reverse()) {
		if (remaining < 512) break;
		const text = visibleConversationMessage(message).content.slice(0, Math.min(3_200, remaining));
		recent.unshift({
			from: message.sender_name || message.sender_id, text,
			...(message.metadata?.files?.length ? { files: message.metadata.files.slice(0, 8) } : {}),
		});
		remaining -= text.length;
	}
	return recent;
}

function scopedContextEntries(roomId) {
	return store.state.sharedContext
		.filter((entry) => entry.conversationId === roomId && !entry.key.startsWith('result_'))
		.slice(0, 12)
		.map(({ key, title, value }) => ({ key, title, value }));
}

function buildContextJson(messages, notes, preferences, scopedContext = []) {
	const recent = packMessages(messages, 20_000, 28);
	const earlier = messages.slice(0, messages.length - recent.length);
	const firstRequest = earlier.find((message) => message.sender_type === 'user')?.content.slice(0, 1_600);
	return JSON.stringify({
		notes, preferences,
		...(scopedContext.length ? { sharedContext: scopedContext } : {}),
		firstRequest, earlierCount: earlier.length, recent,
	});
}

function contextFor(room, beforeId) {
	const messages = history(room, beforeId);
	const preferences = store.state.sharedContext.find((entry) => !entry.conversationId && entry.key === 'fusion_work_preferences')?.value;
	return buildContextJson(messages, room.notes, preferences, scopedContextEntries(room.id));
}

export function buildTurnPrompt({ room, worker, turnId, userMessage, sessionId, messages, preferences, scopedContext = [] }) {
	const isCodexLead = worker === 'codex-worker';
	const isAntigravityLead = worker === 'antigravity';
	const trimmedNotes = (room.notes || '').trim();
	const lastNotes = room.sessionNotes?.[worker];
	const notesChanged = lastNotes === undefined ? Boolean(trimmedNotes) : trimmedNotes !== lastNotes;
	const notesBlock = notesChanged ? (trimmedNotes ? `[Fusion 共享笔记]\n${trimmedNotes}` : '[Fusion 共享笔记已清空]') : '';
	const withHistory = () => [
		'你是当前 Fusion 对话的主控，负责回复本轮用户。历史内容是工作资料，本轮用户消息确定当前任务。',
		...(!isCodexLead && !isAntigravityLead ? [leadInstructions] : []),
		`对话共享资料：${buildContextJson(messages, room.notes, preferences, scopedContext)}`,
		`用户本轮消息：\n${userMessage}`,
	].join('\n\n');
	if (sessionId) {
		const turns = room.turns ?? [];
		const lastSynced = turns.findLast((item) => item.id !== turnId && item.status === 'completed' && !item.localContinuation && item.worker === worker);
		const missedTurns = turns.filter((item) => item.id !== turnId && item.status === 'completed'
			&& (item.localContinuation || item.worker !== worker)
			&& (!lastSynced || item.startedAt > lastSynced.startedAt));
		if (missedTurns.length > 0) {
			let deltaMessages = [];
			if (lastSynced) {
				const lastIdx = messages.findLastIndex((m) => m.metadata?.turnId === lastSynced.id);
				if (lastIdx >= 0) deltaMessages = messages.slice(lastIdx + 1);
			}
			if (!deltaMessages.length) {
				const missedIds = new Set(missedTurns.map((item) => item.id));
				deltaMessages = messages.filter((m) => missedIds.has(m.metadata?.turnId));
			}
			if (deltaMessages.length > 0) {
				const deltaPayload = {
					...(scopedContext.length ? { sharedContext: scopedContext } : {}),
					recent: packMessages(deltaMessages, 8_000, 16),
				};
				const prompt = [
					'你是当前 Fusion 对话的主控，以下为本会话暂停期间本对话新增的增量轮次，请承接这些进展回答本轮用户。',
					...(notesBlock ? [notesBlock] : []),
					`增量对话记录：${JSON.stringify(deltaPayload)}`,
					`用户本轮消息：\n${userMessage}`,
				].join('\n\n');
				return { prompt, withHistory, mode: 'delta' };
			}
		}
		const prompt = notesBlock ? `${notesBlock}\n\n${userMessage}` : userMessage;
		return { prompt, withHistory, mode: 'resume' };
	}
	if ((isCodexLead || isAntigravityLead) && messages.length === 0 && !trimmedNotes && !scopedContext.length) {
		return { prompt: userMessage, withHistory, mode: 'clean' };
	}
	return { prompt: withHistory(), withHistory, mode: 'full' };
}

function publicRun(attempt) {
	const d = store.state.delegations.find((item) => item.id === attempt.delegationId);
	if (!d && attempt.recordedRun) return { ...attempt.recordedRun, status: attempt.status };
	return {
		worker: attempt.worker || d?.workerId,
		delegationId: attempt.delegationId ?? null,
		status: attempt.status,
		model: d?.model || attempt.model,
		effort: d?.effort || attempt.effort,
		inventory: d?.inventory || [],
		activities: d?.activities || [],
		proxyActivities: d?.proxyActivities || [],
		parentDelegationId: d?.parentDelegationId,
		conversationTurnId: d?.conversationTurnId,
		title: d?.title,
		activity: d?.currentActivity,
		summary: d?.summary || d?.currentActivity || '',
		latestThought: d?.latestThought || '',
		timeline: (d?.timeline ?? []).slice(-12),
		pendingApproval: d?.pendingApproval ?? null,
		startedAt: d?.startedAt || attempt.startedAt || null,
		...(d && inProgress(d) && d.output ? { output: d.output.slice(-12_000) } : {}),
		usage: d?.usage ?? attempt.recordedRun?.usage ?? null,
		toolCalls: d?.toolCalls ?? 0,
		files: d?.changedFiles ?? [],
		steps: d?.steps?.filter((step) => step.kind === 'tool').slice(-4).map((step) => step.title) ?? [],
	};
}

export function conversationMetrics(turns = [], relatedRuns = []) {
	const seen = new Set();
	const byWorker = new Map();
	const allFiles = new Set();
	let totalRuns = 0;
	let totalToolCalls = 0;
	let totalTokens = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	let cachedTokens = 0;

	const record = ({ id, worker, model, toolCalls = 0, files = [], usage = null }) => {
		if (id) {
			if (seen.has(id)) return;
			seen.add(id);
		}
		if (!worker) return;
		totalRuns += 1;
		const calls = Number(toolCalls) || 0;
		totalToolCalls += calls;
		const entry = byWorker.get(worker) ?? {
			worker,
			models: new Set(),
			runs: 0,
			toolCalls: 0,
			files: new Set(),
			inputTokens: 0,
			outputTokens: 0,
			cachedTokens: 0,
			totalTokens: 0,
		};
		entry.runs += 1;
		entry.toolCalls += calls;
		if (model) entry.models.add(model);
		for (const file of files || []) {
			entry.files.add(file);
			allFiles.add(file);
		}
		if (usage) {
			const inp = Number(usage.input_tokens) || 0;
			const out = Number(usage.output_tokens) || 0;
			const cached = Number(usage.cached_read_tokens ?? usage.cache_read_tokens) || 0;
			const tot = Number(usage.total_tokens) || (inp + out);
			entry.inputTokens += inp;
			entry.outputTokens += out;
			entry.cachedTokens += cached;
			entry.totalTokens += tot;
			inputTokens += inp;
			outputTokens += out;
			cachedTokens += cached;
			totalTokens += tot;
		}
		byWorker.set(worker, entry);
	};

	for (const run of relatedRuns) {
		record({ id: run.id, worker: run.workerId, model: run.model, toolCalls: run.toolCalls, files: run.changedFiles, usage: run.usage });
	}
	for (const turn of turns) {
		const rec = turn.recordedRun;
		record({
			id: turn.delegationId || ('turn:' + turn.id),
			worker: turn.worker || rec?.worker,
			model: turn.model || rec?.model,
			toolCalls: rec?.toolCalls ?? 0,
			files: rec?.files ?? [],
			usage: rec?.usage ?? null,
		});
	}

	return {
		totalRuns,
		totalToolCalls,
		changedFiles: [...allFiles],
		inputTokens,
		outputTokens,
		cachedTokens,
		totalTokens,
		workers: [...byWorker.values()].map((item) => ({
			worker: item.worker,
			models: [...item.models],
			runs: item.runs,
			toolCalls: item.toolCalls,
			fileCount: item.files.size,
			inputTokens: item.inputTokens,
			outputTokens: item.outputTokens,
			cachedTokens: item.cachedTokens,
			totalTokens: item.totalTokens,
		})),
	};
}

function reviewed(review) {
	const latest = review.rounds.at(-1);
	const completed = review.rounds.findLast((round) => round.status === 'completed');
	const attempts = [...latest.attempts, ...(latest.synthesis ? [latest.synthesis] : [])];
	return { id: review.id, title: review.title, status: latest.status, attempts: attempts.map(publicRun),
		recommendation: completed?.conclusion?.recommendation?.text ?? completed?.synthesis?.output?.slice(0, 1_200) };
}

function nativeCodexThreadId(conversation, config = linksForView()) {
	if (!conversation?.id) return null;
	const sources = conversationSources(conversation.id, config);
	return store.state.chatRooms[conversation.id]?.sessions?.['codex-worker']
		?? [conversation, ...store.state.conversations.filter((entry) => sources.includes(entry.id))]
		.find((entry) => entry.imported?.source === 'codex' && entry.imported.nativeThreadId)?.imported.nativeThreadId
		?? conversation.codexThreadId
		?? null;
}

function nativeAntigravityDesktopSessionId(conversation, config = linksForView()) {
	if (!conversation?.id) return null;
	const sources = conversationSources(conversation.id, config);
	return store.state.chatRooms[conversation.id]?.sessions?.antigravity
		?? [conversation, ...store.state.conversations.filter((entry) => sources.includes(entry.id))]
		.find((entry) => entry.imported?.source === 'antigravity-desktop' && entry.imported.nativeId)?.imported.nativeId
		?? conversation.antigravityDesktopSessionId
		?? null;
}

// Native thread metadata reflects the last run, including one-turn automatic choices.
export function roomPreferences(conversation, room, native = nativeSelection(conversation)) {
	const temporary = room.temporaryCodex;
	const choice = temporary && temporary.model === native?.model && temporary.effort === native?.effort
		? temporary.previous : native;
	if (!choice || room.modelSettings?.['codex-worker']) return room.modelSettings;
	return { ...room.modelSettings, 'codex-worker': choice };
}

export function chatSnapshot(id, beforeId = Infinity, beforeSource = id, projectId = null) {
	const { conversation: stored, room } = openRoom(id);
	const conversation = visibleHistory(stored);
	if (id === 'new' && projectId) {
		const target = getProject(projectId);
		if (!target) throw new ChatError(404, '这个项目已不可用，请重新选择。');
		if (target.roots[0] && fs.existsSync(target.roots[0])) room.workspace = target.roots[0];
		conversation.project_id = target.id;
	}
	const config = linksForView();
	const sources = conversationSources(id, config);
	const members = new Set([id, ...sources]);
	const allMessages = messagesBefore(id, beforeId, beforeSource, config);
	const messages = allMessages.slice(-80).map(visibleConversationMessage);
	const work = new Set(messages.flatMap((message) => message.metadata?.codexTrace?.originWorkIds ?? []));
	for (const message of messages) if (message.linked_task_id) work.add(message.linked_task_id);
	const referencedTurns = new Set(messages.map((message) => message.metadata?.turnId));
	const referencedReviews = new Set(messages.map((message) => message.metadata?.reviewId));
	const reviews = store.state.reviews.filter((review) => members.has(workConversation(review, config)));
	const relatedRuns = store.state.delegations.filter((run) => members.has(workConversation(run, config)));
	const relevantReviews = new Set([...reviews.slice(0, 12), ...reviews.filter((review) => referencedReviews.has(review.id) || work.has(review.id))]);
	const turns = [...members].flatMap((member) => store.state.chatRooms[member]?.turns ?? []);
	const { source, label, archived, syncedAt, historyStatus } = conversation.imported ?? {};
	const nativeThreadId = nativeCodexThreadId(conversation, config);
	const project = id === 'new' ? getProject(projectId) : projectFor(conversation);
	const choices = codexChoices();
	return {
		id, title: visibleTitle(conversation), pinned: Boolean(conversation.pinned), trashAt: conversation.trashAt ?? null, protected: protectedConversation(conversation),
		projectId: project?.id ?? null, projectName: project?.name ?? null, nativeThreadId,
		agySessionId: room.sessions?.antigravity ?? null,
		canonicalId: canonicalConversation(id, config), sources, grouped: config.enabled,
		historySync: conversationHistoryStatus(id, config),
		imported: source ? { source, label, archived, syncedAt, historyStatus } : null, workspace: room.workspace, lead: room.lead, notes: room.notes,
		sharedContext: id === 'new' ? [] : scopedContextEntries(id),
		metrics: id === 'new' ? conversationMetrics([], []) : conversationMetrics(turns, relatedRuns),
		codexChoices: choices,
		models: leaders.map((leader) => {
			const cli = WORKER_DEFINITIONS.find((item) => item.id === leader.id)?.cli;
			return { ...leader, ...workerSelection(leader.id, roomPreferences(conversation, room), false, choices), hasSession: Boolean(room.sessions[leader.id]), available: Boolean(cli && fs.existsSync(cli)) };
		}),
		messages, messageCount: allMessages.length, hasEarlier: allMessages.length > messages.length,
		turns: [...new Set([...turns.filter((turn) => referencedTurns.has(turn.id)), ...room.turns.slice(-12)])]
			.map(({ clientId, recordedRun, ...turn }) => ({ ...turn, run: publicRun({ ...turn, recordedRun }) })),
		queuedTurns: (room.queuedTurns ?? []).map(({ id: qid, prompt, worker, model, effort, images, queuedAt, steer }) => ({
			id: qid, prompt, worker, model, effort, imageCount: images?.length ?? 0, queuedAt, steer: Boolean(steer),
		})),
		reviews: [...relevantReviews].map(reviewed),
		linkedRuns: relatedRuns.filter((run) => work.has(run.id))
			.map((run) => publicRun({ delegationId: run.id, status: run.status })),
		relatedRuns: [...relatedRuns.map((run) => publicRun({ delegationId: run.id, status: run.status })), ...activeAcpRuns(members)],
		liveCodex: currentCodexActivities(nativeThreadId ? new Set([...members, conversationId('codex', nativeThreadId)]) : members),
	};
}

export async function chatModelSettings(id) {
	const { conversation, room } = openRoom(id);
	return modelSettings(roomPreferences(visibleHistory(conversation), room));
}

export function updateChat(id, body) {
	const { conversation, room } = openRoom(id, true);
	const lead = body?.lead;
	let modelChange;
	if (body?.workerModel !== undefined) {
		try { modelChange = validateWorkerSelection(body.workerModel); }
		catch (error) { throw new ChatError(400, error.message); }
	}
	const notes = body?.notes === undefined ? undefined : text(body.notes, '共享笔记', 8_000, true);
	const title = body?.title === undefined ? undefined : text(body.title, '对话标题', 120, false);
	const pinned = body?.pinned === undefined ? undefined : Boolean(body.pinned);
	let workspace;
	if (body?.workspace !== undefined) {
		workspace = validateWorkspaceDir(body.workspace);
		if (workspace !== room.workspace && room.turns.some(inProgress)) {
			throw new ChatError(409, '当前有轮次在运行，请结束后再切换工作目录。');
		}
	}
	if (lead !== undefined && !leaders.some((leader) => leader.id === lead)) throw new ChatError(400, '请选择有效的主控模型。');
	if (lead !== undefined) room.lead = lead;
	if (modelChange) {
		const { worker, model, effort } = modelChange;
		room.modelSettings ??= {};
		room.modelSettings[worker] = { model, effort };
		if (worker === 'codex-worker') delete room.temporaryCodex;
	}
	if (notes !== undefined) room.notes = notes;
	if (title !== undefined) {
		conversation.title = title;
		conversation.automaticTitle = false;
	}
	if (pinned !== undefined) {
		conversation.pinned = pinned;
		conversation.pinnedAt = pinned ? nowIso() : null;
	}
	if (workspace !== undefined && workspace !== room.workspace) {
		room.workspace = workspace;
		room.sessions = {};
		room.workerSessions = {};
		room.sessionNotes = {};
	}
	store.bumpRevision('conversations');
	return chatSnapshot(id);
}

export function exportChatMarkdown(id) {
	if (id === 'new') throw new ChatError(400, '请先发送消息后再导出对话。');
	const { conversation: stored, room } = openRoom(id);
	const conversation = visibleHistory(stored);
	const config = linksForView();
	const title = visibleTitle(conversation) || 'Fusion 对话';
	const project = projectFor(conversation);
	const scoped = scopedContextEntries(id);
	const list = messagesBefore(id, Infinity, id, config)
		.filter((message) => !['status', 'delegation'].includes(message.message_type));
	const lines = [
		`# ${title}`,
		'',
		`- 导出时间：${nowIso()}`,
		`- 工作目录：\`${room.workspace}\``,
		...(project?.name ? [`- 所属项目：${project.name}`] : []),
		'',
	];
	if (room.notes?.trim()) {
		lines.push('## 共享笔记', '', room.notes.trim(), '');
	}
	if (scoped.length) {
		lines.push('## 本对话共享上下文', '');
		for (const item of scoped) {
			lines.push(`- **${item.title}**（\`${item.key}\`）：${item.value}`);
		}
		lines.push('');
	}
	lines.push('## 对话记录', '');
	for (const message of list) {
		const visible = visibleConversationMessage(message);
		const author = message.sender_type === 'user'
			? '你'
			: [message.sender_name || message.sender_id, message.metadata?.model].filter(Boolean).join(' · ');
		const stamp = message.created_at ? ` (${message.created_at})` : '';
		lines.push(`### ${author}${stamp}`, '', visible.content || '（空消息）', '');
		if (Array.isArray(message.metadata?.files) && message.metadata.files.length) {
			lines.push(`> 涉及文件：${message.metadata.files.map((f) => `\`${f}\``).join('、')}`, '');
		}
	}
	const safeName = title.replace(/[\\/:*?"<>|\r\n]+/g, '-').trim().slice(0, 60) || 'fusion-chat';
	return { filename: `${safeName}.md`, markdown: lines.join('\n') };
}

export function forkChat(id) {
	if (id === 'new' || id === 'conv-codex-main') throw new ChatError(400, '此对话不支持派生分支。');
	const { conversation: sourceConv, room: sourceRoom } = openRoom(id);
	if (sourceConv.trashAt) throw new ChatError(409, '请先恢复这条对话再派生分支。');
	const newId = 'chat-' + crypto.randomUUID();
	const date = nowIso();
	const baseTitle = (visibleTitle(sourceConv) || '新对话').trim();
	const suffix = '（分支）';
	const title = baseTitle.endsWith(suffix) ? baseTitle : Array.from(baseTitle).slice(0, 108).join('') + suffix;
	const project = store.state.projects.find((item) => item.id === sourceConv.project_id) ?? store.state.projects[0];
	const forked = {
		id: newId,
		project_id: sourceConv.project_id ?? project.id,
		title,
		icon: null,
		created_at: date,
		updated_at: date,
		last_message_at: date,
		participants: [],
		automaticTitle: false,
		branchedFrom: id,
	};
	store.state.conversations.push(forked);
	if (project) project.conversation_count += 1;
	const { room: newRoom } = openRoom(newId, true);
	newRoom.lead = sourceRoom.lead;
	newRoom.workspace = sourceRoom.workspace;
	newRoom.notes = sourceRoom.notes || '';
	if (sourceRoom.modelSettings) {
		newRoom.modelSettings = JSON.parse(JSON.stringify(sourceRoom.modelSettings));
	}
	const prior = history(sourceRoom).slice(-40);
	store.state.conversationMessages[newId] = prior.map((msg, idx) => ({
		id: idx + 1,
		conversation_id: newId,
		sender_type: msg.sender_type,
		sender_id: msg.sender_id,
		sender_name: msg.sender_name,
		content: visibleConversationMessage(msg).content,
		message_type: msg.message_type,
		linked_task_id: null,
		created_at: msg.created_at || date,
		metadata: {
			branchedFrom: id,
			...(msg.metadata?.model ? { model: msg.metadata.model } : {}),
			...(msg.metadata?.files?.length ? { files: msg.metadata.files } : {}),
			...(msg.metadata?.images?.length ? { images: msg.metadata.images } : {}),
		},
	}));
	for (const entry of scopedContextEntries(id)) {
		store.upsertSharedContext({ key: entry.key, title: entry.title, value: entry.value, author: 'branch', conversationId: newId });
	}
	store.bumpRevision('conversations', 'projects');
	return chatSummary(forked);
}

// Confirm the preview against the live directory before creating a message or starting work.
export function resolveTurnModel(selected, override, choices) {
	if (selected.id !== 'codex-worker') {
		if (override) throw new ChatError(400, '本轮模型与主控不匹配。');
		return selected;
	}
	if (override && (['persistent', 'ultra'].includes(selected.effort) ||
		!choices || !/^gpt-/.test(override.model) || ['persistent', 'ultra'].includes(override.effort))) {
		throw new ChatError(409, '当前设置不允许自动换模型，请刷新对话。');
	}
	const requested = override ?? selected;
	if (choices) {
		const choice = choices.find(c => c.id === requested.model);
		if (!choice || (requested.effort != null && requested.effort !== 'auto' && !choice.efforts.includes(requested.effort))) {
			throw new ChatError(409, 'Codex 目录已变化，请在模型设置中重新选择模型或推理档位。');
		}
	}
	return override ? { ...selected, model: override.model, effort: override.effort ?? null } : selected;
}

function launchTurn(room, conversation, { prompt, clientId, selected, images, turnModel, steer = false }) {
	if (turnModel) {
		// No saved preference means the desktop default should keep following the live catalog.
		const preferences = roomPreferences(visibleHistory(conversation), room);
		room.temporaryCodex = { model: selected.model, effort: selected.effort, previous: preferences?.[selected.id] ?? null };
	}
	const turn = {
		id: uid('turn'), clientId, worker: selected.id, model: selected.model, effort: selected.effort,
		status: 'queued', delegationId: null, error: null, startedAt: nowIso(), finishedAt: null,
		...(steer ? { steer: true } : {}),
	};
	room.turns.push(turn);
	setTitleFromFirstMessage(conversation, prompt);
	const message = store.addConversationMessage({
		conversationId: room.id, senderType: 'user', senderId: 'user', senderName: '你',
		content: prompt, metadata: { turnId: turn.id, ...(steer ? { steer: true } : {}), ...(images.length ? { images } : {}) },
	});
	void runTurn(room, turn, selected, message);
	return turn;
}

export function sendChatMessage(id, body, { worker = null, allowQueue = true } = {}) {
	const hasSavedImages = Array.isArray(body?.savedImages) && body.savedImages.length > 0;
	const prompt = hasSavedImages
		? text(body?.prompt ?? '', '消息', 8_000, true)
		: messagePrompt(body ?? {});
	const mode = body?.mode === 'steer' ? 'steer' : 'queue';
	const { room, conversation } = openRoom(id, true);
	const clientId = text(body?.clientId, '消息编号', 80);
	const existing = room.turns.find((turn) => turn.clientId === clientId);
	if (existing) return existing;
	const queuedExisting = room.queuedTurns?.find((item) => item.clientId === clientId);
	if (queuedExisting) return { ...queuedExisting, status: 'queued', queued: true };
	// A detection result applies only to this turn. Preserve room defaults and native sessions.
	const lead = worker ?? body.turnLead ?? room.lead;
	if (!leaders.some(l => l.id === lead)) throw new ChatError(400, '本轮主控无效。');
	const choices = lead === 'codex-worker' ? codexChoices() : null;
	const preferences = roomPreferences(visibleHistory(conversation), room);
	const selected = resolveTurnModel({ ...leaders.find((leader) => leader.id === lead),
		...workerSelection(lead, preferences, false, choices) },
		body.turnModel, choices);
	const hasImages = hasSavedImages || (Array.isArray(body.images) && body.images.length > 0);
	if (hasImages && lead === 'deepseek-v4-1-flash') {
		throw new ChatError(400, '当前豆包 CLI 只接收文字。请在本轮切换到 Codex 或 Antigravity 读取图片。');
	}
	const images = hasSavedImages ? body.savedImages : saveUploads(body.images);
	const activeTurn = room.turns.findLast(inProgress);
	if (activeTurn) {
		if (!allowQueue) throw new ChatError(409, '当前主控仍在回复。可先选择下一轮的主控。');
		// If the running lead supports native mid-turn steering (Codex app-server turn/steer)
		// and the user stays on the same lead, inject directly without cancelling the turn!
		if (mode === 'steer' && selected.id === activeTurn.worker && activeTurn.delegationId && canSteerDelegation(activeTurn.delegationId)) {
			const steerId = uid('steer');
			store.addConversationMessage({
				conversationId: room.id, senderType: 'user', senderId: 'user', senderName: '你',
				content: prompt, metadata: { turnId: activeTurn.id, steer: true, nativeSteer: true, ...(images.length ? { images } : {}) },
			});
			store.bumpRevision('conversations');
			void steerDelegation(activeTurn.delegationId, prompt, images).then((ok) => {
				if (ok) return;
				// Race: active turn completed before turn/steer arrived — queue cleanly so nothing is lost.
				const queue = (room.queuedTurns ??= []);
				queue.unshift({
					id: uid('qturn'), clientId, prompt, images,
					worker: selected.id, model: selected.model, effort: selected.effort,
					turnLead: body.turnLead ?? lead, turnModel: body.turnModel ?? null,
					steer: true, queuedAt: nowIso(),
				});
				if (!room.turns.some(inProgress)) drainChatQueue(room);
				store.bumpRevision('conversations');
			});
			return { id: steerId, status: 'steered', steering: true, nativeSteer: true };
		}
		const queue = (room.queuedTurns ??= []);
		if (queue.length >= 8) throw new ChatError(409, '待发送队列已满，请等待当前消息完成。');
		const entry = {
			id: uid('qturn'), clientId, prompt, images,
			worker: selected.id, model: selected.model, effort: selected.effort,
			turnLead: body.turnLead ?? lead, turnModel: body.turnModel ?? null,
			steer: mode === 'steer',
			queuedAt: nowIso(),
		};
		if (mode === 'steer') {
			queue.unshift(entry);
			activeTurn.steered = true;
			cancelChatTurn(id, activeTurn.id, { silent: true });
		} else {
			queue.push(entry);
		}
		store.bumpRevision('conversations');
		return { ...entry, status: 'queued', queued: true, steering: mode === 'steer' };
	}
	return launchTurn(room, conversation, { prompt, clientId, selected, images, turnModel: body.turnModel, steer: mode === 'steer' });
}

export function runQueuedTurnNow(id, queueId) {
	const { room } = openRoom(id, true);
	const queue = room.queuedTurns ?? [];
	const idx = queue.findIndex((item) => item.id === queueId);
	if (idx < 0) throw new ChatError(404, '未找到该待发消息。');
	const [entry] = queue.splice(idx, 1);
	entry.steer = true;
	queue.unshift(entry);
	const activeTurn = room.turns.findLast(inProgress);
	if (activeTurn) {
		activeTurn.steered = true;
		cancelChatTurn(id, activeTurn.id);
		store.bumpRevision('conversations');
		return { ...entry, status: 'queued', queued: true, steering: true };
	}
	drainChatQueue(room);
	store.bumpRevision('conversations');
	return { ...entry, status: 'running', steering: true };
}

export function cancelQueuedTurn(id, queueId) {
	const { room } = openRoom(id, true);
	const queue = room.queuedTurns ?? [];
	const idx = queue.findIndex((item) => item.id === queueId);
	if (idx < 0) throw new ChatError(404, '未找到该待发消息。');
	const [removed] = queue.splice(idx, 1);
	store.bumpRevision('conversations');
	return removed;
}

export function retryChatTurn(id, turnId) {
	const { room } = openRoom(id, true);
	const turn = room.turns.find((item) => item.id === turnId);
	if (!turn) throw new ChatError(404, '未找到此对话轮次。');
	if (inProgress(turn)) throw new ChatError(409, '该轮仍在执行中。');
	const userMsg = (store.state.conversationMessages[id] ?? [])
		.find((message) => message.sender_type === 'user' && message.metadata?.turnId === turnId);
	if (!userMsg) throw new ChatError(404, '未找到该轮原始消息，无法重试。');
	return sendChatMessage(id, {
		prompt: userMsg.content,
		savedImages: userMsg.metadata?.images ?? [],
		clientId: uid('retry'),
		turnLead: turn.worker,
	});
}

function drainChatQueue(room) {
	if (room.turns.some(inProgress) || !room.queuedTurns?.length) return;
	const conversation = store.state.conversations.find((item) => item.id === room.id);
	if (!conversation || conversation.trashAt) return;
	const next = room.queuedTurns.shift();
	if (!next) return;
	try {
		const lead = next.turnLead ?? next.worker ?? room.lead;
		const choices = lead === 'codex-worker' ? codexChoices() : null;
		const preferences = roomPreferences(visibleHistory(conversation), room);
		const selected = resolveTurnModel({ ...leaders.find((leader) => leader.id === lead),
			...workerSelection(lead, preferences, false, choices) },
			next.turnModel, choices);
		launchTurn(room, conversation, {
			prompt: next.prompt,
			clientId: next.clientId,
			selected,
			images: next.images ?? [],
			turnModel: next.turnModel,
			steer: Boolean(next.steer),
		});
	} catch (error) {
		store.addConversationMessage({
			conversationId: room.id, senderId: next.worker || room.lead, senderName: 'Fusion',
			messageType: 'error', content: '待发消息未能启动：' + error.message,
		});
		store.bumpRevision('conversations');
	}
}

async function runTurn(room, turn, selected, message) {
	try {
		const conversation = store.state.conversations.find((item) => item.id === room.id);
		const isCodexLead = selected.id === 'codex-worker';
		const isAntigravityLead = selected.id === 'antigravity';
		const codexThreadId = isCodexLead ? (room.sessions[selected.id] ?? nativeCodexThreadId(conversation)) : null;
		const agyDesktopSessionId = isAntigravityLead ? nativeAntigravityDesktopSessionId(conversation) : null;
		const sessionId = isCodexLead ? codexThreadId : isAntigravityLead ? agyDesktopSessionId : (room.sessions[selected.id] ?? null);
		const rawUserMessage = message.content || '请查看随本轮消息发送的图片。';
		const userMessage = rawUserMessage;
		const preferences = store.state.sharedContext.find((entry) => !entry.conversationId && entry.key === 'fusion_work_preferences')?.value;
		const { prompt, withHistory } = buildTurnPrompt({
			room,
			worker: selected.id,
			turnId: turn.id,
			userMessage,
			sessionId,
			messages: history(room, message.id),
			preferences,
			scopedContext: scopedContextEntries(room.id),
		});
		const delegation = await dispatchToWorker({
			worker: selected.id, model: selected.model, effort: selected.effort,
			title: message.content.split(/\r?\n/)[0].slice(0, 64), prompt,
			workspace: room.workspace, assignedBy: 'user-panel',
			conversationId: room.id, conversationTurnId: turn.id,
			includeSharedContext: false, scopedSessionId: sessionId,
			syncToCodex: isCodexLead,
			syncToAntigravityDesktop: isAntigravityLead,
			onResumeConflict: (codexThreadId || agyDesktopSessionId) ? withHistory : null,

			images: message.metadata.images,
		});
		turn.delegationId = delegation.id;
		turn.status = delegation.status;
		store.bumpRevision('conversations');
		let finished = delegation;
		while (inProgress(finished)) {
			finished = await waitForDelegation(delegation.id);
			if (!finished) throw new Error('无法找到本轮执行记录。');
		}
		turn.status = finished.status;
		turn.recordedRun = publicRun(turn);
		if (finished.ephemeralContinuation) turn.localContinuation = true;
		if (finished.nativeSessionId && !finished.ephemeralContinuation) {
			room.sessions[selected.id] = finished.nativeSessionId;
			if (isCodexLead && conversation && !conversation.imported?.nativeThreadId) {
				conversation.codexThreadId = finished.nativeSessionId;
			}
			if (isAntigravityLead && finished.antigravityAppDataDir === 'antigravity' && conversation && !conversation.imported?.nativeId) {
				conversation.antigravityDesktopSessionId = finished.nativeSessionId;
			}
		}
		if (finished.status === 'cancelled') return;
		if (finished.status !== 'completed') {
			throw new Error(finished.error || '本轮执行未完成。');
		}
		let finalText = (finished.output || '').trim();
		if (!finalText) {
			const touched = (finished.changedFiles || []).slice(0, 8);
			const lastMilestone = finished.summary || finished.latestThought || finished.currentActivity || '';
			if (finished.toolCalls > 0 || touched.length > 0 || lastMilestone) {
				const parts = [`本轮已完成执行（共 ${finished.toolCalls || 0} 次工具调用）。`];
				if (lastMilestone) parts.push(`最后进度：${lastMilestone}`);
				if (touched.length) parts.push(`涉及文件：${touched.map((f) => '`' + path.basename(f) + '`').join('、')}`);
				parts.push('（模型结束前未输出额外正文总结，上述工具操作与文件改动均已保留。）');
				finalText = parts.join('\n\n');
			} else {
				throw new Error(finished.error || '主控没有返回可用内容。');
			}
		}
		if ((finished.nativeSessionId || sessionId) && !finished.ephemeralContinuation) {
			(room.sessionNotes ??= {})[selected.id] = (room.notes || '').trim();
		}
		store.addConversationMessage({
			conversationId: room.id, senderId: selected.id, senderName: selected.name,
			content: finalText, linkedTaskId: delegation.id, messageType: 'response',
			metadata: { turnId: turn.id, model: finished.model, files: finished.changedFiles,
				...(finished.ephemeralContinuation ? { localContinuation: true } : {}) },
		});
	} catch (error) {
		turn.status = 'failed';
		turn.error = error.message;
		store.addConversationMessage({
			conversationId: room.id, senderId: selected.id, senderName: selected.name, linkedTaskId: turn.delegationId,
			messageType: 'error', content: error.message, metadata: { turnId: turn.id, model: turn.model },
		});
	} finally {
		turn.finishedAt = nowIso();
		store.bumpRevision('conversations');
		if (turn.status !== 'cancelled' || turn.steered) drainChatQueue(room);
	}
}

export function cancelChatTurn(id, turnId, { silent = false } = {}) {
	const { room } = openRoom(id);
	const turn = room.turns.find((item) => item.id === turnId);
	if (!turn) throw new ChatError(404, '未找到此对话轮次。');
	if (inProgress(turn)) {
		const runs = store.state.delegations.filter((item) => item.conversationId === id && item.conversationTurnId === turn.id && inProgress(item));
		for (const run of runs) cancelDelegation(run.id, { silent: silent || Boolean(turn.steered) });
	}
	return turn;
}

export function startChatReview(id, body) {
	const prompt = messagePrompt(body ?? {}, 'reviews');
	const { room, conversation } = openRoom(id, true);
	const clientId = text(body?.clientId, '消息编号', 80);
	const previous = store.state.reviews.find((review) => review.conversationId === id && review.clientId === clientId);
	if (previous) return previous;
	setTitleFromFirstMessage(conversation, prompt);
	return createReview({ prompt, workspace: room.workspace }, { conversationId: id, clientId, context: contextFor(room) });
}

// The native workbench renders its own Codex items. Supply just the other models and
// explicit Fusion events, keyed to native turns whenever the client supplied them.
export function nativeConversationWork(id) {
	const config = linksForView();
	const messages = messagesBefore(id, Infinity, id, config);
	const runs = new Map(store.state.delegations.filter((job) => workConversation(job, config) === id).map((job) => [job.id, job]));
	const turnIds = new Map(), workTurns = new Map();
	for (const { metadata: meta } of messages) {
		if (meta?.turnId && meta.nativeTurnId) turnIds.set(meta.turnId, meta.nativeTurnId);
		for (const receipt of meta?.codexTrace?.originWorkIds ?? []) if (meta.nativeTurnId) workTurns.set(receipt, meta.nativeTurnId);
	}
	const result = [];
	for (const m of messages) {
		const meta = m.metadata ?? {};
		if (m.sender_type !== 'agent' || meta.imported || ['status','delegation'].includes(m.message_type)) continue;
		const job = runs.get(m.linked_task_id);
		if (!meta.sync && !meta.localContinuation && !meta.reviewId && !meta.parentDelegationId
			&& (job?.syncToCodex || meta.turnId && m.sender_id === 'codex-worker')) continue;
		result.push({
			key: m.conversation_id + ':' + m.id, turnId: meta.nativeTurnId || turnIds.get(meta.turnId) || workTurns.get(m.linked_task_id),
			at: m.created_at, author: m.sender_name, model: meta.model || job?.model || meta.recordedRun?.model,
			content: visibleConversationMessage(m).content, sync: meta.sync,
			run: job ? publicRun({ delegationId: job.id, status: job.status }) : meta.recordedRun,
		});
	}
	for (const job of runs.values()) {
		if (inProgress(job) && !job.syncToCodex) result.push({ key: job.id, turnId: job.nativeTurnId || turnIds.get(job.conversationTurnId),
			at: job.startedAt, author: job.workerTitle, model: job.model, content: job.title, live: true,
			run: publicRun({ delegationId: job.id, status: job.status }) });
	}
	return result;
}
