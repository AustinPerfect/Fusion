import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const directory = path.join(process.env.FUSION_DATA_DIR || path.join(os.homedir(), '.fusion-hub'), 'attachments');
const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const mimeTypes = Object.fromEntries(Object.entries(extensions).map(([mime, ext]) => [ext, mime]));
const keyPattern = /^[a-f0-9]{64}\.(png|jpg|webp|gif)$/;
const maxImageBytes = 5 * 1024 * 1024;
const maxTotalBytes = 20 * 1024 * 1024;
export const attachmentBodyLimit = 28 * 1024 * 1024;
const maxCount = 5;
const base64 = /^[A-Za-z0-9+/]*={0,2}$/;

export class AttachmentError extends Error {
	constructor(message, status = 400) {
		super(message);
		this.status = status;
	}
}

function imageMime(bytes) {
	if (bytes.length < 12) return null;
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
	if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
	const start = bytes.toString('ascii', 0, 6);
	if (start === 'GIF87a' || start === 'GIF89a') return 'image/gif';
	if (start.startsWith('RIFF') && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
	return null;
}

function decodeImage(mime, data) {
	if (!Object.hasOwn(extensions, mime) || typeof data !== 'string' || !data || data.length % 4
		|| data.length > Math.ceil(maxImageBytes / 3) * 4 || !base64.test(data)) {
		throw new AttachmentError('请上传不超过 5 MiB 的 PNG、JPEG、GIF 或 WebP 图片。');
	}
	const bytes = Buffer.from(data, 'base64');
	if (bytes.length > maxImageBytes || imageMime(bytes) !== mime) throw new AttachmentError('图片数据与格式不符。');
	return bytes;
}

function saveImage(bytes, mime, name) {
	const id = createHash('sha256').update(bytes).digest('hex') + '.' + extensions[mime];
	const file = attachmentFile(id);
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); }
	catch (error) { if (error.code !== 'EEXIST') throw error; }
	return {
		id, mime_type: mime, size_bytes: bytes.length,
		name: typeof name === 'string' && name.trim() ? path.basename(name).slice(0, 180) : `图片.${extensions[mime]}`,
		url: '/api/fusion/attachments/' + id,
	};
}

export function saveUploads(uploads) {
	if (uploads === undefined) return [];
	if (!Array.isArray(uploads) || uploads.length > maxCount) throw new AttachmentError('一条消息最多附加 5 张图片。');
	const images = uploads.map((upload) => ({ ...upload, bytes: decodeImage(upload?.mime_type, upload?.data) }));
	if (images.reduce((total, image) => total + image.bytes.length, 0) > maxTotalBytes) throw new AttachmentError('一条消息的图片总大小不能超过 20 MiB。', 413);
	return images.map(({ bytes, mime_type, name }) => saveImage(bytes, mime_type, name));
}

export function attachmentFile(id) {
	if (!keyPattern.test(id)) throw new AttachmentError('图片不存在。', 404);
	return path.join(directory, id);
}

export function attachmentPreview(block) {
	try {
		const local = typeof block?.path === 'string' && path.isAbsolute(block.path) ? block.path : null;
		if (local) {
			const stat = fs.statSync(local);
			if (!stat.isFile() || stat.size > maxImageBytes) return null;
			const bytes = fs.readFileSync(local);
			const mime = imageMime(bytes);
			return mime && bytes.length <= maxImageBytes ? saveImage(bytes, mime, keyPattern.test(path.basename(local)) ? null : local) : null;
		}
		const url = block?.url ?? block?.image_url;
		if (typeof url !== 'string') return null;
		const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(url);
		if (!match) return null;
		return saveImage(decodeImage(match[1], url.slice(match[0].length)), match[1], block.name);
	} catch {
		return null;
	}
}

export function originalMessageImages(content) {
	const images = [];
	let count = 0;
	for (const block of content ?? []) {
		if (['image', 'localImage', 'input_image', 'output_image', 'image_url', 'audio', 'input_audio'].includes(block?.type)) {
			count++;
			if (images.length < maxCount && !['audio', 'input_audio'].includes(block.type)) {
				const preview = attachmentPreview(block);
				if (preview) images.push(preview);
			}
		}
		// Older desktop rollouts can store a clipboard image as a file annotation in the message text.
		if (!['text', 'input_text'].includes(block?.type) || typeof block.text !== 'string' || !block.text.includes('Image attachment: true')) continue;
		for (const match of block.text.matchAll(/^<image name=(?:"[^"\r\n]*"|\[[^\]\r\n]+\]) path="([^"\r\n]+)">\s*<\/image>/gm)) {
			const name = path.basename(match[1]);
			if (!/^codex-clipboard-[a-f0-9-]+\.(?:png|jpe?g|gif|webp)$/i.test(name)) continue;
			count++;
			if (images.length < maxCount) {
				const preview = attachmentPreview({ path: match[1] });
				if (preview) images.push(preview);
			}
		}
	}
	return { count, images };
}

export function previewBase64Image(base64Data, mime = 'image/png', name = 'generated.png') {
	if (typeof base64Data !== 'string' || !base64Data.trim()) return null;
	try {
		const cleaned = base64Data.trim();
		const bytes = Buffer.from(cleaned, 'base64');
		const detected = imageMime(bytes) || mime;
		if (!Object.hasOwn(extensions, detected) || bytes.length > maxImageBytes) return null;
		return saveImage(bytes, detected, name);
	} catch {
		return null;
	}
}

export function serveAttachment(req, res, id) {
	const file = attachmentFile(id);
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat?.isFile()) throw new AttachmentError('图片不存在。', 404);
	res.writeHead(200, {
		'Content-Type': mimeTypes[path.extname(id).slice(1)],
		'Content-Length': stat.size,
		'Cache-Control': 'private, max-age=86400, immutable',
		'X-Content-Type-Options': 'nosniff',
		'Cross-Origin-Resource-Policy': 'same-origin',
	});
	if (req.method === 'HEAD') return res.end();
	const stream = fs.createReadStream(file);
	stream.on('error', () => res.destroy());
	res.on('close', () => stream.destroy());
	stream.pipe(res);
}
