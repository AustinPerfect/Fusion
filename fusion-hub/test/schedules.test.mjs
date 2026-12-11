import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { nextCron, onceAt } from '../src/schedule-clock.mjs';

test('wall schedules use the selected time zone and run once across DST transitions', () => {
	const zone = 'America/New_York';
	const next = (cron, from) => new Date(nextCron(cron, zone, Date.parse(from))).toISOString();
	assert.equal(next('30 2 * * *', '2025-03-08T08:00:00Z'), '2025-03-10T06:30:00.000Z');
	assert.equal(next('30 1 * * *', '2025-11-02T05:25:00Z'), '2025-11-02T05:30:00.000Z');
	assert.equal(next('30 1 * * *', '2025-11-02T05:31:00Z'), '2025-11-03T06:30:00.000Z');
	assert.equal(next('0 9 * * 1,3,5', '2025-11-07T15:00:00Z'), '2025-11-10T14:00:00.000Z');
	assert.equal(next('*/15 9-10 * * 1-5', '2025-11-10T14:10:01Z'), '2025-11-10T14:15:00.000Z');
	assert.equal(onceAt('2026-12-11T09:20', 'Asia/Shanghai'), Date.parse('2026-12-11T01:20:00Z'));
	assert.throws(() => onceAt('2025-03-09T02:30', zone), /本地时间/);
	assert.throws(() => next('0 9 31 2 *', '2025-01-01T00:00:00Z'), /没有满足/);
});

test('durable timing, catch-up, isolated conversation, manual idempotence and crash ambiguity', async (t) => {
	const { LocalScheduler } = await import('../src/schedules.mjs');
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	let now = Date.parse('2026-12-11T00:59:59Z'), busy = false, sends = 0;
	const turns = new Map();
	const backend = {
		validateTarget: (id) => assert.equal(id, 'chat-test'),
		busy: () => busy,
		changed: () => {},
		lookup: (id, key) => turns.get(key),
		send: (id, prompt, key, worker) => {
			assert.equal(id, 'chat-test'); assert.equal(worker, 'codex-worker');
			assert.match(prompt, /09:00|08:59/);
			const turn = { id: 'turn-' + (++sends), status: 'running' };
			turns.set(key, turn);
			return turn;
		},
	};
	let service = new LocalScheduler(db, backend, () => now);
	const input = { name: 'daily', title: 'check {date} {time}', cron: '0 9 * * *', timezone: 'Asia/Shanghai',
		conversation_id: 'chat-test', agent_id: 'codex-worker', clientId: 'create-1' };
	const schedule = service.create(input);
	assert.equal(service.create(input).id, schedule.id);
	assert.equal(schedule.next_run, '2026-12-11T01:00:00.000Z');
	service.tick();
	assert.equal(sends, 0);
	now += 1_000; busy = true;
	service.tick(); service.tick();
	assert.equal(service.history(schedule.id).length, 1);
	assert.equal(service.history(schedule.id)[0].status, 'waiting');
	busy = false;
	service.tick(); service.tick();
	assert.equal(sends, 1);
	assert.equal(service.history(schedule.id)[0].status, 'running');
	turns.values().next().value.status = 'completed';
	service.tick();
	assert.equal(service.history(schedule.id)[0].status, 'completed');
	service.setEnabled(schedule.id, false);
	service.tick(); assert.equal(service.get(schedule.id).next_run, null);
	service.setEnabled(schedule.id, true);
	now += 5 * 86_400_000;
	service.tick(); service.tick();
	assert.equal(sends, 2);
	assert.equal(service.get(schedule.id).next_run, '2026-12-17T01:00:00.000Z');
	// An uncertain crash between the durable claim and a chat receipt must never replay.
	turns.clear(); service = new LocalScheduler(db, backend, () => now);
	service.tick(true); service.tick();
	assert.equal(service.history(schedule.id)[0].status, 'interrupted');
	assert.equal(sends, 2);
	const once = service.create({ ...input, name: 'once', schedule_type: 'once', clientId: 'create-2', run_at: '2026-12-17T09:00' });
	const run = service.trigger(once.id, 'button1');
	assert.equal(service.trigger(once.id, 'button1').id, run.id);
	assert.equal(service.trigger(once.id, 'button2').id, run.id);
	assert.equal(service.get(once.id).enabled, false);
	assert.equal(sends, 3);
	assert.throws(() => service.setEnabled(once.id, true), /单次任务/);
});
