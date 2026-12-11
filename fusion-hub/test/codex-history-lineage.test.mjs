import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { codexLineageLines } from '../src/codex-history-lineage.mjs';

const meta = (ordinal, history_base) => ({ type: 'session_meta', ordinal, payload: { history_base } });
const message = (ordinal, text) => ({ type: 'response_item', ordinal, payload: { text } });
const encode = (rows) => rows.map((row) => JSON.stringify(row) + '\r\n').join('');
const boundary = (thread_id, prefix, end_ordinal_exclusive) => ({ thread_id, end_byte_offset: Buffer.byteLength(prefix), end_ordinal_exclusive });

function mount(t, files) {
	t.mock.method(fs, 'createReadStream', (file, { end } = {}) => {
		if (!files[file]) throw Object.assign(new Error('Missing file'), { code: 'ENOENT' });
		const source = Buffer.from(files[file]);
		const bytes = end == null ? source : source.subarray(0, end + 1);
		const chunks = [];
		for (let pos = 0; pos < bytes.length; pos += 7) chunks.push(bytes.subarray(pos, pos + 7));
		return Readable.from(chunks);
	});
}

async function read(file, resolveById) {
	const { complete, lines } = await codexLineageLines(file, resolveById);
	const messages = [];
	for await (const line of lines) {
		const row = JSON.parse(line);
		if (row.type === 'response_item') messages.push(row.payload.text);
	}
	return { complete, messages };
}

test('restores nested physical rollouts in order using exact uncompressed UTF-8 offsets', async (t) => {
	const first = encode([meta(0), message(1, '最初的页面')]);
	const second = encode([meta(2, boundary('root', first, 2)), message(3, '第二页')]);
	const leaf = encode([meta(4, boundary('middle', second, 4)), message(5, '第三页')]);
	const files = {
		'root.zst': zstdCompressSync(Buffer.from(first + encode([message(2, '另一个分支')]))),
		middle: second + encode([message(4, '分支后续')]),
		leaf: leaf.trimEnd(),
	};
	mount(t, files);
	assert.deepEqual(await read('leaf', (id) => id === 'root' ? 'root.zst' : id), {
		complete: true, messages: ['最初的页面', '第二页', '第三页'],
	});
});

test('preserves a verified parent and leaf when an older segment cannot be opened', async (t) => {
	const middle = encode([meta(2, boundary('missing', 'not available', 2)), message(3, 'middle')]);
	mount(t, { middle, leaf: encode([meta(4, boundary('middle', middle, 4)), message(5, 'leaf')]) });
	assert.deepEqual(await read('leaf', (id) => id), { complete: false, messages: ['middle', 'leaf'] });
});

test('rejects an out-of-range offset, non-line boundary or mismatched ordinal', async (t) => {
	const parent = encode([meta(0), message(1, 'parent')]);
	const base = boundary('parent', parent, 2);
	const files = { parent };
	const overrides = [{ end_byte_offset: base.end_byte_offset - 1 }, { end_byte_offset: base.end_byte_offset + 5 }, { end_ordinal_exclusive: 3 }];
	for (const [i, override] of overrides.entries()) {
		const ref = { ...base, ...override };
		files['leaf' + i] = encode([meta(ref.end_ordinal_exclusive, ref), message(ref.end_ordinal_exclusive + 1, 'leaf')]);
	}
	mount(t, files);
	for (const i of overrides.keys()) {
		assert.deepEqual(await read('leaf' + i, (id) => id), { complete: false, messages: ['leaf'] });
	}
});

test('does not duplicate or loop when a physical rollout refers to itself', async (t) => {
	mount(t, { leaf: encode([meta(3, { thread_id: 'leaf', end_byte_offset: 10, end_ordinal_exclusive: 3 }), message(4, 'leaf')]) });
	assert.deepEqual(await read('leaf', (id) => id), { complete: false, messages: ['leaf'] });
});

test('ordinary and legacy rollouts remain complete without an ancestor lookup', async (t) => {
	mount(t, { leaf: encode([meta(undefined), message(undefined, 'ordinary')]) });
	assert.deepEqual(await read('leaf', () => assert.fail('unexpected lookup')), { complete: true, messages: ['ordinary'] });
});
