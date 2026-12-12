<script lang="ts">
	import { tick, untrack } from 'svelte';

	type Point = { text: string; sources: string[] };
	type Conclusion = { recommendation: Point; agreements: Point[]; disagreements: Point[]; pending: Point[] };
	type Attempt = { id: string; worker: string; model: string; effort: string; status: string; output: string; error: string | null };
	type Round = {
		id: string;
		prompt: string;
		sourceAttemptId: string | null;
		status: string;
		attempts: Attempt[];
		synthesis: Attempt | null;
		conclusion: Conclusion | null;
		error: string | null;
	};
	type ReviewSummary = { id: string; title: string; status: string; updatedAt: string };
	type Review = Omit<ReviewSummary, 'status'> & {
		prompt: string; workspace: string; rounds: Round[]; trigger?: 'manual' | 'auto'; selectionReason?: string | null;
	};

	let { workspace, revision, initialReviewId = null }: {
		workspace: string;
		revision: number;
		initialReviewId?: string | null;
	} = $props();

	const labels: Record<string, string> = {
		reviewing: '复核中', synthesizing: '汇总中', starting: '启动中', running: '运行中',
		completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断',
	};
	const workerNames: Record<string, string> = {
		antigravity: 'Antigravity', 'deepseek-v4-1-flash': 'DeepSeek V4.1 Flash', 'codex-worker': 'Codex',
	};
	const sections = [
		{ key: 'agreements', title: '一致意见', empty: '本轮没有可确认的一致意见。' },
		{ key: 'disagreements', title: '分歧', empty: '汇总未列出分歧。' },
		{ key: 'pending', title: '待验证', empty: '汇总未列出待验证项。' },
	] as const;

	let reviews = $state<ReviewSummary[]>([]);
	let selectedId = $state<string | null>(null);
	let detail = $state<Review | null>(null);
	let loadingList = $state(true);
	let listError = $state('');
	let detailError = $state('');
	let submitError = $state('');
	let formOpen = $state(false);
	let starting = $state(false);
	let title = $state('');
	let prompt = $state('');
	let openAttempt = $state<string | null>(null);
	let followTarget = $state<Attempt | null>(null);
	let followPrompt = $state('');
	let following = $state(false);

	let latest = $derived(detail?.rounds.at(-1));
	let conclusionRound = $derived(detail?.rounds.findLast((round) => round.status === 'completed'));
	let attemptIndex = $derived(new Map(detail?.rounds.flatMap((round, index) =>
		round.attempts.map((a) => [a.id, { attempt: a, round: index + 1 }] as const)
	)));
	let busy = $derived(latest?.status === 'reviewing' || latest?.status === 'synthesizing');
	let completedWorkers = $derived(new Set([...attemptIndex.values()].filter(({ attempt }) => attempt.status === 'completed').map(({ attempt }) => attempt.worker)));
	let partial = $derived(completedWorkers.size === 1 && detail?.rounds[0].attempts.some((a) => !['completed', 'starting', 'running'].includes(a.status)));

	async function request<T>(url: string, options?: RequestInit): Promise<T> {
		const response = await fetch(url, { cache: 'no-store', ...options });
		const data = await response.json().catch(() => null);
		if (!response.ok) throw new Error(data?.error || `请求失败（${response.status}）`);
		if (!data) throw new Error('未收到复核数据。');
		return data;
	}

	async function loadList(signal?: AbortSignal) {
		try {
			const data = await request<{ reviews: ReviewSummary[] }>('/api/fusion/reviews', { signal });
			if (!Array.isArray(data.reviews)) throw new Error('当前服务尚未加载双模型核对功能。');
			if (signal?.aborted) return;
			reviews = data.reviews;
			selectedId ??= initialReviewId || reviews[0]?.id || null;
			listError = '';
		} catch (error) {
			if (!signal?.aborted) listError = (error as Error).message;
		} finally {
			if (!signal?.aborted) loadingList = false;
		}
	}

	async function loadDetail(id: string, signal: AbortSignal) {
		try {
			const data = await request<Review>(`/api/fusion/reviews/${encodeURIComponent(id)}`, { signal });
			if (signal.aborted || selectedId !== id) return;
			detail = data;
			detailError = '';
		} catch (error) {
			if (!signal.aborted && selectedId === id) detailError = (error as Error).message;
		}
	}

	$effect(() => {
		const id = initialReviewId;
		if (id) untrack(() => selectReview(id));
	});

	$effect(() => {
		void revision;
		const controller = new AbortController();
		void loadList(controller.signal);
		return () => controller.abort();
	});

	$effect(() => {
		void revision;
		const id = selectedId;
		if (!id) return;
		const controller = new AbortController();
		void loadDetail(id, controller.signal);
		return () => controller.abort();
	});

	function selectReview(id: string) {
		if (selectedId === id) return;
		selectedId = id;
		detail = null;
		detailError = '';
		openAttempt = null;
		followTarget = null;
		followPrompt = '';
	}

	async function createReview(event: SubmitEvent) {
		event.preventDefault();
		if (!prompt.trim() || starting) return;
		starting = true;
		submitError = '';
		try {
			const created = await request<Review>('/api/fusion/reviews', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ prompt, title, workspace: workspace || undefined }),
			});
			if (!created.id) throw new Error('当前服务尚未加载双模型核对功能。');
			selectReview(created.id);
			detail = created;
			prompt = '';
			title = '';
			formOpen = false;
			await loadList();
		} catch (error) {
			submitError = (error as Error).message;
		} finally {
			starting = false;
		}
	}

	async function jumpToAttempt(id: string) {
		openAttempt = id;
		await tick();
		document.getElementById(id)?.focus();
		document.getElementById(id)?.scrollIntoView({ block: 'nearest' });
	}

	async function startFollowUp(attempt: Attempt) {
		followTarget = attempt;
		followPrompt = '';
		submitError = '';
		await tick();
		document.getElementById('fusion-review-follow-prompt')?.focus();
	}

	async function followUp(event: SubmitEvent) {
		event.preventDefault();
		const id = selectedId;
		if (!id || !followTarget || following) return;
		following = true;
		submitError = '';
		try {
			const updated = await request<Review>(`/api/fusion/reviews/${encodeURIComponent(id)}/follow-up`, {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ attemptId: followTarget.id, prompt: followPrompt }),
			});
			if (selectedId === id) {
				detail = updated;
				followTarget = null;
				followPrompt = '';
			}
			await loadList();
		} catch (error) {
			submitError = (error as Error).message;
		} finally {
			following = false;
		}
	}
</script>

{#snippet pointView(point: Point)}
	<p class="whitespace-pre-wrap break-words text-sm leading-relaxed">{point.text}</p>
	{#if point.sources.length}
		<div class="mt-1 flex flex-wrap gap-x-3 gap-y-1">
			{#each point.sources as id (id)}
				{@const source = attemptIndex.get(id)}
				{#if source}
					<button class="text-xs text-primary underline underline-offset-2" type="button" onclick={() => void jumpToAttempt(id)}>
						看 {workerNames[source.attempt.worker] ?? source.attempt.model} 依据 · 第 {source.round} 轮
					</button>
				{/if}
			{/each}
		</div>
	{/if}
{/snippet}

<section class="p-4 sm:p-5" aria-label="双模型核对">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h3 class="text-base font-semibold">双模型核对</h3>
			<p class="mt-1 text-xs text-muted-foreground">Antigravity 和 DeepSeek 各自检查同一个问题，Codex 汇总建议、分歧和依据。</p>
		</div>
		<button type="button" class="rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground" aria-expanded={formOpen}
			onclick={() => { formOpen = !formOpen; submitError = ''; }}>{formOpen ? '收起表单' : '发起复核'}</button>
	</div>

	{#if formOpen}
		<form class="mt-4 space-y-2 rounded-lg border border-border bg-background/60 p-3" onsubmit={createReview}>
			<label class="block text-xs font-medium" for="fusion-review-title">任务标题（可选）</label>
			<input id="fusion-review-title" bind:value={title} maxlength="100" class="w-full rounded-md border border-border bg-background p-2 text-sm" />
			<label class="block text-xs font-medium" for="fusion-review-prompt">复核问题</label>
			<textarea id="fusion-review-prompt" bind:value={prompt} rows="4" maxlength="8000" required
				class="w-full rounded-md border border-border bg-background p-2 text-sm" placeholder="写明要判断的问题、文件路径或验收条件"></textarea>
			{#if workspace}<p class="break-all text-xs text-muted-foreground">工作目录 {workspace}</p>{/if}
			<button type="submit" disabled={starting || !prompt.trim()} class="rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50">
				{starting ? '正在启动…' : '开始双模型核对'}
			</button>
		</form>
	{/if}

	{#if listError}<p class="mt-3 text-sm text-destructive" role="alert">{listError}</p>{/if}
	{#if submitError}<p class="mt-3 text-sm text-destructive" role="alert">{submitError}</p>{/if}
	{#if loadingList && !detail}
		<p class="mt-4 text-sm text-muted-foreground">正在读取复核任务…</p>
	{:else if reviews.length || selectedId}
		<div class="mt-4 grid gap-4 lg:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)]">
			<ul class="max-h-[28rem] space-y-1 overflow-y-auto" aria-label="复核任务">
				{#each reviews as item (item.id)}
					<li>
						<button type="button" aria-pressed={item.id === selectedId} onclick={() => selectReview(item.id)}
							class="w-full rounded-md border border-transparent px-3 py-2 text-left hover:bg-accent {item.id === selectedId ? 'border-border bg-accent' : ''}">
							<span class="block break-words text-sm font-medium">{item.title}</span>
							<span class="text-xs text-muted-foreground">{labels[item.status] ?? item.status}</span>
						</button>
					</li>
				{/each}
			</ul>

			{#if detailError}
				<p class="text-sm text-destructive" role="alert">{detailError}</p>
			{:else if detail && latest}
				<div class="min-w-0 space-y-4">
					<div>
						<h4 class="break-words text-base font-semibold">{detail.title}</h4>
						<p class="mt-1 text-xs text-muted-foreground" role="status">
							第 {detail.rounds.length} 轮 · {latest.sourceAttemptId ? '定向追问 · ' : ''}{labels[latest.status] ?? latest.status}
						</p>
						{#if detail.trigger === 'auto' && detail.selectionReason}
							<p class="mt-1 break-words text-xs text-muted-foreground">AI 选择理由 · {detail.selectionReason}</p>
						{/if}
						<details class="mt-1 text-xs text-muted-foreground">
							<summary class="cursor-pointer">原始复核问题</summary>
							<p class="mt-2 whitespace-pre-wrap break-words">{detail.prompt}</p>
						</details>
					</div>

					{#if latest.error}<p class="text-sm text-destructive" role="alert">{latest.error}</p>{/if}
					{#if partial}
						<p class="rounded-md border border-border bg-muted/40 p-2 text-xs">目前只有部分节点返回结果，查看结论时请留意依据范围。</p>
					{/if}

					{#if conclusionRound}
						<section class="space-y-3 rounded-lg border border-primary/20 bg-primary/5 p-3" aria-label="任务结论">
							<h5 class="text-sm font-semibold">任务结论 · 第 {detail.rounds.indexOf(conclusionRound) + 1} 轮</h5>
							{#if conclusionRound.id !== latest.id}
								<p class="text-xs text-muted-foreground">当前显示上一份可用结论。第 {detail.rounds.length} 轮{labels[latest.status] ?? latest.status}。</p>
							{/if}
							{#if conclusionRound.conclusion}
								{@const conclusion = conclusionRound.conclusion}
								<div>
									<h6 class="mb-1 text-xs font-semibold">建议与理由</h6>
									{@render pointView(conclusion.recommendation)}
								</div>
								{#each sections as section (section.key)}
									<div>
										<h6 class="mb-1 text-xs font-semibold">{section.title}</h6>
										{#if conclusion[section.key].length}
											<ul class="space-y-2">
												{#each conclusion[section.key] as point}
													<li>{@render pointView(point)}</li>
												{/each}
											</ul>
										{:else}
											<p class="text-xs text-muted-foreground">{section.empty}</p>
										{/if}
									</div>
								{/each}
							{:else}
								<p class="text-xs text-muted-foreground">汇总格式解析失败，以下为 Codex 原始回答。</p>
								<pre class="whitespace-pre-wrap break-words font-sans text-sm">{conclusionRound.synthesis?.output}</pre>
							{/if}
						</section>
					{/if}

					{#if followTarget}
						<form class="space-y-2 rounded-lg border border-border p-3" onsubmit={followUp}>
							<label class="block text-sm font-medium" for="fusion-review-follow-prompt">
								{followTarget.status === 'completed' ? '追问' : '重跑'} {workerNames[followTarget.worker] ?? followTarget.model}
							</label>
							<textarea id="fusion-review-follow-prompt" bind:value={followPrompt} rows="3" maxlength="8000"
								required={followTarget.status === 'completed'} class="w-full rounded-md border border-border bg-background p-2 text-sm"
								placeholder={followTarget.status === 'completed' ? '写明要继续核实的分歧或证据' : '补充要求（留空时重查原问题）'}></textarea>
							<button type="submit" disabled={following || busy} class="rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50">
								{following ? '正在启动…' : '提交'}
							</button>
							<button type="button" class="px-3 py-2 text-xs" disabled={following} onclick={() => (followTarget = null)}>取消</button>
						</form>
					{/if}

					{#each detail.rounds as round, index (round.id)}
						<section class="space-y-2" aria-label={`第 ${index + 1} 轮原始结果`}>
							<h5 class="text-sm font-semibold">第 {index + 1} 轮结果</h5>
							{#if round.sourceAttemptId}
								<p class="whitespace-pre-wrap break-words text-xs text-muted-foreground">{round.prompt}</p>
							{/if}
							{#if round.synthesis?.error}
								<p class="text-xs text-destructive">Codex 汇总：{round.synthesis.error}</p>
							{/if}
							{#each round.attempts as attempt (attempt.id)}
								<div class="rounded-lg border border-border p-2.5">
									<div class="flex flex-wrap items-center justify-between gap-2">
										<button type="button" id={attempt.id} aria-expanded={openAttempt === attempt.id}
											onclick={() => (openAttempt = openAttempt === attempt.id ? null : attempt.id)} class="text-left text-sm font-medium hover:underline">
											{workerNames[attempt.worker] ?? attempt.model} · {labels[attempt.status] ?? attempt.status}
										</button>
										{#if !['starting', 'running'].includes(attempt.status)}
											<button type="button" disabled={busy || following} onclick={() => void startFollowUp(attempt)}
												class="rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50">
												{attempt.status === 'completed' ? '针对这份结果追问' : '重跑此节点'}
											</button>
										{/if}
									</div>
									<p class="mt-1 break-all text-xs text-muted-foreground">{attempt.model} · {attempt.effort}</p>
									{#if openAttempt === attempt.id}
										{#if attempt.error}<p class="mt-2 break-words text-xs text-destructive">{attempt.error}</p>{/if}
										{#if attempt.output}
											<pre class="mt-2 whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 font-sans text-sm">{attempt.output}</pre>
										{:else}
											<p class="mt-2 text-xs text-muted-foreground">暂无原始回答。</p>
										{/if}
									{/if}
								</div>
							{/each}
						</section>
					{/each}
				</div>
			{:else if selectedId}
				<p class="text-sm text-muted-foreground">正在读取任务详情…</p>
			{/if}
		</div>
	{:else if !listError}
		<p class="mt-4 text-sm text-muted-foreground">暂无复核任务。</p>
	{/if}
</section>
