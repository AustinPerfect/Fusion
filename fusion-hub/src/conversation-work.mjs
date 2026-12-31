import { fileURLToPath } from 'node:url';
import { stripMemoryCitation } from './conversation-content.mjs';
import { conversationId, isBackgroundPrompt } from './history-identity.mjs';

// A nested -c override creates a provider table if it does not already exist.
// A partial provider makes even native Codex commands reject a clean installation.
export function proxyRunConfig(runId, toml) {
	const section = /^\s*\[model_providers\.fusion\][ \t]*(?:#.*)?$/m.exec(toml);
	if (!section || !runId) return [];
	const body = toml.slice(section.index + section[0].length).split(/^\s*\[/m, 1)[0];
	if (!/^\s*base_url\s*=\s*["']http:\/\/(?:127\.0\.0\.1|localhost):\d+\/codex-proxy(?:\/v1)?\/?["'][ \t]*(?:#.*)?$/m.test(body)) return [];
	return ['-c', `model_providers.fusion.http_headers.x-fusion-run=${JSON.stringify(runId)}`];
}

// Each Fusion-owned Codex process has its own MCP transport, even on a clean
// installation. No changes to CODEX_HOME, provider settings or model_catalog_url.
export function fusionToolConfig(runId) {
	const script = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url));
	const url = 'http://127.0.0.1:' + (process.env.FUSION_PORT || 8935);
	const config = [
		['command', process.execPath], ['args', [script]], ['env.FUSION_HUB_URL', url],
		...(runId ? [['env.FUSION_ORIGIN_RUN', runId]] : []),
	];
	return config.flatMap(([key, value]) => ['-c', 'mcp_servers.fusion-hub.' + key + '=' + JSON.stringify(value)]);
}

export const leadInstructions = [
	'GPT 原生档位例外：Ultra 的同模型子任务使用 Codex 原生 Agent，需要其他模型时才经 Fusion 分工。持续档由当前 GPT 主动深入推理，默认不派发，用户明确要求其他模型参与时除外。',
	'你负责当前 Fusion 对话。每轮自动判断如何分工，无需用户开启模式。遵守用户与项目的规则、例外和模型限制。简单问题自己答，不为展示而派发。',
	'有明确收益时主动派发可独立完成的子任务。例如，大部分演示文稿或边界清楚的界面工作优先考虑 DeepSeek，复杂界面优先考虑 Gemini Neon。视频制作优先选 Antigravity 的 Gemini Neon，也可根据任务需求和剩余额度，由 GPT-6.3 Astra 主导或参与视频制作、剪辑和成片优化。脚本、分镜和镜头提示词可按需由 DeepSeek 协助。明确分工和约束，亲自验收。',
	'派发前先调用 fusion_report_plan 并在当前对话说明分工、模型、档位和理由。按需用 fusion_shared_context 同步约束，再调用 fusion_dispatch 或 fusion_dispatch_parallel，显式传 worker、model、effort、title、prompt。常用 medium 或 high，Antigravity 的模型后缀与档位一致。',
	'自动分工时优先让低成本的 DeepSeek 处理适合的文字、批量整理和边界清晰的子任务。GPT 套餐窗口为零但有可用积分时仍可正常使用，不要仅凭窗口余量催用户换模型。避免重复派发。以用户点名、项目规则和工具能力为先，不擅自切换主控。派发前参考 fusion_report_plan 返回的最新建议。',
	'在原对话等待和核对各模型回报，标明由谁完成、哪些没做成。编辑文件或调用插件后用 fusion_sync_event，结束时用 fusion_report_plan 更新为 idle。工具不可用时如实说明，不编造其他模型的结果。',
].join('\n');

export function matchesNativeThread(entry, threadId, rooms) {
	return Boolean(threadId) && (entry.codexThreadId === threadId
		|| rooms[entry.id]?.sessions?.['codex-worker'] === threadId
		|| entry.imported?.source === 'codex' && entry.imported.nativeThreadId === threadId);
}

export function nativeRoom(state, threadId) {
	if (!threadId) return undefined;
	const normal = state.conversations.find((c) => c.id.startsWith('chat-') && matchesNativeThread(c, threadId, state.chatRooms));
	if (normal) return normal;
	const resumed = state.conversations.find(c => state.chatRooms[c.id]?.sessions?.['codex-worker'] === threadId);
	if (resumed) return resumed;
	const id = conversationId('codex', threadId);
	return state.conversations.find((c) => c.id === id || matchesNativeThread(c, threadId, state.chatRooms));
}

export function recordedRun(job) {
	return {
		worker: job.workerId, delegationId: job.id, status: job.status, title: job.title,
		model: job.model, effort: job.effort, files: job.changedFiles ?? [], toolCalls: job.toolCalls ?? 0,
		steps: [], activities: job.activities ?? [], proxyActivities: job.proxyActivities ?? [], inventory: job.inventory ?? [],
		parentDelegationId: job.parentDelegationId, conversationTurnId: job.conversationTurnId,
	};
}

export function reportMetadata(job) {
	return {
		model: job.model, files: job.changedFiles ?? [], recordedRun: recordedRun(job),
		...(job.parentDelegationId ? { parentDelegationId: job.parentDelegationId } : {}),
		...(job.conversationTurnId ? { turnId: job.conversationTurnId } : {}),
		...(job.nativeTurnId ? { nativeTurnId: job.nativeTurnId } : {}),
	};
}

// Hosts without MCP origin metadata can still provide a verified dispatch receipt in the native turn.
// Project only unscoped results with one origin, never status lookups or inherited fork history.
export function recoveredReports(state, members, config) {
	if (!config.enabled) return [];
	const legacy = new Map((state.conversationMessages['conv-codex-main'] ?? [])
		.filter((msg) => msg.linked_task_id && ['response', 'error'].includes(msg.message_type))
		.map((msg) => [msg.linked_task_id, msg]));
	const jobs = new Map(state.delegations.map((job) => [job.id, job]));
	const reports = [];
	for (const [id, owners] of Object.entries(config.work)) {
		if (!id.startsWith('dlg_') || owners.length !== 1 || !members.has(owners[0])) continue;
		const owner = owners[0], job = jobs.get(id), old = legacy.get(id);
		if (job?.conversationId || job?.isolatedReview || job && ['running', 'queued'].includes(job.status)) continue;
		if (!old && !job) continue;
		if (state.conversationMessages[owner]?.some((m) => m.linked_task_id === id && m.message_type !== 'delegation')) continue;
		const failed = job && job.status !== 'completed';
		reports.push({
			id: 1, conversation_id: id, sender_type: 'agent', sender_id: job?.workerId || old?.sender_id,
			sender_name: job?.workerTitle || old?.sender_name, linked_task_id: id,
			content: old?.content || (failed ? job.error || '任务未完成' : job.output || '已完成'),
			message_type: old?.message_type || (failed ? 'error' : 'response'),
			metadata: job ? reportMetadata(job) : old.metadata, created_at: job?.finishedAt || old?.created_at || job.createdAt,
		});
	}
	return reports;
}

export function safeResumeConflict(job, error) {
	return !job.nativeSessionId && !job.toolCalls && !job.activities?.length && !job.output && !job.proxyActivities?.length
		&& /thread(?:-store conflict: thread)? [a-f0-9-]{16,} already has an active writer/i.test(error || '');
}

// Codex code mode wraps MCP calls in an exec input. Only pair an actual dispatch
// call with its own structured response. Never infer ownership from ordinary text.
export function dispatchReceipts(calls, item) {
	if (!item?.call_id) return [];
	if (item.type === 'custom_tool_call' && item.name === 'exec' && typeof item.input === 'string') {
		if (/\bawait\s+tools\.mcp__fusion_hub__fusion_dispatch(?:_parallel)?\s*\(/.test(item.input)
			&& !/tools\.mcp__fusion_hub__fusion_(?:status|review)\s*\(/.test(item.input)) calls.add(item.call_id);
		return [];
	}
	if (item.type !== 'custom_tool_call_output' || !calls.delete(item.call_id) || !Array.isArray(item.output)) return [];
	const ids = new Set();
	for (const block of item.output) {
		if (block?.type !== 'input_text' || typeof block.text !== 'string' || block.text.length > 1_000_000) continue;
		let content;
		try { content = JSON.parse(block.text); } catch { continue; }
		if (!Array.isArray(content)) content = content?.content;
		if (!Array.isArray(content)) continue;
		for (const part of content) {
			if (part?.type !== 'text' || typeof part.text !== 'string') continue;
			const formatted = part.text.startsWith('### [');
			const pending = /^(?:已在后台派发任务给 |已并行启动 \d+ 个模型任务)/.test(part.text);
			if (!formatted && !pending) continue;
			for (const line of part.text.split('\n')) {
				const match = (formatted ? /^- 任务 ID: `(dlg_[a-z0-9]+_[a-f0-9]{6})` \| 模型: /
					: /[（(]ID: `(dlg_[a-z0-9]+_[a-f0-9]{6})`[）)]/).exec(line);
				if (match) ids.add(match[1]);
			}
		}
	}
	return [...ids];
}

// Keep a resumed desktop thread as a read-only stream. It must never replace
// the original import or re-insert Fusion's own prompt and its reply.
export function continuationOwner(state, threadId) {
	if (!threadId) return;
	const owners = state.conversations.filter(c => matchesNativeThread(c, threadId, state.chatRooms));
	if (owners.length !== 1) return;
	const [room] = owners;
	if (!room.trashAt && room.imported?.nativeThreadId && room.imported.nativeThreadId !== threadId &&
		state.chatRooms[room.id]?.sessions?.['codex-worker'] === threadId) return room.id;
}

export function matchesAntigravitySession(entry, sessionId, rooms) {
	return Boolean(sessionId) && (entry.antigravityDesktopSessionId === sessionId
		|| rooms[entry.id]?.sessions?.antigravity === sessionId
		|| (entry.imported?.source === 'antigravity-desktop' && entry.imported.nativeThreadId === sessionId));
}

export function cleanAntigravityUserText(raw) {
	let text = String(raw || '').trim();
	const tagMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text);
	if (tagMatch) text = tagMatch[1].trim();
	text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
	text = text.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '').trim();
	const marker = '\n\n用户本轮消息：\n';
	const idx = text.lastIndexOf(marker);
	if (idx >= 0) text = text.slice(idx + marker.length).trim();
	text = text.replace(/^\[用户中途引导：[^\]]*\]\s*\n?/, '').trim();
	for (const suffix of ['\n\n如需分工，用 shell', '\n\n本轮额度建议：']) {
		const sIdx = text.indexOf(suffix);
		if (sIdx >= 0) text = text.slice(0, sIdx).trim();
	}
	return text;
}

// Keep a resumed or Fusion-created Antigravity Desktop session synced back into its owning room.
export function antigravityContinuationOwner(state, sessionId) {
	if (!sessionId) return;
	const owners = state.conversations.filter((c) => !c.trashAt && (
		c.antigravityDesktopSessionId === sessionId
		|| state.chatRooms[c.id]?.sessions?.antigravity === sessionId
	));
	if (owners.length !== 1) return;
	const [room] = owners;
	if (room.imported?.source === 'antigravity-desktop' && room.imported.nativeThreadId === sessionId) return;
	return room.id;
}

export function antigravityDesktopMessages(sessionId, rows, existing, fallbackUpdatedAt = null) {
	const stream = conversationId('antigravity-desktop', sessionId);
	const normalize = (value) => cleanAntigravityUserText(value).replace(/\s+/g, ' ').trim();
	const existingUsers = existing
		.filter((m) => m.sender_type === 'user' && !['status', 'delegation'].includes(m.message_type))
		.map((m) => ({ id: m.id, norm: normalize(m.content), at: Date.parse(m.created_at || '') || 0 }));
	const lastExistingMs = existing.reduce((max, m) => Math.max(max, Date.parse(m.created_at || '') || 0), 0);
	const matched = new Set();
	const result = [];
	let show = false;
	let fallbackCursor = Math.max(lastExistingMs + 1000, (Date.parse(fallbackUpdatedAt || '') || Date.now()) - rows.length * 1000);
	for (const [i, row] of rows.entries()) {
		const user = row.role === 'user';
		if (user) {
			const cleaned = cleanAntigravityUserText(row.text);
			const norm = cleaned.replace(/\s+/g, ' ').trim();
			const rowMs = Date.parse(row.at || '') || 0;
			if (!cleaned && !row.attachments) {
				show = false;
				continue;
			}
			const dup = existingUsers.find((m) => !matched.has(m.id) && m.norm && m.norm === norm
				&& (!rowMs || !m.at || Math.abs(m.at - rowMs) < 10 * 60_000 || rowMs <= lastExistingMs + 60_000));
			if (dup) {
				matched.add(dup.id);
				show = false;
				continue;
			}
			show = true;
			const createdAt = row.at || new Date(fallbackCursor += 1000).toISOString();
			result.push({
				id: i + 1, conversation_id: stream, sender_type: 'user',
				sender_name: '你', sender_id: 'user',
				content: cleaned, created_at: createdAt,
				message_type: 'message', linked_task_id: null,
				metadata: { imported: true, ...(row.attachments ? { attachments: row.attachments } : {}) },
			});
			continue;
		}
		if (!show || row.role !== 'assistant') continue;
		const body = stripMemoryCitation(row.text || '').trim();
		if (!body) continue;
		const createdAt = row.at || new Date(fallbackCursor += 1000).toISOString();
		result.push({
			id: i + 1, conversation_id: stream, sender_type: 'agent',
			sender_name: 'Antigravity 桌面版', sender_id: 'antigravity',
			content: body, created_at: createdAt,
			message_type: 'response', linked_task_id: null,
			metadata: { imported: true, ...(row.model ? { model: row.model } : {}) },
		});
	}
	return result;
}

export function desktopMessages(threadId, rows, existing) {
	const stream = conversationId('codex', threadId);
	const result = [];
	const local = existing.filter(m => m.sender_type === 'user' && m.metadata?.turnId);
	const matched = new Set();
	let show = false;
	for (const [i, row] of rows.entries()) {
		const user = row.role === 'user';
		if (user) {
			show = !isBackgroundPrompt(row.text);
			if (show) {
				const previous = local.find(m => !matched.has(m.id) && m.content.trim() === row.text.trim()
					&& Math.abs(Date.parse(m.created_at) - Date.parse(row.at)) < 120000
					&& (m.metadata.images ?? []).map(a => a.id).join() === (row.images ?? []).map(a => a.id).join());
				if (previous) { matched.add(previous.id); show = false; }
			}
		}
		if (!show || !row.at || (!user && row.role !== 'assistant')) continue;
		result.push({
			id: i + 1, conversation_id: stream, sender_type: user ? 'user' : 'agent',
			sender_name: user ? '你' : 'Codex', sender_id: user ? 'user' : 'codex-orchestrator',
			content: user ? row.text : stripMemoryCitation(row.text), created_at: row.at,
			message_type: user ? 'message' : 'response', linked_task_id: null,
			metadata: { imported: true, attachments: row.attachments, images: row.images,
				model: row.model, codexTrace: row.trace, nativeTurnId: row.nativeTurnId },
		});
	}
	return result;
}
