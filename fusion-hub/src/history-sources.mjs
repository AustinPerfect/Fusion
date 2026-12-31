import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { describeActivity, isToolItem, itemActivity, safeText } from './activities.mjs';
import { cleanAntigravityUserText, dispatchReceipts } from './conversation-work.mjs';
import { conversationId, isBackgroundPrompt } from './history-identity.mjs';
import { codexLineageLines } from './codex-history-lineage.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createZstdDecompress } from 'node:zlib';
import { executables } from './executables.mjs';
import { importClaudeHistory } from './claude-history.mjs';
import { originalMessageImages, previewBase64Image } from './attachments.mjs';

const home = os.homedir();
const codexRoot = process.env.FUSION_HISTORY_CODEX_DIR || process.env.CODEX_HOME || path.join(home, '.codex');
const geminiRoot = process.env.FUSION_HISTORY_GEMINI_DIR || path.join(home, '.gemini');
const { codex: codexBinary, agy: agyBinary, doubao: doubaoBinary } = executables;
const runCli = promisify(execFile);
const rootSources = new Set(['vscode', 'cli', 'exec', 'appServer', 'mcp']);
const sessionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function readOnly(file) {
	return new DatabaseSync(file, { readOnly: true });
}

function timestamp(value) {
	if (typeof value === 'number') value = value * 1000;
	if (!value) return null;
	const date = new Date(value);
	return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function workspaceFor(value) {
	if (typeof value !== 'string') return null;
	try {
		const absolute = value.startsWith('file:') ? fileURLToPath(value) : value;
		return path.isAbsolute(absolute) && fs.statSync(absolute).isDirectory() ? absolute : null;
	} catch { return null; }
}

function rpc(binary, args, notify = () => {}) {
	const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'ignore'] });
	const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
	let id = 0;
	let stopped = false;
	let pending;
	const finish = (error, result) => {
		if (!pending) return;
		const call = pending;
		pending = undefined;
		clearTimeout(call.timer);
		if (error) call.reject(error);
		else call.resolve(result);
	};
	const write = (value) => child.stdin.write(JSON.stringify(value) + '\n', (error) => {
		if (error) finish(error);
	});
	child.stdin.on('error', (error) => finish(error));
	child.on('error', (error) => { stopped = true; finish(error); });
	child.on('exit', () => { stopped = true; finish(new Error('历史读取进程已退出。')); });
	lines.on('line', (line) => {
		let reply;
		try { reply = JSON.parse(line); } catch { return; }
		if (reply.method && reply.id !== undefined) {
			write({ jsonrpc: '2.0', id: reply.id, error: { code: -32601, message: 'Read-only history client' } });
		} else if (reply.method) {
			notify(reply);
		} else if (pending && reply.id === pending.id) {
			finish(reply.error ? new Error('来源程序无法读取此对话。') : null, reply.result);
		}
	});
	return {
		call(method, params, timeout = 45_000) {
			if (stopped) return Promise.reject(new Error('历史读取进程已退出。'));
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					stopped = true;
					finish(new Error('读取历史超时。'));
					child.kill();
				}, timeout);
				pending = { id: ++id, timer, resolve, reject };
				write({ jsonrpc: '2.0', id, method, params });
			});
		},
		notify(method) { write({ jsonrpc: '2.0', method }); },
		close() { child.kill(); },
	};
}

function userContent(content) {
	const texts = [];
	for (const block of content ?? []) {
		if (['text', 'input_text'].includes(block.type) && typeof block.text === 'string') {
			const value = block.text;
			if (/^\s*(?:# AGENTS\.md instructions\b|<(?:environment_context|user_instructions|subagent_notification|permissions instructions|app_context|turn_aborted)\b)/i.test(value)) {
				const after = value.split('</environment_context>').at(-1)?.trim();
				if (after && after !== value.trim() && value.includes('</environment_context>')) texts.push(after);
			} else texts.push(value);
		}
	}
	const { count, images } = originalMessageImages(content);
	return { text: texts.join('\n').trim(), attachments: count, images };
}

function append(items, role, text, at = null, attachments = 0, images = []) {
	if (typeof text !== 'string' || (!text.trim() && !attachments)) return null;
	const row = { role, text, at, attachments, ...(images.length ? { images } : {}) };
	items.push(row);
	return row;
}

function collectActivity(trace, item, at) {
	const payload = item.type === 'Extension' && item.data ? { ...item, ...item.data } : item;
	const rawKind = /^(?:SubAgentActivity|subAgentActivity|sub_agent_activity)$/.test(payload.type) ? 'sub_agent_activity' : payload.kind || payload.type;
	const type = rawKind === 'Extension' && payload.query ? 'web_search' : String(rawKind).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
	if (!isToolItem({ type }) || typeof item.id !== 'string') return;
	const parsedReads = Array.isArray(item.parsed_cmd) ? item.parsed_cmd.filter((entry) => entry.type === 'read').map((entry) => entry.path) : [];
	const changes = payload.changes;
	const files = Array.isArray(changes) ? changes.map((change) => change.path) : Object.keys(changes ?? {});
	const details = type === 'sub_agent_activity' ? itemActivity({ ...payload, type }) : describeActivity({
		name: payload.name || payload.tool, server: payload.server, type,
		args: payload.arguments ?? (payload.query ? { query: payload.query } : null), command: payload.command,
		files: [...files, ...parsedReads], action: payload.action,
	});
	if (parsedReads.length && !details.categories.includes('file_read')) details.categories.push('file_read');
	const status = ['failed', 'declined', 'error'].includes(String(payload.status ?? payload.kind).toLowerCase()) ? 'failed' : 'completed';
	trace.activities.set(item.id, { ...details, id: item.id, at, updatedAt: at, status });
	if (payload.pluginId) trace.plugins.add(safeText(payload.pluginId, 140));
	if (/fusion_(?:dispatch|dispatch_parallel|review|status)$/.test(payload.tool ?? '') && payload.result
		&& (!payload.server || ['fusion-hub','fusion_hub'].includes(payload.server))) {
		const proof = JSON.stringify(payload.result).slice(0, 24_000);
		for (const match of proof.matchAll(/\b(?:dlg|review)_[a-z0-9]+_[a-f0-9]{6}\b/g)) {
			const id = match[0];
			trace.workIds.add(id);
			if (/fusion_dispatch(?:_parallel)?$/.test(payload.tool) && id.startsWith('dlg_')
				&& (proof.includes('任务 ID: \`' + id + '\` | 模型:') || proof.includes('ID: \`' + id + '\`）') || proof.includes('ID: \`' + id + '\`)'))) trace.originWorkIds.add(id);
			if (payload.tool.endsWith('fusion_review') && payload.arguments?.action === 'start' && id.startsWith('review_')) trace.originWorkIds.add(id);
		}
	}
}

const newTrace = () => ({ calls: new Set(), activities: new Map(), plugins: new Set(), workIds: new Set(), originWorkIds: new Set() });

// Long native Ultra turns often exceed the ordinary activity window.
function recentActivities(activities) {
	const rows = [...activities.values()];
	const keep = new Set(rows.filter(a => a.nativeAgent).slice(-40));
	for (let i = rows.length - 1; i >= 0 && keep.size < 120; i--) keep.add(rows[i]);
	return rows.filter(row => keep.has(row));
}

function finishTrace(turn, trace) {
	for (const message of turn) {
		if (trace.model && message.role === 'assistant') message.model = trace.model;
		if (trace.turnId) message.nativeTurnId = trace.turnId;
	}
	const anchor = turn.findLast((item) => item.role === 'assistant') || turn[0];
	if (anchor && (trace.activities.size || trace.workIds.size)) {
		anchor.trace = {
			activities: recentActivities(trace.activities), count: trace.activities.size,
			plugins: [...trace.plugins].slice(0, 25), workIds: [...trace.workIds].slice(-16),
			originWorkIds: [...trace.originWorkIds],
		};
	}
}

function fromCodexTurns(turns) {
	const items = [];
	for (const turn of turns ?? []) {
		const messages = [];
		const trace = newTrace();
		trace.model = turn.model;
		trace.turnId = turn.id;
		for (const item of turn.items ?? []) {
			if (item.type === 'userMessage') {
				const { text, attachments, images } = userContent(item.content);
				append(messages, 'user', text, timestamp(turn.startedAt), attachments, images);
			} else if (item.type === 'agentMessage') {
				append(messages, 'assistant', item.text, timestamp(item.phase === 'final_answer' ? turn.completedAt : null));
			} else collectActivity(trace, item, timestamp(turn.completedAt));
		}
		finishTrace(messages, trace);
		for (const message of messages) items.push(message);
	}
	return items;
}

async function* rolloutLines(file) {
	const input = fs.createReadStream(file);
	const stream = file.endsWith('.zst') ? createZstdDecompress() : input;
	if (stream !== input) pipeline(input, stream, () => {});
	let tail = '';
	try {
		for await (const chunk of stream.setEncoding('utf8')) {
			const lines = (tail + chunk).split('\n');
			tail = lines.pop();
			for (const line of lines) yield line.replace(/\r$/, '');
		}
		if (tail) yield tail.replace(/\r$/, '');
	} finally {
		stream.destroy();
		if (stream !== input) input.destroy();
	}
}

export async function fromCodexRollout(lines, logicalId = null, ownOnly = false) {
	const turns = [];
	let turn = [];
	let trace = newTrace();
	let inherited = false;
	const finish = () => {
		if (inherited) trace.originWorkIds.clear();
		finishTrace(turn, trace);
		if (turn.length && (!ownOnly || !inherited)) turns.push(turn);
		turn = [];
		trace = newTrace();
	};
	for await (const line of lines) {
		if (!line.includes('"type":"response_item"') && !line.includes('"type":"event_msg"')
			&& !line.includes('"type": "response_item"') && !line.includes('"type": "event_msg"')
			&& !line.includes('"turn_context"')
			&& !(logicalId && line.includes('"session_meta"'))) continue;
		let record;
		try { record = JSON.parse(line); } catch { continue; }
		const item = record.payload;
		if (record.type === 'response_item') {
			for (const id of dispatchReceipts(trace.calls, item)) {
				trace.workIds.add(id);
				if (!inherited) trace.originWorkIds.add(id);
			}
		}
		if (record.type === 'session_meta') {
			finish();
			inherited = logicalId !== (item?.session_id || item?.id);
		} else if (record.type === 'turn_context') {
			if (typeof item?.model === 'string') trace.model = item.model;
			if (item?.turn_id) trace.turnId = item.turn_id;
		} else if (record.type === 'event_msg') {
			if (item?.type === 'task_started') {
				finish();
				trace.turnId = item.turn_id;
			} else if (item?.type === 'thread_rolled_back' && Number.isSafeInteger(item.num_turns) && item.num_turns > 0) {
				finish();
				turns.splice(Math.max(0, turns.length - item.num_turns));
			} else if (item?.type === 'item_completed' && item.item) collectActivity(trace, item.item, timestamp(record.timestamp));
		} else if (item?.type === 'message' && item.role === 'user') {
			const { text, attachments, images } = userContent(item.content);
			append(turn, 'user', text, timestamp(record.timestamp), attachments, images);
		} else if (item?.type === 'message' && item.role === 'assistant') {
			const text = (item.content ?? []).filter((block) => block.type === 'output_text').map((block) => block.text).join('\n');
			const { count, images } = originalMessageImages(item.content);
			append(turn, 'assistant', text, timestamp(record.timestamp), count, images);
		} else if (item?.type === 'image_generation_call' && typeof item.result === 'string') {
			const preview = previewBase64Image(item.result, 'image/png', 'codex-image.png');
			if (preview) append(turn, 'assistant', '', timestamp(record.timestamp), 1, [preview]);
		} else if (isToolItem(item) && typeof (item.call_id || item.id) === 'string') {
			const id = item.call_id || item.id;
			if (!trace.activities.has(id)) {
				trace.activities.set(id, { ...itemActivity(item), id, at: timestamp(record.timestamp), status: 'completed' });
			}
		}
	}
	finish();
	return turns.flat();
}

async function rolloutHeader(file) {
	for await (const line of rolloutLines(file)) {
		const header = JSON.parse(line);
		return header.type === 'session_meta' ? header.payload : null;
	}
	return null;
}

function codexFiles() {
	const byId = new Map();
	const byLogicalId = new Map();
	const byPath = new Map();
	for (const folder of ['sessions', 'archived_sessions']) {
		const dir = path.join(codexRoot, folder);
		if (!fs.existsSync(dir)) continue;
		for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
			const matched = /^rollout-.+-([a-f0-9-]{36})(?:_([a-f0-9-]{36}))?\.jsonl(?:\.zst)?$/i.exec(entry.name);
			if (!entry.isFile() || !matched || !sessionPattern.test(matched[1]) || (matched[2] && !sessionPattern.test(matched[2]))) continue;
			const [logicalId, segmentId = logicalId] = matched.slice(1);
			const file = path.join(entry.parentPath, entry.name);
			const original = file.replace(/\.zst$/, '');
			if (!byId.has(segmentId) || !file.endsWith('.zst')) byId.set(segmentId, file);
			if (!byPath.has(original) || !file.endsWith('.zst')) byPath.set(original, file);
			const existing = byLogicalId.get(logicalId);
			const existingName = existing && path.basename(existing).replace(/\.zst$/, '');
			const name = entry.name.replace(/\.zst$/, '');
			if (!existingName || name > existingName || (name === existingName && !file.endsWith('.zst'))) byLogicalId.set(logicalId, file);
		}
	}
	return { byId, byLogicalId, byPath };
}

async function openCodexReader() {
	if (process.env.FUSION_HISTORY_CODEX_DIR) return null;
	const reader = rpc(codexBinary, ['app-server']);
	try {
		await reader.call('initialize', { clientInfo: { name: 'fusion_history', version: '1.0.0' } }, 12_000);
		reader.notify('initialized');
		return reader;
	} catch {
		reader.close();
		return null;
	}
}

async function codexCandidates({ live, target, continuations }) {
	if (!fs.existsSync(codexRoot)) return { candidates: [], reader: null };
	const database = fs.readdirSync(codexRoot).filter((name) => /^state_\d+\.sqlite$/.test(name))
		.sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
	const { byId: files, byLogicalId, byPath } = codexFiles();
	const indexedPaths = new Set();
	const candidates = new Map();
	const indexed = new Set();
	if (database) {
		const db = readOnly(path.join(codexRoot, database));
		try {
			for (const row of db.prepare('SELECT id, source, cwd, title, created_at, updated_at, archived, rollout_path FROM threads ORDER BY updated_at DESC').iterate()) {
				indexed.add(row.id);
				indexedPaths.add(row.rollout_path?.replace(/\.zst$/, ''));
				if (rootSources.has(row.source) && sessionPattern.test(row.id)) {
					if (target && conversationId('codex', row.id) !== target && !(row.id in continuations)) continue;
					candidates.set(row.id, {
						sourceKind: row.source, catalogued: true,
						id: row.id, file: byPath.get(row.rollout_path?.replace(/\.zst$/, '')) || byLogicalId.get(row.id), title: row.title, cwd: row.cwd,
						createdAt: row.created_at, updatedAt: row.updated_at, archived: !!row.archived,
					});
				}
			}
		} finally { db.close(); }
	}
	const titles = new Map();
	const names = path.join(codexRoot, 'session_index.jsonl');
	if (fs.existsSync(names)) {
		for await (const line of rolloutLines(names)) {
			try {
				const item = JSON.parse(line);
				titles.set(item.id, item);
			} catch {}
		}
	}
	for (const [id, file] of byLogicalId) {
		if (indexed.has(id) || indexedPaths.has(file.replace(/\.zst$/, ''))) continue;
		if (target && conversationId('codex', id) !== target && !(id in continuations)) continue;
		try {
			const meta = await rolloutHeader(file);
			if (meta?.id !== id || !rootSources.has(meta.source)) continue;
			const info = titles.get(id);
			candidates.set(id, {
				id, file, sourceKind: meta.source, cwd: meta.cwd, title: info?.thread_name, createdAt: meta.timestamp, updatedAt: info?.updated_at,
				archived: file.startsWith(path.join(codexRoot, 'archived_sessions') + path.sep),
			});
		} catch {}
	}
	for (const record of candidates.values()) {
		const indexedTitle = titles.get(record.id)?.thread_name;
		if (indexedTitle?.trim() && (!(record.id in continuations) || !record.title)) record.title = indexedTitle;
	}
	// Codex's filtered list only exposes a subset of compressed history on this installation.
	// The local index fills those gaps; the App Server reconstructs visible turns when available.
	let reader = null;
	if (!live && (reader = await openCodexReader())) {
		try {
			for (const archived of [false, true]) {
				let cursor;
				do {
					const page = await reader.call('thread/list', { archived, limit: 100, cursor, sourceKinds: [...rootSources].filter((source) => source !== 'mcp'), modelProviders: [] });
					for (const t of page.data ?? []) {
						if (!sessionPattern.test(t.id)) continue;
						candidates.set(t.id, {
							id: t.id, catalogued: true, sourceKind: candidates.get(t.id)?.sourceKind, file: byPath.get(t.path?.replace(/\.zst$/, '')) || candidates.get(t.id)?.file || byLogicalId.get(t.id), title: t.name || candidates.get(t.id)?.title || t.preview, cwd: t.cwd,
							createdAt: t.createdAt, updatedAt: t.updatedAt, archived,
						});
					}
					cursor = page.nextCursor;
				} while (cursor);
			}
		} catch {
			reader.close();
			reader = null;
		}
	}
	return { candidates: [...candidates.values()], reader, files };
}

async function readCodex(record, getReader, files) {
	if (!record.file) {
		const reader = await getReader();
		if (!reader) throw new Error('原会话文件不可用。');
		return fromCodexTurns((await reader.call('thread/read', {
			threadId: record.id, includeTurns: true,
		}, 10_000)).thread?.turns);
	}
	const header = await rolloutHeader(record.file);
	if (!header?.history_base) return fromCodexRollout(rolloutLines(record.file));
	const lineage = await codexLineageLines(record.file, (id) => files.get(id));
	const local = await fromCodexRollout(lineage.lines, header.session_id || record.id);
	if (lineage.complete) return local;

	// Prefer a complete native view if it has more than the locally recoverable suffix.
	try {
		const reader = await getReader();
		const messages = [];
		const seen = new Set();
		let cursor;
		if (reader) do {
			const page = await reader.call('thread/turns/list', {
				threadId: record.id, sortDirection: 'asc', itemsView: 'full', limit: 10, cursor,
			}, 10_000);
			for (const message of fromCodexTurns(page.data)) messages.push(message);
			cursor = page.nextCursor;
			if (cursor && seen.has(cursor)) throw new Error('历史分页未前进。');
			seen.add(cursor);
		} while (cursor);
		if (messages.length > local.length && messages.some((message) => message.role === 'user')) {
			for (const message of messages) if (message.trace) message.trace.originWorkIds = [];
			return messages;
		}
	} catch {}
	record.historyStatus = 'partial';
	return local;
}

function agyDiskIndex(folder) {
	const dir = path.join(geminiRoot, folder);
	const dbFile = path.join(dir, 'conversation_summaries.db');
	const records = new Map();
	if (fs.existsSync(dbFile)) {
		const db = readOnly(dbFile);
		try {
			const rows = db.prepare('SELECT conversation_id, title, workspace_uris, last_modified_time, nesting_depth FROM conversation_summaries').all();
			for (const row of rows) {
				if (!sessionPattern.test(row.conversation_id)) continue;
				let cwd = null;
				try { cwd = JSON.parse(row.workspace_uris)?.map(workspaceFor).find(Boolean) ?? null; } catch {}
				records.set(row.conversation_id, { id: row.conversation_id, title: row.title, cwd, updatedAt: row.last_modified_time, child: row.nesting_depth > 0 });
			}
		} finally { db.close(); }
	}
	const conversations = path.join(dir, 'conversations');
	const files = fs.existsSync(conversations) ? [...new Set(fs.readdirSync(conversations)
		.filter((name) => /\.(?:db|pb)$/i.test(name) && sessionPattern.test(path.parse(name).name))
		.map((name) => path.parse(name).name))] : [];
	return { records, files };
}

function readAgyTranscript(folder, sessionId) {
	const logsDir = path.join(geminiRoot, folder, 'brain', sessionId, '.system_generated', 'logs');
	const fullFile = path.join(logsDir, 'transcript_full.jsonl');
	const compactFile = path.join(logsDir, 'transcript.jsonl');
	const logFile = fs.existsSync(fullFile) ? fullFile : fs.existsSync(compactFile) ? compactFile : null;
	if (!logFile) return null;
	try {
		const raw = fs.readFileSync(logFile, 'utf8');
		if (!raw.trim()) return null;
		const messages = [];
		for (const line of raw.split('\n')) {
			if (!line.trim()) continue;
			let item;
			try { item = JSON.parse(line); } catch { continue; }
			if (item.type === 'USER_INPUT') {
				const rawText = typeof item.content === 'string' ? item.content : '';
				const text = cleanAntigravityUserText(rawText);
				const attachments = Array.isArray(item.media) ? item.media.length : 0;
				if (text.trim() || attachments) {
					messages.push({ role: 'user', text, at: timestamp(item.created_at), attachments });
				}
			} else if (item.type === 'PLANNER_RESPONSE' && typeof item.content === 'string' && item.content.trim()) {
				const at = timestamp(item.created_at);
				const prev = messages.at(-1);
				if (prev?.role === 'assistant' && prev.at && at && Math.abs(Date.parse(at) - Date.parse(prev.at)) < 5000) {
					prev.text += '\n\n' + item.content.trim();
					prev.at = at;
					if (item.model) prev.model = item.model;
				} else {
					messages.push({ role: 'assistant', text: item.content.trim(), at, attachments: 0, ...(item.model ? { model: item.model } : {}) });
				}
			}
		}
		return messages.length ? messages : null;
	} catch {
		return null;
	}
}

async function importAgy(folder, publish, known, hidden, live, target, force = false, antigravityContinuations = {}) {
	const disk = agyDiskIndex(folder);
	if (!fs.existsSync(path.join(geminiRoot, folder))) return;
	const source = folder === 'antigravity' ? 'antigravity-desktop' : 'antigravity-cli';
	const contMap = folder === 'antigravity' ? antigravityContinuations : {};
	const versioned = (record) => {
		const stamp = Date.parse(timestamp(record.updatedAt) || '');
		const pbFile = path.join(geminiRoot, folder, 'conversations', record.id + '.pb');
		const dbFile = path.join(geminiRoot, folder, 'conversations', record.id + '.db');
		const logsDir = path.join(geminiRoot, folder, 'brain', record.id, '.system_generated', 'logs');
		const trStat = fs.statSync(path.join(logsDir, 'transcript_full.jsonl'), { throwIfNoEntry: false })
			|| fs.statSync(path.join(logsDir, 'transcript.jsonl'), { throwIfNoEntry: false });
		const stat = fs.statSync(pbFile, { throwIfNoEntry: false }) || fs.statSync(dbFile, { throwIfNoEntry: false });
		const latestMs = Math.max(Number.isFinite(stamp) ? stamp : 0, stat?.mtimeMs || 0, trStat?.mtimeMs || 0);
		const updatedAt = latestMs ? new Date(latestMs).toISOString() : undefined;
		const fingerprint = [record.title, record.cwd, updatedAt, stat?.size ?? 0, stat?.mtimeMs ?? 0, trStat?.size ?? 0, trStat?.mtimeMs ?? 0, 'agy-v3'];
		return { ...record, updatedAt,
			signature: createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex'),
			updated: latestMs,
		};
	};
	const pending = (record) => {
		if (record.id in contMap) {
			return force || contMap[record.id] !== versioned(record).signature;
		}
		const id = conversationId(source, record.id);
		if (force && target && id === target) return true;
		const previous = known[id];
		return !hidden.has(id) && previous?.signature !== versioned(record).signature
			&& (!live || !previous || previous.signature || Date.parse(previous.updatedAt || '') < versioned(record).updated);
	};
	const diskIds = [...new Set([...disk.files, ...disk.records.keys(), ...Object.keys(contMap)])]
		.filter((id) => !disk.records.get(id)?.child && (id in contMap || !target || conversationId(source, id) === target));
	if (live && (!target || diskIds.length) && !diskIds.some((id) => pending(disk.records.get(id) || { id }))) {
		await publish({ type: 'discovered', count: diskIds.length });
		if (target && diskIds.length) await publish({ type: 'existing' });
		return;
	}

	// Fast lock-free transcript.jsonl path first (works even while Antigravity Desktop holds the session open)
	const remainingForAcp = [];
	const candidates = new Map(diskIds.map((id) => [id, disk.records.get(id) || { id }]));
	let reads = 0;
	const recentlyAttempted = (record) => known[conversationId(source, record.id)]?.attemptedAt ?? 0;
	const orderedDisk = [...candidates.values()];
	if (live) orderedDisk.sort((a, b) => {
		const aCont = a.id in contMap ? 0 : 1;
		const bCont = b.id in contMap ? 0 : 1;
		return aCont - bCont || recentlyAttempted(a) - recentlyAttempted(b);
	});
	const handledDirectly = new Set();
	for (const record of orderedDisk) {
		if (!pending(record)) {
			handledDirectly.add(record.id);
			await publish({ type: 'existing' });
			continue;
		}
		const isCont = record.id in contMap;
		if (!isCont && live && reads >= 6) {
			handledDirectly.add(record.id);
			await publish({ type: 'deferred', count: 1 });
			continue;
		}
		const transcript = readAgyTranscript(folder, record.id);
		if (transcript) {
			reads++;
			handledDirectly.add(record.id);
			const revision = versioned(record);
			if (isCont) {
				await publish({
					type: 'continuation', source: 'antigravity-desktop', id: record.id, items: transcript,
					signature: revision.signature,
					title: isBackgroundPrompt(record.title) ? null : record.title?.trim().slice(0, 160),
					cwd: workspaceFor(record.cwd), archived: false, version: revision.updated,
					updatedAt: [timestamp(revision.updatedAt), transcript.findLast((r) => r.at)?.at].filter(Boolean).sort().at(-1),
				});
			} else {
				await deliver(source, revision, transcript, publish);
			}
		} else {
			remainingForAcp.push(record);
		}
	}

	if (!remainingForAcp.length && live && (!target || diskIds.length)) {
		await publish({ type: 'discovered', count: diskIds.length });
		return;
	}
	if (!fs.existsSync(agyBinary)) {
		await publish({ type: 'discovered', count: diskIds.length });
		return;
	}

	let replay = [];
	let loadingId = null;
	const reader = rpc(agyBinary, ['acp', '--disable-telemetry', '--app-data-dir', folder], (event) => {
		if (event.method !== 'session/update' || event.params?.sessionId !== loadingId) return;
		const update = event.params.update;
		const node = update?.content;
		const role = { user_message_chunk: 'user', agent_message_chunk: 'assistant' }[update?.sessionUpdate];
		if (!role) return;
		if (node?.type === 'text') append(replay, role, node.text);
		else if (['image', 'audio', 'resource', 'resource_link'].includes(node?.type)) append(replay, role, '', null, 1);
	});
	try {
		await reader.call('initialize', {
			protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'fusion_history', version: '1.0.0' },
		}, 15_000);
		let cursor;
		const seen = new Set();
		while (!live || (target && !candidates.size)) {
			const page = await reader.call('session/list', cursor ? { cursor } : {});
			for (const item of page.sessions ?? []) {
				if (!sessionPattern.test(item.sessionId) || disk.records.get(item.sessionId)?.child
					|| (!(item.sessionId in contMap) && target && conversationId(source, item.sessionId) !== target)) continue;
				candidates.set(item.sessionId, {
					id: item.sessionId, title: item.title || disk.records.get(item.sessionId)?.title,
					cwd: item.cwd || disk.records.get(item.sessionId)?.cwd,
					updatedAt: item.updatedAt || disk.records.get(item.sessionId)?.updatedAt,
				});
			}
			cursor = page.nextCursor;
			if (!cursor || seen.has(cursor)) break;
			seen.add(cursor);
		}
		await publish({ type: 'discovered', count: candidates.size });
		const ordered = [...candidates.values()].filter((r) => !handledDirectly.has(r.id));
		if (live) ordered.sort((a, b) => recentlyAttempted(a) - recentlyAttempted(b));
		for (const record of ordered) {
			if (!pending(record)) {
				await publish({ type: 'existing' });
				continue;
			}
			const isCont = record.id in contMap;
			if (!isCont && live && reads >= 6) { await publish({ type: 'deferred', count: 1 }); continue; }
			reads++;
			const revision = versioned(record);
			replay = [];
			loadingId = record.id;
			try {
				await reader.call('session/load', { sessionId: record.id, cwd: workspaceFor(record.cwd) || process.cwd(), mcpServers: [] });
				if (isCont) {
					await publish({
						type: 'continuation', source: 'antigravity-desktop', id: record.id, items: replay,
						signature: revision.signature,
						title: isBackgroundPrompt(record.title) ? null : record.title?.trim().slice(0, 160),
						cwd: workspaceFor(record.cwd), archived: false, version: revision.updated,
						updatedAt: timestamp(revision.updatedAt),
					});
				} else {
					await deliver(source, revision, replay, publish);
				}
				await reader.call('session/close', { sessionId: record.id }).catch(() => {});
			} catch { await publish({ type: 'skipped', source, id: record.id, signature: revision.signature, unavailable: true }); }
		}
	} finally { reader.close(); }
}

async function importDoubao(publish, known, hidden, live, fullScan, target) {
	if (!fs.existsSync(doubaoBinary)) return;
	const args = ['--list', ...(live && !fullScan && !target ? ['--limit', '50'] : ['--all']), '--json'];
	const response = JSON.parse((await runCli(doubaoBinary, args, { timeout: 35_000, maxBuffer: 16 * 1024 * 1024 })).stdout);
	const sessions = response.result?.sessions;
	if (response.is_error || !Array.isArray(sessions)) throw new Error('豆包会话目录不可用。');
	const selected = target ? sessions.filter((row) => typeof row.session_id === 'string' && conversationId('doubao', row.session_id) === target) : sessions;
	await publish({ type: 'discovered', count: selected.length });
	const candidates = [];
	for (const row of selected) {
		if (typeof row.session_id !== 'string' || !/^[\w-]{1,128}$/.test(row.session_id)) continue;
		const key = conversationId('doubao', row.session_id);
		const signature = createHash('sha256').update(JSON.stringify([row.title, row.updated_at])).digest('hex');
		if (hidden.has(key) || known[key]?.signature === signature || isBackgroundPrompt(row.title)) {
			await publish({ type: 'existing' });
			continue;
		}
		candidates.push({ id: row.session_id, title: row.title, updatedAt: row.updated_at,
			updated: Date.parse(timestamp(row.updated_at) || '') || 0, signature });
	}
	if (live) {
		const recentlyAttempted = (record) => known[conversationId('doubao', record.id)]?.attemptedAt ?? 0;
		candidates.sort((a, b) => recentlyAttempted(a) - recentlyAttempted(b));
	}
	const pending = live ? candidates.slice(0, 12) : candidates;
	if (candidates.length > pending.length) await publish({ type: 'deferred', count: candidates.length - pending.length });
	for (let i = 0; i < pending.length; i += 3) await Promise.all(pending.slice(i, i + 3).map(async (record) => {
		try {
			const turns = JSON.parse((await runCli(doubaoBinary, ['--export', record.id], { timeout: 25_000, maxBuffer: 24 * 1024 * 1024 })).stdout);
			if (!Array.isArray(turns)) throw new Error('invalid history');
			const messages = [];
			for (const turn of turns) {
				append(messages, 'user', turn.query);
				append(messages, 'assistant', turn.response);
			}
			await deliver('doubao', record, messages, publish);
		} catch { await publish({ type: 'skipped', source: 'doubao', id: record.id, signature: record.signature, unavailable: true }); }
	}));
}

async function deliver(source, record, messages, publish) {
	if (!messages.some((message) => message.role === 'user')) {
		if (source === 'codex' && record.catalogued && record.sourceKind !== 'exec') {
			record.historyStatus = 'index-only';
		} else {
			await publish({ type: 'skipped', source, id: record.id, signature: record.signature, unavailable: false });
			return;
		}
	}
	const fallbackTitle = messages.find((message) => message.role === 'user' && message.text.trim())?.text.trim().split(/\r?\n/)[0];
	if (isBackgroundPrompt(fallbackTitle)) {
		await publish({ type: 'background', source, id: record.id });
		return;
	}
	await publish({
		type: 'conversation', source, id: record.id, title: (record.title?.trim() || fallbackTitle || '未命名对话').slice(0, 160),
		cwd: workspaceFor(record.cwd), archived: !!record.archived,
		createdAt: timestamp(record.createdAt), updatedAt: timestamp(record.updatedAt),
		signature: record.signature, sourceVersion: record.updated, historyStatus: record.historyStatus, ...(source === 'codex' ? { attachmentFormat: 3 } : {}),
		messages,
	});
}

async function run(source, publish, options) {
	const { live, target, known, background, fullScan, force = false, continuations = {}, antigravityContinuations = {} } = options;
	const hidden = new Set(background);
	if (source === 'all' || source === 'codex') {
		try {
			const { candidates, reader: initialReader, files } = await codexCandidates({ live, target, continuations });
			let reader = initialReader;
			let triedReader = !live;
			const getReader = async () => {
				if (!triedReader) {
					triedReader = true;
					reader = await openCodexReader();
				}
				return reader;
			};
			try {
				await publish({ type: 'discovered', count: candidates.length });
				const records = candidates.map((record) => {
					const stat = record.file ? fs.statSync(record.file, { throwIfNoEntry: false }) : null;
					const updated = Math.max(Date.parse(timestamp(record.updatedAt) ?? '') || 0, stat?.mtimeMs || 0);
					const fingerprint = [record.title, record.archived, stat?.size, stat?.mtimeMs, record.updatedAt, 'native-activities-v2'];
					if (record.file && /_[a-f0-9-]{36}\.jsonl(?:\.zst)?$/i.test(record.file)) fingerprint.push(path.basename(record.file).replace(/\.zst$/, ''));
					const signature = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
					return { ...record, file: stat ? record.file : null, signature, updated };
				}).sort((a, b) => b.updated - a.updated);
				let reads = 0, deferred = 0;
				for (const record of records) {
					const id = conversationId('codex', record.id);
					// Historical continuations can have their own physical thread ID.
					// Keep the continuation separate. Never overlay its inherited transcript.
					if (record.id in continuations) {
						if (!record.file) {
							await publish({ type: 'skipped', source: 'codex', id: record.id, unavailable: true });
							continue;
						}
						if (continuations[record.id] !== record.signature) {
							try {
								const header = await rolloutHeader(record.file);
								if ((header?.session_id || header?.id) !== record.id) throw new Error('续聊编号不匹配');
								const lines = header.history_base
									? (await codexLineageLines(record.file, id => files.get(id))).lines
									: rolloutLines(record.file);
								const items = await fromCodexRollout(lines, record.id, true);
								await publish({ type: 'continuation', id: record.id, items, signature: record.signature,
									title: isBackgroundPrompt(record.title) ? null : record.title?.trim().slice(0, 160),
									cwd: workspaceFor(record.cwd), archived: !!record.archived, version: record.updated,
									updatedAt: [timestamp(record.updatedAt), items.findLast(row => row.at)?.at].filter(Boolean).sort().at(-1) });
							} catch {
								await publish({ type: 'skipped', source: 'codex', id: record.id, unavailable: true });
							}
						}
						continue;
					}
					if (hidden.has(id) || isBackgroundPrompt(record.title)) {
						if (!hidden.has(id)) await publish({ type: 'background', source: 'codex', id: record.id });
						continue;
					}
					if (live && !target && record.sourceKind === 'exec' && !record.file) continue;
					const previous = known[id];
					const unchanged = !force && record.signature === previous?.signature;
					const recentlyChecked = !previous?.historyStatus || Date.parse(previous.checkedAt || '') > Date.now() - 15 * 60_000;
					if ((unchanged && live && !target && recentlyChecked) || (unchanged && !previous?.historyStatus) || (live && !target && previous && !previous.signature
						&& record.updated < Date.now() - 48 * 60 * 60_000 && record.updated <= Date.parse(previous.updatedAt || '') + 60_000)) {
						await publish({ type: 'existing' });
						continue;
					}
					if (live && !target && reads >= 6) { deferred++; continue; }
					reads++;
					try { await deliver('codex', record, await readCodex(record, getReader, files), publish); }
					catch {
						if (record.catalogued && record.sourceKind !== 'exec') await deliver('codex', record, [], publish);
						else await publish({ type: 'skipped', source: 'codex', id: record.id, signature: record.signature, unavailable: true });
					}
				}
				if (deferred) await publish({ type: 'deferred', count: deferred });
			} finally { reader?.close(); }
		} catch { await publish({ type: 'source-error', source: 'codex' }); }
	}
	if (['all', 'antigravity', 'antigravity-desktop', 'antigravity-cli'].includes(source)) {
		const folders = source === 'antigravity-desktop' ? ['antigravity'] : source === 'antigravity-cli' ? ['antigravity-cli'] : ['antigravity', 'antigravity-cli'];
		for (const folder of folders) {
			try { await importAgy(folder, publish, known, hidden, live, target, force, antigravityContinuations); }
			catch { await publish({ type: 'source-error', source: folder === 'antigravity' ? 'antigravity-desktop' : folder }); }
		}
	}
	if (source === 'all' || source === 'claude-code') {
		try { await importClaudeHistory({ known, hidden, live, target, publish, deliver }); }
		catch { await publish({ type: 'source-error', source: 'claude-code' }); }
	}
	if (source === 'all' || source === 'doubao') {
		try { await importDoubao(publish, known, hidden, live, fullScan, target); }
		catch { await publish({ type: 'source-error', source: 'doubao' }); }
	}
}

if (process.send) process.once('message', async (options) => {
	const publish = (message) => new Promise((resolve, reject) => process.send(message, (error) => error ? reject(error) : resolve()));
	await run(process.argv[2], publish, options);
	process.disconnect();
});
