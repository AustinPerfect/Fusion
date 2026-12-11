import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClaudeTranscript } from '../src/claude-history.mjs';

test('Claude JSONL preserves visible turns, image counts and explicit names across appended records', async () => {
	const message = (type, uuid, content, extra = {}) => ({ type, uuid, cwd: '/project', timestamp: '2026-12-11T03:00:00Z', message: { role: type, content }, ...extra });
	const first = message('user', 'u1', [{ type: 'text', text: '<system-reminder>generated</system-reminder>Help with my screenshot' }, { type: 'image', source: { data: 'binary fixture' } }]);
	const source = [
		{ type: 'custom-title', customTitle: 'Renamed' }, { type: 'ai-title', aiTitle: 'Suggested' }, first,
		message('assistant', 'a1', [{ type: 'thinking', thinking: 'private fixture' }, { type: 'tool_use', name: 'Read' }, { type: 'text', text: 'Inspecting.' }]),
		message('user', 'u2', [{ type: 'tool_result', content: [{ type: 'text', text: 'internal fixture' }] }]),
		message('user', 'meta', 'hidden metadata', { isMeta: true }),
		message('user', 'compact', 'compact summary', { isCompactSummary: true }),
		message('assistant', 'agent', 'subtask', { isSidechain: true }),
		first,
	].map((row) => JSON.stringify(row));
	const initial = await parseClaudeTranscript([...source, '{"type":']);
	assert.equal(initial.title, 'Renamed');
	assert.equal(initial.cwd, '/project');
	assert.deepEqual(initial.messages.map(({ role, text, attachments }) => [role, text, attachments]), [
		['user', 'Help with my screenshot', 1], ['assistant', 'Inspecting.', 0],
	]);
	const completed = await parseClaudeTranscript([...source, JSON.stringify(message('assistant', 'a2', 'Finished.'))]);
	assert.deepEqual(completed.messages.slice(0, 2), initial.messages);
	assert.equal(completed.messages.at(2).text, 'Finished.');
});
