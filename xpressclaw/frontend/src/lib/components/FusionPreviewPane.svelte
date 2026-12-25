<script lang="ts">
	import { ExternalLink, Globe, Monitor, RefreshCw, Smartphone } from '@lucide/svelte';
	import { isNativeMacOSApp, postNativeWindowMessage } from '$lib/theme';

	const PRESETS = [
		{ label: 'Vite :5173', url: 'http://localhost:5173' },
		{ label: 'Next / Node :3000', url: 'http://localhost:3000' },
		{ label: 'Dev :8080', url: 'http://localhost:8080' },
		{ label: 'Docs :4321', url: 'http://localhost:4321' },
	];

	let address = $state('');
	let activeUrl = $state('');
	let frameKey = $state(0);
	let viewport = $state<'desktop' | 'mobile'>('desktop');
	let error = $state('');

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

	function loadUrl(raw: string) {
		const normalized = normalizeUrl(raw);
		if (!normalized) {
			error = '请输入有效的 http:// 或 https:// 地址。';
			return;
		}
		error = '';
		address = normalized;
		activeUrl = normalized;
		frameKey += 1;
	}

	function openExternal() {
		if (!activeUrl) return;
		if (isNativeMacOSApp()) {
			postNativeWindowMessage({ action: 'openBrowser', url: activeUrl });
		} else {
			window.open(activeUrl, '_blank', 'noopener,noreferrer');
		}
	}
</script>

<section class="fpp-root" aria-label="实时预览">
	<form
		class="fpp-bar"
		onsubmit={(event) => {
			event.preventDefault();
			loadUrl(address);
		}}
	>
		<div class="fpp-address">
			<Globe size={13} strokeWidth={1.8} />
			<input
				type="text"
				bind:value={address}
				placeholder="输入 localhost:3000 或预览网址"
				aria-label="预览网址"
			/>
		</div>
		<button type="button" class="fpp-btn" title="刷新预览" aria-label="刷新预览" disabled={!activeUrl} onclick={() => (frameKey += 1)}>
			<RefreshCw size={13} />
		</button>
		<button
			type="button"
			class="fpp-btn"
			class:active={viewport === 'mobile'}
			title={viewport === 'mobile' ? '切换桌面视口' : '切换移动端视口 (390px)'}
			aria-label="切换预览视口"
			onclick={() => (viewport = viewport === 'desktop' ? 'mobile' : 'desktop')}
		>
			{#if viewport === 'mobile'}<Smartphone size={13.5} />{:else}<Monitor size={13.5} />{/if}
		</button>
		<button type="button" class="fpp-btn" title="在独立窗口 / 浏览器打开" aria-label="外部打开预览" disabled={!activeUrl} onclick={openExternal}>
			<ExternalLink size={13} />
		</button>
	</form>

	{#if error}
		<p class="fpp-error" role="alert">{error}</p>
	{/if}

	{#if activeUrl}
		<div class="fpp-stage" class:mobile={viewport === 'mobile'}>
			{#key frameKey}
				<iframe
					src={activeUrl}
					title="实时页面预览"
					class="fpp-frame"
					sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
				></iframe>
			{/key}
		</div>
		<footer class="fpp-foot">
			<span>若外部网站禁止内嵌显示，可点击右上角在独立视图或浏览器打开。</span>
		</footer>
	{:else}
		<div class="fpp-empty">
			<Globe size={24} strokeWidth={1.6} />
			<h3>实时预览与开发服务</h3>
			<p>无需切换窗口，边和模型协作边查看本地前端服务或网页效果。</p>
			<div class="fpp-presets">
				{#each PRESETS as preset (preset.url)}
					<button type="button" class="fpp-preset" onclick={() => loadUrl(preset.url)}>
						{preset.label}
					</button>
				{/each}
			</div>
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
		gap: 5px;
		padding: 8px 10px;
		border-bottom: 1px solid var(--fusion-hairline);
		background: var(--fusion-sidebar);
	}
	.fpp-address {
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 28px;
		padding: 0 9px;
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
	.fpp-btn {
		flex: none;
		width: 28px;
		height: 28px;
		display: inline-grid;
		place-items: center;
		border-radius: 7px;
		color: var(--fusion-ink-muted);
	}
	.fpp-btn:hover:not(:disabled) {
		background: var(--fusion-sidebar-hover);
		color: var(--fusion-ink);
	}
	.fpp-btn.active {
		background: var(--fusion-accent-soft);
		color: var(--fusion-brand);
	}
	.fpp-btn:disabled {
		opacity: 0.35;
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
	.fpp-foot {
		flex: none;
		padding: 6px 12px;
		border-top: 1px solid var(--fusion-hairline);
		background: var(--fusion-sidebar);
		font-size: 11px;
		color: var(--fusion-ink-faint);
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
		max-width: 290px;
		font-size: 12px;
		line-height: 1.55;
		color: var(--fusion-ink-faint);
	}
	.fpp-presets {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 6px;
	}
	.fpp-preset {
		padding: 5px 10px;
		border-radius: 999px;
		font-size: 11.5px;
		font-weight: 500;
		color: var(--fusion-ink);
		background: var(--fusion-sidebar);
		border: 1px solid var(--fusion-hairline);
		transition: border-color 110ms ease, background-color 110ms ease;
	}
	.fpp-preset:hover {
		border-color: var(--fusion-brand);
		background: var(--fusion-accent-soft);
	}
</style>
