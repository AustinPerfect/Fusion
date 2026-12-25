<script lang="ts">
	import { onMount, tick, type Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		Activity, Archive, CalendarClock, ChevronDown, Command, Cpu, Download, FolderOpen, Layers, ListTodo,
		PanelLeft, Pencil, Pin, PinOff, Plus, Puzzle, Search, Settings2, Terminal, Trash2, Waypoints, X,
	} from '@lucide/svelte';
	import { isNativeMacOSApp, postNativeWindowMessage } from '$lib/theme';
	import { t } from '$lib/i18n.svelte';
	import { subscribeLiveUpdates } from '$lib/liveUpdates';
	import '$lib/fusion-desktop.css';
	import FusionQuota from './FusionQuota.svelte';
	import FusionThemePicker from './FusionThemePicker.svelte';
	import FusionCommandPalette from './FusionCommandPalette.svelte';
	import FusionLogo from './FusionLogo.svelte';

	type Session = {
		id: string;
		title: string;
		updatedAt: string;
		source: string | null;
		projectId: string | null;
		projectName: string | null;
		pinned?: boolean;
		matchSnippet?: string;
		status?: 'running' | 'queued' | 'reviewing' | 'failed' | 'idle';
		activeWorker?: string | null;
		lead?: string | null;
		changedFileCount?: number;
	};

	const COLLAPSED_STORAGE_KEY = 'fusion.collapsedProjects';

	let { children }: { children: Snippet } = $props();

	const workspaceLinks = $derived([
		{ href: '/projects', label: t('项目', 'Projects'), icon: FolderOpen },
		{ href: '/plugins', label: t('插件', 'Plugins'), icon: Puzzle },
		{ href: '/schedules', label: t('定时任务', 'Schedules'), icon: CalendarClock },
		{ href: '/workflows', label: t('工作流', 'Workflows'), icon: Waypoints },
		{ href: '/history', label: t('对话历史', 'History'), icon: Archive },
		{ href: '/dashboard', label: t('控制面板', 'Dashboard'), icon: Activity },
		{ href: '/models', label: t('扩展模型', 'ACP Models'), icon: Cpu },
		{ href: '/workbench', label: t('Codex 工作台', 'Codex Workbench'), icon: Terminal },
		{ href: '/tasks', label: t('任务记录', 'Task Logs'), icon: ListTodo },
		{ href: '/history?view=trash', label: t('已移除', 'Trash'), icon: Archive },
	]);

	const sourceNames: Record<string, string> = {
		codex: 'Codex',
		'claude-code': 'Claude Code',
		'antigravity-desktop': 'Antigravity',
		'antigravity-cli': 'Antigravity CLI',
		doubao: '豆包 CLI',
	};

	let sessions = $state<Session[]>([]);
	let sessionLimit = $state(36);
	let moreSessions = $state(false);
	let query = $state('');
	let loading = $state(true);
	let connected = $state(false);
	let release = $state('');
	let sidebar = $state(false);
	let narrow = $state(false);
	let nativeMacOS = $state(false);
	let paletteOpen = $state(false);
	let collapsed = $state<Record<string, boolean>>({});
	let contextMenu = $state<{ session: Session; x: number; y: number } | null>(null);
	let contextBusy = $state(false);
	let searchInput = $state<HTMLInputElement>();
	let quotaRef = $state<ReturnType<typeof FusionQuota>>();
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
		if (pinned.length) categorized.set('__pinned__', { id: '__pinned__', name: t('已置顶', 'Pinned'), entries: pinned });
		for (const row of sessions) {
			if (row.pinned) continue;
			const id = row.projectId || 'unassigned';
			const group = categorized.get(id) ?? { id, name: row.projectName || t('未归类', 'Uncategorized'), entries: [] };
			group.entries.push(row);
			categorized.set(id, group);
		}
		return [...categorized.values()];
	});

	function loadCollapsed() {
		try {
			const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
			if (raw) {
				const parsed = JSON.parse(raw);
				if (parsed && typeof parsed === 'object') collapsed = parsed;
			}
		} catch {}
	}

	function toggleProjectGroup(id: string) {
		const next = { ...collapsed, [id]: !collapsed[id] };
		collapsed = next;
		try {
			localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(next));
		} catch {}
	}

	function relativeTime(iso?: string): string {
		if (!iso) return '';
		const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
		if (Number.isNaN(diffSec)) return '';
		if (diffSec < 60) return t('刚刚', 'now');
		if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm';
		if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h';
		if (diffSec < 86400 * 30) return Math.floor(diffSec / 86400) + 'd';
		return '';
	}

	function providerKey(entry: Session): string {
		if (entry.activeWorker) return entry.activeWorker;
		if (entry.source === 'codex') return 'codex-orchestrator';
		if (entry.source === 'doubao') return 'deepseek-v4-1-flash';
		if (entry.source === 'claude-code') return 'claude-code';
		if (entry.source) return 'antigravity';
		if (entry.lead) return entry.lead;
		return '';
	}

	function startNativeDrag(event: MouseEvent) {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest('button, a, input, select, summary, [role="button"]')) return;
		postNativeWindowMessage({ action: 'drag' });
	}

	function handleNativeDoubleClick(event: MouseEvent) {
		const target = event.target as HTMLElement | null;
		if (target?.closest('button, a, input, select, summary, [role="button"]')) return;
		postNativeWindowMessage({ action: 'zoom' });
	}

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
		nativeMacOS = isNativeMacOSApp();
		loadCollapsed();
		void fetch('/api/health', { cache: 'no-store' }).then((r) => r.json()).then((info) => {
			if (info.release && info.version) release = info.release + ' ' + info.version;
		}).catch(() => {});
		const media = matchMedia('(max-width: 799px)');
		function adapt() {
			narrow = media.matches;
			sidebar = !narrow;
		}
		adapt();
		media.addEventListener('change', adapt);
		const onPaletteEvent = () => { paletteOpen = !paletteOpen; };
		window.addEventListener('fusion:command-palette', onPaletteEvent);
		void refresh();
		const unsubscribe = subscribeLiveUpdates(['conversations', 'projects', 'tasks'], refresh, { fallbackIntervalMs: 4_000 });
		return () => {
			media.removeEventListener('change', adapt);
			window.removeEventListener('fusion:command-palette', onPaletteEvent);
			unsubscribe();
			clearTimeout(searchDelay);
			generation++;
		};
	});

	function search() {
		clearTimeout(searchDelay);
		sessionLimit = 36;
		loading = true;
		generation++;
		searchDelay = setTimeout(() => void refresh(), 140);
	}

	function navigate() {
		contextMenu = null;
		if (narrow) sidebar = false;
	}

	function openSessionMenu(event: MouseEvent, session: Session) {
		event.preventDefault();
		event.stopPropagation();
		const menuWidth = 188;
		const menuHeight = 164;
		const maxX = Math.max(8, window.innerWidth - menuWidth - 8);
		const maxY = Math.max(8, window.innerHeight - menuHeight - 8);
		contextMenu = {
			session,
			x: Math.min(Math.max(8, event.clientX), maxX),
			y: Math.min(Math.max(8, event.clientY), maxY),
		};
	}

	function closeSessionMenu() {
		contextMenu = null;
	}

	async function togglePinSession(session: Session) {
		if (contextBusy) return;
		contextBusy = true;
		closeSessionMenu();
		try {
			await fetch('/api/fusion/chats/' + encodeURIComponent(session.id), {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ pinned: !session.pinned }),
			});
			await refresh();
		} catch {} finally {
			contextBusy = false;
		}
	}

	async function renameSession(session: Session) {
		if (contextBusy) return;
		closeSessionMenu();
		const next = window.prompt('重命名对话', session.title)?.trim();
		if (!next || next === session.title) return;
		contextBusy = true;
		try {
			await fetch('/api/fusion/chats/' + encodeURIComponent(session.id), {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ title: next }),
			});
			await refresh();
		} catch {} finally {
			contextBusy = false;
		}
	}

	async function removeSession(session: Session) {
		if (contextBusy) return;
		closeSessionMenu();
		if (!window.confirm(`将「${session.title}」移到已移除对话？之后可以恢复。`)) return;
		contextBusy = true;
		try {
			await fetch('/api/fusion/chats/' + encodeURIComponent(session.id), { method: 'DELETE' });
			if (activePath === '/conversations/' + encodeURIComponent(session.id)) {
				await goto(draftHref);
			}
			await refresh();
		} catch {} finally {
			contextBusy = false;
		}
	}

	function suppressWebLinkMenu(event: MouseEvent) {
		event.preventDefault();
	}

	async function newChat(projectId?: string) {
		if (query) { query = ''; search(); }
		navigate();
		const target = projectId ? draftHref + '?project=' + encodeURIComponent(projectId) : draftHref;
		if (activePath !== draftHref || projectId) {
			await goto(target);
		}
		await tick();
		document.querySelector<HTMLTextAreaElement>('.fusion-composer textarea')?.focus();
	}

	async function focusSearch() {
		sidebar = true;
		await tick();
		searchInput?.focus();
	}

	function shortcuts(event: KeyboardEvent) {
		if (event.key === 'Escape' && contextMenu) {
			contextMenu = null;
			return;
		}
		if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
		const key = event.key.toLowerCase();
		if (key === 'k' && !event.shiftKey) {
			event.preventDefault();
			void focusSearch();
		} else if ((key === 'k' && event.shiftKey) || (key === 'p' && !event.shiftKey)) {
			event.preventDefault();
			paletteOpen = !paletteOpen;
		} else if (key === 'o' && event.shiftKey) {
			event.preventDefault();
			void newChat();
		} else if (event.key === '\\' && !event.shiftKey) {
			event.preventDefault();
			sidebar = !sidebar;
		}
	}
</script>

<svelte:window onkeydown={shortcuts} />

<div class="fusion-desktop" class:fusion-sidebar-open={sidebar}>
	{#if !sidebar}
		<div class="fusion-rail">
			<button type="button" class="fusion-icon-button" onclick={() => (sidebar = true)} aria-label="打开会话侧栏" title="打开会话侧栏 (⌘\)">
				<PanelLeft size={16} strokeWidth={1.8} />
			</button>
			<a class="fusion-icon-button" href={draftHref} onclick={(e) => { e.preventDefault(); void newChat(); }} aria-label="新建对话" title="新建对话 (⌘⇧O)">
				<Plus size={17} strokeWidth={1.9} />
			</a>
			<button type="button" class="fusion-icon-button" onclick={() => (paletteOpen = true)} aria-label="命令面板" title="命令面板 (⌘P)">
				<Command size={15} strokeWidth={1.8} />
			</button>
		</div>
	{/if}

	{#if sidebar}
		{#if narrow}<button type="button" class="fusion-nav-scrim" aria-label="关闭会话侧栏" onclick={() => (sidebar = false)}></button>{/if}
		<aside class="fusion-sidebar" aria-label="Fusion 导航">
			<!-- Unified 44px top header aligned cleanly with macOS traffic lights -->
			<div class="fusion-sidebar-top" role="presentation" onmousedown={startNativeDrag} ondblclick={handleNativeDoubleClick}>
				{#if !nativeMacOS}
					<a class="fusion-brand" href="/projects" onclick={navigate} oncontextmenu={suppressWebLinkMenu}>
						<FusionLogo size={21} />Fusion
					</a>
				{/if}
				<div class="fusion-sidebar-top-actions">
					<button type="button" class="fusion-icon-button" onclick={() => (paletteOpen = true)} aria-label="命令面板" title="命令面板 · 切换主题与页面 (⌘P)">
						<Command size={14} strokeWidth={1.85} />
					</button>
					<button type="button" class="fusion-icon-button" onclick={() => (sidebar = false)} aria-label="收起会话侧栏" title="收起会话侧栏 (⌘\)">
						<PanelLeft size={15} strokeWidth={1.8} />
					</button>
				</div>
			</div>

			<div class="fusion-sidebar-controls">
				<a class="fusion-new" href={draftHref} aria-current={activePath === draftHref ? 'page' : undefined}
					onclick={(e) => { e.preventDefault(); void newChat(); }} oncontextmenu={suppressWebLinkMenu}>
					<Plus size={15} strokeWidth={2} />
					<span>{t('新建对话', 'New Chat')}</span>
					<kbd>⌘⇧O</kbd>
				</a>

				<div class="fusion-search">
					<Search size={13.5} strokeWidth={1.9} />
					<input type="search" bind:this={searchInput} bind:value={query} oninput={search} aria-label={t('搜索会话', 'Search threads')} placeholder={t('搜索标题、项目或消息', 'Search titles, projects, or messages')} />
					{#if query}
						<button type="button" class="fusion-clear" aria-label={t('清除搜索', 'Clear search')} onclick={() => { query = ''; search(); searchInput?.focus(); }}>
							<X size={13} />
						</button>
					{:else}
						<kbd>⌘K</kbd>
					{/if}
				</div>
			</div>

			<div class="fusion-sessions">
				<div class="fusion-sessions-head">
					<h2>{query.trim() ? t('搜索结果', 'Results') : t('线程', 'Threads')}</h2>
				</div>
				{#if !sessions.length}
					<p class="fusion-nav-note">{loading ? t('正在读取…', 'Loading…') : !connected ? t('暂时无法读取会话', 'Cannot reach local Hub') : query.trim() ? t('没有找到匹配的会话', 'No matching threads') : t('暂无会话', 'No threads yet')}</p>
				{/if}
				<nav class="fusion-session-list" aria-label="会话列表">
					{#each groups as group (group.id)}
						{@const isFolded = !query.trim() && group.id !== '__pinned__' && Boolean(collapsed[group.id])}
						{#if group.id === '__pinned__'}
							<div class="fusion-pinned-label">{group.name}</div>
						{:else if group.id !== '__search__'}
							<div class="fusion-group-row">
								<button
									type="button"
									class="fusion-group-toggle"
									class:collapsed={isFolded}
									aria-expanded={!isFolded}
									onclick={() => toggleProjectGroup(group.id)}
								>
									<ChevronDown size={13} strokeWidth={2} />
									<span>{group.name}</span>
								</button>
								{#if group.id !== 'unassigned'}
									<button
										type="button"
										class="fusion-group-add"
										title={'在 ' + group.name + ' 新建对话'}
										aria-label={'在 ' + group.name + ' 新建对话'}
										onclick={() => void newChat(group.id)}
									>
										<Plus size={13} strokeWidth={2} />
									</button>
								{/if}
							</div>
						{/if}

						{#if !isFolded}
							{#each group.entries as entry (entry.id)}
								{@const href = '/conversations/' + encodeURIComponent(entry.id)}
								{@const running = entry.status === 'running' || entry.status === 'reviewing'}
								{@const queued = entry.status === 'queued'}
								{@const failed = entry.status === 'failed'}
								{@const provider = providerKey(entry)}
								<a
									class="fusion-session"
									class:fusion-session-rich={Boolean(entry.matchSnippet)}
									href={href}
									aria-current={activePath === href ? 'page' : undefined}
									onclick={navigate}
									oncontextmenu={(e) => openSessionMenu(e, entry)}
									title={sourceNames[entry.source ?? ''] ? entry.title + ' · ' + sourceNames[entry.source ?? ''] : entry.title}
								>
									{#if running}
										<i class="fusion-status-dot running" aria-label="执行中"></i>
									{:else if queued}
										<i class="fusion-status-dot queued" aria-label="排队中"></i>
									{:else if failed}
										<i class="fusion-status-dot failed" aria-label="最近失败"></i>
									{:else if provider}
										<i class="fusion-provider-dot" data-provider={provider} aria-hidden="true"></i>
									{:else}
										<i class="fusion-status-dot" aria-hidden="true"></i>
									{/if}
									<div class="fusion-session-copy">
										<span class="fusion-session-title">{entry.title}</span>
										{#if entry.matchSnippet}<small class="fusion-session-snippet">{entry.matchSnippet}</small>{/if}
									</div>
									<span class="fusion-session-meta">
										{#if running}
											<span class="fusion-session-files">{t('运行中', 'Running')}</span>
										{:else if entry.changedFileCount && entry.changedFileCount > 0}
											<span class="fusion-session-files" title={t('改动 ' + entry.changedFileCount + ' 个文件', entry.changedFileCount + ' files changed')}>{entry.changedFileCount}f</span>
										{:else if !entry.matchSnippet}
											{relativeTime(entry.updatedAt)}
										{/if}
										{#if entry.pinned}<Pin size={11} class="shrink-0 opacity-70" aria-label={t('已置顶', 'Pinned')} />{/if}
									</span>
								</a>
							{/each}
						{/if}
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
				<details>
					<summary class="fusion-nav-item">
						<Layers size={14.5} strokeWidth={1.8} />
						<span>{t('工作区与工具', 'Workspace & Tools')}</span>
						<ChevronDown size={13} class="ml-auto opacity-65" />
					</summary>
					<nav class="fusion-tool-links" aria-label={t('工作区工具', 'Workspace tools')}>
						{#each workspaceLinks as link (link.href)}
							<a class="fusion-nav-item" href={link.href} aria-current={activeSection === link.href ? 'page' : undefined} onclick={navigate} oncontextmenu={suppressWebLinkMenu}>
								<link.icon size={13.5} strokeWidth={1.8} />
								<span class="truncate">{link.label}</span>
							</a>
						{/each}
					</nav>
				</details>

				<FusionQuota bind:this={quotaRef} sidebar />

				<div class="fusion-connection">
					<span class="fusion-connection-status" title={connected ? t('本机已连接', 'Connected locally') : t('正在连接本机', 'Connecting…')}>
						<i class:online={connected}></i>{connected ? release || t('本机已连接', 'Connected') : t('连接中', 'Connecting')}
					</span>
					<div class="fusion-footer-actions">
						<FusionThemePicker />
						<a class="fusion-icon-button" href="/settings" aria-label={t('设置', 'Settings')} title={t('设置', 'Settings')} onclick={navigate} oncontextmenu={suppressWebLinkMenu}>
							<Settings2 size={14.5} strokeWidth={1.8} />
						</a>
					</div>
				</div>
			</div>
		</aside>
	{/if}

	{#if contextMenu}
		{@const target = contextMenu.session}
		<div class="fusion-context-backdrop" role="presentation" onclick={closeSessionMenu} oncontextmenu={(e) => { e.preventDefault(); closeSessionMenu(); }}></div>
		<div class="fusion-context-menu" role="menu" aria-label={t('会话操作', 'Thread actions')} style="left: {contextMenu.x}px; top: {contextMenu.y}px;">
			<button type="button" class="fusion-context-item" role="menuitem" onclick={() => void togglePinSession(target)}>
				{#if target.pinned}<PinOff size={14} /><span>{t('取消置顶', 'Unpin')}</span>{:else}<Pin size={14} /><span>{t('置顶对话', 'Pin Thread')}</span>{/if}
			</button>
			<button type="button" class="fusion-context-item" role="menuitem" onclick={() => void renameSession(target)}>
				<Pencil size={14} /><span>{t('重命名', 'Rename')}</span>
			</button>
			<a class="fusion-context-item" role="menuitem" href={'/api/fusion/chats/' + encodeURIComponent(target.id) + '/export'} download onclick={closeSessionMenu}>
				<Download size={14} /><span>{t('导出 Markdown', 'Export Markdown')}</span>
			</a>
			<div class="fusion-context-sep" role="separator"></div>
			<button type="button" class="fusion-context-item danger" role="menuitem" onclick={() => void removeSession(target)}>
				<Trash2 size={14} /><span>{t('移除对话', 'Move to Trash')}</span>
			</button>
		</div>
	{/if}

	<main class="fusion-main">
		<div class="fusion-view">
			{@render children()}
		</div>
	</main>

	<FusionCommandPalette
		bind:open={paletteOpen}
		{sessions}
		onNewChat={() => void newChat()}
		onToggleSidebar={() => (sidebar = !sidebar)}
		onOpenQuota={() => quotaRef?.open()}
	/>
</div>
