import type { ImageAttachmentUpload } from '$lib/api';

export const nativeBase = '/api/fusion/codex';

export type Thread = {
	id: string; cwd: string; name?: string; preview?: string; model?: string;
	reasoningEffort?: string; modelProvider?: string; updatedAt?: number; turns?: Turn[];
};
export type Turn = {
	id: string; status: string; model?: string; startedAt?: number; items: NativeItem[]; error?: { message?: string };
};
export type NativeModel = {
	id: string; model: string; displayName: string; isDefault: boolean;
	defaultReasoningEffort: string; supportedReasoningEfforts: { reasoningEffort: string }[];
};
export type NativeItem = {
	id: string; type: string; text?: string; content?: { type: string; text?: string; path?: string; name?: string }[];
	images?: { id: string; name: string; mime_type: string; size_bytes: number; url: string }[]; unavailableImages?: number;
	command?: string; aggregatedOutput?: string; exitCode?: number; cwd?: string; status?: string;
	changes?: { path: string; diff?: string }[]; server?: string; tool?: string; query?: string;
	path?: string; model?: string; agentPath?: string;
};
export type Pending = {
	id: string; method: string; params: {
		threadId?: string; turnId?: string; itemId?: string; command?: string; cwd?: string;
		conversationId?: string; fileChanges?: Record<string, unknown>; reason?: string; grantRoot?: string; permissions?: Record<string, unknown>;
		serverName?: string; message?: string; networkApprovalContext?: { host?: string; protocol?: string };
		questions?: { id: string; header: string; question: string; isOther?: boolean; isSecret?: boolean;
			options?: { label: string; description: string }[] }[];
	};
};
export type BridgeState = { status: string; error?: string; cursor: number; pending: Pending[] };
export type NativeEvent = {
	seq: number; method: string; requestId?: string; params: {
		threadId?: string; turnId?: string; itemId?: string; delta?: string; item?: NativeItem;
		turn?: Turn; thread?: Thread; requestId?: string; name?: string; threadName?: string;
		status?: string; error?: string | { message: string }; willRetry?: boolean; success?: boolean; changes?: NativeItem['changes'];
		plan?: { step: string; status: string }[];
	} & Pending['params'];
};
export type WorkContext = {
	threadId: string; cwd: string; activeTurnId: string; latestText: string; latestCommand?: string; validationContext?: string;
};
export type TimelineEntry = { key: string; turnId: string; model?: string; itemType?: string; startedAt?: number; changes?: NativeItem['changes']; kind: 'user' | 'assistant' | 'activity' | 'plan'; title: string; body: string; status: string; command?: string;
	images?: NativeItem['images']; unavailableImages?: number };

export async function nativeRequest<T>(path: string, body?: unknown): Promise<T> {
	const response = await fetch(nativeBase + path, {
		method: body === undefined ? 'GET' : 'POST', cache: 'no-store',
		...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
	});
	const payload = await response.json();
	if (!response.ok || payload.error) {
		const reason = typeof payload.error === 'string' ? payload.error : payload.error?.message;
		throw new Error(reason || `Codex 请求失败（${response.status}）`);
	}
	return payload;
}
export async function rpc<T>(method: string, params: unknown, images?: ImageAttachmentUpload[]): Promise<T> {
	return (await nativeRequest<{ result: T }>('/rpc', { method, params, ...(images?.length ? { images } : {}) })).result;
}

export function publicText(text = '') {
	return text.replace(/<oai-mem-citation\b[^>]*>[\s\S]*?(?:<\/oai-mem-citation>|$)/gi, '').trimEnd();
}

export function describeItem(turnId: string, item: NativeItem): TimelineEntry | undefined {
	const row: TimelineEntry = { key: turnId + ':' + item.id, turnId, model: item.model, itemType: item.type, changes: item.changes, kind: 'activity', title: '', body: '', status: item.status ?? '' };
	switch (item.type) {
		case 'userMessage':
			row.kind = 'user'; row.title = '你';
			row.body = publicText((item.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n'));
			row.images = item.images; row.unavailableImages = item.unavailableImages; break;
		case 'agentMessage': row.kind = 'assistant'; row.title = 'Codex'; row.body = publicText(item.text); break;
		case 'plan': row.kind = 'plan'; row.title = '执行计划'; row.body = publicText(item.text); break;
		case 'commandExecution':
			row.command = item.command; row.title = item.command || '执行命令';
			row.body = (item.aggregatedOutput || '').slice(-48000);
			if (typeof item.exitCode === 'number') row.status = '退出 ' + item.exitCode;
			break;
		case 'fileChange':
			row.title = '编辑文件'; row.body = (item.changes ?? []).map(c => c.path + (c.diff ? '\n' + c.diff : '')).join('\n\n').slice(0, 48000); break;
		case 'mcpToolCall': row.title = [item.server, item.tool].filter(Boolean).join(' · ') || '调用工具'; break;
		case 'dynamicToolCall': row.title = item.tool || '调用工具'; break;
		case 'collabAgentToolCall': row.title = '模型协作 · ' + (item.tool || item.model || '任务'); break;
		case 'subAgentActivity': row.title = [item.agentPath || '协作模型', item.model].filter(Boolean).join(' · '); break;
		case 'webSearch': row.title = '搜索网页'; row.body = item.query || ''; break;
		case 'imageView': row.title = '查看图像'; row.body = item.path || ''; break;
		case 'imageGeneration': row.title = '生成图像'; break;
		case 'contextCompaction': row.title = '整理对话上下文'; break;
		case 'enteredReviewMode': row.title = '开始审查'; break;
		case 'exitedReviewMode': row.title = '结束审查'; break;
		default: return;
	}
	return row;
}

export function historyEntries(turns: Turn[]) {
	return turns.flatMap(turn => {
		const items = (turn.items ?? []).flatMap(item => describeItem(turn.id, item) ?? []);
		if (turn.error?.message) items.push({ key: turn.id + ':error', turnId: turn.id, kind: 'activity', title: '本轮失败', body: turn.error.message, status: 'failed' });
		return items.map((entry): TimelineEntry => ({ ...entry, model: entry.model || turn.model, startedAt: turn.startedAt }));
	});
}
