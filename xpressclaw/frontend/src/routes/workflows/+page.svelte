<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { agents, fusionWorkflows, schedules, workflows } from '$lib/api';
	import type { Agent, FusionWorkflowOptions, Schedule, Workflow } from '$lib/api';
	import { isTransientRefreshError, subscribeLiveUpdates, usePaneActive } from '$lib/liveUpdates';
	import { timeAgo } from '$lib/utils';
	import { serverTimestampMs } from '$lib/serverTime';
	import { dateLabel } from '$lib/taskPlanning';
	import yaml from 'js-yaml';

	let workflowList = $state<Workflow[]>([]);
	let scheduleList = $state<Schedule[]>([]);
	let agentList = $state<Agent[]>([]);
	let loading = $state(true);
	let fusionOptions = $state<FusionWorkflowOptions | null>(null);
	let savingAutoReview = $state(false);
	let fusionOptionsError = $state('');
	let includeCompletedOnce = $state(false);
	const paneActive = usePaneActive();
	let unsubscribeLiveUpdates: (() => void) | null = null;
	let confirmDeleteId = $state<string | null>(null);
	let showScheduleCreate = $state(false);
	let scheduleForm = $state({
		schedule_type: 'cron' as 'cron' | 'once',
		name: '',
		cron: '',
		run_at: '',
		agent_id: '',
		title: '',
		description: '',
		quota_gate_enabled: false,
		quota_min_remaining_pct: 20,
		quota_window: 'any',
	});
	let scheduleFormError = $state('');
	let creatingSchedule = $state(false);
	let handledScheduleCreateRequest = '';

	let sortedWorkflows = $derived([...workflowList].sort((left, right) =>
		(serverTimestampMs(right.updated_at) ?? 0) - (serverTimestampMs(left.updated_at) ?? 0)
		|| right.id.localeCompare(left.id)
	));
	let sortedSchedules = $derived([...scheduleList].sort((left, right) =>
		Number(right.enabled) - Number(left.enabled)
		|| (serverTimestampMs(right.last_run ?? right.created_at) ?? 0) - (serverTimestampMs(left.last_run ?? left.created_at) ?? 0)
		|| right.id.localeCompare(left.id)
	));
	let enabledWorkflowCount = $derived(workflowList.filter((workflow) => workflow.enabled && (workflow.default_for_tasks || workflowMetadata(workflow.yaml_content).timing)).length);
	let activeScheduleCount = $derived(scheduleList.filter((schedule) => scheduleEnabled(schedule)).length);

	$effect(() => {
		const requestKey = `${$page.url.pathname}${$page.url.search}`;
		if ($page.url.searchParams.get('new') !== 'schedule') {
			handledScheduleCreateRequest = '';
			return;
		}
		if (agentList.length === 0 || handledScheduleCreateRequest === requestKey) return;

		handledScheduleCreateRequest = requestKey;
		showScheduleCreate = true;
		if (!scheduleForm.agent_id) scheduleForm.agent_id = agentList[0].id;
	});

	let automationsGeneration = 0;
	let appliedWorkflowsGeneration = 0;
	let appliedSchedulesGeneration = 0;

	onMount(() => {
		const initialLoad = loadAll();
		unsubscribeLiveUpdates = subscribeLiveUpdates(
			['workflows', 'schedules'],
			async () => {
				await initialLoad;
				await loadAutomations(true);
			},
			{ active: paneActive, fallbackIntervalMs: 10000 }
		);
	});

	onDestroy(() => {
		unsubscribeLiveUpdates?.();
		unsubscribeLiveUpdates = null;
	});

	async function loadAll() {
		await Promise.all([loadAutomations(), loadAgents(), loadFusionOptions()]);
		loading = false;
	}

	async function loadFusionOptions() {
		try { fusionOptions = await fusionWorkflows.options(); } catch {}
	}

	async function setAutoReview(autoReview: boolean) {
		if (!fusionOptions || savingAutoReview) return;
		const previous = fusionOptions;
		fusionOptions = { ...previous, autoReview };
		savingAutoReview = true;
		fusionOptionsError = '';
		try {
			fusionOptions = await fusionWorkflows.setAutoReview(autoReview);
		} catch (error) {
			fusionOptions = previous;
			fusionOptionsError = error instanceof Error ? error.message : String(error);
		} finally {
			savingAutoReview = false;
		}
	}

	async function loadAutomations(rethrowTransient = false) {
		const gen = ++automationsGeneration;
		const requestedIncludeCompletedOnce = includeCompletedOnce;
		let transientError: unknown = null;
		let workflowsOk = true;
		let schedulesOk = true;
		const [nextWorkflows, nextSchedules] = await Promise.all([
			workflows.list().catch((err) => {
				workflowsOk = false;
				if (isTransientRefreshError(err)) transientError ??= err;
				return workflowList;
			}),
			schedules.list(undefined, { includeCompletedOnce: requestedIncludeCompletedOnce }).catch((err) => {
				schedulesOk = false;
				if (isTransientRefreshError(err)) transientError ??= err;
				return scheduleList;
			}),
		]);
		if (workflowsOk && gen >= appliedWorkflowsGeneration) {
			appliedWorkflowsGeneration = gen;
			workflowList = nextWorkflows;
		}
		if (schedulesOk && requestedIncludeCompletedOnce === includeCompletedOnce && gen >= appliedSchedulesGeneration) {
			appliedSchedulesGeneration = gen;
			scheduleList = nextSchedules;
		}
		if (rethrowTransient && transientError !== null) {
			throw transientError;
		}
	}

	async function loadAgents() {
		agentList = await agents.list().catch(() => []);
		if (!scheduleForm.agent_id && agentList.length > 0) scheduleForm.agent_id = agentList[0].id;
	}

	function workflowMetadata(yamlContent: string): { steps: number; flows: number; inputs: number; cron: string | null; runAt: string | null; timing: string | null; quotaMinRemaining: number | null; sourceTaskOnly: boolean } {
		const stepMatches = yamlContent.match(/^\s+- id:/gm);
		type StepSummary = { type?: string; steps?: StepSummary[]; body?: StepSummary[] };
		let definition: { inputs?: Record<string, unknown>; schedule?: { cron?: string; run_at?: string; quota_gate?: { min_remaining_pct?: number } }; flows?: Record<string, { steps?: StepSummary[] }> } = {};
		try { definition = yaml.load(yamlContent) as typeof definition; } catch {}
		const continuesSourceTask = (steps: StepSummary[]): boolean =>
			steps.some((step) => step.type === 'continue' || continuesSourceTask(step.steps ?? step.body ?? []));
		const quotaMin = definition?.schedule?.quota_gate?.min_remaining_pct;
		return {
			steps: stepMatches?.length ?? 0,
			flows: Math.max(1, Object.keys(definition?.flows ?? {}).length),
			inputs: Object.keys(definition?.inputs ?? {}).length,
			cron: definition?.schedule?.cron?.trim() || null,
			runAt: definition?.schedule?.run_at || null,
			timing: definition?.schedule?.run_at ? dateLabel(definition.schedule.run_at) : definition?.schedule?.cron?.trim() || null,
			quotaMinRemaining: typeof quotaMin === 'number' ? quotaMin : null,
			sourceTaskOnly: Object.values(definition?.flows ?? {}).some((flow) => continuesSourceTask(flow.steps ?? [])),
		};
	}

	async function toggleWorkflow(workflow: Workflow) {
		try {
			if (workflow.enabled) await workflows.disable(workflow.id);
			else await workflows.enable(workflow.id);
			await loadAutomations();
		} catch {}
	}

	async function deleteWorkflow(id: string) {
		try {
			await workflows.delete(id);
			confirmDeleteId = null;
			await loadAutomations();
		} catch {}
	}

	function openScheduleCreate() {
		if (agentList.length === 0) return;
		if (showScheduleCreate) {
			void closeScheduleCreate();
			return;
		}
		scheduleFormError = '';
		if (!scheduleForm.agent_id) scheduleForm.agent_id = agentList[0].id;
		showScheduleCreate = true;
	}

	async function closeScheduleCreate() {
		showScheduleCreate = false;
		if ($page.url.searchParams.get('new') !== 'schedule') return;

		const consumedUrl = new URL($page.url);
		consumedUrl.searchParams.delete('new');
		await goto(`${consumedUrl.pathname}${consumedUrl.search}${consumedUrl.hash}`, {
			replaceState: true,
			keepFocus: true,
			noScroll: true,
		});
	}

	async function createSchedule() {
		const timing = scheduleForm.schedule_type === 'once' ? scheduleForm.run_at : scheduleForm.cron;
		if (!scheduleForm.name.trim() || !timing.trim() || !scheduleForm.agent_id || !scheduleForm.title.trim() || creatingSchedule) return;
		creatingSchedule = true;
		scheduleFormError = '';
		try {
			const common = {
				name: scheduleForm.name.trim(),
				agent_id: scheduleForm.agent_id,
				title: scheduleForm.title.trim(),
				description: scheduleForm.description.trim() || undefined,
				...(scheduleForm.quota_gate_enabled
					? {
						quota_gate: {
							min_remaining_pct: Math.max(0, Math.min(100, Number(scheduleForm.quota_min_remaining_pct) || 0)),
							window: scheduleForm.quota_window || 'any',
							on_limit: 'wait_for_reset' as const,
						},
					}
					: {}),
			};
			if (scheduleForm.schedule_type === 'once') {
				await schedules.createOnce({ ...common, run_at: new Date(scheduleForm.run_at).toISOString() });
			} else {
				await schedules.create({ ...common, cron: scheduleForm.cron.trim() });
			}
			scheduleForm = {
				schedule_type: 'cron',
				name: '',
				cron: '',
				run_at: '',
				agent_id: agentList[0]?.id ?? '',
				title: '',
				description: '',
				quota_gate_enabled: false,
				quota_min_remaining_pct: 20,
				quota_window: 'any',
			};
			await closeScheduleCreate();
			await loadAutomations();
		} catch (error) {
			scheduleFormError = error instanceof Error ? error.message : String(error);
		} finally {
			creatingSchedule = false;
		}
	}

	function agentName(id: string): string {
		const agent = agentList.find((candidate) => candidate.id === id);
		return agent?.title || agent?.name || id;
	}

	function scheduleTiming(schedule: Schedule): string {
		if (schedule.schedule_type === 'once' && schedule.run_at) {
			const parsed = serverTimestampMs(schedule.run_at);
			return `单次 · ${parsed === null ? schedule.run_at : new Date(parsed).toLocaleString()}`;
		}
		return schedule.cron;
	}

	function completedOneShot(schedule: Schedule): boolean {
		return schedule.schedule_type === 'once' && schedule.run_count > 0;
	}

	function scheduleEnabled(schedule: Schedule): boolean {
		return schedule.enabled && !completedOneShot(schedule);
	}

	async function toggleSchedule(schedule: Schedule) {
		if (schedule.enabled) await schedules.disable(schedule.id);
		else await schedules.enable(schedule.id);
		await loadAutomations();
	}

	async function triggerSchedule(schedule: Schedule) {
		try {
			const result = await schedules.trigger(schedule.id);
			window.alert('message' in result ? 'Conversation wake-up sent.' : `Task created: ${result.title}`);
			await loadAutomations();
		} catch (error) {
			window.alert(String(error));
		}
	}

	async function deleteSchedule(schedule: Schedule) {
		if (!window.confirm(`删除“${schedule.name}”？`)) return;
		await schedules.delete(schedule.id);
		await loadAutomations();
	}
</script>

<div data-automations-scroll data-workflows-scroll class="workspace-scroll-y h-full">
	<div class="mx-auto max-w-7xl space-y-10 p-4 sm:p-6">
		<header class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
			<div>
				<h1 class="text-2xl font-bold">自动化</h1>
				<p class="mt-1 text-sm text-muted-foreground">
					{#if fusionOptions}
						1 个内置工作流 · {fusionOptions.autoReview ? 'AI 按需选择' : '仅手动运行'}
					{:else}
						{workflowList.length} 个工作流 · {enabledWorkflowCount} 个自动触发 · {activeScheduleCount} 个定时任务
					{/if}
				</p>
			</div>
			<div class="flex flex-wrap gap-2">
				<a href="/workflows/new" class="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90">{fusionOptions ? '浏览工作流模板' : '新建工作流'}</a>
				{#if !fusionOptions}
					<button type="button" onclick={openScheduleCreate} disabled={agentList.length === 0} class="rounded-md border border-border bg-card px-4 py-2 text-sm font-medium transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50">新建定时任务</button>
				{/if}
			</div>
		</header>

		<section id="workflows" class="scroll-mt-4 space-y-4">
			<div>
				<h2 class="text-lg font-semibold">工作流</h2>
				<p class="mt-1 text-sm text-muted-foreground">把可重复的步骤、判断和复核组织成工作流。</p>
			</div>

			{#if loading}
				<div class="text-sm text-muted-foreground">正在载入自动化…</div>
			{:else if fusionOptions}
				<article data-fusion-workflow class="space-y-4 rounded-lg border border-border bg-card p-4">
					<div class="flex flex-wrap items-start justify-between gap-3">
						<div>
							<h3 class="text-base font-semibold">双模型核对</h3>
							<p class="mt-1 text-sm text-muted-foreground">Antigravity 和 DeepSeek 分别检查同一个问题，Codex 汇总它们的结论、分歧和依据。</p>
						</div>
						<a href="/dashboard?tab=reviews" class="rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-accent">打开双模型核对</a>
					</div>
					<div>
						<label class="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
							<input type="checkbox" class="h-4 w-4 accent-primary" checked={fusionOptions.autoReview} disabled={savingAutoReview}
								onchange={(event) => void setAutoReview(event.currentTarget.checked)} />
							允许 AI 按需运行双模型核对
						</label>
						<p class="mt-1 text-xs text-muted-foreground">第二份独立判断可能改变结论或发现重要遗漏时，Codex 才会发起，并把理由记在任务中。</p>
						{#if fusionOptionsError}<p role="alert" class="mt-1 text-xs text-destructive">{fusionOptionsError}</p>{/if}
					</div>
					<details class="border-t border-border pt-3">
						<summary class="cursor-pointer text-sm font-medium">可选分析提示词（{fusionOptions.prompts.length} 种）</summary>
						<p class="mt-2 text-xs text-muted-foreground">改编自数字生命卡兹克的文章。Codex 或当次执行模型可按需选一种。</p>
						<ul class="mt-2 grid gap-2 sm:grid-cols-2">
							{#each fusionOptions.prompts as prompt (prompt.id)}
								<li class="rounded-md bg-muted/30 p-2">
									<div class="text-xs font-medium">{prompt.name} <span class="font-normal text-muted-foreground">· {prompt.category}</span></div>
									<p class="mt-1 text-xs text-muted-foreground">{prompt.when}</p>
								</li>
							{/each}
						</ul>
					</details>
				</article>
			{:else if sortedWorkflows.length === 0}
				<div class="space-y-3 rounded-lg border border-dashed border-border bg-card p-8 text-center">
					<p class="text-sm font-medium">暂无工作流</p>
					<p class="text-xs text-muted-foreground">可以从流程、复核或目标迭代模板开始。</p>
					<a href="/workflows/new" class="inline-flex rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">创建工作流</a>
				</div>
			{:else}
				<div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
					{#each sortedWorkflows as workflow (workflow.id)}
						{@const metadata = workflowMetadata(workflow.yaml_content)}
						<article data-workflow-card class="group space-y-3 rounded-lg border border-border bg-card p-4">
							<div class="flex items-start justify-between gap-3">
								<div class="min-w-0 flex-1">
									<a href="/workflows/{workflow.id}" class="text-sm font-semibold text-foreground hover:underline">{workflow.name}</a>
									{#if workflow.description}<p class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{workflow.description}</p>{/if}
								</div>
								<div class="flex shrink-0 items-center gap-2">
									{#if workflow.default_for_tasks}<span class="rounded-full bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-400">每个任务</span>{/if}
									{#if metadata.sourceTaskOnly && !workflow.default_for_tasks}<span class="rounded-full bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-400">仅作为默认工作流</span>{/if}
									{#if metadata.timing}
										<label class="relative inline-flex cursor-pointer items-center" title={workflow.enabled ? '停用定时任务' : '启用定时任务'}>
											<input type="checkbox" checked={workflow.enabled} disabled={Boolean(metadata.runAt && workflow.last_triggered_at)} onchange={() => toggleWorkflow(workflow)} class="peer sr-only" />
											<span class="h-[18px] w-8 rounded-full bg-muted transition-colors after:absolute after:start-[2px] after:top-[2px] after:h-3.5 after:w-3.5 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-emerald-600 peer-checked:after:translate-x-full"></span>
										</label>
									{:else if !workflow.default_for_tasks}
										<span class="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">手动运行</span>
									{/if}
								</div>
							</div>
							<div class="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground"><span>{metadata.steps} 个步骤</span><span>{metadata.flows} 个流程</span><span>{metadata.inputs} 个输入</span><span>v{workflow.version}</span></div>
							{#if metadata.timing}<div class="rounded bg-muted/50 px-2 py-1 font-mono text-[10px] text-muted-foreground">{metadata.runAt && workflow.last_triggered_at ? '已触发' : workflow.enabled ? '已安排' : '已暂停'} · {metadata.runAt ? '单次 · ' : ''}{metadata.timing}{#if metadata.quotaMinRemaining !== null} · 剩余配额 ≥ {metadata.quotaMinRemaining}%{/if}</div>{/if}
							{#if workflow.quota_deferred_until}<div class="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-600 dark:text-amber-400" data-workflow-quota-deferred title={workflow.quota_deferred_reason ?? undefined}>等待配额重置 · 恢复时间 {dateLabel(workflow.quota_deferred_until)}{#if workflow.quota_deferred_reason} ({workflow.quota_deferred_reason}){/if}</div>{/if}
							{#if workflow.trigger_error}<div class="line-clamp-2 text-[10px] text-destructive" title={workflow.trigger_error}>上次触发失败 · {workflow.trigger_error}</div>{/if}
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="text-[10px] text-muted-foreground">更新于 {timeAgo(workflow.updated_at)}</span>
								<div class="flex items-center gap-1.5">
									{#if !metadata.sourceTaskOnly}<a href="/workflows/{workflow.id}?run=1" class="rounded-md bg-emerald-600 px-2.5 py-1 text-[10px] font-medium text-white transition-colors hover:bg-emerald-700">运行</a>{/if}
									<a href="/workflows/{workflow.id}" class="rounded-md border border-border bg-secondary px-2.5 py-1 text-[10px] font-medium transition-colors hover:bg-accent">查看</a>
									{#if confirmDeleteId === workflow.id}
										<button type="button" onclick={() => deleteWorkflow(workflow.id)} class="rounded border border-destructive/50 bg-destructive/10 px-2.5 py-1 text-[10px] font-medium text-destructive hover:bg-destructive/20">删除</button>
										<button type="button" onclick={() => (confirmDeleteId = null)} class="rounded border border-border px-2.5 py-1 text-[10px] text-muted-foreground hover:bg-accent">取消</button>
									{:else}
										<button type="button" onclick={() => (confirmDeleteId = workflow.id)} class="rounded-md border border-border bg-secondary px-2.5 py-1 text-[10px] font-medium text-destructive opacity-100 transition-colors hover:bg-destructive/10 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">删除</button>
									{/if}
								</div>
							</div>
						</article>
					{/each}
				</div>
			{/if}
		</section>

		{#if !fusionOptions}
		<section id="schedules" class="scroll-mt-4 space-y-4">
			<div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h2 class="text-lg font-semibold">定时任务</h2>
					<p class="mt-1 text-sm text-muted-foreground">在指定时间一次性或定期启动、继续节点任务。</p>
				</div>
				<div class="flex flex-wrap items-center gap-3 self-start">
					<label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							data-include-completed-wakeups
							bind:checked={includeCompletedOnce}
							onchange={() => void loadAutomations()}
							class="h-3.5 w-3.5 rounded border-border accent-primary"
						/>
						显示已完成的单次任务
					</label>
					<button type="button" onclick={openScheduleCreate} disabled={agentList.length === 0} class="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50">新建定时任务</button>
				</div>
			</div>

			{#if agentList.length === 0}
				<div class="rounded-lg border border-dashed border-border bg-card p-5 text-sm text-muted-foreground">定时任务会派发给指定节点。请先<a href="/setup?mode=add-session" class="font-medium text-primary hover:underline">创建节点</a>。</div>
			{/if}

			{#if showScheduleCreate}
				<form data-schedule-form class="space-y-3 rounded-lg border border-border bg-card p-4" onsubmit={(event) => { event.preventDefault(); void createSchedule(); }}>
					<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<label class="space-y-1"><span class="text-xs text-muted-foreground">名称</span><input type="text" bind:value={scheduleForm.name} class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" /></label>
						<label class="space-y-1"><span class="text-xs text-muted-foreground">运行时间</span><select bind:value={scheduleForm.schedule_type} class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"><option value="cron">定期运行</option><option value="once">单次续办</option></select></label>
						{#if scheduleForm.schedule_type === 'once'}
							<label class="space-y-1"><span class="text-xs text-muted-foreground">运行时间</span><input type="datetime-local" bind:value={scheduleForm.run_at} class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" /></label>
						{:else}
							<label class="space-y-1"><span class="text-xs text-muted-foreground">Cron</span><input type="text" placeholder="0 9 * * *" bind:value={scheduleForm.cron} class="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring" /></label>
						{/if}
						<label class="space-y-1"><span class="text-xs text-muted-foreground">执行节点</span><select bind:value={scheduleForm.agent_id} class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring">{#each agentList as agent}<option value={agent.id}>{agent.title || agent.name}</option>{/each}</select></label>
						<label class="space-y-1 sm:col-span-2"><span class="text-xs text-muted-foreground">任务标题</span><input type="text" placeholder={'可使用 {date} 或 {time}'} bind:value={scheduleForm.title} class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring" /></label>
					</div>
					<label class="block space-y-1"><span class="text-xs text-muted-foreground">说明 <span class="text-muted-foreground/70">（可选）</span></span><textarea bind:value={scheduleForm.description} rows="2" class="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"></textarea></label>
					<div class="rounded-md border border-border/70 bg-muted/30 p-3 space-y-2">
						<label class="flex cursor-pointer items-center gap-2 text-xs font-medium">
							<input type="checkbox" bind:checked={scheduleForm.quota_gate_enabled} data-schedule-quota-gate-toggle class="h-3.5 w-3.5 rounded border-border accent-primary" />
							配额较低时等待重置
						</label>
						{#if scheduleForm.quota_gate_enabled}
							<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
								<label class="space-y-1">
									<span class="text-[11px] text-muted-foreground">最低剩余配额（%）</span>
									<input type="number" min="0" max="100" step="5" bind:value={scheduleForm.quota_min_remaining_pct} class="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs" />
								</label>
								<label class="space-y-1">
									<span class="text-[11px] text-muted-foreground">统计周期</span>
									<select bind:value={scheduleForm.quota_window} class="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs">
										<option value="any">任意周期</option>
										<option value="session">会话（5 小时）</option>
										<option value="weekly">每周（7 天）</option>
										<option value="monthly">每月</option>
									</select>
								</label>
							</div>
							<p class="text-[10px] text-muted-foreground">剩余配额低于 {scheduleForm.quota_min_remaining_pct}% 时，等配额重置后运行。</p>
						{/if}
					</div>
					<p class="text-[11px] text-muted-foreground">{scheduleForm.schedule_type === 'once' ? '单次续办会续接节点会话，服务重启后也能运行。' : "Cron 使用服务端时间。0 9 * * 1 表示每周一 09:00 运行。"}</p>
					{#if scheduleFormError}<p class="text-xs text-destructive">{scheduleFormError}</p>{/if}
					<div class="flex flex-wrap gap-2"><button type="submit" disabled={!scheduleForm.name.trim() || !(scheduleForm.schedule_type === 'once' ? scheduleForm.run_at : scheduleForm.cron.trim()) || !scheduleForm.agent_id || !scheduleForm.title.trim() || creatingSchedule} class="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">{creatingSchedule ? '正在创建…' : '创建定时任务'}</button><button type="button" onclick={() => void closeScheduleCreate()} class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent">取消</button></div>
				</form>
			{/if}

			{#if !loading}
				<div class="space-y-2">
					{#each sortedSchedules as schedule (schedule.id)}
						<article data-schedule-card class="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:gap-4">
							<div class="flex items-center gap-3 sm:contents">
								{#if completedOneShot(schedule)}
									<span class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">已完成</span>
								{:else}
									<button type="button" onclick={() => toggleSchedule(schedule)} class="relative h-5 w-9 shrink-0 rounded-full transition-colors {schedule.enabled ? 'bg-emerald-500' : 'bg-muted'}" title={schedule.enabled ? '停用' : '启用'} aria-label="{schedule.enabled ? '停用' : '启用'} {schedule.name}"><span class="absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform {schedule.enabled ? 'translate-x-4' : 'translate-x-0.5'}"></span></button>
								{/if}
								<div class="min-w-0 flex-1"><div class="truncate text-sm font-semibold {!schedule.enabled ? 'text-muted-foreground' : ''}">{schedule.name}</div><div class="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground"><code class="rounded bg-muted px-1 py-0.5">{scheduleTiming(schedule)}</code><span>· {agentName(schedule.agent_id)}</span><span>· 已运行 {schedule.run_count} 次</span>{#if schedule.last_run}<span>· 上次 {timeAgo(schedule.last_run)}</span>{/if}{#if schedule.quota_gate}<span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">剩余配额 ≥ {schedule.quota_gate.min_remaining_pct}%</span>{/if}</div>{#if schedule.quota_deferred_until}<div class="mt-1 inline-block rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-600 dark:text-amber-400" data-schedule-quota-deferred title={schedule.quota_deferred_reason ?? undefined}>等待配额重置 · 恢复时间 {dateLabel(schedule.quota_deferred_until)}</div>{/if}</div>
							</div>
							<div class="flex shrink-0 flex-wrap gap-2 sm:ml-auto"><button type="button" onclick={() => triggerSchedule(schedule)} disabled={completedOneShot(schedule)} class="rounded-md border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50">立即运行</button><button type="button" onclick={() => deleteSchedule(schedule)} class="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10">删除</button></div>
						</article>
					{:else}
						<div class="rounded-lg border border-dashed border-border bg-card p-8 text-center text-sm text-muted-foreground">暂无定时任务</div>
					{/each}
				</div>
			{/if}
		</section>
		{:else}
			<section id="schedules" class="scroll-mt-4 space-y-1">
				<h2 class="text-lg font-semibold">定时任务</h2>
				<p class="text-sm text-muted-foreground">当前 Fusion 实例尚未接入定时任务。</p>
			</section>
		{/if}
	</div>
</div>
