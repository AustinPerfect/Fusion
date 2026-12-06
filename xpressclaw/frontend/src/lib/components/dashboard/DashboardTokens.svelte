<script lang="ts">
	import type { DashboardRange, DashboardTokenUsage } from '$lib/api';
	let { usage, range }: { usage: DashboardTokenUsage | undefined; range: DashboardRange } = $props();
	function count(value: number | null | undefined): string {
		return value == null ? '—' : value.toLocaleString();
	}
</script>

<div class="border-b border-border/70 px-4 py-3" data-token-usage>
	<div class="flex flex-wrap items-baseline justify-between gap-2">
		<h3 class="text-xs font-semibold">已上报 Token 统计 · {range}</h3>
		<span class="text-[10px] text-muted-foreground">{usage?.reported_responses ?? 0} 次含计数响应</span>
	</div>
	<dl class="mt-2 grid grid-cols-3 gap-x-3 gap-y-2 text-xs">
		{#each [{ label: '总计', value: usage?.total_tokens }, { label: '输入', value: usage?.input_tokens }, { label: '输出', value: usage?.output_tokens }, { label: '缓存读取', value: usage?.cached_read_tokens }, { label: '缓存写入', value: usage?.cached_write_tokens }, { label: '思考推理', value: usage?.thought_tokens }] as item}
			<div class="min-w-0"><dt class="text-[10px] text-muted-foreground">{item.label}</dt><dd class="mt-0.5 break-words font-mono font-medium" data-token-count={item.label}>{count(item.value)}</dd></div>
		{/each}
	</dl>
	<p class="mt-2 text-[10px] leading-relaxed text-muted-foreground">
		{#if !usage?.reported_responses}当前时间窗口内暂无上报的 Token 计数。{/if}
		{#if usage?.unreported_responses}{usage.unreported_responses} 次响应未返回用量字段。{/if}
		每次模型响应结束后自动累计上报。
	</p>
	{#if usage?.recording_started_at}
		<p class="mt-1 text-[10px] text-muted-foreground">记录起始时间：{new Date(usage.recording_started_at).toLocaleString('zh-CN')}</p>
	{/if}
</div>
