<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import {
		Activity, Archive, CalendarClock, Command, Cpu, FolderOpen, ListTodo, MessageSquare, Monitor, Moon,
		Palette, PanelLeft, Plus, Puzzle, Search, Settings2, Sun, Terminal, Waypoints, X,
	} from '@lucide/svelte';
	import {
		setThemePreference,
		setThemeStyle,
		THEME_STYLES,
		type ThemePreference,
		type ThemeStyleId,
	} from '$lib/theme';

	export type CommandSession = {
		id: string;
		title: string;
		projectName?: string | null;
		status?: string;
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

	$effect(() => {
		if (open) {
			query = '';
			activeIndex = 0;
			void tick().then(() => inputEl?.focus());
		}
	});

	function close() {
		open = false;
	}

	function exec(item: CommandItem) {
		close();
		item.run();
	}

	const allItems = $derived.by<CommandItem[]>(() => {
		const quick: CommandItem[] = [
			{ id: 'act:new', group: '快捷操作', label: '新建对话', hint: '⌘⇧O', keywords: 'new chat thread', icon: Plus, run: onNewChat },
			{ id: 'act:sidebar', group: '快捷操作', label: '切换左侧栏', hint: '⌘\\', keywords: 'sidebar toggle', icon: PanelLeft, run: onToggleSidebar },
		];
		if (onOpenQuota) {
			quick.push({ id: 'act:quota', group: '快捷操作', label: '查看额度与积分', keywords: 'quota usage credits', icon: Activity, run: onOpenQuota });
		}

		const themeItems: CommandItem[] = [
			...THEME_STYLES.map((preset) => ({
				id: 'style:' + preset.id,
				group: '界面主题',
				label: '主题 · ' + preset.name,
				hint: preset.tagline,
				keywords: 'theme style color skin 换肤 主题 ' + preset.id + ' ' + preset.name,
				icon: Palette,
				swatch: preset.swatches.light[2],
				run: () => { setThemeStyle(preset.id as ThemeStyleId); },
			})),
			{ id: 'mode:light', group: '界面主题', label: '外观 · 浅色模式', keywords: 'light mode 浅色 亮色', icon: Sun, run: () => { setThemePreference('light' as ThemePreference); } },
			{ id: 'mode:dark', group: '界面主题', label: '外观 · 深色模式', keywords: 'dark mode 深色 暗黑', icon: Moon, run: () => { setThemePreference('dark' as ThemePreference); } },
			{ id: 'mode:system', group: '界面主题', label: '外观 · 跟随系统', keywords: 'system auto 跟随系统', icon: Monitor, run: () => { setThemePreference('system' as ThemePreference); } },
		];

		const navItems: CommandItem[] = [
			{ id: 'nav:projects', group: '工作区页面', label: '项目', keywords: 'projects repos', icon: FolderOpen, run: () => void goto('/projects') },
			{ id: 'nav:plugins', group: '工作区页面', label: '插件', keywords: 'plugins mcp', icon: Puzzle, run: () => void goto('/plugins') },
			{ id: 'nav:schedules', group: '工作区页面', label: '定时任务', keywords: 'schedules cron', icon: CalendarClock, run: () => void goto('/schedules') },
			{ id: 'nav:workflows', group: '工作区页面', label: '工作流', keywords: 'workflows review', icon: Waypoints, run: () => void goto('/workflows') },
			{ id: 'nav:dashboard', group: '工作区页面', label: '控制面板', keywords: 'dashboard hub', icon: Activity, run: () => void goto('/dashboard') },
			{ id: 'nav:models', group: '工作区页面', label: '扩展模型', keywords: 'models acp', icon: Cpu, run: () => void goto('/models') },
			{ id: 'nav:workbench', group: '工作区页面', label: 'Codex 工作台', keywords: 'codex workbench', icon: Terminal, run: () => void goto('/workbench') },
			{ id: 'nav:tasks', group: '工作区页面', label: '任务记录', keywords: 'tasks delegations', icon: ListTodo, run: () => void goto('/tasks') },
			{ id: 'nav:history', group: '工作区页面', label: '对话历史', keywords: 'history archive', icon: Archive, run: () => void goto('/history') },
			{ id: 'nav:settings', group: '工作区页面', label: '设置', keywords: 'settings profile theme', icon: Settings2, run: () => void goto('/settings') },
		];

		const sessionItems: CommandItem[] = sessions.slice(0, 12).map((session) => ({
			id: 'chat:' + session.id,
			group: '最近对话',
			label: session.title,
			hint: session.projectName || undefined,
			keywords: (session.projectName || '') + ' chat',
			icon: MessageSquare,
			run: () => void goto('/conversations/' + encodeURIComponent(session.id)),
		}));

		return [...quick, ...themeItems, ...sessionItems, ...navItems];
	});

	const filtered = $derived.by(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return allItems;
		return allItems.filter((item) =>
			item.label.toLowerCase().includes(needle)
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

	function handleKey(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (filtered.length) activeIndex = (activeIndex + 1) % filtered.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (filtered.length) activeIndex = (activeIndex - 1 + filtered.length) % filtered.length;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const target = filtered[activeIndex];
			if (target) exec(target);
		}
	}
</script>

{#if open}
	<div class="fcp-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) close(); }}>
		<div class="fcp-dialog" role="dialog" aria-modal="true" aria-label="命令面板" tabindex="-1" onkeydown={handleKey}>
			<div class="fcp-input-row">
				<Search size={15} class="fcp-search-icon" />
				<input
					bind:this={inputEl}
					type="text"
					bind:value={query}
					placeholder="搜索命令、切换主题、跳转对话或页面…"
					aria-label="搜索命令或主题"
				/>
				<button type="button" class="fcp-close" aria-label="关闭命令面板" onclick={close}><X size={15} /></button>
			</div>

			<div class="fcp-list" role="listbox" aria-label="命令结果">
				{#if !filtered.length}
					<p class="fcp-empty">没有匹配项，试试输入“主题”、“深色”或项目名。</p>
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
				<span><kbd>↑↓</kbd> 选择</span>
				<span><kbd>↵</kbd> 执行</span>
				<span><kbd>Esc</kbd> 关闭</span>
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
		width: min(560px, calc(100vw - 28px));
		max-height: min(520px, calc(100dvh - 140px));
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
		padding: 11px 13px;
		border-bottom: 1px solid var(--fusion-hairline);
	}
	.fcp-input-row :global(.fcp-search-icon) {
		color: var(--fusion-ink-faint);
		flex: none;
	}
	.fcp-input-row input {
		flex: 1;
		min-width: 0;
		background: transparent;
		color: var(--fusion-ink);
		font-size: 14px;
	}
	.fcp-input-row input::placeholder {
		color: var(--fusion-ink-faint);
	}
	.fcp-input-row input:focus-visible {
		outline: none;
	}
	.fcp-close {
		width: 24px;
		height: 24px;
		border-radius: 6px;
		display: inline-grid;
		place-items: center;
		color: var(--fusion-ink-faint);
	}
	.fcp-close:hover {
		background: var(--fusion-hover);
		color: var(--fusion-ink);
	}
	.fcp-list {
		flex: 1;
		min-height: 0;
		overflow: auto;
		padding: 6px;
	}
	.fcp-group-label {
		padding: 8px 9px 4px;
		font-size: 10.5px;
		font-weight: 600;
		letter-spacing: 0.03em;
		color: var(--fusion-ink-faint);
	}
	.fcp-item {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 7px 9px;
		border-radius: 8px;
		font-size: 13px;
		color: var(--fusion-ink-muted);
		text-align: left;
		transition: background-color 80ms ease, color 80ms ease;
	}
	.fcp-item.active {
		background: var(--fusion-accent-soft);
		color: var(--fusion-ink);
	}
	.fcp-item :global(svg) {
		flex: none;
		opacity: 0.78;
	}
	.fcp-item.active :global(svg) {
		color: var(--fusion-brand);
		opacity: 1;
	}
	.fcp-swatch {
		flex: none;
		width: 11px;
		height: 11px;
		border-radius: 50%;
		box-shadow: 0 0 0 2px rgb(128 128 128 / 20%);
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
