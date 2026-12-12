<script lang="ts">
	import { Puzzle, Blocks, FolderOpen, Radio } from '@lucide/svelte';
	import { rpc } from '$lib/codex-native';

	type Plugin = { name: string; enabled: boolean; interface?: { displayName?: string } };
	type Server = { name: string; authStatus?: string; tools?: Record<string, unknown> };
	type Inspection = {
		manifests: { kind: string; filename: string; name: string }[];
		skills: string[];
		servers: { name: string; transports: string[]; portableTransport: boolean; configuresAuth: boolean }[];
		manual: string[];
		unreadable: string[];
	};
	const kinds: Record<string, string> = { portable: 'Agent Plugins', codex: 'Codex', claude: 'Claude Code' };
	let directory = $state('');
	let result = $state<Inspection>();
	let plugins = $state<Plugin[]>();
	let busy = $state(false);
	let loadingPlugins = $state(false);
	let error = $state('');
	let inventoryError = $state('');
	let servers = $state<Server[]>();
	let loadingServers = $state(false);
	let serversError = $state('');
	let cursor = $state<string | null>(null);
	const authLabels: Record<string, string> = { unsupported: '未提供 OAuth', notLoggedIn: '待登录', bearerToken: '令牌', oAuth: 'OAuth 已连接', oauth: 'OAuth 已连接' };

	async function inspect() {
		if (!directory.trim() || busy) return;
		busy = true; error = ''; result = undefined;
		try {
			const response = await fetch('/api/fusion/plugins/inspect', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ directory: directory.trim() }),
			});
			const payload = await response.json();
			if (!response.ok) throw new Error(payload.error || '无法检查插件目录。');
			result = payload;
		} catch (caught) { error = (caught as Error).message; }
		finally { busy = false; }
	}

	async function loadPlugins() {
		loadingPlugins = true; inventoryError = '';
		try {
			const result = await rpc<{ marketplaces: { plugins: Plugin[] }[] }>('plugin/installed', {});
			plugins = result.marketplaces.flatMap((marketplace) => marketplace.plugins);
		} catch (caught) { inventoryError = (caught as Error).message; }
		finally { loadingPlugins = false; }
	}

	async function loadServers(more = false) {
		if (loadingServers) return;
		loadingServers = true;
		serversError = '';
		try {
			const result = await rpc<{ data: Server[]; nextCursor?: string | null }>('mcpServerStatus/list', {
				detail: 'toolsAndAuthOnly', limit: 40, ...(more && cursor ? { cursor } : {}),
			});
			servers = more ? [...(servers ?? []), ...result.data] : result.data;
			cursor = result.nextCursor ?? null;
		} catch (caught) { serversError = (caught as Error).message; }
		finally { loadingServers = false; }
	}
</script>

<svelte:head><title>插件互通 · Fusion</title></svelte:head>

<div class="mx-auto w-full max-w-3xl overflow-auto px-5 py-6 sm:px-8">
	<h1 class="flex items-center gap-2 text-xl font-semibold"><Puzzle size={19} />插件互通</h1>
	<section class="mt-6 rounded-lg border border-border p-4">
		<h2 class="flex items-center gap-2 text-sm font-semibold"><FolderOpen size={17} />检查本机插件目录</h2>
		<form class="mt-3 grid gap-2" onsubmit={(event) => { event.preventDefault(); void inspect(); }}>
			<label class="text-xs text-muted-foreground" for="fusion-plugin-directory">包含插件清单的文件夹</label>
			<div class="flex flex-wrap gap-2">
				<input id="fusion-plugin-directory" class="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="/Users/…/my-plugin" bind:value={directory} required disabled={busy} />
				<button class="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50" disabled={busy || !directory.trim()}>{busy ? '检查中…' : '检查兼容性'}</button>
			</div>
		</form>
		{#if error}<p class="mt-3 break-words text-sm text-destructive" role="alert">{error}</p>{/if}
		{#if result}
			<div class="mt-4 space-y-4 text-sm">
				{#each result.manifests as entry (entry.filename)}
					<p><strong>{kinds[entry.kind]}</strong> {entry.name} <code class="text-xs text-muted-foreground">{entry.filename}</code></p>
				{/each}
				<div>
					<h3 class="flex items-center gap-2 font-medium"><Blocks size={15} />可复用技能</h3>
					<p class="mt-1 break-words text-muted-foreground">{result.skills.join('、') || '未找到技能'}</p>
				</div>
				<div>
					<h3 class="flex items-center gap-2 font-medium"><Radio size={15} />MCP 配置</h3>
					<ul class="mt-1 space-y-1 break-words text-muted-foreground">
						{#each result.servers as server (server.name)}
							<li><strong class="font-medium text-foreground">{server.name}</strong> · {server.transports.join(' / ')} · {server.portableTransport ? '传输方式可复用' : '需核对传输方式'}{server.configuresAuth ? ' · 需配置各端授权或环境变量' : ''}</li>
						{:else}
							<li>未找到 MCP 服务</li>
						{/each}
					</ul>
				</div>
				{#each result.manual as item}<p class="text-muted-foreground">{item}</p>{/each}
				{#if result.unreadable.length}<p class="break-words text-destructive">未能解析 {result.unreadable.join('、')}</p>{/if}
			</div>
		{/if}
	</section>
	<section class="mt-4 rounded-lg border border-border p-4">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 class="text-sm font-semibold">当前 Codex 已安装插件</h2>
			<button class="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50" type="button" disabled={loadingPlugins} onclick={loadPlugins}>{loadingPlugins ? '读取中…' : '读取清单'}</button>
		</div>
		{#if inventoryError}<p class="mt-2 text-sm text-destructive" role="alert">{inventoryError}</p>{/if}
		{#if plugins}
			<ul class="mt-2 grid gap-1.5 text-sm">
				{#each plugins as plugin}
					<li>{plugin.interface?.displayName || plugin.name}{#if !plugin.enabled} <span class="text-xs text-muted-foreground">已停用</span>{/if}</li>
				{:else}<li class="text-muted-foreground">没有读到已安装插件</li>{/each}
			</ul>
		{/if}
	</section>
	<section class="mt-4 rounded-lg border border-border p-4">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 class="text-sm font-semibold">Codex 工作台 MCP 工具</h2>
			<button class="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50" type="button"
				disabled={loadingServers} onclick={() => void loadServers()}>{loadingServers ? '读取中…' : '检查连接'}</button>
		</div>
		{#if serversError}<p class="mt-2 text-sm text-destructive" role="alert">{serversError}</p>{/if}
		{#if servers}
			<ul class="mt-2 grid gap-2 text-sm">
				{#each servers as server (server.name)}
					{@const tools = Object.keys(server.tools ?? {})}
					<li>
						<details>
							<summary>{server.name} <span class="text-xs text-muted-foreground">· {tools.length} 个工具{server.authStatus ? ' · ' + (authLabels[server.authStatus] ?? server.authStatus) : ''}</span></summary>
							<p class="mt-1 break-words pl-3 text-xs text-muted-foreground">{tools.join('、') || '当前没有返回工具'}</p>
						</details>
					</li>
				{:else}<li class="text-muted-foreground">工作台未读取到 MCP 服务</li>{/each}
			</ul>
			{#if cursor}<button class="mt-2 text-xs text-primary" type="button" disabled={loadingServers} onclick={() => void loadServers(true)}>加载更多服务</button>{/if}
		{/if}
	</section>
	<p class="mt-4 text-xs leading-relaxed text-muted-foreground">技能文件可以共用。MCP 服务在各客户端配置并登录，已连接的工具可在 Codex 工作台对话中使用。</p>
</div>
