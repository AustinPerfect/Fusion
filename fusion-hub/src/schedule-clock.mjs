const minuteMs = 60_000;
const dayMs = 86_400_000;
const cache = new Map();

export function invalid(message, status = 400) {
	return Object.assign(new Error(message), { status });
}

function formatter(zone) {
	if (typeof zone !== 'string' || !zone || zone.length > 100) throw invalid('请选择有效的 IANA 时区。');
	if (!cache.has(zone)) {
		try {
			const value = new Intl.DateTimeFormat('en-CA', {
				timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
				hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
			});
			if (cache.size >= 100) cache.delete(cache.keys().next().value);
			cache.set(zone, value);
		} catch { throw invalid('无法识别此时区。'); }
	}
	return cache.get(zone);
}

export function localTime(at, zone) {
	const keys = Object.fromEntries(formatter(zone).formatToParts(at).map(({ type, value }) => [type, value]));
	return { date: keys.year + '-' + keys.month + '-' + keys.day, time: keys.hour + ':' + keys.minute };
}

function wallMinute(at, zone) {
	const { date, time } = localTime(at, zone);
	return Date.parse(date + 'T' + time + ':00Z');
}

function offsetsFor(day, zone) {
	return [...new Set([-dayMs, 0, dayMs, 2 * dayMs].map((delta) => wallMinute(day + delta, zone) - (day + delta)))];
}

// For a repeated local minute use its first occurrence; a spring-forward gap has no candidate.
function resolveWallMinute(wall, zone, offsets) {
	const candidates = offsets.map((offset) => wall - offset).sort((a, b) => a - b);
	return candidates.find((instant) => wallMinute(instant, zone) === wall);
}

export function onceAt(value, zone) {
	formatter(zone);
	if (typeof value !== 'string') throw invalid('请填写单次运行时间。');
	if (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) {
		const wall = Date.parse(value + ':00Z');
		if (Number.isFinite(wall) && new Date(wall).toISOString().slice(0, 16) === value) {
			const day = Math.floor(wall / dayMs) * dayMs;
			const instant = resolveWallMinute(wall, zone, offsetsFor(day, zone));
			if (instant !== undefined) return instant;
		}
		throw invalid('该时区没有这个本地时间，请选择另一个时间。');
	}
	if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(value) || !Number.isFinite(Date.parse(value))) throw invalid('请填写有效的运行日期和时间。');
	return Date.parse(value);
}

function field(raw, min, max, sunday = false) {
	const values = new Set();
	for (const part of raw.split(',')) {
		const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
		if (!match) throw invalid('Cron 只支持五个数字字段、列表、范围与步长。');
		const [lower, upper] = match[1].split('-').map(Number);
		const start = match[1] === '*' ? min : lower;
		const end = match[1] === '*' || (upper === undefined && match[2]) ? max : upper ?? lower;
		const step = Number(match[2] ?? 1);
		if (start < min || end > max || start > end || !Number.isSafeInteger(step) || step < 1) throw invalid('Cron 字段超出有效范围。');
		for (let i = start; i <= end; i += step) values.add(sunday && i === 7 ? 0 : i);
	}
	return [...values].sort((a, b) => a - b);
}

export function nextCron(cron, zone, after) {
	if (typeof cron !== 'string' || cron.length > 180) throw invalid('Cron 表达式过长或格式不正确。');
	const parts = cron.trim().split(/\s+/);
	if (parts.length !== 5) throw invalid('请输入五字段 Cron，例如 0 9 * * 1-5。');
	const [mins, hours, days, months, weekdays] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
		.map(([min, max], i) => field(parts[i], min, max, i === 4));
	const firstMinute = wallMinute(after, zone);
	const firstDay = Math.floor(firstMinute / dayMs) * dayMs;
	for (let i = 0; i < 366 * 8; i++) {
		const day = firstDay + i * dayMs;
		const date = new Date(day);
		const dom = days.includes(date.getUTCDate());
		const dow = weekdays.includes(date.getUTCDay());
		if (!months.includes(date.getUTCMonth() + 1)) continue;
		if (parts[2] === '*' || parts[4] === '*' ? !(dom && dow) : !(dom || dow)) continue;
		const offsets = offsetsFor(day, zone);
		for (const hour of hours) {
			for (const minute of mins) {
				const wall = day + (hour * 60 + minute) * minuteMs;
				if (wall < firstMinute) continue;
				const instant = resolveWallMinute(wall, zone, offsets);
				if (instant !== undefined && instant > after) return instant;
			}
		}
	}
	throw invalid('未来八年内没有满足此 Cron 的日期。');
}
