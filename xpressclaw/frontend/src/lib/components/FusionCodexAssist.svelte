<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Check, ClipboardList, Download, GitBranch, RefreshCw, ShieldCheck, Terminal, Waypoints } from '@lucide/svelte';
	import { nativeRequest, publicText, rpc, type WorkContext } from '$lib/codex-native';
	import { renderContent } from '$lib/formatMessage';

	type Change = { path: string; indexStatus: string; worktreeStatus: string; untracked: boolean; conflicted: boolean };
	type Git = { root: string; branch: string | null; head: string | null; files: Change[] };
	type Checkpoint = { text: string; cwd: string; createdAt: string; command: string };
	type Work = { clientId: string; kind: 'review' | 'handoff'; id: string | null; title: string; status: string; model?: string; effort?: string; output?: string; error?: string };
	type Status = { checkpoint: Checkpoint | null; work: Work[] };
	type Action = 'checkpoint' | 'share' | 'handoff' | 'review';

	let { context, onDraft }: { context: WorkContext; onDraft: (value: string) => void } = $props();
	let data = $state<Status>({ checkpoint: null, work: [] });
	let workspace = $state<Git>();
	let note = $state('');
	let worker = $state('deepseek-v4-1-flash');
	let pending = $state('');
	let message = $state('');
	let error = $state('');
	let generation = 0;
	let collaborationRequest: { key: string; id: string } | undefined;
	const active = (status: string) => ['starting', 'queued', 'running', 'reviewing', 'synthesizing'].includes(status);
	const labels: Record<string, string> = {
		starting: '启动中', queued: '排队中', running: '执行中', reviewing: '复核中', synthesizing: '汇总中',
		completed: '已完成', succeeded: '已完成', failed: '失败', interrupted: '已中断', unavailable: '记录不可用',
		cancelled: '已取消', canceled: '已取消', partial: '部分完成', needs_synthesis: '待汇总',
	};

	$effect(() => {
		const id = context.threadId;
		const cwd = context.cwd;
		const token = ++generation;
		untrack(() => {
			data = { checkpoint: null, work: [] };
			workspace = undefined;
			note = '';
			error = '';
			message = '';
			pending = '';
			collaborationRequest = undefined;
		});
		if (id && cwd) void refresh(id, token).catch((caught: Error) => { if (token === generation) error = caught.message; });
	});

	onMount(() => {
		const timer = setInterval(() => {
			if (context.threadId && !pending && data.work.some((job) => active(job.status))) {
				void refresh(context.threadId, generation).catch(() => undefined);
			}
		}, 2500);
		return () => { clearInterval(timer); generation++; };
	});

	async function refresh(id: string, token: number) {
		const result = await nativeRequest<Status>('/assist?threadId=' + encodeURIComponent(id));
		if (token === generation) data = result;
	}

	async function run(label: string, action: (token: number) => Promise<void>) {
		if (pending) return;
		const token = generation;
		pending = label;
		error = '';
		message = '';
		try { await action(token); }
		catch (caught) { if (token === generation) error = (caught as Error).message; }
		finally { if (token === generation) pending = ''; }
	}

	async function readGit() {
		return nativeRequest<Git>('/workspace?cwd=' + encodeURIComponent(context.cwd));
	}

	function jobDetails() {
		return [
			'工作目录：' + context.cwd,
			context.latestText ? '近期对话\n' + context.latestText.slice(-3500) : '',
			context.validationContext ? '最近一次命令及输出\n' + context.validationContext : '',
		].filter(Boolean).join('\n\n');
	}

	function formatEvidence() {
		return [
			'# Fusion 工作记录',
			'对话：' + context.threadId,
			jobDetails(),
			workspace ? 'Git 分支：' + (workspace.branch || '分离 HEAD') + '\n\n' + changedPaths(workspace) : '',
			note.trim() ? '## 交接笔记\n\n' + note.trim() : '',
			data.checkpoint ? '## 保存的断点\n\n' + data.checkpoint.text : '',
		].filter(Boolean).join('\n\n') + '\n';
	}

	function changedPaths(git: Git) {
		return git.files.slice(0, 80).map((file) => '- ' + file.path).join('\n') || '工作区没有未提交改动。';
	}

	function exportRecord() {
		const file = new Blob([formatEvidence()], { type: 'text/markdown;charset=utf-8' });
		const url = URL.createObjectURL(file);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'fusion-' + context.threadId.slice(0, 12) + '-工作记录.md';
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		message = '已生成 Markdown 工作记录。';
	}

	function apply(action: Action) {
		const text = note.trim();
		const { threadId, cwd, latestCommand } = context;
		const dispatch = action === 'handoff' || action === 'review';
		const key = JSON.stringify([threadId, action, worker, text]);
		if (dispatch && collaborationRequest?.key !== key) collaborationRequest = { key, id: crypto.randomUUID() };
		return run(action, async (token) => {
			const result = await nativeRequest<Status>('/assist', {
				threadId, cwd, action, text, command: latestCommand,
				...(dispatch ? { clientId: collaborationRequest?.id, worker } : {}),
			});
			if (token !== generation) return;
			if (dispatch) collaborationRequest = undefined;
			data = result;
			message = { checkpoint: '断点已保存。', share: '已写入 Fusion 共享上下文。', handoff: '交接请求已记录。', review: '交叉复核请求已记录。' }[action];
		});
	}
</script>

<div class="assist">
	{#if !context.threadId || !context.cwd}
		<p class="muted">打开一个 Codex 对话后即可使用工作流。</p>
	{:else}
		<section aria-labelledby="assist-local">
			<h3 id="assist-local"><ClipboardList size={15} />代码检查</h3>
			<div class="actions">
				<button type="button" disabled={!!pending} onclick={() => run('git', async (token) => {
					const git = await readGit();
					if (token === generation) workspace = git;
				})}><GitBranch size={14} />检查工作区</button>
				<button type="button" disabled={!!pending || !!context.activeTurnId} onclick={() => run('review-native', async (token) => {
					const { threadId } = context;
					await rpc('review/start', { threadId, target: { type: 'uncommittedChanges' }, delivery: 'inline' });
					if (token === generation) message = 'Codex 已开始审查，同一对话会显示结果。';
				})}><ShieldCheck size={14} />Codex 审查改动</button>
				<button type="button" disabled={!!pending || !context.validationContext} onclick={() => onDraft('请分析这条命令的结果，定位原因，并给出可复现的验证步骤。\n\n' + context.validationContext)}><Terminal size={14} />排查最近命令</button>
				<button type="button" disabled={!!pending} onclick={() => run('checklist', async (token) => {
					const git = await readGit();
					if (token !== generation) return;
					workspace = git;
					onDraft('基于以下实际改动，给出按风险排序的简短验证清单。先检查这些文件和相关调用路径。\n\n' + changedPaths(git));
				})}><Check size={14} />生成验证清单</button>
			</div>
			{#if workspace}
				<p class="muted">{workspace.branch || '分离 HEAD'} · {workspace.files.length} 处改动 · {workspace.files.filter((f) => f.conflicted).length} 处冲突</p>
				<details><summary>查看改动路径</summary><pre>{changedPaths(workspace)}</pre></details>
			{/if}
		</section>

		<section aria-labelledby="assist-share">
			<h3 id="assist-share"><Waypoints size={15} />断点与模型协作</h3>
			<label for="codex-handoff-note">交接笔记</label>
			<textarea id="codex-handoff-note" bind:value={note} placeholder="输入进度、下一步和需要核对的内容" rows="5" maxlength="7000"></textarea>
			<div class="actions">
				<button type="button" onclick={() => { note = [note.trim(), jobDetails()].filter(Boolean).join('\n\n').slice(0, 7000); }}>带入近期记录</button>
				<button type="button" disabled={!!pending || !note.trim()} onclick={() => apply('checkpoint')}>保存断点</button>
				<button type="button" disabled={!data.checkpoint} onclick={() => {
					if (data.checkpoint) onDraft('从这个断点继续，先核对当前进度。\n\n' + data.checkpoint.text + (data.checkpoint.command ? '\n\n上次命令：' + data.checkpoint.command : ''));
				}}>从断点继续</button>
				<button type="button" disabled={!!pending || !note.trim()} onclick={() => apply('share')}>写入共享上下文</button>
				<button type="button" onclick={exportRecord}><Download size={14} />导出工作记录</button>
			</div>
			{#if data.checkpoint}<p class="muted">断点保存于 {new Date(data.checkpoint.createdAt).toLocaleString('zh-CN')}</p>{/if}
			<div class="actions">
				<label for="codex-handoff-worker">交接模型</label>
				<select id="codex-handoff-worker" bind:value={worker} disabled={!!pending}>
					<option value="deepseek-v4-1-flash">DeepSeek</option>
					<option value="antigravity">Antigravity</option>
					<option value="codex-worker">Codex 执行节点</option>
				</select>
				<button type="button" disabled={!!pending || !note.trim()} onclick={() => apply('handoff')}>交给一个模型核对</button>
				<button type="button" disabled={!!pending || !note.trim()} onclick={() => apply('review')}>发起交叉复核</button>
			</div>
			<p class="muted">提交所填笔记。交叉复核使用两个独立模型，由 Codex 汇总。</p>
		</section>

		{#if pending}<p class="muted" role="status">正在处理…</p>{/if}
		{#if message}<p role="status">{message}</p>{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}

		{#if data.work.length}
			<section aria-labelledby="assist-results">
				<h3 id="assist-results">协作记录 <button type="button" aria-label="刷新协作记录" disabled={!!pending} onclick={() => run('refresh', (token) => refresh(context.threadId, token))}><RefreshCw size={13} /></button></h3>
				{#each data.work as job (job.clientId)}
					<details>
						<summary>{job.title} · {labels[job.status] ?? job.status}</summary>
						{#if job.model}<p class="muted">{job.model}{#if job.effort} · {job.effort}{/if}</p>{/if}
						{#if job.error}<p class="error">{job.error}</p>{/if}
						{#if job.output}
							<div class="work-output">{@html renderContent(publicText(job.output))}</div>
							<button type="button" onclick={() => onDraft('请结合当前对话核对这份协作结果。\n\n' + publicText(job.output))}>带回对话</button>
						{/if}
						{#if job.id}<a href={(job.kind === 'review' ? '/dashboard?review=' : '/tasks/') + encodeURIComponent(job.id)}>执行详情</a>{/if}
					</details>
				{/each}
			</section>
		{/if}
	{/if}
</div>

<style>
	.assist { display:grid; gap:14px; padding:12px; font-size:12px; }
	section { display:grid; gap:9px; padding-bottom:12px; border-bottom:1px solid hsl(var(--border)); }
	h3,.actions,button { display:flex; align-items:center; gap:6px; }
	h3 { font-size:13px; font-weight:650; }
	.actions { flex-wrap:wrap; }
	button,textarea,select { border:1px solid hsl(var(--border)); border-radius:6px; padding:5px 8px; background:hsl(var(--background)); color:inherit; }
	button:hover:enabled { background:hsl(var(--muted)); }
	button:disabled { opacity:.5; }
	textarea { min-height:85px; width:100%; resize:vertical; }
	.muted { color:hsl(var(--muted-foreground)); }
	.error { color:hsl(var(--destructive)); overflow-wrap:anywhere; }
	details { padding:7px 0; }
	summary { cursor:pointer; overflow-wrap:anywhere; }
	pre,.work-output { white-space:pre-wrap; overflow-wrap:anywhere; max-height:320px; overflow:auto; padding:8px; background:hsl(var(--muted)); border-radius:6px; margin:5px 0; }
	a { display:inline-block; margin-top:6px; color:hsl(var(--primary)); text-decoration:underline; }
</style>
