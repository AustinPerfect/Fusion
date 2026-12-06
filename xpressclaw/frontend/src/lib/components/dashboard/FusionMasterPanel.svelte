<script lang="ts">
	import { onMount } from 'svelte';
	import { timeAgo } from '$lib/utils';
	import FusionReviewPanel from './FusionReviewPanel.svelte';
	import FusionModelSettings from '../FusionModelSettings.svelte';
	import FusionActivityLog, { type FusionActivity } from '../FusionActivityLog.svelte';

	interface WorkerInfo {
		id: string;
		name: string;
		title: string;
		backend: string;
		role: 'orchestrator' | 'worker';
		model: string;
		description: string;
		accent: string;
		status: string;
		currentTaskId: string | null;
		currentFocus: string;
		sessionId: string | null;
		lastActivityAt: string;
		totalRuns: number;
		totalToolCalls: number;
		totalTokens: number;
		lastError: string | null;
		available: boolean;
	}

	interface DelegationStep {
		id: string;
		timestamp: string;
		kind: string;
		title: string;
		detail: string;
	}

	interface Delegation {
		id: string;
		workerId: string;
		workerTitle: string;
		assignedBy: string;
		title: string;
		prompt: string;
		workspace: string;
		model: string;
		effort?: string;
		status: string;
		currentActivity: string;
		output: string;
		error: string | null;
		steps: DelegationStep[];
		activities?: FusionActivity[];
		proxyActivities?: FusionActivity[];
		inventory?: string[];
		toolCalls: number;
		usage: { total_tokens?: number; input_tokens?: number; output_tokens?: number; thinking_tokens?: number } | null;
		nativeSessionId: string | null;
		changedFiles: string[];
		commandsRun?: string[];
		createdAt: string;
		startedAt: string;
		updatedAt: string;
		finishedAt: string | null;
	}

	interface SharedContextItem {
		key: string;
		title: string;
		value: string;
		author: string;
		updatedAt: string;
	}

	interface SyncEvent {
		id: string;
		kind: string;
		actor: string;
		title: string;
		detail: string;
		files: string[];
		plugin: string | null;
		status: string;
		createdAt: string;
	}

	interface FusionState {
		generatedAt: string;
		workspace: string;
		orchestrator: {
			model: string;
			upstreamModel?: string;
			availablePrimaryModels?: { slug: string; displayName: string; description: string }[];
			effort: string;
			status: string;
			currentPlan: string | null;
			currentFocus: string;
			lastUpdatedAt: string;
			plugins: { name: string; enabled: boolean }[];
			mcpServers: string[];
			toolTrace?: { model?: string; effort?: string; inventory?: string[]; activities?: FusionActivity[] };
		};
		workers: WorkerInfo[];
		delegations: Delegation[];
		sharedContext: SharedContextItem[];
		syncLog: SyncEvent[];
		git: {
			repository: boolean;
			branch: string | null;
			files: { path: string; status: string }[];
			additions: number;
			deletions: number;
		};
	}

	let fusion = $state<FusionState | null>(null);
	let { route }: { route: string } = $props();
	let streamConnected = $state(false);
	let selectedDelegationId = $state<string | null>(null);
	let activeTab = $state<'delegations' | 'reviews' | 'context' | 'sync'>('delegations');
	let initialReviewId = $state<string | null>(null);
	let reviewRevision = $state(0);

	// Quick dispatch drawer (optional manual test from panel; Codex remains primary)
	let showQuickDispatch = $state(false);
	let dispatchTarget = $state<'antigravity' | 'deepseek-v4-1-flash' | 'codex-worker' | 'all'>('deepseek-v4-1-flash');
	let dispatchPrompt = $state('');
	let dispatchTitle = $state('');
	let dispatching = $state(false);
	let dispatchMessage = $state('');

	// Shared context editor
	let newCtxKey = $state('');
	let newCtxTitle = $state('');
	let newCtxValue = $state('');
	let savingCtx = $state(false);

	// Workspace switch
	let editingWorkspace = $state(false);
	let workspaceDraft = $state('');

	// Primary model selector for fusion-omni
	const FALLBACK_PRIMARY_MODELS = [
		{ slug: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', description: '' },
		{ slug: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', description: '' },
		{ slug: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', description: '' },
		{ slug: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: '' },
		{ slug: 'gpt-6-astra', displayName: 'GPT-6-Astra', description: '' },
		{ slug: 'gpt-6-sol', displayName: 'GPT-6-Sol', description: '' },
		{ slug: 'gpt-6-luna', displayName: 'GPT-6-Luna', description: '' },
	];
	let primaryModelOptions = $derived(
		fusion?.orchestrator.availablePrimaryModels?.length
			? fusion.orchestrator.availablePrimaryModels
			: FALLBACK_PRIMARY_MODELS
	);
	let selectedPrimaryModel = $derived(fusion?.orchestrator.upstreamModel || fusion?.orchestrator.model || 'gpt-6.2-sol');
	let savingPrimaryModel = $state(false);
	let primaryModelNotice = $state('');

	async function changePrimaryModel(nextModel: string) {
		if (!nextModel || savingPrimaryModel) return;
		savingPrimaryModel = true;
		primaryModelNotice = '';
		try {
			const res = await fetch('/api/fusion/primary-model', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ model: nextModel }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok || !data.upstreamModel) {
				primaryModelNotice = '后端服务待重启后即可生效（当前任务完成后双击“重启 Fusion 服务.command”）';
			} else {
				primaryModelNotice = `主模型已切换为 ${nextModel}，下一轮对话立即生效`;
				await loadState();
			}
		} catch {
			primaryModelNotice = '切换失败，请确认本地服务已运行';
		} finally {
			savingPrimaryModel = false;
		}
	}

	// Git diff preview
	let previewDiffPath = $state<string | null>(null);
	let previewDiffText = $state('');
	let loadingDiff = $state(false);

	let selectedDelegation = $derived(
		fusion?.delegations.find((d) => d.id === selectedDelegationId) ?? fusion?.delegations[0] ?? null
	);
	let workerNodes = $derived((fusion?.workers ?? []).filter((w) => w.role === 'worker'));
	let enabledPlugins = $derived((fusion?.orchestrator.plugins ?? []).filter((p) => p.enabled));
	let fusionMcpRegistered = $derived((fusion?.orchestrator.mcpServers ?? []).some((s) => s.includes('fusion')));

	async function loadState() {
		try {
			const res = await fetch('/api/fusion/state', { cache: 'no-store' });
			if (res.ok) {
				fusion = await res.json();
				if (!workspaceDraft && fusion?.workspace) workspaceDraft = fusion.workspace;
			}
		} catch {}
	}

	$effect(() => {
		const params = new URL(route, window.location.origin).searchParams;
		initialReviewId = params.get('review');
		if (initialReviewId || params.get('tab') === 'reviews') activeTab = 'reviews';
	});

	onMount(() => {
		void loadState();
		const source = new EventSource('/api/fusion/stream');
		source.onopen = () => {
			streamConnected = true;
			reviewRevision += 1;
		};
		source.onerror = () => {
			streamConnected = false;
		};
		source.addEventListener('review_updated', () => (reviewRevision += 1));
		source.addEventListener('snapshot', (ev) => {
			try {
				fusion = JSON.parse((ev as MessageEvent).data);
				if (!workspaceDraft && fusion?.workspace) workspaceDraft = fusion.workspace;
				streamConnected = true;
			} catch {}
		});
		const refreshEvents = ['delegation_created', 'delegation_update', 'context_updated', 'context_deleted', 'sync_event', 'orchestrator_updated', 'workspace_updated'];
		for (const eventName of refreshEvents) {
			source.addEventListener(eventName, (ev) => {
				if (eventName === 'delegation_update' && fusion) {
					try {
						const updated = JSON.parse((ev as MessageEvent).data) as Delegation;
						const exists = fusion.delegations.some((d) => d.id === updated.id);
						fusion = {
							...fusion,
							delegations: exists
								? fusion.delegations.map((d) => (d.id === updated.id ? updated : d))
								: [updated, ...fusion.delegations],
						};
						return;
					} catch {}
				}
				void loadState();
			});
		}
		source.addEventListener('delegation_delta', (ev) => {
			if (!fusion) return;
			try {
				const { id, delta } = JSON.parse((ev as MessageEvent).data) as { id: string; delta: string };
				fusion = {
					...fusion,
					delegations: fusion.delegations.map((d) => (d.id === id ? { ...d, output: d.output + delta } : d)),
				};
			} catch {}
		});

		const pollTimer = setInterval(() => {
			if (!document.hidden) {
				void loadState();
				if (!streamConnected && activeTab === 'reviews') reviewRevision += 1;
			}
		}, 6000);

		return () => {
			clearInterval(pollTimer);
			source.close();
		};
	});

	async function sendQuickDispatch() {
		const prompt = dispatchPrompt.trim();
		if (!prompt || dispatching) return;
		dispatching = true;
		dispatchMessage = '';
		try {
			if (dispatchTarget === 'all') {
				const res = await fetch('/api/fusion/dispatch-parallel', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						wait: false,
						assignedBy: 'codex-orchestrator',
						tasks: [
							{ worker: 'antigravity', title: dispatchTitle || 'Antigravity 并行子任务', prompt },
							{ worker: 'deepseek-v4-1-flash', title: dispatchTitle || 'DeepSeek V4.1 Flash 并行子任务', prompt },
							{ worker: 'codex-worker', title: dispatchTitle || 'Codex 执行子节点任务', prompt },
						],
					}),
				});
				if (!res.ok) throw new Error((await res.json()).error || '并行派发失败');
				dispatchMessage = '已同时派发给 3 个模型并行执行，实时进度显示在下方。';
			} else {
				const res = await fetch('/api/fusion/dispatch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						worker: dispatchTarget,
						title: dispatchTitle.trim() || undefined,
						prompt,
						wait: false,
						assignedBy: 'codex-orchestrator',
					}),
				});
				if (!res.ok) throw new Error((await res.json()).error || '派发失败');
				const created = (await res.json()) as Delegation;
				selectedDelegationId = created.id;
				dispatchMessage = `已派发给 ${created.workerTitle}，正在执行中…`;
			}
			dispatchPrompt = '';
			dispatchTitle = '';
			activeTab = 'delegations';
			await loadState();
		} catch (err) {
			dispatchMessage = err instanceof Error ? err.message : String(err);
		} finally {
			dispatching = false;
		}
	}

	async function cancelTask(id: string) {
		await fetch(`/api/fusion/delegations/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' });
		await loadState();
	}

	async function saveSharedContext() {
		if (!newCtxValue.trim() || savingCtx) return;
		savingCtx = true;
		try {
			await fetch('/api/fusion/context', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					key: newCtxKey.trim() || undefined,
					title: newCtxTitle.trim() || newCtxKey.trim() || '人工补充上下文',
					value: newCtxValue.trim(),
					author: '主控制面板',
				}),
			});
			newCtxKey = '';
			newCtxTitle = '';
			newCtxValue = '';
			await loadState();
		} finally {
			savingCtx = false;
		}
	}

	async function removeContext(key: string) {
		await fetch(`/api/fusion/context/${encodeURIComponent(key)}`, { method: 'DELETE' });
		await loadState();
	}

	async function saveWorkspace() {
		if (!workspaceDraft.trim()) return;
		const res = await fetch('/api/fusion/workspace', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ workspace: workspaceDraft.trim() }),
		});
		if (res.ok) {
			editingWorkspace = false;
			await loadState();
		}
	}

	async function openDiff(filePath: string) {
		if (previewDiffPath === filePath) {
			previewDiffPath = null;
			return;
		}
		previewDiffPath = filePath;
		loadingDiff = true;
		try {
			const res = await fetch(`/api/fusion/git/diff?path=${encodeURIComponent(filePath)}`);
			const data = await res.json();
			previewDiffText = data.diff || '(暂无文本 diff，可能为新文件或二进制文件)';
		} catch {
			previewDiffText = '读取 Diff 失败';
		} finally {
			loadingDiff = false;
		}
	}

	function statusBadge(status: string): { label: string; cls: string } {
		const map: Record<string, { label: string; cls: string }> = {
			running: { label: '执行中', cls: 'bg-blue-500/15 text-blue-500 border-blue-500/30' },
			queued: { label: '排队中', cls: 'bg-amber-500/15 text-amber-500 border-amber-500/30' },
			completed: { label: '已完成', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' },
			failed: { label: '失败', cls: 'bg-red-500/15 text-red-500 border-red-500/30' },
			error: { label: '异常', cls: 'bg-red-500/15 text-red-500 border-red-500/30' },
			cancelled: { label: '已取消', cls: 'bg-muted text-muted-foreground border-border' },
			interrupted: { label: '已中断', cls: 'bg-amber-500/15 text-amber-500 border-amber-500/30' },
			idle: { label: '待命', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20' },
		};
		return map[status] ?? { label: status, cls: 'bg-muted text-muted-foreground border-border' };
	}

	function accentBorder(accent: string, running: boolean): string {
		if (running) return 'border-blue-500/50 shadow-[0_0_0_1px_rgba(59,130,246,0.2)]';
		if (accent === 'blue') return 'border-sky-500/25';
		if (accent === 'violet') return 'border-violet-500/25';
		if (accent === 'amber') return 'border-amber-500/25';
		return 'border-emerald-500/25';
	}

	function syncKindLabel(kind: string): string {
		const map: Record<string, string> = {
			plan: '分配计划',
			file_edit: '文件同步',
			plugin_call: 'Codex 插件',
			narration: '进度播报',
			command: '命令执行',
			context: '共享上下文',
		};
		return map[kind] ?? kind;
	}
</script>

<section class="space-y-4" aria-label="Fusion 多模型主控制面板" data-fusion-master-panel>
	<!-- Orchestrator Hero Card -->
	<div class="rounded-2xl border border-primary/25 bg-gradient-to-br from-card via-card to-primary/[0.04] p-4 shadow-sm sm:p-5">
		<div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
			<div class="min-w-0">
				<div class="flex flex-wrap items-center gap-2">
					<span class="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
						<span class="h-1.5 w-1.5 rounded-full {streamConnected ? 'animate-pulse bg-emerald-500' : 'bg-amber-500'}"></span>
						主控端 · Codex ({fusion?.orchestrator.toolTrace?.model ?? fusion?.orchestrator.model ?? 'gpt-6.2-sol'}{fusion?.orchestrator.toolTrace?.effort ? ' · ' + fusion.orchestrator.toolTrace.effort : ''})
					</span>
					<span class="rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] text-muted-foreground">
						{fusionMcpRegistered ? 'MCP 协同总线已接入 Codex' : 'MCP 待接入 Codex'}
					</span>
					<span class="rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] text-muted-foreground">
						共享上下文：{fusion?.sharedContext.length ?? 0} 条
					</span>
				</div>
				<h2 class="mt-2 text-base font-semibold tracking-tight sm:text-lg">
					{fusion?.orchestrator.currentFocus || '在 Codex 中照常对话，三模型进度与文件变更将在此实时同步'}
				</h2>
				{#if fusion?.orchestrator.currentPlan}
					<p class="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{fusion.orchestrator.currentPlan}</p>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					onclick={() => (showQuickDispatch = !showQuickDispatch)}
					class="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/20"
				>
					{showQuickDispatch ? '收起手动派发' : '+ 面板快捷派发测试'}
				</button>
				<button
					type="button"
					onclick={() => void loadState()}
					class="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-accent"
				>
					刷新状态
				</button>
			</div>
		</div>

		<!-- Workspace & Primary Model & Codex Plugins Row -->
		<div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
			<div class="flex flex-wrap items-center gap-1.5">
				<label for="fusion-primary-model" class="font-medium text-foreground/80">协同主模型：</label>
				<select
					id="fusion-primary-model"
					value={selectedPrimaryModel}
					disabled={savingPrimaryModel}
					onchange={(e) => void changePrimaryModel(e.currentTarget.value)}
					class="h-7 rounded-md border border-primary/30 bg-card px-2 font-mono text-[11px] font-semibold text-foreground outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
				>
					{#each primaryModelOptions as m (m.slug)}
						<option value={m.slug}>{m.displayName} ({m.slug})</option>
					{/each}
				</select>
				{#if primaryModelNotice}
					<span class="text-[10px] font-medium text-primary">{primaryModelNotice}</span>
				{/if}
			</div>

			<div class="flex items-center gap-1.5">
				<span class="font-medium text-foreground/80">共享工作区：</span>
				{#if editingWorkspace}
					<input
						type="text"
						bind:value={workspaceDraft}
						class="w-72 rounded border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground outline-none focus:ring-1 focus:ring-primary"
					/>
					<button type="button" onclick={saveWorkspace} class="rounded bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground">保存</button>
					<button type="button" onclick={() => (editingWorkspace = false)} class="rounded border border-border px-2 py-0.5 text-[10px]">取消</button>
				{:else}
					<code class="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-foreground/90">{fusion?.workspace ?? '加载中…'}</code>
					<button type="button" onclick={() => { workspaceDraft = fusion?.workspace ?? ''; editingWorkspace = true; }} class="text-primary hover:underline">切换</button>
				{/if}
			</div>

			{#if fusion?.git?.repository}
				<div class="flex items-center gap-1.5">
					<span class="font-medium text-foreground/80">Git：</span>
					<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">{fusion.git.branch}</span>
					<span class="text-emerald-600 dark:text-emerald-400">+{fusion.git.additions}</span>
					<span class="text-amber-600 dark:text-amber-400">-{fusion.git.deletions}</span>
					<span>({fusion.git.files.length} 个变更文件)</span>
				</div>
			{/if}

			{#if enabledPlugins.length > 0}
				<div class="flex flex-wrap items-center gap-1">
					<span class="font-medium text-foreground/80">Codex 插件同步：</span>
					{#each enabledPlugins.slice(0, 6) as plugin}
						<span class="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10px] text-foreground/80">{plugin.name.split('@')[0]}</span>
					{/each}
					{#if enabledPlugins.length > 6}
						<span class="text-[10px]">+{enabledPlugins.length - 6}</span>
					{/if}
				</div>
			{/if}
		</div>

		<div class="mt-3 grid gap-2 lg:grid-cols-2">
			<FusionModelSettings />
			<FusionActivityLog title="Codex 桌面活动"
				activities={fusion?.orchestrator.toolTrace?.activities}
				inventory={fusion?.orchestrator.toolTrace?.inventory}
				configured={[...new Set([...enabledPlugins.map((plugin) => plugin.name), ...(fusion?.orchestrator.mcpServers ?? [])])]} />
		</div>

		{#if showQuickDispatch}
			<div class="mt-3 rounded-xl border border-border bg-background/80 p-3 space-y-2.5">
				<div class="flex flex-wrap items-center gap-2 text-xs">
					<span class="font-medium text-muted-foreground">目标模型：</span>
					{#each [
						{ id: 'antigravity', label: 'Antigravity (agy)' },
						{ id: 'deepseek-v4-1-flash', label: 'DeepSeek V4.1 Flash (豆包)' },
						{ id: 'codex-worker', label: 'Codex 执行节点' },
						{ id: 'all', label: '⚡ 三模型并行' },
					] as target}
						<button
							type="button"
							onclick={() => (dispatchTarget = target.id as typeof dispatchTarget)}
							class="rounded-md border px-2.5 py-1 text-[11px] font-medium transition {dispatchTarget === target.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
						>
							{target.label}
						</button>
					{/each}
				</div>
				<div class="grid gap-2 sm:grid-cols-[14rem_1fr_auto]">
					<input
						type="text"
						bind:value={dispatchTitle}
						placeholder="任务标题（可选）"
						class="rounded-lg border border-border bg-card px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
					/>
					<input
						type="text"
						bind:value={dispatchPrompt}
						onkeydown={(e) => e.key === 'Enter' && sendQuickDispatch()}
						placeholder="输入指令（自动注入共享上下文，结果会实时回显到下方和共享上下文）"
						class="rounded-lg border border-border bg-card px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
					/>
					<button
						type="button"
						onclick={sendQuickDispatch}
						disabled={dispatching || !dispatchPrompt.trim()}
						class="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
					>
						{dispatching ? '派发中…' : '立即派发'}
					</button>
				</div>
				{#if dispatchMessage}
					<p class="text-[11px] text-primary">{dispatchMessage}</p>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Three Worker Model Cards -->
	<div class="grid gap-3 md:grid-cols-3">
		{#each workerNodes as worker (worker.id)}
			{@const badge = statusBadge(worker.status)}
			<div class="rounded-xl border bg-card/95 p-3.5 shadow-sm transition {accentBorder(worker.accent, worker.status === 'running')}">
				<div class="flex items-start justify-between gap-2">
					<div class="min-w-0">
						<div class="flex items-center gap-2">
							<span class="h-2 w-2 shrink-0 rounded-full {worker.status === 'running' ? 'animate-pulse bg-blue-500' : worker.available ? 'bg-emerald-500' : 'bg-red-500'}"></span>
							<h3 class="truncate text-sm font-semibold">{worker.title}</h3>
						</div>
						<p class="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{worker.model}</p>
					</div>
					<span class="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold {badge.cls}">{badge.label}</span>
				</div>

				<div class="mt-2.5 rounded-lg bg-muted/50 px-2.5 py-2 text-xs leading-relaxed text-foreground/90">
					<span class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">当前动态：</span>
					<span class="break-words">{worker.currentFocus}</span>
				</div>

				<div class="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
					<span>运行 {worker.totalRuns} 次 · 工具 {worker.totalToolCalls} 次{worker.totalTokens ? ` · ${worker.totalTokens.toLocaleString()} tok` : ''}</span>
					{#if worker.status === 'running' && worker.currentTaskId}
						<button
							type="button"
							onclick={() => void cancelTask(worker.currentTaskId!)}
							class="rounded border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-medium text-red-500 hover:bg-red-500/20"
						>
							中止任务
						</button>
					{:else if worker.sessionId}
						<span class="font-mono" title={worker.sessionId}>会话 {worker.sessionId.slice(0, 8)}</span>
					{/if}
				</div>
			</div>
		{/each}
	</div>

	<!-- Tabbed Detail Board: Task Delegation Tree / Shared Context / File & Plugin Sync -->
	<div class="rounded-2xl border border-border bg-card/95 shadow-sm overflow-hidden">
		<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
			<div class="flex items-center gap-1 rounded-lg bg-muted/70 p-1 text-xs">
				<button
					type="button"
					onclick={() => (activeTab = 'delegations')}
					class="rounded-md px-3 py-1 font-semibold transition {activeTab === 'delegations' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
				>
					任务分配与实时工作流 ({fusion?.delegations.length ?? 0})
				</button>
				<button
					type="button"
					aria-pressed={activeTab === 'reviews'}
					onclick={() => (activeTab = 'reviews')}
					class="rounded-md px-3 py-1 font-semibold transition {activeTab === 'reviews' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
				>
					独立复核
				</button>
				<button
					type="button"
					onclick={() => (activeTab = 'context')}
					class="rounded-md px-3 py-1 font-semibold transition {activeTab === 'context' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
				>
					共享上下文黑板 ({fusion?.sharedContext.length ?? 0})
				</button>
				<button
					type="button"
					onclick={() => (activeTab = 'sync')}
					class="rounded-md px-3 py-1 font-semibold transition {activeTab === 'sync' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}"
				>
					文件变动与 Codex 插件同步 ({(fusion?.git.files.length ?? 0) + (fusion?.syncLog.length ?? 0)})
				</button>
			</div>
			<span class="text-[11px] text-muted-foreground">Codex 与 Fusion 共享执行进度和协作上下文</span>
		</div>

		{#if activeTab === 'reviews'}
			<FusionReviewPanel workspace={fusion?.workspace ?? ''} revision={reviewRevision} {initialReviewId} />
		{:else if activeTab === 'delegations'}
			<div class="grid min-h-[20rem] lg:grid-cols-[22rem_1fr]">
				<!-- Left list -->
				<div class="max-h-[28rem] overflow-y-auto border-b border-border/60 divide-y divide-border/50 lg:border-b-0 lg:border-r">
					{#if (fusion?.delegations ?? []).length === 0}
						<div class="p-6 text-center text-xs text-muted-foreground">
							暂无委派记录。<br />你可以在 Codex 中直接说“让 Antigravity 和 DeepSeek V4.1 Flash 一起处理…”，或点击上方“面板快捷派发测试”。
						</div>
					{:else}
						{#each fusion?.delegations ?? [] as item (item.id)}
							{@const badge = statusBadge(item.status)}
							<button
								type="button"
								onclick={() => (selectedDelegationId = item.id)}
								class="w-full px-3.5 py-3 text-left transition hover:bg-accent/50 {selectedDelegation?.id === item.id ? 'bg-accent/70' : ''}"
							>
								<div class="flex items-center justify-between gap-2">
									<span class="truncate text-xs font-semibold text-foreground">{item.title}</span>
									<span class="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium {badge.cls}">{badge.label}</span>
								</div>
								<div class="mt-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
									<span class="font-medium text-foreground/80">{item.workerTitle}</span>
									{#if item.effort}<span class="rounded bg-primary/10 px-1 py-0.25 font-mono text-[9px] text-primary">{item.effort}</span>{/if}
									<span>·</span>
									<span>{timeAgo(item.updatedAt)}</span>
								</div>
								<p class="mt-1 truncate text-[11px] text-muted-foreground">{item.currentActivity}</p>
							</button>
						{/each}
					{/if}
				</div>

				<!-- Right detail -->
				<div class="max-h-[28rem] overflow-y-auto p-4">
					{#if selectedDelegation}
						{@const badge = statusBadge(selectedDelegation.status)}
						<div class="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
							<div class="min-w-0">
								<div class="flex flex-wrap items-center gap-2">
									<h4 class="text-sm font-semibold">{selectedDelegation.title}</h4>
									<span class="rounded-full border px-2 py-0.5 text-[10px] font-semibold {badge.cls}">{badge.label}</span>
								</div>
								<p class="mt-1 text-[11px] text-muted-foreground">
									执行节点：<strong>{selectedDelegation.workerTitle}</strong> · 模型：<code>{selectedDelegation.model}</code> · 推理等级：<code class="rounded bg-primary/10 px-1 py-0.5 text-primary">{selectedDelegation.effort || 'default'}</code> · 工具调用：{selectedDelegation.toolCalls} 次
								</p>
							</div>
							{#if selectedDelegation.status === 'running'}
								<button
									type="button"
									onclick={() => void cancelTask(selectedDelegation!.id)}
									class="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-500 hover:bg-red-500/20"
								>
									停止任务
								</button>
							{/if}
						</div>

						<!-- Steps timeline -->
						<FusionActivityLog activities={selectedDelegation.activities} proxyActivities={selectedDelegation.proxyActivities}
							inventory={selectedDelegation.inventory} changedFiles={selectedDelegation.changedFiles} />

						{#if selectedDelegation.steps.length > 0}
							<div class="mt-3">
								<h5 class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">实时思考与工具轨迹</h5>
								<ol class="mt-1.5 space-y-1.5 border-l-2 border-border pl-3">
									{#each selectedDelegation.steps as step (step.id)}
										<li class="text-xs">
											<div class="flex items-center gap-2">
												<span class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{step.kind}</span>
												<span class="font-medium text-foreground">{step.title}</span>
												<span class="ml-auto text-[10px] text-muted-foreground">{timeAgo(step.timestamp)}</span>
											</div>
											{#if step.detail}
												<p class="mt-0.5 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">{step.detail}</p>
											{/if}
										</li>
									{/each}
								</ol>
							</div>
						{/if}

						{#if selectedDelegation.changedFiles.length > 0}
							<div class="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
								<span class="text-[11px] font-semibold text-muted-foreground">已编辑文件：</span>
								{#each selectedDelegation.changedFiles as f}
									<code class="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">{f}</code>
								{/each}
							</div>
						{/if}

						{#if selectedDelegation.commandsRun && selectedDelegation.commandsRun.length > 0}
							<div class="mt-3 space-y-1">
								<h5 class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">运行过的命令 ({selectedDelegation.commandsRun.length})</h5>
								<div class="space-y-1">
									{#each selectedDelegation.commandsRun as cmd}
										<code class="block truncate rounded bg-muted/70 px-2 py-1 font-mono text-[11px] text-foreground/90">$ {cmd}</code>
									{/each}
								</div>
							</div>
						{/if}

						<div class="mt-3">
							<h5 class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">模型输出</h5>
							{#if selectedDelegation.error}
								<pre class="mt-1.5 whitespace-pre-wrap rounded-lg border border-red-500/25 bg-red-500/5 p-3 font-mono text-xs text-red-500">{selectedDelegation.error}</pre>
							{:else if selectedDelegation.output}
								<pre class="mt-1.5 whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 p-3 font-sans text-xs leading-relaxed text-foreground">{selectedDelegation.output}</pre>
							{:else}
								<p class="mt-1.5 text-xs text-muted-foreground">等待模型返回输出…</p>
							{/if}
						</div>
					{:else}
						<div class="flex h-full items-center justify-center text-xs text-muted-foreground">选择左侧任务查看详情与实时轨迹</div>
					{/if}
				</div>
			</div>
		{:else if activeTab === 'context'}
			<div class="p-4 space-y-4">
				<div class="grid gap-2 rounded-xl border border-border bg-muted/30 p-3 sm:grid-cols-[10rem_12rem_1fr_auto]">
					<input type="text" bind:value={newCtxKey} placeholder="键名（可选，如 api_spec）" class="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary" />
					<input type="text" bind:value={newCtxTitle} placeholder="标题（如 接口规范）" class="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary" />
					<input type="text" bind:value={newCtxValue} placeholder="要同步给 Antigravity / DeepSeek / Codex 的共享上下文内容…" class="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary" />
					<button type="button" onclick={saveSharedContext} disabled={savingCtx || !newCtxValue.trim()} class="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">写入共享上下文</button>
				</div>

				<div class="grid gap-2.5 md:grid-cols-2">
					{#each fusion?.sharedContext ?? [] as item (item.key)}
						<div class="rounded-xl border border-border bg-background/60 p-3">
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0">
									<div class="flex flex-wrap items-center gap-1.5">
										<span class="truncate text-xs font-semibold">{item.title}</span>
										<code class="max-w-full truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{item.key}</code>
									</div>
									<p class="mt-0.5 text-[10px] text-muted-foreground">来源：{item.author} · 更新于 {timeAgo(item.updatedAt)}</p>
								</div>
								<button type="button" onclick={() => void removeContext(item.key)} class="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive">删除</button>
							</div>
							<p class="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">{item.value}</p>
						</div>
					{/each}
				</div>
			</div>
		{:else}
			<div class="grid gap-4 p-4 lg:grid-cols-2">
				<!-- Git Changed Files -->
				<div class="space-y-2">
					<h4 class="text-xs font-semibold text-foreground">工作区文件改动 ({fusion?.git.files.length ?? 0})</h4>
					{#if (fusion?.git.files ?? []).length === 0}
						<p class="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">当前工作区干净，暂无未提交改动。</p>
					{:else}
						<div class="max-h-72 overflow-y-auto divide-y divide-border/50 rounded-xl border border-border">
							{#each fusion?.git.files ?? [] as file (file.path)}
								<div class="p-2.5">
									<button type="button" onclick={() => void openDiff(file.path)} class="flex w-full items-center justify-between gap-2 text-left text-xs hover:text-primary">
										<code class="truncate font-mono">{file.path}</code>
										<span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium">{file.status}</span>
									</button>
									{#if previewDiffPath === file.path}
										<pre class="mt-2 max-h-48 overflow-auto rounded-lg bg-muted/60 p-2 font-mono text-[10px] leading-relaxed">{loadingDiff ? '加载 Diff 中…' : previewDiffText}</pre>
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				</div>

				<!-- Sync Event Log -->
				<div class="space-y-2">
					<h4 class="text-xs font-semibold text-foreground">Codex 插件 / 文件 / 播报同步日志 ({fusion?.syncLog.length ?? 0})</h4>
					{#if (fusion?.syncLog ?? []).length === 0}
						<p class="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">暂无同步日志。Codex 调用插件、编辑文件或发布分工后将自动记录在这里。</p>
					{:else}
						<div class="max-h-72 overflow-y-auto divide-y divide-border/50 rounded-xl border border-border">
							{#each fusion?.syncLog ?? [] as entry (entry.id)}
								<div class="p-2.5 text-xs">
									<div class="flex items-center gap-2">
										<span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">{syncKindLabel(entry.kind)}</span>
										<span class="font-medium text-foreground">{entry.title}</span>
										<span class="ml-auto text-[10px] text-muted-foreground">{timeAgo(entry.createdAt)}</span>
									</div>
									{#if entry.detail}
										<p class="mt-1 whitespace-pre-wrap text-[11px] text-muted-foreground">{entry.detail}</p>
									{/if}
									{#if entry.plugin}
										<p class="mt-1 text-[10px] text-primary">插件：{entry.plugin}</p>
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</section>
