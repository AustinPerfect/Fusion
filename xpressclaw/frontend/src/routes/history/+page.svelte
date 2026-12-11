<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/stores';
	import { Archive, RefreshCw } from '@lucide/svelte';

	type Entry = { id: string; title: string; updatedAt: string; label: string; archived: boolean; messageCount: number; historyStatus?: 'index-only' | 'partial' };
	type ImportJob = {
		status: 'running' | 'completed' | 'failed'; discovered: number; imported: number; existing: number;
		empty: number; unavailable: number; sourceErrors: string[]; updated?: number; deferred?: number;
	};
	type History = { total: number; conversations: Entry[]; job: ImportJob | null; mirror: ImportJob | null; mirrors?: Record<string, ImportJob> };
	type Removed = { id: string; title: string; trashAt: string };

	const endpoint = '/api/fusion/history';
	const pageSize = 40;
	const sourceTitles: Record<string, string> = { codex: 'Codex', 'claude-code': 'Claude Code', antigravity: 'Antigravity', doubao: '豆包 CLI' };
	const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
	let history = $state<History | null>(null);
	let removed = $state<Removed[]>([]);
	let ready = $state(false);
	let loadingRemoved = $state(true);
	let restoring = $state<string | null>(null);
	let trash = $derived($page.url.searchParams.get('view') === 'trash');
	let query = $state('');
	let source = $state('all');
	let offset = $state(0);
	let starting = $state(false);
	let error = $state('');
	let generation = 0;
	let mirrored = $derived(history ? Object.entries({ codex: history.mirror, ...history.mirrors }).flatMap(([provider, job]) =>
		job ? [{ name: sourceTitles[provider] || provider, job }] : []) : []);

	async function load() {
		const requestId = ++generation;
		const params = new URLSearchParams({ q: query, source, offset: String(offset) });
		try {
			const response = await fetch(`${endpoint}?${params}`, { cache: 'no-store' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || '无法读取历史对话。');
			if (requestId === generation) history = result;
		} catch (caught) {
			if (requestId === generation) error = (caught as Error).message;
		}
	}

	async function startImport() {
		starting = true;
		error = '';
		try {
			const response = await fetch(endpoint, {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'all' }),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || '无法启动导入。');
			await load();
		} catch (caught) {
			error = (caught as Error).message;
		} finally {
			starting = false;
		}
	}

	async function loadRemoved() {
		loadingRemoved = true;
		try {
			const response = await fetch('/api/fusion/chats?view=trash', { cache: 'no-store' });
			const data = await response.json();
			if (!response.ok || !Array.isArray(data)) throw new Error(data.error || '无法读取已移除对话。');
			removed = data;
		} catch (caught) { error = (caught as Error).message; }
		finally { loadingRemoved = false; }
	}

	async function restore(id: string) {
		restoring = id;
		error = '';
		try {
			const response = await fetch('/api/fusion/chats/' + encodeURIComponent(id), {
				method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trash: false }),
			});
			if (!response.ok) throw new Error((await response.json()).error || '无法恢复对话。');
			await loadRemoved();
		} catch (caught) { error = (caught as Error).message; }
		finally { restoring = null; }
	}

	function filter() {
		error = '';
		offset = 0;
		void load();
	}

	function turnPage(next: number) {
		offset = next;
		void load();
	}

	onMount(() => {
		ready = true;
		const timer = window.setInterval(() => { if (!trash && !document.hidden) void load(); }, 4_000);
		return () => { clearInterval(timer); generation += 1; };
	});

	$effect(() => {
		const showRemoved = trash;
		if (ready) untrack(() => { if (showRemoved) void loadRemoved(); else void load(); });
	});
</script>

<svelte:head><title>历史对话 · Fusion</title></svelte:head>

<section class="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-7" aria-label="历史对话">
	<header class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h1 class="text-xl font-semibold">{trash ? '已移除对话' : '对话历史'}</h1>
			{#if !trash}<p class="mt-1 text-sm text-muted-foreground">自动跟进 Codex、Claude Code、Antigravity 和豆包 CLI 的本机对话。</p>{/if}
		</div>
		<div class="flex items-center gap-3">
			<a href={trash ? '/history' : '/history?view=trash'} class="inline-flex items-center gap-2 text-sm text-primary hover:underline">
				{#if !trash}<Archive size={15} />{/if}{trash ? '返回对话历史' : '已移除'}
			</a>
			{#if !trash}
			<button type="button" disabled={starting || history?.job?.status === 'running'} onclick={() => void startImport()}
				class="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
				<RefreshCw size={14} />
				{starting || history?.job?.status === 'running' ? '正在导入…' : '一键导入'}
			</button>
			{/if}
		</div>
	</header>

	{#if error}
		<p role="alert" class="text-sm text-destructive">{error}</p>
	{/if}
	{#if trash}
		{#if loadingRemoved && !removed.length}<p class="text-sm text-muted-foreground">正在读取…</p>
		{:else if removed.length}
			<ul class="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
				{#each removed as entry (entry.id)}
					<li class="flex items-center justify-between gap-3 px-4 py-3">
						<div class="min-w-0">
							<a href="/conversations/{entry.id}" class="block truncate text-sm font-medium hover:underline">{entry.title}</a>
							<time datetime={entry.trashAt} class="mt-1 block text-xs text-muted-foreground">{formatDate.format(new Date(entry.trashAt))}</time>
						</div>
						<button type="button" class="shrink-0 rounded border border-border px-2.5 py-1 text-sm hover:bg-accent" disabled={!!restoring}
							onclick={() => void restore(entry.id)}>恢复</button>
					</li>
				{/each}
			</ul>
		{:else}<p class="text-sm text-muted-foreground">暂无已移除对话。</p>{/if}
	{:else}
	{#if mirrored.length}
		<details class="rounded-md border border-border px-3 py-2 text-sm">
			<summary class="cursor-pointer">后台同步状态</summary>
			<ul class="mt-2 space-y-1 text-xs text-muted-foreground">
				{#each mirrored as { name, job } (name)}
					<li>{name} · {job.status === 'running' ? '正在扫描' : job.status === 'failed' ? '待重试' : '最近扫描完成'} · 发现 {job.discovered} 条
						{#if job.deferred} · 待补录 {job.deferred} 条{/if}
						{#if job.unavailable} · 当前无法读取 {job.unavailable} 条{/if}
						{#if job.sourceErrors.length} · {job.sourceErrors.join('、')}{/if}
					</li>
				{/each}
			</ul>
		</details>
	{/if}
	{#if history?.job}
		{@const job = history.job}
		<p role="status" class="rounded-md border border-border px-3 py-2 text-sm">
			{job.status === 'running' ? '正在导入' : job.status === 'completed' ? '导入已完成' : '导入未全部完成'}
			<span class="text-muted-foreground">
				· 发现 {job.discovered} 条 · 新增 {job.imported} 条 · 已收录 {job.existing} 条
				{#if job.updated} · 更新 {job.updated} 条{/if}
				{#if job.empty} · 无可导入消息 {job.empty} 条{/if}
				{#if job.unavailable} · 无法读取 {job.unavailable} 条{/if}
				{#if job.sourceErrors.length} · 来源读取失败 {job.sourceErrors.join('、')}{/if}
			</span>
		</p>
	{/if}

	<form class="flex flex-wrap items-center gap-2" onsubmit={(event) => { event.preventDefault(); filter(); }}>
		<input type="search" bind:value={query} placeholder="搜索对话标题" aria-label="搜索对话标题"
			class="min-w-40 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm" />
		<select value={source} aria-label="按来源筛选" onchange={(event) => { source = event.currentTarget.value; filter(); }} class="rounded-md border border-border bg-background px-2 py-2 text-sm">
			<option value="all">全部来源</option>
			<option value="codex">Codex</option>
			<option value="claude-code">Claude Code</option>
			<option value="antigravity-desktop">Antigravity 桌面版</option>
			<option value="antigravity-cli">Antigravity CLI</option>
			<option value="doubao">豆包 CLI</option>
		</select>
		<button type="submit" class="rounded-md border border-border px-3 py-2 text-sm hover:bg-accent">搜索</button>
	</form>

	{#if !history}
		<p class="text-sm text-muted-foreground">{error ? '可以重试搜索。' : '正在读取…'}</p>
	{:else if history.conversations.length}
		<ul class="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
			{#each history.conversations as entry (entry.id)}
				<li>
					<a href="/conversations/{entry.id}" class="block px-4 py-3 hover:bg-accent">
						<span class="block truncate text-sm font-medium">{entry.title}</span>
						<span class="mt-1 block text-xs text-muted-foreground">
							{entry.label} · {entry.messageCount} 条消息 · {formatDate.format(new Date(entry.updatedAt))}
							{#if entry.historyStatus === 'index-only'} · 已收录，暂无可读消息{:else if entry.historyStatus === 'partial'} · 本机部分历史可读{/if}
							{#if entry.archived} · 原对话已归档{/if}
						</span>
					</a>
				</li>
			{/each}
		</ul>
		<nav class="flex items-center justify-between gap-2 text-sm text-muted-foreground" aria-label="历史对话分页">
			<span>{offset + 1}–{offset + history.conversations.length} / {history.total}</span>
			<div class="flex gap-2">
				<button type="button" disabled={offset === 0} onclick={() => turnPage(Math.max(0, offset - pageSize))}
					class="rounded-md border border-border px-3 py-1 hover:bg-accent disabled:opacity-40">上一页</button>
				<button type="button" disabled={offset + pageSize >= history.total} onclick={() => turnPage(offset + pageSize)}
					class="rounded-md border border-border px-3 py-1 hover:bg-accent disabled:opacity-40">下一页</button>
			</div>
		</nav>
	{:else}
		<p class="text-sm text-muted-foreground">{query || source !== 'all' ? '没有匹配的对话。' : '还没有导入的对话。'}</p>
	{/if}
	{/if}
</section>
