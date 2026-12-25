<script lang="ts">
	import { ArrowDownToLine, ArrowUpFromLine, Check, Copy, FileDiff, GitBranch, GitFork, MessageSquarePlus, RefreshCw } from '@lucide/svelte';

	type Change = {
		path: string;
		originalPath?: string;
		indexStatus: string;
		worktreeStatus: string;
		untracked: boolean;
		conflicted: boolean;
	};
	type Worktree = { path: string; branch: string | null; head: string | null; bare: boolean; locked: boolean; prunable: boolean };
	type Branch = { name: string; head: string; current: boolean; worktreePath?: string };
	type Workspace = { cwd: string; root: string; head: string | null; branch: string | null; files: Change[]; worktrees: Worktree[]; branches: Branch[]; worktreePath?: string };
	type Diff = { diff: string; truncated: boolean };

	let { cwd, revision, onSelectWorkspace, onDraft }: {
		cwd: string;
		revision?: number | string;
		onSelectWorkspace?: (path: string) => void;
		onDraft?: (text: string) => void;
	} = $props();

	const endpoint = '/api/fusion/codex/workspace';
	const visibleLineLimit = 1600;
	const controlClass = 'inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50';
	let loadedDir = '';
	let statusRequest = 0;
	let diffRequest = 0;
	let data = $state<Workspace>();
	let staged = $state(false);
	let selected = $state('');
	let loading = $state(false);
	let loadingDiff = $state(false);
	let action = $state('');
	let error = $state('');
	let diffError = $state('');
	let notice = $state('');
	let diff = $state<Diff>();
	let showWorktree = $state(false);
	let existingBranch = $state(false);
	let branchDraft = $state('');
	let selectedBranch = $state('');

	const stagedFiles = $derived(data?.files.filter((file) => !file.untracked && file.indexStatus !== ' ') ?? []);
	const unstagedFiles = $derived(data?.files.filter((file) => file.worktreeStatus !== ' ') ?? []);
	const files = $derived(staged ? stagedFiles : unstagedFiles);
	const availableBranches = $derived(data?.branches.filter((branch) => !branch.current && !branch.worktreePath) ?? []);
	const lines = $derived(diff?.diff.split('\n').slice(0, visibleLineLimit) ?? []);
	const diffStats = $derived.by(() => {
		let added = 0;
		let removed = 0;
		for (const line of lines) {
			if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
			else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
		}
		return { added, removed };
	});
	const truncatedPreview = $derived(diff?.truncated || (diff?.diff.split('\n', visibleLineLimit + 1).length ?? 0) > visibleLineLimit);

	async function request<T>(url: string, body?: object): Promise<T> {
		const response = await fetch(url, body
			? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
			: { cache: 'no-store' });
		const value = await response.json();
		if (!response.ok) throw new Error(value.error || '工作区请求失败。');
		return value as T;
	}

	function query(dir: string, mode?: boolean, file?: string) {
		const params = new URLSearchParams({ cwd: dir });
		if (mode) params.set('staged', '1');
		if (file) params.set('path', file);
		return params.toString();
	}

	async function loadDiff(dir: string, mode: boolean, file: string) {
		const version = ++diffRequest;
		diffError = '';
		diff = undefined;
		if (!dir) return;
		loadingDiff = true;
		try {
			const result = await request<Diff>(endpoint + '/diff?' + query(dir, mode, file));
			if (version === diffRequest) diff = result;
		} catch (caught) {
			if (version === diffRequest) diffError = (caught as Error).message;
		} finally {
			if (version === diffRequest) loadingDiff = false;
		}
	}

	async function refresh(dir: string) {
		const version = ++statusRequest;
		if (!dir) return;
		loading = true;
		error = '';
		try {
			const result = await request<Workspace>(endpoint + '?' + query(dir));
			if (version !== statusRequest) return;
			data = result;
			if (selected && !files.some((file) => file.path === selected)) selected = '';
			void loadDiff(dir, staged, selected);
		} catch (caught) {
			if (version === statusRequest) error = (caught as Error).message;
		} finally {
			if (version === statusRequest) loading = false;
		}
	}

	$effect(() => {
		const dir = cwd;
		revision;
		if (dir !== loadedDir) {
			loadedDir = dir;
			data = undefined;
			selected = '';
			staged = false;
			diff = undefined;
			diffError = '';
			error = '';
			notice = '';
			action = '';
			loading = false;
			loadingDiff = false;
			showWorktree = false;
			existingBranch = false;
			branchDraft = '';
			selectedBranch = '';
			diffRequest += 1;
		}
		void refresh(dir);
	});

	function selectFile(file: string) {
		selected = file;
		void loadDiff(cwd, staged, file);
	}

	function selectTab(next: boolean) {
		staged = next;
		selectFile('');
	}

	async function mutate(operation: 'stage' | 'unstage' | 'worktree', params: { path: string } | { branch: string; existing: boolean }) {
		const dir = cwd;
		const version = ++statusRequest;
		action = operation === 'worktree' ? operation : 'path' in params ? params.path : operation;
		loading = false;
		error = '';
		notice = '';
		try {
			const result = await request<Workspace>(endpoint + '/' + operation, { cwd: dir, ...params });
			if (cwd !== dir) return;
			if (version !== statusRequest) {
				void refresh(dir);
				return;
			}
			data = result;
			if (operation === 'worktree') {
				branchDraft = '';
				selectedBranch = '';
				showWorktree = false;
				notice = '已创建工作树。';
			} else {
				selected = '';
				notice = operation === 'stage' ? '已暂存文件。' : '已移回未暂存。';
				void loadDiff(dir, staged, selected);
			}
		} catch (caught) {
			if (cwd === dir) error = (caught as Error).message;
		} finally {
			if (cwd === dir) action = '';
		}
	}

	async function copy(value: string, success: string) {
		try {
			await navigator.clipboard.writeText(value);
			notice = success;
		} catch {
			error = '无法访问剪贴板。';
		}
	}

	function lineStyle(line: string) {
		if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('+++ ') || line.startsWith('--- ')) return 'text-muted-foreground font-medium';
		if (line.startsWith('@@')) return 'bg-primary/10 text-primary';
		if (line.startsWith('+')) return 'border-l-2 border-emerald-500/70 bg-emerald-500/10';
		if (line.startsWith('-')) return 'border-l-2 border-red-500/70 bg-red-500/10';
		return 'border-l-2 border-transparent';
	}
</script>

<section class="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3" aria-label="Git 工作区">
	<div class="flex flex-wrap items-start justify-between gap-2">
		<div class="min-w-0 grow">
			<h2 class="flex items-center gap-2 text-sm font-semibold"><GitBranch size={16} />Git 工作区</h2>
			{#if data}
				<div class="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
					<span class="min-w-0 break-all font-medium">{data.branch || '游离 HEAD'}</span>
					{#if data.head}<code class="text-muted-foreground">{data.head}</code>{/if}
				</div>
				<p class="break-all text-xs text-muted-foreground" title={data.root}>{data.root}</p>
			{/if}
		</div>
		<button type="button" class={controlClass} disabled={!cwd || loading || !!action} onclick={() => void refresh(cwd)}>
			<RefreshCw size={13} />刷新
		</button>
	</div>

	{#if !cwd}
		<p class="text-xs text-muted-foreground">打开带本地工作目录的 Codex 对话后，可查看 Git 改动。</p>
	{:else if !data && loading}
		<p class="text-xs text-muted-foreground" role="status">正在读取 Git 工作区…</p>
	{/if}
	{#if error}<p class="break-words rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive" role="alert">{error}</p>{/if}
	{#if notice}<p class="flex gap-1.5 text-xs text-primary" role="status"><Check size={13} />{notice}</p>{/if}

	{#if data}
		<nav class="flex flex-wrap gap-1.5" aria-label="Git 改动范围">
			<button type="button" class={controlClass + (!staged ? ' border-primary text-primary' : '')} aria-pressed={!staged} onclick={() => selectTab(false)}>
				未暂存 <span class="text-muted-foreground">{unstagedFiles.length}</span>
			</button>
			<button type="button" class={controlClass + (staged ? ' border-primary text-primary' : '')} aria-pressed={staged} onclick={() => selectTab(true)}>
				已暂存 <span class="text-muted-foreground">{stagedFiles.length}</span>
			</button>
			{#if onDraft && files.length}
				<button type="button" class={controlClass} disabled={loading || !!action} title="将检查要求填入当前对话，确认后发送"
					onclick={() => onDraft?.('请只读检查当前仓库' + (staged ? '已暂存' : '未暂存') + '的改动' +
						(selected ? '，只检查文件 ' + JSON.stringify(selected) : '') +
						'。优先报告会导致功能错误、数据丢失或回归的问题，注明文件和行号，给出验证步骤。没有发现问题也请说明还未验证的部分。')}>起草检查请求</button>
			{/if}
		</nav>

		{#if files.length}
			<div class="overflow-hidden rounded-md border border-border">
				<button type="button" class="flex w-full items-center gap-2 border-b border-border px-2 py-1.5 text-left text-xs hover:bg-accent"
					class:bg-accent={!selected} aria-pressed={!selected} onclick={() => selectFile('')}>
					<FileDiff size={13} />全部 {staged ? '已暂存' : '未暂存'} Diff
				</button>
				<ul class="max-h-44 divide-y divide-border overflow-auto">
					{#each files as file (file.path)}
						<li class="flex items-stretch">
							<button type="button" class="flex min-w-0 grow items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent"
								class:bg-accent={selected === file.path} aria-pressed={selected === file.path} onclick={() => selectFile(file.path)}>
								<code class="w-5 shrink-0 text-center text-primary">{file.indexStatus + file.worktreeStatus}</code>
								<span class="min-w-0 break-all" title={file.originalPath ? file.originalPath + ' → ' + file.path : file.path}>
									{file.originalPath ? file.originalPath + ' → ' : ''}{file.path}
									{#if file.conflicted}<span class="text-destructive"> · 冲突</span>{/if}
								</span>
							</button>
							{#if onDraft}
								<button type="button" title="针对此文件起草审阅或修改要求" aria-label={'针对 ' + file.path + ' 提问或要求修改'}
									class="shrink-0 border-l border-border px-2 text-muted-foreground hover:bg-accent hover:text-primary"
									onclick={() => onDraft?.('请重点审阅文件 ' + JSON.stringify(file.path) + ' 当前' + (staged ? '已暂存' : '未暂存') + '的改动，指出潜在 bug 或可改进点：')}>
									<MessageSquarePlus size={13} />
								</button>
							{/if}
							<button type="button" title={staged ? '取消暂存' : '暂存'} aria-label={(staged ? '取消暂存 ' : '暂存 ') + file.path}
								class="shrink-0 border-l border-border px-2 text-muted-foreground hover:bg-accent hover:text-primary disabled:opacity-50"
								disabled={!!action} onclick={() => void mutate(staged ? 'unstage' : 'stage', { path: file.path })}>
								{#if staged}<ArrowUpFromLine size={14} />{:else}<ArrowDownToLine size={14} />{/if}
							</button>
						</li>
					{/each}
				</ul>
			</div>
		{:else}
			<p class="text-xs text-muted-foreground">{staged ? '没有已暂存的文件。' : '没有未暂存的改动。'}</p>
		{/if}

		{#if loadingDiff}
			<p class="text-xs text-muted-foreground" role="status">正在读取 Diff…</p>
		{:else if diffError}
			<p class="break-words text-xs text-destructive" role="alert">{diffError}</p>
		{:else if diff?.diff}
			<div class="overflow-hidden rounded-md border border-border">
				<div class="flex min-w-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-2.5 py-1.5">
					<div class="flex min-w-0 items-center gap-2">
						<h3 class="truncate text-xs font-medium" title={selected || '全部 Diff'}>{selected || '全部 Diff'}</h3>
						{#if diffStats.added > 0 || diffStats.removed > 0}
							<span class="shrink-0 font-mono text-[11px]">
								<span class="text-emerald-600 dark:text-emerald-400">+{diffStats.added}</span>
								{' '}
								<span class="text-red-600 dark:text-red-400">-{diffStats.removed}</span>
							</span>
						{/if}
					</div>
					<button type="button" class={controlClass} onclick={() => void copy(diff?.diff ?? '', '已复制 Diff。')}><Copy size={12} />复制</button>
				</div>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users can scroll the full diff.) -->
				<div class="max-h-[46vh] overflow-auto bg-background focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" tabindex="0" role="region" aria-label="Git Diff">
					<pre class="py-1 font-mono text-[11.5px] leading-5"><code>{#each lines as line}<span class={'block min-w-max px-2 ' + lineStyle(line)}>{line || ' '}</span>{/each}</code></pre>
				</div>
				{#if truncatedPreview}
					<p class="border-t border-border px-2 py-1.5 text-xs text-muted-foreground">预览仅显示部分内容。</p>
				{/if}
			</div>
		{:else if selected}
			<p class="text-xs text-muted-foreground">此文件没有文本 Diff。</p>
		{/if}

		<div class="space-y-2 border-t border-border pt-3">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h3 class="flex items-center gap-1.5 text-xs font-medium"><GitFork size={14} />分支与工作树</h3>
				<button type="button" class={controlClass} aria-expanded={showWorktree} aria-controls="fusion-create-worktree"
					disabled={!data.head || !!action} onclick={() => (showWorktree = !showWorktree)}>新建工作树</button>
			</div>
			{#if showWorktree}
				<form id="fusion-create-worktree" class="grid gap-2 rounded-md border border-border p-2" onsubmit={(event) => {
					event.preventDefault();
					const branch = (existingBranch ? selectedBranch : branchDraft).trim();
					if (branch) void mutate('worktree', { branch, existing: existingBranch });
				}}>
					<label class="grid gap-1 text-xs text-muted-foreground">
						分支来源
						<select class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-foreground" bind:value={existingBranch}>
							<option value={false}>从当前提交新建分支</option>
							<option value={true}>使用现有本地分支</option>
						</select>
					</label>
					{#if existingBranch}
						<label class="grid gap-1 text-xs text-muted-foreground">
							本地分支
							<select class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-foreground" bind:value={selectedBranch} required>
								<option value="">{availableBranches.length ? '选择分支' : '没有空闲分支'}</option>
								{#each availableBranches as branch (branch.name)}<option value={branch.name}>{branch.name}</option>{/each}
							</select>
						</label>
					{:else}
						<label class="grid gap-1 text-xs text-muted-foreground">
							分支名称
							<input class="min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-foreground"
								bind:value={branchDraft} placeholder="feature/my-task" maxlength="100" required />
						</label>
					{/if}
					<button type="submit" class={controlClass} disabled={!!action || !(existingBranch ? selectedBranch : branchDraft.trim())}>创建</button>
				</form>
			{/if}

			<details class="rounded-md border border-border p-2">
				<summary class="cursor-pointer text-xs font-medium">本地分支（{data.branches.length}）</summary>
				<ul class="mt-2 max-h-32 space-y-1 overflow-auto">
					{#each data.branches as branch (branch.name)}
						<li class="flex items-center justify-between gap-2 break-all text-xs">
							<span>{branch.name}{branch.current ? ' · 当前' : ''}</span>
							<code class="text-muted-foreground">{branch.head}</code>
						</li>
					{/each}
				</ul>
			</details>
			<ul class="max-h-52 space-y-1.5 overflow-auto">
				{#each data.worktrees as tree (tree.path)}
					<li class="rounded-md border border-border px-2 py-1.5 text-xs">
						<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
							<span class="min-w-0 break-all font-medium">{tree.branch || (tree.bare ? '裸仓库' : '游离 HEAD')}{tree.path === data.root ? ' · 当前' : ''}</span>
							<div class="flex gap-1">
								{#if onSelectWorkspace && !tree.bare && !tree.prunable && tree.path !== data.root}
									<button type="button" class={controlClass} onclick={() => onSelectWorkspace?.(tree.path)}>用于新任务</button>
								{/if}
								<button type="button" class={controlClass} onclick={() => void copy(tree.path, '已复制工作树路径。')}><Copy size={12} />路径</button>
							</div>
						</div>
						<p class="mt-1 break-all text-muted-foreground">{tree.path}{tree.locked ? ' · 已锁定' : ''}{tree.prunable ? ' · 路径不可用' : ''}</p>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</section>
