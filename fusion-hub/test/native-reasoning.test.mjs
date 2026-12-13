import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeReasoning, duplicateUltraWorker } from '../src/native-reasoning.mjs';
import { fromCodexRollout } from '../src/history-sources.mjs';

test('only native GPT at Ultra or persistent avoids the orchestrator', () => {
	for (const effort of ['ultra', 'persistent']) {
		assert.equal(nativeReasoning('gpt-6.3-astra', effort), true);
		assert.equal(nativeReasoning('fusion-omni', effort), false);
		assert.equal(nativeReasoning('gemini-4-neon-high', effort), false);
	}
	assert.equal(nativeReasoning('gpt-6.3-astra', 'xhigh'), false);
});

test('Ultra delegates cross-model, never to another Fusion copy of itself', () => {
	const source = { model: 'gpt-6.3-astra', effort: 'ultra' };
	assert.equal(duplicateUltraWorker(source, 'codex-worker', source.model), true);
	assert.equal(duplicateUltraWorker(source, 'codex-worker', 'gpt-6.2-sol'), false);
	assert.equal(duplicateUltraWorker(source, 'antigravity', 'gemini-4-neon-high'), false);
	assert.equal(duplicateUltraWorker(source, 'deepseek-v4-1-flash', 'deepseek'), false);
	assert.equal(duplicateUltraWorker({ ...source, effort: 'persistent' }, 'codex-worker', source.model), false);
});

test('native agent events remain visible after a long turn, with no private agent content', async () => {
	const complete = item => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } });
	const agent = { type: 'SubAgentActivity', kind: 'started', id: 'start', model: 'gpt-6.3-astra',
		agent_path: '/root/check', reasoning_effort: 'medium', private: 'ignored-value' };
	const rows = await fromCodexRollout([
		JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'check' }] } }),
		complete(agent), ...Array.from({ length: 130 }, (_, i) => complete({ id: String(i), type: 'CommandExecution', command: 'pwd' })),
		complete({ ...agent, id: 'finish', kind: 'completed' }),
	]);
	const activities = rows[0].trace.activities;
	assert.equal(activities.length, 120);
	assert.equal(activities.filter(a => a.nativeAgent).length, 2);
	assert.match(activities[0].tool, /启动.*check.*astra/);
	assert.match(activities.at(-1).tool, /完成/);
	assert.doesNotMatch(JSON.stringify(activities), /ignored-value/);
});
