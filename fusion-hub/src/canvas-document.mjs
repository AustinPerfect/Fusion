import { nowIso, uid } from './state.mjs';

export const canvasWidth = 2400;
export const canvasHeight = 1600;
const maxObjects = 400;
const maxActions = maxObjects * 3;
const maxHistory = 24;
const idPattern = /^[\w-]{1,96}$/;
const kinds = new Set(['note', 'text', 'frame', 'rectangle', 'ellipse', 'diamond', 'path']);
const tones = new Set(['mint', 'sand', 'violet', 'blue', 'rose', 'slate']);
const layouts = new Set(['left', 'center', 'right', 'top', 'middle', 'bottom', 'spread-x', 'spread-y', 'grid']);
const bounds = (number, low, high) => Math.min(high, Math.max(low, number));

export class CanvasError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

export function identifier(value) {
	if (typeof value !== 'string' || !idPattern.test(value)) throw new CanvasError(400, '画布编号无效。');
	return value;
}

function number(value, low, high) {
	if (!Number.isFinite(value)) throw new CanvasError(400, '画布位置或尺寸无效。');
	return bounds(Math.round(value), low, high);
}

function choice(value, allowed) {
	if (!allowed.has(value)) throw new CanvasError(400, '画布样式或操作无效。');
	return value;
}

function textOf(value, limit) {
	if (typeof value !== 'string' || value.length > limit) throw new CanvasError(400, '画布文字长度或格式无效。');
	return value;
}

function boolean(value) {
	if (typeof value !== 'boolean') throw new CanvasError(400, '画布样式开关无效。');
	return value;
}

function pathPoints(value) {
	if (!Array.isArray(value) || value.length < 2 || value.length > 360) throw new CanvasError(400, '笔迹需要 2 至 360 个点。');
	return value.map((point) => {
		if (!Array.isArray(point) || point.length !== 2 || !point.every((axis) => Number.isFinite(axis) && axis >= 0 && axis <= 1)) {
			throw new CanvasError(400, '笔迹坐标需在 0 到 1 之间。');
		}
		return point.map((axis) => Math.round(axis * 10000) / 10000);
	});
}

const textAlignments = new Set(['left', 'center', 'right']);
const routes = new Set(['straight', 'elbow', 'curve']);
const heads = new Set(['end', 'both', 'none']);

function shapeData(value, old = {}) {
	const kind = choice(value.kind ?? old.kind ?? 'note', kinds);
	const width = number(value.width ?? old.width ?? 210, kind === 'path' ? 1 : 28, canvasWidth);
	const height = number(value.height ?? old.height ?? 118, kind === 'path' ? 1 : 24, canvasHeight);
	const group = Object.hasOwn(value, 'group') ? value.group : old.group;
	return {
		kind, width, height,
		text: textOf(value.text ?? old.text ?? '', 1600),
		tone: choice(value.tone ?? old.tone ?? 'mint', tones),
		x: number(value.x ?? old.x ?? 80, 0, canvasWidth - width),
		y: number(value.y ?? old.y ?? 80, 0, canvasHeight - height),
		fontSize: number(value.fontSize ?? old.fontSize ?? 15, 10, 84),
		align: choice(value.align ?? old.align ?? 'left', textAlignments),
		strokeWidth: number(value.strokeWidth ?? old.strokeWidth ?? (kind === 'path' ? 3 : 1), 1, 16),
		dashed: boolean(value.dashed ?? old.dashed ?? kind === 'frame'),
		fill: boolean(value.fill ?? old.fill ?? !['frame', 'text', 'path'].includes(kind)),
		locked: boolean(value.locked ?? old.locked ?? false),
		...(group == null ? {} : { group: identifier(group) }),
		...(kind === 'path' ? { points: value.points === undefined && old.points ? old.points : pathPoints(value.points) } : {}),
	};
}

function edgeData(value, old = {}) {
	return {
		label: textOf(value.label ?? old.label ?? '', 180),
		route: choice(value.route ?? old.route ?? 'straight', routes),
		head: choice(value.head ?? old.head ?? 'end', heads),
		tone: choice(value.tone ?? old.tone ?? 'slate', tones),
		dashed: boolean(value.dashed ?? old.dashed ?? false),
		strokeWidth: number(value.strokeWidth ?? old.strokeWidth ?? 2, 1, 16),
	};
}

export function canvasEvent(actor, action, object, label, pointer = 'main') {
	return {
		id: uid('canvas_event'), ...actor, action, at: nowIso(), pointer, objectId: object?.id,
		x: object && Math.round(object.x + object.width / 2),
		y: object && Math.round(object.y + object.height / 2),
		label: label || object?.text?.trim().split('\n')[0].slice(0, 90) || '画布对象',
	};
}

function arranged(items, mode) {
	const left = Math.min(...items.map((item) => item.x));
	const top = Math.min(...items.map((item) => item.y));
	const right = Math.max(...items.map((item) => item.x + item.width));
	const bottom = Math.max(...items.map((item) => item.y + item.height));
	switch (mode) {
		case 'left': return items.map((item) => [item, { x: left }]);
		case 'right': return items.map((item) => [item, { x: right - item.width }]);
		case 'center': return items.map((item) => [item, { x: (left + right - item.width) / 2 }]);
		case 'top': return items.map((item) => [item, { y: top }]);
		case 'bottom': return items.map((item) => [item, { y: bottom - item.height }]);
		case 'middle': return items.map((item) => [item, { y: (top + bottom - item.height) / 2 }]);
		case 'grid': {
			const w = Math.max(...items.map((item) => item.width)) + 32;
			const h = Math.max(...items.map((item) => item.height)) + 32;
			const cols = Math.max(1, Math.min(Math.ceil(Math.sqrt(items.length)), Math.floor((canvasWidth + 32) / w)));
			const startX = Math.max(0, Math.min(left, canvasWidth - cols * w + 32));
			const startY = Math.max(0, Math.min(top, canvasHeight - Math.ceil(items.length / cols) * h + 32));
			if (Math.ceil(items.length / cols) * h - 32 > canvasHeight) throw new CanvasError(400, '所选对象太大，无法放进当前画布网格。');
			return items.map((item, index) => [item, { x: startX + (index % cols) * w, y: startY + Math.floor(index / cols) * h }]);
		}
		default: {
			const horizontal = mode === 'spread-x';
			const axis = horizontal ? 'x' : 'y';
			const size = horizontal ? 'width' : 'height';
			const range = horizontal ? canvasWidth : canvasHeight;
			const sorted = [...items].sort((a, b) => a[axis] - b[axis]);
			const sum = sorted.reduce((value, item) => value + item[size], 0);
			if (sum > range) throw new CanvasError(400, '所选对象无法沿此方向排开。');
			const first = horizontal ? left : top;
			const last = horizontal ? right : bottom;
			const span = Math.min(range, Math.max(last - first, sum + (items.length - 1) * 12));
			const gap = (span - sum) / (items.length - 1);
			let current = Math.min(first, range - span);
			return sorted.map((item) => {
				const patch = { [axis]: current };
				current += item[size] + gap;
				return [item, patch];
			});
		}
	}
}

function delta(before, after) {
	const previous = new Map(before.map((row) => [row.id, row]));
	const changes = [];
	for (const row of after) {
		const old = previous.get(row.id);
		if (old !== row) changes.push({ id: row.id, before: old ?? null, after: row });
		previous.delete(row.id);
	}
	for (const old of previous.values()) changes.push({ id: old.id, before: old, after: null });
	const changedOrder = before.length !== after.length || before.some((row, index) => row.id !== after[index]?.id);
	return {
		changes,
		...(changedOrder && { beforeOrder: before.map((row) => row.id), afterOrder: after.map((row) => row.id) }),
	};
}

function migrateHistory(board) {
	if (board.undoStack) return;
	const old = board.lastUndo;
	board.undoStack = old?.revision === board.revision ? [{
		objects: delta(old.objects, board.objects), links: delta(old.links, board.links),
	}] : [];
	board.redoStack = [];
	board.lastUndo = null;
}

function restoreRows(current, change, side, version) {
	const rows = new Map(current.map((row) => [row.id, row]));
	for (const edit of change.changes) {
		if (edit[side]) rows.set(edit.id, { ...edit[side], version });
		else rows.delete(edit.id);
	}
	return (change[side + 'Order'] ?? [...rows.keys()]).map((id) => rows.get(id));
}

export function canvasHistory(board, revision, side, actor) {
	migrateHistory(board);
	const from = side === 'before' ? board.undoStack : board.redoStack;
	const to = side === 'before' ? board.redoStack : board.undoStack;
	if (revision !== board.revision || !from.length) throw new CanvasError(409, '画布已有更新，请查看当前状态后重试。');
	const entry = from.pop();
	const version = board.revision + 1;
	board.objects = restoreRows(board.objects, entry.objects, side, version);
	board.links = restoreRows(board.links, entry.links, side, version);
	to.push(entry);
	board.revision = version;
	board.events = [...board.events, canvasEvent(actor, side === 'before' ? 'undo' : 'redo', null, side === 'before' ? '撤销画布修改' : '重做画布修改')].slice(-240);
}

export function applyCanvasActions(board, actions, actor, { baseline, scope } = {}) {
	if (!Array.isArray(actions) || !actions.length || actions.length > maxActions) throw new CanvasError(400, '每次请提交 1 至 1200 项画布操作。');
	const objects = new Map(board.objects.map((item) => [item.id, item]));
	const links = new Map(board.links.map((item) => [item.id, item]));
	const aliases = new Map();
	const created = new Set();
	const events = [];
	const version = board.revision + 1;
	const resolve = (id) => aliases.get(id) ?? identifier(id);
	const assertScope = (id) => {
		if (scope && !scope.has(id) && !created.has(id)) throw new CanvasError(409, '模型操作超出了选区。');
	};
	const guarded = (rows, rawId, expected) => {
		const id = resolve(rawId);
		const item = rows.get(id);
		assertScope(id);
		if (!item) throw new CanvasError(409, '目标对象已不存在，请刷新画布后再试。');
		if (item.version !== version && item.version !== (baseline ? baseline.get(id) : expected)) {
			throw new CanvasError(409, '这项内容在操作期间已变更，请确认当前画布后重试。');
		}
		return item;
	};
	const reserve = (key, prefix) => {
		const id = baseline || key === undefined ? uid(prefix) : identifier(key);
		if (key !== undefined) {
			identifier(key);
			if (aliases.has(key) || (baseline && (objects.has(key) || links.has(key)))) throw new CanvasError(409, '画布编号已被使用。');
			aliases.set(key, id);
		}
		if (objects.has(id) || links.has(id)) throw new CanvasError(409, '画布编号已被使用。');
		created.add(id);
		return id;
	};
	const replace = (old, patch) => {
		const next = { id: old.id, ...shapeData(patch, old), version, actor: actor.name };
		objects.set(old.id, next);
		return next;
	};
	const rejectLocked = (item) => {
		if (item.locked) throw new CanvasError(409, '请先解锁选中的对象。');
	};
	for (const operation of actions) {
		if (!operation || typeof operation !== 'object') throw new CanvasError(400, '画布操作格式无效。');
		const kind = operation.op ?? (baseline ? operation.type : undefined);
		const pointer = operation.pointer == null ? 'main' : identifier(operation.pointer);
		const record = (action, item, label) => events.push(canvasEvent(actor, action, item, label, pointer));
		switch (kind) {
			case 'add': {
				const id = reserve(identifier(operation.id), 'object');
				const item = { id, ...shapeData(operation), version, actor: actor.name };
				objects.set(id, item);
				record(kind, item);
				break;
			}
			case 'update': {
				const previous = guarded(objects, operation.id, operation.version);
				const unlockOnly = operation.locked === false && Object.keys(operation).every((key) => ['op', 'type', 'id', 'version', 'locked', 'pointer'].includes(key));
				if (!unlockOnly) rejectLocked(previous);
				record(kind, replace(previous, operation));
				break;
			}
			case 'connect': {
				const from = objects.get(resolve(operation.from));
				const to = objects.get(resolve(operation.to));
				if (!from || !to || from.id === to.id) throw new CanvasError(400, '请选择两个不同的对象来连线。');
				assertScope(from.id);
				assertScope(to.id);
				if ([...links.values()].some((link) => link.from === from.id && link.to === to.id)) break;
				const id = reserve(operation.id, 'edge');
				links.set(id, { id, from: from.id, to: to.id, ...edgeData(operation), version, actor: actor.name });
				record(kind, to, '连接至 ' + (to.text.split('\n')[0].slice(0, 76) || '画布对象'));
				break;
			}
			case 'updateLink': {
				const link = guarded(links, operation.id, operation.version);
				links.set(link.id, { ...link, ...edgeData(operation, link), version, actor: actor.name });
				record(kind, objects.get(link.to), '修改连线');
				break;
			}
			case 'remove': {
				const id = resolve(operation.id);
				if (links.has(id)) {
					const link = guarded(links, id, operation.version);
					links.delete(id);
					record(kind, objects.get(link.to), '移除连线');
				} else {
					const item = guarded(objects, id, operation.version);
					rejectLocked(item);
					objects.delete(id);
					for (const [linkId, link] of links) if (link.from === id || link.to === id) links.delete(linkId);
					record(kind, item);
				}
				break;
			}
			case 'arrange':
			case 'order': {
				if (!Array.isArray(operation.items) || !operation.items.length || operation.items.length > maxObjects) {
					throw new CanvasError(400, '请选择要排版或调整层级的对象。');
				}
				const entries = new Map();
				for (const entry of operation.items) {
					const item = guarded(objects, typeof entry === 'string' ? entry : entry?.id, entry?.version);
					rejectLocked(item);
					entries.set(item.id, item);
				}
				const items = [...entries.values()];
				if (kind === 'order') {
					if (operation.mode !== 'front' && operation.mode !== 'back') throw new CanvasError(400, '画布层级操作无效。');
					const moved = [...objects.values()].filter((item) => entries.has(item.id));
					const rest = [...objects.values()].filter((item) => !entries.has(item.id));
					objects.clear();
					for (const item of operation.mode === 'front' ? [...rest, ...moved] : [...moved, ...rest]) {
						objects.set(item.id, entries.has(item.id) ? { ...item, version } : item);
					}
				} else {
					const mode = choice(operation.mode, layouts);
					if (items.length < 2) break;
					for (const [item, patch] of arranged(items, mode)) replace(item, patch);
				}
				record(kind, objects.get(items[0].id), (kind === 'order' ? '调整层级' : '排版') + ' · ' + items.length + ' 个对象');
				break;
			}
			default:
				throw new CanvasError(400, '当前画布不支持这项操作。');
		}
	}
	if (objects.size > maxObjects || links.size > maxObjects * 2) throw new CanvasError(400, '画布已达到对象或连线上限。');
	if (!events.length) return events;
	const nextObjects = [...objects.values()];
	const nextLinks = [...links.values()];
	migrateHistory(board);
	board.undoStack = [...board.undoStack, { objects: delta(board.objects, nextObjects), links: delta(board.links, nextLinks) }].slice(-maxHistory);
	board.redoStack = [];
	board.objects = nextObjects;
	board.links = nextLinks;
	board.events = [...board.events, ...events].slice(-240);
	board.revision = version;
	return events;
}
