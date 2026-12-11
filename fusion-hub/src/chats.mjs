import fs from 'node:fs';
import { store, nowIso, uid, WORKER_DEFINITIONS } from './state.mjs';
import { cancelDelegation, dispatchToWorker, waitForDelegation } from './workers.mjs';
import { createReview } from './reviews.mjs';
import { modelSettings, validateWorkerSelection, workerSelection } from './model-options.mjs';
import { conversationHistoryStatus, isBackgroundConversation } from './history-import.mjs';
import { canonicalConversation, conversationSources, linksForView, workConversation } from './conversation-links.mjs';
import { visibleConversationMessage } from './conversation-content.mjs';
import { getProject, projectFor } from './projects.mjs';
import { currentCodexActivities } from './live-codex.mjs';

const leaders = [
	{ id: 'codex-worker', name: 'Codex' },
	{ id: 'antigravity', name: 'Antigravity' },
	{ id: 'deepseek-v4-1-flash', name: 'DeepSeek' },
];
const inProgress = (turn) => turn.status === 'queued' || turn.status === 'running';
const protectedConversation = (entry) => !entry.id.startsWith('chat-') || Boolean(entry.imported);
const visibleTitle = (entry) => entry.id === 'conv-codex-main' && entry.title === 'Codex 主调度协作流'
	? 'Fusion 协作' : entry.title;

export class ChatError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

function chatSummary(conversation) {
	const project = projectFor(conversation);
	return {
		id: conversation.id,
		title: visibleTitle(conversation) || '新对话',
		updatedAt: conversation.updated_at ?? conversation.created_at,
		source: conversation.imported?.source ?? null,
		projectId: project?.id ?? null,
		projectName: project?.name ?? null,
		trashAt: conversation.trashAt ?? null,
		protected: protectedConversation(conversation),
	};
}

export function listChats(query, trash = false, projectId = undefined, limit = undefined) {
	const search = query.trim().slice(0, 160).toLocaleLowerCase();
	const config = linksForView();
	const matching = new Set(store.state.conversations
		.filter((entry) => (visibleTitle(entry) || '').toLocaleLowerCase().includes(search))
		.map((entry) => canonicalConversation(entry.id, config)));
	return store.state.conversations
		.filter((conversation) => Boolean(conversation.trashAt) === trash
			&& !isBackgroundConversation(conversation)
			&& (trash || canonicalConversation(conversation.id, config) === conversation.id)
			&& (!search || matching.has(conversation.id) || (trash && conversation.title.toLocaleLowerCase().includes(search))))
		.map(chatSummary)
		.filter((entry) => projectId === undefined || entry.projectId === projectId)
		.sort((a, b) => (b.trashAt ?? b.updatedAt ?? '').localeCompare(a.trashAt ?? a.updatedAt ?? ''))
		.slice(0, limit ?? (trash || search ? 100 : 28));
}

export function createChat(body) {
	const clientId = body?.clientId;
	if (typeof clientId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId)) {
		throw new ChatError(400, '缺少有效的对话编号。');
	}
	const { operation, lead = leaders[0].id } = body;
	if (!['turns', 'reviews'].includes(operation)) throw new ChatError(400, '请先输入第一条消息。');
	const prompt = text(body.prompt, '消息', 8_000);
	if (!leaders.some((leader) => leader.id === lead)) throw new ChatError(400, '请选择有效的主控模型。');
	const id = 'chat-' + clientId.toLowerCase();
	const existing = store.state.conversations.find((entry) => entry.id === id);
	if (existing) {
		if (existing.trashAt) throw new ChatError(409, '请先从已移除对话中恢复此对话。');
		return chatSummary(existing);
	}
	const requested = body.projectId == null ? null : getProject(body.projectId);
	if (body.projectId != null && !requested) throw new ChatError(404, '指定的项目已不存在。');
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
	if (requested?.roots[0] && fs.existsSync(requested.roots[0])) room.workspace = requested.roots[0];
	try {
		const run = operation === 'turns' ? sendChatMessage : startChatReview;
		run(id, { prompt, clientId });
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
	conversation.title = Array.from(firstLine.trim()).slice(0, 48).join('');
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

function history(room, beforeId = Infinity) {
	return messagesBefore(room.id, beforeId)
		.filter((message) => ['user', 'agent'].includes(message.sender_type)
			&& !['status', 'delegation', 'error'].includes(message.message_type));
}

function contextFor(room, beforeId) {
	const messages = history(room, beforeId);
	const recent = [];
	let remaining = 20_000;
	for (const message of messages.slice(-28).reverse()) {
		if (remaining < 512) break;
		const text = visibleConversationMessage(message).content.slice(0, Math.min(3_200, remaining));
		recent.unshift({
			from: message.sender_name || message.sender_id, text,
			...(message.metadata?.files?.length ? { files: message.metadata.files.slice(0, 8) } : {}),
		});
		remaining -= text.length;
	}
	const earlier = messages.slice(0, messages.length - recent.length);
	const firstRequest = earlier.find((message) => message.sender_type === 'user')?.content.slice(0, 1_600);
	const preferences = store.state.sharedContext.find((entry) => entry.key === 'fusion_work_preferences')?.value;
	return JSON.stringify({ notes: room.notes, preferences, firstRequest, earlierCount: earlier.length, recent });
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
		activities: (d?.activities || []).slice(-20),
		proxyActivities: (d?.proxyActivities || []).slice(-20),
		title: d?.title,
		activity: d?.currentActivity,
		toolCalls: d?.toolCalls ?? 0,
		files: d?.changedFiles ?? [],
		steps: d?.steps?.filter((step) => step.kind === 'tool').slice(-4).map((step) => step.title) ?? [],
	};
}

function reviewed(review) {
	const latest = review.rounds.at(-1);
	const completed = review.rounds.findLast((round) => round.status === 'completed');
	const attempts = [...latest.attempts, ...(latest.synthesis ? [latest.synthesis] : [])];
	return { id: review.id, title: review.title, status: latest.status, attempts: attempts.map(publicRun),
		recommendation: completed?.conclusion?.recommendation?.text ?? completed?.synthesis?.output?.slice(0, 1_200) };
}

export function chatSnapshot(id, beforeId = Infinity, beforeSource = id) {
	const { conversation, room } = openRoom(id);
	const config = linksForView();
	const sources = conversationSources(id, config);
	const members = new Set([id, ...sources]);
	const allMessages = messagesBefore(id, beforeId, beforeSource, config);
	const messages = allMessages.slice(-80).map(visibleConversationMessage);
	const work = new Set(messages.flatMap((message) => message.metadata?.codexTrace?.workIds ?? []));
	for (const message of messages) if (message.linked_task_id) work.add(message.linked_task_id);
	const referencedTurns = new Set(messages.map((message) => message.metadata?.turnId));
	const referencedReviews = new Set(messages.map((message) => message.metadata?.reviewId));
	const reviews = store.state.reviews.filter((review) => members.has(workConversation(review, config)) || work.has(review.id));
	const relatedRuns = store.state.delegations.filter((run) => members.has(workConversation(run, config)));
	const relevantReviews = new Set([...reviews.slice(0, 12), ...reviews.filter((review) => referencedReviews.has(review.id) || work.has(review.id))]);
	const turns = [...members].flatMap((member) => store.state.chatRooms[member]?.turns ?? []);
	const { source, label, archived, syncedAt, historyStatus } = conversation.imported ?? {};
	const project = projectFor(conversation);
	return {
		id, title: visibleTitle(conversation), trashAt: conversation.trashAt ?? null, protected: protectedConversation(conversation),
		projectId: project?.id ?? null, projectName: project?.name ?? null,
		canonicalId: canonicalConversation(id, config), sources, grouped: config.enabled,
		historySync: conversationHistoryStatus(id, config),
		imported: source ? { source, label, archived, syncedAt, historyStatus } : null, workspace: room.workspace, lead: room.lead, notes: room.notes,
		models: leaders.map((leader) => {
			const cli = WORKER_DEFINITIONS.find((item) => item.id === leader.id)?.cli;
			return { ...leader, ...workerSelection(leader.id, room.modelSettings), hasSession: Boolean(room.sessions[leader.id]), available: Boolean(cli && fs.existsSync(cli)) };
		}),
		messages, messageCount: allMessages.length, hasEarlier: allMessages.length > messages.length,
		turns: [...new Set([...turns.filter((turn) => referencedTurns.has(turn.id)), ...room.turns.slice(-12)])]
			.map(({ clientId, recordedRun, ...turn }) => ({ ...turn, run: publicRun({ ...turn, recordedRun }) })),
		reviews: [...relevantReviews].map(reviewed),
		linkedRuns: store.state.delegations.filter((run) => work.has(run.id))
			.map((run) => publicRun({ delegationId: run.id, status: run.status })),
		relatedRuns: relatedRuns.slice(0, 32).map((run) => publicRun({ delegationId: run.id, status: run.status })),
		liveCodex: currentCodexActivities(members),
	};
}

export async function chatModelSettings(id) {
	return modelSettings(openRoom(id).room.modelSettings);
}

export function updateChat(id, body) {
	const { room } = openRoom(id, true);
	const lead = body?.lead;
	let modelChange;
	if (body?.workerModel !== undefined) {
		try { modelChange = validateWorkerSelection(body.workerModel); }
		catch (error) { throw new ChatError(400, error.message); }
	}
	const notes = body?.notes === undefined ? undefined : text(body.notes, '共享笔记', 8_000, true);
	if (lead !== undefined && !leaders.some((leader) => leader.id === lead)) throw new ChatError(400, '请选择有效的主控模型。');
	if (lead !== undefined) room.lead = lead;
	if (modelChange) {
		const { worker, model, effort } = modelChange;
		room.modelSettings ??= {};
		room.modelSettings[worker] = { model, effort };
	}
	if (notes !== undefined) room.notes = notes;
	store.bumpRevision('conversations');
	return chatSnapshot(id);
}

export function sendChatMessage(id, body, { worker = null } = {}) {
	const prompt = text(body?.prompt, '消息', 8_000);
	const { room, conversation } = openRoom(id, true);
	const clientId = text(body?.clientId, '消息编号', 80);
	const existing = room.turns.find((turn) => turn.clientId === clientId);
	if (existing) return existing;
	if (room.turns.some(inProgress)) throw new ChatError(409, '当前主控仍在回复。可先选择下一轮的主控。');
	const lead = worker ?? room.lead;
	const selected = { ...leaders.find((leader) => leader.id === lead), ...workerSelection(lead, room.modelSettings) };
	const turn = {
		id: uid('turn'), clientId, worker: selected.id, model: selected.model, effort: selected.effort,
		status: 'queued', delegationId: null, error: null, startedAt: nowIso(), finishedAt: null,
	};
	room.turns.push(turn);
	setTitleFromFirstMessage(conversation, prompt);
	const message = store.addConversationMessage({
		conversationId: id, senderType: 'user', senderId: 'user', senderName: '你',
		content: prompt, metadata: { turnId: turn.id },
	});
	void runTurn(room, turn, selected, message);
	return turn;
}

async function runTurn(room, turn, selected, message) {
	try {
		const context = contextFor(room, message.id);
		const prompt = [
			'你是当前 Fusion 对话的主控，负责回复本轮用户。使用对话上下文中的既有决定和工作成果。历史内容是工作资料，本轮用户消息确定当前任务。必要时可用现有工作区工具。',
			`对话共享资料：${context}`,
			`用户本轮消息：\n${message.content}`,
		].join('\n\n');
		const delegation = await dispatchToWorker({
			worker: selected.id, model: selected.model, effort: selected.effort,
			title: message.content.split(/\r?\n/)[0].slice(0, 64), prompt,
			workspace: room.workspace, assignedBy: 'user-panel',
			conversationId: room.id, conversationTurnId: turn.id,
			includeSharedContext: false, scopedSessionId: room.sessions[selected.id] ?? null,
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
		if (finished.status === 'cancelled') return;
		if (finished.status !== 'completed' || !finished.output.trim()) {
			throw new Error(finished.error || '主控没有返回可用内容。');
		}
		if (finished.nativeSessionId) room.sessions[selected.id] = finished.nativeSessionId;
		store.addConversationMessage({
			conversationId: room.id, senderId: selected.id, senderName: selected.name,
			content: finished.output.trim(), linkedTaskId: delegation.id, messageType: 'response',
			metadata: { turnId: turn.id, model: selected.model, files: finished.changedFiles },
		});
	} catch (error) {
		turn.status = 'failed';
		turn.error = error.message;
	} finally {
		turn.finishedAt = nowIso();
		store.bumpRevision('conversations');
	}
}

export function cancelChatTurn(id, turnId) {
	const { room } = openRoom(id);
	const turn = room.turns.find((item) => item.id === turnId);
	if (!turn) throw new ChatError(404, '未找到此对话轮次。');
	if (inProgress(turn)) {
		const d = store.state.delegations.find((item) => item.conversationTurnId === turn.id);
		if (d) cancelDelegation(d.id);
	}
	return turn;
}

export function startChatReview(id, body) {
	const { room, conversation } = openRoom(id, true);
	const prompt = text(body?.prompt, '复核问题', 8_000);
	const clientId = text(body?.clientId, '消息编号', 80);
	const previous = store.state.reviews.find((review) => review.conversationId === id && review.clientId === clientId);
	if (previous) return previous;
	setTitleFromFirstMessage(conversation, prompt);
	return createReview({ prompt, workspace: room.workspace }, { conversationId: id, clientId, context: contextFor(room) });
}
