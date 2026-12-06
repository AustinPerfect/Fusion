<script lang="ts" module>
	export type FusionActivity = {
		id: string; at: string | null; updatedAt: string | null; status: string; categories: string[];
		tool: string; plugin: string; commands: string[]; paths: string[];
		queries: string[]; urls: string[]; browserAction: string; script: string; calls: string[];
	};
</script>

<script lang="ts">
	import type { Component } from 'svelte';
	import {
		Ban, Check, ChevronDown, CircleAlert, Clock3, Compass, CornerDownLeft,
		FilePenLine, FileText, LoaderCircle, MousePointer2, Plug, Search,
		SquareTerminal, Wrench
	} from '@lucide/svelte';

	let {
		activities = [], proxyActivities = [], inventory = [], configured = [],
		title = '执行活动', changedFiles = [], inline = false,
	}: {
		activities?: FusionActivity[]; proxyActivities?: FusionActivity[]; inventory?: string[];
		configured?: string[]; title?: string; changedFiles?: string[]; inline?: boolean;
	} = $props();

	type KindView = { label: string; icon: Component; badge: string; tone: string };
	type StateView = { label: string; icon: Component; spin?: boolean; classes: string };

	const categories: Record<string, string> = {
		command: '命令', file_read: '文件读取', file_write: '文件改动', web: '网页检索',
		browser: '浏览器', discovery: '发现工具', plugin: '插件 / 集成', tool: '工具',
	};
	const categoryOrder = ['file_write', 'command', 'browser', 'web', 'file_read', 'plugin', 'discovery', 'tool'];

	const kinds: Record<string, KindView> = {
		file_read: { label: '读文件', icon: FileText, tone: 'text-sky-600 dark:text-sky-400', badge: 'bg-sky-500/10' },
		file_write: { label: '改文件', icon: FilePenLine, tone: 'text-amber-600 dark:text-amber-400', badge: 'bg-amber-500/10' },
		command: { label: '运行命令', icon: SquareTerminal, tone: 'text-emerald-600 dark:text-emerald-400', badge: 'bg-emerald-500/10' },
		web: { label: '网页搜索', icon: Search, tone: 'text-violet-600 dark:text-violet-400', badge: 'bg-violet-500/10' },
		browser: { label: '浏览器', icon: MousePointer2, tone: 'text-cyan-600 dark:text-cyan-400', badge: 'bg-cyan-500/10' },
		plugin: { label: '插件 / 集成', icon: Plug, tone: 'text-indigo-600 dark:text-indigo-400', badge: 'bg-indigo-500/10' },
		discovery: { label: '发现工具', icon: Compass, tone: 'text-fuchsia-600 dark:text-fuchsia-400', badge: 'bg-fuchsia-500/10' },
		tool: { label: '通用工具', icon: Wrench, tone: 'text-muted-foreground', badge: 'bg-muted' },
	};

	const states: Record<string, StateView> = {
		running: { label: '执行中', icon: LoaderCircle, spin: true, classes: 'bg-primary/10 text-primary' },
		requested: { label: '已调用', icon: Clock3, classes: 'bg-muted text-muted-foreground' },
		returned: { label: '已返回', icon: CornerDownLeft, classes: 'bg-accent text-accent-foreground' },
		completed: { label: '已完成', icon: Check, classes: 'bg-[hsl(var(--success-tint))] text-[hsl(var(--success))]' },
		error: { label: '失败', icon: CircleAlert, classes: 'bg-destructive/10 text-destructive' },
		failed: { label: '失败', icon: CircleAlert, classes: 'bg-destructive/10 text-destructive' },
		cancelled: { label: '已取消', icon: Ban, classes: 'bg-muted text-muted-foreground' },
	};

	const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

	let entries = $derived([...activities.map((activity) => ({ ...activity, key: 'cli:' + activity.id })),
		...proxyActivities.map((activity) => ({ ...activity, key: 'proxy:' + activity.id }))]
			.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 120));
	let toolsUsed = $derived([...new Set(entries.flatMap((event) => [
		event.plugin ? event.plugin + ' · ' + event.tool : event.tool, ...event.calls,
	]).filter(Boolean))]);

	function kindFor(activity: FusionActivity): KindView {
		const kind = categoryOrder.find((name) => activity.categories.includes(name)) ?? activity.categories[0];
		return kinds[kind] ?? kinds.tool;
	}

	function stateFor(status: string): StateView {
		return states[status] ?? { label: status || '未知', icon: Clock3, classes: 'bg-muted text-muted-foreground' };
	}

	function isLive(status: string) {
		return status === 'running' || status === 'requested';
	}

	function fileName(path: string) {
		return path.replace(/\\/g, '/').split('/').pop() || path;
	}

	function clip(value: string, max = 72) {
		const text = value.replace(/\s+/g, ' ').trim();
		return text.length > max ? text.slice(0, max - 1) + '…' : text;
	}

	function summaryFor(activity: FusionActivity, kind: KindView) {
		if (kind === kinds.file_write && activity.paths.length) {
			const extra = activity.paths.length > 1 ? ` 等 ${activity.paths.length} 个文件` : '';
			return fileName(activity.paths[0]) + extra;
		}
		if (kind === kinds.file_read && activity.paths.length) {
			const extra = activity.paths.length > 1 ? ` 等 ${activity.paths.length} 个文件` : '';
			return fileName(activity.paths[0]) + extra;
		}
		if (kind === kinds.command && activity.commands.length) return clip(activity.commands[0]);
		if (kind === kinds.web && activity.queries.length) {
			const extra = activity.queries.length > 1 ? ` 等 ${activity.queries.length} 项` : '';
			return `「${clip(activity.queries[0], 60)}」` + extra;
		}
		if (kind === kinds.browser) return activity.browserAction || clip(activity.urls[0] || '', 64) || '页面操作';
		if (kind === kinds.plugin) {
			return activity.plugin ? `通过 ${activity.plugin} 调用 ${activity.tool || '工具'}` : `调用 ${activity.tool || '插件工具'}`;
		}
		if (kind === kinds.discovery) return `发现 ${activity.tool || '可用工具'}`;
		return activity.tool || '工具调用';
	}

	function toolLabel(activity: FusionActivity, kind: KindView) {
		if (kind === kinds.plugin) return '';
		return activity.plugin
			? activity.plugin + (activity.tool ? ' · ' + activity.tool : '')
			: activity.tool;
	}

	function hasDetails(activity: FusionActivity) {
		return activity.commands.length > 0 || activity.paths.length > 0 || activity.queries.length > 0
			|| activity.urls.length > 0 || activity.calls.length > 0
			|| !!activity.script || !!activity.browserAction;
	}

	function formatAt(value: string | null) {
		if (!value) return '';
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? '' : timeFormat.format(date);
	}
</script>

{#snippet log()}
	<div class="mt-2 space-y-2">
		{#if inventory.length}
			<details class="text-muted-foreground">
				<summary class="cursor-pointer">会话上报的工具与集成（{inventory.length}）</summary>
				<ul class="mt-1 flex flex-wrap gap-x-2 gap-y-1">
					{#each inventory as tool (tool)}<li class="break-all font-mono">{tool}</li>{/each}
				</ul>
			</details>
		{/if}
		{#if configured.length}
			<details class="text-muted-foreground">
				<summary class="cursor-pointer">本机已配置的集成（{configured.length}）</summary>
				<ul class="mt-1 flex flex-wrap gap-x-2 gap-y-1">
					{#each configured as integration (integration)}<li class="break-all">{integration}</li>{/each}
				</ul>
			</details>
		{/if}
		{#if toolsUsed.length}
			<p class="break-words text-muted-foreground">已调用 · {toolsUsed.join('、')}</p>
		{/if}
		{#if changedFiles.length}<p class="break-words text-muted-foreground">变更文件 · {changedFiles.join('、')}</p>{/if}
		{#if entries.length}
			<ol class="max-h-96 list-none space-y-1.5 overflow-y-auto pr-0.5" aria-label="工具活动">
				{#each entries as entry (entry.key)}
					{@const kind = kindFor(entry)}
					{@const state = stateFor(entry.status)}
					{@const summary = summaryFor(entry, kind)}
					{@const tool = toolLabel(entry, kind)}
					{@const live = isLive(entry.status)}
					{@const detailed = hasDetails(entry)}
					<li class="overflow-hidden rounded-lg border border-border/60 bg-background">
						{#if detailed}
							<details open={live}>
								<summary class="flex cursor-pointer list-none items-center gap-2 px-2 py-1.5 hover:bg-accent/40 [&::-webkit-details-marker]:hidden">
									<span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md {kind.badge} {kind.tone}" aria-hidden="true">
										<kind.icon class="h-3.5 w-3.5" />
									</span>
									<span class="min-w-0 flex-1">
										<span class="flex min-w-0 items-baseline gap-1.5">
											<span class="shrink-0 text-[10.5px] font-medium {kind.tone}">{kind.label}</span>
											<span class="min-w-0 truncate text-[12.5px] font-medium text-foreground" title={summary}>{summary}</span>
										</span>
										<span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
											{#if tool}<span class="min-w-0 truncate font-mono" title={tool}>{tool}</span>{/if}
											{#if entry.at}<time datetime={entry.at} class="shrink-0 tabular-nums">{formatAt(entry.at)}</time>{/if}
										</span>
									</span>
									<span class="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium {state.classes}">
										{#if state.spin}
											<LoaderCircle class="h-2.5 w-2.5 motion-safe:animate-spin" aria-hidden="true" />
										{:else}
											<state.icon class="h-2.5 w-2.5" aria-hidden="true" />
										{/if}
										{state.label}
									</span>
									<ChevronDown class="fusion-activity-chevron h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								</summary>
								<div class="space-y-1 border-t border-border/60 px-2.5 pb-2 pt-1.5 text-[11px] text-muted-foreground">
									{#if entry.categories.length > 1}<p>类别 · {entry.categories.map((name) => categories[name] || name).join(' · ')}</p>{/if}
									{#if entry.browserAction && kind !== kinds.browser}<p>浏览器 · {entry.browserAction}</p>{/if}
									{#if entry.calls.length}<p class="break-words">调用 · {entry.calls.join('、')}</p>{/if}
									{#each entry.commands as command}<pre class="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 p-1.5 font-mono text-[10.5px] leading-relaxed text-foreground">{command}</pre>{/each}
									{#each entry.paths as file}<p class="break-all font-mono">{file}</p>{/each}
									{#each entry.queries as query}<p class="break-words">检索 · {query}</p>{/each}
									{#each entry.urls as url}<p class="break-all">{url}</p>{/each}
									{#if entry.script}<pre class="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 p-1.5 font-mono text-[10.5px] leading-relaxed text-foreground">{entry.script}</pre>{/if}
								</div>
							</details>
						{:else}
							<div class="flex items-center gap-2 px-2 py-1.5">
								<span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md {kind.badge} {kind.tone}" aria-hidden="true">
									<kind.icon class="h-3.5 w-3.5" />
								</span>
								<span class="min-w-0 flex-1">
									<span class="flex min-w-0 items-baseline gap-1.5">
										<span class="shrink-0 text-[10.5px] font-medium {kind.tone}">{kind.label}</span>
										<span class="min-w-0 truncate text-[12.5px] font-medium text-foreground" title={summary}>{summary}</span>
									</span>
									<span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
										{#if tool}<span class="min-w-0 truncate font-mono" title={tool}>{tool}</span>{/if}
										{#if entry.at}<time datetime={entry.at} class="shrink-0 tabular-nums">{formatAt(entry.at)}</time>{/if}
									</span>
								</span>
								<span class="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium {state.classes}">
									{#if state.spin}
										<LoaderCircle class="h-2.5 w-2.5 motion-safe:animate-spin" aria-hidden="true" />
									{:else}
										<state.icon class="h-2.5 w-2.5" aria-hidden="true" />
									{/if}
									{state.label}
								</span>
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		{:else}
			<p class="text-muted-foreground">等待节点上报具体操作。</p>
		{/if}
	</div>
{/snippet}

{#if inline}
	{@render log()}
{:else}
	<details class="mt-1.5 rounded border border-border/70 p-2 text-xs">
		<summary class="cursor-pointer font-medium">{title}{entries.length ? '（' + entries.length + '）' : ''}</summary>
		{@render log()}
	</details>
{/if}

<style>
	details[open] > summary > :global(.fusion-activity-chevron) {
		transform: rotate(180deg);
	}
</style>
