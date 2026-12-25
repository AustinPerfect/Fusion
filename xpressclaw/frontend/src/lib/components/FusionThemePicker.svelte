<script lang="ts">
	import { onMount } from 'svelte';
	import { Check, Monitor, Moon, Palette, Sun } from '@lucide/svelte';
	import {
		getThemePreference,
		getThemeStyle,
		resolveTheme,
		setThemePreference,
		setThemeStyle,
		subscribeTheme,
		THEME_STYLES,
		type ThemePreference,
		type ThemeStyleId,
	} from '$lib/theme';
	import { i18n, t, type LocalePreference } from '$lib/i18n.svelte';

	let {
		inline = false,
		onSelect,
	}: {
		inline?: boolean;
		onSelect?: () => void;
	} = $props();

	let open = $state(false);
	let preference = $state<ThemePreference>('system');
	let style = $state<ThemeStyleId>('codex');
	let darkPreview = $state(false);
	let rootEl = $state<HTMLDivElement>();
	let popoverStyle = $state('');

	function togglePopover() {
		if (!open && rootEl) {
			const rect = rootEl.getBoundingClientRect();
			const width = 286;
			const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
			const bottom = Math.max(10, window.innerHeight - rect.top + 8);
			popoverStyle = `left:${left}px;bottom:${bottom}px;`;
		}
		open = !open;
	}

	function syncFromStore() {
		preference = getThemePreference();
		style = getThemeStyle();
		darkPreview = resolveTheme(preference) === 'dark';
	}

	onMount(() => {
		syncFromStore();
		const unsubscribe = subscribeTheme(syncFromStore);
		return unsubscribe;
	});

	const themeEn: Record<string, { name: string; tagline: string }> = {
		codex: { name: 'Codex Native', tagline: 'Clean Apple desktop neutrality' },
		claude: { name: 'Claude Warm Paper', tagline: 'Warm editorial parchment' },
		linear: { name: 'Linear Geek', tagline: 'High-density engineering focus' },
		sage: { name: 'Sage Pine', tagline: 'Calm botanical pine & slate' },
		nord: { name: 'Nord Frost', tagline: 'Low-glare arctic comfort' },
	};
	const activeMeta = $derived(THEME_STYLES.find((item) => item.id === style) ?? THEME_STYLES[0]);
	const modeChoices = $derived<{ id: ThemePreference; label: string; icon: typeof Monitor }[]>([
		{ id: 'light', label: t('浅色', 'Light'), icon: Sun },
		{ id: 'dark', label: t('深色', 'Dark'), icon: Moon },
		{ id: 'system', label: t('跟随系统', 'System'), icon: Monitor },
	]);
	const localeChoices = $derived<{ id: LocalePreference; label: string }[]>([
		{ id: 'zh', label: '中文' },
		{ id: 'en', label: 'English' },
		{ id: 'system', label: t('跟随系统', 'Auto') },
	]);

	function pickMode(next: ThemePreference) {
		preference = next;
		darkPreview = setThemePreference(next) === 'dark';
		onSelect?.();
	}

	function pickStyle(next: ThemeStyleId) {
		style = setThemeStyle(next);
		onSelect?.();
	}
	$effect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				open = false;
			}
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	});
</script>

<svelte:window
	onpointerdown={(event) => {
		if (open && rootEl && !rootEl.contains(event.target as Node)) open = false;
	}}
/>

{#snippet paletteBody()}
	<div class="ftp-section">
		<div class="ftp-heading">
			<span>{t('语言 / Language', 'Language')}</span>
		</div>
		<div class="ftp-mode-group" role="radiogroup" aria-label={t('界面语言', 'Interface language')}>
			{#each localeChoices as loc (loc.id)}
				<button
					type="button"
					class="ftp-mode-btn"
					class:active={i18n.preference === loc.id}
					role="radio"
					aria-checked={i18n.preference === loc.id}
					data-fusion-locale-option={loc.id}
					onclick={() => { i18n.setPreference(loc.id); onSelect?.(); }}
				>
					<span>{loc.label}</span>
				</button>
			{/each}
		</div>
	</div>

	<div class="ftp-section">
		<div class="ftp-heading">
			<span>{t('外观模式', 'Appearance')}</span>
		</div>
		<div class="ftp-mode-group" role="radiogroup" aria-label={t('外观模式', 'Appearance')}>
			{#each modeChoices as mode (mode.id)}
				<button
					type="button"
					class="ftp-mode-btn"
					class:active={preference === mode.id}
					role="radio"
					aria-checked={preference === mode.id}
					data-fusion-mode={mode.id}
					onclick={() => pickMode(mode.id)}
				>
					<mode.icon size={13} strokeWidth={1.85} />
					<span>{mode.label}</span>
				</button>
			{/each}
		</div>
	</div>

	<div class="ftp-section">
		<div class="ftp-heading">
			<span>{t('主题风格', 'Theme')}</span>
			<small>{t(activeMeta.name, themeEn[activeMeta.id]?.name || activeMeta.name)}</small>
		</div>
		<div class="ftp-style-grid" role="radiogroup" aria-label={t('界面主题风格', 'Theme style')}>
			{#each THEME_STYLES as preset (preset.id)}
				{@const colors = darkPreview ? preset.swatches.dark : preset.swatches.light}
				<button
					type="button"
					class="ftp-style-card"
					class:active={style === preset.id}
					role="radio"
					aria-checked={style === preset.id}
					data-fusion-style-option={preset.id}
					onclick={() => pickStyle(preset.id)}
				>
					<span class="ftp-preview" aria-hidden="true" style:background={colors[0]}>
						<span class="ftp-preview-side" style:background={colors[1]}></span>
						<span class="ftp-preview-accent" style:background={colors[2]}></span>
					</span>
					<span class="ftp-style-copy">
						<strong>{t(preset.name, themeEn[preset.id]?.name || preset.name)}</strong>
						<small>{t(preset.tagline, themeEn[preset.id]?.tagline || preset.tagline)}</small>
					</span>
					{#if style === preset.id}
						<span class="ftp-check" aria-hidden="true"><Check size={13} strokeWidth={2.4} /></span>
					{/if}
				</button>
			{/each}
		</div>
	</div>
{/snippet}

{#if inline}
	<div class="ftp-inline">
		{@render paletteBody()}
	</div>
{:else}
	<div class="ftp-anchor" bind:this={rootEl}>
		<button
			type="button"
			class="fusion-icon-button ftp-trigger"
			aria-label="切换主题与外观"
			aria-haspopup="dialog"
			aria-expanded={open}
			title={'主题：' + activeMeta.name + '（点击切换）'}
			onclick={togglePopover}
		>
			<Palette size={15} strokeWidth={1.8} />
			<i
				class="ftp-dot"
				aria-hidden="true"
				style:background={darkPreview ? activeMeta.swatches.dark[2] : activeMeta.swatches.light[2]}
			></i>
		</button>

		{#if open}
			<div class="ftp-popover" style={popoverStyle} role="dialog" aria-label="切换主题与外观">
				{@render paletteBody()}
			</div>
		{/if}
	</div>
{/if}

<style>
	.ftp-anchor {
		position: relative;
	}
	.ftp-trigger {
		position: relative;
	}
	.ftp-dot {
		position: absolute;
		right: 5px;
		bottom: 5px;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		box-shadow: 0 0 0 1.5px var(--fusion-sidebar);
	}
	.ftp-popover {
		position: fixed;
		width: 286px;
		padding: 12px;
		z-index: 90;
		border-radius: 14px;
		border: 1px solid var(--fusion-hairline-strong, var(--fusion-hairline));
		background: var(--fusion-raised);
		color: var(--fusion-ink, hsl(var(--foreground)));
		box-shadow: var(--fusion-popover-shadow);
		display: flex;
		flex-direction: column;
		gap: 12px;
		animation: ftp-pop 120ms ease-out;
	}
	@keyframes ftp-pop {
		from { opacity: 0; transform: translateY(4px) scale(0.985); }
		to { opacity: 1; transform: translateY(0) scale(1); }
	}
	.ftp-inline {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}
	.ftp-section {
		display: flex;
		flex-direction: column;
		gap: 7px;
	}
	.ftp-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.01em;
		color: var(--fusion-ink-faint, hsl(var(--muted-foreground)));
	}
	.ftp-heading small {
		font-size: 11px;
		font-weight: 500;
		color: var(--fusion-brand);
	}
	.ftp-mode-group {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		padding: 3px;
		border-radius: 9px;
		background: var(--fusion-sidebar);
		border: 1px solid var(--fusion-hairline);
	}
	.ftp-mode-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		height: 28px;
		border-radius: 6px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--fusion-ink-muted, hsl(var(--muted-foreground)));
		transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
	}
	.ftp-mode-btn:hover {
		color: var(--fusion-ink, hsl(var(--foreground)));
	}
	.ftp-mode-btn.active {
		background: var(--fusion-raised);
		color: var(--fusion-ink, hsl(var(--foreground)));
		font-weight: 600;
		box-shadow: 0 1px 2px rgb(0 0 0 / 8%), 0 0 0 1px var(--fusion-hairline);
	}
	.ftp-style-grid {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.ftp-inline .ftp-style-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
		gap: 8px;
	}
	.ftp-style-card {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 7px 9px;
		border-radius: 10px;
		border: 1px solid transparent;
		background: transparent;
		text-align: left;
		transition: background-color 120ms ease, border-color 120ms ease;
	}
	.ftp-inline .ftp-style-card {
		border-color: var(--fusion-hairline, hsl(var(--border)));
		padding: 9px 11px;
	}
	.ftp-style-card:hover {
		background: var(--fusion-hover, var(--fusion-active));
	}
	.ftp-style-card.active {
		background: var(--fusion-accent-soft, var(--fusion-active));
		border-color: color-mix(in srgb, var(--fusion-brand) 45%, transparent);
	}
	.ftp-preview {
		position: relative;
		flex: none;
		width: 34px;
		height: 24px;
		border-radius: 6px;
		overflow: hidden;
		border: 1px solid rgb(128 128 128 / 24%);
		box-shadow: inset 0 0 0 0.5px rgb(255 255 255 / 12%);
	}
	.ftp-preview-side {
		position: absolute;
		inset: 0 auto 0 0;
		width: 12px;
		border-right: 1px solid rgb(128 128 128 / 18%);
	}
	.ftp-preview-accent {
		position: absolute;
		right: 5px;
		bottom: 5px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
	}
	.ftp-style-copy {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 1px;
	}
	.ftp-style-copy strong {
		font-size: 12.5px;
		font-weight: 600;
		line-height: 1.3;
		color: var(--fusion-ink, hsl(var(--foreground)));
	}
	.ftp-style-copy small {
		font-size: 10.5px;
		line-height: 1.3;
		color: var(--fusion-ink-faint, hsl(var(--muted-foreground)));
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.ftp-check {
		flex: none;
		color: var(--fusion-brand);
		display: inline-flex;
	}
</style>
