import {
	nativeRoom, continuationOwner, desktopMessages,
	antigravityContinuationOwner, antigravityDesktopMessages,
} from './conversation-work.mjs';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { conversationId, isBackgroundPrompt } from './history-identity.mjs';
import { fileURLToPath } from 'node:url';
import { nowIso, store } from './state.mjs';
import { canonicalConversation, conversationSources, linksForView, recordWorkOrigins } from './conversation-links.mjs';
import { stripMemoryCitation, visibleConversationMessage } from './conversation-content.mjs';

const workerFile = fileURLToPath(new URL('./history-sources.mjs', import.meta.url));
const sources = {
	codex: { label: 'Codex', lead: 'codex-worker' },
	'claude-code': { label: 'Claude Code', lead: 'codex-worker' },
	'antigravity-desktop': { label: 'Antigravity 桌面版', lead: 'antigravity' },
	'antigravity-cli': { label: 'Antigravity CLI', lead: 'antigravity' },
	doubao: { label: '豆包 CLI', lead: 'deepseek-v4-1-flash' },
};
let job = null;
let worker = null;
let mirrorJob = null;
const providerJobs = new Map();
const mirrorFailures = new Map();
const checkedContinuations = new Map();

function activeContinuationEntries(id) {
	const results = [];
	const room = store.state.chatRooms[id];
	const conversation = store.state.conversations.find((c) => c.id === id);
	const codexSession = room?.sessions?.['codex-worker'];
	if (codexSession) {
		const entry = checkedContinuations.get('codex:' + codexSession);
		if (entry && entry.owner === id && continuationOwner(store.state, codexSession) === id) results.push(entry);
	}
	const agySession = conversation?.antigravityDesktopSessionId || room?.sessions?.antigravity;
	if (agySession) {
		const entry = checkedContinuations.get('antigravity-desktop:' + agySession);
		if (entry && entry.owner === id && antigravityContinuationOwner(store.state, agySession) === id) results.push(entry);
	}
	return results;
}

function continuation(id) {
	const entries = activeContinuationEntries(id);
	if (!entries.length) return undefined;
	return entries.sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || '')).at(-1);
}

export function continuationMessages(id) {
	return activeContinuationEntries(id).flatMap((entry) => entry.messages ?? []);
}

// Show the active thread while retaining the original transcript and identity.
export function visibleHistory(entry) {
	const next = continuation(entry.id);
	if (!next) return entry;
	const updated_at = [entry.updated_at, next.updatedAt].filter(Boolean).sort().at(-1);
	if (!entry.imported) {
		return { ...entry, updated_at, last_message_at: updated_at };
	}
	return { ...entry, title: entry.title || next.title, updated_at, last_message_at: updated_at,
		imported: { ...entry.imported, archived: next.archived ?? entry.imported.archived, syncedAt: next.syncedAt,
			workspace: next.cwd || entry.imported.workspace, continuationId: next.threadId } };
}
const refreshing = new Map();
const refreshStatus = new Map();

export const isImportedChat = (id) => /^history-[a-f0-9]{32}$/.test(id);

function backgroundIds() {
	const ids = new Set(Object.keys(store.state.backgroundSessions));
	for (const run of store.state.delegations) {
		if (!run.nativeSessionId || run.syncToCodex) continue;
		if (run.workerId === 'codex-worker') {
			const cid = conversationId('codex', run.nativeSessionId);
			if (cid !== run.conversationId) ids.add(cid);
		}
		if (run.workerId === 'antigravity' && !run.syncToAntigravityDesktop) ids.add(conversationId('antigravity-cli', run.nativeSessionId));
		if (run.workerId === 'deepseek-v4-1-flash') ids.add(conversationId('doubao', run.nativeSessionId));
	}
	return ids;
}

export function isBackgroundConversation(entry, ids = store.state.backgroundSessions) {
	if (!entry.imported) return false;
	if (entry.imported.source === 'antigravity-desktop' && entry.imported.nativeThreadId
		&& antigravityContinuationOwner(store.state, entry.imported.nativeThreadId)) {
		return true;
	}
	const first = store.state.conversationMessages[entry.id]?.find((message) => message.metadata?.imported && message.sender_type === 'user');
	return (ids instanceof Set ? ids.has(entry.id) : Boolean(ids[entry.id]))
		|| isBackgroundPrompt(entry.title) || isBackgroundPrompt(first?.content);
}

export function rememberBackgroundSession(worker, nativeId) {
	const source = { 'codex-worker': 'codex', antigravity: 'antigravity-cli', 'deepseek-v4-1-flash': 'doubao' }[worker];
	rememberLinkedHistory(source, nativeId);
}

export function rememberLinkedHistory(source, nativeId) {
	if (!source || typeof nativeId !== 'string' || !nativeId) return;
	const id = conversationId(source, nativeId);
	if (store.state.backgroundSessions[id]) return;
	store.state.backgroundSessions[id] = true;
	store.bumpRevision('conversations');
}

function messageKey(role, body, attachments) {
	return createHash('sha256').update(JSON.stringify([role, body.trim(), attachments || 0])).digest('hex');
}

function mergeMessages(id, source, label, lead, delivered, preserveImported = false) {
	const matchKey = (role, text, attachments, at) =>
		messageKey(role, text, attachments) + (preserveImported ? '|' + (at || '') : '');
	const previous = store.state.conversationMessages[id] ?? [];
	const imported = new Map();
	let highest = 0;
	const local = [];
	for (const message of previous) {
		highest = Math.max(highest, message.id);
		if (!message.metadata?.imported) {
			local.push(message);
			continue;
		}
		const key = matchKey(message.sender_type, message.sender_type === 'user' ? message.content : visibleConversationMessage(message).content, message.metadata.attachments, message.created_at);
		const matches = imported.get(key) ?? [];
		matches.push(message);
		imported.set(key, matches);
	}
	const result = [];
	const matchedLocalIds = new Set();
	const codexTurns = new Set((store.state.chatRooms[id]?.turns ?? []).filter((turn) => turn.worker === 'codex-worker').map((turn) => turn.id));
	let localIndex = 0;
	for (const message of delivered) {
		const user = message.role === 'user';
		const sender_type = user ? 'user' : 'agent';
		const wrapped = user && source === 'codex' && id.startsWith('chat-') && isBackgroundPrompt(message.text);
		const content = user ? (wrapped ? message.text.split('\n\n用户本轮消息：\n').at(-1) : message.text) : stripMemoryCitation(message.text);
		const previousMessage = imported.get(matchKey(sender_type, content, message.attachments, message.at))?.shift();
		const created_at = message.at || previousMessage?.created_at || null;
		const dupLocal = source === 'codex' && !previousMessage && created_at
			? local.find((item) => !matchedLocalIds.has(item.id)
				&& codexTurns.has(item.metadata?.turnId)
				&& item.sender_type === sender_type && !item.metadata?.parentDelegationId && item.message_type !== 'activity'
				&& Math.abs(Date.parse(item.created_at) - Date.parse(created_at)) <= 120_000
				&& (!message.images?.length || !item.metadata.images?.length
					|| message.images.map((image) => image.id).join() === item.metadata.images.map((image) => image.id).join())
				&& visibleConversationMessage(item).content.trim() === content.trim())
			: null;
		if (dupLocal) {
			matchedLocalIds.add(dupLocal.id);
			const earlierIndex = result.indexOf(dupLocal);
			if (earlierIndex >= 0) result.splice(earlierIndex, 1);
		}
		while (local[localIndex] && created_at && local[localIndex].created_at < created_at) {
			const candidate = local[localIndex++];
			if (!matchedLocalIds.has(candidate.id)) result.push(candidate);
		}
		result.push({
			id: previousMessage?.id ?? dupLocal?.id ?? ++highest, conversation_id: id, sender_type,
			sender_id: user ? 'user' : source === 'codex' ? 'codex-orchestrator' : lead,
			sender_name: user ? '你' : label,
			content, message_type: user ? 'message' : 'response',
			linked_task_id: dupLocal?.linked_task_id ?? previousMessage?.linked_task_id ?? null, created_at,
			metadata: { ...(previousMessage?.metadata ?? {}), ...(dupLocal?.metadata ?? {}), imported: true, attachments: message.attachments,
				...((message.images ?? previousMessage?.metadata?.images)?.length ? { images: message.images ?? previousMessage.metadata.images } : {}),
				...(message.trace ? { codexTrace: message.trace } : {}),
				...(message.model ? { model: message.model } : {}),
				...(message.nativeTurnId ? { nativeTurnId: message.nativeTurnId } : {}) },
		});
	}
	for (const remaining of local.slice(localIndex)) {
		if (!matchedLocalIds.has(remaining.id)) result.push(remaining);
	}
	if (!preserveImported) return result;
	const deliveredIds = new Set(result.map((message) => message.id));
	return previous.filter((message) => !deliveredIds.has(message.id)).concat(result)
		.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '') || a.id - b.id);
}

function writeConversation(record) {
	if (record.source === 'antigravity-desktop' && antigravityContinuationOwner(store.state, record.id)) {
		return 'existing';
	}
	const defaultId = conversationId(record.source, record.id);
	const matchedLocal = record.source === 'codex'
		? nativeRoom(store.state, record.id)
		: store.state.conversations.find((entry) => entry.id === defaultId);
	const id = matchedLocal?.id ?? defaultId;
	const previous = matchedLocal;
	// A resumed CLI session can point at an existing imported conversation.
	// Never replace the original transcript with a different provider or thread.
	if (previous?.imported?.nativeThreadId && (previous.imported.source !== record.source
		|| previous.imported.nativeThreadId !== record.id)) return 'existing';
	if (previous && ((!record.signature && record.source !== 'codex')
		|| (previous.imported?.sourceVersion ?? 0) > (record.sourceVersion ?? 0))) return 'existing';
	if (previous?.imported?.signature && previous.imported.signature === record.signature
		&& previous.imported.historyStatus === record.historyStatus
		&& previous.imported.attachmentFormat === record.attachmentFormat) {
		if (record.historyStatus) previous.imported.checkedAt = nowIso();
		return 'existing';
	}
	const { label, lead } = sources[record.source];
	const created = record.createdAt || record.messages.find((message) => message.at)?.at || record.updatedAt || nowIso();
	const updated = [record.updatedAt, record.messages.findLast((message) => message.at)?.at, created].filter(Boolean).sort().at(-1);
	const messages = mergeMessages(id, record.source, label, lead, record.messages, Boolean(record.historyStatus));
	const lastLocal = messages.findLast((message) => !message.metadata?.imported);
	const lastActivity = lastLocal?.created_at > updated ? lastLocal.created_at : updated;
	const entry = previous ?? { id, project_id: 'fusion-main', icon: null, created_at: created, participants: [] };
	Object.assign(entry, {
		title: record.title, updated_at: lastActivity, last_message_at: lastActivity,
		imported: { source: record.source, label, archived: record.archived, sourceUpdatedAt: updated,
			syncedAt: nowIso(), signature: record.signature, sourceVersion: record.sourceVersion, workspace: record.cwd ?? null,
			...(record.historyStatus ? { historyStatus: record.historyStatus, checkedAt: nowIso() } : {}),
			...(record.attachmentFormat ? { attachmentFormat: record.attachmentFormat } : {}),
			nativeThreadId: record.id },
	});
	if (!previous) store.state.conversations.push(entry);
	store.state.conversationMessages[id] = messages;
	if (record.source === 'codex') {
		try { recordWorkOrigins(id, messages); }
		catch (error) { console.warn('[fusion-history] 任务关联暂时无法写入:', error.message); }
	}
	store.state.chatRooms[id] ??= {
		id, lead, workspace: record.cwd || store.state.workspace, notes: '', turns: [], sessions: {},
	};
	store.bumpRevision('conversations');
	return previous ? 'updated' : 'imported';
}

export function listHistory({ query = '', source = 'all', offset = 0 }) {
	const normalized = query.trim().slice(0, 200).toLocaleLowerCase();
	const hidden = backgroundIds();
	const config = linksForView();
	const results = store.state.conversations.map(visibleHistory)
		.filter((conversation) => {
			if (!conversation.imported || conversation.trashAt || isBackgroundConversation(conversation, hidden)) return false;
			if (canonicalConversation(conversation.id, config) !== conversation.id) return false;
			if (source !== 'all' && conversation.imported.source !== source) return false;
			return !normalized || conversation.title.toLocaleLowerCase().includes(normalized);
		})
		.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
	return {
		total: results.length, job, mirror: mirrorJob, mirrors: Object.fromEntries(providerJobs),
		conversations: results.slice(offset, offset + 40).map((entry) => ({
			id: entry.id, title: entry.title, updatedAt: entry.updated_at,
			source: entry.imported.source, label: entry.imported.label, archived: entry.imported.archived, syncedAt: entry.imported.syncedAt,
			historyStatus: entry.imported.historyStatus,
			messageCount: (store.state.conversationMessages[entry.id]?.length || 0) + continuationMessages(entry.id).length,
		})),
	};
}

function runImport(source, { live = false, target = null, fullScan = false, force = false } = {}) {
	const stats = {
		status: 'running', source, discovered: 0, imported: 0, updated: 0, existing: 0, empty: 0, unavailable: 0, deferred: 0, background: 0,
		sourceErrors: [], startedAt: nowIso(),
	};
	const nativeKey = (entry) => entry?.imported?.source === 'codex' && entry.imported.nativeThreadId
		? conversationId('codex', entry.imported.nativeThreadId) : entry?.id;
	const requestedSourceId = target ? nativeKey(store.state.conversations.find((entry) => entry.id === target)) ?? target : null;
	const known = Object.fromEntries(store.state.conversations.filter((entry) => entry.imported && (!target || entry.id === target))
		.map((entry) => [nativeKey(entry), {
			signature: force || (target && entry.imported.source === 'codex' && entry.imported.attachmentFormat !== 3) ? null : entry.imported.signature,
			updatedAt: entry.imported.sourceUpdatedAt || entry.updated_at,
			historyStatus: entry.imported.historyStatus, checkedAt: entry.imported.checkedAt,
		}]));
	if (live && !target) {
		for (const [id, failure] of mirrorFailures) {
			const age = Date.now() - failure.attemptedAt;
			if (age > 24 * 60 * 60_000) { mirrorFailures.delete(id); continue; }
			known[id] = {
				...known[id], attemptedAt: failure.attemptedAt,
				...(failure.retryAfter > Date.now() ? { signature: failure.signature } : {}),
			};
		}
	}
	const continuations = {};
	const antigravityContinuations = {};
	if (['codex','all'].includes(source)) {
		for (const entry of store.state.conversations) {
			if (target && target !== entry.id) continue;
			const session = store.state.chatRooms[entry.id]?.sessions?.['codex-worker'];
			if (session && !entry.trashAt && entry.imported?.nativeThreadId && entry.imported.nativeThreadId !== session) {
				if (continuationOwner(store.state, session) === entry.id) continuations[session] = force ? null : (checkedContinuations.get('codex:' + session)?.signature ?? null);
			}
		}
	}
	if (['antigravity', 'antigravity-desktop', 'all'].includes(source)) {
		for (const entry of store.state.conversations) {
			if (target && target !== entry.id) continue;
			const session = entry.antigravityDesktopSessionId || store.state.chatRooms[entry.id]?.sessions?.antigravity;
			if (session && !entry.trashAt && antigravityContinuationOwner(store.state, session) === entry.id) {
				antigravityContinuations[session] = force ? null : (checkedContinuations.get('antigravity-desktop:' + session)?.signature ?? null);
			}
		}
	}
	const child = fork(workerFile, [source], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
	let resolve;
	const done = new Promise((finish) => { resolve = finish; });
	child.on('message', (message) => {
		if (message.type === 'discovered') stats.discovered += message.count;
		else if (message.type === 'continuation') {
			const isAgy = message.source === 'antigravity-desktop';
			const owner = isAgy
				? antigravityContinuationOwner(store.state, message.id)
				: continuationOwner(store.state, message.id);
			if (owner) {
				try {
					const existing = store.state.conversationMessages[owner] ?? [];
					const messages = isAgy
						? antigravityDesktopMessages(message.id, message.items, existing, message.updatedAt)
						: desktopMessages(message.id, message.items, existing);
					if (!isAgy) {
						const receipts = message.items.flatMap(item => item.trace?.originWorkIds ?? []);
						if (receipts.length) recordWorkOrigins(owner, [{ metadata: { codexTrace: { originWorkIds: receipts } } }]);
					}
					const key = (isAgy ? 'antigravity-desktop:' : 'codex:') + message.id;
					const old = checkedContinuations.get(key);
					if (old && old.version > message.version) return;
					checkedContinuations.set(key, { owner, source: isAgy ? 'antigravity-desktop' : 'codex', messages, signature: message.signature,
						threadId: message.id, title: message.title, archived: message.archived, cwd: message.cwd,
						version: message.version, syncedAt: nowIso(), updatedAt: message.updatedAt });
					store.bumpRevision('conversations', 'projects');
				} catch (error) { console.warn('[fusion-history] 同步续聊记录失败', error.message); }
			}
		} else if (message.type === 'conversation') {
			const id = conversationId(message.source, message.id);
			mirrorFailures.delete(id);
			stats[writeConversation(message)] += 1;
		} else if (message.type === 'existing') stats.existing += 1;
		else if (message.type === 'deferred') stats.deferred += message.count;
		else if (message.type === 'background') {
			stats.background++;
			rememberLinkedHistory(message.source, message.id);
		} else if (message.type === 'skipped') {
			stats[message.unavailable ? 'unavailable' : 'empty'] += 1;
			if (live && !target && message.id && message.signature) {
				const attemptedAt = Date.now();
				const delay = message.unavailable ? 5 * 60_000 : 20 * 60_000;
				mirrorFailures.set(conversationId(message.source, message.id), {
					signature: message.signature, attemptedAt, retryAfter: attemptedAt + delay,
				});
			}
		} else if (message.type === 'source-error') stats.sourceErrors.push((sources[message.source]?.label || source));
	});
	const finish = (status) => {
		if (stats.status !== 'running') return;
		clearTimeout(timeout);
		if (stats.imported || stats.updated) {
			try { store.saveNow(); }
			catch { status = 'failed'; }
		}
		stats.status = status;
		stats.finishedAt = nowIso();
		resolve(stats);
	};
	const timeout = setTimeout(() => { child.kill(); finish('failed'); }, target ? 45_000 : live ? 180_000 : 1_200_000);
	child.once('error', () => finish('failed'));
	child.once('close', (code) => finish(code === 0 && !stats.sourceErrors.length ? 'completed' : 'failed'));
	child.send({ known, continuations, antigravityContinuations, background: [...backgroundIds()], live, target: requestedSourceId, fullScan, force }, (error) => {
		if (error) { child.kill(); finish('failed'); }
	});
	return { stats, done };
}

export function startHistoryImport(source) {
	if (worker) return job;
	worker = runImport(source);
	job = worker.stats;
	void worker.done.then(() => { worker = null; });
	return job;
}

export function startCodexMirror() {
	if (process.env.FUSION_CODEX_SYNC === 'off') return;
	const poll = async () => {
		const run = runImport('codex', { live: true });
		mirrorJob = run.stats;
		await run.done;
		setTimeout(poll, 12_000).unref();
	};
	setTimeout(poll, 1_500).unref();
}

export function startProviderMirrors() {
	if (process.env.FUSION_PROVIDER_SYNC === 'off') return;
	let nextDoubaoFullScan = 0;
	const pollAgyDesktop = async () => {
		if (!worker) {
			const run = runImport('antigravity-desktop', { live: true });
			providerJobs.set('antigravity-desktop', run.stats);
			await run.done;
		}
		setTimeout(pollAgyDesktop, 18_000).unref();
	};
	const poll = async () => {
		if (!worker) await Promise.all(['antigravity-cli', 'doubao', 'claude-code'].map(async (source) => {
			const fullScan = source === 'doubao' && Date.now() >= nextDoubaoFullScan;
			const run = runImport(source, { live: true, fullScan });
			providerJobs.set(source, run.stats);
			await run.done;
			if (fullScan && run.stats.status === 'completed' && !run.stats.deferred) nextDoubaoFullScan = Date.now() + 20 * 60_000;
		}));
		setTimeout(poll, 90_000).unref();
	};
	setTimeout(pollAgyDesktop, 2_000).unref();
	setTimeout(poll, 4_000).unref();
}

function importedMembers(id, config) {
	const canonical = canonicalConversation(id, config);
	return [...new Set([id, canonical, ...conversationSources(canonical, config)])]
		.map((member) => store.state.conversations.find((entry) => entry.id === member))
		.filter((entry) => {
			if (!entry || entry.trashAt) return false;
			if (entry.imported && Object.hasOwn(sources, entry.imported.source)) return true;
			const agySession = entry.antigravityDesktopSessionId || store.state.chatRooms[entry.id]?.sessions?.antigravity;
			return Boolean(agySession && antigravityContinuationOwner(store.state, agySession) === entry.id);
		});
}

function refreshImported(entry, force) {
	const id = entry.id;
	if (refreshing.has(id)) return refreshing.get(id);
	const previous = refreshStatus.get(id);
	if (!force && previous?.checkedAt && Date.now() - Date.parse(previous.checkedAt) < 12_000) return null;

	const agySession = entry.antigravityDesktopSessionId || store.state.chatRooms[id]?.sessions?.antigravity;
	const hasAgyCont = Boolean(agySession && antigravityContinuationOwner(store.state, agySession) === id);
	const targetSource = entry.imported?.source || (hasAgyCont ? 'antigravity-desktop' : null);
	if (!targetSource) return null;

	refreshStatus.set(id, { status: 'checking', checkedAt: previous?.checkedAt ?? null });
	const runs = [runImport(targetSource, { live: true, target: id, force })];
	if (hasAgyCont && targetSource !== 'antigravity-desktop' && targetSource !== 'antigravity') {
		runs.push(runImport('antigravity-desktop', { live: true, target: id, force }));
	}
	const completion = Promise.all(runs.map((r) => r.done)).then(([stats]) => {
		const session = store.state.chatRooms[id]?.sessions?.['codex-worker'];
		const needsCodexCont = session && continuationOwner(store.state, session) === id;
		const current = stats.status === 'completed' && (stats.discovered > 0 || hasAgyCont) && !stats.unavailable && !stats.empty
			&& (!needsCodexCont || Boolean(checkedContinuations.get('codex:' + session)));
		refreshStatus.delete(id);
		refreshStatus.set(id, { status: current ? 'current' : 'unavailable', checkedAt: nowIso() });
		if (refreshStatus.size > 512) {
			const evict = [...refreshStatus.keys()].find((key) => !refreshing.has(key));
			if (evict) refreshStatus.delete(evict);
		}
		refreshing.delete(id);
		store.bumpRevision('conversations');
	});
	refreshing.set(id, completion);
	return completion;
}

export function refreshConversationHistory(id, { force = false } = {}) {
	const checks = importedMembers(id, linksForView()).map((entry) => refreshImported(entry, force)).filter(Boolean);
	return checks.length ? Promise.all(checks) : null;
}

export function conversationHistoryStatus(id, config) {
	const progress = importedMembers(id, config).map((entry) => refreshStatus.get(entry.id)).filter(Boolean);
	if (!progress.length) return null;
	const status = progress.some((item) => item.status === 'checking') ? 'checking'
		: progress.some((item) => item.status === 'unavailable') ? 'unavailable' : 'current';
	return { status, checkedAt: progress.map((item) => item.checkedAt).filter(Boolean).sort().at(-1) || null };
}
