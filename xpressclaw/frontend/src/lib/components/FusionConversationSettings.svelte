<script lang="ts">
	import { onMount } from 'svelte';
	import { Link2 } from '@lucide/svelte';
	import { canvasEnabled, setCanvasEnabled } from '$lib/fusionCanvasVisibility';

	type Entry = { id: string; title: string; source: string; attachedTo: string | null };
	type Settings = { enabled: boolean; conversations: Entry[] };

	const endpoint = '/api/fusion/conversation-links';
	let data = $state<Settings>();
	let error = $state('');
	let saving = $state(false);
	let target = $state('');
	let source = $state('');
	let canvasSaveFailed = $state(false);
	const entries = $derived(data?.conversations ?? []);
	const attached = $derived(entries.filter((entry) => entry.attachedTo));
	const targets = $derived(entries.filter((entry) => !entry.attachedTo));
	const sources = $derived(entries.filter((entry) => entry.id !== target && entry.id !== 'conv-codex-main'
		&& !entry.attachedTo && !attached.some((child) => child.attachedTo === entry.id)));
	const byId = $derived(new Map(entries.map((entry) => [entry.id, entry])));

	async function request(patch?: { enabled: boolean } | { sourceId: string; targetId: string | null }) {
		const previous = data;
		if (data && patch && 'enabled' in patch) data = { ...data, enabled: patch.enabled };
		error = '';
		saving = true;
		try {
			const response = await fetch(endpoint, patch ? {
				method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
			} : { cache: 'no-store' });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || '无法更新对话设置。');
			if (typeof result.enabled !== 'boolean' || !Array.isArray(result.conversations)) return;
			data = result;
			if (!target) {
				const requested = new URLSearchParams(window.location.search).get('group');
				target = result.conversations.find((entry: Entry) => entry.id === requested && !entry.attachedTo)?.id
					|| result.conversations.find((entry: Entry) => !entry.attachedTo)?.id || '';
			}
			source = '';
		} catch (caught) {
			data = previous;
			error = (caught as Error).message;
		} finally { saving = false; }
	}

	onMount(() => {
		void request();
	});
</script>

<section id="fusion-canvas" class="max-w-3xl rounded-lg border border-border bg-card p-4" aria-label="画布设置">
	<label class="flex cursor-pointer items-center justify-between gap-4 text-sm font-medium">
		<span>显示画布</span>
		<input type="checkbox" aria-describedby="canvas-help" checked={$canvasEnabled} onchange={(event) => {
			canvasSaveFailed = !setCanvasEnabled(event.currentTarget.checked);
			if (canvasSaveFailed) event.currentTarget.checked = $canvasEnabled;
		}} />
	</label>
	<p id="canvas-help" class="mt-1 text-sm text-muted-foreground">在已有对话中显示画布入口。关闭后保留所有图形和记录。</p>
	{#if canvasSaveFailed}<p role="alert" class="mt-2 text-sm text-destructive">无法保存画布设置，请检查本地存储权限。</p>{/if}
</section>

{#if data || error}
	<section id="fusion-conversations" class="max-w-3xl rounded-lg border border-border bg-card p-4" aria-labelledby="fusion-link-title">
		<div class="flex items-start justify-between gap-4">
			<div class="min-w-0">
				<h2 id="fusion-link-title" class="flex items-center gap-2 text-sm font-semibold"><Link2 size={16} />对话关联</h2>
				<p class="mt-1 text-sm text-muted-foreground">模型的操作和回复会自动回到原对话。这里可以额外关联已有对话。</p>
			</div>
			{#if data}
				<label class="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-medium">
					<input type="checkbox" checked={data.enabled} disabled={saving}
						onchange={(event) => void request({ enabled: event.currentTarget.checked })} />
					合并显示
				</label>
			{/if}
		</div>
		{#if data?.enabled}
			<form class="mt-4 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
				onsubmit={(event) => { event.preventDefault(); if (source && target) void request({ sourceId: source, targetId: target }); }}>
				<label class="grid min-w-0 gap-1 text-xs text-muted-foreground">
					显示在
					<select bind:value={target} onchange={() => { source = ''; }} class="min-w-0 rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground">
						{#each targets as entry (entry.id)}<option value={entry.id}>{entry.title}</option>{/each}
					</select>
				</label>
				<label class="grid min-w-0 gap-1 text-xs text-muted-foreground">
					要合并的记录
					<select bind:value={source} class="min-w-0 rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground">
						<option value="">选择已有对话</option>
						{#each sources as entry (entry.id)}<option value={entry.id}>{entry.title} · {entry.source}</option>{/each}
					</select>
				</label>
				<button type="submit" disabled={!source || !target || saving} class="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-45">关联</button>
			</form>
		{/if}
		{#if attached.length}
			<ul class="mt-4 divide-y divide-border border-t border-border">
				{#each attached as entry (entry.id)}
					<li class="flex items-center gap-3 py-2.5 text-sm">
						<span class="min-w-0 grow truncate" title={entry.title}>{entry.title}</span>
						<a href={'/conversations/' + entry.attachedTo} class="max-w-[40%] truncate text-xs text-muted-foreground hover:text-primary" title={byId.get(entry.attachedTo ?? '')?.title}>
							归入 {byId.get(entry.attachedTo ?? '')?.title ?? '已关联对话'}
						</a>
						<button type="button" disabled={saving} class="shrink-0 text-xs text-primary hover:underline"
							onclick={() => void request({ sourceId: entry.id, targetId: null })}>解除关联</button>
					</li>
				{/each}
			</ul>
		{/if}
		{#if error}<p role="alert" class="mt-3 text-sm text-destructive">{error}</p>{/if}
	</section>
{/if}
