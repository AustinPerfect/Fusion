import type { TimelineEntry } from './codex-native';
import type { ActivityRow } from './components/FusionActivityGroup.svelte';

export type ModelReport = {
	key: string; turnId?: string; at?: string; author: string; model?: string; content: string; live?: boolean;
	sync?: { detail?: string; plugin?: string; files?: string[] };
	run?: { activities?: ActivityRow[]; proxyActivities?: ActivityRow[]; files?: string[]; title?: string };
};

type DisplayRow = TimelineEntry & { actions?: ActivityRow[]; report?: ModelReport };

function action(row: TimelineEntry): ActivityRow {
	const change = row.changes ?? [];
	const lines = change.flatMap(c => c.diff?.split('\n') ?? []);
	const command = row.command || row.itemType === 'commandExecution';
	const category = change.length ? 'file_write' : command ? 'command' : row.itemType === 'webSearch' ? 'web'
		: row.itemType === 'mcpToolCall' ? 'plugin' : 'tool';
	const files = change.map(c => c.path.split('/').at(-1)).join('、');
	return {
		id: row.key, categories: [category], note: files ? row.title + '  ' + files : row.title,
		status: /^退出 (?!0$)/.test(row.status) ? 'failed' : row.status,
		detail: [row.command, row.body, row.status.startsWith('退出 ') ? row.status : ''].filter(Boolean).join('\n'),
		added: lines.filter(l => l.startsWith('+') && !l.startsWith('+++ ')).length,
		removed: lines.filter(l => l.startsWith('-') && !l.startsWith('--- ')).length,
	};
}

// Keep each report beside its own turn. An older turn may be on an unloaded page.
export function nativeTimeline(rows: TimelineEntry[], reports: ModelReport[], older: boolean) {
	const output: DisplayRow[] = [];
	const turns = new Map<string, TimelineEntry[]>();
	for (const row of rows) {
		const group = turns.get(row.turnId) ?? [];
		group.push(row);
		turns.set(row.turnId, group);
	}
	const groups = new Map<string, DisplayRow[]>();
	const tail: DisplayRow[] = [];
	const dated = [...turns.values()].filter(g => g[0].startedAt);
	for (const report of reports) {
		const stamp = Date.parse(report.at || '');
		const nearest = dated.findLast(g => {
			const t = g[0].startedAt!;
			return (t < 1e12 ? t * 1000 : t) <= stamp;
		});
		const turnId = report.turnId || nearest?.[0].turnId || '';
		const row: DisplayRow = { key: 'report:' + report.key, turnId, report, kind: 'assistant',
			title: report.author, model: report.model || report.author, body: report.content, status: '' };
		if (turns.has(turnId)) {
			const group = groups.get(turnId) ?? [];
			group.push(row);
			groups.set(turnId, group);
		} else if (!older || report.live || !turnId && !dated.length) tail.push(row);
	}
	for (const [id, items] of turns) {
		const group = groups.get(id) ?? [];
		const last = items.at(-1);
		for (const row of items) {
			if (row === last && row.kind === 'assistant') output.push(...group);
			if (row.kind !== 'activity') { output.push(row); continue; }
			const prev = output.at(-1);
			if (prev?.actions && prev.turnId === id && prev.model === row.model) prev.actions.push(action(row));
			else output.push({ ...row, actions: [action(row)] });
		}
		if (last?.kind !== 'assistant') output.push(...group);
	}
	return output.concat(tail);
}
