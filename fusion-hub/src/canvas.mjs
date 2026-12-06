import fs from 'node:fs';
import { canonicalConversation, linksForView } from './conversation-links.mjs';
import { stripMemoryCitation } from './conversation-content.mjs';
import { workerSelection } from './model-options.mjs';
import { nowIso, store, uid, WORKER_DEFINITIONS } from './state.mjs';
import { cancelDelegation, dispatchToWorker, waitForDelegation } from './workers.mjs';
import { applyCanvasActions, CanvasError, canvasHeight, canvasHistory, canvasWidth, identifier } from './canvas-document.mjs';
import { pointerLimit, postCanvasPointers, readCanvasPointers, setModelPointers, streamCanvasPointers } from './canvas-pointers.mjs';

export { CanvasError };

const workers = { 'codex-worker': 'Codex', antigravity: 'Antigravity', 'deepseek-v4-1-flash': 'DeepSeek' };
const active = (run) => ['queued', 'running'].includes(run?.status);

function roomCanvas(id, writable = false) {
	const canonicalId = canonicalConversation(id, linksForView());
	const conversation = store.state.conversations.find((entry) => entry.id === canonicalId);
	if (!conversation) throw new CanvasError(404, '请先打开一条已保存的对话。');
	if (writable && conversation.trashAt) throw new CanvasError(409, '请先恢复这条对话。');
	const data = store.state.canvases[canonicalId] ?? {
		id: canonicalId, revision: 0, objects: [], links: [], events: [], runs: [], sessions: {},
		undoStack: [], redoStack: [], recentEdits: [],
	};
	if (writable) store.state.canvases[canonicalId] = data;
	return data;
}

function publicCanvas(board) {
	const room = store.state.chatRooms[board.id];
	return {
		id: board.id, width: canvasWidth, height: canvasHeight, revision: board.revision,
		objects: board.objects, links: board.links, events: board.events, pointerLimit,
		canUndo: Boolean(board.undoStack?.length || board.lastUndo?.revision === board.revision),
		canRedo: Boolean(board.redoStack?.length),
		runs: board.runs.map(({ id, worker, model, effort, prompt, status, summary, error, delegationId }) => ({
			id, worker, model, effort, prompt, status, summary, error, delegationId,
		})),
		models: Object.entries(workers).map(([id, name]) => {
			const cli = WORKER_DEFINITIONS.find((entry) => entry.id === id)?.cli;
			return { id, name, available: Boolean(cli && fs.existsSync(cli)), ...workerSelection(id, room?.modelSettings) };
		}),
		lead: room?.lead ?? 'codex-worker',
	};
}

export function canvasSnapshot(id) {
	return publicCanvas(roomCanvas(id));
}

export function getCanvasPointers(id, response) {
	const canvas = roomCanvas(id);
	return response ? streamCanvasPointers(canvas.id, response) : readCanvasPointers(canvas.id);
}

export function updateCanvasPointers(id, body) {
	return postCanvasPointers(roomCanvas(id).id, body);
}

export function editCanvas(id, body) {
	const board = roomCanvas(id, true);
	const key = identifier(body?.clientId);
	if (board.recentEdits.includes(key)) return publicCanvas(board);
	const actor = { worker: 'user', name: '你' };
	if (body.undo === true || body.redo === true) {
		canvasHistory(board, body.revision, body.undo === true ? 'before' : 'after', actor);
	} else {
		applyCanvasActions(board, body?.actions, actor);
	}
	board.recentEdits = [...board.recentEdits, key].slice(-96);
	store.bumpRevision('conversations');
	store.saveNow();
	return publicCanvas(board);
}

function viewArea(view) {
	if (!view || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(view[key]))) return null;
	const x = Math.max(0, Math.min(canvasWidth - 1, Math.round(view.x)));
	const y = Math.max(0, Math.min(canvasHeight - 1, Math.round(view.y)));
	return {
		x, y,
		width: Math.min(canvasWidth - x, Math.max(1, Math.round(view.width))),
		height: Math.min(canvasHeight - y, Math.max(1, Math.round(view.height))),
	};
}

export function startCanvasRun(id, body) {
	const board = roomCanvas(id, true);
	const key = identifier(body?.clientId);
	if (board.runs.some((run) => run.clientId === key)) return publicCanvas(board);
	const { worker, prompt } = body;
	if (!Object.hasOwn(workers, worker) || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1800) {
		throw new CanvasError(400, '请选择模型并填写画布任务，最多 1800 字。');
	}
	if (board.runs.some((run) => run.worker === worker && active(run))) throw new CanvasError(409, '该模型仍在处理此画布。');
	const selected = new Set([...(Array.isArray(body.selection) ? body.selection.slice(0, 400).map(identifier) : [])]);
	const scope = body.scope === 'selection' ? selected : null;
	if (scope && (!scope.size || [...scope].some((id) => !board.objects.some((item) => item.id === id) && !board.links.some((item) => item.id === id)))) {
		throw new CanvasError(409, '所选对象已有变更，请重新选择。');
	}
	const selection = workerSelection(worker, store.state.chatRooms[board.id]?.modelSettings);
	const run = { id: uid('canvas_run'), clientId: key, worker, ...selection, prompt: prompt.trim(), status: 'queued', createdAt: nowIso() };
	board.runs = [run, ...board.runs].slice(0, 24);
	store.bumpRevision('conversations');
	void executeCanvasRun(board, run, { selected, scope, view: viewArea(body.view) });
	return publicCanvas(board);
}

function readDrawing(output) {
	const text = stripMemoryCitation(output).trim();
	const fence = String.fromCharCode(96).repeat(3);
	const payload = text.startsWith(fence) && text.endsWith(fence)
		? text.slice(fence.length, -fence.length).replace(/^json\b/i, '').trim()
		: text;
	try { return JSON.parse(payload); }
	catch { throw new CanvasError(422, '模型未返回可应用的画布操作，可调整要求后重试。'); }
}

function drawingContext(board, selected, scope, view) {
	const touched = new Set(selected);
	for (const link of board.links) {
		if (selected.has(link.id)) {
			touched.add(link.from);
			touched.add(link.to);
		}
	}
	const visible = (item) => view && item.x + item.width >= view.x && item.x <= view.x + view.width
		&& item.y + item.height >= view.y && item.y <= view.y + view.height;
	const score = (item) => touched.has(item.id) ? 2 : visible(item) ? 1 : 0;
	const objects = [...board.objects].sort((a, b) => score(b) - score(a)).map((item) => {
		const { id, kind, x, y, width, height, text, tone, locked, group } = item;
		return { id, kind, x, y, width, height, tone, locked, group, ...(text && { text: text.slice(0, touched.has(id) ? 120 : 48) }) };
	});
	const links = [...board.links].sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)))
		.map(({ id, from, to, label, route, head }) => ({ id, from, to, route, head, ...(label && { label: label.slice(0, 36) }) }));
	// Keep the serialized request within the worker CLIs' argument size.
	const withinBudget = (rows, bytes) => rows.filter((row) => {
		const size = Buffer.byteLength(JSON.stringify(row)) + 1;
		if (size > bytes) return false;
		bytes -= size;
		return true;
	});
	return {
		view, selected: [...selected], scope: scope ? 'selection' : 'canvas',
		objectCount: objects.length, linkCount: links.length, objects: withinBudget(objects, 48_000), links: withinBudget(links, 16_000),
	};
}

function drawingInstructions(board, run, selection) {
	return [
		'你在 Fusion 画布完成本轮任务。遵循用户与项目规则。只输出一个 JSON 对象。通过下列对象操作完成绘图，不使用工具、浏览器、其他窗口或系统指针。',
		'输出 {"summary":"简短中文说明","actions":[{"op":"add","id":"step-1","kind":"rectangle","text":"开始","x":80,"y":80,"width":180,"height":88,"tone":"mint"}]}。',
		'对象 kind 支持 note、text、frame、rectangle、ellipse、diamond、path。tone 支持 mint、sand、violet、blue、rose、slate。可设 fontSize、align（left/center/right）、strokeWidth、fill、dashed、group。path 额外要求 points，如 [[0,0],[0.4,0.9],[1,1]]，坐标在该对象宽高内归一化到 0–1。',
		'用 {"op":"update","id":"对象编号","text":"新文字"} 修改对象。用 {"op":"connect","id":"wire-1","from":"起点","to":"终点","label":"条件","route":"elbow","head":"end"} 连线。route 可为 straight/elbow/curve，head 可为 end/both/none。updateLink 可通过连线 id 更新样式与文字。',
		'用 {"op":"arrange","items":["编号1","编号2"],"mode":"left"} 排版。mode 支持 left/center/right/top/middle/bottom/spread-x/spread-y/grid。用 order 与 mode front/back 调层级。仅按用户明确要求用 remove 删除。已有锁定对象应跳过。',
		'本轮新对象和连线使用唯一短 ID，先 add 再 connect。操作可带 pointer，如 "layout"、"text"、"wires"，同一职责复用一个指针。最多 160 个画布内指针，不创建额外模型会话。',
		'画布坐标原点在左上，范围 2400×1600。优先把新增内容放在视口的空白区，保留现有内容。scope 为 selection 时，只编辑选中的已有对象，新增对象和新建对象间连线照常可用。',
		JSON.stringify(drawingContext(board, selection.selected, selection.scope, selection.view)),
		'用户本轮任务：' + run.prompt,
	].join('\n\n');
}

async function executeCanvasRun(board, run, selection) {
	const actor = { worker: run.worker, name: workers[run.worker], model: run.model, runId: run.id };
	const baseline = new Map([...board.objects, ...board.links].map((item) => [item.id, item.version]));
	const requestedWorkspace = store.state.chatRooms[board.id]?.workspace;
	const workspace = requestedWorkspace && fs.existsSync(requestedWorkspace) ? requestedWorkspace : store.state.workspace;
	const instructions = drawingInstructions(board, run, selection);
	const view = selection.view;
	const anchor = board.objects.find((item) => selection.selected.has(item.id));
	const planning = [{
		id: 'main', name: actor.name + ' · 构图', intent: 'select',
		x: anchor ? anchor.x + anchor.width / 2 : view ? view.x + view.width / 2 : 100,
		y: anchor ? anchor.y + anchor.height / 2 : view ? view.y + view.height / 2 : 100,
		...(anchor && { objectId: anchor.id }),
	}];
	setModelPointers(board.id, run, planning);
	const heartbeat = setInterval(() => { if (active(run)) setModelPointers(board.id, run, planning); }, 6000);
	heartbeat.unref();
	try {
		const session = board.sessions[run.worker];
		const delegation = await dispatchToWorker({
			worker: run.worker, model: run.model, effort: run.effort,
			prompt: instructions, title: '画布 · ' + run.prompt.split('\n')[0].slice(0, 54), workspace,
			assignedBy: 'user-panel', canvasOnly: true, includeSharedContext: false,
			conversationId: board.id, conversationTurnId: run.id,
			scopedSessionId: session?.model === run.model ? session.id : null,
		});
		run.delegationId = delegation.id;
		if (run.status === 'cancelled') { cancelDelegation(delegation.id); return; }
		run.status = 'running';
		store.bumpRevision('conversations');
		const result = await waitForDelegation(delegation.id);
		if (run.status === 'cancelled' || result?.status === 'cancelled') { run.status = 'cancelled'; return; }
		if (active(result)) { cancelDelegation(delegation.id); throw new Error('模型执行超时。'); }
		if (result?.status !== 'completed' || !result.output?.trim()) throw new Error(result?.error || '模型没有返回结果。');
		if (result.nativeSessionId) board.sessions[run.worker] = { model: run.model, id: result.nativeSessionId };
		const drawing = readDrawing(result.output);
		const applied = applyCanvasActions(board, drawing?.actions, actor, { baseline, scope: selection.scope });
		const tracks = new Map();
		for (const event of applied) {
			if (event.x == null || event.y == null) continue;
			tracks.set(event.pointer, {
				id: event.pointer, name: actor.name + ' · ' + event.label, x: event.x, y: event.y, objectId: event.objectId,
				intent: event.action === 'add' || event.action === 'connect' ? 'draw' : 'move',
			});
		}
		setModelPointers(board.id, run, [...tracks.values()]);
		run.status = 'completed';
		run.summary = typeof drawing.summary === 'string' && drawing.summary.trim() ? drawing.summary.trim().slice(0, 280) : '已应用画布操作。';
		if (applied.length) store.addConversationMessage({
			conversationId: board.id, senderId: run.worker, senderName: actor.name,
			content: run.summary, messageType: 'response', linkedTaskId: delegation.id,
			metadata: { canvasRunId: run.id, model: run.model, canvasChanges: applied.length },
		});
	} catch (error) {
		if (run.status !== 'cancelled') {
			run.status = 'failed';
			run.error = String(error.message || error).slice(0, 420);
		}
	} finally {
		clearInterval(heartbeat);
		if (run.status !== 'completed') setModelPointers(board.id, run, []);
		run.finishedAt = nowIso();
		store.bumpRevision('conversations');
	}
}

export function cancelCanvasRun(id, runId) {
	const board = roomCanvas(id, true);
	const run = board.runs.find((entry) => entry.id === runId);
	if (!run) throw new CanvasError(404, '未找到画布任务。');
	if (active(run)) {
		run.status = 'cancelled';
		setModelPointers(board.id, run, []);
		if (run.delegationId) cancelDelegation(run.delegationId);
		store.bumpRevision('conversations');
	}
	return publicCanvas(board);
}
