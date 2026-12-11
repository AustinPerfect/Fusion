import zlib from 'node:zlib';

export function decodeBodyBuffer(buf, contentEncoding) {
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
export const HOP_BY_HOP_HEADERS = new Set([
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

export function readRawBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});
}

export function buildUpstreamUrl(pathname, search) {
	// Strip /codex-proxy prefix and optional /v1 prefix (matching ChatGPT Codex backend)
	const subPath = pathname.replace(/^\/codex-proxy/, '').replace(/^\/v1(?=\/|$)/, '') || '/';
	return `${NATIVE_CODEX_BASE}${subPath}${search || ''}`;
}
