<script lang="ts">
	import { onMount } from 'svelte';
	import { Cpu, History, RefreshCw, Square } from '@lucide/svelte';
	import { renderContent } from '$lib/formatMessage';
	import { loadComposerDraft, saveComposerDraft } from '$lib/composerDrafts';

	let { conversationId = '', cwd = '' }: { conversationId?: string; cwd?: string } = $props();
	type Runner = { id: string; name: string; version: string; command: string[]; installed: boolean; variable: string; connectedAt?: string; respondedAt?: string };
	type Control = { id: string; name: string; current: string; options: { name: string; value: string }[] };
	type Approval = { id: string; title: string; options: { id: string; name: string }[] };
	type Turn = { id: string; prompt: string; output: string; truncated?: boolean; status: string; error?: string; stopReason?: string; activities: {id: string; title: string; status: string; files?: string[]}[] };
	type Session = { id: string; title: string; cwd: string; runner: string; status: string; connected: boolean; resumable: boolean; updatedAt: string };
	type Detail = Session & { controls: Control[]; turns: Turn[]; approvals: Approval[] };

	const base = '/api/fusion/xpressclaw/';
	const statuses: Record<string,string> = { running: '运行中', cancelling: '正在停止', cancelled: '已停止', completed: '完成', failed: '失败', interrupted: '已中断', pending: '待执行', in_progress: '进行中' };
	let runners = $state<Runner[]>([]), sessions = $state<Session[]>([]), source = $state('');
	let runner = $state('claude'), directory = $state(''), selectedId = $state('');
	let session = $state<Detail | null>(null), prompt = $state(''), error = $state(''), busy = $state(false);
	let selected = $derived(runners.find((r) => r.id === runner));
	let working = $derived(session?.status === 'running' || session?.status === 'cancelling');
	let alive = false, seq = 0, refreshRunning = false;
	let createAttempt: { key: string; id: string } | undefined;
	let sendAttempt: { key: string; id: string } | undefined;

	async function request<T>(route: string, body?: unknown): Promise<T> {
		const response = await fetch(base + route, body === undefined ? { cache: 'no-store' } :
			{ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
		const data = await response.json();
		if (!response.ok) throw Error(data.error || '工作台请求失败。');
		return data;
	}
	async function inventory() {
		const [a, b] = await Promise.all([
			request<{ runners: Runner[]; source: string; cwd: string }>('runners'),
			request<{ sessions: Session[] }>('sessions' + (conversationId ? '?conversationId=' + encodeURIComponent(conversationId) : '')),
		]);
		if (!alive) return;
		runners = a.runners; source = a.source; directory ||= cwd || a.cwd;
		sessions = b.sessions;
	}
	function draftKey(id: string) { return 'fusion.xpressclaw.' + id; }
	function apply(s: Detail) {
		if (selectedId !== s.id) {
			selectedId = s.id; runner = s.runner; directory = s.cwd;
			prompt = loadComposerDraft(draftKey(s.id));
		}
		session = s;
		sessions = [s, ...sessions.filter((entry) => entry.id !== s.id)];
	}
	async function act(task: () => Promise<void>) {
		if (busy) return;
		busy = true; error = ''; seq++;
		try { await task(); }
		catch (caught) { if (alive) error = (caught as Error).message; }
		finally { if (alive) busy = false; }
	}
	function selectRunner(value: string) {
		seq++; error = ''; runner = value; session = null; selectedId = ''; prompt = '';
	}
	function open(id: string) {
		return act(async () => { const data = await request<Detail>('sessions/' + id); if (alive) apply(data); });
	}
	function start() {
		const key = JSON.stringify([runner, directory, conversationId]);
		if (createAttempt?.key !== key) createAttempt = { key, id: crypto.randomUUID() };
		const body = { id: createAttempt.id, runner, cwd: directory, conversationId };
		return act(async () => {
			const result = await request<Detail>('sessions', body);
			createAttempt = undefined;
			if (alive) { apply(result); await inventory(); }
		});
	}
	function action(name: string, body: object = {}) {
		const id = selectedId;
		return act(async () => {
			const data = await request<Detail>('sessions/' + id + '/' + name, body);
			if (alive && id === selectedId) apply(data);
		});
	}
	function send() {
		const text = prompt.trim(), id = selectedId;
		if (!text || !id) return;
		const key = JSON.stringify([id, text]);
		if (sendAttempt?.key !== key) sendAttempt = { key, id: crypto.randomUUID() };
		const body = { prompt: text, id: sendAttempt.id };
		return act(async () => {
			const data = await request<Detail>('sessions/' + id + '/turns', body);
			sendAttempt = undefined;
			if (alive && selectedId === id) {
				apply(data);
				if (prompt.trim() === text) { prompt = ''; saveComposerDraft(draftKey(id), ''); }
			}
		});
	}
	async function poll() {
		if (!selectedId || busy || refreshRunning) return;
		refreshRunning = true;
		const version = seq, id = selectedId, wasWorking = working;
		try {
			const data = await request<Detail>('sessions/' + id);
			if (alive && !busy && seq === version && id === selectedId) {
				apply(data);
				if (wasWorking && !working) await inventory();
			}
		} catch (caught) { if (alive && seq === version) error = (caught as Error).message; }
		finally { refreshRunning = false; }
	}
	onMount(() => {
		alive = true;
		void act(inventory);
		let ticks = 0;
		const timer = setInterval(() => { if (working || ++ticks % 6 === 0) void poll(); }, 1100);
		return () => { alive = false; seq++; clearInterval(timer); };
	});
</script>

<section class="providers" aria-label="XpressClaw 原生运行器">
	<div class="settings">
		<h2><Cpu size={17} />运行器</h2>
		<label>选择运行器
			<select value={runner} onchange={(e) => selectRunner(e.currentTarget.value)} disabled={busy}>
				{#each runners as r}<option value={r.id}>{r.name} · {r.installed ? '已检测到' : '待安装'}</option>{/each}
			</select>
		</label>
		{#if selected}
			<div class="setup">
				<strong>{selected.name}</strong>
				<span>{selected.respondedAt ? '本次服务运行期间已收到模型回复' : selected.connectedAt ? 'ACP 握手通过，模型回复待验证' : selected.installed ? '已检测到适配器，连接待验证' : '本机尚未检测到适配器'}</span>
				<code>{selected.command.join(' ')}</code>
				<details><summary>安装与配置</summary>
					<p>参考版本 {selected.version}。安装对应的 ACP 适配器并完成供应方登录后，请刷新列表。自定义位置可通过 Hub 环境变量 <code>{selected.variable}</code> 指向可执行文件，重启 Hub 生效。</p>
					{#if source}<a href={source} target="_blank" rel="noreferrer">查看 XpressClaw 原始运行器清单</a>{/if}
				</details>
			</div>
		{/if}
		<label>工作目录<input bind:value={directory} disabled={busy} placeholder="项目绝对路径" /></label>
		<div class="buttons">
			<button class="primary" disabled={busy || !selected?.installed || !directory.trim()} onclick={start}>新建原生会话</button>
			<button aria-label="刷新运行器列表" title="刷新运行器列表" disabled={busy} onclick={() => act(inventory)}><RefreshCw size={14} /></button>
		</div>
		{#if sessions.length}
			<h2><History size={16} />已有会话</h2>
			<div class="history">{#each sessions as entry (entry.id)}
				<button class:chosen={entry.id === selectedId} disabled={busy} onclick={() => open(entry.id)}>
					<strong>{entry.title || '新建会话'}</strong><small>{runners.find((r) => r.id === entry.runner)?.name || entry.runner} · {entry.cwd}</small>
				</button>
			{/each}</div>
		{/if}
	</div>
	<div class="chat">
		{#if error}<p role="alert" class="error">{error}</p>{/if}
		{#if session}
			<header><div><h2>{session.title || '原生会话'}</h2><small>{session.cwd}</small></div>
				{#if session.connected}
					<button disabled={busy || working} onclick={() => action('disconnect')}>断开连接</button>
				{:else if session.resumable}
					<button disabled={busy || !selected?.installed} onclick={() => action('connect')}>续接原会话</button>
				{:else}<small>运行器仅支持查看此历史记录</small>{/if}
			</header>
			<div class="turns">
				{#each session.turns as turn (turn.id)}
					<div class="user">{turn.prompt}</div>
					{#if turn.activities.length}<details><summary>工具活动 · {turn.activities.length}</summary>
						{#each turn.activities as activity (activity.id)}
							<p>{activity.title} · {statuses[activity.status] || activity.status}</p>
							{#if activity.files?.length}<small>{activity.files.join(' · ')}</small>{/if}
						{/each}
					</details>{/if}
					{#if turn.output}<article>{@html renderContent(turn.output, { openLinksInNewWindow: true, omitImages: true })}</article>{/if}
					{#if turn.truncated}<small>已达到此轮文本记录上限。</small>{/if}
					{#if turn.error}<p class="error">{turn.error}</p>{/if}
					<small>{statuses[turn.status] || turn.status}{turn.stopReason && turn.stopReason !== 'end_turn' ? ' · ' + turn.stopReason : ''}</small>
				{:else}<p class="muted">连接已建立，可以开始对话。</p>{/each}
			</div>
			{#each session.approvals as approval (approval.id)}
				<div class="approval"><strong>{approval.title}</strong><div class="buttons">
					{#each approval.options as option}<button disabled={busy} onclick={() => action('permission', { id: approval.id, choice: option.id })}>{option.name}</button>{/each}
					<button disabled={busy} onclick={() => action('permission', { id: approval.id, choice: null })}>取消请求</button>
				</div></div>
			{/each}
			<div class="controls">{#each session.controls as control (control.id)}
				<label>{control.name}<select value={control.current} disabled={busy || working || !session.connected}
					onchange={(e) => action('config', { configId: control.id, value: e.currentTarget.value })}>
					{#each control.options as option}<option value={option.value}>{option.name}</option>{/each}
				</select></label>
			{/each}</div>
			<label class="composer">给 {selected?.name || '模型'} 发消息
				<textarea rows="3" value={prompt} maxlength="16000" oninput={(e) => { prompt = e.currentTarget.value; saveComposerDraft(draftKey(selectedId), prompt); }}></textarea>
			</label>
			<div class="buttons">
				{#if working}
					<button disabled={busy || !session.connected || session.status === 'cancelling'} onclick={() => action('cancel', { turnId: session?.turns.at(-1)?.id })}><Square size={12} />停止本轮</button>
				{:else}<button class="primary" disabled={busy || !session.connected || !prompt.trim()} onclick={send}>发送</button>{/if}
			</div>
		{:else}
			<h2>原生会话</h2>
			<p class="muted">选择已安装的运行器和项目目录，或打开已有会话。</p>
		{/if}
	</div>
</section>

<style>
	.providers { padding:clamp(16px,3vw,36px); height:100%; overflow:auto; align-content:start; display:grid; grid-template-columns:minmax(210px,300px) minmax(0,1fr); gap:clamp(16px,3vw,32px); font-size:14px; color:hsl(var(--foreground)); }
	.settings,.chat,.setup,.approval { display:flex; flex-direction:column; gap:12px; min-width:0; }
	.settings { padding-right:18px; border-right:1px solid hsl(var(--border)); }
	h2,header,.buttons,.controls { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
	h2 { font-size:15px; font-weight:650; overflow-wrap:anywhere; }
	header { justify-content:space-between; }
	label { display:grid; gap:4px; font-size:12px; }
	select,input,textarea,button { background:hsl(var(--background)); color:inherit; border:1px solid hsl(var(--border)); border-radius:6px; padding:6px 9px; }
	select,input,textarea { max-width:100%; width:100%; }
	textarea { resize:vertical; } button { display:inline-flex; align-items:center; gap:6px; }
	button:hover:enabled,button.chosen,.setup,.user,.approval { background:hsl(var(--muted)); }
	button:disabled { opacity:.45; }
	.primary { background:hsl(var(--primary)); color:hsl(var(--primary-foreground)); }
	.primary:hover:enabled { background:hsl(var(--primary)/.85); }
	.setup,.approval,.user { padding:10px; border-radius:8px; }
	.setup, summary, small,.muted { font-size:12px; }
	small,.muted { color:hsl(var(--muted-foreground)); }
	.error { color:hsl(var(--destructive)); overflow-wrap:anywhere; }
	.history,.turns { display:grid; gap:8px; overflow:auto; }
	.history { max-height:55vh; }
	.turns { max-height:55vh; }
	.history button { display:grid; text-align:left; }
	.history small,.history strong { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
	.user { white-space:pre-wrap; overflow-wrap:anywhere; }
	article,code,small { overflow-wrap:anywhere; } article :global(pre) { white-space:pre-wrap; }
	a { color:hsl(var(--primary)); text-decoration:underline; }
	summary { cursor:pointer; }
	@media (max-width: 800px) { .providers { grid-template-columns:minmax(0,1fr); } .settings { border:0; padding:0; } .history { max-height:170px; } }
</style>
