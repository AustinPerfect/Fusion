import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { conversationId } from './history-identity.mjs';
import { workerSelection } from './model-options.mjs';
import { createReview } from './reviews.mjs';
import { nowIso, store } from './state.mjs';
import { dispatchToWorker } from './workers.mjs';

const starting = new Set();
const knownWorkers = new Set(['antigravity', 'deepseek-v4-1-flash', 'codex-worker']);
const threadPattern = /^[a-z\d][a-z\d-]{5,95}$/i;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const clipped = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function workspacePath(value) {
	if (typeof value !== 'string' || !path.isAbsolute(value)) throw bad('请先选择工作目录。');
	try {
		const canonical = fs.realpathSync(value);
		if (fs.statSync(canonical).isDirectory()) return canonical;
	} catch {}
	throw bad('此工作目录已不可用。');
}

function threadData(threadId, create = false) {
	if (typeof threadId !== 'string' || !threadPattern.test(threadId)) throw bad('请选择原生 Codex 对话。');
	const records = store.state.codexAssist ??= {};
	if (!Object.hasOwn(records, threadId) && create) {
		records[threadId] = { checkpoint: null, work: [] };
	}
	return Object.hasOwn(records, threadId) ? records[threadId] : { checkpoint: null, work: [] };
}

function view(data) {
	return {
		checkpoint: data.checkpoint,
		work: data.work.map((row) => {
			if (!row.id) {
				return row.status === 'starting' && !starting.has(row.clientId)
					? { ...row, status: 'interrupted', error: '服务重启时交接尚未确认，请从工作台重新发起。' }
					: row;
			}
			if (row.kind === 'review') {
				const review = store.state.reviews.find((entry) => entry.id === row.id);
				const round = review?.rounds.at(-1);
				return { ...row, status: round?.status || 'unavailable',
					output: clipped(round?.conclusion?.recommendation?.text || round?.synthesis?.output, 12000) };
			}
			const job = store.state.delegations.find((entry) => entry.id === row.id);
			return { ...row, model: job?.model, effort: job?.effort, status: job?.status || 'unavailable',
				output: clipped(job?.output, 12000), error: clipped(job?.error, 600) };
		}),
	};
}

function resolveImported(fusionId) {
	const entry = store.state.conversations.find((row) => row.id === fusionId && row.imported?.source === 'codex');
	if (!entry) throw bad('这条历史记录没有关联的 Codex 会话。', 404);
	if (threadPattern.test(entry.imported.nativeThreadId || '')) return entry.imported.nativeThreadId;
	// Older imports only saved a derived ID. The native database can recover its exact source.
	const codexHome = process.env.FUSION_HISTORY_CODEX_DIR || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
	let candidates = [];
	try { candidates = fs.readdirSync(codexHome).filter((name) => /^state(?:_\d+)?\.sqlite$/.test(name)).sort().reverse(); } catch {}
	for (const name of candidates) {
		let db;
		try {
			db = new DatabaseSync(path.join(codexHome, name), { readOnly: true });
			for (const { id } of db.prepare('SELECT id FROM threads').iterate()) {
				if (typeof id === 'string' && conversationId('codex', id) === fusionId) return id;
			}
		} catch {}
		finally { db?.close(); }
	}
	throw bad('找不到对应的 Codex 本机记录。请在工作台的原生历史中查找。', 404);
}

async function apply(body) {
	const { threadId, action } = body ?? {};
	const text = clipped(body?.text, 7000);
	if (!text) throw bad('请填写本次操作要用的内容。');
	const cwd = workspacePath(body?.cwd);
	if (action === 'share') {
		store.upsertSharedContext({
			key: 'codex-' + threadId, title: clipped(body.title, 80) || 'Codex 对话交接',
			value: text, author: 'user',
		});
		return;
	}
	const data = threadData(threadId, true);
	if (action === 'checkpoint') {
		data.checkpoint = { text, cwd, createdAt: nowIso(), command: clipped(body.command, 1000) };
		store.scheduleSave();
		return;
	}
	if (action !== 'handoff' && action !== 'review') throw bad('无法识别此工作流操作。');
	const clientId = clipped(body.clientId, 80);
	if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)) throw bad('缺少操作编号，请重试。');
	if (data.work.some((row) => row.clientId === clientId)) return;
	const worker = body.worker;
	if (action === 'handoff' && !knownWorkers.has(worker)) throw bad('请选择协作模型。');
	const title = clipped(body.title, 80) || (action === 'review' ? '原生对话交叉复核' : '原生对话协作交接');
	const parent = conversationId('codex', threadId);
	const linked = store.state.conversations.some((entry) => entry.id === parent) ? parent : undefined;
	const row = { clientId, kind: action, id: null, title, status: 'starting', createdAt: nowIso() };
	data.work = [row, ...data.work].slice(0, 12);
	starting.add(clientId);
	store.scheduleSave();
	try {
		if (action === 'review') {
			row.id = createReview({ title, prompt: text, workspace: cwd, trigger: 'manual' },
				{ conversationId: linked }).id;
		} else {
			const { model, effort } = workerSelection(worker, store.state.chatRooms[linked]?.modelSettings, true);
			row.id = (await dispatchToWorker({
				worker, title, workspace: cwd, model, effort,
				prompt: '请只读核对以下交接内容。给出具体建议、文件或命令依据，并指出仍需确认的问题。\n\n' + text,
				includeSharedContext: false, resumeSession: false, isolatedReview: true, conversationId: linked,
			})).id;
		}
	} catch (error) {
		row.status = 'failed';
		row.error = clipped(error.message, 600);
	} finally {
		starting.delete(clientId);
		store.scheduleSave();
	}
}

export async function handleCodexAssistRoutes(req, res, url, { sendJson, readJsonBody }) {
	const { pathname } = url;
	if (pathname !== '/api/fusion/codex/assist' && pathname !== '/api/fusion/codex/imported') return false;
	try {
		if (pathname.endsWith('/imported') && req.method === 'GET') {
			sendJson(res, 200, { threadId: resolveImported(url.searchParams.get('conversation')) });
			return true;
		}
		if (pathname.endsWith('/assist') && req.method === 'GET') {
			sendJson(res, 200, view(threadData(url.searchParams.get('threadId'))));
			return true;
		}
		if (pathname.endsWith('/assist') && req.method === 'POST') {
			const body = await readJsonBody(req);
			threadData(body?.threadId);
			await apply(body);
			sendJson(res, 200, view(threadData(body.threadId)));
			return true;
		}
		throw bad('此接口不支持该操作。', 405);
	} catch (error) {
		sendJson(res, error.status || 400, { error: error.message });
	}
	return true;
}
