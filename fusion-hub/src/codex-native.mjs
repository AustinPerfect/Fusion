import { fusionToolConfig, leadInstructions } from './conversation-work.mjs';
import { invalidateUsage, quotaAdvice } from './usage.mjs';
import { nativeReasoning } from './native-reasoning.mjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createInterface } from 'node:readline';
import { appServerCodex } from './executables.mjs';
import { attachmentBodyLimit, attachmentFile, originalMessageImages, saveUploads } from './attachments.mjs';
import { clearNativeCodexActivities, observeNativeCodexActivity } from './live-codex.mjs';

const rpcMethods = new Set([
	'thread/start', 'thread/resume', 'thread/fork', 'thread/archive', 'thread/unarchive',
	'thread/name/set', 'thread/list', 'thread/read', 'thread/loaded/list', 'thread/turns/list', 'thread/items/list',
	'thread/compact/start', 'thread/goal/get', 'thread/goal/set', 'thread/goal/clear', 'review/start',
	'turn/start', 'turn/steer', 'turn/interrupt', 'model/list', 'modelProvider/list',
	'account/read', 'account/login/start', 'account/login/cancel', 'account/logout', 'account/rateLimits/read',
	'skills/list', 'mcpServerStatus/list', 'plugin/list', 'plugin/installed', 'app/list', 'app/installed',
]);
const decisionMethods = new Set([
	'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
	'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'applyPatchApproval', 'execCommandApproval',
]);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fault = (code, message, status = 400, data) => Object.assign(new Error(message), { code, status, data });
const disconnected = () => fault(-32002, 'Codex 原生连接已断开。请刷新对话确认执行状态。', 503);
const timedOut = () => fault(-32003, 'Codex 原生接口响应超时。请刷新对话确认执行状态。', 504);

function encode(value) {
	return JSON.stringify(value, (_key, item) => {
		if (item?.type === 'reasoning' && Array.isArray(item.content) && item.content.length) return { ...item, content: [] };
		if (item?.type === 'userMessage' && Array.isArray(item.content)) {
			const { count, images } = originalMessageImages(item.content);
			if (count) return { ...item, images, unavailableImages: count - images.length,
				content: item.content.filter((block) => block.type === 'text') };
		}
		return item;
	});
}

function validDecision({ method, params }, result) {
	if (!isObject(result)) return false;
	switch (method) {
	case 'item/commandExecution/requestApproval':
	case 'item/fileChange/requestApproval':
		return ['accept', 'acceptForSession', 'decline', 'cancel'].includes(result.decision);
	case 'item/permissions/requestApproval':
		return isObject(result.permissions) && [undefined, 'turn', 'session'].includes(result.scope)
			&& Object.entries(result.permissions).every(([key, value]) => value === null || isDeepStrictEqual(value, params.permissions?.[key]));
	case 'item/tool/requestUserInput': {
		const answers = result.answers;
		const questions = params.questions ?? [];
		return isObject(answers) && Object.keys(answers).length === questions.length
			&& questions.every(({ id }) => Object.hasOwn(answers, id) && Array.isArray(answers[id]?.answers)
				&& answers[id].answers.every((text) => typeof text === 'string'));
	}
	case 'mcpServer/elicitation/request':
		return ['accept', 'decline', 'cancel'].includes(result.action);
	case 'applyPatchApproval':
	case 'execCommandApproval':
		return ['approved', 'approved_for_session', 'abort'].includes(result.decision)
			|| (isObject(result.decision?.denied) && typeof result.decision.denied.rejection === 'string');
	default:
		return false;
	}
}

export function workbenchTurnPolicy(model, effort, advice = '') {
	if (nativeReasoning(model, effort)) return null;
	return advice ? leadInstructions + '\n本轮额度建议：' + advice : leadInstructions;
}

export async function syncWorkbenchTurnPolicy({ threads, request, threadId, model, effort, readAdvice = () => quotaAdvice(1100) }) {
	if (!threadId) return null;
	const prev = threads.get(threadId);
	const effectiveModel = model ?? prev?.model ?? null;
	const effectiveEffort = effort ?? prev?.effort ?? null;
	const isNative = nativeReasoning(effectiveModel, effectiveEffort);
	const advice = isNative ? '' : await readAdvice();
	const wantPolicy = workbenchTurnPolicy(effectiveModel, effectiveEffort, advice);
	const currentPolicy = prev?.appliedPolicy ?? null;
	if (wantPolicy === currentPolicy) {
		if (prev) threads.set(threadId, { ...prev, model: effectiveModel, effort: effectiveEffort });
		return currentPolicy;
	}
	if (wantPolicy === null && currentPolicy === null) return null;
	let modelProvider = prev?.modelProvider ?? null;
	let resolvedModel = effectiveModel;
	if (!modelProvider) {
		try {
			const read = await request('thread/read', { threadId, includeTurns: false }, 10_000);
			modelProvider = read?.thread?.modelProvider ?? null;
			resolvedModel = resolvedModel ?? read?.thread?.model ?? null;
		} catch {}
	}
	try {
		await request('thread/resume', {
			threadId,
			...(modelProvider ? { modelProvider } : {}),
			...(resolvedModel ? { model: resolvedModel } : {}),
			developerInstructions: wantPolicy ?? '',
			excludeTurns: true,
		}, 15_000);
		threads.set(threadId, { model: resolvedModel, effort: effectiveEffort, modelProvider, appliedPolicy: wantPolicy });
		return wantPolicy;
	} catch {
		return currentPolicy;
	}
}

class CodexConnection {
	status = 'idle';
	error = null;
	// Time-based epochs keep a cursor from a previous Hub process distinguishable after restart.
	cursor = Date.now() * 1024;
	byteCount = 0;
	journal = [];
	listeners = new Set();
	requests = new Map();
	pending = new Map();
	threads = new Map();
	nextId = 0;
	child = null;
	starting = null;
	initialAccount = true;

	state() {
		return {
			status: this.status, ...(this.error ? { error: this.error } : {}), cursor: this.cursor,
			pending: [...this.pending.values()].map(({ id, method, params }) => ({ id, method, params })),
		};
	}

	publish(method, params, requestId) {
		const seq = ++this.cursor;
		const json = encode({ seq, method, params, ...(requestId ? { requestId } : {}) });
		const frame = `id: ${seq}\nevent: codex\ndata: ${json}\n\n`;
		const bytes = Buffer.byteLength(frame);
		this.journal.push({ seq, frame, bytes });
		this.byteCount += bytes;
		while (this.journal.length > 1024 || this.byteCount > 4 * 1024 * 1024) {
			this.byteCount -= this.journal.shift().bytes;
		}
		for (const res of this.listeners) this.writeEvent(res, frame);
	}

	writeEvent(res, frame) {
		if (res.destroyed || res.writableEnded) return;
		if (res.writableLength > 4 * 1024 * 1024) return res.destroy();
		res.write(frame);
	}

	events(res, after) {
		res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
		res.write('retry: 1200\n: connected\n\n');
		this.listeners.add(res);
		if (after > this.cursor || after < (this.journal[0]?.seq ?? this.cursor + 1) - 1) {
			const json = JSON.stringify({ seq: this.cursor, method: 'fusion/resync', params: { reason: 'cursorExpired' } });
			this.writeEvent(res, `id: ${this.cursor}\nevent: codex\ndata: ${json}\n\n`);
		} else {
			for (const event of this.journal) if (event.seq > after) this.writeEvent(res, event.frame);
		}
		const heartbeat = setInterval(() => this.writeEvent(res, ': keep-alive\n\n'), 12_000);
		heartbeat.unref();
		res.on('close', () => { this.listeners.delete(res); clearInterval(heartbeat); });
	}

	write(child, message) {
		if (child !== this.child || !child?.stdin.writable) throw disconnected();
		child.stdin.write(JSON.stringify(message) + '\n', (error) => { if (error) this.stop(child, disconnected()); });
	}

	stop(child, error) {
		if (child !== this.child) return;
		this.child = null;
		this.status = 'error';
		this.error = error.message;
		for (const { reject, timer } of this.requests.values()) {
			clearTimeout(timer);
			reject(error);
		}
		this.requests.clear();
		this.pending.clear();
		this.threads.clear();
		clearNativeCodexActivities();
		invalidateUsage();
		child.kill();
		this.publish('fusion/connection', { status: this.status, error: this.error });
	}

	request(child, method, params, timeout = 60_000) {
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.requests.delete(id); reject(timedOut()); }, timeout);
			this.requests.set(id, { resolve, reject, timer });
			try { this.write(child, { id, method, params }); }
			catch (error) { clearTimeout(timer); this.requests.delete(id); reject(error); }
		});
	}

	async ready() {
		if (this.status === 'ready' && this.child) return this.child;
		if (this.starting) return this.starting;
		this.starting = this.connect();
		try { return await this.starting; }
		finally { this.starting = null; }
	}

	async connect() {
		this.status = 'starting';
		this.error = null;
		const child = spawn(appServerCodex, [...fusionToolConfig(), 'app-server', '--listen', 'stdio://'], {
			stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CODEX_THREAD_ID: '', FUSION_ORIGIN_RUN: '' },
		});
		this.child = child;
		this.initialAccount = true;
		const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
		lines.on('error', () => this.stop(child, disconnected()));
		lines.on('line', (line) => {
			if (child !== this.child) return;
			try { this.receive(child, JSON.parse(line)); }
			catch { this.stop(child, fault(-32002, '无法读取 Codex 原生协议消息。', 502)); }
		});
		child.on('error', (error) => this.stop(child, fault(-32002, `无法启动 Codex CLI（${error.code || '启动失败'}）。`, 503)));
		child.stdin.on('error', () => this.stop(child, disconnected()));
		child.stdout.on('error', () => this.stop(child, disconnected()));
		child.on('close', () => this.stop(child, disconnected()));
		try {
			await this.request(child, 'initialize', { clientInfo: { name: 'fusion_workbench', title: 'Fusion', version: '1.0' } }, 15_000);
			this.write(child, { method: 'initialized', params: {} });
			this.status = 'ready';
			this.publish('fusion/connection', { status: 'ready' });
			return child;
		} catch (error) {
			this.stop(child, error);
			throw error;
		}
	}

	receive(child, message) {
		if (!message.method) {
			const call = this.requests.get(message.id);
			if (!call) return;
			this.requests.delete(message.id);
			clearTimeout(call.timer);
			if (message.error) call.reject(fault(message.error.code, message.error.message, 400, message.error.data));
			else call.resolve(message.result);
			return;
		}
		const { method, params = {} } = message;
		if (message.id !== undefined) {
			if (!decisionMethods.has(method)) {
				this.write(child, { id: message.id, error: { code: -32601, message: 'This Fusion client does not implement this server request.' } });
				return;
			}
			const id = randomUUID();
			this.pending.set(id, { id, nativeId: message.id, method, params });
			this.publish(method, params, id);
			return;
		}
		// Legacy raw events duplicate the v2 typed notifications and can contain private model state.
		if (method.startsWith('codex/event/') || method === 'item/reasoning/textDelta') return;
		if (method === 'serverRequest/resolved') {
			const request = [...this.pending.values()].find((entry) => entry.nativeId === params.requestId);
			if (request) {
				this.pending.delete(request.id);
				this.publish(method, { ...params, requestId: request.id });
			}
			return;
		}
		if (method === 'account/updated' || method === 'account/rateLimits/updated') {
			// The app server announces its initial account just after initialize.
			// Keep the first in-flight read, but invalidate on later account changes.
			invalidateUsage({ initial: this.initialAccount && method === 'account/updated' });
			this.initialAccount = false;
		}
		observeNativeCodexActivity(method, params);
		this.publish(method, params);
	}

	async rpc(method, params) {
		if (method === 'account/login/start' || method === 'account/logout') this.initialAccount = false;
		if (!rpcMethods.has(method)) throw fault(-32601, 'Fusion 未开放这个 Codex 方法。', 404);
		if (!isObject(params)) throw fault(-32602, 'params 必须是对象。');
		if (method === 'account/login/start' && !['chatgpt', 'chatgptDeviceCode'].includes(params.type)) {
			throw fault(-32602, '请通过 ChatGPT 登录页面或设备码登录。');
		}
		const child = await this.ready();
		// Effort can change at turn/start. Sync orchestration instructions per turn
		// so non-native turns receive Fusion guidance while Ultra/persistent stay native.
		if (method === 'thread/list') params = { modelProviders: [], ...params };
		if (method === 'thread/resume' || method === 'thread/fork') {
			if (!params.threadId) throw fault(-32602, '请选择要继续的原生对话。');
			const { thread } = await this.request(child, 'thread/read', { threadId: params.threadId, includeTurns: false });
			if (!thread?.modelProvider || thread.id !== params.threadId) throw fault(-32004, '无法确认原对话的服务提供商。', 409);
			if (params.modelProvider != null && params.modelProvider !== thread.modelProvider) {
				throw fault(-32004, '所选服务提供商与原对话不一致。', 409);
			}
			// Only the original ID is authoritative. Historical path/history overrides can relink unrelated threads.
			if (params.path != null || params.history != null) throw fault(-32602, '请使用原生对话 ID 续接历史。');
			params = { ...params, ...(thread.model && params.model == null ? { model: thread.model } : {}), modelProvider: thread.modelProvider, excludeTurns: true };
		}
		if (method === 'turn/start' && params.threadId) {
			await syncWorkbenchTurnPolicy({
				threads: this.threads,
				request: (m, p, timeout) => this.request(child, m, p, timeout),
				threadId: params.threadId,
				model: params.model,
				effort: params.effort,
			});
		}
		const result = await this.request(child, method, params);
		if (method === 'thread/resume' && (result?.thread?.id !== params.threadId || result.modelProvider !== params.modelProvider)) {
			throw fault(-32004, 'Codex 返回的对话或提供商与原记录不一致，请重新打开对话。', 409);
		}
		if (['thread/start', 'thread/resume', 'thread/fork'].includes(method)) {
			const tid = result?.thread?.id || params.threadId;
			if (tid) {
				const prev = this.threads.get(tid);
				this.threads.set(tid, {
					model: result?.model ?? result?.thread?.model ?? params.model ?? prev?.model ?? null,
					effort: result?.reasoningEffort ?? prev?.effort ?? null,
					modelProvider: result?.modelProvider ?? result?.thread?.modelProvider ?? params.modelProvider ?? prev?.modelProvider ?? null,
					appliedPolicy: Object.hasOwn(params, 'developerInstructions') ? (params.developerInstructions || null) : (prev?.appliedPolicy ?? null),
				});
			}
		}
		return result;
	}

	respond({ id, result, error }) {
		const entry = this.pending.get(id);
		if (!entry) throw fault(-32004, '此请求已结束或原生连接已更换。', 409);
		const hasError = isObject(error) && Number.isInteger(error.code) && typeof error.message === 'string';
		if (hasError ? result !== undefined : error !== undefined || !validDecision(entry, result)) {
			throw fault(-32602, '应答格式与当前审批或提问不匹配。');
		}
		this.write(this.child, hasError ? { id: entry.nativeId, error: { code: error.code, message: error.message } } : { id: entry.nativeId, result });
		this.pending.delete(id);
		this.publish('serverRequest/resolved', { threadId: entry.params.threadId, requestId: id });
		return { id };
	}
}

const native = new CodexConnection();
export async function readCodexRateLimits() {
	const child = await native.ready();
	return native.request(child, 'account/rateLimits/read', {}, 9_500);
}
const prefix = '/api/fusion/codex/';
const routes = new Map([['state', 'GET'], ['events', 'GET'], ['rpc', 'POST'], ['respond', 'POST']]);

async function readJson(req) {
	let bytes = 0;
	const chunks = [];
	for await (const chunk of req) {
		bytes += chunk.length;
		if (bytes > attachmentBodyLimit) throw fault(-32602, '请求内容过大。', 413);
		chunks.push(chunk);
	}
	try {
		const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		if (isObject(value)) return value;
	} catch {}
	throw fault(-32700, '请求必须是 JSON 对象。');
}

function json(res, status, body) {
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
	res.end(encode(body));
}

export async function handleCodexNativeRoutes(req, res, url) {
	if (!url.pathname.startsWith(prefix)) return false;
	const route = url.pathname.slice(prefix.length);
	if (!routes.has(route)) return false;
	try {
		if (req.method !== routes.get(route)) throw fault(-32600, '不支持此 HTTP 方法。', 405);
		if (route === 'state') json(res, 200, native.state());
		else if (route === 'events') {
			const after = Number(req.headers['last-event-id'] || url.searchParams.get('after') || 0);
			if (!Number.isSafeInteger(after) || after < 0) throw fault(-32602, '无效的事件游标。');
			native.events(res, after);
		} else {
			const body = await readJson(req);
			let params = body.params ?? {};
			if (body.images !== undefined) {
				if (!['turn/start', 'turn/steer'].includes(body.method) || !Array.isArray(params.input)) {
					throw fault(-32602, '图片只能添加到 Codex 消息。');
				}
				params = { ...params, input: [...params.input, ...saveUploads(body.images)
					.map((image) => ({ type: 'localImage', path: attachmentFile(image.id) }))] };
			}
			const result = route === 'rpc' ? await native.rpc(body.method, params) : native.respond(body);
			json(res, 200, { result });
		}
	} catch (error) {
		if (!res.headersSent && !res.destroyed) {
			json(res, error.status || 500, { error: { code: Number.isInteger(error.code) ? error.code : -32603, message: error.message, data: error.data } });
		}
	}
	return true;
}
