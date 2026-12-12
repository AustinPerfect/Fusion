import { conversationId } from './history-identity.mjs';
import { store } from './state.mjs';
import { isToolItem, itemActivity, upsertActivity } from './activities.mjs';

const records = new Map();
const nativeRecords = new Map();
const nativeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pendingStatuses = new Set(['requested', 'running']);
const timeout = 6 * 60_000;
let timer;

export function signalCodexActivity(trace) {
	if (!trace) return;
	trace.updatedAt = Date.now();
	if (timer) return;
	timer = setTimeout(() => {
		timer = null;
		store.bumpRevision('conversations');
	}, 230);
	timer.unref();
}

function metadataObject(value) {
	if (typeof value === 'string') {
		try { return JSON.parse(value); }
		catch { return {}; }
	}
	return value && typeof value === 'object' ? value : {};
}

export function activityFromCodexRequest(headers, body, model) {
	const inBody = metadataObject(body?.client_metadata?.['x-codex-turn-metadata']);
	const inHeader = metadataObject(headers['x-codex-turn-metadata']);
	const meta = { ...inBody, ...inHeader };
	const threadId = [meta.thread_id, meta.session_id, headers['session-id'], headers.session_id]
		.find((value) => typeof value === 'string' && nativeId.test(value));
	if (!threadId) return null;
	const roomId = conversationId('codex', threadId);
	const now = Date.now();
	for (const [id, trace] of records) if (!trace.requests && now - trace.updatedAt > timeout) records.delete(id);
	let trace = records.get(roomId);
	const turnId = typeof meta.turn_id === 'string' && meta.turn_id.length < 100 ? meta.turn_id : null;
	if (!trace || (turnId && trace.turnId !== turnId)) {
		trace = { roomId, turnId, activities: [], inventory: [], requests: 0, updatedAt: now, model };
		records.set(roomId, trace);
	}
	trace.model = model;
	trace.requests++;
	signalCodexActivity(trace);
	return trace;
}

export function completeCodexActivity(trace) {
	if (!trace) return;
	trace.requests = Math.max(0, trace.requests - 1);
	signalCodexActivity(trace);
}

export function observeNativeCodexActivity(method, params) {
	const id = params.threadId;
	if (!nativeId.test(id ?? '')) return;
	const roomId = conversationId('codex', id);
	const turnId = params.turnId ?? params.turn?.id;
	if (method === 'turn/started' && turnId) {
		nativeRecords.set(roomId, { roomId, turnId, model: params.model || 'Codex', activities: [], requests: 1 });
		signalCodexActivity(nativeRecords.get(roomId));
		return;
	}
	const trace = nativeRecords.get(roomId);
	if (!trace || trace.turnId !== turnId) return;
	if (method === 'turn/completed') {
		nativeRecords.delete(roomId);
		signalCodexActivity(trace);
	} else if (['item/started', 'item/completed'].includes(method) && params.item?.id) {
		const type = params.item.type?.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase());
		const item = { ...params.item, type };
		if (isToolItem(item)) {
			upsertActivity(trace, item.id, itemActivity(item),
				method === 'item/started' ? 'running' : item.status ?? 'completed', new Date().toISOString());
			signalCodexActivity(trace);
		}
	}
}

export function clearNativeCodexActivities() {
	if (!nativeRecords.size) return;
	nativeRecords.clear();
	store.bumpRevision('conversations');
}

export function currentCodexActivities(conversationIds) {
	const output = [];
	for (const id of conversationIds) {
		const native = nativeRecords.get(id);
		if (native) {
			output.push({ id, model: native.model, activities: native.activities.slice(-12), generating: true });
			continue;
		}
		const trace = records.get(id);
		if (!trace || (!trace.requests && Date.now() - trace.updatedAt > timeout)) continue;
		const activities = trace.activities.filter((row) => pendingStatuses.has(row.status));
		if (!activities.length && !trace.requests) continue;
		output.push({ id, model: trace.model, activities: activities.slice(-12), generating: trace.requests > 0 });
	}
	return output;
}

export function currentNativeOrigin(roomId) {
	const trace = nativeRecords.get(roomId) ?? records.get(roomId);
	if (!trace || Date.now() - trace.updatedAt > timeout) return {};
	return { nativeTurnId: trace.turnId, model: trace.model };
}
