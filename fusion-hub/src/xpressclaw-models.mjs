import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpConnection } from './xpressclaw-acp.mjs';
import { manifestSource, runners } from './xpressclaw-runners.mjs';
import { store, nowIso } from './state.mjs';
import { rememberLinkedHistory } from './history-import.mjs';
import { describeActivity } from './activities.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const clients = new Map();
const connecting = new Set();
const capabilities = new Map();
const lastResponses = new Map();
const transientStatuses = new Set(['running', 'cancelling']);
const label = (value, max = 180) => typeof value === 'string' ? value.slice(0, max) : '';

function registry() { return store.state.xpressclawSessions ??= {}; }

function binFor(runner) {
	const variable = 'FUSION_ACP_' + runner.id.toUpperCase().replaceAll('-', '_') + '_BIN';
	const name = runner.command[0];
	const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
	const override = process.env[variable];
	const candidates = override ? [override] : dirs.filter(path.isAbsolute).map((dir) => path.join(dir, name));
	const binary = candidates.find((file) => {
		if (!path.isAbsolute(file)) return false;
		try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
	});
	return { binary, variable };
}

function sessionSummary(s) {
	const client = clients.get(s.id);
	const last = s.turns.at(-1);
	if (last && transientStatuses.has(last.status) && !client) {
		last.status = 'interrupted';
		last.error = '运行器连接已中断。请核对已有输出后再继续。';
		store.scheduleSave();
	}
	return { id: s.id, runner: s.runner, cwd: s.cwd, conversationId: s.conversationId, title: s.title,
		createdAt: s.createdAt, updatedAt: s.updatedAt, resumable: s.resumable, connected: !!client?.sessionId && !connecting.has(s.id), status: last?.status || 'idle' };
}
function detail(s) {
	return { ...sessionSummary(s), controls: s.controls, turns: s.turns, approvals: [...(clients.get(s.id)?.permissions || [])]
		.map(([id, req]) => ({ id, title: req.title, options: req.options })) };
}

function controls(fields) {
	const list = (Array.isArray(fields.configOptions) ? fields.configOptions : []).filter((item) =>
		item?.type === 'select' && ['model', 'thought_level'].includes(item.category));
	const result = list.map((item) => ({
		id: item.id, category: item.category, name: item.name, current: item.currentValue, api: 'config',
		options: (item.options || []).flatMap((opt) => opt.options || [opt]).filter((opt) => typeof opt.value === 'string')
			.map((opt) => ({ value: opt.value, name: opt.name || opt.value })),
	}));
	if (!list.some((option) => option.category === 'model') && Array.isArray(fields.models?.availableModels)) {
		result.unshift({ id: 'model', name: '模型', current: fields.models.currentModelId, api: 'model',
			options: fields.models.availableModels.map((m) => ({ value: m.modelId, name: m.name || m.modelId })) });
	}
	return result;
}

function update(s, client, params) {
	if (!params || params.sessionId !== s.nativeId || clients.get(s.id) !== client) return;
	const value = params.update;
	if (!value) return;
	if (value.sessionUpdate === 'config_option_update') { s.controls = controls(value); return; }
	const turn = s.turns.at(-1);
	if (!client.promptActive || !turn || !transientStatuses.has(turn.status)) return;
	if (value.sessionUpdate === 'agent_message_chunk' && value.content?.type === 'text') {
		const chunk = label(value.content.text, 128000);
		if (turn.output.length + chunk.length > 128000) turn.truncated = true;
		turn.output += chunk.slice(0, Math.max(0, 128000 - turn.output.length));
	} else if (['tool_call', 'tool_call_update'].includes(value.sessionUpdate) && typeof value.toolCallId === 'string') {
		let activity = turn.activities.find((row) => row.id === value.toolCallId);
		if (!activity) {
			if (turn.activities.length >= 120) return;
			activity = { id: value.toolCallId, title: '工具操作', status: 'pending' };
			turn.activities.push(activity);
		}
		if (value.title) activity.title = label(value.title, 380);
		if (value.status) activity.status = label(value.status);
		if (value.locations?.length) activity.files = value.locations.slice(0, 12).map((loc) => label(loc.path, 400));
	}
}

async function connect(s, fresh) {
	if (connecting.has(s.id)) throw fail('正在连接此运行器。', 409);
	let client = clients.get(s.id);
	if (client) return;
	if (!fresh && !s.resumable) throw fail('该运行器未声明跨连接恢复能力。可查看原记录或另开对话。', 409);
	const runner = runners.find((entry) => entry.id === s.runner);
	const { binary, variable } = binFor(runner);
	if (!binary) throw fail('请安装 ' + runner.command[0] + '，或设置 ' + variable + '。', 409);
	if (clients.size >= 12) throw fail('已打开 12 个运行器连接，请先断开一个空闲连接。', 409);
	connecting.add(s.id);
	try {
		client = new AcpConnection(binary, runner.command.slice(1), s.cwd, (msg) => update(s, client, msg), () => {
			if (clients.get(s.id) === client) clients.delete(s.id);
		});
		clients.set(s.id, client);
		const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'fusion', version: '1.0.0' } });
		if (init.protocolVersion !== 1) throw fail('运行器没有协商到 ACP v1。', 502);
		capabilities.set(s.runner, nowIso());
		const load = init.agentCapabilities?.loadSession === true;
		if (!fresh && !load) throw fail('当前适配器版本未声明历史会话加载能力。', 409);
		const result = await client.request(fresh ? 'session/new' : 'session/load', {
			cwd: s.cwd, mcpServers: [], ...(!fresh && { sessionId: s.nativeId }),
		});
		if (fresh && (typeof result.sessionId !== 'string' || !result.sessionId)) throw fail('适配器未返回原生会话编号。', 502);
		if (!fresh && result.sessionId && result.sessionId !== s.nativeId) throw fail('适配器返回了其他会话。', 409);
		if (fresh) s.nativeId = result.sessionId;
		if (s.conversationId) {
			const source = { codex: 'codex', claude: 'claude-code', antigravity: 'antigravity-cli' }[s.runner];
			rememberLinkedHistory(source, s.nativeId);
		}
		client.sessionId = s.nativeId;
		s.resumable = load;
		s.controls = controls(result);
		client.lastUse = Date.now();
	} catch (error) {
		client?.close();
		throw error;
	} finally { connecting.delete(s.id); }
}

function messageToChat(s, turn, isPrompt) {
	if (!s.conversationId || !store.state.conversations.some((c) => c.id === s.conversationId && !c.trashAt)) return;
	const name = runners.find((runner) => runner.id === s.runner).name;
	store.addConversationMessage({ conversationId: s.conversationId, senderType: isPrompt ? 'user' : 'agent',
		senderId: isPrompt ? 'user' : 'acp-' + s.runner, senderName: isPrompt ? '你' : name,
		content: isPrompt ? turn.prompt : turn.output || turn.error || '本轮已结束。',
		messageType: isPrompt ? 'message' : turn.status === 'failed' ? 'error' : 'response',
		metadata: { acpSession: s.id, acpTurn: turn.id, model: turn.model, ...(isPrompt ? {} : { recordedRun: acpRun(s, turn) }) } });
}

function acpRun(s, turn) {
	const name = runners.find((runner) => runner.id === s.runner)?.name || s.runner;
	const activities = turn.activities.map((item) => ({
		...describeActivity({ name: item.title, files: item.files }),
		id: item.id, at: item.at || turn.startedAt, updatedAt: item.at || turn.startedAt, status: item.status,
	}));
	return {
		id: turn.id, delegationId: null, worker: 'acp-' + s.runner, model: turn.model || name, title: name,
		status: turn.status, activity: turn.activities.at(-1)?.title || '正在生成回复', activities,
		files: [...new Set(turn.activities.flatMap((item) => item.files || []))], steps: [], toolCalls: activities.length,
	};
}

export function activeAcpRuns(conversationIds) {
	return Object.values(registry()).flatMap((session) => {
		const turn = session.turns.at(-1);
		return conversationIds.has(session.conversationId) && clients.has(session.id) && transientStatuses.has(turn?.status)
			? [acpRun(session, turn)] : [];
	});
}

async function finishTurn(s, client, turn) {
	try {
		const result = await client.request('session/prompt', { sessionId: s.nativeId, prompt: [{ type: 'text', text: turn.prompt }] }, 15 * 60_000);
		turn.stopReason = label(result.stopReason);
		turn.status = result.stopReason === 'cancelled' ? 'cancelled' : 'completed';
		if (turn.output.trim()) lastResponses.set(s.runner, nowIso());
	} catch (error) {
		turn.status = 'failed';
		turn.error = error.message;
	} finally {
		client.promptActive = false;
		client.clearPermissions();
		client.lastUse = Date.now();
		turn.finishedAt = nowIso();
		s.updatedAt = turn.finishedAt;
		messageToChat(s, turn, false);
		store.scheduleSave();
	}
}

function activeClient(s) {
	const client = clients.get(s.id);
	if (!client?.sessionId || connecting.has(s.id)) throw fail('请先连接这个原生会话。', 409);
	client.lastUse = Date.now();
	return client;
}

const reap = setInterval(() => {
	for (const [id, client] of clients) {
		if (!connecting.has(id) && !client.promptActive && !client.configuring && Date.now() - client.lastUse > 60 * 60_000) client.close();
	}
}, 60_000);
reap.unref();

export async function handleXpressClawRoutes(req, res, url, { sendJson, readJsonBody }) {
	const prefix = '/api/fusion/xpressclaw/';
	if (!url.pathname.startsWith(prefix)) return false;
	try {
		const route = url.pathname.slice(prefix.length);
		const method = req.method;
		let response;
		let status = 200;
		if (route === 'runners' && method === 'GET') {
			response = { source: manifestSource, cwd: store.state.workspace, runners: runners.map((runner) => {
				const { binary, variable } = binFor(runner);
				return { ...runner, installed: !!binary, variable, connectedAt: capabilities.get(runner.id), respondedAt: lastResponses.get(runner.id) };
			}) };
		} else if (route === 'sessions' && method === 'GET') {
			const room = url.searchParams.get('conversationId');
			response = { sessions: Object.values(registry()).filter((s) => !room || s.conversationId === room)
				.map(sessionSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
		} else if (route === 'sessions' && method === 'POST') {
			const body = await readJsonBody(req);
			if (!uuid.test(body.id || '') || !runners.some((r) => r.id === body.runner)) throw fail('请选择有效的运行器。');
			const cwd = label(body.cwd || store.state.workspace, 4000);
			if (!path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw fail('请输入有效的本机工作目录。');
			if (body.conversationId && !store.state.conversations.some((c) => c.id === body.conversationId && !c.trashAt)) throw fail('关联的 Fusion 对话不存在。', 404);
			const existing = registry()[body.id];
			if (existing) {
				if (existing.runner !== body.runner || existing.cwd !== cwd || existing.conversationId !== (body.conversationId || null)) throw fail('此操作编号已用于其他会话。', 409);
				response = detail(existing);
			} else {
				const s = { id: body.id, runner: body.runner, cwd, conversationId: body.conversationId || null, title: '', createdAt: nowIso(), updatedAt: nowIso(), turns: [], controls: [] };
				await connect(s, true);
				registry()[s.id] = s;
				store.scheduleSave();
				status = 201;
				response = detail(s);
			}
		} else {
			const match = /^sessions\/([a-f\d-]+)(?:\/(connect|disconnect|turns|cancel|permission|config))?$/.exec(route);
			if (!match || !uuid.test(match[1]) || !registry()[match[1]]) throw fail('原生会话不存在。', 404);
			const s = registry()[match[1]];
			const action = match[2];
			if (!action && method === 'GET') response = detail(s);
			else if (action && method === 'POST') {
				const body = await readJsonBody(req);
				if (action === 'connect') await connect(s, false);
				else if (action === 'turns' && uuid.test(body.id || '') && s.turns.some((t) => t.id === body.id)) {
					if (s.turns.find((t) => t.id === body.id).prompt !== body.prompt?.trim()) throw fail('发送编号已用于其他消息。', 409);
				} else {
					const client = activeClient(s);
					if (action === 'permission') client.answer(body.id, body.choice);
					else if (action === 'cancel') {
						const turn = s.turns.at(-1);
						if (!client.promptActive || body.turnId !== turn?.id) throw fail('这轮已经结束。', 409);
						client.clearPermissions();
						client.write({ method: 'session/cancel', params: { sessionId: s.nativeId } });
						turn.status = 'cancelling';
					} else {
						if (client.promptActive || client.configuring) throw fail('当前会话仍在执行操作。', 409);
						if (action === 'disconnect') client.close();
						if (action === 'config') {
							const item = s.controls.find((v) => v.id === body.configId);
							if (!item || !item.options.some((o) => o.value === body.value)) throw fail('请选择适配器提供的有效选项。');
							client.configuring = true;
							try {
								const result = await client.request(item.api === 'model' ? 'session/set_model' : 'session/set_config_option',
									{ sessionId: s.nativeId, ...(item.api === 'model' ? { modelId: body.value } : { configId: item.id, value: body.value }) });
								if (result.configOptions?.length) s.controls = controls(result);
								else { const choice = s.controls.find((v) => v.id === body.configId); if (choice) choice.current = body.value; }
								store.scheduleSave();
							} finally { client.configuring = false; }
						}
						if (action === 'turns') {
							const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
							if (!uuid.test(body.id || '') || !prompt || prompt.length > 16000) throw fail('消息应为 1 至 16000 个字符，且包含有效的发送编号。');
							const turn = { id: body.id, prompt, output: '', activities: [], startedAt: nowIso(), status: 'running',
								model: s.controls.find((item) => item.api === 'model' || item.category === 'model')?.current };
							s.turns.push(turn);
							s.title ||= prompt.split(/\r?\n/)[0].slice(0, 90);
							s.updatedAt = turn.startedAt;
							client.promptActive = true;
							messageToChat(s, turn, true);
							store.scheduleSave();
							void finishTurn(s, client, turn);
							status = 202;
						}
					}
				}
				response = detail(s);
			} else throw fail('此接口不支持该操作。', 405);
		}
		sendJson(res, status, response);
	} catch (error) { sendJson(res, error.status || 500, { error: error.message }); }
	return true;
}
