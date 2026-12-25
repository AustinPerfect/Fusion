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
	function details(row: ActivityRow) {
		return [...new Set([...(row.commands ?? []), ...(row.paths ?? []), ...(row.queries ?? []), ...(row.urls ?? []),
			...(row.calls ?? []), row.detail, row.script].filter(Boolean))].join('\n');
	}
</script>

{#if entries.length || files.length}
	{@const Icon = types[category(entries[0] ?? {id:''})].icon}
	<details class="activity-group">
		<summary><Icon size={15} strokeWidth={1.7}/>{#if model}<span class="owner" title={model}>{model}</span>{/if}<span class="label" title={headline}>{headline}</span>
			{#if duration}<small>{duration}</small>{/if}<ChevronRight size={14}/></summary>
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
	.activity-group { min-width:0;max-width:100%;font-size:13.5px;line-height:1.6;color:var(--fusion-chat-quiet,hsl(var(--muted-foreground)));container-type:inline-size; }
	summary,.file { display:flex;align-items:center;min-width:0;gap:7px;list-style:none;padding-block:4px; }
	summary { cursor:pointer; width:fit-content; max-width:100%; border-radius:5px; }
	summary:focus-visible { outline:2px solid hsl(var(--ring));outline-offset:3px; }
	summary:hover { color:hsl(var(--foreground)); }
	summary::-webkit-details-marker { display:none; }
	summary :global(svg) { flex:none; }
	details[open] > summary > :global(svg:last-child) { transform:rotate(90deg); }
	.owner,.label { white-space:nowrap;text-overflow:ellipsis;overflow:hidden;min-width:0; }
	.owner { max-width:min(48cqw, 235px);flex:none;font-size:13px;font-weight:550;color:var(--fusion-chat-quiet,inherit); }
	.task { margin:4px 0 9px; font-size:13px;color:hsl(var(--foreground));overflow-wrap:anywhere; }
	.label { white-space:pre; }
	.steps { margin:6px 0 4px 7px;padding-left:16px;border-left:1px solid hsl(var(--border));min-width:0; }
	.step { min-width:0;margin:5px 0; }
	pre { margin:3px 0 9px 20px;padding:9px 12px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto;background:hsl(var(--muted));border-radius:9px;color:hsl(var(--foreground));font:12px/1.65 ui-monospace,monospace; }
	small,a { flex:none;font-size:12px; }
	a { display:inline-block;padding:3px 0; }
	a:hover { text-decoration:underline; }
	.added { color:#238747; }.failure { color:#bd4747; }
	:global(.dark) .added { color:#82c495; }:global(.dark) .failure { color:#ff8484; }
</style>
