import http from 'node:http';
import { nativeReasoning } from './native-reasoning.mjs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildUpstreamUrl, decodeBodyBuffer, HOP_BY_HOP_HEADERS, readRawBody } from './codex-http.mjs';
import { catalogFromLegacyHub } from './codex-catalog.mjs';
import { createHash } from 'node:crypto';

const port = Number(process.env.FUSION_CODEX_GATEWAY_PORT || 8937);
const hub = 'http://127.0.0.1:' + Number(process.env.FUSION_PORT || 8935);

function reply(res, status, message) {
	if (res.destroyed) return;
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
	res.end(JSON.stringify(status === 200 ? { status: 'ok', service: 'fusion-codex-gateway', nativeReasoning: true } : { error: { message } }));
}

async function hubReady(signal) {
	try {
		const res = await fetch(hub + '/api/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(650)]) });
		const status = await res.json();
		return res.ok && status.status === 'ok' && status.git_hash === 'fusion';
	} catch {
		return false;
	}
}

async function relay(req, res, url) {
	const controller = new AbortController();
	const { signal } = controller;
	res.once('close', () => controller.abort());
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (!HOP_BY_HOP_HEADERS.has(name) && value != null) {
			headers.set(name, Array.isArray(value) ? value.join(', ') : value);
		}
	}
	headers.set('accept-encoding', 'identity');
	const method = req.method || 'GET';
	const catalog = method === 'GET' && /^\/codex-proxy\/(?:v1\/)?models$/.test(url.pathname);
	if (catalog) headers.delete('if-none-match');
	const body = ['GET', 'HEAD'].includes(method) ? undefined : await readRawBody(req);
	if (signal.aborted) return;
	const options = { method, headers, body, signal: catalog ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : signal, redirect: 'manual' };
	// Native GPT Ultra / Persistent never visit the Hub, even when it is up.
	// Keep the exact wire body (including compression) and relay agent traffic unchanged.
	let parsed;
	if (body?.length && headers.get('content-type')?.includes('application/json')) {
		try { parsed = JSON.parse(decodeBodyBuffer(body, headers.get('content-encoding')).toString('utf8')); }
		catch { /* Preserve the original body for the endpoint's own validation. */ }
	}
	const native = nativeReasoning(parsed?.model, parsed?.reasoning?.effort);
	let upstream;
	if (!native && await hubReady(signal)) {
		try {
			upstream = await fetch(hub + url.pathname + url.search, options);
		} catch (error) {
			// Only retry when TCP refused the connection before processing any request.
			if (error.cause?.code !== 'ECONNREFUSED') throw error;
		}
	}

	const direct = !upstream;
	if (direct) {
		if (signal.aborted) return;
		if (typeof parsed?.model === 'string' && parsed.model.startsWith('fusion-')) {
			return reply(res, 503, 'Fusion 协作暂不可用。选择普通 GPT 模型可继续使用。');
		}
		headers.delete('x-fusion-run');
		upstream = await fetch(buildUpstreamUrl(url.pathname, url.search), options);
	}
	if (catalog && !direct && upstream.ok) {
		const payload = JSON.stringify(catalogFromLegacyHub(await upstream.json()));
		res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-cache',
			'ETag': '"' + createHash('sha256').update(payload).digest('hex') + '"' });
		return res.end(payload);
	}
	const outgoing = {};
	for (const [name, value] of upstream.headers) {
		if (!HOP_BY_HOP_HEADERS.has(name) && name !== 'content-encoding') outgoing[name] = value;
	}
	res.writeHead(upstream.status, outgoing);
	if (!upstream.body || method === 'HEAD') return res.end();
	const heartbeat = direct && upstream.headers.get('content-type')?.includes('text/event-stream')
		? setInterval(() => {
			if (!res.destroyed && !res.writableNeedDrain) res.write(': keep-alive\n\n');
		}, 12000)
		: null;
	try {
		await pipeline(Readable.fromWeb(upstream.body), res);
	} finally {
		clearInterval(heartbeat);
	}
}

http.createServer(async (req, res) => {
	try {
		const url = new URL(req.url || '/', 'http://localhost');
		if (url.pathname === '/api/health') return reply(res, 200);
		if (!url.pathname.startsWith('/codex-proxy/')) return reply(res, 404, '接口不存在。');
		await relay(req, res, url);
	} catch (error) {
		if (res.destroyed) return;
		console.warn('[fusion-codex-gateway] 请求中断:', error.cause?.code || error.code || error.name);
		if (res.headersSent) res.destroy();
		else reply(res, 502, 'GPT 请求中断，请在当前对话重试。');
	}
}).listen(port, '127.0.0.1', () => {
	console.log('[fusion-codex-gateway] 正在监听 127.0.0.1:' + port);
});
