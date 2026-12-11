import fs from 'node:fs';
import { pipeline } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';

// Both the compressed and plain variants use offsets in uncompressed JSONL bytes.
async function* rolloutRows(file, limit = Infinity) {
	const compressed = file.endsWith('.zst');
	const options = !compressed && Number.isFinite(limit) ? { end: limit - 1 } : {};
	const input = fs.createReadStream(file, options);
	const stream = compressed ? createZstdDecompress() : input;
	if (compressed) pipeline(input, stream, () => {});
	let fragments = [];
	let consumed = 0;
	try {
		for await (const chunk of stream) {
			const bytes = chunk.subarray(0, Math.min(chunk.length, limit - consumed));
			const start = consumed;
			consumed += bytes.length;
			let pos = 0;
			let lf;
			while ((lf = bytes.indexOf(10, pos)) !== -1) {
				const part = bytes.subarray(pos, lf);
				const line = fragments.length ? Buffer.concat([...fragments, part]) : part;
				fragments = [];
				yield { line: line.toString('utf8').replace(/\r$/, ''), end: start + lf + 1, newline: true };
				pos = lf + 1;
			}
			if (pos < bytes.length) fragments.push(bytes.subarray(pos));
			if (consumed === limit) break;
		}
		if (fragments.length) yield { line: Buffer.concat(fragments).toString('utf8').replace(/\r$/, ''), end: consumed, newline: false };
	} finally {
		stream.destroy();
		if (compressed) input.destroy();
	}
}

async function inspectSegment(file, boundary) {
	let header;
	let last;
	for await (const row of rolloutRows(file, boundary?.end_byte_offset)) {
		if (!header) {
			header = JSON.parse(row.line);
			if (header?.type !== 'session_meta' || !header.payload) return null;
			if (!boundary) return header;
		}
		last = row;
	}
	if (!last?.newline || last.end !== boundary?.end_byte_offset) return null;
	if (JSON.parse(last.line)?.ordinal !== boundary.end_ordinal_exclusive - 1) return null;
	return header;
}

export async function codexLineageLines(file, resolveById) {
	const segments = [{ file }];
	const seen = new Set([file]);
	let complete = false;
	let header;
	// Retain validated descendants when an older physical rollout is unavailable.
	try {
		header = await inspectSegment(file);
		while (header) {
			const base = header.payload.history_base;
			if (base == null) { complete = true; break; }
			if (typeof base.thread_id !== 'string' || !Number.isSafeInteger(base.end_byte_offset)
				|| !Number.isSafeInteger(base.end_ordinal_exclusive) || base.end_byte_offset < 0
				|| base.end_ordinal_exclusive < 0 || header.ordinal !== base.end_ordinal_exclusive) break;
			if (!base.end_ordinal_exclusive && !base.end_byte_offset) { complete = true; break; }
			if (!base.end_ordinal_exclusive || !base.end_byte_offset) break;
			const parent = await resolveById(base.thread_id);
			if (!parent || seen.has(parent)) break;
			seen.add(parent);
			header = await inspectSegment(parent, base);
			if (header) segments.push({ file: parent, limit: base.end_byte_offset });
		}
	} catch (error) {
		// Surface errors reading the selected file. Ancestor failures leave a partial lineage.
		if (!header && !(error instanceof SyntaxError)) throw error;
	}
	async function* lines() {
		for (const segment of segments.reverse()) {
			for await (const row of rolloutRows(segment.file, segment.limit)) yield row.line;
		}
	}
	return { complete, lines: lines() };
}
