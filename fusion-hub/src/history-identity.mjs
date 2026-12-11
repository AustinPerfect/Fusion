import { createHash } from 'node:crypto';

export function conversationId(source, id) {
	const provider = source === 'codex' || source === 'doubao' || source === 'claude-code' ? source : 'antigravity';
	return 'history-' + createHash('sha256').update(provider + ':' + id).digest('hex').slice(0, 32);
}

export function isBackgroundPrompt(text) {
	return /^\s*(?:\/plan\s*)?(?:你是当前 Fusion 对话的主控[，,]|你负责汇总 Fusion 独立复核|请独立、只读复核。可以查阅必要的工作区文件。)/.test(text ?? '');
}
