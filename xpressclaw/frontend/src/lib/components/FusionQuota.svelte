<script lang="ts">
	import { onMount } from 'svelte';
	import { Gauge, RefreshCw, X } from '@lucide/svelte';
	import { usageStore as usage } from '$lib/stores/usage.svelte';

	let { sidebar = false, lead, targets = [], disabled = false, switchTo, detecting, resumeDetection }: {
		sidebar?: boolean;
		detecting?: boolean;
		resumeDetection?: () => void;
		lead?: string;
		targets?: { id: string; available: boolean; model: string }[];
		disabled?: boolean;
		switchTo?: (worker: string) => void;
	} = $props();

	let dialog: HTMLDialogElement;
	let enabled = $derived(detecting ?? usage.smartDetection);
	function toggleDetection() {
		if (!enabled && resumeDetection) resumeDetection();
		else usage.setSmartDetection(!enabled);
	}
	let route = $derived(usage.routing);
	let isGemini = $derived(targets.some(t => t.id === 'antigravity' && t.model.startsWith('gemini-')));
	let level = $derived(lead === 'codex-worker' ? route?.gpt : lead === 'antigravity' && isGemini ? route?.gemini : null);
	let warn = $derived(level === 'empty' || level === 'low');
	let accounts = $derived(usage.accounts.filter(a => ['codex', 'antigravity'].includes(a.provider)));
	let next = $derived(targets.find(t => t.id === route?.prefer && t.id !== lead && t.available && (t.id !== 'antigravity' || isGemini)));
	const dayTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
	const decimals = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
	const timestamp = (iso: string) => dayTime.format(new Date(iso));
	const percent = (n: number) => n > 0 && n < 0.1 ? '<0.1%' : n > 99.9 && n < 100 ? '>99.9%' : Number(n.toFixed(1)) + '%';

	function open() {
		dialog.showModal();
		void usage.refresh(false);
	}
	onMount(() => usage.subscribe());
</script>

{#if sidebar}
	<button type="button" class="fusion-nav-item quota-nav" aria-haspopup="dialog" onclick={open}>
		<Gauge size={16} strokeWidth={1.75}/>额度与积分
	</button>
{:else}
	<div class="quota-actions">
		<button type="button" class="quota-link" aria-haspopup="dialog" aria-label="查看额度与积分" title="额度与积分" onclick={open}>
			<Gauge size={14} />额度与积分
		</button>
		{@render detectionSwitch('智能检测')}
	</div>
{/if}

{#snippet detectionSwitch(label: string)}
	<button type="button" class="detect-toggle" role="switch" aria-label={label}
		aria-checked={enabled} disabled={disabled} onclick={toggleDetection}>
		智能检测<i></i>
	</button>
{/snippet}

<dialog bind:this={dialog} aria-label="额度与积分">
	<header>
		<h2>额度与积分</h2>
		<button type="button" class="icon" disabled={usage.refreshing} aria-label="刷新额度" title="刷新额度" onclick={() => void usage.refresh(true)}>
			<RefreshCw size={15} class={usage.refreshing ? 'animate-spin' : ''} />
		</button>
		<button type="button" class="icon" aria-label="关闭额度窗口" onclick={() => dialog.close()}><X size={18} /></button>
	</header>
	<div class="body">
		{#if usage.error}
			<p role="alert">刷新失败，{accounts.length ? '以下为上次读数，' : ''}暂不按额度选模型。</p>
		{:else if usage.loading && !accounts.length}
			<p role="status">正在读取本机账号额度…</p>
		{/if}
		{#each accounts as account (account.id)}
			{@const codex = account.provider === 'codex'}
			{@const balance = account.balances.find(b => b.unit === 'credits')}
			<section class:gemini={!codex} aria-label={codex ? 'GPT 额度' : 'Gemini 额度'}>
				<div class="provider">
					<i></i><h3>{codex ? 'GPT' : 'Gemini'}</h3>
					<small>{account.harness}{account.plan_label ? ' · ' + account.plan_label.charAt(0).toUpperCase() + account.plan_label.slice(1) : ''}</small>
					{#if account.observed_at}<small class="sample">{timestamp(account.observed_at)}</small>{/if}
				</div>
				{#if account.error}
					<p>{account.error}</p>
				{:else}
					{#each account.windows as win (win.id)}
						{@const amount = win.remaining_pct}
						<div class="meter" data-tone={codex && amount === 0 && route?.gpt !== 'empty' ? 'default' : win.tone}>
							<div class="line"><b>{codex ? '套餐 · ' : ''}{win.label}</b><strong>{amount == null ? '余量未知' : '剩余 ' + percent(amount)}</strong></div>
							{#if amount != null}<div class="track"><div style:width={amount + '%'}></div></div>{/if}
							<small>{win.resets_at ? (Date.parse(win.resets_at) <= usage.now ? '等待更新' : timestamp(win.resets_at) + ' 重置') : '未提供重置时间'}</small>
						</div>
					{:else}
						<p>未提供套餐余量</p>
					{/each}
					{#if codex}
						<div class="credits">
							<div class="line"><b>可用积分</b><strong>{balance?.unlimited ? '不限量' : balance?.remaining != null ? decimals.format(balance.remaining) : balance?.has_credits ? '有积分，余额未知' : '未提供'}</strong></div>
							<small>{balance?.expires_at ? timestamp(balance.expires_at) + ' 到期' : 'Codex 未提供积分到期日'}</small>
						</div>
					{/if}
				{/if}
			</section>
		{/each}
		{#if route}
			<div class="advice" role="status">
				{route.advice}
				{#if next && switchTo && warn}
					<button type="button" disabled={disabled} onclick={() => {
						if (next) { switchTo?.(next.id); dialog.close(); }
					}}>本对话改用 {next.id === 'antigravity' ? 'Gemini' : 'GPT'}</button>
				{/if}
			</div>
		{/if}
		<div class="detection-row">
			<b>模型调度</b>
			{@render detectionSwitch('智能检测开关')}
		</div>
		<p class="explain">逐轮选择模型，轻量文字任务优先用 DeepSeek。手动选择后固定本对话的模型，可随时恢复智能检测。</p>
		{#if usage.snapshot}
			<small class="stamp">各模型按本地时间显示最近查询时间</small>
		{/if}
	</div>
</dialog>

<style>
	.quota-nav { width: 100%; }
	.quota-actions, .detect-toggle, .detection-row { display: flex; align-items: center; gap: 7px; }
	.quota-actions { flex: none; gap: 14px; margin-left: auto; }
	.detection-row { justify-content: space-between; margin: 14px 0 6px; }
	.detect-toggle { color: var(--fusion-chat-quiet, hsl(var(--muted-foreground))); font-size: 12px; white-space: nowrap; }
	.detect-toggle i { width: 26px; height: 15px; border-radius: 20px; background: #92959c; padding: 2px; transition: background 120ms; }
	.detect-toggle i::after { content: ''; display: block; width: 11px; height: 11px; background: #fff; border-radius: 50%; transition: transform 120ms; }
	.detect-toggle[aria-checked=true] i { background: #20856c; }
	.detect-toggle[aria-checked=true] i::after { transform: translateX(11px); }
	.sample { margin-left: auto; white-space: nowrap; }
	.quota-link { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: 11px; white-space: nowrap; color: var(--fusion-chat-quiet); }
	.quota-link:hover { text-decoration: underline; text-underline-offset: 3px; }
	dialog {
		--ink: hsl(var(--foreground)); --quiet: hsl(var(--muted-foreground)); --line: var(--fusion-hairline);
		--low: #9f5219; --out: #b03c39; --ok: var(--fusion-brand);
		margin: auto; width: min(420px, calc(100vw - 28px)); padding: 0;
		background: var(--fusion-raised); color: var(--ink);
		border-radius: 18px; border: 1px solid var(--line);
		max-height: min(800px, calc(100dvh - 32px)); box-shadow: 0 18px 80px #0002;
		font-size: 13px; line-height: 1.45; text-align: left; font-variant-numeric: tabular-nums;
	}
	dialog[open] { display: flex; flex-direction: column; }
	dialog::backdrop { background: rgb(15 19 23 / 30%); }
	:global(.dark) dialog { --low: #ffc482; --out: #ff9c95; }
	header, .provider, .line { display: flex; align-items: center; gap: 8px; }
	header { padding: 15px 17px 11px 22px; gap: 3px; border-bottom: 1px solid var(--line); }
	h2 { margin-right: auto; font-size: 16px; font-weight: 600; }
	.icon { display: grid; place-items: center; border-radius: 8px; width: 30px; height: 30px; color: var(--quiet); }
	.icon:hover { background: var(--fusion-active); }
	.body { padding: 0 22px 18px; overflow-y: auto; overscroll-behavior: contain; }
	section { padding: 17px 0; }
	section + section { border-top: 1px solid var(--line); }
	section.gemini { --ok: #3268ba; }
	:global(.dark) section.gemini { --ok: #90b9ff; }
	.provider i { width: 8px; height: 8px; background: var(--ok); border-radius: 50%; }
	h3 { font-size: 14px; font-weight: 620; }
	.line { justify-content: space-between; }
	b { font-weight: 450; }
	strong { font-weight: 600; }
	small, p { font-size: 11.5px; color: var(--quiet); }
	p { margin-top: 8px; line-height: 1.6; }
	.meter, .credits { margin-top: 13px; }
	.meter { --fill: var(--ok); }
	.meter[data-tone="default"] { --fill: var(--quiet); }
	.meter[data-tone="warning"] { --fill: var(--low); }
	.meter[data-tone="danger"] { --fill: var(--out); }
	.meter strong { color: var(--fill); }
	.track { height: 5px; overflow: hidden; border-radius: 4px; background: var(--fusion-active); margin: 5px 0 3px; }
	.track div { background: var(--fill); height: 100%; border-radius: inherit; }
	.credits { display: flex; flex-direction: column; gap: 3px; }
	.credits strong { font-size: 16px; }
	.advice { padding: 10px 12px; border-radius: 10px; background: var(--fusion-sidebar); font-size: 12px; line-height: 1.6; }
	.advice button { display: block; font-weight: 600; margin-top: 5px; text-decoration: underline; text-underline-offset: 3px; }
	button:disabled { opacity: .55; }
	.explain { margin: 5px 0 0; }
	.stamp { display: block; margin-top: 13px; font-size: 10.5px; }
</style>
