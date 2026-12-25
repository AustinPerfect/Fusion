import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachmentPreview } from './attachments.mjs';

const memoryCitation = /^<oai-mem-citation>\s*<citation_entries>[\s\S]*?<\/citation_entries>\s*<rollout_ids>[\s\S]*?<\/rollout_ids>\s*<\/oai-mem-citation>\s*$/u;
const localMarkdownImagePattern = /!\[([^\]]*)\]\(([^)\r\n]+)\)/g;
const imageExtPattern = /\.(?:png|jpe?g|webp|gif)$/i;
const localImageCache = new Map();

function resolveLocalImagePath(rawTarget) {
	const trimmed = String(rawTarget || '').trim().replace(/^<|>$/g, '').replace(/\s+"[^"]*"$/, '');
	if (!trimmed) return null;
	try {
		let candidate = null;
		if (trimmed.startsWith('file:///')) candidate = fileURLToPath(trimmed);
		else if (trimmed.startsWith('sandbox:/')) candidate = decodeURIComponent(trimmed.slice(8));
		else if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/api/')) candidate = decodeURIComponent(trimmed);
		if (!candidate || !path.isAbsolute(candidate) || !imageExtPattern.test(candidate)) return null;
		return candidate;
	} catch {
		return null;
	}
}

function cachedLocalImageUrl(localPath) {
	const stat = fs.statSync(localPath, { throwIfNoEntry: false });
	if (!stat?.isFile()) return null;
	const hit = localImageCache.get(localPath);
	if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.url;
	const preview = attachmentPreview({ path: localPath });
	const url = preview?.url ?? null;
	localImageCache.set(localPath, { mtimeMs: stat.mtimeMs, size: stat.size, url });
	if (localImageCache.size > 256) {
		const oldest = localImageCache.keys().next().value;
		if (oldest !== undefined) localImageCache.delete(oldest);
	}
	return url;
}

export function rewriteLocalMarkdownImages(content) {
	if (typeof content !== 'string' || !content.includes('![')) return content;
	return content.replace(localMarkdownImagePattern, (whole, alt, target) => {
		const localPath = resolveLocalImagePath(target);
		if (!localPath) return whole;
		const url = cachedLocalImageUrl(localPath);
		if (!url) return whole;
		return `![${alt}](${url})`;
	});
}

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
	const content = rewriteLocalMarkdownImages(stripMemoryCitation(message.content));
	return content === message.content ? message : { ...message, content };
}
