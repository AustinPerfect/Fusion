import { CanvasError, canvasWidth, canvasHeight, identifier } from './canvas-document.mjs';

export const pointerLimit = 160;
const pointerTtl = 12_000;
const channels = new Map();
const intents = new Set(['idle', 'draw', 'select', 'move']);

function channelFor(id) {
	let channel = channels.get(id);
	if (!channel) {
		channel = { id, sources: new Map(), clients: new Set(), frame: null, prune: null };
		channels.set(id, channel);
	}
	return channel;
}

function cleanup(channel) {
	if (channel.clients.size || channel.sources.size) return;
	clearTimeout(channel.frame);
	clearTimeout(channel.prune);
	channels.delete(channel.id);
}

function payload(channel) {
	return { limit: pointerLimit, pointers: [...channel.sources.values()].flatMap((source) => source.points) };
}

function send(channel, client, body = JSON.stringify(payload(channel))) {
	if (!client.destroyed && !client.writableNeedDrain) client.write('event: pointers\ndata: ' + body + '\n\n');
}

function broadcast(channel) {
	if (channel.frame || !channel.clients.size) return;
	channel.frame = setTimeout(() => {
		channel.frame = null;
		const body = JSON.stringify(payload(channel));
		for (const client of channel.clients) send(channel, client, body);
	}, 30);
	channel.frame.unref();
}

function expire(channel) {
	clearTimeout(channel.prune);
	channel.prune = null;
	const now = Date.now();
	let earliest = Infinity;
	for (const [id, source] of channel.sources) {
		if (source.until <= now) {
			channel.sources.delete(id);
			broadcast(channel);
		} else {
			earliest = Math.min(earliest, source.until);
		}
	}
	if (earliest < Infinity) {
		channel.prune = setTimeout(() => expire(channel), earliest - now);
		channel.prune.unref();
	}
	cleanup(channel);
}

function pointData(owner, point, worker, seen) {
	const id = identifier(point?.id);
	if (seen.has(id) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
		throw new CanvasError(400, '指针编号重复或坐标无效。');
	}
	seen.add(id);
	const name = typeof point.name === 'string' ? point.name.trim().slice(0, 36) : '';
	return {
		id: owner + ':' + id, session: owner.slice(6), worker,
		name: name || '画布指针',
		x: Math.max(0, Math.min(canvasWidth, Math.round(point.x))),
		y: Math.max(0, Math.min(canvasHeight, Math.round(point.y))),
		intent: intents.has(point.intent) ? point.intent : 'idle',
		...(point.objectId == null ? {} : { objectId: identifier(point.objectId) }),
	};
}

function update(id, owner, points, worker, trim = false) {
	if (!Array.isArray(points) || (!trim && points.length > pointerLimit)) {
		throw new CanvasError(400, '单张画布最多支持 160 个并行指针。');
	}
	const seen = new Set();
	const validated = points.slice(0, pointerLimit).map((point) => pointData(owner, point, worker, seen));
	const channel = channels.get(id) ?? (validated.length ? channelFor(id) : undefined);
	if (!channel) return { limit: pointerLimit, count: 0 };
	const now = Date.now();
	let others = 0;
	for (const [key, source] of channel.sources) {
		if (source.until <= now) channel.sources.delete(key);
		else if (key !== owner) others += source.points.length;
	}
	const room = pointerLimit - others;
	if (points.length > room && !trim) throw new CanvasError(409, '此画布的并行指针已满。');
	const next = validated.slice(0, room);
	if (next.length) channel.sources.set(owner, { points: next, until: now + pointerTtl });
	else channel.sources.delete(owner);
	broadcast(channel);
	expire(channel);
	return { limit: pointerLimit, count: others + next.length };
}

export function postCanvasPointers(id, body) {
	return update(id, 'local:' + identifier(body?.session), body?.pointers, 'user');
}

export function setModelPointers(id, run, points) {
	return update(id, 'model:' + run.id, points, run.worker, true);
}

export function readCanvasPointers(id) {
	const channel = channels.get(id);
	if (!channel) return { limit: pointerLimit, pointers: [] };
	expire(channel);
	return payload(channel);
}

export function streamCanvasPointers(id, res) {
	const channel = channelFor(id);
	channel.clients.add(res);
	expire(channel);
	res.writeHead(200, {
		'Content-Type': 'text/event-stream; charset=utf-8',
		'Cache-Control': 'no-cache, no-transform',
		'X-Accel-Buffering': 'no',
	});
	res.flushHeaders();
	send(channel, res);
	const heartbeat = setInterval(() => {
		if (!res.destroyed && !res.writableNeedDrain) res.write(': fusion canvas\n\n');
	}, 20_000);
	heartbeat.unref();
	res.on('drain', () => send(channel, res));
	res.once('close', () => {
		clearInterval(heartbeat);
		channel.clients.delete(res);
		cleanup(channel);
	});
}
