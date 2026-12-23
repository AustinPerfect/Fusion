<script lang="ts">
	import { onMount, tick, type Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		Activity, Archive, CalendarClock, ChevronDown, Cpu, FolderOpen, ListTodo, MessageSquare, Monitor, Moon,
		PanelLeft, Pin, Plus, Puzzle, Search, Settings2, Sun, Terminal, Waypoints, X,
	} from '@lucide/svelte';
	import { getThemePreference, setThemePreference, type ThemePreference } from '$lib/theme';
	import { subscribeLiveUpdates } from '$lib/liveUpdates';
	import '$lib/fusion-desktop.css';
	import FusionQuota from './FusionQuota.svelte';

	type Session = { id: string; title: string; updatedAt: string; source: string | null; projectId: string | null; projectName: string | null; pinned?: boolean; matchSnippet?: string };
	let { children }: { children: Snippet } = $props();
	const routes = [
		{ href: '/projects', label: '项目', icon: FolderOpen },
		{ href: '/plugins', label: '插件', icon: Puzzle },
		{ href: '/history', label: '对话历史', icon: Archive },
		{ href: '/schedules', label: '定时任务', icon: CalendarClock },
	];
	const tools = [
		{ href: '/dashboard', label: '控制面板', icon: Activity },
		{ href: '/models', label: '扩展模型', icon: Cpu },
		{ href: '/workbench', label: 'Codex 工作台', icon: Terminal },
		{ href: '/tasks', label: '任务记录', icon: ListTodo },
		{ href: '/workflows', label: '工作流', icon: Waypoints },
	];
	const sourceNames: Record<string, string> = {
		codex: 'Codex', 'claude-code': 'Claude Code', 'antigravity-desktop': 'Antigravity', 'antigravity-cli': 'Antigravity CLI', doubao: '豆包 CLI',
	};
	let sessions = $state<Session[]>([]);
	let sessionLimit = $state(28), moreSessions = $state(false);
	let query = $state('');
	let loading = $state(true);
	let connected = $state(false), release = $state('');
	let sidebar = $state(false);
	let narrow = $state(false);
	let appearance = $state<ThemePreference>('system');
	let searchInput = $state<HTMLInputElement>();
	let generation = 0;
	let searchDelay: ReturnType<typeof setTimeout>;
	let activePath = $derived($page.url.pathname);
	let activeSection = $derived($page.url.searchParams.get('view') === 'trash' ? '/history?view=trash' : activePath);
	const draftHref = '/conversations/new';
	const groups = $derived.by(() => {
		if (query.trim()) {
			return sessions.length ? [{ id: '__search__', name: '', entries: sessions }] : [];
		}
		const pinned = sessions.filter((row) => row.pinned);
		const categorized = new Map<string, { id: string; name: string; entries: Session[] }>();
		if (pinned.length) categorized.set('__pinned__', { id: '__pinned__', name: '已置顶', entries: pinned });
		for (const row of sessions) {
			if (row.pinned) continue;
			const id = row.projectId || 'unassigned';
			const group = categorized.get(id) ?? { id, name: row.projectName || '未归类', entries: [] };
			group.entries.push(row);
			categorized.set(id, group);
		}
		return [...categorized.values()];
	});

	async function refresh() {
		const id = ++generation;
		try {
			const limit = sessionLimit;
			const params = new URLSearchParams({ q: query.trim(), limit: String(limit + 1) });
			const response = await fetch('/api/fusion/chats?' + params, { cache: 'no-store' });
			const data = await response.json();
			if (!response.ok || !Array.isArray(data)) throw new Error('无法读取会话。');
			if (id !== generation) return;
			sessions = data.slice(0, limit);
			moreSessions = data.length > limit;
			connected = true;
		} catch {
			if (id === generation) connected = false;
		} finally {
			if (id === generation) loading = false;
		}
	}

	onMount(() => {
		void fetch('/api/health', { cache: 'no-store' }).then(r => r.json()).then(info => {
			if (info.release && info.version) release = info.release + ' ' + info.version;
		}).catch(() => {});
		appearance = getThemePreference();
		const media = matchMedia('(max-width: 799px)');
		function adapt() {
			narrow = media.matches;
			sidebar = !narrow;
		}
		adapt();
		media.addEventListener('change', adapt);
		void refresh();
		const unsubscribe = subscribeLiveUpdates(['conversations', 'projects'], refresh, { fallbackIntervalMs: 4_000 });
		return () => {
			media.removeEventListener('change', adapt);
			unsubscribe();
			clearTimeout(searchDelay);
			generation++;
		};
	});

	function search() {
		clearTimeout(searchDelay);
		sessionLimit = 28;
		loading = true;
		generation++;
		searchDelay = setTimeout(() => void refresh(), 140);
	}

	function navigate() {
		if (narrow) sidebar = false;
	}

	async function newChat() {
		if (query) { query = ''; search(); }
		navigate();
		if (activePath === draftHref) {
			await tick();
			document.querySelector<HTMLTextAreaElement>('.fusion-composer textarea')?.focus();
		}
	}

	async function focusSearch() {
		sidebar = true;
		await tick();
		searchInput?.focus();
	}

	function shortcuts(event: KeyboardEvent) {
		if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
		const key = event.key.toLowerCase();
		if (key === 'k' && !event.shiftKey) {
			event.preventDefault();
			void focusSearch();
		} else if (key === 'o' && event.shiftKey) {
			event.preventDefault();
			void goto(draftHref).then(() => newChat());
		} else if (event.key === '\\' && !event.shiftKey) {
			event.preventDefault();
			sidebar = !sidebar;
		}
	}

	function cycleTheme() {
		appearance = appearance === 'system' ? 'light' : appearance === 'light' ? 'dark' : 'system';
		setThemePreference(appearance);
	}

	const themeNames = { system: '跟随系统', light: '浅色', dark: '深色' };
</script>

<svelte:window onkeydown={shortcuts} />

<div class="fusion-desktop" class:fusion-sidebar-open={sidebar}>
	{#if !sidebar}
		<div class="fusion-rail">
			<button type="button" class="fusion-icon-button" onclick={() => (sidebar = true)} aria-label="打开会话侧栏" title="打开会话侧栏"><PanelLeft size={18} /></button>
			<a class="fusion-icon-button" href={draftHref} onclick={() => void newChat()} aria-label="新建对话" title="新建对话"><Plus size={19} /></a>
		</div>
	{/if}
	{#if sidebar}
		{#if narrow}<button type="button" class="fusion-nav-scrim" aria-label="关闭会话侧栏" onclick={() => (sidebar = false)}></button>{/if}
		<aside class="fusion-sidebar" aria-label="Fusion 导航">
			<div class="fusion-brand-row">
				<a class="fusion-brand" href="/projects" onclick={navigate}>
					<span class="fusion-mark" aria-hidden="true"></span>Fusion
				</a>
				<button type="button" class="fusion-icon-button" onclick={() => (sidebar = false)} aria-label="收起会话侧栏" title="收起会话侧栏"><PanelLeft size={17} /></button>
			</div>
			<a class="fusion-new" href={draftHref} aria-current={activePath === draftHref ? 'page' : undefined} onclick={() => void newChat()}>
				<Plus size={16} strokeWidth={1.9} />新建对话
			</a>
			<div class="fusion-search">
				<Search size={15} />
				<input type="search" bind:this={searchInput} bind:value={query} oninput={search} aria-label="搜索会话" placeholder="搜索标题、项目或消息" />
				{#if query}<button type="button" class="fusion-clear" aria-label="清除搜索" onclick={() => { query = ''; search(); searchInput?.focus(); }}><X size={14} /></button>{:else}<kbd>⌘K</kbd>{/if}
			</div>
			<nav class="fusion-section-links" aria-label="主要导航">
				{#each routes as route (route.href)}
					<a class="fusion-nav-item" href={route.href} aria-current={activeSection === route.href ? 'page' : undefined} onclick={navigate}>
						<route.icon size={16} strokeWidth={1.75} />{route.label}
					</a>
				{/each}
			</nav>
			<div class="fusion-sessions">
				<h2>{query.trim() ? '搜索结果' : '最近对话'}</h2>
				{#if !sessions.length}
					<p class="fusion-nav-note">{loading ? '正在读取…' : !connected ? '暂时无法读取会话' : query.trim() ? '没有找到匹配的会话' : '暂无会话'}</p>
				{/if}
				<nav class="fusion-session-list" aria-label="会话列表">
					{#each groups as group (group.id)}
						{#if group.id === '__pinned__'}
							<div class="fusion-project-label fusion-pinned-label">{group.name}</div>
						{:else if group.id !== '__search__'}
							<a class="fusion-project-label" href={'/projects?project=' + encodeURIComponent(group.id)} onclick={navigate}>{group.name}</a>
						{/if}
						{#each group.entries as entry (entry.id)}
						{@const href = '/conversations/' + encodeURIComponent(entry.id)}
						<a class="fusion-session" class:fusion-session-rich={Boolean(entry.matchSnippet)} href={href} aria-current={activePath === href ? 'page' : undefined} onclick={navigate}
							title={sourceNames[entry.source ?? ''] ? entry.title + ' · ' + sourceNames[entry.source ?? ''] : entry.title}>
							{#if entry.source}
									<i class="fusion-provider-dot" data-provider={entry.source === 'codex' ? 'codex-orchestrator' : entry.source === 'doubao' ? 'deepseek-v4-1-flash' : entry.source === 'claude-code' ? 'claude-code' : 'antigravity'} aria-label={sourceNames[entry.source]}></i>
							{:else}
								<MessageSquare size={13} strokeWidth={1.65} />
							{/if}
							<div class="fusion-session-copy">
								<span>{entry.title}</span>
								{#if entry.matchSnippet}<small class="fusion-session-snippet">{entry.matchSnippet}</small>{/if}
							</div>
							{#if entry.pinned}<Pin size={11} class="shrink-0 opacity-65" aria-label="已置顶" />{/if}
						</a>
						{/each}
					{/each}
					{#if moreSessions && sessionLimit < 1000}
						<button type="button" class="fusion-session" disabled={loading} onclick={() => {
							sessionLimit = Math.min(1000, sessionLimit + 40);
							loading = true;
							void refresh();
						}}>加载更早对话</button>
					{/if}
				</nav>
			</div>
			<div class="fusion-sidebar-footer">
				<FusionQuota sidebar />
				<details>
					<summary class="fusion-nav-item"><Settings2 size={16} strokeWidth={1.75} /><span>工作区工具</span><ChevronDown size={13} class="ml-auto" /></summary>
					<nav class="fusion-tool-links" aria-label="工作区工具">
						{#each tools as tool (tool.href)}
							<a class="fusion-nav-item" href={tool.href} onclick={navigate}><tool.icon size={14} strokeWidth={1.75} />{tool.label}</a>
						{/each}
						<a class="fusion-nav-item" href="/history?view=trash" onclick={navigate}><Archive size={14} strokeWidth={1.75} />已移除对话</a>
					</nav>
				</details>
				<div class="fusion-connection">
					<span title={connected ? '本机已连接' : '正在连接本机'}><i class:online={connected}></i>{connected ? release || '本机已连接' : '连接中'}</span>
					<div class="fusion-footer-actions">
						<a class="fusion-icon-button" href="/settings" aria-label="设置" title="设置" onclick={navigate}><Settings2 size={15} /></a>
						<button type="button" class="fusion-icon-button" onclick={cycleTheme} aria-label={'外观 · ' + themeNames[appearance]} title={'外观 · ' + themeNames[appearance]}>
						{#if appearance === 'system'}<Monitor size={15} />{:else if appearance === 'light'}<Sun size={15} />{:else}<Moon size={15} />{/if}
						</button>
					</div>
				</div>
			</div>
		</aside>
	{/if}
	<main class="fusion-main">
		<div class="fusion-view">
			{@render children()}
		</div>
	</main>
</div>

<style>
	.fusion-project-label { display: block; margin: 7px 9px 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 640; color: hsl(var(--muted-foreground)); }
	.fusion-project-label:hover { color: hsl(var(--foreground)); }
	.fusion-pinned-label:hover { color: hsl(var(--muted-foreground)); }
	.fusion-session-rich { padding-block: 5px; align-items: flex-start; }
	.fusion-session-rich > i, .fusion-session-rich > :global(svg) { margin-top: 4px; }
	.fusion-session-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
	.fusion-session-snippet { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: hsl(var(--muted-foreground)); opacity: .82; }
</style>
