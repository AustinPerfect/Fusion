<script lang="ts">
	import { onMount } from 'svelte';
	type Choice = { id: string; label: string; efforts: string[]; defaultEffort: string | null };
	type Selection = { model: string; effort: string | null };
	type Node = { worker: string; name: string; selected: Selection; choices: Choice[]; catalogStale: boolean };

	let { conversationId, inline = false, initial, onSelection, disabled = false }: {
		conversationId?: string; inline?: boolean; initial?: Record<string, Selection>; disabled?: boolean;
		onSelection?: (worker: string, value: Selection) => void;
	} = $props();
	let nodes = $state<Node[]>([]);
	let drafts = $state<Record<string, Selection>>({});
	let loading = $state(false);
	let saving = $state<string | null>(null);
	let error = $state('');
	let notice = $state('');
	let path = $derived(conversationId ? '/api/fusion/chats/' + encodeURIComponent(conversationId) : '/api/fusion/model-settings');
	const effortNames: Record<string, string> = {
		auto: '自动 · 由主控按需分配',
		low: '低 · low',
		medium: '中 · medium',
		high: '高 · high',
		xhigh: '极高 · xhigh',
		max: '最大 · max',
		ultra: '极致 · ultra',
		persistent: '持续 · persistent',
	};
	const tips: Record<string, string> = {
		'codex-worker': '支持 low / medium / high / xhigh / max / ultra / 持续（依模型而定），选「自动」由主控按任务难度分配。',
		antigravity: '常用中或高，所选模型后缀对应推理档位，也可由主控自动选型。',
		'deepseek-v4-1-flash': '常用中或高，特别复杂时可用极高或最大，选「自动」由主控按需分配。',
	};

	async function load() {
		loading = true;
		error = '';
		try {
			const response = await fetch(path + (conversationId ? '/models' : ''), { cache: 'no-store' });
			const result = await response.json();
			if (!response.ok || !Array.isArray(result)) throw new Error(result.error || '无法读取模型目录。');
			nodes = result.map((node: Node) => ({ ...node, selected: initial?.[node.worker] ?? node.selected }));
			drafts = Object.fromEntries(nodes.map((node) => [node.worker, { ...node.selected }]));
		} catch (caught) {
			error = (caught as Error).message;
		} finally { loading = false; }
	}

	onMount(() => { if (inline) void load(); });

	function selectModel(node: Node, model: string) {
		const choice = node.choices.find((item) => item.id === model);
		if (choice) drafts[node.worker] = { model, effort: choice.defaultEffort };
	}

	async function save(node: Node) {
		saving = node.worker;
		error = '';
		notice = '';
		try {
			const draft = { worker: node.worker, ...drafts[node.worker] };
			if (conversationId === 'new') {
				node.selected = { ...drafts[node.worker] };
				onSelection?.(node.worker, node.selected);
				notice = node.name + ' 的设置仅用于这条对话。';
				return;
			}
			const response = await fetch(path, {
				method: 'PATCH', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(conversationId ? { workerModel: draft } : draft),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error || '无法保存模型。');
			node.selected = { ...drafts[node.worker] };
			onSelection?.(node.worker, node.selected);
			notice = node.name + ' 的设置已保存，下次执行生效。';
		} catch (caught) {
			error = (caught as Error).message;
		} finally { saving = null; }
	}
</script>

{#snippet editor()}
	<div class="mt-2 space-y-2">
		{#if !loading && !nodes.length}<button type="button" class="text-xs text-primary underline" onclick={() => void load()}>重读模型目录</button>{/if}
		{#if loading}<p class="text-xs text-muted-foreground" role="status">正在读取模型目录…</p>{/if}
		{#each nodes as node (node.worker)}
			{@const selected = drafts[node.worker]}
			{@const choice = node.choices.find((item) => item.id === selected.model)}
			<fieldset {disabled} class="rounded-md border border-border px-2 py-1.5 text-xs">
				<legend class="px-1 font-medium">{node.name}</legend>
				<div class="flex flex-wrap items-end gap-2">
					<label class="flex min-w-0 grow basis-36 flex-col gap-1">
						<span class="text-muted-foreground">模型</span>
						<select aria-label={node.name + ' 模型'} value={selected.model} disabled={!!saving}
							onchange={(event) => selectModel(node, event.currentTarget.value)}
							class="min-w-0 max-w-full rounded border border-border bg-background px-1.5 py-1">
							{#if !choice}<option value={selected.model}>{selected.model}（已保存）</option>{/if}
							{#each node.choices as item (item.id)}
								<option value={item.id}>{item.label}</option>
							{/each}
						</select>
					</label>
					{#if choice?.efforts.length}
						<label class="flex flex-col gap-1">
							<span class="text-muted-foreground">推理档位</span>
							<select aria-label={node.name + ' 推理档位'} value={selected.effort ?? 'auto'}
								disabled={!!saving || (choice.efforts.length === 1 && node.worker === 'antigravity')}
								onchange={(event) => (selected.effort = event.currentTarget.value)}
								class="rounded border border-border bg-background px-1.5 py-1">
								{#if node.worker !== 'antigravity'}<option value="auto">{effortNames.auto}</option>{/if}
								{#each choice.efforts as effort (effort)}<option value={effort}>{effortNames[effort] ?? effort}</option>{/each}
							</select>
						</label>
					{/if}
					<button type="button" disabled={!!saving || !choice || (selected.model === node.selected.model && selected.effort === node.selected.effort)}
						onclick={() => void save(node)} aria-label={'保存 ' + node.name + ' 模型'}
						class="rounded border border-border px-2 py-1 text-primary hover:bg-accent disabled:opacity-45">保存</button>
				</div>
				{#if tips[node.worker]}<p class="mt-1 text-muted-foreground">{tips[node.worker]}</p>{/if}
				{#if node.catalogStale}<p class="mt-1 text-muted-foreground">目录暂时离线，显示本地选项。</p>{/if}
			</fieldset>
		{/each}
		{#if notice}<p role="status" class="text-xs text-primary">{notice}</p>{/if}
		{#if error}<p role="alert" class="text-xs text-destructive">{error}</p>{/if}
	</div>
{/snippet}

{#if inline}
	{@render editor()}
{:else}
	<details class="rounded-md border border-border p-2.5" ontoggle={(event) => {
	if (event.currentTarget.open && !nodes.length && !loading) void load();
}}>
	<summary class="cursor-pointer text-xs font-semibold">{conversationId ? '本对话模型设置' : '执行节点默认模型'}</summary>
		{@render editor()}
	</details>
{/if}
