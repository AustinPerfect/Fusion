import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { conversationId } from './history-identity.mjs';

const source = 'claude-code';
const transcript = /^([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i;
const liveBatch = 8;

function date(value) {
	if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
	return new Date(value).toISOString();
}

function publicMessage(row) {
	if (row.isSidechain || row.isMeta || row.isCompactSummary) return null;
	if (!['user', 'assistant'].includes(row.type) || row.message?.role !== row.type) return null;
	const { content } = row.message;
	const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
	if (!Array.isArray(blocks)) return null;
	const parts = [];
	let attachments = 0;
	for (const block of blocks) {
		if (block?.type === 'text' && typeof block.text === 'string') {
			const text = row.type === 'user'
				? block.text.replace(/^\s*<(system-reminder|local-command-caveat|local-command-stdout|local-command-stderr)>[\s\S]*?(?:<\/\1>|$)\s*/, '')
				: block.text;
			if (text) parts.push(text);
		} else if (['image', 'document', 'audio'].includes(block?.type)) {
			attachments++;
		}
	}
	const text = parts.join('\n').trim();
	if (!text && !attachments) return null;
	return { role: row.type, text, at: date(row.timestamp), attachments };
}

export async function parseClaudeTranscript(lines) {
	const messages = [];
	const byUuid = new Map();
	let cwd, customTitle, aiTitle;
	for await (const line of lines) {
		if (!line.trim()) continue;
		let row;
		try { row = JSON.parse(line); } catch { continue; }
		if (!row || typeof row !== 'object' || row.isSidechain) continue;
		if (row.type === 'custom-title' && typeof row.customTitle === 'string') customTitle = row.customTitle.trim();
		if (row.type === 'ai-title' && typeof row.aiTitle === 'string') aiTitle = row.aiTitle.trim();
		const message = publicMessage(row);
		if (!message) continue;
		if (typeof row.cwd === 'string' && path.isAbsolute(row.cwd)) cwd = row.cwd;
		if (typeof row.uuid === 'string') {
			if (byUuid.has(row.uuid)) { messages[byUuid.get(row.uuid)] = message; continue; }
			byUuid.set(row.uuid, messages.length);
		}
		messages.push(message);
	}
	return { messages, cwd, title: customTitle || aiTitle };
}

async function readTranscript(file, snapshot) {
	if (!snapshot.size) return { messages: [] };
	// A writer can append a partial line while the worker is running. Read up to the measured offset.
	const input = createReadStream(file, { encoding: 'utf8', end: snapshot.size - 1 });
	const lines = createInterface({ input, crlfDelay: Infinity });
	try {
		const transcript = await parseClaudeTranscript(lines);
		const current = await stat(file);
		if (current.ino !== snapshot.ino || current.size < snapshot.size) throw new Error('Claude Code history changed during import');
		return transcript;
	} finally {
		lines.close();
		input.destroy();
	}
}

// Only project/<native UUID>.jsonl is a top-level conversation. Agent transcripts live below a session directory.
export async function importClaudeHistory({ known = {}, hidden = new Set(), live = false, target = null, publish, deliver,
	configDir = process.env.FUSION_HISTORY_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude') }) {
	const projects = path.join(configDir, 'projects');
	let folders;
	try { folders = await readdir(projects, { withFileTypes: true }); }
	catch (error) { if (error.code === 'ENOENT') return; throw error; }
	const records = new Map();
	let partial = false;
	for (const folder of folders) {
		if (!folder.isDirectory()) continue;
		const dir = path.join(projects, folder.name);
		let entries;
		try { entries = await readdir(dir, { withFileTypes: true }); }
		catch (error) { if (error.code !== 'ENOENT') partial = true; continue; }
		for (const entry of entries) {
			if (!entry.isFile()) continue;
			const match = transcript.exec(entry.name);
			if (!match) continue;
			const id = match[1].toLowerCase();
			const key = conversationId(source, id);
			if ((target && target !== key) || hidden.has(key)) continue;
			const file = path.join(dir, entry.name);
			let snapshot;
			try { snapshot = await stat(file); }
			catch (error) { if (error.code !== 'ENOENT') partial = true; continue; }
			const signature = [snapshot.ino, snapshot.size, snapshot.mtimeMs].join(':');
			const prior = records.get(id);
			if (!prior || snapshot.mtimeMs > prior.snapshot.mtimeMs) records.set(id, { id, file, key, snapshot, signature });
		}
	}
	if (partial) await publish({ type: 'source-error', source });
	await publish({ type: 'discovered', count: records.size });
	const pending = [];
	for (const record of records.values()) {
		if (record.signature === known[record.key]?.signature) await publish({ type: 'existing' });
		else pending.push(record);
	}
	pending.sort((a, b) => Number(Boolean(known[a.key])) - Number(Boolean(known[b.key])) || b.snapshot.mtimeMs - a.snapshot.mtimeMs);
	const batch = live && !target ? pending.slice(0, liveBatch) : pending;
	if (pending.length > batch.length) await publish({ type: 'deferred', count: pending.length - batch.length });
	for (const record of batch) {
		try {
			const { messages, title, cwd } = await readTranscript(record.file, record.snapshot);
			await deliver(source, {
				id: record.id, signature: record.signature, title, cwd, updated: record.snapshot.mtimeMs,
				createdAt: messages.find((item) => item.at)?.at ?? null, updatedAt: record.snapshot.mtime.toISOString(),
			}, messages, publish);
		} catch {
			await publish({ type: 'skipped', source, id: record.id, signature: record.signature, unavailable: true });
		}
	}
}
