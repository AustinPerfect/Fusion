<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/stores';
	import { Cpu, GitBranch, PanelRight, Waypoints, X } from '@lucide/svelte';
	import FusionCodexWorkbench from '$lib/components/FusionCodexWorkbench.svelte';
	import FusionCodexWorkspace from '$lib/components/FusionCodexWorkspace.svelte';
	import FusionCodexAssist from '$lib/components/FusionCodexAssist.svelte';
	import { nativeRequest, type WorkContext } from '$lib/codex-native';

	let context = $state<WorkContext>({ threadId: '', cwd: '', activeTurnId: '', latestText: '' });
	let tab = $state<'git' | 'assist' | ''>('');
	let threadId = $state('');
	let importError = $state('');
	let promptDraft = $state<{ value: string; id: number }>();
	let workspaceDraft = $state<{ path: string; id: number }>();
	let actionId = 0;
	const lastThreadKey = 'fusion.workbench.last-thread';

	$effect(() => {
		const requested = $page.url.searchParams.get('thread');
		const imported = $page.url.searchParams.get('conversation');
		importError = '';
		if (requested || !imported) {
			threadId = requested || lastThread();
			return;
		}
		let stale = false;
		void nativeRequest<{ threadId: string }>('/imported?conversation=' + encodeURIComponent(imported))
			.then((result) => { if (!stale) threadId = result.threadId; })
			.catch((error: Error) => { if (!stale) importError = error.message; });
		return () => { stale = true; };
	});

	function lastThread() {
		try { return localStorage.getItem(lastThreadKey) || ''; }
		catch { return ''; }
	}

	function rememberThread(id: string) {
		try {
			if (id) localStorage.setItem(lastThreadKey, id);
			else localStorage.removeItem(lastThreadKey);
		} catch {}

		const url = new URL(location.href);
		if (id) url.searchParams.set('thread', id);
		else url.searchParams.delete('thread');
		url.searchParams.delete('conversation');
		if (url.href !== location.href) replaceState(url, $page.state);
	}
</script>

<svelte:head><title>Codex 工作台 · Fusion</title></svelte:head>

<div class="workbench-layout">
	<div class="workbench-nav">
		{#if importError}<p role="alert">{importError}</p>{/if}
		<a class="model-link" href={'/models' + (context.cwd ? '?cwd=' + encodeURIComponent(context.cwd) : '')}><Cpu size={15} />扩展模型</a>
		<button type="button" aria-pressed={tab === 'git'} onclick={() => tab = tab === 'git' ? '' : 'git'}><GitBranch size={15} />Git 工作区</button>
		<button type="button" aria-pressed={tab === 'assist'} onclick={() => tab = tab === 'assist' ? '' : 'assist'}><Waypoints size={15} />协作与工作流</button>
	</div>
	<div class="workbench-body">
		<div class="chat-area">
			<FusionCodexWorkbench initialThreadId={threadId} onContextChange={(value) => { context = value; }} onThreadChange={rememberThread} {promptDraft} {workspaceDraft} />
		</div>
		{#if tab}
			<aside class="tools-area" aria-labelledby="workbench-tools-title">
				<header>
					<h2 id="workbench-tools-title"><PanelRight size={15} />{tab === 'git' ? 'Git 工作区' : '协作与工作流'}</h2>
					<button type="button" aria-label="关闭工作台侧栏" onclick={() => tab = ''}><X size={15} /></button>
				</header>
				{#if tab === 'git'}
					<FusionCodexWorkspace cwd={context.cwd} revision={context.activeTurnId} onSelectWorkspace={(path) => {
						workspaceDraft = { path, id: ++actionId };
						tab = '';
					}} />
				{:else}
					<FusionCodexAssist {context} onDraft={(value) => {
						promptDraft = { value, id: ++actionId };
						tab = '';
					}} />
				{/if}
			</aside>
		{/if}
	</div>
</div>

<style>
	.workbench-layout { display:flex; flex-direction:column; width:100%; height:100%; min-height:0; }
	.workbench-nav { display:flex; align-items:center; justify-content:flex-end; gap:8px; padding:7px 14px; border-bottom:1px solid hsl(var(--border)); }
	.workbench-nav p { margin-right:auto; color:hsl(var(--destructive)); font-size:12px; overflow-wrap:anywhere; }
	.workbench-nav button,.model-link,.tools-area header button { display:inline-flex; align-items:center; gap:5px; padding:4px 8px; border-radius:6px; white-space:nowrap; font-size:12px; }
	.workbench-nav button:hover,.model-link:hover,.workbench-nav button[aria-pressed="true"],.tools-area header button:hover { background:hsl(var(--muted)); }
	.workbench-body { display:flex; position:relative; flex:1; min-height:0; min-width:0; }
	.chat-area { min-width:0; flex:1; }
	.tools-area { flex:0 0 min(420px,42%); min-width:0; overflow:auto; background:hsl(var(--background)); border-left:1px solid hsl(var(--border)); }
	.tools-area header { display:flex; align-items:center; justify-content:space-between; position:sticky; top:0; z-index:1; padding:12px; background:hsl(var(--background)); border-bottom:1px solid hsl(var(--border)); }
	.tools-area h2 { display:flex; align-items:center; gap:6px; font-size:13px; font-weight:650; }
	@media (max-width: 1000px) {
		.tools-area { position:absolute; z-index:5; inset:0 0 0 auto; width:min(100%,420px); box-shadow:-15px 0 32px #0002; }
	}
	@media (max-width: 600px) {
		.workbench-nav { flex-wrap:wrap; }
		.workbench-nav p { width:100%; }
	}
</style>
