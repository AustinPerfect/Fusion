<script module lang="ts">
	import type { FusionActivity } from './FusionActivityLog.svelte';
	export type ActivityRow = Partial<FusionActivity> & {
		id: string; note?: string; detail?: string; added?: number; removed?: number;
	};
	export function readableModel(model: string) {
		const names: Record<string, string> = {
			'person-deepseek-v4-1-flash-261017': 'DeepSeek V4.1 Flash',
			'person-deepseek-v4-pro-ga-260813': 'DeepSeek V4 Pro', 'person-qwen4-max': 'Qwen 4 Max',
			'codex-worker': 'Codex', 'codex-orchestrator': 'Codex', 'antigravity': 'Antigravity', 'deepseek-v4-1-flash': 'DeepSeek',
		};
		const gemini = /^gemini-4-(neon|hydrogen|carbon)-(low|medium|high|xhigh)$/.exec(model);
		if (gemini) return 'Gemini 4 ' + gemini[1][0].toUpperCase() + gemini[1].slice(1);
		return names[model] || model.replace(/^gpt-/, 'GPT-').replace(/-(sol|astra|terra|luna)$/, (s) => ' ' + s[1].toUpperCase() + s.slice(2));
	}
</script>

<script lang="ts">
	import { BookOpen, ChevronRight, FilePenLine, Globe, Plug, SquareTerminal, Wrench } from '@lucide/svelte';
	import { t } from '$lib/i18n.svelte';

	let { model, task = '', headlineText = '', activities = [], proxy = [], files = [], href = '', live = false, duration = '' }:
		{ model: string; task?: string; headlineText?: string; activities?: ActivityRow[]; proxy?: ActivityRow[]; files?: string[]; href?: string; live?: boolean; duration?: string } = $props();

	const types = $derived({
		file_write: { label: t('修改文件', 'edited files'), icon: FilePenLine },
		file_read: { label: t('读取文件', 'read files'), icon: BookOpen },
		command: { label: t('运行命令', 'ran commands'), icon: SquareTerminal },
		plugin: { label: t('调用插件', 'used plugins'), icon: Plug },
		web: { label: t('搜索网页', 'searched web'), icon: Globe },
		tool: { label: t('使用工具', 'used tools'), icon: Wrench },
	});
	const category = (row: ActivityRow) => (Object.keys(types) as (keyof typeof types)[]).find(k => row.categories?.includes(k)) || 'tool';
	const filename = (path: string) => path.split(/[\\/]/).at(-1) || path;
	const failed = (row: ActivityRow) => ['failed','error','declined','cancelled'].includes(row.status || '');
	const working = (row: ActivityRow) => ['inProgress','running','requested'].includes(row.status || '');
	const entries = $derived.by(() => {
		const key = (r: ActivityRow) => JSON.stringify([category(r),r.commands?.[0] || r.paths?.[0] || r.queries?.[0] || [r.plugin,r.tool]]);
		const seen = new Map<string,number>();
		for (const row of activities) seen.set(key(row), (seen.get(key(row)) || 0) + 1);
		const rest = proxy.filter(row => {
			const n = seen.get(key(row)) || 0;
			if (n) seen.set(key(row), n - 1);
			return !n;
		});
		return [...activities,...rest].sort((a,b) => (a.at || '').localeCompare(b.at || ''));
	});
	const headline = $derived.by(() => {
		if (headlineText) return headlineText;
		const labels = [...new Set(entries.map(row => types[category(row)].label))];
		const writeLabel = types.file_write.label;
		if (files.length && !labels.includes(writeLabel)) labels.push(writeLabel);
		const prefix = live && entries.some(working) ? t('正在', 'Running · ') : entries.some(failed) ? '' : t('已', '');
		return prefix + labels.join(t('、', ', '));
	});
	function summary(row: ActivityRow) {
		if (row.note) return row.note;
		const kind = category(row);
		const subject = kind.startsWith('file_') && row.paths?.length ? row.paths.map(filename).join('、')
			: row.commands?.[0] || row.queries?.[0] || row.browserAction || [row.plugin,row.tool].filter(Boolean).join(' · ');
		return types[kind].label + (subject ? '  ' + subject : '');
	}
	const toolChips = $derived.by(() => {
		const seen = new Set<string>();
		const chips: { key: string; kind: keyof typeof types; text: string; active: boolean; failed: boolean }[] = [];
		for (const row of entries) {
			const kind = category(row);
			const text = kind.startsWith('file_') && row.paths?.length
				? filename(row.paths[0])
				: row.plugin || row.tool || (row.commands?.[0] ? row.commands[0].split(/\s+/)[0] : '') || types[kind].label;
			const key = `${kind}:${text}`;
			if (!text || seen.has(key)) continue;
			seen.add(key);
			chips.push({ key, kind, text: text.slice(0, 28), active: live && working(row), failed: failed(row) });
			if (chips.length >= 5) break;
		}
		for (const file of files) {
			if (chips.length >= 5) break;
			const name = filename(file);
			const key = `file_write:${name}`;
			if (seen.has(key)) continue;
			seen.add(key);
			chips.push({ key, kind: 'file_write', text: name.slice(0, 28), active: false, failed: false });
		}
		return chips;
	});
	function details(row: ActivityRow) {
		return [...new Set([...(row.commands ?? []), ...(row.paths ?? []), ...(row.queries ?? []), ...(row.urls ?? []),
			...(row.calls ?? []), row.detail, row.script].filter(Boolean))].join('\n');
	}
</script>

{#if entries.length || files.length}
	{@const Icon = types[category(entries[0] ?? {id:''})].icon}
	<details class="activity-group" class:is-live={live && entries.some(working)}>
		<summary>
			{#if live && entries.some(working)}
				<i class="trace-pulse" aria-hidden="true"></i>
			{:else}
				<Icon size={14} strokeWidth={1.75}/>
			{/if}
			{#if model}<span class="owner" title={model}>{model}</span>{/if}
			<span class="label" title={headline}>{headline}</span>
			{#if duration}<small class="trace-dur">{duration}</small>{/if}
			<ChevronRight size={13.5}/>
		</summary>
		{#if toolChips.length > 0 && (live || toolChips.length <= 5)}
			<div class="tool-chips" aria-label={t('工具与文件摘要', 'Tool chips')}>
				{#each toolChips as chip (chip.key)}
					{@const ChipIcon = types[chip.kind].icon}
					<span class="tool-chip" class:active={chip.active} class:failed={chip.failed}>
						<ChipIcon size={11.5} strokeWidth={1.8} />
						<span>{chip.text}</span>
					</span>
				{/each}
			</div>
		{/if}
		<div class="steps">
			{#if task}<div class="task">{task}</div>{/if}
			{#each entries as row}
				{@const RowIcon = types[category(row)].icon}
				{@const body = details(row)}
				<details class="step">
					<summary title={summary(row)}>
						<RowIcon size={14} strokeWidth={1.7}/><span class="sr-only">{model}</span>
						<span class="label">{summary(row)}</span>
						{#if row.added || row.removed}<small class="added">+{row.added || 0}</small><small class="failure">−{row.removed || 0}</small>{/if}
						{#if failed(row)}<small class="failure">{row.status === 'cancelled' ? '已取消' : '失败'}</small>
						{:else if working(row) && live}<small>执行中</small>{/if}
						<ChevronRight size={13}/>
					</summary>
					<pre>{model}{row.at ? ' · ' + new Date(row.at).toLocaleTimeString('zh-CN') : ''}{'\n'}{body || row.tool || summary(row)}</pre>
				</details>
			{/each}
			{#each files.filter(file => !entries.some(row => row.paths?.includes(file))) as file}
				<div class="file" title={file}><FilePenLine size={14}/>修改文件 {filename(file)}</div>
			{/each}
			{#if href}<a {href}>查看任务详情</a>{/if}
		</div>
	</details>
{/if}

<style>
	.activity-group { min-width:0;max-width:100%;font-size:13px;line-height:1.55;color:var(--fusion-chat-quiet,hsl(var(--muted-foreground)));container-type:inline-size; }
	summary,.file { display:flex;align-items:center;min-width:0;gap:6px;list-style:none;padding-block:3px; }
	summary { cursor:pointer; width:fit-content; max-width:100%; border-radius:6px; transition:color 120ms ease; }
	summary:focus-visible { outline:2px solid hsl(var(--ring));outline-offset:3px; }
	summary:hover { color:hsl(var(--foreground)); }
	summary::-webkit-details-marker { display:none; }
	summary :global(svg) { flex:none; opacity:.82; }
	details[open] > summary > :global(svg:last-child) { transform:rotate(90deg); }
	.trace-pulse { width:7px;height:7px;border-radius:999px;background:var(--fusion-brand,hsl(var(--primary)));flex:none;animation:trace-breathe 1.6s ease-in-out infinite; }
	@keyframes trace-breathe { 0%,100% { opacity:.38;transform:scale(.92); } 50% { opacity:1;transform:scale(1.08); } }
	.trace-dur { font-variant-numeric:tabular-nums;opacity:.75; }
	.tool-chips { display:flex;flex-wrap:wrap;gap:5px;margin:2px 0 4px 20px; }
	.tool-chip { display:inline-flex;align-items:center;gap:4px;max-width:190px;padding:2px 7px;border-radius:999px;font-size:11px;line-height:1.4;color:var(--fusion-chat-quiet,hsl(var(--muted-foreground)));background:var(--fusion-chat-wash,hsl(var(--muted) / .55));border:1px solid var(--fusion-chat-line,hsl(var(--border))); }
	.tool-chip span { overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
	.tool-chip.active { color:var(--fusion-brand,hsl(var(--primary)));border-color:color-mix(in srgb, var(--fusion-brand,hsl(var(--primary))) 40%, transparent); }
	.tool-chip.failed { color:#bd4747;border-color:color-mix(in srgb, #bd4747 35%, transparent); }
	:global(.dark) .tool-chip.failed { color:#ff8484;border-color:color-mix(in srgb, #ff8484 35%, transparent); }
	.owner,.label { white-space:nowrap;text-overflow:ellipsis;overflow:hidden;min-width:0; }
	.owner { max-width:min(48cqw, 235px);flex:none;font-size:12.5px;font-weight:560;color:var(--fusion-chat-quiet,inherit); }
	.task { margin:4px 0 8px; font-size:12.5px;color:hsl(var(--foreground));overflow-wrap:anywhere; }
	.label { white-space:pre; }
	.steps { margin:5px 0 4px 7px;padding-left:15px;border-left:1px solid var(--fusion-chat-line,hsl(var(--border)));min-width:0; }
	.step { min-width:0;margin:5px 0; }
	pre { margin:3px 0 9px 20px;padding:9px 12px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto;background:hsl(var(--muted));border-radius:9px;color:hsl(var(--foreground));font:12px/1.65 ui-monospace,monospace; }
	small,a { flex:none;font-size:12px; }
	a { display:inline-block;padding:3px 0; }
	a:hover { text-decoration:underline; }
	.added { color:#238747; }.failure { color:#bd4747; }
	:global(.dark) .added { color:#82c495; }:global(.dark) .failure { color:#ff8484; }
</style>
