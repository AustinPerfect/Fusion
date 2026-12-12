const memoryCitation = /^<oai-mem-citation>\s*<citation_entries>[\s\S]*?<\/citation_entries>\s*<rollout_ids>[\s\S]*?<\/rollout_ids>\s*<\/oai-mem-citation>\s*$/u;

export function stripMemoryCitation(content) {
	const start = content.lastIndexOf('<oai-mem-citation>');
	if (start < 0 || !memoryCitation.test(content.slice(start))) return content;
	const lineStart = content.lastIndexOf('\n', start - 1) + 1;
	if (content.slice(lineStart, start).trim()) return content;
	return content.slice(0, lineStart).trimEnd();
}

// Desktop exports can contain a generated attachment manifest on either side
// of the actual request. Hide it only when every listed file has a preview.
function imageRequest(message) {
	const images = message.metadata?.images;
	if (!images?.length || !message.metadata.imported || typeof message.content !== 'string') return;
	const text = message.content.trim().replaceAll('\r\n', '\n');
	const marker = '\n## My request:\n';
	const split = text.indexOf(marker);
	if (!text.startsWith('# Files mentioned by the user:\n') || split < 0) return;
	const header = text.slice(0, split);
	const files = [...header.matchAll(/^## (codex-clipboard-[a-f0-9-]+\.(?:png|jpe?g|gif|webp)): (.+)\nImage attachment: true$/gmi)];
	if (files.length !== images.length || files.length !== (header.match(/^## /gm) ?? []).length) return;
	let body = text.slice(split + marker.length).trim();
	for (const [index, [, name, path]] of files.entries()) {
		if (!path.endsWith('/' + name) || !images[index]?.url || !body.includes('path="' + path + '"')) return;
		body = body.replace(/^<image name=(?:"[^"\n]*"|\[[^\]\n]+\]) path="([^"\n]+)">\s*<\/image>/gm,
			(whole, value) => value === path ? '' : whole);
	}
	return body.trim();
}

export function visibleConversationMessage(message) {
	if (message.sender_type === 'user') {
		const text = imageRequest(message);
		return text == null ? message : { ...message, content: text };
	}
	if (message.sender_type !== 'agent' || typeof message.content !== 'string') return message;
	const content = stripMemoryCitation(message.content);
	return content === message.content ? message : { ...message, content };
}
