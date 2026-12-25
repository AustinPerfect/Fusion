<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		Activity, Archive, CalendarClock, Command, Cpu, Download, FolderOpen, GitBranch, GitFork, Globe,
		Languages, ListTodo, MessageSquare, Monitor, Moon, Palette, PanelLeft, PanelRight, Pin, Plus,
		Puzzle, RefreshCw, Search, Settings2, Sparkles, Sun, Terminal, Waypoints, X,
	} from '@lucide/svelte';
	import {
		setThemePreference,
		setThemeStyle,
		THEME_STYLES,
		type ThemePreference,
		type ThemeStyleId,
	} from '$lib/theme';
	import { i18n, t, type LocalePreference } from '$lib/i18n.svelte';

	export type CommandSession = {
		id: string;
		title: string;
		projectName?: string | null;
		status?: string;
		matchSnippet?: string;
	};

	let {
		open = $bindable(false),
		sessions = [],
		onNewChat,
		onToggleSidebar,
		onOpenQuota,
	}: {
		open: boolean;
		sessions: CommandSession[];
		onNewChat: () => void;
		onToggleSidebar: () => void;
		onOpenQuota?: () => void;
	} = $props();

	type CommandItem = {
		id: string;
		group: string;
		label: string;
		hint?: string;
		keywords?: string;
		icon: typeof Command;
		swatch?: string;
		run: () => void;
	};

	let query = $state('');
	let activeIndex = $state(0);
	let inputEl = $state<HTMLInputElement>();
	let listEl = $state<HTMLDivElement>();
	let remoteSessions = $state<CommandSession[]>([]);
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	let searchGen = 0;

	const onConversationPage = $derived($page.url.pathname.startsWith('/conversations/'));
	const onExistingChat = $derived(onConversationPage && $page.url.pathname !== '/conversations/new');

	$effect(() => {
		if (open) {
			query = '';
			activeIndex = 0;
			remoteSessions = [];
			void tick().then(() => inputEl?.focus());
		}
	});

	// Live full-text search across all historical Fusion conversations when typing in ⌘P
	$effect(() => {
		if (!open) return;
		const q = query.trim();
		clearTimeout(searchTimer);
		if (q.length < 2) {
			remoteSessions = [];
			return;
		}
		const gen = ++searchGen;
		searchTimer = setTimeout(async () => {
			try {
				const res = await fetch('/api/fusion/chats?limit=10&q=' + encodeURIComponent(q), { cache: 'no-store' });
				const data = await res.json();
				if (gen === searchGen && res.ok && Array.isArray(data)) {
					remoteSessions = data;
				}
			} catch {}
		}, 140);
		return () => clearTimeout(searchTimer);
	});

	function close() {
		open = false;
	}

	function exec(item: CommandItem) {
		close();
		item.run();
	}

	function dispatchChatAction(action: string, payload?: Record<string, unknown>) {
		window.dispatchEvent(new CustomEvent('fusion:chat-action', { detail: { action, ...payload } }));
	}

	const themeMetaEn: Record<string, { name: string; tagline: string }> = {
		codex: { name: 'Codex Native', tagline: 'Clean Apple desktop neutrality' },
		claude: { name: 'Claude Warm Paper', tagline: 'Warm editorial parchment' },
		linear: { name: 'Linear Geek', tagline: 'High-density engineering focus' },
		sage: { name: 'Sage Pine', tagline: 'Calm botanical pine & slate' },
		nord: { name: 'Nord Frost', tagline: 'Low-glare arctic comfort' },
	};

	const allItems = $derived.by<CommandItem[]>(() => {
		const gChat = t('当前对话操作', 'Current Conversation');
		const gQuick = t('快捷操作', 'Quick Actions');
		const gLang = t('界面语言', 'Language');
		const gTheme = t('界面主题', 'Themes & Appearance');
		const gRecent = query.trim().length >= 2 ? t('匹配对话', 'Matching Conversations') : t('最近对话', 'Recent Conversations');
		const gNav = t('工作区页面', 'Workspace Pages');

		const chatActions: CommandItem[] = [];
		if (onConversationPage) {
			chatActions.push(
				{ id: 'chat:lead:codex', group: gChat, label: t('切换主控 · Codex (GPT)', 'Switch Lead · Codex (GPT)'), keywords: 'switch model codex gpt lead 切换 模型', icon: Sparkles, run: () => dispatchChatAction('setLead', { lead: 'codex-worker' }) },
				{ id: 'chat:lead:antigravity', group: gChat, label: t('切换主控 · Antigravity (Gemini)', 'Switch Lead · Antigravity (Gemini)'), keywords: 'switch model antigravity gemini neon lead 切换 模型', icon: Sparkles, run: () => dispatchChatAction('setLead', { lead: 'antigravity' }) },
				{ id: 'chat:lead:deepseek', group: gChat, label: t('切换主控 · DeepSeek', 'Switch Lead · DeepSeek'), keywords: 'switch model deepseek doubao lead 切换 模型', icon: Sparkles, run: () => dispatchChatAction('setLead', { lead: 'deepseek-v4-1-flash' }) },
				{ id: 'chat:smart', group: gChat, label: t('切换智能省额度检测', 'Toggle Smart Quota Routing'), keywords: 'smart detection routing quota 智能检测 省额度', icon: Activity, run: () => dispatchChatAction('toggleSmartDetection') },
				{ id: 'chat:diff', group: gChat, label: t('打开 Git 改动面板', 'Open Git Diff Panel'), keywords: 'git diff changes 改动 差异', icon: GitBranch, run: () => dispatchChatAction('togglePanel', { panel: 'diff' }) },
				{ id: 'chat:preview', group: gChat, label: t('打开实时预览分屏', 'Open Live Preview Split Pane'), keywords: 'preview browser 预览 浏览器', icon: Globe, run: () => dispatchChatAction('togglePanel', { panel: 'preview' }) },
				{ id: 'chat:details', group: gChat, label: t('打开对话详情与多模型统计', 'Open Conversation Details & Metrics'), keywords: 'details metrics tokens activity 详情 统计', icon: PanelRight, run: () => dispatchChatAction('togglePanel', { panel: 'details' }) },
			);
			if (onExistingChat) {
				chatActions.push(
					{ id: 'chat:pin', group: gChat, label: t('置顶 / 取消置顶当前对话', 'Pin / Unpin Conversation'), keywords: 'pin 置顶', icon: Pin, run: () => dispatchChatAction('togglePin') },
					{ id: 'chat:sync', group: gChat, label: t('同步原对话（Codex / Antigravity）', 'Sync Origin Conversation'), keywords: 'sync refresh origin 同步 原对话', icon: RefreshCw, run: () => dispatchChatAction('syncOrigin') },
					{ id: 'chat:fork', group: gChat, label: t('分支到新对话', 'Fork to New Conversation'), keywords: 'fork branch 分支', icon: GitFork, run: () => dispatchChatAction('fork') },
					{ id: 'chat:export', group: gChat, label: t('导出 Markdown', 'Export Markdown'), keywords: 'export markdown download 导出', icon: Download, run: () => dispatchChatAction('exportMarkdown') },
				);
			}
		}

		const quick: CommandItem[] = [
			{ id: 'act:new', group: gQuick, label: t('新建对话', 'New Conversation'), hint: '⌘⇧O', keywords: 'new chat thread 新建 对话', icon: Plus, run: onNewChat },
			{ id: 'act:sidebar', group: gQuick, label: t('切换左侧栏', 'Toggle Sidebar'), hint: '⌘\\', keywords: 'sidebar toggle 侧栏', icon: PanelLeft, run: onToggleSidebar },
		];
		if (onOpenQuota) {
			quick.push({ id: 'act:quota', group: gQuick, label: t('查看额度与积分', 'Quota & Credits'), keywords: 'quota usage credits 额度 积分', icon: Activity, run: onOpenQuota });
		}

		const langItems: CommandItem[] = [
			{ id: 'lang:zh', group: gLang, label: '语言 · 简体中文', hint: i18n.preference === 'zh' ? '✓' : undefined, keywords: 'language chinese zh 语言 中文', icon: Languages, run: () => i18n.setPreference('zh' as LocalePreference) },
			{ id: 'lang:en', group: gLang, label: 'Language · English', hint: i18n.preference === 'en' ? '✓' : undefined, keywords: 'language english en 语言 英文', icon: Languages, run: () => i18n.setPreference('en' as LocalePreference) },
			{ id: 'lang:system', group: gLang, label: t('语言 · 跟随系统', 'Language · Follow System'), hint: i18n.preference === 'system' ? '✓' : undefined, keywords: 'language system auto 语言 系统', icon: Languages, run: () => i18n.setPreference('system' as LocalePreference) },
		];

		const themeItems: CommandItem[] = [
			...THEME_STYLES.map((preset) => {
				const en = themeMetaEn[preset.id];
				return {
					id: 'style:' + preset.id,
					group: gTheme,
					label: t('主题 · ' + preset.name, 'Theme · ' + (en?.name || preset.name)),
					hint: t(preset.tagline, en?.tagline || preset.tagline),
					keywords: 'theme style color skin 换肤 主题 ' + preset.id + ' ' + preset.name + ' ' + (en?.name || ''),
					icon: Palette,
					swatch: preset.swatches.light[2],
					run: () => { setThemeStyle(preset.id as ThemeStyleId); },
				};
			}),
			{ id: 'mode:light', group: gTheme, label: t('外观 · 浅色模式', 'Appearance · Light Mode'), keywords: 'light mode 浅色 亮色', icon: Sun, run: () => { setThemePreference('light' as ThemePreference); } },
			{ id: 'mode:dark', group: gTheme, label: t('外观 · 深色模式', 'Appearance · Dark Mode'), keywords: 'dark mode 深色 暗黑', icon: Moon, run: () => { setThemePreference('dark' as ThemePreference); } },
			{ id: 'mode:system', group: gTheme, label: t('外观 · 跟随系统', 'Appearance · Follow System'), keywords: 'system auto 跟随系统', icon: Monitor, run: () => { setThemePreference('system' as ThemePreference); } },
		];

		const navItems: CommandItem[] = [
			{ id: 'nav:projects', group: gNav, label: t('项目', 'Projects'), keywords: 'projects repos 项目', icon: FolderOpen, run: () => void goto('/projects') },
			{ id: 'nav:plugins', group: gNav, label: t('插件', 'Plugins'), keywords: 'plugins mcp 插件', icon: Puzzle, run: () => void goto('/plugins') },
			{ id: 'nav:schedules', group: gNav, label: t('定时任务', 'Schedules'), keywords: 'schedules cron 定时', icon: CalendarClock, run: () => void goto('/schedules') },
			{ id: 'nav:workflows', group: gNav, label: t('工作流', 'Workflows'), keywords: 'workflows review 工作流', icon: Waypoints, run: () => void goto('/workflows') },
			{ id: 'nav:dashboard', group: gNav, label: t('控制面板', 'Dashboard'), keywords: 'dashboard hub 控制面板', icon: Activity, run: () => void goto('/dashboard') },
			{ id: 'nav:models', group: gNav, label: t('扩展模型', 'Extended Models (ACP)'), keywords: 'models acp 扩展模型', icon: Cpu, run: () => void goto('/models') },
			{ id: 'nav:workbench', group: gNav, label: t('Codex 工作台', 'Codex Workbench'), keywords: 'codex workbench 工作台', icon: Terminal, run: () => void goto('/workbench') },
			{ id: 'nav:tasks', group: gNav, label: t('任务记录', 'Task Logs'), keywords: 'tasks delegations 任务', icon: ListTodo, run: () => void goto('/tasks') },
			{ id: 'nav:history', group: gNav, label: t('对话历史', 'Conversation History'), keywords: 'history archive 历史', icon: Archive, run: () => void goto('/history') },
			{ id: 'nav:settings', group: gNav, label: t('设置', 'Settings'), keywords: 'settings profile theme 设置', icon: Settings2, run: () => void goto('/settings') },
		];

		const sourceSessions = query.trim().length >= 2 && remoteSessions.length ? remoteSessions : sessions.slice(0, 12);
		const sessionItems: CommandItem[] = sourceSessions.map((session) => ({
			id: 'chat:' + session.id,
			group: gRecent,
			label: session.title,
			hint: session.matchSnippet || session.projectName || undefined,
			keywords: (session.projectName || '') + ' ' + (session.matchSnippet || '') + ' chat',
			icon: MessageSquare,
			run: () => void goto('/conversations/' + encodeURIComponent(session.id)),
		}));

		return [...chatActions, ...quick, ...sessionItems, ...langItems, ...themeItems, ...navItems];
	});

	const filtered = $derived.by(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return allItems;
		const remoteIds = new Set(remoteSessions.map((s) => 'chat:' + s.id));
		return allItems.filter((item) =>
			remoteIds.has(item.id)
			|| item.label.toLowerCase().includes(needle)
			|| (item.hint ?? '').toLowerCase().includes(needle)
			|| (item.keywords ?? '').toLowerCase().includes(needle)
			|| item.group.toLowerCase().includes(needle),
		);
	});

	const grouped = $derived.by(() => {
		const map = new Map<string, CommandItem[]>();
		for (const item of filtered) {
			const bucket = map.get(item.group) ?? [];
			bucket.push(item);
			map.set(item.group, bucket);
		}
		return [...map.entries()];
	});

	$effect(() => {
		if (activeIndex >= filtered.length) activeIndex = Math.max(0, filtered.length - 1);
	});

	function scrollActiveIntoView() {
		void tick().then(() => {
			listEl?.querySelector<HTMLElement>('.fcp-item.active')?.scrollIntoView({ block: 'nearest' });
		});
	}

	function handleKey(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (filtered.length) {
				activeIndex = (activeIndex + 1) % filtered.length;
				scrollActiveIntoView();
			}
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (filtered.length) {
				activeIndex = (activeIndex - 1 + filtered.length) % filtered.length;
				scrollActiveIntoView();
			}
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const target = filtered[activeIndex];
			if (target) exec(target);
		}
	}
</script>

{#if open}
	<div class="fcp-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) close(); }}>
		<div class="fcp-dialog" role="dialog" aria-modal="true" aria-label={t('命令面板', 'Command Palette')} tabindex="-1" onkeydown={handleKey}>
			<div class="fcp-input-row">
				<Search size={15} class="fcp-search-icon" />
				<input
					bind:this={inputEl}
					type="text"
					bind:value={query}
					placeholder={t('输入命令、切换模型/语言/主题，或全文搜索对话…', 'Run command, switch model/language/theme, or search chats…')}
					aria-label={t('搜索命令、模型或对话', 'Search commands, models, or chats')}
				/>
				<button type="button" class="fcp-close" aria-label={t('关闭命令面板', 'Close command palette')} onclick={close}><X size={15} /></button>
			</div>

			<div class="fcp-list" bind:this={listEl} role="listbox" aria-label={t('命令结果', 'Command results')}>
				{#if !filtered.length}
					<p class="fcp-empty">{t('没有匹配项，试试输入“模型”、“语言”、“主题”或关键词。', 'No matches. Try "model", "English", "theme", or a chat keyword.')}</p>
				{:else}
					{#each grouped as [group, items] (group)}
						<div class="fcp-group-label">{group}</div>
						{#each items as item (item.id)}
							{@const idx = filtered.indexOf(item)}
							<button
								type="button"
								role="option"
								aria-selected={idx === activeIndex}
								class="fcp-item"
								class:active={idx === activeIndex}
								onmouseenter={() => (activeIndex = idx)}
								onclick={() => exec(item)}
							>
								{#if item.swatch}
									<i class="fcp-swatch" style:background={item.swatch} aria-hidden="true"></i>
								{:else}
									<item.icon size={14} strokeWidth={1.8} />
								{/if}
								<span class="fcp-item-label">{item.label}</span>
								{#if item.hint}<small class="fcp-item-hint">{item.hint}</small>{/if}
							</button>
						{/each}
					{/each}
				{/if}
			</div>

			<footer class="fcp-foot">
				<span><kbd>↑↓</kbd> {t('选择', 'Navigate')}</span>
				<span><kbd>↵</kbd> {t('执行', 'Run')}</span>
				<span><kbd>Esc</kbd> {t('关闭', 'Close')}</span>
			</footer>
		</div>
	</div>
{/if}

<style>
	.fcp-backdrop {
		position: fixed;
		inset: 0;
		z-index: 80;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding-top: min(14vh, 110px);
		background: rgb(8 12 20 / 34%);
		backdrop-filter: blur(4px);
	}
	.fcp-dialog {
		width: min(580px, calc(100vw - 28px));
		max-height: min(540px, calc(100dvh - 140px));
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border-radius: 14px;
		border: 1px solid var(--fusion-hairline-strong, var(--fusion-hairline));
		background: var(--fusion-raised);
		color: var(--fusion-ink);
		box-shadow: var(--fusion-popover-shadow);
		animation: fcp-in 110ms ease-out;
	}
	@keyframes fcp-in {
		from { opacity: 0; transform: translateY(-6px) scale(0.985); }
		to { opacity: 1; transform: translateY(0) scale(1); }
	}
	.fcp-input-row {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 12px 14px;
		border-bottom: 1px solid var(--fusion-hairline);
	}
	.fcp-input-row :global(.fcp-search-icon) {
		color: var(--fusion-ink-faint);
		flex: none;
	}
	.fcp-input-row input {
		flex: 1;
		min-width: 0;
		border: 0;
		background: transparent;
		color: var(--fusion-ink);
		font-size: 13.5px;
		outline: none;
	}
	.fcp-input-row input::placeholder {
		color: var(--fusion-ink-faint);
	}
	.fcp-close {
		width: 24px;
		height: 24px;
		display: inline-grid;
		place-items: center;
		border-radius: 6px;
		color: var(--fusion-ink-faint);
	}
	.fcp-close:hover {
		color: var(--fusion-ink);
		background: var(--fusion-sidebar-hover);
	}
	.fcp-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 6px 8px 10px;
	}
	.fcp-group-label {
		padding: 8px 8px 4px;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--fusion-ink-faint);
	}
	.fcp-item {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 7px 9px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--fusion-ink);
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		transition: background-color 80ms ease;
	}
	.fcp-item.active {
		background: var(--fusion-accent-soft);
		color: var(--fusion-brand);
	}
	.fcp-swatch {
		width: 12px;
		height: 12px;
		border-radius: 999px;
		flex: none;
		box-shadow: inset 0 0 0 1px rgb(0 0 0 / 15%);
	}
	.fcp-item-label {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
	}
	.fcp-item-hint {
		flex: none;
		max-width: 44%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11px;
		color: var(--fusion-ink-faint);
	}
	.fcp-empty {
		padding: 28px 16px;
		text-align: center;
		font-size: 12.5px;
		color: var(--fusion-ink-faint);
	}
	.fcp-foot {
		display: flex;
		align-items: center;
		gap: 14px;
		padding: 7px 13px;
		border-top: 1px solid var(--fusion-hairline);
		background: var(--fusion-sidebar);
		font-size: 11px;
		color: var(--fusion-ink-faint);
	}
	.fcp-foot kbd {
		padding: 1px 4px;
		border-radius: 4px;
		background: var(--fusion-raised);
		border: 1px solid var(--fusion-hairline);
		font: 10px/1.2 var(--fusion-font);
		margin-right: 3px;
	}
</style>
