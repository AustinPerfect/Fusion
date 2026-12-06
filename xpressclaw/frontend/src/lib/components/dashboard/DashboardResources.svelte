<script lang="ts">
	import { onMount } from 'svelte';
	import type { ResourceCapacity } from '$lib/api';
	import { resourceStore } from '$lib/stores/resources.svelte';
	import { timeAgo } from '$lib/utils';

	let { needsAttention }: { needsAttention: number } = $props();
	let resources = $derived(resourceStore.resources);
	let loading = $derived(resourceStore.loading);
	let error = $derived(resourceStore.error);
	let stale = $derived(resourceStore.stale);
	let paused = $derived(resourceStore.paused);

	onMount(() => resourceStore.subscribe());

	function refresh() {
		resourceStore.retry();
	}

	function bytes(value: number): string {
		const unit = value >= 1024 ** 3 ? 'GiB' : 'MiB';
		return `${(value / (unit === 'GiB' ? 1024 ** 3 : 1024 ** 2)).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;
	}
	function percent(value: number | null | undefined): string {
		return value == null ? (loading ? '加载中…' : '不可用') : `${value.toFixed(0)}%`;
	}
</script>

{#snippet meter(label: string, value: number | null | undefined)}
	{#if value != null}
		<div class="meter" class:high={value >= 90} role="meter" aria-label={label} aria-valuenow={value} aria-valuemin="0" aria-valuemax="100" aria-valuetext={`已使用 ${value.toFixed(0)}%`}>
			<span style:width={`${Math.max(0, Math.min(100, value))}%`}></span>
		</div>
	{/if}
{/snippet}

{#snippet capacityDetails(capacity: ResourceCapacity | null | undefined)}
	{#if capacity}
		<p class="note">已用 {bytes(capacity.used_bytes)} / 共 {bytes(capacity.total_bytes)}</p>
		<p class="note">可用 {bytes(capacity.available_bytes)}</p>
	{/if}
{/snippet}

<section aria-label="实时资源概览" data-resource-summary>
	<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
		<span title="运行本控制面板的本机资源状态（内存按 macOS 活动监视器口径计算，不含可回收文件缓存）">本机系统资源 · {paused ? '已停止' : '实时'} · 全部项目</span>
		<span role="status" data-resource-status class:text-amber-600={stale}>
			{#if paused} 已停止自动检测
			{:else if stale} {resources ? `数据偏旧 · 上次采样 ${timeAgo(resources.sampled_at)}` : '资源监控暂不可用'}
			{:else} 每 5 秒自动刷新 {/if}
		</span>
		<button
			type="button"
			onclick={resourceStore.togglePause}
			class="rounded-md border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-foreground transition hover:bg-accent"
		>
			{paused ? '恢复检测' : '停止检测'}
		</button>
		{#if error && !paused}<button type="button" onclick={refresh} class="underline underline-offset-2">重试采集</button>{/if}
	</div>
	<div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
		<div class="resource-card" data-kpi="cpu">
			<h2>CPU 负载</h2>
			<div class="value">{resources && resources.cpu_count > 0 && resources.cpu_percent == null ? '采样中…' : percent(resources?.cpu_percent)}</div>
			{@render meter('CPU 使用率', resources?.cpu_percent)}
			<p class="note">{resources?.cpu_count ? `${resources.cpu_count} 逻辑核心 · 总体负载` : '本机 CPU 负载'}</p>
		</div>
		<div class="resource-card" data-kpi="memory">
			<h2>内存</h2>
			<div class="value">{percent(resources?.memory?.used_percent)}</div>
			{@render meter('内存使用率', resources?.memory?.used_percent)}
			{@render capacityDetails(resources?.memory)}
		</div>
		<div class="resource-card" data-kpi="disk">
			<h2>磁盘</h2>
			{#if resources?.disks?.length}
				{#each resources.disks as disk}
					<div class="disk-volume" title={disk.mount_point ?? '磁盘挂载点不可用'}>
						<div class="value">{percent(disk.capacity?.used_percent)}</div>
						{@render meter(`${disk.locations.join(' / ')} 磁盘使用率`, disk.capacity?.used_percent)}
						<p class="note">{disk.locations.join(' + ')}</p>
						{@render capacityDetails(disk.capacity)}
					</div>
				{/each}
			{:else}<div class="value">{loading ? '加载中…' : '不可用'}</div>{/if}
		</div>
		<div class="resource-card" class:attention={needsAttention > 0} data-kpi="needs-attention">
			<h2>待关注事项</h2>
			<div class="value">{needsAttention}</div>
			<p class="note">等待输入或执行异常</p>
			<p class="note">当前项目范围</p>
		</div>
	</div>
</section>

<style>
	.resource-card { min-width: 0; border: 1px solid hsl(var(--border)); border-radius: .875rem; background: hsl(var(--card) / .94); padding: .9rem 1rem; box-shadow: 0 1px 2px rgb(0 0 0 / .04); }
	h2 { font-size: .75rem; font-weight: 600; color: hsl(var(--muted-foreground)); }
	.value { margin: .35rem 0; font-size: clamp(1.15rem, 2.5vw, 1.75rem); font-weight: 650; letter-spacing: -.035em; font-variant-numeric: tabular-nums; }
	.note { margin-top: .2rem; font-size: .65rem; color: hsl(var(--muted-foreground)); overflow-wrap: anywhere; }
	.meter { height: .3rem; overflow: hidden; margin: .4rem 0; background: hsl(var(--muted)); border-radius: 1rem; }
	.meter span { display: block; height: 100%; background: hsl(var(--primary)); }
	.meter.high span { background: hsl(var(--warning)); }
	.attention { border-color: hsl(var(--warning) / .3); background: linear-gradient(135deg, hsl(var(--card)), hsl(var(--warning-tint))); }
	.disk-volume + .disk-volume { margin-top: .6rem; border-top: 1px solid hsl(var(--border)); padding-top: .3rem; }
</style>
