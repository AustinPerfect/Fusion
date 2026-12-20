<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { ArrowUp, CircleUserRound, FolderOpen, History, ListChecks, MoreHorizontal, Plus, ShieldCheck, Square, Terminal, X } from '@lucide/svelte';
	import { renderContent } from '$lib/formatMessage';
	import { loadComposerDraft, saveComposerDraft } from '$lib/composerDrafts';
	import type { ImageAttachmentUpload } from '$lib/api';
	import { imageDataUrl } from '$lib/imageAttachments';
	import { subscribeLiveUpdates } from '$lib/liveUpdates';
	import { nativeTimeline, type ModelReport } from '$lib/native-timeline';
	import FusionActivityGroup, { readableModel } from './FusionActivityGroup.svelte';
	import FusionImagePicker from './FusionImagePicker.svelte';
	import FusionQuota from './FusionQuota.svelte';
	import ImageAttachmentPreviews from './ImageAttachmentPreviews.svelte';
	import { usageStore } from '$lib/stores/usage.svelte';
	import {
		nativeBase, nativeRequest, rpc, describeItem, historyEntries, publicText,
		type BridgeState, type NativeEvent, type NativeModel, type Pending, type Thread,
		type TimelineEntry, type Turn, type WorkContext,
	} from '$lib/codex-native';

	let { initialThreadId = '', onContextChange, onThreadChange, promptDraft, workspaceDraft, embedded = false }: {
		initialThreadId?: string; onContextChange?: (context: WorkContext) => void;
		onThreadChange?: (id: string) => void;
		promptDraft?: { value: string; id: number };
		workspaceDraft?: { path: string; id: number };
		embedded?: boolean;
	} = $props();

	type Panel = '' | 'history' | 'new' | 'account' | 'manage';
	type Page<T> = { data: T[]; nextCursor?: string | null };
	let panel = $state<Panel>('');
	let archived = $state(false), titleDraft = $state(''), threadAction = $state('');
	let threads = $state<Thread[]>([]), listCursor = $state(''), search = $state(''), listBusy = $state(false);
	let current = $state<Thread | null>(null), currentId = $state(''), cwd = $state(''), newCwd = $state('');
	let historyCursor = $state(''), historyBusy = $state(false), rows = $state<TimelineEntry[]>([]);
	let activeTurnId = $state(''), opening = $state(false), attached = $state(false), busy = $state(false);
	let model = $state(''), effort = $state(''), models = $state<NativeModel[]>([]);
	let provider = $state(''), modelsLoading = $state(false), modelListError = $state('');
	let draft = $state(''), error = $state(''), connection = $state('连接中'), body = $state<HTMLDivElement>();
	let input = $state<HTMLTextAreaElement>(), ready = $state(false);
	let pending = $state<Pending[]>([]), answering = $state(''), answers = $state<Record<string, string>>({});
	let account = $state(''), loginUrl = $state(''), loginBusy = $state(false);
	let plugins = $state<string[]>([]), skills = $state<string[]>([]), servers = $state<string[]>([]), inventoryBusy = $state(false), inventoryError = $state('');
	let epoch = 0, listEpoch = 0, inventoryEpoch = 0, lastDraftId: number | undefined;
	let source: EventSource | undefined, mounted = false, cursor = 0, booting = $state(false);
	let loadingEvents: NativeEvent[] | null = null, finishedTurns = new Set<string>();
	let lastWorkspaceId: number | undefined;
	let sendAttempt: { key: string; id: string; images: ImageAttachmentUpload[] } | undefined;
	let images = $state<ImageAttachmentUpload[]>([]);
	let readingImages = $state(false);
	let composer = $state<HTMLDivElement>();
	let requestedId = '', timer: ReturnType<typeof setTimeout> | undefined;
	const scope = (id: string) => 'fusion.codex.native.' + (id || 'new');
	const titleFor = (thread: Thread) => publicText(thread.name || thread.preview || '未命名对话').split('\n')[0];
	const folder = (path: string) => path.split('/').filter(Boolean).at(-1) || path;
	const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
	const formatDate = (value?: number) => value ? new Date(value * 1000).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) : '';
	const activeModel = $derived(models.find(m => m.model === model || m.id === model));
	const canCompose = $derived(ready && !opening && (!currentId ? !initialThreadId : attached));
	const localPending = $derived(pending.filter(p => (p.params.threadId || p.params.conversationId) === currentId));
	const currentCommand = $derived(rows.findLast(row => row.command));
	const latestText = $derived(rows.findLast(row => (row.kind === 'assistant' || row.kind === 'user') && row.body)?.body ?? '');
	const turnSteps: Record<string, string> = { pending: '待办', inProgress: '进行中', completed: '已完成' };
	let reports = $state<ModelReport[]>([]);
	let reportError = $state('');
	const timeline = $derived(nativeTimeline(rows, reports, !!historyCursor));
	const turnModels = new Map<string, string>();
	$effect(() => {
		const id = currentId;
		reports = [];
		reportError = '';
		if (!id) return;
		let stale = false, sequence = 0;
		async function refreshReports() {
			const request = ++sequence;
			try {
				const data = await nativeRequest<ModelReport[]>('/conversation-work?threadId=' + encodeURIComponent(id));
				if (stale || sequence !== request || currentId !== id) return;
				const stick = body && body.scrollHeight - body.clientHeight - body.scrollTop < 90;
				reports = data;
				reportError = '';
				if (stick) scrollToEnd();
			} catch (e) {
				if (!stale && sequence === request) reportError = '模型汇报暂时无法同步 · ' + errorText(e);
			}
		}
		void refreshReports();
		const stop = subscribeLiveUpdates(['conversations', 'tasks'], refreshReports);
		return () => { stale = true; stop(); };
	});

	$effect(() => {
		onContextChange?.({ threadId: currentId, cwd, activeTurnId, latestText,
			latestCommand: currentCommand?.command, validationContext: currentCommand ? [currentCommand.command, currentCommand.status, currentCommand.body.slice(-1800)].filter(Boolean).join('\n') : '' });
	});
	$effect(() => {
		const value = promptDraft;
		if (ready && value && value.id !== lastDraftId) {
			lastDraftId = value.id;
			untrack(() => editDraft(draft.trim() ? draft + '\n\n' + value.value : value.value));
			void tick().then(() => input?.focus());
		}
	});
	$effect(() => {
		const value = workspaceDraft;
		if (ready && value && value.id !== lastWorkspaceId) {
			lastWorkspaceId = value.id;
			untrack(() => { newCwd = value.path; panel = 'new'; });
		}
	});
	$effect(() => {
		const id = initialThreadId;
		if (ready && id && id !== requestedId) {
			requestedId = id;
			untrack(() => { if (id !== currentId) void openThread(id); });
		}
	});

	$effect(() => {
		const selectedProvider = provider;
		if (!ready) return;
		let stale = false;
		modelsLoading = true;
		models = [];
		modelListError = '';
		void rpc<Page<NativeModel>>('model/list', { limit: 100, ...(selectedProvider ? { modelProvider: selectedProvider } : {}) })
			.then((result) => { if (!stale) models = result.data; })
			.catch((caught) => { if (!stale) modelListError = errorText(caught); })
			.finally(() => { if (!stale) modelsLoading = false; });
		return () => { stale = true; };
	});

	function editDraft(value: string) {
		draft = value;
		saveComposerDraft(scope(currentId), value);
	}

	function scrollToEnd() {
		const box = body;
		void tick().then(() => { if (box && box === body) box.scrollTop = box.scrollHeight; });
	}
	function upsert(row: TimelineEntry) {
		const index = rows.findIndex(r => r.key === row.key);
		row.model ||= rows[index]?.model || turnModels.get(row.turnId);
		if (index < 0) rows.push(row);
		else rows[index] = row;
	}
	function applyEvent(event: NativeEvent) {
		const { method, params: p } = event;
		const turnId = p.turnId || p.turn?.id || '';
		const stick = !body || body.scrollHeight - body.clientHeight - body.scrollTop < 90;
		if ((method === 'item/started' || method === 'item/completed') && p.item) {
			const item = describeItem(turnId, p.item);
			if (item) upsert(item);
		} else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta' || method === 'item/commandExecution/outputDelta') {
			const type = method.includes('commandExecution') ? 'commandExecution' : method.includes('/plan/') ? 'plan' : 'agentMessage';
			const id = p.itemId || '';
			const row = rows.find(r => r.key === turnId + ':' + id) || describeItem(turnId, { id, type });
			if (row && p.delta) upsert({ ...row, body: type === 'commandExecution' ? (row.body + p.delta).slice(-48000) : row.body + p.delta });
		} else if (method === 'item/fileChange/patchUpdated' && p.itemId) {
			const row = describeItem(turnId, { id: p.itemId, type: 'fileChange', changes: p.changes, status: 'inProgress' });
			if (row) upsert(row);
		} else if (method === 'turn/plan/updated' && p.plan) {
			upsert({ key: turnId + ':steps', turnId, kind: 'plan', title: '任务进度', status: '', body: p.plan.map(s => '- ' + (turnSteps[s.status] || s.status) + ' · ' + s.step).join('\n') });
		} else if (method === 'turn/started') {
			activeTurnId = turnId;
			turnModels.set(turnId, p.turn?.model || model);
		} else if (method === 'turn/completed') {
			finishedTurns.add(turnId);
			if (turnId === activeTurnId) activeTurnId = '';
			if (p.turn?.error?.message) error = p.turn.error.message;
		} else if (method === 'error' && !p.willRetry) {
			error = typeof p.error === 'string' ? p.error : p.error?.message || '本轮执行失败';
		} else if (method === 'thread/name/updated' && current) {
			current = { ...current, name: p.threadName || p.name || current.name };
		}
		if (stick) scrollToEnd();
	}

	async function reconcile(reconnect: boolean) {
		const stream = source;
		try {
			const state = await nativeRequest<BridgeState>('/state');
			if (!mounted || stream !== source) return;
			pending = state.pending;
			if (currentId && !busy && !opening) await openThread(currentId, reconnect || !attached);
		} catch (e) { if (mounted && stream === source) error = errorText(e); }
	}
	function receive(event: NativeEvent) {
		if (event.method === 'fusion/resync') {
			cursor = event.seq;
			void reconcile(true);
			return;
		}
		if (!Number.isSafeInteger(event.seq) || event.seq <= cursor) return;
		cursor = event.seq;
		if (event.method === 'fusion/connection') {
			if (event.params.status === 'error') {
				connection = '原生服务已断开'; attached = false; pending = []; answers = {}; activeTurnId = '';
				error = typeof event.params.error === 'string' ? event.params.error : '原生服务已断开，请重新连接后检查本轮状态。';
			} else if (event.params.status === 'ready') connection = '已连接';
		} else if (event.method === 'serverRequest/resolved') {
			dropRequest(String(event.params.requestId));
		} else if (event.requestId != null) {
			const request = { id: String(event.requestId), method: event.method, params: event.params };
			pending = [...pending.filter(r => r.id !== request.id), request];
		}
		if (event.method === 'account/login/completed' || event.method === 'account/updated') {
			loginUrl = '';
			if (event.params.success === false) error = String(event.params.error || '登录失败');
			void loadAccount();
		}
		if (event.params.threadId === currentId && currentId) {
			if (loadingEvents) loadingEvents.push(event);
			else applyEvent(event);
		}
	}
	async function loadAccount() {
		try {
			const result = await rpc<{ account: { type: string; email?: string; planType?: string } | null; requiresOpenaiAuth?: boolean }>('account/read', {});
			const a = result.account;
			account = a ? a.type === 'chatgpt' ? ['ChatGPT', a.planType, a.email].filter(Boolean).join(' · ') : a.type : result.requiresOpenaiAuth ? '未登录' : '使用当前提供方';
		} catch (e) { account = '账户信息暂不可用 · ' + errorText(e); }
	}
	async function refreshList(more = false) {
		const token = ++listEpoch;
		listBusy = true;
		try {
			const page = await rpc<Page<Thread>>('thread/list', {
				limit: 40, modelProviders: [], archived, sortKey: 'updated_at', ...(search.trim() ? { searchTerm: search.trim() } : {}),
				...(more && listCursor ? { cursor: listCursor } : {}),
			});
			if (token !== listEpoch) return;
			threads = more ? [...new Map([...threads, ...page.data].map(t => [t.id, t])).values()] : page.data;
			listCursor = page.nextCursor || '';
		} catch (e) { if (token === listEpoch) error = errorText(e); }
		finally { if (token === listEpoch) listBusy = false; }
	}
	function searchList(value: string) {
		search = value;
		clearTimeout(timer);
		++listEpoch;
		timer = setTimeout(() => void refreshList(), 220);
	}
	async function startBridge() {
		if (booting) return;
		booting = true; error = ''; connection = '连接中';
		source?.close();
		try {
			const state = await nativeRequest<BridgeState>('/state');
			if (!mounted) return;
			cursor = state.cursor; pending = state.pending; answers = {};
			const stream = new EventSource(nativeBase + '/events?after=' + cursor);
			source = stream;
			let needsSync = false;
			stream.onopen = () => {
				connection = '已连接';
				if (needsSync) {
					needsSync = false;
					void reconcile(true);
				}
			};
			stream.onerror = () => { connection = '正在重连'; needsSync = true; };
			stream.addEventListener('codex', e => {
				try { receive(JSON.parse((e as MessageEvent).data)); } catch { error = '活动格式异常，请刷新连接。'; }
			});
			await Promise.allSettled([
				refreshList(), loadAccount(),
			]);
			if (state.error && state.status === 'error' && !threads.length) error ||= state.error;
			ready = true;
		} catch (e) { error = errorText(e); connection = '连接失败'; }
		finally { booting = false; }
	}

	function chooseThread(id: string, path: string) {
		images = [];
		turnModels.clear();
		currentId = id; cwd = path; current = null; activeTurnId = ''; attached = false;
		rows = []; historyCursor = ''; model = ''; effort = ''; error = ''; panel = ''; answers = {};
		finishedTurns = new Set(); draft = loadComposerDraft(scope(id));
	}
	async function loadTurns(id: string, after?: string) {
		return rpc<Page<Turn>>('thread/turns/list', { threadId: id, sortDirection: 'desc', itemsView: 'full', limit: 12, ...(after ? { cursor: after } : {}) });
	}
	async function openThread(id: string, resume = true) {
		const token = ++epoch;
		const oldAttached = currentId === id && attached;
		const known = threads.find(t => t.id === id);
		chooseThread(id, known?.cwd || '');
		current = known || null;
		opening = true; historyBusy = false; loadingEvents = [];
		try {
			const { thread } = await rpc<{ thread: Thread }>('thread/read', { threadId: id });
			if (epoch !== token) return;
			current = thread; cwd = thread.cwd; provider = thread.modelProvider || ''; model = thread.model || ''; effort = thread.reasoningEffort || '';
			requestedId = id;
			onThreadChange?.(id);
			const page = await loadTurns(id);
			if (epoch !== token) return;
			const turns = [...page.data].reverse();
			rows = historyEntries(turns);
			historyCursor = page.nextCursor || '';
			activeTurnId = turns.findLast(t => t.status === 'inProgress')?.id || '';
			if (resume) {
				const data = await rpc<{ thread: Thread; model: string; reasoningEffort?: string }>('thread/resume', { threadId: id, excludeTurns: true });
				if (epoch !== token) return;
				if (data.thread.id !== id) throw new Error('Codex 返回了不同的对话 ID，无法继续原对话。');
				attached = true; model = data.model || model; effort = data.reasoningEffort || effort;
			} else attached = oldAttached;
		} catch (e) { if (epoch === token) error = errorText(e); }
		finally {
			if (epoch === token) {
				for (const e of loadingEvents || []) applyEvent(e);
				loadingEvents = null; opening = false; scrollToEnd();
			}
		}
	}
	async function olderTurns() {
		const token = epoch;
		if (!currentId || !historyCursor || historyBusy) return;
		const box = body, height = box?.scrollHeight ?? 0;
		historyBusy = true;
		try {
			const p = await loadTurns(currentId, historyCursor);
			if (epoch !== token) return;
			const keys = new Set(rows.map(row => row.key));
			rows = [...historyEntries([...p.data].reverse()).filter(row => !keys.has(row.key)), ...rows];
			historyCursor = p.nextCursor || '';
			await tick();
			if (box && box === body) box.scrollTop += box.scrollHeight - height;
		} catch (e) { if (epoch === token) error = errorText(e); }
		finally { if (epoch === token) historyBusy = false; }
	}
	function newThread() {
		++epoch; loadingEvents = null; opening = false; historyBusy = false;
		requestedId = '';
		provider = '';
		chooseThread('', newCwd.trim()); onThreadChange?.(''); input?.focus();
	}
	async function send() {
		const text = draft.trim(), original = draft, fromId = currentId, token = epoch;
		const selectedImages = images;
		if ((!text && !selectedImages.length) || readingImages || !canCompose || busy || threadAction) return;
		busy = true; error = '';
		try {
			let id = fromId;
			if (!id) {
				const result = await rpc<{thread: Thread; model: string; reasoningEffort?: string}>('thread/start', { ...(cwd ? { cwd } : {}), ...(model ? { model } : {}) });
				if (epoch !== token) return;
				id = result.thread.id; currentId = id; current = result.thread; cwd = result.thread.cwd;
				attached = true; provider = result.thread.modelProvider || ''; model ||= result.model; effort ||= result.reasoningEffort || '';
				saveComposerDraft(scope(id), draft); saveComposerDraft(scope(''), '');
				if (!archived) threads = [result.thread, ...threads.filter(t => t.id !== id)];
				requestedId = id;
				onThreadChange?.(id);
			}
			const message = text ? [{ type: 'text', text, text_elements: [] }] : [];
			const turn = activeTurnId;
			const attemptKey = JSON.stringify([id, turn, text]);
			if (sendAttempt?.key !== attemptKey || sendAttempt.images !== selectedImages) {
				sendAttempt = { key: attemptKey, id: crypto.randomUUID(), images: selectedImages };
			}
			const clientUserMessageId = sendAttempt.id;
			if (turn) {
				await rpc('turn/steer', { threadId: id, expectedTurnId: turn, input: message, clientUserMessageId }, selectedImages);
			} else {
				const res = await rpc<{turn: Turn}>('turn/start', { threadId: id, input: message, clientUserMessageId, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }, selectedImages);
				if (epoch === token && !finishedTurns.has(res.turn.id) && res.turn.status === 'inProgress') activeTurnId = res.turn.id;
				if (epoch === token) for (const entry of historyEntries([res.turn])) if (!rows.some(r => r.key === entry.key)) upsert(entry);
			}
			sendAttempt = undefined;
			if (epoch === token && original === draft) editDraft('');
			if (epoch === token && images === selectedImages) images = [];
			scrollToEnd();
		} catch (e) { if (epoch === token) error = errorText(e); }
		finally { busy = false; }
	}
	async function interrupt() {
		if (!activeTurnId || busy) return;
		busy = true; error = '';
		try { await rpc('turn/interrupt', { threadId: currentId, turnId: activeTurnId }); }
		catch (e) { error = errorText(e); }
		finally { busy = false; }
	}
	async function showAccount() {
		panel = panel === 'account' ? '' : 'account';
		if (panel !== 'account') return;
		const token = ++inventoryEpoch;
		inventoryBusy = true; inventoryError = ''; skills = []; servers = []; plugins = [];
		const [skillResult, mcpResult, pluginResult] = await Promise.allSettled([
			rpc<{data: {skills: {name: string; enabled: boolean}[]}[]}>('skills/list', cwd ? { cwds: [cwd] } : {}).then(r => [...new Set(r.data.flatMap(d => d.skills.filter(s => s.enabled).map(s => s.name)))]),
			rpc<Page<{name: string; tools: Record<string, unknown>}>>('mcpServerStatus/list', { limit: 100 }).then(r => r.data.map(s => s.name + ' · ' + Object.keys(s.tools || {}).length + ' 个工具')),
			rpc<{ marketplaces: { plugins: { name: string; enabled: boolean; interface?: { displayName?: string } }[] }[] }>('plugin/installed', cwd ? { cwds: [cwd] } : {}).then(r => [...new Set(r.marketplaces.flatMap(m => m.plugins.map(p => (p.interface?.displayName || p.name) + (p.enabled ? '' : '（已停用）'))))]),
		]);
		if (token !== inventoryEpoch) return;
		if (skillResult.status === 'fulfilled') skills = skillResult.value;
		if (mcpResult.status === 'fulfilled') servers = mcpResult.value;
		if (pluginResult.status === 'fulfilled') plugins = pluginResult.value;
		inventoryError = [skillResult, mcpResult, pluginResult].flatMap(r => r.status === 'rejected' ? [errorText(r.reason)] : []).join(' · ');
		inventoryBusy = false;
	}
	async function login() {
		loginBusy = true; error = ''; loginUrl = '';
		try {
			const data = await rpc<{authUrl?: string}>('account/login/start', { type: 'chatgpt' });
			if (!data.authUrl || new URL(data.authUrl).protocol !== 'https:') throw new Error('未收到有效的登录链接');
			loginUrl = data.authUrl;
		} catch (e) { error = errorText(e); }
		finally { loginBusy = false; }
	}
	function dropRequest(id: string) {
		pending = pending.filter(r => String(r.id) !== id);
		answers = Object.fromEntries(Object.entries(answers).filter(([k]) => !k.startsWith(id + ':')));
	}
	async function respond(p: Pending, result: unknown) {
		if (answering) return;
		answering = p.id; error = '';
		try { await nativeRequest('/respond', { id: p.id, result }); dropRequest(String(p.id)); }
		catch (e) { error = errorText(e); }
		finally { answering = ''; }
	}
	function submitAnswers(p: Pending) {
		const values = Object.fromEntries((p.params.questions || []).map(q => [q.id, { answers: [answers[p.id + ':' + q.id]?.trim() || ''] }]));
		if (Object.values(values).some(v => !v.answers[0])) return;
		void respond(p, { answers: values });
	}
	function changeModel(value: string) {
		model = value;
		const option = models.find(m => m.model === value || m.id === value);
		if (!option?.supportedReasoningEfforts.some(e => e.reasoningEffort === effort)) effort = option?.defaultReasoningEffort ?? '';
	}
	async function manageThread(action: 'rename' | 'fork' | 'archive' | 'restore', id = currentId) {
		if (!id || !ready || opening || busy || threadAction || (id === currentId && activeTurnId)) return;
		const name = titleDraft.trim();
		if (action === 'rename' && !name) return;
		threadAction = action;
		error = '';
		try {
			switch (action) {
				case 'rename':
					await rpc('thread/name/set', { threadId: id, name });
					if (current?.id === id) current = { ...current, name };
					panel = '';
					break;
				case 'fork': {
					const { thread } = await rpc<{ thread: Thread }>('thread/fork', { threadId: id, excludeTurns: true });
					if (!thread.id || thread.id === id) throw new Error('未能建立分支对话。');
					archived = false;
					await openThread(thread.id);
					break;
				}
				case 'archive':
					await rpc('thread/archive', { threadId: id });
					if (currentId === id) { newCwd = cwd; newThread(); }
					panel = 'history';
					archived = true;
					break;
				case 'restore':
					await rpc('thread/unarchive', { threadId: id });
					break;
			}
			await refreshList();
		} catch (caught) { error = errorText(caught); }
		finally { threadAction = ''; }
	}
	onMount(() => {
		mounted = true; draft = loadComposerDraft(scope('')); void startBridge();
		return () => { mounted = false; ++epoch; clearTimeout(timer); source?.close(); };
	});
</script>

<section class="workbench" aria-label="原生 Codex 对话">
	<header class="bar" class:embedded>
		<div class="thread-heading"><span class="connection" class:online={connection === '已连接'} title={connection}></span>
			<div>{#if !embedded}<strong>{current ? titleFor(current) : currentId ? '正在打开对话' : '新的 Codex 对话'}</strong>{/if}
				<small title={cwd}>{cwd ? folder(cwd) + ' · ' : ''}{activeTurnId ? 'Codex 正在工作' : connection}</small></div>
		</div>
		<nav aria-label="对话操作">
			{#if !embedded}
			<button title="对话历史" aria-label="对话历史" class:chosen={panel === 'history'} disabled={busy} onclick={() => { panel = panel === 'history' ? '' : 'history'; if (panel === 'history') void refreshList(); }}><History size={16}/><span>历史</span></button>
			<button title="新建对话" aria-label="新建对话" disabled={busy} class:chosen={panel === 'new'} onclick={() => { newCwd = cwd; panel = panel === 'new' ? '' : 'new'; }}><Plus size={16}/><span>新建</span></button>
			{#if currentId}<button type="button" title="管理对话" aria-label="管理对话" class:chosen={panel === 'manage'} disabled={!current || opening || busy || !!threadAction} onclick={() => {
				titleDraft = current ? titleFor(current) : '';
				panel = panel === 'manage' ? '' : 'manage';
			}}><MoreHorizontal size={17}/></button>{/if}
			{/if}
			<button title="账户与工具" aria-label="账户与工具" class:chosen={panel === 'account'} onclick={showAccount}><CircleUserRound size={17}/></button>
		</nav>
	</header>

	{#if panel}
		<div class="drawer">
			<div class="panel-title"><strong>{panel === 'history' ? 'Codex 对话历史' : panel === 'new' ? '新建项目对话' : panel === 'manage' ? '管理对话' : '账户与工具'}</strong><button aria-label="关闭面板" onclick={() => panel = ''}><X size={15}/></button></div>
			{#if panel === 'history'}
				<input class="field" type="search" value={search} placeholder="搜索 Codex 对话" aria-label="搜索 Codex 对话" oninput={e => searchList(e.currentTarget.value)}/>
				<div class="options history-filter">
					<button type="button" class:chosen={!archived} aria-pressed={!archived} disabled={!!threadAction} onclick={() => { archived = false; void refreshList(); }}>当前对话</button>
					<button type="button" class:chosen={archived} aria-pressed={archived} disabled={!!threadAction} onclick={() => { archived = true; void refreshList(); }}>已归档</button>
				</div>
				<div class="thread-list">
					{#each threads as t (t.id)}
						{#if archived}
							<div class="archived-row"><span><strong>{titleFor(t)}</strong><small>{folder(t.cwd)}</small></span>
								<button type="button" disabled={busy || listBusy || !!threadAction} onclick={() => manageThread('restore', t.id)}>恢复</button>
							</div>
						{:else}
							<button class:selected={currentId === t.id} disabled={busy || listBusy || !!threadAction} onclick={() => openThread(t.id)}>
								<span><strong>{titleFor(t)}</strong><small>{folder(t.cwd)}</small></span><time>{formatDate(t.updatedAt)}</time>
							</button>
						{/if}
					{:else}<p>{listBusy ? '正在读取对话…' : '没有找到对话'}</p>{/each}
				</div>
				{#if listCursor}<button class="text-action" disabled={listBusy} onclick={() => refreshList(true)}>加载更多对话</button>{/if}
			{:else if panel === 'new'}
				<form onsubmit={e => { e.preventDefault(); newThread(); }}>
					<label for="native-project-dir">工作目录</label>
					<input id="native-project-dir" class="field" placeholder="项目的绝对路径，可留空使用默认目录" bind:value={newCwd} pattern="(/.*)?" />
					<button class="primary" type="submit">打开新对话</button>
				</form>
			{:else if panel === 'manage'}
				<form onsubmit={(event) => { event.preventDefault(); void manageThread('rename'); }}>
					<label for="native-thread-title">对话名称</label>
					<input id="native-thread-title" class="field" bind:value={titleDraft} maxlength="120" />
					<button type="submit" class="primary" disabled={!titleDraft.trim() || !!threadAction || !!activeTurnId}>保存名称</button>
				</form>
				<div class="options history-filter">
					<button type="button" disabled={!!threadAction || !!activeTurnId} onclick={() => manageThread('fork')}>复制上下文到分支对话</button>
					<button type="button" disabled={!!threadAction || !!activeTurnId} onclick={() => manageThread('archive')}>归档对话</button>
				</div>
			{:else}
				<div class="account-line"><span>{account || '正在读取账户…'}</span><button class="text-action" disabled={loginBusy} onclick={login}>{loginBusy ? '正在获取链接…' : '登录 ChatGPT'}</button></div>
				{#if loginUrl}<a class="text-action" href={loginUrl} target="_blank" rel="noopener noreferrer">在浏览器中完成登录 ↗</a>{/if}
				{#if inventoryBusy}<p>正在读取工具…</p>{/if}
				{#if inventoryError}<p role="status">{inventoryError}</p>{/if}
				<details><summary>已安装插件 · {plugins.length}</summary><ul>{#each plugins as p}<li>{p}</li>{:else}<li>暂无已读取的插件</li>{/each}</ul></details>
				<details><summary>已启用技能 · {skills.length}</summary><ul>{#each skills as s}<li>{s}</li>{:else}<li>暂无已读取的技能</li>{/each}</ul></details>
				<details><summary>MCP 服务 · {servers.length}</summary><ul>{#each servers as s}<li>{s}</li>{:else}<li>暂无已读取的服务</li>{/each}</ul></details>
			{/if}
		</div>
	{/if}

	{#if error}
		<div class="notice" role="alert"><span>{error}</span>
			{#if currentId && !attached && !opening}<button class="text-action" onclick={() => openThread(currentId)}>重试原对话</button>
			{:else if !ready}<button class="text-action" onclick={startBridge} disabled={booting}>重新连接</button>{/if}
			<button aria-label="关闭提示" onclick={() => error = ''}><X size={14}/></button></div>
	{/if}

	<div class="transcript" bind:this={body}>
		<div class="reading">
			{#if historyCursor}<button class="older" disabled={historyBusy} onclick={olderTurns}>{historyBusy ? '正在读取…' : '显示更早的对话'}</button>{/if}
			{#if !rows.length && !currentId}
				<div class="welcome"><span class="mark"><Terminal size={22}/></span><h2>从哪项工作开始？</h2>
					{#if threads.length && !archived}
						<h3>最近对话</h3>
						<div class="recent">{#each threads.slice(0,3) as t (t.id)}
							<button disabled={busy} onclick={() => openThread(t.id)}><div><strong>{titleFor(t)}</strong><small>{folder(t.cwd)}</small></div><span>↗</span></button>
						{/each}</div>
					{/if}
				</div>
			{:else if !rows.length && opening}<p class="empty">正在读取原对话…</p>
			{:else if !rows.length}<p class="empty">此对话暂无消息</p>{/if}
			{#if reportError}<p role="status" class="empty">{reportError}</p>{/if}
			{#each timeline as row (row.key)}
				{@const author = readableModel(row.model || 'Codex')}
				{#if row.kind === 'user'}
					<div class="user-message">
						{row.body}
						<ImageAttachmentPreviews fusion message attachments={(row.images ?? []).map((image, index) => ({
							id: image.id + ':' + index, name: image.name, mimeType: image.mime_type, size: image.size_bytes, src: image.url,
						}))} />
						{#if row.unavailableImages}<small>原始资料中还有 {row.unavailableImages} 项附件无法预览</small>{/if}
					</div>
				{:else if row.kind === 'assistant'}
					{#if row.report?.sync}
						{@const event = row.report.sync}
						<FusionActivityGroup model={author} headlineText={row.body} activities={[{ id: row.key, note: row.body, detail: event.detail, paths: event.files, plugin: event.plugin,
							categories: [event.plugin ? 'plugin' : event.files?.length ? 'file_write' : 'tool'] }]}/>
					{:else}
						{#if row.report?.run}
							{@const run = row.report.run}
							<FusionActivityGroup model={author} task={run.title} activities={run.activities} proxy={run.proxyActivities} files={run.files} live={row.report.live}/>
						{/if}
						{#if publicText(row.body)}
							<article class="assistant" aria-label={author}>
									{#if row.report?.live || !(row.report?.run?.activities?.length || row.report?.run?.proxyActivities?.length || row.report?.run?.files?.length)}
										<strong>{author}{row.report?.live ? ' · 执行中' : ''}</strong>
									{/if}
								<div class="prose">{@html renderContent(publicText(row.body), { openLinksInNewWindow: true, omitImages: true })}</div>
							</article>
						{/if}
					{/if}
				{:else if row.kind === 'plan'}
					<div class="plan"><strong><ListChecks size={15}/>{author} · {row.title}</strong><div class="prose">{@html renderContent(publicText(row.body), {openLinksInNewWindow: true, omitImages: true})}</div></div>
				{:else}
					<FusionActivityGroup model={author} activities={row.actions} live={row.turnId === activeTurnId}/>
				{/if}
			{/each}
		</div>
	</div>

	<div class="foot">
		{#each localPending as p (p.id)}
			<div class="approval">
				<strong><ShieldCheck size={16}/>{p.method === 'item/tool/requestUserInput' ? 'Codex 需要你的补充' : 'Codex 等待你的确认'}</strong>
				{#if p.method === 'item/tool/requestUserInput'}
					<form onsubmit={e => { e.preventDefault(); submitAnswers(p); }}>
						{#each p.params.questions || [] as q (q.id)}
							<label for={'answer-' + p.id + '-' + q.id}>{q.question}</label>
							{#if q.options?.length && !q.isSecret}
								<div class="options">{#each q.options as option}
									<button type="button" class:chosen={answers[p.id + ':' + q.id] === option.label} title={option.description} onclick={() => answers[p.id + ':' + q.id] = option.label}>{option.label}</button>
								{/each}</div>
							{/if}
							{#if q.isOther || q.isSecret || !q.options?.length}<input id={'answer-' + p.id + '-' + q.id} class="field" type={q.isSecret ? 'password' : 'text'} autocomplete="off" value={answers[p.id + ':' + q.id] || ''} oninput={e => answers[p.id + ':' + q.id] = e.currentTarget.value}/>
							{/if}
						{/each}
						<button class="primary" disabled={!!answering || !(p.params.questions?.length && p.params.questions.every(q => answers[p.id + ':' + q.id]?.trim()))}>提交回答</button>
					</form>
				{:else if ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(p.method)}
					<p>{p.params.reason || (p.method.includes('commandExecution') ? '允许执行这条命令？' : p.method.includes('fileChange') ? '允许这次文件修改？' : '允许本轮使用以下权限？')}</p>
					{#if p.params.command}<pre>{p.params.command}</pre>{/if}
					{#if p.params.cwd || p.params.grantRoot}<small>{p.params.cwd || p.params.grantRoot}</small>{/if}
					{#if p.params.networkApprovalContext}<pre>{p.params.networkApprovalContext.protocol} · {p.params.networkApprovalContext.host}</pre>{/if}
					{#if p.params.permissions}<pre>{JSON.stringify(p.params.permissions, null, 2)}</pre>{/if}
					{#if p.method.includes('fileChange')}
						{@const changed = rows.find(r => r.key === p.params.turnId + ':' + p.params.itemId)}
						{#if changed?.body}<pre>{changed.body}</pre>{/if}
					{/if}
					<div class="options">
						<button disabled={!!answering} onclick={() => respond(p, p.method.includes('permissions') ? {permissions: {}, scope: 'turn'} : {decision: 'decline'})}>拒绝</button>
						<button class="primary" disabled={!!answering} onclick={() => respond(p, p.method.includes('permissions') ? {permissions: p.params.permissions, scope: 'turn'} : {decision: 'accept'})}>{p.method.includes('permissions') ? '本轮允许' : '仅允许这次'}</button>
					</div>
				{:else if p.method === 'mcpServer/elicitation/request'}
					<p>{p.params.serverName} · {p.params.message || '工具请求补充信息'}</p>
					<button class="text-action" disabled={!!answering} onclick={() => respond(p, {action: 'decline'})}>拒绝此请求</button>
				{:else if p.method === 'execCommandApproval' || p.method === 'applyPatchApproval'}
					<p>{p.params.reason || 'Codex 请求本次操作许可'}</p>
					{#if p.params.command}<pre>{Array.isArray(p.params.command) ? p.params.command.join(' ') : p.params.command}</pre>{/if}
					{#if p.params.fileChanges}<pre>{Object.keys(p.params.fileChanges).join('\n')}</pre>{/if}
					{#if p.params.cwd || p.params.grantRoot}<small>{p.params.cwd || p.params.grantRoot}</small>{/if}
					<div class="options"><button disabled={!!answering} onclick={() => respond(p, {decision: 'abort'})}>拒绝</button><button class="primary" disabled={!!answering} onclick={() => respond(p, {decision: 'approved'})}>仅允许这次</button></div>
				{:else}
					<p>此请求需要在原生客户端处理（{p.method}）。可停止本轮。</p>
				{/if}
			</div>
		{/each}
		<div class="composer" bind:this={composer}>
			<ImageAttachmentPreviews fusion attachments={images.map((image) => ({ name: image.name, src: imageDataUrl(image), mimeType: image.mime_type }))}
				onremove={busy ? undefined : (index) => { images = images.filter((_, i) => i !== index); }} />
			<textarea rows="2" aria-label="给 Codex 发消息" placeholder={activeTurnId ? '补充要求，调整本轮方向…' : '给 Codex 布置任务…'} bind:this={input} value={draft}
				oninput={e => editDraft(e.currentTarget.value)}
				onkeydown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void send(); } }}></textarea>
			<div class="composer-bar">
				<div class="picks">
					<FusionImagePicker target={composer} bind:images bind:busy={readingImages} disabled={busy || !canCompose}
						onerror={(message) => { error = message; }} />
					<label><span class="sr-only">Codex 模型</span><select aria-label="Codex 模型" title={modelListError || provider || undefined} value={model} disabled={opening || busy || !!activeTurnId || modelsLoading} onchange={e => changeModel(e.currentTarget.value)}>
						<option value="">默认模型</option>{#if model && !activeModel}<option value={model}>{model}</option>{/if}
						{#each models as m}<option value={m.model || m.id}>{m.displayName || m.model || m.id}</option>{/each}
					</select></label>
					<label><span class="sr-only">推理强度</span><select aria-label="推理强度" value={effort} disabled={opening || busy || !!activeTurnId} onchange={e => effort = e.currentTarget.value}>
						<option value="">默认推理</option>
						{#if effort && !activeModel?.supportedReasoningEfforts.some(s => s.reasoningEffort === effort)}<option value={effort}>{effort}</option>{/if}
						{#each activeModel?.supportedReasoningEfforts || [] as level}<option value={level.reasoningEffort}>{level.reasoningEffort}</option>{/each}
					</select></label>
				</div>
				<div class="send-controls">
					{#if activeTurnId}<button class="stop" aria-label="停止本轮" title="停止本轮" onclick={interrupt} disabled={busy}><Square size={13}/></button>{/if}
					<button class="send" aria-label={activeTurnId ? '补充本轮' : '发送消息'} title={activeTurnId ? '补充本轮' : '发送消息'} disabled={(!draft.trim() && !images.length) || readingImages || !canCompose || busy || !!threadAction} onclick={send}><ArrowUp size={18}/></button>
				</div>
			</div>
		</div>
		<div class="footnote">
			<span><FolderOpen size={12}/>{cwd ? folder(cwd) : '默认工作目录'}</span>
			<FusionQuota lead="codex-worker" showSwitch={false} />
			{#if usageStore.routing?.may_spend_credits}<span>可能消耗积分</span>{:else if activeTurnId}<span>本轮进行中</span>{:else if draft.trim()}<span>草稿已保留</span>{/if}
		</div>
	</div>
</section>

<style>
	.workbench { --line: var(--fusion-hairline, hsl(var(--border))); --brand: var(--fusion-brand,#147b75); --soft: hsl(var(--muted)); --muted: hsl(var(--muted-foreground)); --paper: var(--fusion-chat-paper,hsl(var(--background))); display:flex; flex-direction:column; position:relative; height:100%; min-height:0; min-width:0; color:hsl(var(--foreground)); background:var(--paper); container-type:inline-size; }
	button, select, input, textarea { font:inherit; }
	button { cursor:pointer; }
	button:disabled, select:disabled { opacity:.5; cursor:default; }
	button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible, summary:focus-visible { outline:2px solid var(--brand); outline-offset:2px; }
	.bar { display:flex; justify-content:space-between; align-items:center; gap:8px; min-height:58px; padding:8px clamp(12px,3%,28px); border-bottom:1px solid var(--line); }
	.bar.embedded { min-height:36px;padding-block:2px;border-bottom:none; }
	.reading > :global(.activity-group + .assistant) { margin-top:-14px; }
	.composer textarea { resize:none; }
	.thread-heading,.bar nav,.bar button,.panel-title,.account-line,.options,.composer-bar,.picks,.send-controls,.footnote,.footnote span,.approval>strong,.plan>strong { display:flex; align-items:center; gap:8px; }
	.thread-heading,.thread-heading>div { min-width:0; }
	.thread-heading strong,.thread-list strong,.recent strong { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
	.thread-heading strong { font-size:14px; font-weight:650; }.thread-heading small,.recent small,.thread-list small,.thread-list time,.footnote,.drawer p,.empty { color:var(--muted); font-size:12px; }
	.connection { width:7px;height:7px;flex:none;border-radius:50%;background:var(--muted); }.connection.online {background:var(--brand);}
	nav { flex:none; }.bar button,.panel-title button,.notice button,.stop { border:0;background:transparent;border-radius:7px;padding:6px;color:var(--muted);font-size:12px; }
	button.chosen,.bar button:hover,.panel-title button:hover,.recent button:hover,.thread-list button:hover,.thread-list button.selected,.options button.chosen { background:var(--soft);color:hsl(var(--foreground)); }
	.drawer { position:absolute;z-index:4;top:54px;right:12px;width:min(430px,calc(100% - 24px));border:1px solid var(--line);border-radius:12px;background:var(--paper);padding:14px;box-shadow:0 10px 35px #0002;max-height:calc(100% - 70px);overflow:auto; }
	.panel-title,.account-line,.composer-bar,.footnote { justify-content:space-between; }.panel-title { margin-bottom:12px;font-size:14px; }
	.field,.options button,.primary {border:1px solid var(--line);border-radius:7px;background:var(--paper);color:inherit;padding:7px 10px;font-size:13px;}
	.field {width:100%;min-width:0;}.drawer form,.approval form { display:grid;gap:8px; }.drawer label,.approval label {font-size:13px;}
	.primary,.options .primary {background:var(--brand);color:white;border-color:var(--brand);justify-self:start;}
	.account-line,.drawer details {font-size:13px;margin:10px 0;}.drawer summary {cursor:pointer;}.drawer ul {padding-left:18px;max-height:180px;overflow:auto;line-height:1.65;}
	.text-action,.older {color:var(--brand);font-size:12px;border:0;background:transparent;padding:5px;}.notice {display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--line);padding:8px 15px;background:var(--soft);font-size:13px;overflow-wrap:anywhere;}.notice span {flex:1;}
	.transcript { flex:1;min-height:0;overflow:auto;overscroll-behavior:contain; }.reading,.foot { width:min(100%,810px);margin:0 auto;padding:18px clamp(12px,4%,36px); }.reading {display:flex;flex-direction:column;gap:18px;min-width:0;}.reading>* {min-width:0;}.empty,.older {align-self:center;}.welcome {padding:clamp(20px,7vh,75px) 0 12px;}.mark {display:inline-flex;color:var(--brand);}
	.welcome h2 {font-size:clamp(21px,3.8cqw,30px);font-weight:620;letter-spacing:-.035em;margin:8px 0 24px;}.welcome h3 {font-size:12px;color:var(--muted);margin-bottom:8px;font-weight:550;}
	.recent,.thread-list {display:grid;gap:2px;}.thread-list {margin:7px 0;}.recent button,.thread-list button { width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;border:0;border-radius:7px;padding:8px;background:transparent;color:inherit;}.recent button {border-bottom:1px solid var(--line);border-radius:0;}.recent button>div,.thread-list button>span {min-width:0;}.recent strong,.thread-list strong {font-size:13px;font-weight:500;}.recent button>span {color:var(--muted);}
	.history-filter {margin:10px 0 4px;}.archived-row {display:flex;align-items:center;justify-content:space-between;padding:6px 8px;gap:8px;}.archived-row>span {min-width:0;}.archived-row button {width:auto;white-space:nowrap;}
	.user-message {align-self:flex-end;max-width:88%;padding:10px 15px;border-radius:16px;background:var(--soft);white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.65;}
	.assistant>strong,.plan>strong {font-size:12px;font-weight:650;color:var(--muted);}.prose {font-size:15px;line-height:1.7;overflow-wrap:anywhere;margin-top:4px;}
	.prose :global(pre),.approval pre {overflow:auto;max-height:340px;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--soft);padding:10px;border-radius:7px;font:12px/1.55 ui-monospace,monospace;}
	.prose :global(ul),.prose :global(ol) {padding-inline-start:1.5em;}.prose :global(ul){list-style:disc;}.prose :global(ol){list-style:decimal;}.prose :global(p + p),.prose :global(pre){margin:8px 0;}.prose :global(a){text-decoration:underline;}.prose :global(h1),.prose :global(h2),.prose :global(h3){font-weight:650;margin:14px 0 4px;}
	.plan,.approval {border:1px solid var(--line);border-radius:10px;padding:12px 14px;}
	.foot {flex:none;padding-top:6px;padding-bottom:8px;max-height:55%;overflow:auto;}
	.approval {margin-bottom:8px;border-color:color-mix(in srgb,var(--brand) 50%,var(--line));display:grid;gap:7px;font-size:13px;}
	.approval pre {max-height:120px;}.options {flex-wrap:wrap;}.composer {border:1px solid var(--line);background:var(--fusion-chat-field,var(--paper));border-radius:22px;padding:14px 16px 11px;box-shadow:0 4px 18px #00000009;}.composer:focus-within {border-color:color-mix(in srgb,var(--brand) 55%,var(--line));}
	.composer textarea {outline:none;min-height:50px;max-height:20vh;width:100%;background:transparent;color:inherit;font-size:14px;line-height:1.5;}.composer textarea:focus-visible {outline:none;}
	.picks {min-width:0;gap:5px;}.picks label {min-width:0;}.picks select {max-width:160px;min-width:0;width:100%;background:transparent;border:0;border-radius:6px;padding:4px;color:var(--muted);font-size:12px;}
	.send,.stop {display:grid;place-items:center;width:30px;height:30px;border-radius:50%;}.send {background:hsl(var(--foreground));color:var(--paper);}.send:disabled {background:var(--soft);color:var(--muted);opacity:1;}.stop {border:1px solid var(--line);}.footnote {margin:5px 3px 0;font-size:11px;}
	@container(max-width:480px){.bar nav{gap:2px;}.bar nav span{display:none;}.reading,.foot{padding-inline:12px;}.picks select{max-width:115px;}.welcome{padding-top:20px;}}
</style>
