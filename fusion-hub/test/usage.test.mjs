import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codexQuota, geminiQuota, quotaRouting, createUsageReader } from '../src/usage.mjs';

const ms = Date.parse('2026-06-01T12:00:00.000Z');
const iso = new Date(ms).toISOString();
const reset = (ms + 35_000) / 1000;
const gpt = (used = 15, weekly = 30) => ({
	limitId: 'codex',
	primary: { windowDurationMins: 300, usedPercent: used, resetsAt: reset },
	secondary: { windowDurationMins: 10080, usedPercent: weekly, resetsAt: reset + 86400 },
	credits: { balance: '123.450000', hasCredits: true, unlimited: false },
});
const gem = (left = 0.9, weekly = 0.62) => ({ command: { data: { groups: [
	{ name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 0 }] },
	{ name: 'Gemini Models', buckets: [
		{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: weekly },
		{ id: 'gemini-5h', window: '5h', remaining_fraction: left, reset_time: iso.slice(0, 11) + '12:00:35Z' },
	] },
] } } });

test('Codex uses the primary plan bucket, never treating reset vouchers as purchased credits', () => {
	const account = codexQuota({
		accountId: 'private-marker', rateLimitsByLimitId: { codex: gpt(100), other: { ...gpt(0), limitId: 'other' } },
		rateLimits: gpt(0), rateLimitResetCredits: { availableCount: 3, credits: [{ expiresAt: reset }] },
	}, iso);
	assert.deepEqual(account.windows.filter(w => w.summary).map(w => w.remaining_pct), [0, 70]);
	assert.equal(account.windows[0].resets_at, new Date(reset * 1000).toISOString());
	assert.equal(account.balances.length, 1);
	assert.equal(account.balances[0].remaining, 123.45);
	assert.equal(account.balances[0].expires_at, null);
	assert.ok(!JSON.stringify(account).includes('private-marker'));
});
test('Codex legacy response, unavailable percentages, zero and unlimited balances are distinct', () => {
	const a = codexQuota({ rateLimits: { ...gpt(null, 0), credits: { balance: '0', hasCredits: false } } }, iso);
	assert.equal(a.windows[0].used_pct, null);
	assert.equal(a.windows[1].remaining_pct, 100);
	assert.equal(a.balances[0].remaining, 0);
	const b = codexQuota({ rateLimits: { ...gpt(), credits: { balance: null, unlimited: true } } }, iso);
	assert.equal(b.balances[0].remaining, null);
	assert.ok(b.balances[0].unlimited);
	assert.equal(codexQuota({ rateLimits: {} }, iso).status, 'unavailable');
});
test('Gemini reports the correct shared group, ordered by window and without guessing nulls', () => {
	const a = geminiQuota(gem(0.992, 0), iso);
	assert.deepEqual(a.windows.map(w => w.remaining_pct), [99.2, 0]);
	assert.deepEqual(a.windows.map(w => w.duration_seconds), [18000, 604800]);
	assert.equal(a.windows[1].resets_at, null);
	assert.equal(geminiQuota(gem(null), iso).windows[0].remaining_pct, null);
	assert.equal(geminiQuota({ response: 'SUCCESS' }, iso).status, 'unavailable');
});
test('A depleted allowance with usable credits keeps GPT even when ordinary usage is disabled', () => {
	const gemini = geminiQuota(gem(), iso);
	for (const used of [90, 100]) {
		for (const credits of [{ balance: '21500.25', hasCredits: true }, { balance: '2.5' },
			{ hasCredits: true }, { unlimited: true, balance: '0' }]) {
			const account = codexQuota({ ordinaryUsageAllowed: false, rateLimits: { ...gpt(used), credits } }, iso);
			const r = quotaRouting([account, gemini], ms);
			assert.equal(r.prefer, null);
			assert.equal(r.gpt, 'credits');
			assert.equal(r.gpt_allowance, 'empty');
			assert.equal(r.may_spend_credits, !credits.unlimited);
			assert.doesNotMatch(JSON.stringify(r), /21500|已用完|建议立即|优先交给 Gemini/);
		}
	}
});
test('Low allowance alone does not change model, zero and unknown credit readings are distinct', () => {
	const route = (c, g) => quotaRouting([codexQuota({ rateLimits: c }, iso), geminiQuota(g, iso)], ms);
	assert.equal(route(gpt(100), gem()).gpt, 'credits');
	assert.equal(route(gpt(0, 90), gem()).prefer, null);
	assert.equal(route(gpt(), gem(0.9, 0.1)).prefer, null);
	assert.equal(route(gpt(100), gem(0)).prefer, 'codex-worker');
	assert.equal(route(gpt(100), {}).prefer, null);
	assert.equal(route(gpt(null, null), gem(0)).prefer, null);
	for (const credits of [null, {}, { balance: '' }, { balance: 'unknown' }]) {
		const r = route({ ...gpt(100), credits }, gem());
		assert.equal(r.gpt, 'unknown');
		assert.equal(r.prefer, null);
	}
	for (const credits of [{ balance: '0' }, { hasCredits: false }, { balance: '123', expiresAt: ms - 1 }]) {
		const empty = { ...gpt(0, 100), credits };
		assert.equal(route(empty, gem()).prefer, 'antigravity');
		assert.equal(route(empty, gem()).may_spend_credits, false);
		assert.equal(route(empty, gem(0)).prefer, null);
	}
});
test('Respects explicit spending limits, skips expired readings and unrelated buckets', () => {
	const target = geminiQuota(gem(), iso);
	const restricted = codexQuota({ rateLimits: { ...gpt(), spendControlReached: true } }, iso);
	assert.equal(quotaRouting([restricted, target], ms).prefer, 'antigravity');
	const normal = codexQuota({ rateLimitsByLimitId: { codex: gpt(), extra: { ...gpt(100), limitId: 'extra' } } }, iso);
	assert.equal(quotaRouting([normal, target], ms).prefer, null);
	const stale = codexQuota({ rateLimits: gpt(100) }, iso);
	assert.equal(quotaRouting([stale, target], ms + 36_000).prefer, null);
});
test('A cached recommendation cannot outlive credits', async () => {
	let now = ms;
	const reader = createUsageReader({
		clock: () => now,
		readCodex: async () => ({ rateLimits: { ...gpt(100), credits: { balance: '42', expiresAt: ms + 1000 } } }),
		readGemini: async () => gem(),
	});
	assert.equal((await reader.snapshot()).routing.gpt, 'credits');
	now += 1000;
	assert.equal((await reader.snapshot()).routing.gpt, 'empty');
});
test('Concurrent refresh is coalesced, expires at reset and can be invalidated on account changes', async () => {
	let now = ms, n = 0;
	const reader = createUsageReader({
		clock: () => now, readCodex: async () => { n++; return { rateLimits: gpt() }; }, readGemini: async () => gem(),
	});
	const [a, b] = await Promise.all([reader.snapshot(), reader.snapshot(true)]);
	assert.equal(a, b);
	assert.equal(a, await reader.snapshot());
	assert.equal(n, 1);
	now += 35_000;
	await reader.snapshot();
	assert.equal(n, 2);
	reader.invalidate();
	await reader.snapshot();
	assert.equal(n, 3);
	await reader.snapshot(true);
	assert.equal(n, 4);
});
test('One provider failure preserves the other reading, leaks no raw account data and clears the old route', async () => {
	let failed = false;
	const reader = createUsageReader({
		clock: () => ms, readCodex: async () => {
			if (failed) throw new Error('private-marker');
			return { rateLimits: { ...gpt(100), credits: { balance: '0' } } };
		}, readGemini: async () => gem(),
	});
	assert.equal((await reader.snapshot()).routing.prefer, 'antigravity');
	failed = true;
	const snapshot = await reader.snapshot(true);
	assert.equal(snapshot.routing.prefer, null);
	assert.equal(snapshot.accounts[0].status, 'unavailable');
	assert.equal(snapshot.accounts[0].balances.length, 0);
	assert.equal(snapshot.accounts[1].windows.length, 2);
	assert.equal(snapshot.accounts[2].windows.length, 0);
	assert.doesNotMatch(JSON.stringify(snapshot), /private-marker/);
});

test('Startup account notice retains an in-flight request, later account updates invalidate it', async () => {
	let n = 0;
	const reader = createUsageReader({
		clock: () => ms, readCodex: async () => { n++; return { rateLimits: gpt() }; }, readGemini: async () => gem(),
	});
	const first = reader.snapshot();
	reader.invalidate({ initial: true });
	const result = await first;
	assert.equal(result, await reader.snapshot());
	assert.equal(n, 1);
	const refresh = reader.snapshot(true);
	reader.invalidate();
	await refresh;
	assert.notEqual(result, await reader.snapshot());
	assert.equal(n, 3);
});
