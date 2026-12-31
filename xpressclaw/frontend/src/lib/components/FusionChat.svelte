<script lang="ts">
	import { canvasEnabled } from '$lib/fusionCanvasVisibility';
	import { onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { Activity, ArrowUp, Bug, CalendarClock, Check, ChevronDown, Copy, Cpu, Download, FolderOpen, Frame, GitBranch, GitFork, Globe, LayoutTemplate, MoreHorizontal, PanelRight, Pencil, Pin, PinOff, Plus, RefreshCw, ShieldCheck, Sparkles, Square, Trash2, X } from '@lucide/svelte';
	import type { ConversationMessage, ImageAttachmentUpload } from '$lib/api';
	import { postNativeWindowMessage } from '$lib/theme';
	import { i18n, t } from '$lib/i18n.svelte';
	import { imageDataUrl } from '$lib/imageAttachments';
	import { clearComposerDraft, loadComposerDraft, loadComposerTarget, saveComposerDraft, saveComposerTarget } from '$lib/composerDrafts';
	import { subscribeLiveUpdates, usePaneActive } from '$lib/liveUpdates';
	import { renderContent } from '$lib/formatMessage';
	import { extractMessageChoices, type MessageChoice } from '$lib/messageChoices';
	import FusionModelSettings from './FusionModelSettings.svelte';
	import FusionQuota from './FusionQuota.svelte';
	import { explainLead, supported, type CodexChoice } from '$lib/fusionRouting';
	import { modes } from '$lib/fusionPolicy';
	import { usageStore } from '$lib/stores/usage.svelte';
	import FusionActivityGroup, { readableModel } from './FusionActivityGroup.svelte';
	import FusionActivityLog, { type FusionActivity } from './FusionActivityLog.svelte';
	import FusionCanvas from './FusionCanvas.svelte';
	import FusionCodexWorkspace from './FusionCodexWorkspace.svelte';
	import FusionCodexWorkbench from './FusionCodexWorkbench.svelte';
	import FusionPreviewPane from './FusionPreviewPane.svelte';
	import FusionLogo from './FusionLogo.svelte';
	import { nativeRequest } from '$lib/codex-native';
	import FusionImagePicker from './FusionImagePicker.svelte';
	import ImageAttachmentPreviews from './ImageAttachmentPreviews.svelte';

	type TimelineItem = { id: string; kind: string; text: string; at?: string };
	type PendingApproval = {
		id: string; delegationId: string; worker: string; model?: string;
		title: string; kind: string; command?: string;
		options: { optionId: string; name: string; kind: string }[];
		status: 'pending' | 'expired' | 'approved' | 'denied';
		createdAt: string; expiresAt: string;
	};
	type Run = {
		id?: string; worker: string; delegationId: string | null; status: string; title?: string; activity?: string;
		summary?: string; latestThought?: string; timeline?: TimelineItem[]; pendingApproval?: PendingApproval | null; startedAt?: string | null;
		output?: string;
		model?: string; effort?: string | null; toolCalls: number; files: string[]; steps: string[];
		activities?: FusionActivity[]; proxyActivities?: FusionActivity[]; inventory?: string[];
	};
	type Turn = { id: string; worker: string; model: string; status: string; delegationId: string | null; error: string | null; run: Run; startedAt?: string; finishedAt?: string };
	type QueuedTurn = { id: string; prompt: string; worker: string; model: string; effort?: string | null; imageCount: number; queuedAt: string; steer?: boolean };
	type ChatReview = { id: string; title: string; status: string; attempts: Run[]; recommendation?: string };
	type CodexTrace = { activities: FusionActivity[]; count: number; plugins: string[]; workIds: string[]; originWorkIds?: string[] };
	type ChatImage = { id: string; name: string; mime_type: string; size_bytes: number; url: string };
	type SyncEntry = { kind: string; detail: string; plugin?: string; files: string[] };
	type Snapshot = {
		title: string | null; workspace: string; lead: string; notes: string;
		pinned?: boolean;
		sharedContext?: { key: string; title: string; value: string }[];
		metrics?: {
			totalRuns: number; totalToolCalls: number; changedFiles: string[];
			inputTokens: number; outputTokens: number; cachedTokens: number; totalTokens: number;
			workers: { worker: string; models: string[]; runs: number; toolCalls: number; fileCount: number; inputTokens: number; outputTokens: number; cachedTokens: number; totalTokens: number }[];
		};
		protected: boolean; trashAt: string | null;
		nativeThreadId?: string;
		canonicalId?: string; sources?: string[]; grouped?: boolean; relatedRuns?: Run[];
		historySync?: { status: 'checking' | 'current' | 'unavailable'; checkedAt: string | null } | null;
		projectId?: string | null; projectName?: string | null;
		liveCodex?: { id: string; model: string; activities: FusionActivity[]; generating: boolean }[];
		imported: { label: string; source: string; syncedAt?: string; historyStatus?: 'index-only' | 'partial' } | null;
		codexChoices?: CodexChoice[] | null;
		models: { id: string; name: string; model: string; effort?: string | null; available: boolean; hasSession: boolean }[];
		messages: ConversationMessage[]; messageCount?: number; hasEarlier: boolean; turns: Turn[]; queuedTurns?: QueuedTurn[]; reviews: ChatReview[]; linkedRuns: Run[];
	};

	let { conversationId }: { conversationId: string } = $props();
	const paneActive = usePaneActive();
	let messageDate = $derived(new Intl.DateTimeFormat(i18n.locale === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' }));
	let syncDate = $derived(new Intl.DateTimeFormat(i18n.locale === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' }));
	let labels = $derived<Record<string, string>>({
		idle: t('待命', 'Idle'), starting: t('启动中', 'Starting'), queued: t('排队中', 'Queued'), running: t('执行中', 'Running'),
		completed: t('已完成', 'Done'), failed: t('失败', 'Failed'), cancelled: t('已取消', 'Cancelled'), cancelling: t('正在取消', 'Cancelling'), interrupted: t('已中断', 'Interrupted'),
		reviewing: t('核对中', 'Reviewing'), synthesizing: t('汇总中', 'Synthesizing'),
	});
	const active = (status: string) => ['starting', 'queued', 'running', 'cancelling', 'reviewing', 'synthesizing'].includes(status);
	let chat = $state<Snapshot | null>(null);
	let quota = $state<ReturnType<typeof FusionQuota>>();
	let draft = $state('');
	let ready = $state(false);
	let error = $state('');
	let sending = $state(false);
	let selectingLead = $state(false);
	let stopping = $state(false);
	let retryingTurn = $state('');
	let cancellingQueued = $state('');
	let steeringQueued = $state('');
	let resolvingApproval = $state('');

	async function respondApproval(approvalId: string, payload: { optionId?: string; decision?: 'allow' | 'deny' }) {
		if (resolvingApproval) return;
		resolvingApproval = approvalId;
		error = '';
		try {
			const res = await fetch('/api/fusion/approvals/' + encodeURIComponent(approvalId), {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.error || t('审批已过期或无法处理。', 'Approval expired or could not be processed.'));
			await load();
		} catch (caught) {
			error = (caught as Error).message;
		} finally {
			resolvingApproval = '';
		}
	}

	function approvalOptionLabel(opt: { name: string; kind: string }) {
		if (opt.kind === 'allow_once') return t('允许一次', 'Allow once');
		if (opt.kind === 'allow_always') return t('始终允许', 'Always allow');
		if (opt.kind === 'reject_once') return t('拒绝', 'Deny');
		if (opt.kind === 'reject_always') return t('始终拒绝', 'Always deny');
		return opt.name;
	}
	let editingNotes = $state(false);
	let notesDraft = $state('');
	let savingNotes = $state(false);
	let editingTitle = $state(false);
	let titleDraft = $state('');
	let savingTitle = $state(false);
	let pinning = $state(false);
	let forking = $state(false);
	const workerLabels: Record<string, string> = {
		'codex-worker': 'Codex',
		antigravity: 'Antigravity',
		'deepseek-v4-1-flash': 'DeepSeek',
	};
	function formatTokens(count: number) {
		if (count >= 1_000_000) return (count / 1_000_000).toFixed(1) + 'M';
		if (count >= 1_000) return (count / 1_000).toFixed(1) + 'K';
		return String(count);
	}
	let copiedKey = $state('');
	let copyTimer: ReturnType<typeof setTimeout> | undefined;
	let draftWorkspace = $state('');
	let workspaceOpen = $state(false);
	let workspaceDraft = $state('');
	let savingWorkspace = $state(false);
	let projects = $state<{ id: string; name: string; roots: string[] }[]>([]);
	let addingContext = $state(false);
	let contextTitle = $state('');
	let contextValue = $state('');
	let savingContext = $state(false);
	let deletingContext = $state('');
	let panel = $state<'activity' | 'models' | 'git' | 'preview' | 'notes' | null>(null);
	let panelWidth = $state(460);
	let resizingPanel = $state(false);
	let canvasOpen = $state(false);
	let starterPrompts = $derived([
		{
			title: t('审查当前改动', 'Review Uncommitted Diff'),
			desc: t('扫描工作区 Diff，优先报告回归与边界隐患', 'Inspect workspace changes for regressions and edge cases'),
			icon: ShieldCheck,
			prompt: t(
				'请只读审查当前仓库的未提交改动，按严重程度列出可能导致功能回归或边界出错的问题（注明文件与行号），并给出验证建议。',
				'Please review uncommitted changes in this repository (read-only). List potential regressions or edge-case bugs by severity with file/line references and verification steps.'
			),
		},
		{
			title: t('多模型分工实现', 'Multi-Model Feature Build'),
			desc: t('自动协调 Codex / Gemini / DeepSeek 协同交付', 'Coordinate Codex, Gemini & DeepSeek in one shared thread'),
			icon: Sparkles,
			prompt: t(
				'请帮我规划并实现以下需求：先拆解前后端与验证分工，按模型优势并行处理并统一验收。\n\n需求：',
				'Plan and implement the following feature by splitting work across models based on strengths, then verify end-to-end:\n\nGoal: '
			),
		},
		{
			title: t('定位并修复 Bug', 'Debug & Fix Issue'),
			desc: t('追踪根因、最小改动并补充自动化测试', 'Trace root cause, apply minimal fix, and add tests'),
			icon: Bug,
			prompt: t(
				'请帮我定位并修复以下问题：先找到根因与复现路径，做最小精准修复并运行测试验证。\n\n现象：',
				'Diagnose and fix the issue below: identify the root cause, apply a minimal fix, and verify with tests.\n\nSymptom: '
			),
		},
		{
			title: t('打磨界面与交互', 'Polish UI & Interactions'),
			desc: t('优化视觉层级、信息密度与明暗主题细节', 'Refine visual hierarchy, density, and light/dark themes'),
			icon: LayoutTemplate,
			prompt: t(
				'请帮我优化这个页面的 UI 与交互体验，注重现代桌面质感、清晰层级与深浅主题适配：\n\n目标页面：',
				'Refine the UI and interaction quality of this view with clean desktop craft, clear hierarchy, and light/dark theme polish:\n\nTarget view: '
			),
		},
	]);

	function startNativeDrag(event: MouseEvent) {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest('button, a, input, select, summary, [role="button"]')) return;
		postNativeWindowMessage({ action: 'drag' });
	}

	function handleNativeDoubleClick(event: MouseEvent) {
		const target = event.target as HTMLElement | null;
		if (target?.closest('button, a, input, select, summary, [role="button"]')) return;
		postNativeWindowMessage({ action: 'zoom' });
	}

	function startPanelResize(event: PointerEvent) {
		if (event.button !== 0) return;
		const startX = event.clientX;
		const startWidth = panelWidth;
		resizingPanel = true;
		const onMove = (move: PointerEvent) => {
			const maxWidth = Math.max(360, Math.floor(window.innerWidth * 0.72));
			panelWidth = Math.max(310, Math.min(maxWidth, startWidth + (startX - move.clientX)));
		};
		const onUp = () => {
			resizingPanel = false;
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
	}

	function pickStarter(text: string) {
		draft = text;
		void tick().then(() => {
			composerInput?.focus();
			if (composerInput) composerInput.selectionStart = composerInput.selectionEnd = text.length;
		});
	}
	let nativeOpen = $state(false);
	let nativeThreadId = $state('');
	let openingNative = $state(false);
	$effect(() => { if (!$canvasEnabled) canvasOpen = false; });
	let menu = $state<HTMLDetailsElement>();
	function closeMenu() { if (menu) menu.open = false; }
	let panelTrigger: HTMLElement | null = null;
	let earlier = $state<ConversationMessage[]>([]);
	let earlierTurns = $state<Turn[]>([]);
	let earlierReviews = $state<ChatReview[]>([]);
	let earlierRuns = $state<Run[]>([]);
	let hasEarlier = $state(false);
	let loadingEarlier = $state(false);
	let scrollBox = $state<HTMLDivElement>();
	let composerInput = $state<HTMLTextAreaElement>();
	let composer = $state<HTMLDivElement>();
	let images = $state<ImageAttachmentUpload[]>([]);
	let readingImages = $state(false);
	let lastRequest = 0;
	let mounted = false;
	let removing = $state(false);
	let streamText = $state<Record<string, string>>({});

	type Choice = { model: string; effort: string | null };
	let draftModels = $state<Record<string, Choice>>({});
	let draftLead = $state('');
	function chooseModel(worker: string, choice: Choice) {
		const pin = worker === activeLead || (detecting && worker === chat?.lead);
		if (isNew) {
			if (pin && chat) {
				draftLead = worker;
				chat.lead = worker;
				saveComposerTarget(draftKey + '.lead', worker);
			}
			draftModels[worker] = { ...choice };
			saveComposerTarget(draftKey + '.models', JSON.stringify(draftModels));
		}
		if (!isNew && pin && detecting) void changeLead(worker);
		const row = chat?.models.find(m => m.id === worker);
		if (row) Object.assign(row, choice);
	}
	function addCheck(text: string) {
		draft = draft.trim() ? draft + '\n\n' + text : text;
		panel = null;
		void tick().then(() => composerInput?.focus());
	}
	let pending: { content: string; images: ImageAttachmentUpload[]; operation: string; clientId: string } | null = null;

	let roomPath = $derived(`/api/fusion/chats/${encodeURIComponent(conversationId)}`);
	let isNew = $derived(conversationId === 'new');
	const archivedLog = $derived(conversationId === 'conv-codex-main');
	let panelId = $derived('fusion-room-panel-' + conversationId);
	const draftProject = $derived(isNew ? $page.url.searchParams.get('project') : null);
	let draftKey = $derived(`fusion.chat.${conversationId}${draftProject ? '.' + draftProject : ''}`);
	// Manual selections pin just this conversation until the user resumes detection.
	let detecting = $derived(usageStore.smartDetection && !draftLead);
	let leadDecision = $derived(detecting && chat
		? explainLead(chat.models, chat.lead, draft, images.length > 0, usageStore.routing, usageStore.policy, chat.codexChoices)
		: { pick: undefined, reason: '' });
	let autoPick = $derived(leadDecision.pick);
	let activeLead = $derived(autoPick?.id ?? chat?.lead);
	let lastDetectionEpoch = 0;
	$effect(() => {
		const epoch = usageStore.detectionEpoch;
		if (epoch > lastDetectionEpoch) {
			lastDetectionEpoch = epoch;
			if (usageStore.smartDetection && draftLead) {
				draftLead = '';
				saveComposerTarget(draftKey + '.lead', '');
			}
		}
	});
	function resumeDetection() {
		draftLead = '';
		saveComposerTarget(draftKey + '.lead', '');
		if (isNew && staleChoice) void load();
		usageStore.setSmartDetection(true);
	}
	let baseLead = $derived(chat?.models.find((model) => model.id === activeLead));
	let turnModel = $derived(autoPick?.id === 'codex-worker' && autoPick.model !== baseLead?.model
		? { model: autoPick.model, effort: autoPick.effort } : undefined);
	let routingReason = $derived(leadDecision.reason && chat && (activeLead !== chat.lead || Boolean(turnModel)) ? leadDecision.reason : '');
	let matchingLead = $derived(baseLead && turnModel ? { ...baseLead, ...turnModel } : baseLead);
	let staleChoice = $derived(matchingLead?.id === 'codex-worker' && !supported(matchingLead, chat?.codexChoices));
	let creditWarning = $derived(matchingLead?.id === 'codex-worker' && usageStore.routing?.may_spend_credits);
	let imageUnsupported = $derived(images.length > 0 && activeLead === 'deepseek-v4-1-flash');
	let currentTurn = $derived(chat?.turns.findLast((turn) => active(turn.status)));
	let roomTitle = $derived(chat?.title || (isNew ? t('新对话', 'New Thread') : t('对话', 'Thread')));
	let effectiveWorkspace = $derived(isNew && draftWorkspace ? draftWorkspace : chat?.workspace || '');
	let workspaceName = $derived(effectiveWorkspace.split('/').filter(Boolean).at(-1) || t('本机工作区', 'Local Workspace'));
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
			const key = run.delegationId ?? run.id ?? run.worker;
			if (!seen.has(key)) seen.set(key, run);
		}
		return [...seen.values()];
	});
	const activeRunIds = $derived(liveRuns.map((run) => run.delegationId).filter((id): id is string => Boolean(id)));
	const hasActiveStream = $derived(activeRunIds.length > 0);
	const latestChoices = $derived.by<MessageChoice[]>(() => {
		if (!chat || chat.trashAt || archivedLog || currentTurn || liveRuns.length || sending) return [];
		const last = messages.at(-1);
		if (!last || last.sender_type === 'user' || last.message_type === 'error' || !last.content) return [];
		return extractMessageChoices(last.content);
	});

	async function pickChoice(choice: MessageChoice) {
		if (sending || !chat || chat.trashAt || archivedLog) return;
		draft = `[${choice.index}] ${choice.label}`;
		await tick();
		await send('turns', currentTurn ? 'steer' : 'queue');
	}

	$effect(() => {
		const activeSet = new Set(activeRunIds);
		const runs = liveRuns;
		untrack(() => {
			let changed = false;
			const next: Record<string, string> = {};
			for (const [id, text] of Object.entries(streamText)) {
				if (activeSet.has(id)) next[id] = text;
				else changed = true;
			}
			for (const run of runs) {
				if (!run.delegationId || !run.output) continue;
				if ((next[run.delegationId]?.length ?? 0) < run.output.length) {
					next[run.delegationId] = run.output;
					changed = true;
				}
			}
			if (changed) streamText = next;
		});
	});

	$effect(() => {
		if (!hasActiveStream || typeof EventSource === 'undefined') return;
		const source = new EventSource('/api/fusion/stream');
		source.addEventListener('delegation_delta', (ev) => {
			try {
				const data = JSON.parse((ev as MessageEvent).data) as { id?: string; delta?: string; text?: string };
				if (!data.id || !activeRunIds.includes(data.id)) return;
				const pinned = !scrollBox || scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 90;
				const current = streamText[data.id] ?? '';
				const updated = typeof data.text === 'string'
					? data.text
					: typeof data.delta === 'string'
						? current + data.delta
						: current;
				if (updated === current) return;
				streamText = { ...streamText, [data.id]: updated };
				if (pinned) {
					void tick().then(() => {
						if (scrollBox) scrollBox.scrollTop = scrollBox.scrollHeight;
					});
				}
			} catch {}
		});
		return () => source.close();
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

	async function load(forceScroll = false, sync = false) {
		const generation = ++lastRequest;
		const pinnedToEnd = !scrollBox || scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 90;
		try {
			const snapshot = await request<Snapshot>(draftProject ? '?project=' + encodeURIComponent(draftProject) : sync && !isNew ? '?sync=1' : '');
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
			if (isNew) for (const entry of snapshot.models) {
				const saved = draftModels[entry.id];
				if (saved && (entry.id !== 'codex-worker' || draftLead === entry.id || supported(saved, snapshot.codexChoices))) {
					Object.assign(entry, saved);
				}
			}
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
		draft = loadComposerDraft(draftKey);
		if (isNew) {
			try {
				const saved = JSON.parse(loadComposerTarget(draftKey + '.models') || '{}');
				for (const key of ['codex-worker','antigravity','deepseek-v4-1-flash']) {
					if (typeof saved[key]?.model === 'string') draftModels[key] = { model: saved[key].model, effort: saved[key].effort };
				}
			} catch { draftModels = {}; }
		}
		draftLead = loadComposerTarget(draftKey + '.lead');
		if (isNew) draftWorkspace = loadComposerTarget(draftKey + '.workspace');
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
		const handleChatAction = (event: Event) => {
			const detail = (event as CustomEvent<Record<string, unknown>>).detail;
			if (!detail || typeof detail.action !== 'string') return;
			switch (detail.action) {
				case 'setLead':
					if (typeof detail.lead === 'string') void changeLead(detail.lead);
					break;
				case 'toggleSmartDetection':
					if (detecting) {
						if (activeLead) void changeLead(activeLead);
						else usageStore.setSmartDetection(false);
					} else {
						resumeDetection();
					}
					break;
				case 'togglePanel': {
					const raw = detail.panel;
					const mapped = raw === 'diff' ? 'git' : raw === 'details' ? 'activity' : raw;
					if (mapped === 'git' || mapped === 'preview' || mapped === 'activity' || mapped === 'models' || mapped === 'notes') {
						if (panel === mapped) void closePanel();
						else openPanel(mapped);
					}
					break;
				}
				case 'togglePin':
					void togglePin();
					break;
				case 'syncOrigin':
					if (!isNew) void load(false, true);
					break;
				case 'fork':
					void forkConversation();
					break;
				case 'exportMarkdown':
					if (!isNew && chat) {
						const anchor = document.createElement('a');
						anchor.href = '/api/fusion/chats/' + encodeURIComponent(chat.canonicalId || conversationId) + '/export';
						anchor.download = '';
						document.body.appendChild(anchor);
						anchor.click();
						anchor.remove();
					}
					break;
				case 'insertText':
					if (typeof detail.text === 'string' && detail.text.trim()) {
						const snippet = detail.text.trim();
						draft = draft.trim() ? draft.trimEnd() + '\n' + snippet : snippet;
						void tick().then(() => {
							composerInput?.focus();
							if (composerInput) composerInput.selectionStart = composerInput.selectionEnd = draft.length;
						});
					}
					break;
			}
		};
		window.addEventListener('fusion:chat-action', handleChatAction);
		return () => { mounted = false; window.removeEventListener('fusion:chat-action', handleChatAction); unsubscribe(); clearInterval(timer); clearTimeout(copyTimer); lastRequest += 1; };
	});

	$effect(() => {
		if (ready) saveComposerDraft(draftKey, draft);
	});

	async function changeLead(lead: string) {
		if (selectingLead || !chat) return;
		if (lead === 'auto') { resumeDetection(); return; }
		if (lead === activeLead && !detecting) return;
		if (isNew) {
			draftLead = lead;
			saveComposerTarget(draftKey + '.lead', lead);
			chat = { ...chat, lead };
			return;
		}
		selectingLead = true;
		error = '';
		lastRequest += 1;
		try {
			chat = await request<Snapshot>('', 'PATCH', { lead });
			draftLead = lead;
			saveComposerTarget(draftKey + '.lead', lead);
		}
		catch (caught) {
			error = (caught as Error).message;
			await load();
		} finally { selectingLead = false; }
	}

	async function send(operation: 'turns' | 'reviews' = 'turns', mode: 'queue' | 'steer' = 'queue') {
		const content = draft.trim();
		const selectedImages = operation === 'turns' ? images : [];
		if (!chat || chat.trashAt || sending || readingImages || selectingLead) return;
		if (operation === 'reviews') {
			if (!content || images.length) return;
		} else {
			if ((!content && !selectedImages.length) || imageUnsupported || staleChoice || (isNew && currentTurn) || !matchingLead?.available) return;
		}
		sending = true;
		error = '';
		if (pending?.content !== content || pending.operation !== operation || pending.images !== selectedImages) {
			pending = { content, images: selectedImages, operation, clientId: crypto.randomUUID() };
		}
		try {
			if (isNew) {
				const claimKey = draftKey + '.id';
				const id = loadComposerTarget(claimKey) || pending.clientId;
				saveComposerTarget(claimKey, id);
				const response = await fetch('/api/fusion/chats', {
					method: 'POST', headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ clientId: id, operation, prompt: content, images: selectedImages, lead: chat.lead, turnLead: activeLead, turnModel, projectId: draftProject,
						...(draftWorkspace ? { workspace: draftWorkspace } : {}),
						workerModels: Object.entries(draftModels)
							.filter(([worker, value]) => worker !== 'codex-worker' || supported(value, chat?.codexChoices))
							.map(([worker, value]) => ({ worker, ...value })) }),
				});
				const item = await response.json();
				if (!response.ok || !item.id) throw new Error(item.error || '无法新建对话。');
				if (!mounted) return;
				draft = '';
				images = [];
				clearComposerDraft(draftKey);
				saveComposerTarget(claimKey, '');
				if (draftLead) saveComposerTarget('fusion.chat.' + item.id + '.lead', draftLead);
				saveComposerTarget(draftKey + '.lead', '');
				saveComposerTarget(draftKey + '.models', '');
				saveComposerTarget(draftKey + '.workspace', '');
				await goto('/conversations/' + encodeURIComponent(item.id), { replaceState: true });
				return;
			}
			await request(`/${operation}`, 'POST', operation === 'reviews'
				? { prompt: content, clientId: pending.clientId }
				: { prompt: content, images: selectedImages, clientId: pending.clientId, turnLead: activeLead, turnModel, ...(currentTurn ? { mode } : {}) });
			pending = null;
			if (draft.trim() === content) draft = '';
			if (operation === 'turns' && images === selectedImages) images = [];
			await load(true);
		} catch (caught) {
			error = (caught as Error).message;
		} finally { sending = false; }
	}

	async function steerQueued(queueId: string) {
		if (steeringQueued) return;
		steeringQueued = queueId;
		error = '';
		try {
			await request(`/queue/${encodeURIComponent(queueId)}/run`, 'POST', {});
			await load(true);
		} catch (caught) { error = (caught as Error).message; }
		finally { steeringQueued = ''; }
	}

	async function trashChat(restore: boolean) {
		if (removing) return;
		if (!restore && !window.confirm('将这条 Fusion 对话移到「已移除对话」？之后可以恢复。')) return;
		removing = true;
		error = '';
		try {
			await request('', restore ? 'PATCH' : 'DELETE', restore ? { trash: false } : undefined);
			if (restore) await load();
			else await goto('/conversations/new');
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

	async function retryTurn(turnId: string) {
		if (retryingTurn) return;
		retryingTurn = turnId;
		error = '';
		try {
			await request(`/turns/${encodeURIComponent(turnId)}/retry`, 'POST', {});
			await load(true);
		} catch (caught) { error = (caught as Error).message; }
		finally { retryingTurn = ''; }
	}

	async function removeQueued(queueId: string) {
		if (cancellingQueued) return;
		cancellingQueued = queueId;
		error = '';
		try {
			await request(`/queue/${encodeURIComponent(queueId)}`, 'DELETE');
			await load();
		} catch (caught) { error = (caught as Error).message; }
		finally { cancellingQueued = ''; }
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

	async function saveTitle() {
		const next = titleDraft.trim();
		if (savingTitle || !next) return;
		savingTitle = true;
		error = '';
		lastRequest += 1;
		try {
			chat = await request<Snapshot>('', 'PATCH', { title: next });
			editingTitle = false;
		} catch (caught) { error = (caught as Error).message; }
		finally { savingTitle = false; }
	}

	async function togglePin() {
		if (pinning || isNew || !chat) return;
		pinning = true;
		error = '';
		lastRequest += 1;
		try {
			chat = await request<Snapshot>('', 'PATCH', { pinned: !chat.pinned });
		} catch (caught) { error = (caught as Error).message; }
		finally { pinning = false; }
	}

	async function forkConversation() {
		if (forking || isNew) return;
		forking = true;
		error = '';
		try {
			const item = await request<{ id: string }>('/fork', 'POST', {});
			if (item?.id) await goto('/conversations/' + encodeURIComponent(item.id));
		} catch (caught) { error = (caught as Error).message; }
		finally { forking = false; }
	}

	async function copyMessage(key: string, content: string) {
		try {
			await navigator.clipboard.writeText(content);
			copiedKey = key;
			clearTimeout(copyTimer);
			copyTimer = setTimeout(() => { if (copiedKey === key) copiedKey = ''; }, 1_500);
		} catch {
			error = '无法写入剪贴板。';
		}
	}

	async function openWorkspacePicker() {
		workspaceOpen = !workspaceOpen;
		if (!workspaceOpen) return;
		workspaceDraft = effectiveWorkspace;
		try {
			const res = await fetch('/api/fusion/projects', { cache: 'no-store' });
			const data = await res.json();
			if (res.ok && Array.isArray(data.projects)) {
				projects = data.projects.filter((p: { roots?: string[] }) => Array.isArray(p.roots) && p.roots.length > 0);
			}
		} catch {}
	}

	async function applyWorkspace(dir: string) {
		const next = dir.trim();
		if (!next || savingWorkspace) return;
		if (isNew) {
			draftWorkspace = next;
			saveComposerTarget(draftKey + '.workspace', next);
			workspaceOpen = false;
			error = '';
			return;
		}
		savingWorkspace = true;
		error = '';
		lastRequest += 1;
		try {
			chat = await request<Snapshot>('', 'PATCH', { workspace: next });
			workspaceOpen = false;
		} catch (caught) { error = (caught as Error).message; }
		finally { savingWorkspace = false; }
	}

	async function addScopedContext() {
		const value = contextValue.trim();
		if (!value || savingContext || isNew) return;
		savingContext = true;
		error = '';
		try {
			const res = await fetch('/api/fusion/context', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					key: 'ctx_' + Date.now().toString(36),
					title: contextTitle.trim() || '本对话约束',
					value,
					author: 'user',
					conversationId: chat?.canonicalId || conversationId,
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || '无法添加共享上下文。');
			contextTitle = '';
			contextValue = '';
			addingContext = false;
			await load();
		} catch (caught) { error = (caught as Error).message; }
		finally { savingContext = false; }
	}

	async function removeScopedContext(key: string) {
		if (deletingContext || isNew) return;
		deletingContext = key;
		error = '';
		try {
			const scopeId = encodeURIComponent(chat?.canonicalId || conversationId);
			const res = await fetch(`/api/fusion/context/${encodeURIComponent(key)}?conversationId=${scopeId}`, { method: 'DELETE' });
			if (!res.ok) throw new Error('无法移除共享上下文条目。');
			await load();
		} catch (caught) { error = (caught as Error).message; }
		finally { deletingContext = ''; }
	}

	function activityFor(worker: string): Run | undefined {
		const main = chat?.turns.findLast((turn) => turn.worker === worker);
		const review = chat?.reviews.flatMap((item) => item.attempts).find((run) => run.worker === worker && active(run.status));
		const related = chat?.relatedRuns?.find((run) => run.worker === worker);
		return main && active(main.status) ? main.run : review ?? related ?? main?.run;
	}

	function openPanel(view: 'activity' | 'models' | 'git' | 'preview' | 'notes', trigger?: HTMLElement) {
		canvasOpen = false;
		if (trigger) panelTrigger = trigger;
		if (view === 'preview' && panelWidth < 480) panelWidth = 540;
		else if (view === 'git' && panelWidth < 460) panelWidth = 490;
		panel = view;
	}

	async function toggleNative() {
		if (nativeOpen) {
			nativeOpen = false;
			await load(false, true);
			return;
		}
		if (openingNative) return;
		openingNative = true;
		error = '';
		try {
			nativeThreadId = chat?.nativeThreadId || (await nativeRequest<{ threadId: string }>(
				'/imported?conversation=' + encodeURIComponent(conversationId),
			)).threadId;
			panel = null;
			canvasOpen = false;
			nativeOpen = true;
		} catch (caught) { error = (caught as Error).message; }
		finally { openingNative = false; }
	}

	async function closePanel() {
		panel = null;
		await tick();
		panelTrigger?.focus();
	}

	function durationOf(turn?: Turn) {
		if (!turn?.finishedAt || !turn.startedAt) return '';
		const seconds = Math.round((Date.parse(turn.finishedAt) - Date.parse(turn.startedAt)) / 1000);
		if (i18n.locale === 'en') {
			return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : seconds > 0 ? `${seconds}s` : '';
		}
		return seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒' : seconds > 0 ? seconds + ' 秒' : '';
	}

	function messageLink(message: ConversationMessage) {
		const reviewId = message.metadata?.reviewId;
		if (typeof reviewId === 'string') return { href: `/dashboard?review=${encodeURIComponent(reviewId)}`, label: t('查看核对结果', 'View review') };
		return message.linked_task_id ? { href: `/tasks/${encodeURIComponent(message.linked_task_id)}`, label: t('查看执行记录', 'View run') } : null;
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

<svelte:window onkeydown={(event) => {
	if (event.defaultPrevented) return;
	if (event.key === 'Escape' && menu?.open) { closeMenu(); menu.querySelector('summary')?.focus(); }
	else if (event.key === 'Escape' && panel) void closePanel();
}} onpointerdown={(event) => { if (menu?.open && !menu.contains(event.target as Node)) closeMenu(); }}
	onfocusin={(event) => { if (menu?.open && !menu.contains(event.target as Node)) closeMenu(); }} />

<section class="fusion-chat" aria-label="Fusion 对话">
	<header class="fusion-chat-toolbar" role="presentation" onmousedown={startNativeDrag} ondblclick={handleNativeDoubleClick}>
		<div class="fusion-chat-title">
			{#if editingTitle}
				<form class="flex min-w-0 items-center gap-1.5" onsubmit={(event) => { event.preventDefault(); void saveTitle(); }}>
					<input type="text" bind:value={titleDraft} maxlength="120" aria-label="对话标题"
						class="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-0.5 text-sm font-semibold" />
					<button type="submit" disabled={savingTitle || !titleDraft.trim()} class="text-xs text-primary underline">保存</button>
					<button type="button" disabled={savingTitle} class="text-xs text-muted-foreground" onclick={() => (editingTitle = false)}>取消</button>
				</form>
			{:else}
				<h1 title={roomTitle} class="flex min-w-0 items-center gap-1.5">
					{#if chat?.pinned}<Pin size={12.5} class="shrink-0 text-primary" aria-label="已置顶" />{/if}
					<span class="min-w-0 truncate">{roomTitle}</span>
				</h1>
			{/if}
			{#if chat && !archivedLog && !chat.trashAt}
				<button type="button" class="fusion-workspace-pill"
					title={'工作目录：' + effectiveWorkspace + '（点击切换）'}
					disabled={!isNew && !!currentTurn} onclick={() => void openWorkspacePicker()}>
					<FolderOpen size={12} /><span>{chat.projectName || workspaceName}</span>
				</button>
			{/if}
			<div class="fusion-chat-sub">
				{#if chat?.imported}
					<span>{chat.imported.label}{#if chat.imported.syncedAt} · <time datetime={chat.imported.syncedAt}>{syncDate.format(new Date(chat.imported.syncedAt))}</time>{/if}{#if chat.messageCount !== undefined} · {chat.messageCount} {t('条', 'msgs')}{/if}</span>
				{:else if conversationId === 'conv-codex-main'}
					<span>{t('仅供查阅', 'Read only')}</span>
				{/if}
				{#if chat?.historySync?.status === 'checking'}<span role="status">{t('同步中…', 'Syncing…')}</span>
				{:else if chat?.historySync?.status === 'unavailable'}<span role="status">{t('部分原记录不可读', 'Some origin messages unreadable')}</span>{/if}
				{#if chat?.imported?.source === 'codex'}
					{#if chat.imported.historyStatus === 'index-only'}<span>{t('暂无可读消息', 'No readable messages yet')}</span>
					{:else if chat.imported.historyStatus === 'partial'}<span>{t('已同步可读部分', 'Synced readable history')}</span>{/if}
				{/if}
				{#if chat?.sources?.length}
					<a class="text-primary hover:underline" href={'/settings?group=' + encodeURIComponent(conversationId) + '#fusion-conversations'}>{t(`合并 ${chat.sources.length} 份`, `Merged ${chat.sources.length}`)}</a>
				{/if}
			</div>
		</div>
		{#if chat}
			<div class="fusion-chat-toolbar-actions">
				{#if nativeOpen}
					<button type="button" class="fusion-toolbar-button" aria-label={t('返回对话', 'Back to thread')} onclick={() => void toggleNative()}>
						<PanelRight size={15}/><span>{t('返回对话', 'Back')}</span>
					</button>
				{:else if !archivedLog && !chat.trashAt}
					<button type="button" class="fusion-toolbar-button" aria-label={t('Git 改动', 'Git Diff')} title={t('Git 改动与工作树', 'Git diff & worktree')} aria-expanded={panel === 'git'}
						onclick={(event) => panel === 'git' ? void closePanel() : openPanel('git', event.currentTarget)}>
						<GitBranch size={14.5}/><span>{t('改动', 'Diff')}</span>
						{#if chat.metrics?.changedFiles.length}
							<span class="fusion-toolbar-badge">{chat.metrics.changedFiles.length}</span>
						{/if}
					</button>
					<button type="button" class="fusion-toolbar-button" aria-label={t('实时预览', 'Live Preview')} title={t('内置预览浏览器', 'Built-in preview browser')} aria-expanded={panel === 'preview'}
						onclick={(event) => panel === 'preview' ? void closePanel() : openPanel('preview', event.currentTarget)}>
						<Globe size={14.5}/><span>{t('预览', 'Preview')}</span>
					</button>
				{/if}
				{#if $canvasEnabled && !nativeOpen && !isNew && !archivedLog && !chat.trashAt}
					<button type="button" class="fusion-toolbar-button" aria-label={canvasOpen ? t('关闭画布', 'Close canvas') : t('打开画布', 'Open canvas')} aria-expanded={canvasOpen}
						title={canvasOpen ? t('返回对话', 'Back to thread') : t('对话画布', 'Thread canvas')} onclick={() => { panel = null; canvasOpen = !canvasOpen; }}>
						<Frame size={15} /><span>{canvasOpen ? t('返回对话', 'Back') : t('画布', 'Canvas')}</span>
					</button>
				{/if}
				{#if !nativeOpen}<button type="button" class="fusion-toolbar-button" aria-label={t('对话详情', 'Thread details')} aria-expanded={panel === 'activity' || panel === 'models' || panel === 'notes'} aria-controls={panelId}
					onclick={(event) => (panel && panel !== 'git' && panel !== 'preview') ? void closePanel() : openPanel('activity', event.currentTarget)}>
					{#if currentTurn}<Activity size={15} />{:else}<PanelRight size={15} />{/if}
					<span>{currentTurn ? t('执行中', 'Running') : t('对话详情', 'Details')}</span>
				</button>{/if}
				{#if !isNew && !archivedLog && (!chat.trashAt || !chat.protected)}
					<details class="fusion-chat-more" bind:this={menu}>
						<summary class="fusion-toolbar-button" aria-label={t('更多对话操作', 'More actions')} title={t('更多对话操作', 'More actions')}><MoreHorizontal size={18}/></summary>
						<div>
							{#if !chat.trashAt}
								<button type="button" class="fusion-toolbar-button" onclick={() => { closeMenu(); titleDraft = roomTitle; editingTitle = true; }}>
									<Pencil size={15} />{t('重命名对话', 'Rename thread')}
								</button>
								<button type="button" class="fusion-toolbar-button" disabled={pinning} onclick={() => { closeMenu(); void togglePin(); }}>
									{#if chat.pinned}<PinOff size={15} />{t('取消置顶', 'Unpin thread')}{:else}<Pin size={15} />{t('置顶对话', 'Pin thread')}{/if}
								</button>
								<button type="button" class="fusion-toolbar-button" disabled={forking} onclick={() => { closeMenu(); void forkConversation(); }}>
									<GitFork size={15} />{forking ? t('正在创建分支…', 'Forking…') : t('分支到新对话', 'Fork thread')}
								</button>
								<a class="fusion-toolbar-button" href={'/api/fusion/chats/' + encodeURIComponent(chat.canonicalId || conversationId) + '/export'} download
									onclick={closeMenu}><Download size={15} />{t('导出 Markdown', 'Export Markdown')}</a>
								{#if chat.imported || chat.sources?.length}
									<button type="button" class="fusion-toolbar-button" aria-label={t('同步原对话', 'Sync origin')} title={t('同步原对话', 'Sync origin')} disabled={chat.historySync?.status === 'checking'} onclick={() => { closeMenu(); void load(false, true); }}><RefreshCw size={15} />{t('同步原对话', 'Sync origin')}</button>
								{/if}
								<a class="fusion-toolbar-button" href={'/schedules?conversation=' + encodeURIComponent(chat.canonicalId || conversationId)} aria-label={t('为此对话设置定时任务', 'Schedules for this thread')} title={t('为此对话设置定时任务', 'Schedules for this thread')}><CalendarClock size={15} />{t('定时任务', 'Schedules')}</a>
								<a class="fusion-toolbar-button" href={'/models?conversation=' + encodeURIComponent(chat.canonicalId || conversationId) + '&cwd=' + encodeURIComponent(chat.workspace)} aria-label={t('在此对话使用扩展模型', 'Extended models')} title={t('在此对话使用扩展模型', 'Extended models')}><Cpu size={15} />{t('扩展模型', 'Extended models')}</a>
							{/if}
							{#if !chat.protected && !isNew}
								{#if chat.trashAt}
									<button type="button" class="fusion-toolbar-button" disabled={removing} onclick={() => { closeMenu(); void trashChat(true); }}>{t('恢复对话', 'Restore thread')}</button>
								{:else}
									<button type="button" class="fusion-toolbar-button fusion-chat-trash" aria-label={t('移除对话', 'Move to trash')} title={t('移除对话', 'Move to trash')}
										disabled={removing || !!currentTurn} onclick={() => { closeMenu(); void trashChat(false); }}><Trash2 size={15} />{t('移除对话', 'Move to trash')}</button>
								{/if}
							{/if}
						</div>
					</details>
				{/if}
			</div>
		{/if}
	</header>
	{#if error}<p class="fusion-banner" role="alert">{error}</p>{/if}

	{#if !chat}
		<div class="px-5 py-6 text-sm text-muted-foreground">
			{#if error}<button type="button" class="text-primary underline" onclick={() => void load()}>重新读取对话</button>
			{:else}正在读取对话…{/if}
		</div>
	{:else if nativeOpen}
		<div class="min-h-0 min-w-0 flex-1">
			<FusionCodexWorkbench initialThreadId={nativeThreadId} embedded />
		</div>
	{:else if $canvasEnabled && canvasOpen}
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
								{@const link = messageLink(message)}
								{@const fromUser = message.sender_type === 'user'}
								{@const turn = typeof message.metadata?.turnId === 'string' ? turnsById.get(message.metadata.turnId) : undefined}
								{@const review = typeof message.metadata?.reviewId === 'string' ? reviewsById.get(message.metadata.reviewId) : undefined}
								{@const trace = message.metadata?.codexTrace as CodexTrace | undefined}
								{@const linkedRun = (message.linked_task_id ? runsById.get(message.linked_task_id) : undefined) ?? (message.metadata?.recordedRun as Run | undefined)}
								{@const sync = message.metadata?.sync as SyncEntry | undefined}
								{@const attachments = (message.metadata?.images ?? []) as ChatImage[]}
								{@const runs = trace ? reviewRuns(trace.workIds) : linkedRun ? [linkedRun] : review ? review.attempts : turn ? [turn.run] : []}
								{@const model = readableModel(typeof message.metadata?.model === 'string' ? message.metadata.model : linkedRun?.model || turn?.model || message.sender_name || message.sender_id)}
								{@const ownRun = linkedRun || (!review ? turn?.run : undefined)}
								{#if sync}
									<details class="fusion-inline-activity">
										<summary><Activity size={13} /><span>{model} · {message.content}</span><ChevronDown size={13} /></summary>
										{#if sync.plugin}<p class="fusion-message-meta">插件 · {sync.plugin}</p>{/if}
										{#if sync.detail}<p class="fusion-message-meta whitespace-pre-wrap">{sync.detail}</p>{/if}
										{#if sync.files.length}<p class="fusion-message-meta">文件 · {sync.files.join(' · ')}</p>{/if}
									</details>
								{:else}
								{@const showSteps = !fromUser && Boolean(trace?.activities.length || ownRun?.activities?.length || ownRun?.proxyActivities?.length || ownRun?.files?.length)}
								{#if showSteps}
									<FusionActivityGroup {model} activities={trace?.activities.length ? trace.activities : ownRun?.activities}
										proxy={trace?.activities.length ? [] : ownRun?.proxyActivities} files={ownRun?.files}
										task={message.metadata?.parentDelegationId || !turn ? linkedRun?.title : undefined}
										duration={turn && turn.delegationId === ownRun?.delegationId ? durationOf(turn) : ''} href={link?.href}/>
								{/if}
								<article class="fusion-message" class:fusion-message-user={fromUser} aria-label={message.sender_name || message.sender_id}>
									{#if !fromUser && (!showSteps || message.metadata?.localContinuation || message.metadata?.imported || review)}
										<div class="fusion-message-head">
											{#if !fromUser}
												{#if !showSteps}<strong>{model}</strong>{/if}
												{#if linkedRun?.title && (message.metadata?.parentDelegationId || !turn)}
													<span class="min-w-0 truncate" title={linkedRun.title}>{linkedRun.title}</span>
												{/if}
												{#if message.metadata?.localContinuation}<span>桌面端占用原会话 · 本轮仅保存在 Fusion</span>{/if}
											{/if}
											{#if message.created_at && message.metadata?.imported}
												<time datetime={message.created_at}>{messageDate.format(new Date(message.created_at))}</time>
											{/if}
											{#if link && review}<a href={link.href}>{link.label}</a>{/if}
										</div>
									{/if}
									{#if message.content}
										<div class="prose-chat fusion-message-body">
											{@html renderContent(message.content, { openLinksInNewWindow: true, localImagesOnly: message.metadata?.imported === true })}
										</div>
										<div class="fusion-message-actions">
											<button type="button" class="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
												aria-label={t('复制消息', 'Copy message')} onclick={() => void copyMessage(messageKey(message), message.content)}>
												{#if copiedKey === messageKey(message)}<Check size={12} />{t('已复制', 'Copied')}{:else}<Copy size={12} />{t('复制', 'Copy')}{/if}
											</button>
											{#if message.message_type === 'error' && typeof message.metadata?.turnId === 'string' && !archivedLog && !chat.trashAt}
												<button type="button" class="text-[11px] text-primary hover:underline" disabled={retryingTurn === message.metadata.turnId}
													onclick={() => void retryTurn(String(message.metadata?.turnId))}>
													{retryingTurn === message.metadata.turnId ? t('正在重试…', 'Retrying…') : t('重试本轮', 'Retry turn')}
												</button>
											{/if}
										</div>
									{/if}
									<ImageAttachmentPreviews fusion message attachments={attachments.map((image, index) => ({
										id: image.id + ':' + index, name: image.name, mimeType: image.mime_type, size: image.size_bytes, src: image.url,
									}))} />
									{#if $canvasEnabled && typeof message.metadata?.canvasRunId === 'string'}
										<button type="button" class="fusion-message-meta text-primary hover:underline" onclick={() => { panel = null; canvasOpen = true; }}>查看画布</button>
									{/if}
									{#if typeof message.metadata?.attachments === 'number' && message.metadata.attachments > attachments.length}
										<p class="fusion-message-meta">原始资料中还有 {message.metadata.attachments - attachments.length} 项附件无法预览</p>
									{/if}
									{#if !ownRun && Array.isArray(message.metadata?.files) && message.metadata.files.length}
										<p class="fusion-message-meta">文件 · {message.metadata.files.join(' · ')}</p>
									{/if}
									{#if trace && runs.length && !trace.originWorkIds?.length}
										{#each runs as run}
											<FusionActivityGroup model={readableModel(run.model || run.worker)} activities={run.activities}
												proxy={run.proxyActivities} files={run.files} />
										{/each}
									{/if}
								</article>
								{/if}
							{/each}
							{#if latestChoices.length}
								<section class="fusion-choice-deck" aria-label={t('快速选项', 'Quick choices')}>
									<div class="fusion-choice-head">
										<span>{t('点选直接回复', 'Select an option')}</span>
										<button type="button" class="fusion-choice-other" onclick={() => composerInput?.focus()}>
											{t('自定义回复…', 'Custom reply…')}
										</button>
									</div>
									<div class="fusion-choice-list">
										{#each latestChoices as choice (choice.index)}
											<button type="button" class="fusion-choice-card" class:recommended={choice.recommended}
												disabled={sending || selectingLead} onclick={() => void pickChoice(choice)}>
												<span class="fusion-choice-num">{choice.index}</span>
												<span class="fusion-choice-body">
													<span class="fusion-choice-title">
														<span>{choice.label}</span>
														{#if choice.recommended}
															<em class="fusion-choice-rec">{t('推荐', 'Recommended')}</em>
														{/if}
													</span>
													{#if choice.detail}
														<small>{choice.detail}</small>
													{/if}
												</span>
											</button>
										{/each}
									</div>
								</section>
							{/if}
							{#each chat.liveCodex ?? [] as session (session.id)}
								<div class="fusion-live-work">
									<p class="fusion-turn-state" role="status"><i></i>{readableModel(session.model)} · {session.activities.length ? '正在处理工具' : '正在生成回复'}</p>
									{#if session.activities.length}<FusionActivityGroup model={readableModel(session.model)} activities={session.activities} live />{/if}
								</div>
							{/each}
							{#if liveRuns.length}
								<section class="fusion-live-board" aria-label="各模型实时进展">
									{#each liveRuns as run (run.delegationId ?? run.id ?? run.worker)}
										{@const liveText = (run.delegationId ? streamText[run.delegationId] : '') || run.output || ''}
										{@const modelLabel = run.model ? readableModel(run.model) : (chat.models.find((model) => model.id === run.worker)?.name || run.worker)}
										{@const milestones = (run.timeline ?? []).slice(-3)}
										{@const headline = run.summary || run.activity || run.latestThought || '正在分析并推进任务…'}
										<div class="fusion-live-card" role="status">
											<div class="fusion-live-card-head">
												<span class="fusion-live-model">
													<i class="fusion-status-dot running" aria-hidden="true"></i>
													<strong>{modelLabel}</strong>
													{#if liveRuns.length > 1}
														<span class="fusion-live-role">{run.worker === activeLead ? '主控' : '协作'}</span>
													{/if}
												</span>
												<span class="fusion-live-stats">
													{#if run.toolCalls > 0}{run.toolCalls} 工具{/if}
													{#if run.files?.length}{' · '}{run.files.length} 文件{/if}
												</span>
											</div>
											{#if milestones.length}
												<ul class="fusion-live-milestones">
													{#each milestones as item, idx (item.id)}
														<li class:active={idx === milestones.length - 1}>
															<span class="fusion-milestone-mark" aria-hidden="true">{item.kind === 'thought' ? '·' : '›'}</span>
															<span>{item.text}</span>
														</li>
													{/each}
												</ul>
											{:else}
												<p class="fusion-live-headline">{headline}</p>
											{/if}
											{#if run.pendingApproval}
												{@const appr = run.pendingApproval}
												{@const expired = appr.status === 'expired' || Date.now() > Date.parse(appr.expiresAt)}
												<div class="fusion-approval-card" class:expired={expired} role="region" aria-label={t('操作审批', 'Action approval')}>
													<div class="fusion-approval-head">
														<span class="fusion-approval-badge">
															<i aria-hidden="true"></i>
															{expired ? t('审批已过期', 'Approval Expired') : t('需要你的确认', 'Approval Required')}
														</span>
														<span class="fusion-approval-meta">{modelLabel} · {appr.kind}</span>
													</div>
													<p class="fusion-approval-title">{appr.title}</p>
													{#if appr.command}
														<pre class="fusion-approval-cmd">{appr.command}</pre>
													{/if}
													{#if !expired}
														<div class="fusion-approval-actions">
															{#each appr.options as opt (opt.optionId)}
																{@const isDeny = opt.kind.startsWith('reject')}
																{@const isPrimary = opt.kind === 'allow_once'}
																<button type="button"
																	class="fusion-approval-btn"
																	class:primary={isPrimary}
																	class:danger={isDeny}
																	disabled={resolvingApproval === appr.id}
																	onclick={() => void respondApproval(appr.id, { optionId: opt.optionId })}>
																	{approvalOptionLabel(opt)}
																</button>
															{/each}
															{#if !appr.options.some((o) => o.kind.startsWith('reject'))}
																<button type="button" class="fusion-approval-btn danger"
																	disabled={resolvingApproval === appr.id}
																	onclick={() => void respondApproval(appr.id, { decision: 'deny' })}>
																	{t('拒绝', 'Deny')}
																</button>
															{/if}
														</div>
													{/if}
												</div>
											{/if}
											{#if run.activities?.length || run.proxyActivities?.length}
												<div class="fusion-live-details">
													<FusionActivityGroup model="" activities={run.activities} proxy={run.proxyActivities} files={run.files} live />
												</div>
											{/if}
											{#if liveText.trim()}
												<article class="fusion-message mt-2" aria-live="polite">
													<div class="prose-chat fusion-message-body">
														{@html renderContent(liveText, { openLinksInNewWindow: true })}
													</div>
												</article>
											{/if}
										</div>
									{/each}
								</section>
							{/if}
							{#if !liveRuns.length && chat.turns.at(-1)?.error && messages.at(-1)?.message_type !== 'error'}
								{@const failedTurn = chat.turns.at(-1)!}
								<div class="flex items-center gap-3 text-sm text-destructive" role="status">
									<p class="break-words">{failedTurn.error}</p>
									{#if !archivedLog && !chat.trashAt}
										<button type="button" class="shrink-0 text-xs text-primary underline" disabled={retryingTurn === failedTurn.id}
											onclick={() => void retryTurn(failedTurn.id)}>{retryingTurn === failedTurn.id ? '正在重试…' : '重试本轮'}</button>
									{/if}
								</div>
							{/if}
						</div>
					{:else}
						<div class="fusion-empty-room">
							<div class="fusion-empty-logo">
								<FusionLogo size={46} />
							</div>
							<h2>{isNew ? t('今天想推进什么？', 'What would you like to build?') : t('继续对话', 'Continue thread')}</h2>
							{#if isNew}
								<p class="fusion-empty-subtitle">{t('直接描述目标，主控会按任务复杂度自动协调 Codex、Gemini 与 DeepSeek，并在此统一汇报。', 'Describe your goal — Fusion routes across Codex, Gemini & DeepSeek automatically and reports back in one thread.')}</p>
								<div class="fusion-starter-grid" aria-label={t('常用任务模板', 'Starter templates')}>
									{#each starterPrompts as item (item.title)}
										<button type="button" class="fusion-starter-card" onclick={() => pickStarter(item.prompt)}>
											<span class="fusion-starter-head">
												<item.icon size={14} strokeWidth={1.9} />
												<span>{item.title}</span>
											</span>
											<small>{item.desc}</small>
										</button>
									{/each}
								</div>
								<div class="fusion-empty-links">
									{#if !usageStore.configured && !usageStore.smartDetection && usageStore.snapshot}
										<button type="button" class="fusion-empty-pill" onclick={() => quota?.open()}>
											{t(`设置智能检测 · 推荐${modes[usageStore.policy.mode]}`, 'Configure Smart Routing')} ›
										</button>
									{/if}
									<a class="fusion-empty-link" href={draftProject ? '/projects?project=' + encodeURIComponent(draftProject) : '/history'}>{t('查看已有对话', 'Browse past threads')} <span aria-hidden="true">↗</span></a>
								</div>
							{/if}
						</div>
					{/if}
				</div>

				{#if !chat.trashAt && !archivedLog}
				<form class="fusion-composer-area" onsubmit={(event) => { event.preventDefault(); void send('turns', currentTurn ? 'steer' : 'queue'); }}>
					<div class="fusion-chat-inner">
						{#if workspaceOpen}
							<div class="mb-2 space-y-2 rounded-xl border border-border/80 bg-card px-3 py-2.5 text-xs" aria-label="切换工作目录">
								<div class="flex items-center justify-between gap-2">
									<strong class="font-medium text-foreground">切换本对话工作目录</strong>
									<button type="button" class="text-muted-foreground hover:text-foreground" aria-label="关闭工作目录选择" onclick={() => (workspaceOpen = false)}><X size={13} /></button>
								</div>
								{#if projects.length}
									<div class="flex flex-wrap gap-1.5">
										{#each projects.slice(0, 10) as proj (proj.id)}
											<button type="button" class="rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-accent"
												class:border-primary={proj.roots[0] === effectiveWorkspace}
												disabled={savingWorkspace} title={proj.roots[0]} onclick={() => void applyWorkspace(proj.roots[0])}>{proj.name}</button>
										{/each}
									</div>
								{/if}
								<div class="flex items-center gap-1.5">
									<input type="text" bind:value={workspaceDraft} placeholder="/输入绝对路径" aria-label="自定义工作目录绝对路径"
										class="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
										onkeydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void applyWorkspace(workspaceDraft); } }} />
									<button type="button" disabled={savingWorkspace || !workspaceDraft.trim()}
										class="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
										onclick={() => void applyWorkspace(workspaceDraft)}>{savingWorkspace ? '应用中…' : '应用'}</button>
								</div>
							</div>
						{/if}
						{#if chat.queuedTurns?.length}
							<div class="mb-2 space-y-1.5 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-xs" aria-label="待发送队列">
								{#each chat.queuedTurns as item, idx (item.id)}
									<div class="flex items-center justify-between gap-2">
										<span class="min-w-0 truncate text-muted-foreground">
											<strong class="font-medium text-foreground">{item.steer ? '即将引导' : `待发 ${idx + 1}`} · {readableModel(item.model)}</strong>
											{' · '}{item.prompt || `图片消息 (${item.imageCount})`}
										</span>
										<div class="flex shrink-0 items-center gap-2">
											{#if !item.steer}
												<button type="button" class="text-[11px] font-medium text-primary hover:underline disabled:opacity-40"
													disabled={steeringQueued === item.id} onclick={() => void steerQueued(item.id)}>
													{steeringQueued === item.id ? '引导中…' : '立即引导'}
												</button>
											{/if}
											<button type="button" class="shrink-0 text-muted-foreground hover:text-foreground" aria-label="取消这条待发消息"
												disabled={cancellingQueued === item.id} onclick={() => void removeQueued(item.id)}><X size={13} /></button>
										</div>
									</div>
								{/each}
							</div>
						{/if}
						{#if staleChoice || creditWarning || imageUnsupported || (routingReason && !staleChoice && !imageUnsupported)}
							<div class="fusion-composer-strip" role="status">
								{#if staleChoice}
									<span>当前 Codex 目录中没有此模型或档位，请在「模型设置」重新选择。</span>
								{:else if imageUnsupported}
									<span>发图片时请选 Codex 或 Antigravity。豆包 CLI 当前只接收文字。</span>
								{:else}
									{#if routingReason}
										<span class="min-w-0 truncate">智能检测 · {routingReason}</span>
										{#if chat.models.find((model) => model.id === chat?.lead)?.available}
											<button type="button" class="shrink-0 font-medium text-primary hover:underline" disabled={selectingLead || sending}
												onclick={() => { if (chat) void changeLead(chat.lead); }}>沿用原主控</button>
										{/if}
									{/if}
									{#if creditWarning}
										<span class="shrink-0">仍有可用积分，本轮继续使用 GPT 可能消耗积分。</span>
									{/if}
								{/if}
							</div>
						{/if}
						<div class="fusion-composer" bind:this={composer}>
							<ImageAttachmentPreviews fusion attachments={images.map((image) => ({
								name: image.name, mimeType: image.mime_type, src: imageDataUrl(image),
							}))} onremove={sending ? undefined : (index) => { images = images.filter((_, i) => i !== index); }} />
							<textarea aria-label={t('发给当前主控', 'Message lead model')} bind:this={composerInput} bind:value={draft} maxlength="8000" rows="2" readonly={isNew && sending}
								placeholder={currentTurn
									? t('输入引导消息：回车立即打断并按新指示继续，⌘↵ 排入下轮', 'Steer live run: Enter to redirect immediately, ⌘↵ to queue next')
									: matchingLead
										? t('和 ' + matchingLead.name + ' 一起工作', 'Work with ' + matchingLead.name + '…')
										: t('输入消息', 'Type a message…')}
								onkeydown={(event) => {
									if (!event.isComposing && event.keyCode !== 229 && !event.shiftKey && event.key === 'Enter') {
										event.preventDefault();
										if (currentTurn && (event.metaKey || event.ctrlKey)) void send('turns', 'queue');
										else void send('turns', currentTurn ? 'steer' : 'queue');
									}
								}}></textarea>
							<div class="fusion-composer-toolbar">
								<FusionImagePicker target={composer} bind:images bind:busy={readingImages} disabled={sending}
									onerror={(message) => { error = message; }} />
								<label class="fusion-composer-token">
									<i class="fusion-provider-dot" data-provider={activeLead}></i>
									<span>{currentTurn ? t('下轮 · ', 'Next · ') : detecting ? t('自动 · ', 'Auto · ') : ''}{activeLead === 'antigravity' && matchingLead?.model.startsWith('gemini-') ? 'Gemini' : matchingLead?.name ?? t('主控', 'Lead')}</span>
									<ChevronDown size={12} />
									<select aria-label={t('切换主控', 'Switch lead model')} value={detecting ? 'auto' : activeLead} disabled={selectingLead || sending}
										onchange={(event) => void changeLead(event.currentTarget.value)}>
										<option value="auto">{t('智能检测', 'Smart Routing')}{detecting ? ' · ' + matchingLead?.name : ''}</option>
										{#each chat.models as model (model.id)}
											<option value={model.id} disabled={!model.available}>{model.name}{model.available ? '' : t('（CLI 未就绪）', ' (CLI unavailable)')}</option>
										{/each}
									</select>
								</label>
								<div class="fusion-spacer"></div>
								{#if !images.length}
									<button type="button" class="fusion-composer-token" aria-label={t('双模型核对', 'Dual-Model Review')}
										title={t('由 Antigravity 与 DeepSeek 独立复核并由 Codex 汇总到本对话', 'Independent review by Antigravity & DeepSeek synthesized into this thread')}
										disabled={sending || readingImages || selectingLead || !draft.trim()}
										onclick={() => void send('reviews')}>
										<ShieldCheck size={13} /><span>{t('双模型核对', 'Dual Review')}</span>
									</button>
								{/if}
								<button type="button" class="fusion-composer-token fusion-model-token"
									aria-label={t('模型设置', 'Model settings')} aria-expanded={panel === 'models'} aria-controls={panelId}
									title={turnModel ? t('本轮轻量文字使用 ' + turnModel.model + '，不改变对话默认模型', 'Using ' + turnModel.model + ' for this turn without changing thread default') : matchingLead?.model || t('模型设置', 'Model settings')} onclick={(event) => openPanel('models', event.currentTarget)}>
									<span>{matchingLead ? readableModel(matchingLead.model) : t('模型设置', 'Models')}{matchingLead?.effort ? ' · ' + ((i18n.locale === 'en' ? {low:'Low', medium:'Med', high:'High', xhigh:'XHigh', ultra:'Ultra', persistent:'Persistent', auto:'Auto'} : {low:'低', medium:'中', high:'高', xhigh:'极高', ultra:'原生 Ultra', persistent:'原生持续', auto:'自动'}) as Record<string, string>)[matchingLead.effort] || matchingLead.effort : ''}</span>
									<ChevronDown size={12} />
								</button>
								{#if currentTurn}
									{#if draft.trim() || images.length}
										<button type="button" class="fusion-queue-btn" aria-label={t('排入下轮', 'Queue next')} title={t('等当前轮完成后再执行 (⌘↵)', 'Run after current turn finishes (⌘↵)')}
											disabled={sending || readingImages || selectingLead || imageUnsupported || staleChoice || !matchingLead?.available}
											onclick={() => void send('turns', 'queue')}>{t('排入下轮', 'Queue')}</button>
										<button type="submit" class="fusion-steer-btn" aria-label={sending ? t('正在引导', 'Steering') : t('立即引导', 'Steer now')} title={t('中止当前未完成步骤并按这条引导继续 (↵)', 'Redirect current run immediately (↵)')}
											disabled={sending || readingImages || selectingLead || imageUnsupported || staleChoice || !matchingLead?.available}>
											<ArrowUp size={14} strokeWidth={2.3} /><span>{t('立即引导', 'Steer')}</span>
										</button>
									{/if}
									<button type="button" class="fusion-send fusion-send-stop" aria-label={t('停止本轮', 'Stop run')} title={t('停止本轮', 'Stop run')}
										disabled={stopping} onclick={() => void stop(currentTurn!.id)}><Square size={13} fill="currentColor" /></button>
								{:else}
									<button type="submit" class="fusion-send" aria-label={sending ? t('正在发送', 'Sending') : t('发送', 'Send')} title={t('发送', 'Send')}
										disabled={sending || readingImages || selectingLead || (!draft.trim() && !images.length) || imageUnsupported || staleChoice || !matchingLead?.available}><ArrowUp size={17} strokeWidth={2.2} /></button>
								{/if}
							</div>
						</div>
						<div class="fusion-compose-foot">
							<button type="button" class="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-50"
								title={t('工作目录：' + effectiveWorkspace + '（点击切换）', 'Workspace: ' + effectiveWorkspace + ' (click to switch)')}
								disabled={!isNew && !!currentTurn} onclick={() => void openWorkspacePicker()}>
								<FolderOpen size={12} />{workspaceName}
							</button>
							<FusionQuota bind:this={quota} lead={activeLead} targets={chat.models} disabled={selectingLead || sending}
								{detecting} {resumeDetection} switchTo={(id) => void changeLead(id)} />
							<kbd>{t('Shift ↵ 换行', 'Shift ↵ newline')}</kbd>
						</div>
					</div>
				</form>
				{/if}
			</div>

			{#if panel}
				<button type="button" class="fusion-panel-scrim" aria-label="关闭对话详情" onclick={() => void closePanel()}></button>
				<div
					class="fusion-panel-resize"
					class:dragging={resizingPanel}
					role="separator"
					aria-orientation="vertical"
					aria-label="调整侧栏宽度"
					onpointerdown={startPanelResize}
				></div>
				<aside
					id={panelId}
					class="fusion-panel"
					class:fusion-panel-git={panel === 'git'}
					class:fusion-panel-preview={panel === 'preview'}
					style:--fusion-panel-width={panelWidth + 'px'}
					aria-label="对话详情"
				>
					<div class="fusion-panel-head">
						<h2>{panel === 'git' ? t('Git 改动与工作树', 'Git Diff & Worktree') : panel === 'preview' ? t('内置预览浏览器', 'Preview Browser') : t('对话详情', 'Thread Details')}</h2>
						<button type="button" class="fusion-icon-button" onclick={() => void closePanel()} aria-label={t('关闭对话详情', 'Close panel')} title={t('关闭对话详情', 'Close panel')}><X size={16} /></button>
					</div>
					<nav class="fusion-panel-tabs" aria-label={t('对话详情选项', 'Panel tabs')}>
						<button type="button" aria-pressed={panel === 'activity'} onclick={() => openPanel('activity')}>{t('活动', 'Activity')}</button>
						<button type="button" aria-pressed={panel === 'models'} onclick={() => openPanel('models')}>{t('模型', 'Models')}</button>
						{#if !archivedLog && !chat.trashAt}
							<button type="button" aria-pressed={panel === 'git'} onclick={() => openPanel('git')}>{t('改动', 'Diff')}</button>
							<button type="button" aria-pressed={panel === 'preview'} onclick={() => openPanel('preview')}>{t('预览', 'Preview')}</button>
						{/if}
						{#if !isNew && !archivedLog}<button type="button" aria-pressed={panel === 'notes'} onclick={() => openPanel('notes')}>{t('共享笔记', 'Notes')}</button>{/if}
					</nav>
					<div class="fusion-panel-body" class:fusion-panel-body-flush={panel === 'preview'}>
						{#if panel === 'activity'}
							{#if !isNew}<a class="text-xs text-primary hover:underline" href={'/settings?group=' + encodeURIComponent(conversationId) + '#fusion-conversations'}>管理对话关联</a>{/if}
							{#if chat.metrics && chat.metrics.totalRuns > 0}
								<section class="fusion-node" aria-label="本对话多模型统计">
									<div class="fusion-node-header">
										<strong>本对话统计</strong>
										<span>{chat.metrics.totalRuns} 次执行</span>
									</div>
									<p class="mt-1 text-xs text-muted-foreground">
										工具 {chat.metrics.totalToolCalls} 次 · 改动 {chat.metrics.changedFiles.length} 个文件{#if chat.metrics.totalTokens > 0}{' · '}{formatTokens(chat.metrics.totalTokens)} tokens{#if chat.metrics.cachedTokens > 0}（缓存 {formatTokens(chat.metrics.cachedTokens)}）{/if}{/if}
									</p>
									{#if chat.metrics.workers.length}
										<ul class="mt-2 space-y-1 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
											{#each chat.metrics.workers as item (item.worker)}
												<li class="flex items-center justify-between gap-2">
													<span class="inline-flex min-w-0 items-center gap-1.5 text-foreground">
														<i class="fusion-provider-dot" data-provider={item.worker}></i>
														<span class="truncate">{workerLabels[item.worker] ?? item.worker}</span>
													</span>
													<span class="shrink-0">
														{item.runs} 次{#if item.toolCalls > 0}{' · '}{item.toolCalls} 工具{/if}{#if item.fileCount > 0}{' · '}{item.fileCount} 文件{/if}{#if item.totalTokens > 0}{' · '}{formatTokens(item.totalTokens)}{/if}
													</span>
												</li>
											{/each}
										</ul>
									{/if}
								</section>
							{/if}
							{#each chat.models as model (model.id)}
								{@const run = activityFor(model.id)}
								<section class="fusion-node" aria-label={model.name + ' 执行活动'}>
									<div class="fusion-node-header">
										<i class="fusion-provider-dot" data-provider={model.id}></i>
										<strong>{model.name}{model.id === activeLead ? ' · 主控' : ''}</strong>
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
									<h3 class="text-xs font-semibold">本对话的核对结果</h3>
									{#each chat.reviews as review (review.id)}
										<a href="/dashboard?review={encodeURIComponent(review.id)}" class="block break-words text-xs text-primary underline">
											{review.title} · {labels[review.status] ?? review.status}
										</a>
									{/each}
								</section>
							{/if}
						{:else if panel === 'models'}
							{#if isNew}<p class="fusion-message-meta">只对这条新对话生效，其他对话沿用各自的模型。</p>{/if}
							<FusionModelSettings {conversationId} inline initial={draftModels} onSelection={chooseModel} disabled={sending || !!chat.trashAt || archivedLog} />
						{:else if panel === 'git'}
							<FusionCodexWorkspace cwd={effectiveWorkspace} revision={currentTurn?.id ?? chat.turns.at(-1)?.finishedAt ?? ''} onDraft={addCheck}/>
						{:else if panel === 'preview'}
							<FusionPreviewPane />
						{:else}
							<section class="space-y-3 pt-2">
								<h3 class="text-xs font-semibold">共享笔记</h3>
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
							<section class="mt-5 space-y-2.5 border-t border-border pt-4">
								<div class="flex items-center justify-between gap-2">
									<h3 class="text-xs font-semibold">本对话共享上下文 ({chat.sharedContext?.length ?? 0})</h3>
									<button type="button" class="inline-flex items-center gap-0.5 text-xs text-primary hover:underline"
										onclick={() => (addingContext = !addingContext)}><Plus size={12} />{addingContext ? '收起' : '添加'}</button>
								</div>
								{#if addingContext}
									<div class="space-y-2 rounded-md border border-border bg-muted/30 p-2">
										<input type="text" bind:value={contextTitle} maxlength="80" placeholder="标题（如：接口规范）" aria-label="共享上下文标题"
											class="w-full rounded border border-border bg-background px-2 py-1 text-xs" />
										<textarea bind:value={contextValue} maxlength="4000" rows="3" placeholder="约束或关键结论，所有子模型可见" aria-label="共享上下文内容"
											class="w-full rounded border border-border bg-background px-2 py-1 text-xs"></textarea>
										<div class="flex justify-end gap-2 text-xs">
											<button type="button" disabled={savingContext} onclick={() => (addingContext = false)}>取消</button>
											<button type="button" disabled={savingContext || !contextValue.trim()} class="text-primary underline"
												onclick={() => void addScopedContext()}>{savingContext ? '保存中…' : '保存'}</button>
										</div>
									</div>
								{/if}
								{#if chat.sharedContext?.length}
									<ul class="space-y-2">
										{#each chat.sharedContext as entry (entry.key)}
											<li class="rounded-md border border-border bg-muted/20 p-2 text-xs">
												<div class="flex items-start justify-between gap-2">
													<strong class="font-medium text-foreground">{entry.title}</strong>
													<button type="button" class="shrink-0 text-muted-foreground hover:text-destructive"
														aria-label={'移除共享上下文 ' + entry.title} disabled={deletingContext === entry.key}
														onclick={() => void removeScopedContext(entry.key)}><X size={13} /></button>
												</div>
												<p class="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{entry.value}</p>
											</li>
										{/each}
									</ul>
								{:else if !addingContext}
									<p class="text-xs text-muted-foreground">暂无本对话专属黑板条目。模型调用 <code>fusion_shared_context</code> 或手动添加后会显示在这里。</p>
								{/if}
							</section>
						{/if}
					</div>
				</aside>
			{/if}
		</div>
	{/if}
</section>
