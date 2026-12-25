<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowLeft, ArrowRight, ExternalLink, Globe, Monitor, RefreshCw, Send, Smartphone, Tablet,
	} from '@lucide/svelte';
	import { isNativeMacOSApp, postNativeWindowMessage } from '$lib/theme';
	import { t } from '$lib/i18n.svelte';

	type DevServer = { port: number; label: string; url: string };
	const RECENT_KEY = 'fusion.preview.recent';
	const FALLBACK_PRESETS: DevServer[] = [
		{ port: 5173, label: 'Vite', url: 'http://localhost:5173' },
		{ port: 3000, label: 'Next / Node', url: 'http://localhost:3000' },
		{ port: 8080, label: 'Dev', url: 'http://localhost:8080' },
		{ port: 4321, label: 'Astro', url: 'http://localhost:4321' },
	];

	let address = $state('');
	let activeUrl = $state('');
	let history = $state<string[]>([]);
	let historyIdx = $state(-1);
	let recentUrls = $state<string[]>([]);
	let liveServers = $state<DevServer[]>([]);
	let scanning = $state(false);
	let frameKey = $state(0);
	let viewport = $state<'desktop' | 'tablet' | 'mobile'>('desktop');
	let error = $state('');
	let sentNotice = $state(false);

	const canBack = $derived(historyIdx > 0);
	const canForward = $derived(historyIdx >= 0 && historyIdx < history.length - 1);
	const isLocalUrl = $derived(/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(activeUrl));

	function loadRecent() {
		try {
			const raw = localStorage.getItem(RECENT_KEY);
			if (raw) {
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) recentUrls = parsed.filter((u): u is string => typeof u === 'string').slice(0, 6);
			}
		} catch {}
	}

	function rememberUrl(url: string) {
		recentUrls = [url, ...recentUrls.filter((u) => u !== url)].slice(0, 6);
		try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentUrls)); } catch {}
	}

	async function scanDevServers() {
		scanning = true;
		try {
			const res = await fetch('/api/fusion/dev-servers', { cache: 'no-store' });
			const data = await res.json();
			if (res.ok && Array.isArray(data?.servers)) liveServers = data.servers;
		} catch {} finally {
			scanning = false;
		}
	}

	onMount(() => {
		loadRecent();
		void scanDevServers();
	});

	function normalizeUrl(raw: string): string | null {
		const trimmed = raw.trim();
		if (!trimmed) return null;
		const candidate = /^[a-z]+:\/\//i.test(trimmed)
			? trimmed
			: (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed) ? 'http://' : 'https://') + trimmed;
		try {
			const parsed = new URL(candidate);
			if (!['http:', 'https:'].includes(parsed.protocol)) return null;
			return parsed.href;
		} catch {
			return null;
		}
	}

	function loadUrl(raw: string, pushHistory = true) {
		const normalized = normalizeUrl(raw);
		if (!normalized) {
			error = t('请输入有效的 http:// 或 https:// 地址。', 'Please enter a valid http:// or https:// URL.');
			return;
		}
		error = '';
		address = normalized;
		activeUrl = normalized;
		frameKey += 1;
		rememberUrl(normalized);
		if (pushHistory) {
			const next = history.slice(0, historyIdx + 1);
			if (next.at(-1) !== normalized) {
				next.push(normalized);
				history = next;
				historyIdx = next.length - 1;
			}
		}
	}

	function goBack() {
		if (!canBack) return;
		historyIdx -= 1;
		loadUrl(history[historyIdx], false);
	}

	function goForward() {
		if (!canForward) return;
		historyIdx += 1;
		loadUrl(history[historyIdx], false);
	}

	function openExternal() {
		if (!activeUrl) return;
		if (isNativeMacOSApp()) {
			postNativeWindowMessage({ action: 'openBrowser', url: activeUrl });
		} else {
			window.open(activeUrl, '_blank', 'noopener,noreferrer');
		}
	}

	function sendToChat() {
		if (!activeUrl) return;
		const vp = viewport === 'mobile' ? ' (390px mobile)' : viewport === 'tablet' ? ' (768px tablet)' : '';
		const snippet = t(
			`请结合我正在预览的页面 ${activeUrl}${vp} 检查问题并优化：`,
			`Please inspect the page I'm previewing at ${activeUrl}${vp}: `,
		);
		window.dispatchEvent(new CustomEvent('fusion:chat-action', { detail: { action: 'insertText', text: snippet } }));
		sentNotice = true;
		setTimeout(() => { sentNotice = false; }, 1400);
	}
</script>

<section class="fpp-root" aria-label={t('内置浏览器与实时预览', 'Built-in Browser & Live Preview')}>
	<form
		class="fpp-bar"
		onsubmit={(event) => {
			event.preventDefault();
			loadUrl(address);
		}}
	>
		<button type="button" class="fpp-btn" title={t('后退', 'Back')} aria-label={t('后退', 'Back')} disabled={!canBack} onclick={goBack}>
			<ArrowLeft size={13} />
		</button>
		<button type="button" class="fpp-btn" title={t('前进', 'Forward')} aria-label={t('前进', 'Forward')} disabled={!canForward} onclick={goForward}>
			<ArrowRight size={13} />
		</button>
		<button type="button" class="fpp-btn" title={t('刷新预览', 'Reload')} aria-label={t('刷新预览', 'Reload')} disabled={!activeUrl} onclick={() => (frameKey += 1)}>
			<RefreshCw size={13} />
		</button>
		<div class="fpp-address">
			<Globe size={13} strokeWidth={1.8} />
			<input
				type="text"
				bind:value={address}
				placeholder={t('输入 localhost:5173 或任意网址', 'Enter localhost:5173 or any URL')}
				aria-label={t('预览网址', 'Preview URL')}
			/>
		</div>
		<div class="fpp-vp-group" role="group" aria-label={t('预览视口', 'Viewport')}>
			<button type="button" class="fpp-btn" class:active={viewport === 'desktop'} title={t('桌面视口', 'Desktop')} onclick={() => (viewport = 'desktop')}>
				<Monitor size={13} />
			</button>
			<button type="button" class="fpp-btn" class:active={viewport === 'tablet'} title={t('平板视口 (768px)', 'Tablet (768px)')} onclick={() => (viewport = 'tablet')}>
				<Tablet size={13} />
			</button>
			<button type="button" class="fpp-btn" class:active={viewport === 'mobile'} title={t('移动视口 (390px)', 'Mobile (390px)')} onclick={() => (viewport = 'mobile')}>
				<Smartphone size={13} />
			</button>
		</div>
		<button type="button" class="fpp-send-btn" title={t('把当前页面地址引用到对话输入框', 'Send page URL to chat composer')} disabled={!activeUrl} onclick={sendToChat}>
			<Send size={12} />
			<span>{sentNotice ? t('已引用', 'Sent') : t('引用到对话', 'To Chat')}</span>
		</button>
		<button type="button" class="fpp-btn" title={isNativeMacOSApp() ? t('在原生浏览器打开（无 iframe 限制）', 'Open in native WKWebView (no iframe limits)') : t('在新标签页打开', 'Open in new tab')} aria-label={t('外部打开预览', 'Open externally')} disabled={!activeUrl} onclick={openExternal}>
			<ExternalLink size={13} />
		</button>
	</form>

	{#if error}
		<p class="fpp-error" role="alert">{error}</p>
	{/if}

	{#if activeUrl}
		{#if !isLocalUrl}
			<div class="fpp-banner">
				<span>{t('部分外部网站禁止 iframe 嵌入；若显示空白，点右侧用原生浏览器打开。', 'Some external sites block iframe embeds; if blank, open in native browser.')}</span>
				<button type="button" onclick={openExternal}>{isNativeMacOSApp() ? t('原生浏览器打开', 'Open Native') : t('新窗口打开', 'Open Tab')}</button>
			</div>
		{/if}
		<div class="fpp-stage" class:mobile={viewport === 'mobile'} class:tablet={viewport === 'tablet'}>
			{#key frameKey}
				<iframe
					src={activeUrl}
					title={t('实时页面预览', 'Live Page Preview')}
					class="fpp-frame"
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
				></iframe>
			{/key}
		</div>
	{:else}
		<div class="fpp-empty">
			<Globe size={24} strokeWidth={1.6} />
			<h3>{t('实时预览与本地开发服务', 'Live Preview & Local Dev Servers')}</h3>
			<p>{t('边和模型协作边实时预览页面，支持桌面 / 平板 / 移动视口，并一键把当前页面引用到对话。', 'Preview local apps side-by-side with your agents, switch viewports, and send the active URL straight to chat.')}</p>

			<div class="fpp-section-head">
				<span>{liveServers.length ? t('检测到的本地服务', 'Running Local Servers') : t('常用本地端口', 'Common Local Ports')}</span>
				<button type="button" class="fpp-scan-btn" disabled={scanning} onclick={() => void scanDevServers()}>
					<RefreshCw size={11} class={scanning ? 'animate-spin' : ''} />
					{scanning ? t('检测中…', 'Scanning…') : t('重新检测', 'Rescan')}
				</button>
			</div>
			<div class="fpp-presets">
				{#each (liveServers.length ? liveServers : FALLBACK_PRESETS) as preset (preset.url)}
					<button type="button" class="fpp-preset" class:live={liveServers.length > 0} onclick={() => loadUrl(preset.url)}>
						{#if liveServers.length > 0}<i class="fpp-live-dot" aria-hidden="true"></i>{/if}
						{preset.label} :{preset.port}
					</button>
				{/each}
			</div>

			{#if recentUrls.length}
				<div class="fpp-section-head mt-3">
					<span>{t('最近访问', 'Recent')}</span>
				</div>
				<div class="fpp-presets">
					{#each recentUrls as url (url)}
						<button type="button" class="fpp-preset" onclick={() => loadUrl(url)}>
							{url.replace(/^https?:\/\//, '').slice(0, 32)}
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.fpp-root {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
		background: var(--fusion-chat-paper);
	}
	.fpp-bar {
		flex: none;
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 7px 9px;
		border-bottom: 1px solid var(--fusion-hairline);
		background: var(--fusion-sidebar);
	}
	.fpp-address {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 27px;
		padding: 0 8px;
		border-radius: 7px;
		border: 1px solid var(--fusion-hairline);
		background: var(--fusion-raised);
		color: var(--fusion-ink-faint);
	}
	.fpp-address:focus-within {
		border-color: var(--fusion-brand);
	}
	.fpp-address input {
		flex: 1;
		min-width: 0;
		background: transparent;
		color: var(--fusion-ink);
		font-size: 12px;
	}
	.fpp-address input:focus-visible {
		outline: none;
	}
	.fpp-vp-group {
		display: inline-flex;
		align-items: center;
		gap: 1px;
		padding: 1px;
		border-radius: 7px;
		background: var(--fusion-hover);
	}
	.fpp-btn {
		flex: none;
		width: 26px;
		height: 26px;
		display: inline-grid;
		place-items: center;
		border-radius: 6px;
		color: var(--fusion-ink-muted);
	}
	.fpp-btn:hover:not(:disabled) {
		background: var(--fusion-sidebar-hover);
		color: var(--fusion-ink);
	}
	.fpp-btn.active {
		background: var(--fusion-raised);
		color: var(--fusion-brand);
		box-shadow: 0 1px 2px rgb(0 0 0 / 8%);
	}
	.fpp-btn:disabled {
		opacity: 0.35;
	}
	.fpp-send-btn {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 26px;
		padding: 0 8px;
		border-radius: 6px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--fusion-brand);
		background: var(--fusion-accent-soft);
	}
	.fpp-send-btn:disabled {
		opacity: 0.35;
	}
	.fpp-banner {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 10px;
		border-bottom: 1px solid var(--fusion-hairline);
		background: var(--fusion-chat-wash);
		font-size: 11.5px;
		color: var(--fusion-ink-muted);
	}
	.fpp-banner button {
		flex: none;
		padding: 2px 8px;
		border-radius: 5px;
		font-weight: 550;
		color: var(--fusion-brand);
		background: var(--fusion-accent-soft);
	}
	.fpp-error {
		padding: 6px 12px;
		font-size: 11.5px;
		color: hsl(var(--destructive));
		background: color-mix(in srgb, hsl(var(--destructive)) 8%, transparent);
	}
	.fpp-stage {
		flex: 1;
		min-height: 0;
		display: flex;
		justify-content: center;
		background: var(--fusion-chat-wash);
		overflow: auto;
	}
	.fpp-frame {
		width: 100%;
		height: 100%;
		border: 0;
		background: #ffffff;
	}
	.fpp-stage.tablet {
		padding: 14px;
	}
	.fpp-stage.tablet .fpp-frame {
		width: 768px;
		max-width: 100%;
		border-radius: 12px;
		box-shadow: var(--fusion-popover-shadow);
		border: 1px solid var(--fusion-hairline);
	}
	.fpp-stage.mobile {
		padding: 14px;
	}
	.fpp-stage.mobile .fpp-frame {
		width: 390px;
		max-width: 100%;
		border-radius: 14px;
		box-shadow: var(--fusion-popover-shadow);
		border: 1px solid var(--fusion-hairline);
	}
	.fpp-empty {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 28px 20px;
		text-align: center;
		color: var(--fusion-ink-muted);
	}
	.fpp-empty h3 {
		font-size: 14px;
		font-weight: 600;
		color: var(--fusion-ink);
	}
	.fpp-empty p {
		max-width: 320px;
		font-size: 12px;
		line-height: 1.55;
		color: var(--fusion-ink-faint);
	}
	.fpp-section-head {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		margin-top: 8px;
		font-size: 11px;
		font-weight: 600;
		color: var(--fusion-ink-faint);
	}
	.fpp-scan-btn {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 6px;
		border-radius: 5px;
		color: var(--fusion-ink-muted);
	}
	.fpp-scan-btn:hover {
		background: var(--fusion-sidebar-hover);
		color: var(--fusion-ink);
	}
	.fpp-presets {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 4px;
		max-width: 380px;
	}
	.fpp-preset {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border-radius: 999px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--fusion-ink);
		background: var(--fusion-sidebar);
		border: 1px solid var(--fusion-hairline);
		transition: border-color 110ms ease, background-color 110ms ease;
	}
	.fpp-preset.live {
		border-color: color-mix(in srgb, #10b981 45%, var(--fusion-hairline));
	}
	.fpp-live-dot {
		width: 6px;
		height: 6px;
		border-radius: 999px;
		background: #10b981;
	}
	.fpp-preset:hover {
		border-color: var(--fusion-brand);
		background: var(--fusion-accent-soft);
	}
</style>
