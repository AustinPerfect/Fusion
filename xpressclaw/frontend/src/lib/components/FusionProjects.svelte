<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { Folder, FolderOpen, Inbox, LoaderCircle, MessageSquare, Plus, RefreshCw } from '@lucide/svelte';
	import { subscribeLiveUpdates } from '$lib/liveUpdates';

	type Source = { provider: string; id: string; name?: string; inferred?: boolean };
	type Project = { id: string; name: string; roots: string[]; sources: Source[]; count: number };
	type Session = { id: string; title: string; updatedAt: string; source: string | null; projectId: string | null };
	type Sync = { projects: Project[]; unassigned: number; syncedAt: string | null; error: string | null;
		sources: { provider: string; label: string; available: boolean; error: boolean; projects: number; knownSessions: number }[] };
	type Job = { status: string; imported: number; updated: number; sourceErrors: string[] };
	const endpoint = '/api/fusion/projects';
	const labels: Record<string, string> = { codex: 'Codex', antigravity: 'Antigravity', 'antigravity-desktop': 'Antigravity', 'antigravity-cli': 'Antigravity CLI', doubao: '豆包 CLI', 'claude-code': 'Claude Code' };
	const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
	const date = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
	let catalog = $state<Sync>();
	let sessions = $state<Session[]>([]);
	let error = $state('');
	let syncing = $state(false);
	let job = $state<Job>();
	let moving = $state('');
	let filter = $state('');
	let provider = $state('');
	const counts = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const session of sessions) {
			const name = labels[session.source ?? ''] || 'Fusion';
			counts.set(name, (counts.get(name) || 0) + 1);
		}
		return [...counts].sort((a, b) => b[1] - a[1]);
	});
	let ready = $state(false);
	let readToken = 0;
	const active = $derived($page.url.searchParams.get('project') || catalog?.projects[0]?.id || 'unassigned');
	const selection = $derived(catalog?.projects.find((project) => project.id === active));
	const shown = $derived(sessions.filter((session) =>
		(selection || !provider || (labels[session.source ?? ''] || 'Fusion') === provider) && session.title.toLowerCase().includes(filter.trim().toLowerCase())));

	async function read<T>(url: string, init?: RequestInit): Promise<T> {
		const response = await fetch(url, { cache: 'no-store', ...init });
		const value = await response.json();
		if (!response.ok) throw new Error(value.error || '项目暂时无法读取。');
		return value;
	}

	async function readCatalog() {
		try { catalog = await read<Sync>(endpoint); }
		catch (caught) { if (!catalog) error = (caught as Error).message; }
	}

	async function loadSessions(id: string) {
		const token = ++readToken;
		try {
			const result = await read<{ conversations: Session[] }>(endpoint + '/' + encodeURIComponent(id));
			if (token === readToken) sessions = result.conversations;
		} catch (caught) {
			if (token === readToken) { sessions = []; error = (caught as Error).message; }
		}
	}

	$effect(() => {
		provider = '';
		if (ready) void loadSessions(active);
	});

	onMount(() => {
		ready = true;
		void readCatalog();
		const unsubscribe = subscribeLiveUpdates(['conversations', 'projects'], () => {
			void readCatalog();
			void loadSessions(active);
		}, { fallbackIntervalMs: 4_500 });
		const timer = setInterval(() => {
			if (job?.status === 'running' && !document.hidden) {
				void read<{ job?: Job }>('/api/fusion/history').then((history) => {
					const changed = job?.status !== history.job?.status;
					job = history.job;
					if (changed) { void readCatalog(); void loadSessions(active); }
				}).catch(() => {});
			}
		}, 1800);
		return () => { clearInterval(timer); unsubscribe(); readToken++; };
	});

	async function synchronize() {
		if (syncing) return;
		syncing = true;
		error = '';
		try {
			const result = await read<{ history: Job }>(endpoint + '/sync', { method: 'POST' });
			job = result.history;
			await readCatalog();
			await loadSessions(active);
		} catch (caught) { error = (caught as Error).message; }
		finally { syncing = false; }
	}

	async function move(id: string, project: string) {
		moving = id;
		error = '';
		try {
			await read('/api/fusion/chats/' + encodeURIComponent(id), {
				method: 'PATCH', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ projectId: project || null }),
			});
			await Promise.all([readCatalog(), loadSessions(active)]);
		} catch (caught) { error = (caught as Error).message; }
		finally { moving = ''; }
	}

	function dateOf(value?: string | null, format = date) {
		const parsed = value ? new Date(value) : null;
		return parsed && Number.isFinite(parsed.valueOf()) ? format.format(parsed) : '';
	}
</script>

<div class="project-workspace">
	<header class="project-top">
		<div><h1>项目</h1><p>按原有项目和工作目录整理多模型对话</p></div>
		<button type="button" class="sync-button" disabled={syncing || job?.status === 'running'} onclick={() => void synchronize()}>
			{#if syncing || job?.status === 'running'}<LoaderCircle size={15} class="motion-safe:animate-spin" />正在同步
			{:else}<RefreshCw size={15} />同步项目与对话{/if}
		</button>
	</header>
	{#if error || catalog?.error}<p class="project-alert" role="alert">{error || catalog?.error}</p>{/if}
	<div class="source-row" aria-label="同步来源">
		{#each catalog?.sources ?? [] as source (source.provider)}
			<span class="source-tag" title={source.error ? '来源暂时无法读取' : source.provider === 'doubao' ? '从已知工作目录和配置文件归类' : '读取原生项目目录'}>
				<i class:connected={source.available}></i>{source.label}<span>{source.projects} 个项目</span>
			</span>
		{/each}
		{#if catalog?.syncedAt}<span class="sync-time">最近检查 {dateOf(catalog.syncedAt, clock)}</span>{/if}
	</div>
	{#if job && job.status !== 'running'}
		<p class="project-job" role="status">已导入 {job.imported} 条，更新 {job.updated} 条{job.sourceErrors.length ? ' · 暂时无法读取 ' + job.sourceErrors.join('、') : ''}</p>
	{/if}
	<div class="project-columns">
		<nav class="project-rail" aria-label="项目列表">
			{#each catalog?.projects ?? [] as project (project.id)}
				<a href={'/projects?project=' + encodeURIComponent(project.id)} aria-current={active === project.id ? 'page' : undefined}>
					<Folder size={16} /><span>{project.name}</span><small>{project.count}</small>
				</a>
			{/each}
			<a href="/projects?project=unassigned" aria-current={active === 'unassigned' ? 'page' : undefined}>
				<Inbox size={16} /><span>未归类</span><small>{catalog?.unassigned ?? 0}</small>
			</a>
		</nav>
		<section class="project-content" aria-label="项目对话">
			<header class="project-detail-head">
				<div class="project-heading">
					{#if selection}<FolderOpen size={20} />{:else}<Inbox size={20} />{/if}
					<div>
						<h2>{selection?.name || '未归类'}</h2>
						{#if selection}
							<p>{[...new Set(selection.sources.map((item) => labels[item.provider] ?? item.provider))].join(' · ') || '本机项目'}</p>
						{:else}<p>未找到唯一项目归属，可按来源筛选并手动归类。</p>{/if}
					</div>
				</div>
				{#if selection}<a class="sync-button neutral" href={'/conversations/new?project=' + encodeURIComponent(selection.id)}><Plus size={15} />新建项目对话</a>{/if}
			</header>
			{#if selection?.roots.length}
				<div class="roots" aria-label="工作目录">
					{#each selection.roots as root (root)}<code title={root}>{root}</code>{/each}
				</div>
			{/if}
			<div class="project-list-head">
				<strong>{shown.length} 条对话</strong>
				{#if !selection && counts.length}
					<select aria-label="按来源筛选" bind:value={provider} class="source-filter">
						<option value="">全部来源 · {sessions.length}</option>
						{#each counts as [name, count]}<option value={name}>{name} · {count}</option>{/each}
					</select>
				{/if}
				<input type="search" aria-label="筛选项目对话" placeholder="筛选对话" bind:value={filter} />
			</div>
			{#if shown.length}
				<ul class="session-rows">
					{#each shown as session (session.id)}
						<li>
							<a href={'/conversations/' + encodeURIComponent(session.id)}><MessageSquare size={15} /><span>{session.title}</span></a>
							<span class="provider">{labels[session.source ?? ''] ?? 'Fusion'}</span>
							<time datetime={session.updatedAt}>{dateOf(session.updatedAt)}</time>
							<select aria-label={'更改项目 · ' + session.title} value={session.projectId ?? ''} disabled={moving === session.id}
								onchange={(event) => void move(session.id, event.currentTarget.value)}>
								<option value="">未归类</option>
								{#each catalog?.projects ?? [] as project (project.id)}<option value={project.id}>{project.name}</option>{/each}
							</select>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="empty-project">{!catalog ? '正在读取项目…' : filter ? '没有符合筛选条件的对话。' : '这里暂时没有对话。'}</p>
			{/if}
		</section>
	</div>
</div>

<style>
	.project-list-head { flex-wrap: wrap; gap: 8px; }
	.source-filter { color: inherit; background: var(--fusion-raised, transparent); border: 1px solid hsl(var(--border)); border-radius: 7px; padding: 5px 8px; font-size: 12px; }
	.project-workspace { height: 100%; overflow: auto; padding: 28px 30px; max-width: 1200px; margin: 0 auto; }
	.project-top, .project-detail-head, .project-heading, .project-list-head, .source-row, .source-tag, .sync-button { display: flex; align-items: center; gap: 9px; }
	.project-top, .project-detail-head, .project-list-head { justify-content: space-between; }
	h1 { font-size: 25px; font-weight: 690; }
	h2 { font-size: 18px; font-weight: 650; }
	.project-top p, .project-heading p, .empty-project, .sync-time, .provider, time, .project-job { color: hsl(var(--muted-foreground)); font-size: 12px; }
	.sync-button { padding: 7px 11px; border-radius: 7px; background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); font-size: 12px; white-space: nowrap; }
	.sync-button:disabled { opacity: .53; }
	.sync-button.neutral { border: 1px solid hsl(var(--border)); background: hsl(var(--card)); color: hsl(var(--foreground)); }
	.source-row { flex-wrap: wrap; margin: 16px 0; }
	.source-tag { gap: 5px; padding: 4px 7px; border-radius: 6px; border: 1px solid hsl(var(--border)); font-size: 11px; }
	.source-tag span { color: hsl(var(--muted-foreground)); }
	.source-tag i { width: 6px; height: 6px; background: hsl(var(--muted-foreground) / .4); border-radius: 50%; }
	.source-tag i.connected { background: hsl(var(--primary)); }
	.sync-time { margin-left: auto; }
	.project-columns { display: grid; grid-template-columns: minmax(145px, 215px) minmax(0, 1fr); gap: 16px; border-top: 1px solid hsl(var(--border)); padding-top: 17px; }
	.project-rail a { display: flex; align-items: center; gap: 7px; padding: 9px; border-radius: 7px; font-size: 13px; }
	.project-rail a:hover, .project-rail a[aria-current='page'] { background: hsl(var(--accent)); }
	.project-rail a span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.project-rail a small { color: hsl(var(--muted-foreground)); }
	.project-detail-head { padding: 1px 0 10px; }
	.project-heading > :global(svg) { color: hsl(var(--primary)); flex: none; }
	.roots { display: flex; flex-wrap: wrap; gap: 4px; }
	.roots code { background: hsl(var(--muted)); border-radius: 4px; color: hsl(var(--muted-foreground)); padding: 3px 6px; font-size: 11px; overflow-wrap: anywhere; }
	.project-list-head { margin-top: 16px; padding-bottom: 8px; font-size: 12px; }
	.project-list-head input, .session-rows select { border: 1px solid hsl(var(--border)); background: hsl(var(--card)); padding: 4px 6px; border-radius: 6px; font-size: 11px; min-width: 0; }
	.session-rows li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto minmax(90px, 142px); gap: 10px; align-items: center; min-height: 45px; border-top: 1px solid hsl(var(--border)); font-size: 13px; }
	.session-rows li > a { display: flex; align-items: center; gap: 7px; min-width: 0; }
	.session-rows li > a :global(svg) { color: hsl(var(--muted-foreground)); flex: none; }
	.session-rows li > a span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.session-rows li > a:hover { color: hsl(var(--primary)); }
	.empty-project, .project-job, .project-alert { padding: 8px 0; }
	.project-alert { color: hsl(var(--destructive)); font-size: 12px; }
	@media (max-width: 720px) {
		.project-workspace { padding: 16px; }
		.project-columns { grid-template-columns: minmax(0, 1fr); }
		.project-rail { display: flex; gap: 4px; flex-wrap: wrap; }
		.session-rows li { grid-template-columns: minmax(0, 1fr) minmax(82px, 120px); }
		.session-rows :is(time,.provider) { display: none; }
	}
</style>
