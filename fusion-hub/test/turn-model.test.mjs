import assert from 'node:assert/strict';
import { test } from 'node:test';

// Import only the resolution helpers. Never point the store at personal history.
process.env.FUSION_DATA_DIR = import.meta.dirname;
const { codexDefault } = await import('../src/model-options.mjs');
const { resolveTurnModel, roomPreferences } = await import('../src/chats.mjs');
const { codexQuota, quotaRouting } = await import('../src/usage.mjs');
const option = id => ({ id, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' });
const luna = option('gpt-6-luna');
const sol = option('gpt-6.2-sol');
const astra = { ...option('gpt-6.3-astra'), efforts: ['high', 'ultra', 'persistent'] };
const original = { id: 'codex-worker', model: astra.id, effort: 'high' };
const light = { model: luna.id, effort: 'medium' };

test('plan and credits can come from the account while the Codex bucket provides usage', () => {
	const data = {
		rateLimits: { planType: 'plus', credits: { balance: '42.50', hasCredits: true } },
		rateLimitsByLimitId: { codex: { primary: { usedPercent: 100 } } },
	};
	const account = codexQuota(data, new Date().toISOString());
	assert.equal(account.plan_label, 'plus');
	assert.equal(quotaRouting([account]).gpt, 'credits');
	assert.equal(quotaRouting([account]).prefer, null);
});

test('no Astra or Sol required and desktop effort is checked against the current directory', () => {
	assert.deepEqual(codexDefault([luna], original), light);
	assert.deepEqual(codexDefault([luna, sol], original), { model: sol.id, effort: 'medium' });
	assert.deepEqual(codexDefault([sol, luna], { model: luna.id, effort: 'max' }), light);
	assert.deepEqual(codexDefault([sol, astra], original), { model: astra.id, effort: 'high' });
});

test('one-turn light model does not change subsequent selections', () => {
	const models = [astra, luna];
	assert.deepEqual(resolveTurnModel(original, light, models), { ...original, ...light });
	assert.equal(resolveTurnModel(original, undefined, models).model, astra.id);
	assert.equal(resolveTurnModel(original, undefined, null), original);
});

test('a mirrored temporary turn cannot replace desktop defaults, native effort or manual choices', () => {
	const previous = { model: sol.id, effort: 'high' };
	const auto = { temporaryCodex: { ...light, previous } };
	const read = (room, native) => roomPreferences({}, room, native)?.['codex-worker'];
	assert.equal(read({ temporaryCodex: { ...light, previous: null } }, light), undefined);
	assert.deepEqual(read(auto, light), previous);
	assert.deepEqual(read(auto, original), original);
	const changed = { ...light, effort: 'high' };
	assert.deepEqual(read(auto, changed), changed);
	assert.deepEqual(read({ ...auto, modelSettings: { 'codex-worker': original } }, light), original);
});

test('stale choices, unknown catalogs and native mode changes cannot be sent as automatic overrides', () => {
	assert.throws(() => resolveTurnModel(original, undefined, [luna]), /目录已变化/);
	assert.throws(() => resolveTurnModel(original, light, null), /自动换模型/);
	assert.throws(() => resolveTurnModel(original, light, [astra]), /目录已变化/);
	assert.throws(() => resolveTurnModel(original, { ...light, effort: 'max' }, [luna]), /目录已变化/);
	assert.throws(() => resolveTurnModel({ id: 'antigravity' }, light, null), /不匹配/);
	for (const effort of ['ultra', 'persistent']) {
		const native = { ...original, effort };
		assert.deepEqual(resolveTurnModel(native, null, [astra]), native);
		assert.throws(() => resolveTurnModel(native, light, [astra, luna]), /自动换模型/);
		assert.throws(() => resolveTurnModel(original, native, [astra, luna]), /自动换模型/);
	}
});
