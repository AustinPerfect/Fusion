import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { store, uid } from './state.mjs';

const dir = process.env.FUSION_DATA_DIR || path.join(os.homedir(), '.fusion-hub');
const filename = path.join(dir, 'conversation-links.json');
const defaultConfig = { version: 1, enabled: true, sources: {}, work: {} };
const roomPattern = /^(?:conv-codex-main|chat-[a-f0-9-]{36}|history-[a-f0-9]{32})$/;
const workPattern = /^(?:dlg|review)_[a-z0-9]+_[a-f0-9]{6}$/;

export class ConversationLinkError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

export function readConversationLinks() {
	try {
		const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
		if (value.version !== 1 || typeof value.enabled !== 'boolean'
			|| !value.sources || !value.work || Array.isArray(value.sources) || Array.isArray(value.work)
			|| typeof value.sources !== 'object' || typeof value.work !== 'object') throw new Error('Invalid configuration');
		for (const [source, target] of Object.entries(value.sources)) {
			if (source === 'conv-codex-main' || source === target || !roomPattern.test(source) || !roomPattern.test(target)
				|| Object.hasOwn(value.sources, target)) throw new Error('Invalid source link');
		}
		for (const [id, origins] of Object.entries(value.work)) {
			if (!workPattern.test(id) || !Array.isArray(origins) || !origins.every((room) => roomPattern.test(room))) throw new Error('Invalid work link');
		}
		return value;
	} catch (error) {
		if (error.code === 'ENOENT') return structuredClone(defaultConfig);
		throw new ConversationLinkError(409, '会话关联配置无法读取，请检查 conversation-links.json。');
	}
}

export function initializeConversationLinks() {
	if (fs.existsSync(filename)) return;
	fs.writeFileSync(filename, JSON.stringify(defaultConfig, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}

export function linksForView() {
	try { return readConversationLinks(); }
	catch (error) {
		if (!(error instanceof ConversationLinkError)) throw error;
		return { ...defaultConfig, enabled: false };
	}
}

function save(config) {
	const temporary = path.join(dir, uid('conversation-links') + '.pending');
	fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
	fs.renameSync(temporary, filename);
	store.bumpRevision('conversations');
}

function activeConversation(id) {
	return store.state.conversations.find((entry) => entry.id === id && !entry.trashAt);
}

export function canonicalConversation(id, config) {
	const target = config.enabled && Object.hasOwn(config.sources, id) && config.sources[id];
	return id !== 'conv-codex-main' && target && target !== 'conv-codex-main' && activeConversation(target) ? target : id;
}

export function conversationSources(id, config) {
	if (!config.enabled) return [];
	return Object.entries(config.sources).filter(([source, target]) =>
		source !== 'conv-codex-main' && source !== id && target === id && activeConversation(source)).map(([source]) => source);
}

export function linkSettings(isBackground) {
	const config = readConversationLinks();
	const conversations = store.state.conversations
		.filter((entry) => entry.id !== 'conv-codex-main' && !entry.trashAt && !isBackground(entry))
		.map((entry) => ({
			id: entry.id, title: entry.title, source: entry.imported?.label || 'Fusion',
			updatedAt: entry.updated_at, attachedTo: config.sources[entry.id] || null,
		}))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	return { enabled: config.enabled, conversations };
}

export function updateConversationLinks(body, isBackground) {
	const config = readConversationLinks();
	if (typeof body?.enabled === 'boolean') {
		config.enabled = body.enabled;
	} else {
		const { sourceId, targetId } = body ?? {};
		const source = activeConversation(sourceId);
		if (!source || source.id === 'conv-codex-main' || isBackground(source)) {
			throw new ConversationLinkError(400, '请选择要合并的对话记录。');
		}
		if (targetId === null) {
			delete config.sources[sourceId];
		} else {
			const target = activeConversation(targetId);
			if (!target || targetId === 'conv-codex-main' || sourceId === targetId || isBackground(target)) {
				throw new ConversationLinkError(400, '请选择记录要显示在哪条对话里。');
			}
			if (config.sources[targetId] || Object.values(config.sources).includes(sourceId)) {
				throw new ConversationLinkError(409, '此操作会形成多层关联，请先解除已有的归组。');
			}
			config.sources[sourceId] = targetId;
		}
	}
	save(config);
	return linkSettings(isBackground);
}

export function recordWorkOrigins(conversationId, messages) {
	let config;
	try { config = readConversationLinks(); }
	catch (error) {
		if (error instanceof ConversationLinkError) return;
		throw error;
	}
	let changed = false;
	for (const message of messages) {
		for (const id of message.metadata?.codexTrace?.originWorkIds ?? []) {
			if (!workPattern.test(id) || !roomPattern.test(conversationId)) continue;
			const rooms = config.work[id] ?? [];
			if (!rooms.includes(conversationId)) {
				config.work[id] = [...rooms, conversationId];
				changed = true;
			}
		}
	}
	if (changed) save(config);
}

export function workConversation(work, config) {
	if (work.conversationId) return work.conversationId;
	const origins = config.work[work.id];
	return config.enabled && Array.isArray(origins) && origins.length === 1 && activeConversation(origins[0]) ? origins[0] : null;
}
