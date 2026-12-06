const memoryCitation = /^<oai-mem-citation>\s*<citation_entries>[\s\S]*?<\/citation_entries>\s*<rollout_ids>[\s\S]*?<\/rollout_ids>\s*<\/oai-mem-citation>\s*$/u;

export function stripMemoryCitation(content) {
	const start = content.lastIndexOf('<oai-mem-citation>');
	if (start < 0 || !memoryCitation.test(content.slice(start))) return content;
	const lineStart = content.lastIndexOf('\n', start - 1) + 1;
	if (content.slice(lineStart, start).trim()) return content;
	return content.slice(0, lineStart).trimEnd();
}

export function visibleConversationMessage(message) {
	if (message.sender_type !== 'agent' || typeof message.content !== 'string') return message;
	const content = stripMemoryCitation(message.content);
	return content === message.content ? message : { ...message, content };
}
