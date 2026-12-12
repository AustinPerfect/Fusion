<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { CalendarClock, ChevronDown, History, Pause, Pencil, Play, Plus, Save, Timer, X } from '@lucide/svelte';

	type Schedule = {
		id: string; name: string; title: string; description: string | null; enabled: boolean; run_count: number;
		schedule_type: 'cron' | 'once'; cron: string; timezone: string; run_at: string | null; next_run: string | null;
		last_run: string | null; conversation_id: string; agent_id: string | null;
	};
	type Run = { id: string; status: string; reason: string; created_at: string; finished_at: string | null; scheduled_at: string; conversation_id: string; error: string | null };
	type Target = { id: string; title: string; projectName?: string | null };
	type Frequency = 'daily' | 'weekly' | 'once' | 'cron';
	const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
	const workers: Record<string, string> = { 'codex-worker': 'Codex', antigravity: 'Antigravity', 'deepseek-v4-1-flash': 'DeepSeek' };
	const states: Record<string, string> = { waiting: '等待对话空闲', dispatching: '投递中', running: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
	const control = 'min-h-9 rounded-md border border-input bg-background px-3 py-2 text-sm';
	const smallButton = 'inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-accent disabled:opacity-50';
	const accentButton = 'inline-flex items-center justify-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50';
	let schedules = $state<Schedule[]>([]), targets = $state<Target[]>([]), runs = $state<Run[]>([]);
	let formOpen = $state(false), editing = $state(''), expanded = $state('');
	let name = $state(''), prompt = $state(''), description = $state(''), frequency = $state<Frequency>('daily');
	let time = $state('09:00'), once = $state(''), days = $state<number[]>([1]), zone = $state(hostZone), rawCron = $state('');
	let conversation = $state(''), selectedTitle = $state(''), worker = $state(''), query = $state('');
	let busy = $state(false), loading = $state(true), error = $state(''), notice = $state('');
	let mounted = false, listVersion = 0, historyVersion = 0, targetVersion = 0;
	let searchTimer: ReturnType<typeof setTimeout>, createKey = '', triggerKey: { id: string; key: string } | null = null;
	const zoneOptions = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [hostZone, 'UTC'];

	async function api<T>(suffix: string, method = 'GET', body?: unknown): Promise<T> {
		const response = await fetch('/api/schedules' + suffix, {
			method, cache: 'no-store',
			...(body == null ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		});
		const payload = await response.json();
		if (!response.ok) throw new Error(payload.error || '定时任务请求失败。');
		return payload;
	}
	async function load() {
		const version = ++listVersion;
		const data = await api<Schedule[]>('?include_completed_once=true');
		if (mounted && version === listVersion) schedules = data;
	}
	async function search(value: string) {
		const version = ++targetVersion;
		try {
			const rows = await api<Target[]>('/targets?q=' + encodeURIComponent(value));
			if (mounted && version === targetVersion) targets = rows;
		} catch (e) { if (mounted && version === targetVersion) error = (e as Error).message; }
	}
	async function history(id: string) {
		const version = ++historyVersion;
		const rows = await api<Run[]>('/' + encodeURIComponent(id) + '/runs');
		if (mounted && version === historyVersion && expanded === id) runs = rows;
	}
	function toggleHistory(id: string) {
		expanded = expanded === id ? '' : id;
		runs = [];
		if (expanded) void history(id).catch((e: Error) => { error = e.message; });
	}
	onMount(() => {
		mounted = true;
		void load().catch((e: Error) => { error = e.message; }).finally(() => { loading = false; });
		void search('');
		if ($page.url.searchParams.has('conversation') || $page.url.searchParams.has('new')) openForm();
		const timer = setInterval(() => {
			if (!document.hidden && !busy) {
				void load().catch((e: Error) => { error = e.message; });
				if (expanded) void history(expanded).catch((e: Error) => { error = e.message; });
			}
		}, 5000);
		return () => { mounted = false; clearInterval(timer); clearTimeout(searchTimer); };
	});

	function parts(value: string, tz: string) {
		const fields = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
		const get = (key: string) => fields.find((f) => f.type === key)?.value ?? '';
		return get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute');
	}
	function dateLabel(value: string, tz: string) { return parts(value, tz).replace('T', ' '); }
	function cronParts(cron: string) {
		const match = /^(\d+) (\d+) \* \* (\*|[0-6](?:,[0-6])*)$/.exec(cron);
		return match ? { time: match[2].padStart(2, '0') + ':' + match[1].padStart(2, '0'), days: match[3] } : null;
	}
	function timing(item: Schedule) {
		if (item.schedule_type === 'once' && item.run_at) return '单次 · ' + dateLabel(item.run_at, item.timezone);
		const fields = cronParts(item.cron);
		if (!fields) return 'Cron · ' + item.cron;
		return (fields.days === '*' ? '每天' : fields.days.split(',').map((v) => '周' + weekdays[Number(v)]).join('、')) + ' ' + fields.time;
	}
	function labelTarget(id: string) { return id === 'conv-codex-main' ? '旧任务记录' : targets.find((entry) => entry.id === id)?.title || id; }
	function openForm(item?: Schedule) {
		editing = item?.id || '';
		formOpen = true;
		name = item?.name || ''; prompt = item?.title || ''; description = item?.description || '';
		zone = item?.timezone || hostZone;
		const fields = cronParts(item?.cron || '');
		frequency = item?.schedule_type === 'once' ? 'once' : item && !fields ? 'cron' : fields && fields.days !== '*' ? 'weekly' : 'daily';
		time = fields?.time || '09:00'; days = fields && fields.days !== '*' ? fields.days.split(',').map(Number) : [1];
		rawCron = item?.cron || '0 9 * * *';
		once = parts(item?.run_at || new Date(Date.now() + 3_600_000).toISOString(), zone);
		conversation = item?.conversation_id || $page.url.searchParams.get('conversation') || '';
		selectedTitle = labelTarget(conversation); worker = item?.agent_id || '';
		createKey = crypto.randomUUID(); query = ''; error = ''; notice = '';
		void search('');
	}
	async function action(fn: () => Promise<void>) {
		if (busy) return;
		busy = true; error = ''; notice = '';
		try { await fn(); await load(); if (expanded) await history(expanded); }
		catch (e) { error = (e as Error).message; }
		finally { busy = false; }
	}
	function save() {
		void action(async () => {
			if (frequency === 'weekly' && !days.length) throw new Error('请至少选择一个星期。');
			const [hour, minute] = time.split(':').map(Number);
			const cron = frequency === 'cron' ? rawCron : [minute, hour, '*', '*', frequency === 'weekly' ? [...days].sort().join(',') : '*'].join(' ');
			const body = {
				name, title: prompt, description, timezone: zone, conversation_id: conversation, agent_id: worker || null,
				schedule_type: frequency === 'once' ? 'once' : 'cron', ...(frequency === 'once' ? { run_at: once } : { cron }),
				...(!editing ? { clientId: createKey } : {}),
			};
			await api(editing ? '/' + editing : '', editing ? 'PATCH' : 'POST', body);
			notice = editing ? '定时任务已更新。' : '定时任务已创建。';
			formOpen = false;
		});
	}
	function trigger(id: string) {
		void action(async () => {
			if (triggerKey?.id !== id) triggerKey = { id, key: crypto.randomUUID() };
			await api('/' + id + '/trigger', 'POST', { clientId: triggerKey.key });
			triggerKey = null; expanded = id; runs = []; notice = '已记录本次运行。';
		});
	}
</script>

<svelte:head><title>定时任务 · Fusion</title></svelte:head>

<div class="workspace-scroll-y h-full overflow-y-auto bg-background">
	<main class="mx-auto max-w-4xl space-y-5 p-4 sm:p-7">
		<header class="flex flex-wrap items-start justify-between gap-3">
			<div><h1 class="text-xl font-semibold tracking-tight">定时任务</h1><p class="mt-1 text-sm text-muted-foreground">Hub 运行时自动执行。离线期间错过的周期会在恢复后合并执行一次。</p></div>
			<button type="button" class={accentButton} onclick={() => openForm()}><Plus size={15}/>新建定时任务</button>
		</header>
		{#if error}<p role="alert" class="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>{/if}
		{#if notice}<p role="status" class="text-sm text-muted-foreground">{notice}</p>{/if}

		{#if formOpen}
			<form class="rounded-xl border border-border bg-card p-4 sm:p-5" onsubmit={(event) => { event.preventDefault(); save(); }}>
				<div class="mb-4 flex items-center justify-between"><h2 class="text-base font-semibold">{editing ? '编辑定时任务' : '新建定时任务'}</h2><button aria-label="关闭表单" type="button" disabled={busy} onclick={() => formOpen = false}><X size={16}/></button></div>
				<div class="grid gap-3 sm:grid-cols-2">
					<label class="grid gap-1.5 text-sm sm:col-span-2">名称<input class={control} required maxlength="160" bind:value={name} placeholder="例如，每周检查未合并改动" /></label>
					<label class="grid gap-1.5 text-sm">频率<select class={control} bind:value={frequency}><option value="daily">每天</option><option value="weekly">每周</option><option value="once">只运行一次</option><option value="cron">自定义 Cron</option></select></label>
					<label class="grid gap-1.5 text-sm">时区<input class={control} list="schedule-timezones" required bind:value={zone}/></label>
					<datalist id="schedule-timezones">{#each zoneOptions as entry}<option value={entry}></option>{/each}</datalist>
					{#if frequency === 'once'}
						<label class="grid gap-1.5 text-sm">运行日期和时间<input class={control} type="datetime-local" required bind:value={once}/></label>
					{:else if frequency === 'cron'}
						<label class="grid gap-1.5 text-sm">五字段 Cron<input class={control} required bind:value={rawCron} placeholder="0 9 * * 1-5"/></label>
					{:else}
						<label class="grid gap-1.5 text-sm">运行时间<input class={control} type="time" required bind:value={time}/></label>
					{/if}
					{#if frequency === 'weekly'}
						<fieldset class="grid gap-1"><legend class="mb-1 text-sm">运行日</legend><div class="flex flex-wrap gap-1">{#each [1, 2, 3, 4, 5, 6, 0] as day}<label class="flex items-center gap-1 rounded border border-border px-1.5 py-1 text-xs"><input type="checkbox" bind:group={days} value={day}/>周{weekdays[day]}</label>{/each}</div></fieldset>
					{/if}
					<label class="grid gap-1.5 text-sm">执行模型<select class={control} bind:value={worker}><option value="">跟随对话主控</option>{#each Object.entries(workers) as [id, label]}<option value={id}>{label}</option>{/each}</select></label>
					<div class="grid gap-1.5 sm:col-span-2">
						<label class="grid gap-1.5 text-sm">目标对话
							<select required class={control} bind:value={conversation} onchange={() => selectedTitle = labelTarget(conversation)}>
								{#if !targets.some((row) => row.id === conversation)}<option value={conversation}>{selectedTitle || conversation || '选择接收结果的对话'}</option>{/if}
								{#each targets as row}<option value={row.id}>{row.projectName ? row.projectName + ' / ' : ''}{row.title}</option>{/each}
							</select>
						</label>
						<input aria-label="搜索目标对话" type="search" class={control} placeholder="按名称搜索其他对话" bind:value={query} oninput={() => { clearTimeout(searchTimer); ++targetVersion; searchTimer = setTimeout(() => void search(query), 160); }}/>
					</div>
					<label class="grid gap-1.5 text-sm sm:col-span-2">任务内容<textarea class={control} rows="3" maxlength="6500" required bind:value={prompt} placeholder={'说明模型到点需要完成什么，可使用 {date} 和 {time}。'}></textarea></label>
					{#if description}<label class="grid gap-1.5 text-sm sm:col-span-2">补充说明<textarea class={control} maxlength="1000" bind:value={description}></textarea></label>{/if}
				</div>
				<div class="mt-4 flex justify-end"><button type="submit" disabled={busy} class={accentButton}><Save size={14}/>{busy ? '保存中…' : '保存任务'}</button></div>
			</form>
		{/if}
		{#if loading}<p class="text-sm text-muted-foreground">正在读取任务…</p>
		{:else if !schedules.length && !formOpen}
			<div class="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground"><CalendarClock size={27} class="mx-auto mb-2"/><p class="text-sm">还没有定时任务。</p></div>
		{/if}
		{#each schedules as item (item.id)}
			{@const done = item.schedule_type === 'once' && item.run_count > 0}
			<article class="space-y-3 rounded-xl border border-border bg-card p-4">
				<header class="flex flex-wrap items-start justify-between gap-2"><div><h2 class="font-semibold">{item.name}</h2><p class="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Timer size={13}/>{timing(item)} · {item.timezone}</p></div>
					<span class="text-xs text-muted-foreground">{done ? '已触发' : item.enabled ? '已启用' : '已暂停'}</span></header>
				<p class="line-clamp-2 whitespace-pre-wrap text-sm">{item.title}</p>
				<p class="text-xs text-muted-foreground">{item.agent_id ? workers[item.agent_id] || item.agent_id : '跟随对话主控'} · <a class="underline" href={'/conversations/' + encodeURIComponent(item.conversation_id) + (item.conversation_id === 'conv-codex-main' ? '?archive=1' : '')}>{labelTarget(item.conversation_id)}</a>{#if item.next_run} · 下次 {dateLabel(item.next_run, item.timezone)}{/if}</p>
				<div class="flex flex-wrap gap-2">
					<button type="button" class={smallButton} disabled={busy || done} onclick={() => trigger(item.id)}><Play size={12}/>立即运行</button>
					{#if !done}
						<button type="button" class={smallButton} disabled={busy} onclick={() => action(async () => { await api('/' + item.id + (item.enabled ? '/disable' : '/enable'), 'POST'); })}>{#if item.enabled}<Pause size={12}/>暂停{:else}<Play size={12}/>启用{/if}</button>
						<button type="button" class={smallButton} disabled={busy} onclick={() => openForm(item)}><Pencil size={12}/>编辑</button>
					{/if}
					<button type="button" class={smallButton} aria-expanded={expanded === item.id} onclick={() => toggleHistory(item.id)}><History size={12}/>运行记录（{item.run_count}）<ChevronDown size={12}/></button>
				</div>
				{#if expanded === item.id}
					<div class="space-y-2 border-t border-border pt-3 text-xs">
						{#each runs as run (run.id)}<div><a class="underline" href={'/conversations/' + encodeURIComponent(run.conversation_id) + (run.conversation_id === 'conv-codex-main' ? '?archive=1' : '')}>{dateLabel(run.created_at, item.timezone)}</a> · {run.reason === 'manual' ? '手动' : '按时调度'} · {states[run.status] || run.status}{#if run.error}<p class="mt-1 text-destructive">{run.error}</p>{/if}</div>
						{:else}<p class="text-muted-foreground">暂无运行记录。</p>{/each}
					</div>
				{/if}
			</article>
		{/each}
	</main>
</div>
