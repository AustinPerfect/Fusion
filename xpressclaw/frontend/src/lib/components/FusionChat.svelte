<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { Activity, ArrowUp, CalendarClock, ChevronDown, Cpu, FolderOpen, Frame, PanelRight, RefreshCw, ShieldCheck, Square, Trash2, X } from '@lucide/svelte';
	import type { ConversationMessage } from '$lib/api';
	import { clearComposerDraft, loadComposerDraft, loadComposerTarget, saveComposerDraft, saveComposerTarget } from '$lib/composerDrafts';
	import { subscribeLiveUpdates, usePaneActive } from '$lib/liveUpdates';
	import { renderContent } from '$lib/formatMessage';
	import FusionModelSettings from './FusionModelSettings.svelte';
	import FusionActivityLog, { type FusionActivity } from './FusionActivityLog.svelte';
	import FusionCanvas from './FusionCanvas.svelte';

	type Run = {
		worker: string; delegationId: string | null; status: string; title?: string; activity?: string;
		model?: string; effort?: string | null; toolCalls: number; files: string[]; steps: string[];
		activities?: FusionActivity[]; proxyActivities?: FusionActivity[]; inventory?: string[];
	};
	type Turn = { id: string; worker: string; model: string; status: string; delegationId: string | null; error: string | null; run: Run };
	type ChatReview = { id: string; title: string; status: string; attempts: Run[]; recommendation?: string };
	type CodexTrace = { activities: FusionActivity[]; count: number; plugins: string[]; workIds: string[] };
	type Snapshot = {
		title: string | null; workspace: string; lead: string; notes: string;
		protected: boolean; trashAt: string | null;
		canonicalId?: string; sources?: string[]; grouped?: boolean; relatedRuns?: Run[];
		historySync?: { status: 'checking' | 'current' | 'unavailable'; checkedAt: string | null } | null;
		projectId?: string | null; projectName?: string | null;
		liveCodex?: { id: string; model: string; activities: FusionActivity[]; generating: boolean }[];
		imported: { label: string; source: string; syncedAt?: string; historyStatus?: 'index-only' | 'partial' } | null;
		models: { id: string; name: string; model: string; effort?: string | null; available: boolean; hasSession: boolean }[];
		messages: ConversationMessage[]; messageCount?: number; hasEarlier: boolean; turns: Turn[]; reviews: ChatReview[]; linkedRuns: Run[];
	};

	let { conversationId }: { conversationId: string } = $props();
	const paneActive = usePaneActive();
	const messageDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
	const syncDate = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
	const labels: Record<string, string> = {
		idle: '待命', starting: '启动中', queued: '排队中', running: '执行中',
		completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断',
		reviewing: '复核中', synthesizing: '汇总中',
	};
	const active = (status: string) => ['starting', 'queued', 'running', 'reviewing', 'synthesizing'].includes(status);
	let chat = $state<Snapshot | null>(null);
	let draft = $state('');
	let ready = $state(false);
	let error = $state('');
	let sending = $state(false);
	let selectingLead = $state(false);
	let stopping = $state(false);
	let editingNotes = $state(false);
	let notesDraft = $state('');
	let savingNotes = $state(false);
	let panel = $state<'activity' | 'models' | 'notes' | null>(null);
	let canvasOpen = $state(false);
	let canvasEnabled = $state(true);
	let panelTrigger: HTMLElement | null = null;
	let earlier = $state<ConversationMessage[]>([]);
	let earlierTurns = $state<Turn[]>([]);
	let earlierReviews = $state<ChatReview[]>([]);
	let earlierRuns = $state<Run[]>([]);
	let hasEarlier = $state(false);
	let loadingEarlier = $state(false);
	let scrollBox = $state<HTMLDivElement>();
	let composerInput = $state<HTMLTextAreaElement>();
	let lastRequest = 0;
	let mounted = false;
	let removing = $state(false);
	let openedActivities = $state<string[]>([]);
	let draftLead = '';
	let pending: { content: string; operation: string; clientId: string } | null = null;

	let roomPath = $derived(`/api/fusion/chats/${encodeURIComponent(conversationId)}`);
	let isNew = $derived(conversationId === 'new');
	let panelId = $derived('fusion-room-panel-' + conversationId);
	const draftProject = $derived(isNew ? $page.url.searchParams.get('project') : null);
	let draftKey = $derived(`fusion.chat.${conversationId}${draftProject ? '.' + draftProject : ''}`);
	let matchingLead = $derived(chat?.models.find((model) => model.id === chat?.lead));
	let currentTurn = $derived(chat?.turns.findLast((turn) => active(turn.status)));
	let roomTitle = $derived(chat?.title || (isNew ? '新对话' : '对话'));
	let workspaceName = $derived(chat?.workspace.split('/').filter(Boolean).at(-1) || '本机工作区');
	let messages = $derived.by(() => {
		const latest = chat?.messages ?? [];
		const current = new Set(latest.map(messageKey));
		return [...earlier.filter((message) => !current.has(messageKey(message))), ...latest]
			.filter((message) => !['status', 'delegation'].includes(message.message_type));
	});
	let turnsById = $derived(new Map([...earlierTurns, ...(chat?.turns ?? [])].map((turn) => [turn.id, turn])));
	let reviewsById = $derived(new Map([...earlierReviews, ...(chat?.reviews ?? [])].map((review) => [review.id, review])));
	let runsById = $derived(new Map([...earlierRuns, ...(chat?.linkedRuns ?? [])].map((run) => [run.delegationId, run])));
	const liveRuns = $derived.by(() => {
		const runs = [...(chat?.relatedRuns ?? []), ...(chat?.reviews.flatMap((review) => review.attempts) ?? []),
			...(currentTurn?.run ? [currentTurn.run] : [])].filter((run) => active(run.status));
		const seen = new Map<string, Run>();
		for (const run of runs) {
			const key = run.delegationId ?? run.worker;
			if (!seen.has(key)) seen.set(key, run);
		}
		return [...seen.values()].slice(0, 8);
	});

	function messageKey(message: ConversationMessage) {
		return message.conversation_id + ':' + message.id;
	}

	async function request<T>(path = '', method = 'GET', body?: unknown): Promise<T> {
		const response = await fetch(roomPath + path, {
			method, cache: 'no-store',
			...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		});
		const result = await response.json();
		if (!response.ok) throw new Error(result.error || `请求失败（${response.status}）`);
		return result;
	}

	async function load(forceScroll = false, sync = forceScroll) {
		const generation = ++lastRequest;
		const pinnedToEnd = !scrollBox || scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 90;
		try {
			const snapshot = await request<Snapshot>(sync && !isNew ? '?sync=1' : '');
			if (generation !== lastRequest) return;
			if (!snapshot.models) throw new Error('当前服务尚未加载应用对话。');
			if (snapshot.canonicalId && snapshot.canonicalId !== conversationId) {
				await goto('/conversations/' + encodeURIComponent(snapshot.canonicalId), { replaceState: true });
				return;
			}
			if (chat && (chat.grouped !== snapshot.grouped || (chat.sources ?? []).join() !== (snapshot.sources ?? []).join())) {
				earlier = [];
				earlierTurns = [];
				earlierReviews = [];
				earlierRuns = [];
			}
			if (!chat) error = '';
			chat = isNew && snapshot.models.some((model) => model.id === draftLead && model.available)
				? { ...snapshot, lead: draftLead } : snapshot;
			if (!earlier.length) hasEarlier = snapshot.hasEarlier;
			if (pinnedToEnd || forceScroll) {
				await tick();
				if (scrollBox) scrollBox.scrollTop = scrollBox.scrollHeight;
			}
		} catch (caught) {
			if (generation === lastRequest && !chat) error = (caught as Error).message;
		}
	}

	async function loadEarlier() {
		const first = earlier[0] ?? chat?.messages[0];
		if (!first || loadingEarlier) return;
		loadingEarlier = true;
		const height = scrollBox?.scrollHeight ?? 0;
		try {
			const page = await request<Snapshot>(`?before=${first.id}&beforeSource=${encodeURIComponent(first.conversation_id)}`);
			earlier = [...page.messages, ...earlier];
			earlierTurns = [...page.turns, ...earlierTurns];
			earlierReviews = [...page.reviews, ...earlierReviews];
			earlierRuns = [...(page.linkedRuns ?? []), ...earlierRuns];
			hasEarlier = page.hasEarlier;
			await tick();
			if (scrollBox) scrollBox.scrollTop += scrollBox.scrollHeight - height;
		} catch (caught) {
			error = (caught as Error).message;
		} finally {
			loadingEarlier = false;
		}
	}

	onMount(() => {
		mounted = true;
		canvasEnabled = loadComposerTarget('fusion.canvas.entry') !== 'off';
		draft = loadComposerDraft(draftKey);
		draftLead = isNew ? loadComposerTarget(draftKey + '.lead') : '';
		ready = true;
		void load(true).then(() => {
			if (isNew && (document.activeElement === document.body || document.activeElement?.getAttribute('href') === '/conversations/new')) composerInput?.focus();
		});
		const unsubscribe = subscribeLiveUpdates(['conversations', 'tasks', 'agents'], () => load(), {
			active: () => paneActive() && !selectingLead && !savingNotes && !removing,
		});
		const timer = setInterval(() => {
			if (!document.hidden && paneActive() && !selectingLead && !savingNotes && (currentTurn
				|| chat?.liveCodex?.length || chat?.reviews.some((review) => active(review.status)) || chat?.relatedRuns?.some((run) => active(run.status)))) void load();
		}, 1_650);
		return () => { mounted = false; unsubscribe(); clearInterval(timer); lastRequest += 1; };
	});

	$effect(() => {
		if (ready) saveComposerDraft(draftKey, draft);
	});

	async function changeLead(lead: string) {
		if (selectingLead || !chat || lead === chat.lead) return;
		if (isNew) {
			draftLead = lead;
			saveComposerTarget(draftKey + '.lead', lead);
			chat = { ...chat, lead };
			return;
		}
		selectingLead = true;
		error = '';
		lastRequest += 1;
		try { chat = await request<Snapshot>('', 'PATCH', { lead }); }
		catch (caught) {
			error = (caught as Error).message;
			await load();
		} finally { selectingLead = false; }
	}

	async function send(operation: 'turns' | 'reviews') {
		const content = draft.trim();
		if (!chat || chat.trashAt || !content || sending || selectingLead || (operation === 'turns' && (currentTurn || !matchingLead?.available))) return;
		sending = true;
		error = '';
		if (pending?.content !== content || pending.operation !== operation) {
			pending = { content, operation, clientId: crypto.randomUUID() };
		}
		try {
			if (isNew) {
				const claimKey = draftKey + '.id';
				const id = loadComposerTarget(claimKey) || pending.clientId;
				saveComposerTarget(claimKey, id);
				const response = await fetch('/api/fusion/chats', {
					method: 'POST', headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ clientId: id, operation, prompt: content, lead: chat.lead, projectId: draftProject }),
				});
				const item = await response.json();
				if (!response.ok || !item.id) throw new Error(item.error || '无法新建对话。');
				if (!mounted) return;
				draft = '';
				clearComposerDraft(draftKey);
				saveComposerTarget(claimKey, '');
				saveComposerTarget(draftKey + '.lead', '');
				await goto('/conversations/' + encodeURIComponent(item.id), { replaceState: true });
				return;
			}
			await request(`/${operation}`, 'POST', { prompt: content, clientId: pending.clientId });
			pending = null;
			if (draft.trim() === content) draft = '';
			await load(true);
		} catch (caught) {
			error = (caught as Error).message;
		} finally { sending = false; }
	}

	async function trashChat(restore: boolean) {
		if (removing) return;
		if (!restore && !window.confirm('将这条 Fusion 对话移到「已移除对话」？之后可以恢复。')) return;
		removing = true;
		error = '';
		try {
			await request('', restore ? 'PATCH' : 'DELETE', restore ? { trash: false } : undefined);
			if (restore) await load();
			else await goto('/conversations/conv-codex-main');
		} catch (caught) { error = (caught as Error).message; }
		finally { removing = false; }
	}

	async function stop(turnId: string) {
		if (stopping) return;
		stopping = true;
		error = '';
		try {
			await request(`/turns/${encodeURIComponent(turnId)}/cancel`, 'POST', {});
			await load();
		} catch (caught) { error = (caught as Error).message; }
		finally { stopping = false; }
	}

	async function saveNotes() {
		if (savingNotes) return;
		savingNotes = true;
		error = '';
		lastRequest += 1;
		try {
			chat = await request<Snapshot>('', 'PATCH', { notes: notesDraft });
			editingNotes = false;
		} catch (caught) { error = (caught as Error).message; }
		finally { savingNotes = false; }
	}

	function activityFor(worker: string): Run | undefined {
		const main = chat?.turns.findLast((turn) => turn.worker === worker);
		const review = chat?.reviews.flatMap((item) => item.attempts).find((run) => run.worker === worker && active(run.status));
		const related = chat?.relatedRuns?.find((run) => run.worker === worker);
		return main && active(main.status) ? main.run : review ?? related ?? main?.run;
	}

	function openPanel(view: 'activity' | 'models' | 'notes', trigger?: HTMLElement) {
		canvasOpen = false;
		if (trigger) panelTrigger = trigger;
		panel = view;
	}

	async function closePanel() {
		panel = null;
		await tick();
		panelTrigger?.focus();
	}

	function readableModel(model: string) {
		const names: Record<string, string> = {
			'person-deepseek-v4-1-flash-261017': 'DeepSeek V4.1 Flash',
			'person-deepseek-v4-pro-ga-260813': 'DeepSeek V4 Pro',
			'person-qwen4-max': 'Qwen 4 Max',
		};
		const gemini = /^gemini-4-(neon|hydrogen|carbon)-(low|medium|high|xhigh)$/.exec(model);
		if (gemini) return 'Gemini 4 ' + gemini[1][0].toUpperCase() + gemini[1].slice(1);
		return names[model] || model.replace(/^gpt-/, 'GPT-').replace(/-(sol|astra|terra|luna)$/, (suffix) => '-' + suffix[1].toUpperCase() + suffix.slice(2));
	}

	function messageLink(message: ConversationMessage) {
		const reviewId = message.metadata?.reviewId;
		if (typeof reviewId === 'string') return { href: `/dashboard?review=${encodeURIComponent(reviewId)}`, label: '查看复核' };
		return message.linked_task_id ? { href: `/tasks/${encodeURIComponent(message.linked_task_id)}`, label: '查看执行记录' } : null;
	}

	function reviewRuns(workIds: string[]) {
		return workIds.flatMap((id) => {
			const review = reviewsById.get(id);
			const run = runsById.get(id);
			return review?.attempts || (run ? [run] : []);
		});
	}
</script>

<svelte:head><title>{roomTitle} · Fusion</title></svelte:head>

<svelte:window onkeydown={(event) => { if (event.key === 'Escape' && panel) void closePanel(); }} />

<section class="fusion-chat" aria-label="Fusion 协作对话">
	<header class="fusion-chat-toolbar">
		<div class="fusion-chat-title">
			<h1 title={roomTitle}>{roomTitle}</h1>
			{#if chat?.imported}
				<p>{chat.imported.label}{#if chat.imported.syncedAt} <span>· 本机同步至 <time datetime={chat.imported.syncedAt}>{syncDate.format(new Date(chat.imported.syncedAt))}</time></span>{:else} <span>· 本机历史</span>{/if}{#if chat.messageCount !== undefined} <span>· {chat.messageCount} 条消息</span>{/if}</p>
			{:else if conversationId === 'conv-codex-main'}
				<p>共享任务与模型活动</p>
			{/if}
			{#if chat?.historySync?.status === 'checking'}<p role="status">正在同步原对话…</p>
			{:else if chat?.historySync?.status === 'unavailable'}<p role="status">部分原始记录暂不可读，已保留可显示的历史。</p>{/if}
			{#if chat?.imported?.source === 'codex'}
				<a class="text-xs text-primary hover:underline" href={'/workbench?conversation=' + encodeURIComponent(conversationId)}>在原生对话继续</a>
				{#if chat.imported.historyStatus === 'index-only'}<p>已收录，暂无可读消息</p>
				{:else if chat.imported.historyStatus === 'partial'}<p>已同步当前能读取的消息</p>{/if}
			{/if}
			{#if chat?.sources?.length}
				<a class="text-xs text-primary hover:underline" href={'/settings?group=' + encodeURIComponent(conversationId) + '#fusion-conversations'}>已合并 {chat.sources.length} 份记录</a>
			{/if}
			{#if chat?.projectId}
				<a class="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={'/projects?project=' + encodeURIComponent(chat.projectId)}>
					<FolderOpen size={13} />{chat.projectName}
				</a>
			{/if}
		</div>
		{#if chat}
			<div class="fusion-chat-toolbar-actions">
				{#if !isNew && !chat.trashAt}
					{#if chat.imported || chat.sources?.length}
						<button type="button" class="fusion-toolbar-button" aria-label="同步原对话" title="同步原对话" disabled={chat.historySync?.status === 'checking'} onclick={() => void load(false, true)}><RefreshCw size={15} /></button>
					{/if}
					<a class="fusion-toolbar-button" href={'/schedules?conversation=' + encodeURIComponent(chat.canonicalId || conversationId)} aria-label="为此对话设置定时任务" title="为此对话设置定时任务"><CalendarClock size={15} /></a>
					<a class="fusion-toolbar-button" href={'/models?conversation=' + encodeURIComponent(chat.canonicalId || conversationId) + '&cwd=' + encodeURIComponent(chat.workspace)} aria-label="在此对话使用扩展模型" title="在此对话使用扩展模型"><Cpu size={15} /></a>
				{/if}
				{#if !chat.protected && !isNew}
					{#if chat.trashAt}
						<button type="button" class="fusion-toolbar-button" disabled={removing} onclick={() => void trashChat(true)}>恢复对话</button>
					{:else}
						<button type="button" class="fusion-icon-button fusion-chat-trash" aria-label="移除对话" title="移除对话"
							disabled={removing || !!currentTurn} onclick={() => void trashChat(false)}><Trash2 size={15} /></button>
					{/if}
				{/if}
				{#if canvasEnabled && !isNew && !chat.trashAt}
					<button type="button" class="fusion-toolbar-button" aria-label={canvasOpen ? '关闭画布' : '打开画布'} aria-expanded={canvasOpen}
						title={canvasOpen ? '返回对话' : '对话画布'} onclick={() => { panel = null; canvasOpen = !canvasOpen; }}>
						<Frame size={17} /><span>{canvasOpen ? '返回对话' : '画布'}</span>
					</button>
				{/if}
				<button type="button" class="fusion-toolbar-button" aria-label="对话详情" aria-expanded={!!panel} aria-controls={panelId}
					onclick={(event) => panel ? void closePanel() : openPanel('activity', event.currentTarget)}>
					{#if currentTurn}<Activity size={17} />{:else}<PanelRight size={17} />{/if}
					<span>{currentTurn ? '执行中' : '对话详情'}</span>
				</button>
			</div>
		{/if}
	</header>
	{#if error}<p class="fusion-banner" role="alert">{error}</p>{/if}

	{#if !chat}
		<div class="px-5 py-6 text-sm text-muted-foreground">
			{#if error}<button type="button" class="text-primary underline" onclick={() => void load()}>重新读取对话</button>
			{:else}正在读取对话…{/if}
		</div>
	{:else if canvasOpen}
		<FusionCanvas {conversationId} />
	{:else}
		<div class="fusion-conversation-area">
			<div class="fusion-thread">
				<div bind:this={scrollBox} class="fusion-log" class:fusion-log-empty={!messages.length} aria-label="对话历史">
					{#if messages.length}
						<div class="fusion-chat-inner fusion-log-stack">
							{#if hasEarlier}
								<button type="button" disabled={loadingEarlier} onclick={() => void loadEarlier()} class="fusion-more-messages">
									{loadingEarlier ? '正在读取…' : '加载更早消息'}
								</button>
							{/if}
							{#each messages as message (messageKey(message))}
								{@const key = messageKey(message)}
								{@const link = messageLink(message)}
								{@const fromUser = message.sender_type === 'user'}
								{@const turn = typeof message.metadata?.turnId === 'string' ? turnsById.get(message.metadata.turnId) : undefined}
								{@const review = typeof message.metadata?.reviewId === 'string' ? reviewsById.get(message.metadata.reviewId) : undefined}
								{@const trace = message.metadata?.codexTrace as CodexTrace | undefined}
								{@const linkedRun = message.linked_task_id ? runsById.get(message.linked_task_id) : undefined}
								{@const runs = trace ? reviewRuns(trace.workIds) : review ? review.attempts : turn ? [turn.run] : linkedRun ? [linkedRun] : []}
								<article class="fusion-message" class:fusion-message-user={fromUser} aria-label={message.sender_name || message.sender_id}>
									{#if !fromUser || link}
										<div class="fusion-message-head">
											{#if !fromUser}
												<i class="fusion-provider-dot" data-provider={message.sender_id}></i>
												<strong>{message.sender_name || message.sender_id}</strong>
												{#if typeof message.metadata?.model === 'string'}<span>{readableModel(message.metadata.model)}</span>{/if}
											{/if}
											{#if message.created_at && message.metadata?.imported}
												<time datetime={message.created_at}>{messageDate.format(new Date(message.created_at))}</time>
											{/if}
											{#if link}<a href={link.href}>{link.label}</a>{/if}
										</div>
									{/if}
									{#if message.content}
										<div class="prose-chat fusion-message-body">
											{@html renderContent(message.content, { openLinksInNewWindow: true, omitImages: message.metadata?.imported === true })}
										</div>
									{/if}
									{#if canvasEnabled && typeof message.metadata?.canvasRunId === 'string'}
										<button type="button" class="fusion-message-meta text-primary hover:underline" onclick={() => { panel = null; canvasOpen = true; }}>查看画布</button>
									{/if}
									{#if typeof message.metadata?.attachments === 'number' && message.metadata.attachments > 0}
										<p class="fusion-message-meta">原有附件 {message.metadata.attachments} 项</p>
									{/if}
									{#if Array.isArray(message.metadata?.files) && message.metadata.files.length}
										<p class="fusion-message-meta">文件 · {message.metadata.files.join(' · ')}</p>
									{/if}
									{#if trace?.activities.length}
										<FusionActivityLog activities={trace.activities.slice(-3)} inline />
									{:else if !fromUser && runs.some((run) => run.activities?.length || run.proxyActivities?.length)}
										<FusionActivityLog activities={runs.flatMap((run) => run.activities ?? []).slice(-3)}
											proxyActivities={runs.flatMap((run) => run.proxyActivities ?? []).slice(-3)} inline />
									{/if}
									{#if (trace?.activities.length ?? 0) > 3 || runs.some((run) => run.delegationId) && (!fromUser || !!review)}
										<details class="fusion-inline-activity" ontoggle={(event) => {
											if (event.currentTarget.open && !openedActivities.includes(key)) openedActivities = [...openedActivities, key];
										}}>
											<summary><Activity size={13} /><span>{review ? '查看复核过程' : runs.length ? '查看协作过程' : '查看此前操作'}</span><ChevronDown size={13} /></summary>
											{#if openedActivities.includes(key)}
											{#if trace}
												{#if trace.plugins.length}<p class="fusion-message-meta">本轮使用 · {trace.plugins.join(' · ')}</p>{/if}
												<FusionActivityLog activities={trace.activities} inline />
												{#each trace.workIds as workId}
													{@const attachedReview = reviewsById.get(workId)}
													{#if attachedReview}
														<p class="fusion-message-meta"><a class="text-primary hover:underline" href="/dashboard?review={encodeURIComponent(workId)}">{attachedReview.title} · {labels[attachedReview.status] ?? attachedReview.status}</a></p>
														{#if attachedReview.recommendation}<div class="prose-chat fusion-message-body">{@html renderContent(attachedReview.recommendation)}</div>{/if}
													{/if}
												{/each}
											{/if}
											{#each runs as run}
												<div class="fusion-inline-run">
													<p class="fusion-message-meta">
														{run.model ? readableModel(run.model) : run.worker} · {labels[run.status] ?? run.status}
														{#if run.delegationId}<a href="/tasks/{encodeURIComponent(run.delegationId)}">执行详情</a>{/if}
													</p>
													<FusionActivityLog activities={run.activities} proxyActivities={run.proxyActivities} inventory={run.inventory} changedFiles={run.files} />
												</div>
											{/each}
											{/if}
										</details>
									{/if}
								</article>
							{/each}
							{#each chat.liveCodex ?? [] as session (session.id)}
								<div class="fusion-live-work">
									<p class="fusion-turn-state" role="status"><i></i>{readableModel(session.model)} · {session.activities.length ? '正在处理工具' : '正在生成回复'}</p>
									{#if session.activities.length}<FusionActivityLog activities={session.activities} inline />{/if}
								</div>
							{/each}
							{#each liveRuns as run (run.delegationId ?? run.worker)}
								<div class="fusion-live-work">
									<p class="fusion-turn-state" role="status"><i></i>{run.model ? readableModel(run.model) : chat.models.find((model) => model.id === run.worker)?.name} · {run.activity ?? '正在启动'}</p>
									{#if run.activities?.length || run.proxyActivities?.length}
										<FusionActivityLog activities={run.activities?.slice(-4)} proxyActivities={run.proxyActivities?.slice(-4)} inline />
									{/if}
								</div>
							{/each}
							{#if !liveRuns.length && chat.turns.at(-1)?.error}
								<p class="break-words text-sm text-destructive" role="status">{chat.turns.at(-1)?.error}</p>
							{/if}
						</div>
					{:else}
						<div class="fusion-empty-room">
							<span class="fusion-mark" aria-hidden="true"></span>
							<h2>{isNew ? '开始新对话' : '继续协作'}</h2>
								{#if isNew}<a href={draftProject ? '/projects?project=' + encodeURIComponent(draftProject) : '/history'}>查看已有对话 <span aria-hidden="true">↗</span></a>{/if}
						</div>
					{/if}
				</div>

				{#if !chat.trashAt}
				<form class="fusion-composer-area" onsubmit={(event) => { event.preventDefault(); void send('turns'); }}>
					<div class="fusion-chat-inner">
						<div class="fusion-composer">
							<textarea aria-label="发给当前主控" bind:this={composerInput} bind:value={draft} maxlength="8000" rows="2" readonly={isNew && sending}
								placeholder={matchingLead ? '发给 ' + matchingLead.name : '输入消息'}
								onkeydown={(event) => {
									if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
										event.preventDefault();
										void send('turns');
									}
								}}></textarea>
							<div class="fusion-composer-toolbar">
								<label class="fusion-composer-token">
									<i class="fusion-provider-dot" data-provider={chat.lead}></i>
									<span>{matchingLead?.name ?? '主控'}</span>
									<ChevronDown size={12} />
									<select aria-label="切换主控" value={chat.lead} disabled={selectingLead || sending}
										onchange={(event) => void changeLead(event.currentTarget.value)}>
										{#each chat.models as model (model.id)}
											<option value={model.id} disabled={!model.available}>{model.name}{model.available ? '' : '（CLI 未就绪）'}</option>
										{/each}
									</select>
								</label>
								<button type="button" class="fusion-composer-token fusion-model-token"
									aria-label="模型设置" aria-expanded={panel === 'models'} aria-controls={panelId}
									title={matchingLead?.model || '模型设置'} onclick={(event) => openPanel('models', event.currentTarget)}>
									<span>{matchingLead ? readableModel(matchingLead.model) : '模型设置'}{matchingLead?.effort ? ' · ' + matchingLead.effort : ''}</span>
									<ChevronDown size={12} />
								</button>
								<div class="fusion-spacer"></div>
								<button type="button" class="fusion-composer-token fusion-review-token" aria-label="发起独立复核"
									title="发起独立复核" onclick={() => void send('reviews')} disabled={sending || !draft.trim()}>
									<ShieldCheck size={15} /><span>独立复核</span>
								</button>
								{#if currentTurn}
									<button type="button" class="fusion-send fusion-send-stop" aria-label="停止本轮" title="停止本轮"
										disabled={stopping} onclick={() => void stop(currentTurn!.id)}><Square size={13} fill="currentColor" /></button>
								{:else}
									<button type="submit" class="fusion-send" aria-label={sending ? '正在发送' : '发送'} title="发送"
										disabled={sending || selectingLead || !draft.trim() || !matchingLead?.available}><ArrowUp size={19} strokeWidth={2.2} /></button>
								{/if}
							</div>
						</div>
						<div class="fusion-compose-foot">
							<span title={chat.workspace}><FolderOpen size={12} />{workspaceName}</span>
							<kbd>⌘ ↵ 发送</kbd>
						</div>
					</div>
				</form>
				{/if}
			</div>

			{#if panel}
				<button type="button" class="fusion-panel-scrim" aria-label="关闭对话详情" onclick={() => void closePanel()}></button>
				<aside id={panelId} class="fusion-panel" aria-label="对话详情">
					<div class="fusion-panel-head">
						<h2>对话详情</h2>
						<button type="button" class="fusion-icon-button" onclick={() => void closePanel()} aria-label="关闭对话详情" title="关闭对话详情"><X size={17} /></button>
					</div>
					<nav class="fusion-panel-tabs" aria-label="对话详情选项">
						<button type="button" aria-pressed={panel === 'activity'} onclick={() => openPanel('activity')}>活动</button>
						<button type="button" aria-pressed={panel === 'models'} onclick={() => openPanel('models')}>模型</button>
						{#if !isNew}<button type="button" aria-pressed={panel === 'notes'} onclick={() => openPanel('notes')}>共享笔记</button>{/if}
					</nav>
					<div class="fusion-panel-body">
						{#if panel === 'activity'}
							{#if !isNew}<a class="text-xs text-primary hover:underline" href={'/settings?group=' + encodeURIComponent(conversationId) + '#fusion-conversations'}>管理对话关联</a>{/if}
							{#each chat.models as model (model.id)}
								{@const run = activityFor(model.id)}
								<section class="fusion-node" aria-label={model.name + ' 执行活动'}>
									<div class="fusion-node-header">
										<i class="fusion-provider-dot" data-provider={model.id}></i>
										<strong>{model.name}{model.id === chat.lead ? ' · 主控' : ''}</strong>
										<span>{model.available ? (labels[run?.status ?? 'idle'] ?? run?.status) : 'CLI 未就绪'}</span>
									</div>
									<p class="mt-1 break-words text-xs text-muted-foreground">{readableModel(run?.model ?? model.model)}{(run?.effort ?? model.effort) ? ' · ' + (run?.effort ?? model.effort) : ''}</p>
									{#if run?.activity}<p class="mt-1 break-words text-xs text-muted-foreground">{run.activity}</p>{/if}
									{#if run?.delegationId}<a href="/tasks/{encodeURIComponent(run.delegationId)}" class="mt-1 inline-block text-xs text-primary underline">完整执行记录</a>{/if}
									{#if run}
										<FusionActivityLog activities={run.activities} proxyActivities={run.proxyActivities} inventory={run.inventory} changedFiles={run.files} />
										{#if !run.activities?.length && !run.proxyActivities?.length && run.steps.length}
											<details class="mt-2 text-xs text-muted-foreground">
												<summary class="cursor-pointer">早期工具记录</summary>
												<ul class="mt-1 space-y-1">{#each run.steps as step}<li class="break-words">{step}</li>{/each}</ul>
											</details>
										{/if}
									{/if}
								</section>
							{/each}
							{#if chat.reviews.length}
								<section class="mt-3 space-y-2">
									<h3 class="text-xs font-semibold">本对话的复核</h3>
									{#each chat.reviews as review (review.id)}
										<a href="/dashboard?review={encodeURIComponent(review.id)}" class="block break-words text-xs text-primary underline">
											{review.title} · {labels[review.status] ?? review.status}
										</a>
									{/each}
								</section>
							{/if}
						{:else if panel === 'models'}
							{#if isNew}<p class="fusion-message-meta">新对话使用执行节点的默认模型。</p>{/if}
							<FusionModelSettings conversationId={isNew ? undefined : conversationId} inline />
						{:else}
							<section class="space-y-3 pt-2">
								{#if editingNotes}
									<textarea bind:value={notesDraft} maxlength="8000" rows="5" aria-label="共享笔记" class="w-full rounded-md border border-border bg-background p-2 text-sm"></textarea>
									<div class="flex justify-end gap-3 text-xs">
										<button type="button" disabled={savingNotes} onclick={() => (editingNotes = false)}>取消</button>
										<button type="button" disabled={savingNotes} onclick={() => void saveNotes()} class="text-primary underline">保存</button>
									</div>
								{:else}
									<p class="whitespace-pre-wrap break-words text-sm text-muted-foreground">{chat.notes || '暂无共享笔记。'}</p>
									<button type="button" class="text-xs text-primary underline" onclick={() => { notesDraft = chat?.notes ?? ''; editingNotes = true; }}>编辑笔记</button>
								{/if}
							</section>
						{/if}
					</div>
				</aside>
			{/if}
		</div>
	{/if}
</section>
