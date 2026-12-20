import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { listChats, sendChatMessage } from './chats.mjs';
import { store, WORKER_DEFINITIONS } from './state.mjs';
import { invalid, localTime, nextCron, onceAt } from './schedule-clock.mjs';

const activeTurn = (turn) => ['running', 'queued'].includes(turn.status);
const iso = (value) => value == null ? null : new Date(value).toISOString();
const defaultZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const countSql = `SELECT s.*, count(r.id) AS run_count, max(r.created) AS last_run
	FROM schedules s LEFT JOIN runs r ON r.schedule_id = s.id`;

function textField(value, limit, name, required = true) {
	if (value == null && !required) return '';
	if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) throw invalid('请填写有效的' + name + '（上限 ' + limit + ' 字）。');
	return value.trim();
}

function summary(row) {
	return {
		...JSON.parse(row.config), id: row.id, enabled: Boolean(row.enabled),
		created_at: iso(row.created), next_run: iso(row.next_due), run_count: row.run_count, last_run: iso(row.last_run),
	};
}

function runView(row) {
	return {
		id: row.id, reason: row.reason, status: row.status, scheduled_at: iso(row.due), created_at: iso(row.created),
		finished_at: iso(row.finished), conversation_id: row.conversation, turn_id: row.turn_id, error: row.error,
	};
}

const defaultBackend = {
	validateTarget(id) {
		if (!store.state.conversations.some((row) => row.id === id && !row.trashAt)) throw invalid('目标对话不存在或已移除。', 404);
	},
	busy: (id) => store.state.chatRooms[id]?.turns.some(activeTurn),
	lookup: (id, key) => store.state.chatRooms[id]?.turns.find((turn) => turn.clientId === key),
	send: (id, prompt, key, worker) => sendChatMessage(id, { prompt, clientId: key }, { worker, allowQueue: false }),
	changed: () => store.bumpRevision('schedules'),
};

export class LocalScheduler {
	constructor(db, backend = defaultBackend, clock = Date.now) {
		this.db = db;
		this.backend = backend;
		this.clock = clock;
		db.exec(`PRAGMA busy_timeout = 2000;
			CREATE TABLE IF NOT EXISTS schedules (
				id TEXT PRIMARY KEY, create_key TEXT UNIQUE, config TEXT NOT NULL, enabled INTEGER NOT NULL,
				created INTEGER NOT NULL, next_due INTEGER, archived INTEGER NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS runs (
				id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, occurrence TEXT NOT NULL,
				reason TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL, finished INTEGER,
				conversation TEXT NOT NULL, worker TEXT, prompt TEXT NOT NULL,
				status TEXT NOT NULL, turn_id TEXT, error TEXT, UNIQUE(schedule_id, occurrence)
			);
			CREATE INDEX IF NOT EXISTS schedule_due ON schedules(enabled, next_due);
			CREATE INDEX IF NOT EXISTS schedule_runs_status ON runs(status, created);`);
	}

	transaction(fn) {
		this.db.exec('BEGIN IMMEDIATE');
		try {
			const value = fn();
			this.db.exec('COMMIT');
			return value;
		} catch (error) {
			this.db.exec('ROLLBACK');
			throw error;
		}
	}

	get(id) {
		const row = this.db.prepare(countSql + ' WHERE s.archived = 0 AND s.id = ? GROUP BY s.id').get(id);
		if (!row) throw invalid('找不到此定时任务。', 404);
		return summary(row);
	}

	list(params) {
		const agent = params.get('agent_id');
		const enabled = params.get('enabled');
		return this.db.prepare(countSql + ' WHERE s.archived = 0 GROUP BY s.id ORDER BY s.created DESC').all().map(summary)
			.filter((s) => (!agent || s.agent_id === agent || (agent === 'codex-orchestrator' && s.agent_id === 'codex-worker'))
				&& (!enabled || s.enabled === (enabled === 'true'))
				&& (params.get('include_completed_once') === 'true' || s.schedule_type !== 'once' || !s.run_count));
	}

	history(id) {
		this.get(id);
		return this.db.prepare('SELECT * FROM runs WHERE schedule_id = ? ORDER BY created DESC, rowid DESC LIMIT 50').all(id).map(runView);
	}

	config(input, old) {
		if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('请填写定时任务配置。');
		if (input.quota_gate || input.continuation_task_id) throw invalid('此调度器支持投递到 Fusion 对话。请移除额度门槛或旧任务续办编号。');
		const values = { ...old, ...input };
		const name = textField(values.name, 160, '任务名称');
		const title = textField(values.title, 6500, '任务内容');
		const description = textField(values.description, 1000, '说明', false) || null;
		const timezone = values.timezone ?? defaultZone;
		const rawWorker = values.agent_id || null;
		const agent_id = rawWorker === 'codex-orchestrator' ? 'codex-worker' : rawWorker;
		if (agent_id && !WORKER_DEFINITIONS.some((worker) => worker.id === agent_id && worker.role === 'worker')) throw invalid('请选择可用的执行节点。');
		const conversation_id = values.conversation_id;
		if (!conversation_id || (conversation_id === 'conv-codex-main' && old?.conversation_id !== conversation_id)) throw invalid('请选择要接收结果的对话。');
		this.backend.validateTarget(conversation_id);
		const schedule_type = values.schedule_type ?? 'cron';
		if (!['once', 'cron'].includes(schedule_type)) throw invalid('请选择单次或周期任务。');
		let due, cron = '', run_at = null;
		if (schedule_type === 'once') {
			if (input.delay_seconds !== undefined) {
				if (typeof input.delay_seconds !== 'number' || !Number.isSafeInteger(input.delay_seconds) || input.delay_seconds <= 0 || input.delay_seconds > 315_576_000) throw invalid('延迟时间必须是正整数秒。');
				due = onceAt(iso(this.clock() + input.delay_seconds * 1000), timezone);
			} else due = onceAt(values.run_at, timezone);
			run_at = iso(due);
			if (due <= this.clock() && (!old || run_at !== old.run_at)) throw invalid('单次运行时间应晚于现在。');
		} else {
			cron = textField(values.cron, 180, 'Cron');
			due = nextCron(cron, timezone, this.clock());
		}
		return { due, config: { name, title, description, timezone, conversation_id, agent_id, schedule_type, cron, run_at } };
	}

	create(input) {
		const createKey = input?.clientId == null ? null : textField(input.clientId, 100, '操作编号');
		const result = this.transaction(() => {
			const prior = createKey && this.db.prepare('SELECT id FROM schedules WHERE create_key = ?').get(createKey);
			if (prior) return this.get(prior.id);
			const { due, config } = this.config(input);
			const id = randomUUID();
			this.db.prepare('INSERT INTO schedules(id, create_key, config, enabled, created, next_due) VALUES(?,?,?,1,?,?)')
				.run(id, createKey, JSON.stringify(config), this.clock(), due);
			return this.get(id);
		});
		this.backend.changed();
		return result;
	}

	edit(id, body) {
		const old = this.get(id);
		if (old.schedule_type === 'once' && old.run_count) throw invalid('已执行的单次任务无法修改。', 409);
		const { config, due } = this.config(body, old);
		const timingChanged = ['schedule_type', 'cron', 'run_at', 'timezone'].some((key) => config[key] !== old[key]);
		const next = old.enabled ? (timingChanged ? due : Date.parse(old.next_run)) : null;
		this.db.prepare('UPDATE schedules SET config = ?, next_due = ? WHERE id = ?').run(JSON.stringify(config), next, id);
		this.backend.changed();
		return this.get(id);
	}

	setEnabled(id, enabled, archive = false) {
		const old = this.get(id);
		if (enabled && old.schedule_type === 'once' && old.run_count) throw invalid('已执行的单次任务不能再次启用。', 409);
		if (!archive && old.enabled === enabled) return old;
		const next = enabled ? (old.schedule_type === 'once' ? Date.parse(old.run_at) : nextCron(old.cron, old.timezone, this.clock())) : null;
		this.transaction(() => {
			this.db.prepare('UPDATE schedules SET enabled = ?, next_due = ?, archived = ? WHERE id = ?').run(+enabled, next, +archive, id);
			if (!enabled) this.db.prepare("UPDATE runs SET status='cancelled', finished=? WHERE schedule_id=? AND status='waiting'").run(this.clock(), id);
		});
		this.backend.changed();
		return archive ? {} : this.get(id);
	}

	enqueue(id, reason, requestKey) {
		return this.transaction(() => {
			const now = this.clock();
			const schedule = this.get(id);
			const timed = reason === 'scheduled';
			const due = timed ? Date.parse(schedule.next_run) : now;
			const occurrence = schedule.schedule_type === 'once' ? 'once' : timed ? 'time:' + due : 'manual:' + requestKey;
			const prior = this.db.prepare('SELECT * FROM runs WHERE schedule_id = ? AND occurrence = ?').get(id, occurrence);
			if (prior) return prior;
			if (timed && (!schedule.enabled || !Number.isFinite(due) || due > now)) return null;
			const outstanding = this.db.prepare("SELECT * FROM runs WHERE schedule_id=? AND status IN ('waiting','dispatching','running') ORDER BY created DESC LIMIT 1").get(id);
			if (timed || schedule.schedule_type === 'once') {
				const repeating = schedule.schedule_type === 'cron';
				const next = repeating ? nextCron(schedule.cron, schedule.timezone, now) : null;
				this.db.prepare('UPDATE schedules SET next_due=?, enabled=? WHERE id=?').run(next, +repeating, id);
			}
			// Due slots coalesce while one instance is still waiting or working.
			if (outstanding) {
				if (!timed) throw invalid('该任务已经在等待或执行，请查看运行记录。', 409);
				return outstanding;
			}
			const runId = randomUUID();
			const stamp = localTime(due, schedule.timezone);
			const prompt = [schedule.title, schedule.description].filter(Boolean).join('\n\n')
				.replace(/\{(date|time)\}/g, (_, key) => stamp[key]).slice(0, 8000);
			this.db.prepare(`INSERT INTO runs(id,schedule_id,occurrence,reason,due,created,conversation,worker,prompt,status)
				VALUES(?,?,?,?,?,?,?,?,?,'waiting')`).run(runId, id, occurrence, reason, due, now, schedule.conversation_id, schedule.agent_id, prompt);
			return this.db.prepare('SELECT * FROM runs WHERE id=?').get(runId);
		});
	}

	refresh(run, recovering) {
		const key = 'schedule-' + run.id;
		const turn = this.backend.lookup(run.conversation, key);
		if (!turn && !recovering) return false;
		const status = turn ? (activeTurn(turn) ? 'running' : turn.status) : 'interrupted';
		if (run.status === status && run.turn_id === turn?.id) return false;
		const error = turn?.error || (turn ? null : '服务重启，未能确认该次执行的结果。');
		this.db.prepare('UPDATE runs SET status=?,turn_id=?,error=?,finished=? WHERE id=?')
			.run(status, turn?.id || null, error, status === 'running' ? null : this.clock(), run.id);
		return true;
	}

	dispatch(run) {
		if (this.backend.busy(run.conversation)) return false;
		// The durable claim precedes any side effects. An ambiguous crash is reported instead of replayed.
		const claimed = this.db.prepare("UPDATE runs SET status='dispatching' WHERE id=? AND status='waiting'").run(run.id);
		if (!claimed.changes) return false;
		try {
			this.backend.validateTarget(run.conversation);
			const turn = this.backend.send(run.conversation, run.prompt, 'schedule-' + run.id, run.worker);
			this.db.prepare("UPDATE runs SET status='running', turn_id=? WHERE id=?").run(turn.id, run.id);
		} catch (error) {
			this.db.prepare("UPDATE runs SET status='failed', error=?, finished=? WHERE id=?").run(String(error.message).slice(0, 600), this.clock(), run.id);
		}
		return true;
	}

	tick(recovering = false) {
		let changed = false;
		for (const run of this.db.prepare("SELECT * FROM runs WHERE status IN ('running','dispatching')").all()) {
			if (this.refresh(run, recovering)) changed = true;
		}
		const due = this.db.prepare('SELECT id FROM schedules WHERE enabled=1 AND archived=0 AND next_due<=? ORDER BY next_due LIMIT 100').all(this.clock());
		for (const row of due) {
			if (this.enqueue(row.id, 'scheduled')) changed = true;
		}
		for (const run of this.db.prepare("SELECT * FROM runs WHERE status='waiting' ORDER BY created,rowid").all()) {
			if (this.dispatch(run)) changed = true;
		}
		if (changed) this.backend.changed();
	}

	trigger(id, clientId) {
		const key = clientId == null ? randomUUID() : textField(clientId, 100, '操作编号');
		const run = this.enqueue(id, 'manual', key);
		if (run.status === 'waiting') this.dispatch(run);
		this.backend.changed();
		const fresh = this.db.prepare('SELECT * FROM runs WHERE id=?').get(run.id);
		return { ...runView(fresh), title: this.get(id).name };
	}
}

let instance, timer;
function scheduler() {
	if (!instance) {
		const directory = process.env.FUSION_DATA_DIR || path.join(os.homedir(), '.fusion-hub');
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		instance = new LocalScheduler(new DatabaseSync(path.join(directory, 'schedules.sqlite')));
	}
	return instance;
}

export function startScheduler() {
	if (timer) return;
	const tick = (recovering = false) => {
		try { scheduler().tick(recovering); }
		catch (error) { console.error('[fusion-scheduler]', error.message); }
	};
	tick(true);
	timer = setInterval(tick, 5_000);
	timer.unref();
}

export async function handleScheduleRoutes(req, res, url, { sendJson, readJsonBody }) {
	if (url.pathname !== '/api/schedules' && !url.pathname.startsWith('/api/schedules/')) return false;
	const [id, action, ...extra] = url.pathname.slice('/api/schedules'.length).split('/').filter(Boolean);
	try {
		if (extra.length) throw invalid('未知定时任务接口。', 404);
		const service = scheduler();
		let value, status = 200;
		if (!id && req.method === 'GET') value = service.list(url.searchParams);
		else if (id === 'targets' && !action && req.method === 'GET') value = listChats(url.searchParams.get('q') || '', false, undefined, 100);
		else if ((!id || id === 'once') && !action && req.method === 'POST') {
			const body = await readJsonBody(req);
			value = service.create(id === 'once' ? { ...body, schedule_type: 'once' } : body);
			status = 201;
		} else if (id && !action && req.method === 'GET') value = service.get(id);
		else if (id && !action && req.method === 'PATCH') value = service.edit(id, await readJsonBody(req));
		else if (id && !action && req.method === 'DELETE') value = service.setEnabled(id, false, true);
		else if (id && action === 'runs' && req.method === 'GET') value = service.history(id);
		else if (id && ['enable', 'disable'].includes(action) && req.method === 'POST') value = service.setEnabled(id, action === 'enable');
		else if (id && action === 'trigger' && req.method === 'POST') { value = service.trigger(id, (await readJsonBody(req))?.clientId); status = 202; }
		else throw invalid('此定时任务操作不可用。', 405);
		sendJson(res, status, value);
	} catch (error) {
		sendJson(res, error.status || 500, { error: error.status ? error.message : '定时任务存储暂不可用。' });
		if (!error.status) console.error('[fusion-scheduler]', error.message);
	}
	return true;
}
