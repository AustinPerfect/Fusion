import zlib from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';
import { activityTitle, isToolItem, itemActivity, mergeInventory, safeText, upsertActivity } from './activities.mjs';
import { nowIso, store } from './state.mjs';
import { FUSION_UPSTREAM_MODEL, FUSION_VIRTUAL_SLUG } from './codex-catalog.mjs';
import { activityFromCodexRequest, completeCodexActivity, signalCodexActivity } from './live-codex.mjs';

function decodeBodyBuffer(buf, contentEncoding) {
	if (!buf || buf.length === 0) return buf;
	const enc = String(contentEncoding || '').toLowerCase().trim();
	if (!enc || enc === 'identity') return buf;
	if (enc === 'zstd' && typeof zlib.zstdDecompressSync === 'function') return zlib.zstdDecompressSync(buf);
	if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
	if (enc === 'br') return zlib.brotliDecompressSync(buf);
	if (enc === 'deflate') return zlib.inflateSync(buf);
	return buf;
}

const NATIVE_CODEX_BASE = (process.env.CODEX_NATIVE_BASE_URL || 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, '');
const SSE_HEARTBEAT_MS = 12_000;
const UPSTREAM_IDLE_MS = 300_000;
const STREAM_TERMINALS = new Set(['response.completed', 'response.failed', 'response.incomplete', 'error', '[DONE]']);

const HOP_BY_HOP_HEADERS = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
	'host',
	'content-length',
]);

function readRawBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});
}

function buildUpstreamUrl(pathname, search) {
	// Strip /codex-proxy prefix and optional /v1 prefix (matching ChatGPT Codex backend)
	const subPath = pathname.replace(/^\/codex-proxy/, '').replace(/^\/v1(?=\/|$)/, '') || '/';
	return `${NATIVE_CODEX_BASE}${subPath}${search || ''}`;
}

function copyRequestHeaders(req) {
	const headers = {};
	for (const [k, v] of Object.entries(req.headers)) {
		const lower = k.toLowerCase();
		if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'x-fusion-run') continue;
		if (v === undefined) continue;
		headers[lower] = Array.isArray(v) ? v.join(', ') : v;
	}
	// Avoid upstream compressed SSE interfering with our read-only observer
	headers['accept-encoding'] = 'identity';
	return headers;
}

function summarizeInputPrompt(bodyJson) {
	try {
		const input = bodyJson?.input;
		if (!Array.isArray(input)) return '';
		for (let i = input.length - 1; i >= 0; i -= 1) {
			const item = input[i];
			if (item?.role === 'user') {
				if (typeof item.content === 'string') return item.content.trim().slice(0, 140);
				if (Array.isArray(item.content)) {
					const textPart = item.content.find((c) => typeof c?.text === 'string' && c.text.trim());
					if (textPart) return textPart.text.trim().slice(0, 140);
				}
			}
		}
	} catch {}
	return '';
}

function createSseObserver({ originalModel, effectiveModel, isFusionVirtual, promptSummary, requestBody, workerRun, nativeTrace }) {
	const decoder = new StringDecoder('utf8');
	let buffer = '';
	let assistantText = '';
	const seenTools = new Set();
	let reportedUsage = null;
	let finished = false;

	const actorId = 'codex-orchestrator';
	const displayLabel = isFusionVirtual ? 'Fusion 全模型协同 (Codex)' : `Codex (${originalModel})`;

	const trace = workerRun ? { activities: workerRun.proxyActivities || [] } : nativeTrace ?? (store.state.orchestrator.toolTrace ??= { activities: [] });
	if (nativeTrace) store.state.orchestrator.toolTrace = trace;
	if (workerRun) {
		workerRun.proxyActivities = trace.activities;
		workerRun.inventory = mergeInventory(workerRun.inventory, requestBody?.tools);
	} else {
		trace.model = effectiveModel;
		trace.effort = safeText(requestBody?.reasoning?.effort, 30);
		trace.inventory = requestBody?.tools?.length ? mergeInventory(null, requestBody.tools) : (trace.inventory || []);
	}

	for (const output of Array.isArray(requestBody?.input) ? requestBody.input : []) {
		if (['mcp_list_tools', 'tool_search_output'].includes(output?.type)) {
			if (workerRun) workerRun.inventory = mergeInventory(workerRun.inventory, output.tools);
			else trace.inventory = mergeInventory(trace.inventory, output.tools);
		}
		if (!['function_call_output', 'custom_tool_call_output', 'computer_call_output'].includes(output?.type)) continue;
		const entry = trace.activities.find((activity) => activity.id === output.call_id);
		if (!entry || ['completed', 'error'].includes(entry.status)) continue;
		upsertActivity(trace, entry.id, entry, 'returned', nowIso());
	}

	function markRunning() {
		if (workerRun) return;
		const ws = store.state.workerState[actorId];
		if (ws) {
			ws.status = 'running';
			ws.model = isFusionVirtual ? `${FUSION_VIRTUAL_SLUG} → ${effectiveModel}` : effectiveModel;
			ws.currentFocus = promptSummary ? `正在处理：${promptSummary.slice(0, 70)}` : `${displayLabel} 正在响应…`;
			ws.lastActivityAt = nowIso();
			ws.totalRuns += 1;
		}
		store.state.orchestrator.status = 'running';
		store.state.orchestrator.currentFocus = promptSummary
			? `[${displayLabel}] 正在处理：${promptSummary.slice(0, 90)}`
			: `[${displayLabel}] 正在思考与调度…`;
		store.state.orchestrator.lastUpdatedAt = nowIso();
		store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
		store.bumpRevision('agents');
	}

	function observeActivity(item, type) {
		const itemId = item.call_id || item.id;
		if (!itemId) return;
		const data = itemActivity(item);
		const fullName = item.name || item.tool || '';
		const status = ['failed', 'incomplete'].includes(item.status) ? 'error'
			: type === 'response.output_item.added' || item.status === 'in_progress' ? 'running'
				: ['web_search_call', 'tool_search_call', 'mcp_call'].includes(item.type) ? 'completed' : 'requested';
		const { activity } = upsertActivity(trace, itemId, data, status, nowIso());
		signalCodexActivity(nativeTrace);
		const summary = activityTitle(activity);
		if (workerRun) {
			store.scheduleSave();
			store.broadcastFusionEvent('delegation_update', workerRun);
			return;
		}
		const ws = store.state.workerState[actorId];
		if (ws) {
			ws.currentFocus = summary;
			ws.lastActivityAt = activity.updatedAt;
		}
		if (type === 'response.output_item.done' && !seenTools.has(itemId)) {
			seenTools.add(itemId);
			if (ws) ws.totalToolCalls += 1;
			if (!String(fullName).includes('fusion_')) {
				const kind = activity.categories.includes('file_write') ? 'file_edit'
					: activity.plugin ? 'plugin_call' : 'command';
				store.addSyncEvent({
					kind, actor: actorId, title: summary, plugin: activity.plugin || null,
					files: activity.paths,
					detail: [...activity.commands, ...activity.queries, ...activity.urls].join(' · ').slice(0, 500),
					status,
				});
			}
		}
		store.scheduleSave();
		store.state.orchestrator.currentFocus = '[' + displayLabel + '] ' + summary;
		store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
	}

	function handleEventJson(ev) {
		const type = ev?.type || '';

		if ((type === 'response.output_item.added' || type === 'response.output_item.done') && isToolItem(ev.item)) {
			observeActivity(ev.item, type);
		} else if (type === 'response.output_item.done' && ['mcp_list_tools', 'tool_search_output'].includes(ev.item?.type)) {
			if (workerRun) workerRun.inventory = mergeInventory(workerRun.inventory, ev.item.tools);
			else trace.inventory = mergeInventory(trace.inventory, ev.item.tools);
			store.scheduleSave();
		} else if (type === 'response.output_text.delta' && typeof ev.delta === 'string') {
			assistantText += ev.delta;
		} else if (type === 'response.output_text.done' && typeof ev.text === 'string' && !assistantText) {
			assistantText = ev.text;
		} else if (type === 'response.completed' && ev.response) {
			const u = ev.response.usage;
			if (u) {
				reportedUsage = {
					input_tokens: u.input_tokens || 0,
					output_tokens: u.output_tokens || 0,
					cached_read_tokens: u.input_tokens_details?.cached_tokens || 0,
					thought_tokens: u.output_tokens_details?.reasoning_tokens || 0,
					total_tokens: u.total_tokens || (u.input_tokens || 0) + (u.output_tokens || 0),
				};
			}
		}
	}

	function feedChunk(chunkBuffer) {
		buffer += decoder.write(chunkBuffer);
		let idx;
		while ((idx = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, idx).trim();
			buffer = buffer.slice(idx + 1);
			if (!line.startsWith('data:')) continue;
			const payload = line.slice(5).trim();
			if (!payload || payload === '[DONE]') continue;
			try {
				handleEventJson(JSON.parse(payload));
			} catch {}
		}
	}

	function finish(errorMsg = null) {
		if (finished) return;
		finished = true;
		completeCodexActivity(nativeTrace);
		if (buffer.trim()) feedChunk(Buffer.from('\n'));
		if (workerRun) return;
		const ts = nowIso();
		const ws = store.state.workerState[actorId];
		if (ws) {
			ws.status = errorMsg ? 'error' : 'idle';
			ws.lastActivityAt = ts;
			if (reportedUsage?.total_tokens) ws.totalTokens += reportedUsage.total_tokens;
			ws.currentFocus = errorMsg
				? `请求异常: ${errorMsg.slice(0, 80)}`
				: assistantText.trim()
					? `已完成回复：${assistantText.trim().slice(0, 70)}`
					: '等待下一条 Codex 对话指令';
		}
		store.state.orchestrator.status = 'idle';
		store.state.orchestrator.lastUpdatedAt = ts;
		if (!errorMsg && assistantText.trim()) {
			store.state.orchestrator.currentFocus = `[${displayLabel}] 最近完成：${assistantText.trim().slice(0, 90)}`;
		}
		if (reportedUsage) {
			store.recordTokenUsage(reportedUsage);
			store.recordSeriesPoint({
				contextUsed: reportedUsage.total_tokens,
				contextSize: 500000,
				toolCalls: seenTools.size,
				gitState: 'available',
			});
		}
		if (assistantText.trim() || errorMsg) {
			store.addFeedEvent({
				event_kind: errorMsg ? 'failure' : 'agent_response',
				agent_id: actorId,
				agent_name: displayLabel,
				source_label: displayLabel,
				target_type: 'conversation',
				target_id: 'conv-codex-main',
				target_title: promptSummary || `${displayLabel} 对话轮次`,
				href: '/dashboard',
				severity: errorMsg ? 'error' : 'success',
				needs_attention: Boolean(errorMsg),
				preview: errorMsg || assistantText.trim().slice(0, 280),
			});
		}
		store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
		store.bumpRevision('agents', 'conversations');
	}

	markRunning();
	return { feedChunk, finish };
}

function eventData(frame) {
	return frame.split(/\r\n|\r|\n/).filter((line) => line.startsWith('data:'))
		.map((line) => line.slice(5).replace(/^ /, '')).join('\n');
}

function terminalEvent(data) {
	if (data === '[DONE]') return { type: data };
	try {
		const event = JSON.parse(data);
		return STREAM_TERMINALS.has(event.type) ? event : null;
	} catch { return null; }
}

export async function handleCodexProxyRequest(req, res, url, timing = {}) {
	const method = req.method || 'GET';
	const targetUrl = buildUpstreamUrl(url.pathname, url.search);
	const headers = copyRequestHeaders(req);
	const hasBody = !['GET', 'HEAD'].includes(method.toUpperCase());

	let bodyBuffer = hasBody ? await readRawBody(req) : null;
	if (res.destroyed) return;
	let originalModel = null;
	let effectiveModel = null;
	let isFusionVirtual = false;
	let promptSummary = '';
	let requestBody = null;
	const linkedRun = req.headers['x-fusion-run'];
	const workerRun = typeof linkedRun === 'string' ? store.state.delegations.find((entry) => entry.id === linkedRun && entry.workerId === 'codex-worker' && entry.status === 'running') : null;
	const isResponsesCall = /\/responses(\/compact)?$/.test(url.pathname) && method.toUpperCase() === 'POST';

	if (bodyBuffer && bodyBuffer.length > 0 && String(headers['content-type'] || '').includes('application/json')) {
		try {
			const decoded = decodeBodyBuffer(bodyBuffer, headers['content-encoding']);
			const parsed = JSON.parse(decoded.toString('utf8'));
			if (typeof parsed?.model === 'string') {
				originalModel = parsed.model;
				effectiveModel = parsed.model;
				if (parsed.model === FUSION_VIRTUAL_SLUG || parsed.model.startsWith('fusion-')) {
					isFusionVirtual = true;
					effectiveModel = store.state.orchestrator.upstreamModel || FUSION_UPSTREAM_MODEL;
					parsed.model = effectiveModel;
					bodyBuffer = Buffer.from(JSON.stringify(parsed), 'utf8');
					delete headers['content-encoding'];
				}
			}
			if (isResponsesCall) {
				promptSummary = summarizeInputPrompt(parsed);
				requestBody = parsed;
			}
		} catch (err) {
			console.warn('[codex-proxy] Failed to parse request JSON:', err instanceof Error ? err.message : String(err));
		}
	}

	const observer = isResponsesCall && originalModel
		? createSseObserver({ originalModel, effectiveModel, isFusionVirtual, promptSummary, requestBody, workerRun,
			nativeTrace: workerRun ? null : activityFromCodexRequest(req.headers, requestBody, effectiveModel) })
		: null;

	const abortController = new AbortController();
	res.once('close', () => {
		if (!res.writableEnded) abortController.abort();
	});
	let idleTimer;
	let heartbeat;
	let sse = false;
	let reader;
	const resetUpstreamDeadline = () => {
		clearTimeout(idleTimer);
		if (isResponsesCall) {
			idleTimer = setTimeout(() => abortController.abort(new Error('Fusion 等待上游响应超时。')), timing.upstreamIdleMs ?? UPSTREAM_IDLE_MS);
			idleTimer.unref();
		}
	};
	resetUpstreamDeadline();

	try {
		const upstream = await fetch(targetUrl, {
			method,
			headers,
			body: bodyBuffer,
			redirect: 'manual',
			signal: abortController.signal,
		});
		resetUpstreamDeadline();

		const responseHeaders = {};
		upstream.headers.forEach((value, key) => {
			const lower = key.toLowerCase();
			if (HOP_BY_HOP_HEADERS.has(lower)) return;
			if (lower === 'content-encoding') return;
			responseHeaders[lower] = value;
		});

		sse = isResponsesCall && upstream.ok && /\btext\/event-stream\b/i.test(responseHeaders['content-type'] || '');
		if (sse) responseHeaders['cache-control'] = 'no-cache, no-transform';
		res.writeHead(upstream.status, responseHeaders);

		if (!upstream.body) {
			res.end();
			observer?.finish(upstream.ok ? null : `HTTP ${upstream.status}`);
			return;
		}

		reader = upstream.body.getReader();
		const decoder = new StringDecoder('utf8');
		let pending = '';
		let terminal = null;
		let lastSent = Date.now();
		const heartbeatMs = timing.heartbeatMs ?? SSE_HEARTBEAT_MS;
		if (sse) {
			res.flushHeaders();
			heartbeat = setInterval(() => {
				if (res.writableEnded || res.destroyed || res.writableNeedDrain || Date.now() - lastSent < heartbeatMs) return;
				// Codex's idle timer waits for parsed SSE events. A comment alone does not wake it.
				res.write('event: fusion.keepalive\ndata: {"type":"fusion.keepalive"}\n\n');
				lastSent = Date.now();
			}, heartbeatMs);
			heartbeat.unref();
		}
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			const buf = Buffer.from(value);
			observer?.feedChunk(buf);
			if (!sse) {
				resetUpstreamDeadline();
				res.write(buf);
				continue;
			}
			// Keep partial frames upstream of the client so a heartbeat cannot split data.
			pending += decoder.write(buf);
			let end = 0;
			for (const separator of pending.matchAll(/(?:\r\n|(?<!\r)\n|\r(?!\n))(?:\r\n|\n|\r(?!\n|$))/g)) {
				const frame = pending.slice(end, separator.index + separator[0].length);
				end = separator.index + separator[0].length;
				res.write(frame);
				const data = eventData(frame);
				if (!data) continue;
				lastSent = Date.now();
				resetUpstreamDeadline();
				terminal = terminalEvent(data);
				if (terminal) break;
			}
			pending = pending.slice(end);
			if (terminal) break;
		}
		if (sse && !terminal) {
			pending += decoder.end();
			terminal = terminalEvent(eventData(pending));
			if (terminal) res.write(pending + '\n\n');
			else throw new Error('上游在回复完成前关闭了流。');
		}
		res.end();
		const streamError = terminal && !['response.completed', '[DONE]'].includes(terminal.type)
			? safeText(terminal.response?.error?.message ?? terminal.error?.message ?? terminal.message, 280) || terminal.type
			: null;
		observer?.finish(upstream.ok ? streamError : `HTTP ${upstream.status}`);
	} catch (err) {
		const reason = abortController.signal.reason;
		const msg = safeText(reason?.message || (err instanceof Error ? err.message : String(err)), 350);
		observer?.finish(msg);
		if (res.destroyed) return;
		if (!res.headersSent) {
			res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
			res.end(JSON.stringify({ error: { message: `Fusion Codex 代理转发失败: ${msg}` } }));
		} else if (sse && !res.writableEnded) {
			res.end('event: error\ndata: ' + JSON.stringify({ type: 'error', error: { code: 'server_error', message: msg } }) + '\n\n');
		} else {
			res.end();
		}
	} finally {
		clearInterval(heartbeat);
		clearTimeout(idleTimer);
		reader?.cancel().catch(() => {});
	}
}
