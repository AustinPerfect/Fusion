<script lang="ts">
	import { ArrowUp, Copy, Layers, Lock, MousePointer2, Scan, Sparkles, Unlock } from '@lucide/svelte';
	import { colors, runActive, shapeNames, tones, workerNames } from '$lib/fusion-canvas';
	import type { CanvasAction, CanvasBoard, CanvasEdit, CanvasLink, CanvasPointer, CanvasShape } from '$lib/fusion-canvas';

	let {
		board, tab, selected, chosenLink, busy, pointers, pointerLimit, following, simulation, showCursors,
		worker = $bindable(), prompt = $bindable(), scope = $bindable(),
		onTab, onApply, onChoose, onCenter, onDuplicate, onFitSelection, onFollow, onSimulate, onToggleCursors, onDraw, onCancel,
	}: {
		board: CanvasBoard; tab: 'ai' | 'objects'; selected: CanvasShape[]; chosenLink?: CanvasLink; busy: boolean;
		pointers: CanvasPointer[]; pointerLimit: number; following: string; simulation: boolean; showCursors: boolean;
		worker: string; prompt: string; scope: 'canvas' | 'selection';
		onTab: (value: 'ai' | 'objects') => void; onApply: (actions: CanvasAction[]) => void;
		onChoose: (id: string, extend: boolean) => void; onCenter: (event: CanvasEdit) => void; onDuplicate: () => void; onFitSelection: () => void;
		onFollow: (id: string) => void; onSimulate: (count: number) => void; onToggleCursors: () => void;
		onDraw: () => void; onCancel: (id: string) => void;
	} = $props();

	let requestedPointers = $state(32);
	const item = $derived(selected.length === 1 ? selected[0] : undefined);
	const ids = $derived(new Set(selected.map((item) => item.id)));
	const unlocked = $derived(selected.filter((item) => !item.locked));
	const model = $derived(board.models.find((entry) => entry.id === worker));
	const canDraw = $derived(!busy && !!prompt.trim() && !!model?.available
		&& !board.runs.some((run) => run.worker === worker && runActive(run))
		&& (scope !== 'selection' || selected.length > 0 || !!chosenLink));
	const statuses: Record<string, string> = { queued: '准备中', running: '绘制中', completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
	const edits: Record<string, string> = { add: '添加', update: '修改', connect: '连接', updateLink: '连线', remove: '移除', order: '层级', arrange: '排版', undo: '撤销', redo: '重做' };
	const alignments = [{ id: 'left', label: '左对齐' }, { id: 'center', label: '水平居中' }, { id: 'right', label: '右对齐' },
		{ id: 'top', label: '顶对齐' }, { id: 'middle', label: '垂直居中' }, { id: 'bottom', label: '底对齐' },
		{ id: 'spread-x', label: '横向分布' }, { id: 'spread-y', label: '纵向分布' }, { id: 'grid', label: '网格排版' }];
	const dimensions = [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }, { id: 'width', label: '宽' }, { id: 'height', label: '高' }] as const;
	let textVersion: number | undefined;
	let textEditor = $state<HTMLTextAreaElement>();

	export function focusText() { textEditor?.focus(); }

	function update(patch: Record<string, unknown>, items = unlocked) {
		if (items.length) onApply(items.map(({ id, version }) => ({ op: 'update', id, version, ...patch })));
	}

	function updateLink(patch: Partial<CanvasLink>) {
		if (chosenLink) onApply([{ op: 'updateLink', id: chosenLink.id, version: chosenLink.version, ...patch }]);
	}

	function arrange(op: 'arrange' | 'order', mode: string) {
		onApply([{ op, mode, items: unlocked.map(({ id, version }) => ({ id, version })) }]);
	}
</script>

<aside class="canvas-inspector" aria-label="画布协作面板">
	<div class="inspector-tabs" role="group" aria-label="画布侧栏">
		<button type="button" aria-pressed={tab === 'ai'} onclick={() => onTab('ai')}><Sparkles size={14} />AI 绘制</button>
		<button type="button" aria-pressed={tab === 'objects'} onclick={() => onTab('objects')}><Layers size={14} />对象</button>
	</div>

	{#if tab === 'ai'}
		<form class="inspector-section" onsubmit={(event) => { event.preventDefault(); onDraw(); }}>
			<label class="section-title" for="fusion-drawing-task">请模型绘制</label>
			<textarea id="fusion-drawing-task" bind:value={prompt} rows="4" maxlength="1800" aria-label="画布任务"
				placeholder="把这些便签整理成流程图，并给分支加标签…"></textarea>
			<div class="form-grid">
				<label><span>模型</span><select aria-label="绘制模型" bind:value={worker}>
					{#each board.models as entry (entry.id)}
						<option value={entry.id} disabled={!entry.available}>{entry.name}</option>
					{/each}
				</select></label>
				<label><span>范围</span><select aria-label="AI 绘制范围" bind:value={scope}>
					<option value="canvas">整张画布</option>
					<option value="selection" disabled={!selected.length && !chosenLink}>当前选区</option>
				</select></label>
			</div>
			<div class="prompt-bottom">
				<span title={model?.model}>{model?.model ?? ''}</span>
				<button type="submit" class="primary" disabled={!canDraw}><ArrowUp size={15} />绘制</button>
			</div>
		</form>

		<section class="inspector-section">
			<div class="section-heading">
				<h3><MousePointer2 size={14} />并行指针</h3>
				<span class="pointer-count" aria-label="画布指针数量">{pointers.length} / {pointerLimit}</span>
			</div>
			<label class="form-row">
				<span>跟随</span>
				<select aria-label="跟随画布指针" value={following} onchange={(event) => onFollow(event.currentTarget.value)}>
					<option value="">自由浏览</option>
					{#each pointers as pointer (pointer.id)}
						<option value={pointer.id}>{pointer.name}</option>
					{/each}
				</select>
			</label>
			<div class="pointer-settings">
				<button type="button" class="quiet" aria-pressed={showCursors} onclick={onToggleCursors}>{showCursors ? '隐藏指针' : '显示指针'}</button>
				<select aria-label="演练指针数" bind:value={requestedPointers} disabled={simulation}>
					{#each [8, 32, 80, pointerLimit] as count (count)}
						<option value={count}>{count} 个</option>
					{/each}
				</select>
				<button type="button" class="quiet" onclick={() => onSimulate(simulation ? 0 : requestedPointers)}>{simulation ? '停止演练' : '演练'}</button>
			</div>
		</section>

		{#if board.runs.length}
			<section class="inspector-section">
				<h3>绘制记录</h3>
				<ul class="activity-list" aria-label="画布任务记录">
					{#each board.runs.slice(0, 12) as run (run.id)}
						<li>
							<div class="run-heading"><strong>{workerNames[run.worker] ?? run.worker}</strong><span>{statuses[run.status] ?? run.status}</span>
								{#if runActive(run)}
									<button type="button" class="text-button" onclick={() => onCancel(run.id)}>停止</button>
								{:else if run.delegationId}
									<a href={'/tasks/' + encodeURIComponent(run.delegationId)}>记录</a>
								{/if}
							</div>
							<p title={run.prompt}>{run.error || run.summary || run.prompt}</p>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if board.events.length}
			<details class="inspector-section">
				<summary>对象改动</summary>
				<ol class="activity-list">
					{#each board.events.slice(-20).reverse() as event (event.id)}
						<li><button class="activity-button" type="button" disabled={event.x == null} onclick={() => onCenter(event)}>
							{event.name} · {edits[event.action] ?? event.action} · {event.label}
						</button></li>
					{/each}
				</ol>
			</details>
		{/if}
	{:else}
		{#if selected.length || chosenLink}
			<section class="inspector-section">
				<div class="section-heading">
					<h3>{chosenLink ? '连线' : item ? shapeNames[item.kind] : selected.length + ' 个对象'}</h3>
					{#if selected.length}
						<div class="icon-actions">
							<button type="button" class="icon-button" aria-label="适配选区" title="适配选区" onclick={onFitSelection}><Scan size={14} /></button>
							<button type="button" class="icon-button" aria-label="复制选中对象" title="复制选中对象" disabled={busy} onclick={onDuplicate}><Copy size={14} /></button>
							<button type="button" class="icon-button" aria-label={unlocked.length ? '锁定选区' : '解锁选区'}
								title={unlocked.length ? '锁定选区' : '解锁选区'} disabled={busy}
								onclick={() => update({ locked: !unlocked.length }, unlocked.length ? unlocked : selected)}>
								{#if unlocked.length}<Lock size={14} />{:else}<Unlock size={14} />{/if}
							</button>
						</div>
					{/if}
				</div>
				{#if item}
					<div class="form-grid geometry">
						{#each dimensions as dimension (dimension.id)}
							<label><span>{dimension.label}</span><input type="number" value={item[dimension.id]}
								aria-label={'对象' + dimension.label} min="0" disabled={busy || !!item.locked}
								onchange={(event) => update({ [dimension.id]: event.currentTarget.valueAsNumber })} /></label>
						{/each}
					</div>
					{#if item.kind !== 'path'}
						{#key item.id}
							<form onsubmit={(event) => {
								event.preventDefault();
								const text = new FormData(event.currentTarget).get('shape-text');
								onApply([{ op: 'update', id: item.id, version: textVersion ?? item.version, text }]);
								textVersion = undefined;
							}}>
								<textarea bind:this={textEditor} name="shape-text" aria-label="对象文字" value={item.text} rows="3"
									placeholder="输入文字" maxlength="1600" disabled={!!item.locked}
									onfocus={() => { textVersion = item.version; }}></textarea>
								<button type="submit" class="quiet" disabled={busy || !!item.locked}>保存文字</button>
							</form>
						{/key}
					{/if}
				{:else if chosenLink}
					{#key chosenLink.id}
						<form onsubmit={(event) => {
							event.preventDefault();
							const label = new FormData(event.currentTarget).get('link-label');
							if (typeof label === 'string') updateLink({ label });
						}}>
							<label class="form-row"><span>标签</span><input name="link-label" aria-label="连线标签" maxlength="180" value={chosenLink.label ?? ''} /></label>
							<button type="submit" class="quiet" disabled={busy}>保存标签</button>
						</form>
					{/key}
					<div class="form-grid">
						<label><span>路径</span><select aria-label="连线路径" value={chosenLink.route ?? 'straight'}
							disabled={busy} onchange={(event) => updateLink({ route: event.currentTarget.value as CanvasLink['route'] })}>
							<option value="straight">直线</option><option value="elbow">折线</option><option value="curve">曲线</option>
						</select></label>
						<label><span>箭头</span><select aria-label="连线箭头" value={chosenLink.head ?? 'end'}
							disabled={busy} onchange={(event) => updateLink({ head: event.currentTarget.value as CanvasLink['head'] })}>
							<option value="end">单向</option><option value="both">双向</option><option value="none">无</option>
						</select></label>
					</div>
				{/if}

				<div class="swatches" role="group" aria-label="对象颜色">
					{#each tones as tone (tone.id)}
						<button type="button" aria-label={tone.label} title={tone.label + '色'}
							style:--swatch={tone.fill} style:--swatch-border={tone.line}
							aria-pressed={(chosenLink?.tone ?? item?.tone) === tone.id} disabled={busy || (!chosenLink && !unlocked.length)}
							onclick={() => chosenLink ? updateLink({ tone: tone.id }) : update({ tone: tone.id })}></button>
					{/each}
				</div>

				{#if item || chosenLink}
					<div class="form-grid">
						<label><span>线宽</span><input aria-label="线宽" type="number" min="1" max="16"
							disabled={busy || !!item?.locked} value={chosenLink?.strokeWidth ?? item?.strokeWidth ?? (chosenLink ? 2 : 1)}
							onchange={(event) => chosenLink ? updateLink({ strokeWidth: event.currentTarget.valueAsNumber }) : update({ strokeWidth: event.currentTarget.valueAsNumber })} /></label>
						{#if item && item.kind !== 'path'}
							<label><span>字号</span><input aria-label="对象字号" type="number" min="10" max="84" value={item.fontSize ?? 15}
								disabled={busy || !!item.locked} onchange={(event) => update({ fontSize: event.currentTarget.valueAsNumber })} /></label>
							<label><span>对齐</span><select aria-label="对象文字对齐" value={item.align ?? 'left'} disabled={busy || !!item.locked}
								onchange={(event) => update({ align: event.currentTarget.value })}>
								<option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option>
							</select></label>
						{/if}
					</div>
					<div class="properties-switches">
						{#if item && !['text', 'path'].includes(item.kind)}
							<label><input type="checkbox" checked={item.fill ?? item.kind !== 'frame'} disabled={busy || !!item.locked}
								onchange={(event) => update({ fill: event.currentTarget.checked })} />填充</label>
						{/if}
						{#if chosenLink || item?.kind !== 'text'}
							<label><input type="checkbox" checked={chosenLink?.dashed ?? item?.dashed ?? item?.kind === 'frame'}
								disabled={busy || !!item?.locked}
								onchange={(event) => chosenLink ? updateLink({ dashed: event.currentTarget.checked }) : update({ dashed: event.currentTarget.checked })} />虚线</label>
						{/if}
					</div>
				{/if}

				{#if selected.length}
					<div class="arrange-controls" role="group" aria-label="对象层级与分组">
						<button type="button" disabled={busy || !unlocked.length} onclick={() => arrange('order', 'front')}>置顶</button>
						<button type="button" disabled={busy || !unlocked.length} onclick={() => arrange('order', 'back')}>置底</button>
						<button type="button" disabled={busy || unlocked.length < 2} onclick={() => update({ group: crypto.randomUUID() })}>编组</button>
						<button type="button" disabled={busy || !unlocked.some((row) => row.group)} onclick={() => update({ group: null })}>解组</button>
					</div>
					{#if unlocked.length >= 2}
						<div class="arrange-controls" role="group" aria-label="批量排版">
							{#each alignments as option (option.id)}
								<button type="button" disabled={busy} onclick={() => arrange('arrange', option.id)}>{option.label}</button>
							{/each}
						</div>
					{/if}
					<button type="button" class="text-button scope-action" onclick={() => { scope = 'selection'; onTab('ai'); }}>
						<Sparkles size={13} />让 AI 修改选区
					</button>
				{/if}
			</section>
		{/if}

		<section class="inspector-section">
			<div class="section-heading"><h3><Layers size={14} />图层</h3><span>{board.objects.length + board.links.length}</span></div>
			{#if !board.objects.length}
				<p class="empty-text">添加对象后，可在这里选择图层。</p>
			{:else}
				<ul class="layer-list" aria-label="画布图层">
					{#each [...board.objects].reverse() as row (row.id)}
						<li><button type="button" aria-pressed={ids.has(row.id)} data-layer-id={row.id}
							onclick={(event) => onChoose(row.id, event.shiftKey || event.metaKey || event.ctrlKey)}>
							<i style:background={colors[row.tone].line}></i>
							<span>{row.text.split('\n')[0] || shapeNames[row.kind]}</span>
							{#if row.locked}<Lock size={12} aria-label="已锁定" />{/if}
						</button></li>
					{/each}
					{#each board.links as link (link.id)}
						<li><button type="button" aria-pressed={chosenLink?.id === link.id} data-layer-id={link.id}
							onclick={() => onChoose(link.id, false)}><Scan size={12} /><span>{link.label || '连线'}</span></button></li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
</aside>

<style>
	.canvas-inspector { flex: 0 0 280px; min-height: 0; min-width: 0; overflow: auto; border-left: 1px solid hsl(var(--border)); background: hsl(var(--background)); scrollbar-width: thin; }
	.inspector-tabs { display: flex; position: sticky; top: 0; gap: 4px; padding: 9px 12px; border-bottom: 1px solid hsl(var(--border)); background: hsl(var(--background)); z-index: 2; }
	.inspector-tabs button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: 1; min-height: 30px; padding: 0 8px; border-radius: 7px; color: hsl(var(--muted-foreground)); font-size: 12px; }
	.inspector-tabs button[aria-pressed='true'] { background: hsl(var(--accent)); color: hsl(var(--foreground)); font-weight: 630; }
	.inspector-section { padding: 14px; border-bottom: 1px solid hsl(var(--border)); }
	.inspector-section :is(h3, .section-title) { display: flex; gap: 6px; align-items: center; font-size: 13px; font-weight: 650; }
	.section-heading, .prompt-bottom, .form-row, .pointer-settings, .icon-actions, .run-heading { display: flex; gap: 7px; align-items: center; }
	.section-heading, .prompt-bottom { justify-content: space-between; }
	.section-heading > span, .prompt-bottom > span, .form-row > span, .form-grid label span { color: hsl(var(--muted-foreground)); font-size: 11px; }
	.prompt-bottom > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.form-row { margin-top: 8px; }
	.form-row > span { flex: 0 0 31px; }
	.form-row :is(input, select) { flex: 1; }
	.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; margin-top: 8px; }
	.form-grid label { display: flex; align-items: center; gap: 5px; min-width: 0; }
	.form-grid label span { flex: none; }
	textarea, select, input[type='number'], input:not([type]) { width: 100%; min-width: 0; padding: 5px 7px; border: 1px solid hsl(var(--border)); border-radius: 6px; background: hsl(var(--card)); font-size: 12px; }
	textarea { display: block; margin: 7px 0; resize: vertical; }
	.prompt-bottom { margin-top: 9px; }
	.primary, .quiet, .arrange-controls button { min-height: 26px; padding: 4px 7px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid hsl(var(--border)); border-radius: 6px; background: hsl(var(--card)); font-size: 11px; white-space: nowrap; }
	.primary { padding-inline: 9px; background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); border-color: transparent; }
	.quiet:hover:not(:disabled), .arrange-controls button:hover:not(:disabled), .icon-button:hover { background: hsl(var(--accent)); }
	.primary:disabled, button:disabled { opacity: .48; }
	.pointer-count { font-variant-numeric: tabular-nums; }
	.pointer-settings { margin-top: 8px; }
	.pointer-settings select { flex: 1; }
	.swatches, .arrange-controls, .properties-switches { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
	.swatches button { width: 21px; height: 21px; border-radius: 50%; background: var(--swatch); border: 1px solid var(--swatch-border); }
	.swatches button[aria-pressed='true'] { outline: 1px solid hsl(var(--ring)); outline-offset: 2px; }
	.properties-switches label { display: inline-flex; gap: 4px; align-items: center; font-size: 11px; }
	.properties-switches input { accent-color: hsl(var(--primary)); }
	.icon-button { display: grid; width: 25px; height: 25px; place-items: center; border-radius: 5px; }
	.text-button, .run-heading a { color: hsl(var(--primary)); font-size: 11px; }
	.scope-action { display: inline-flex; align-items: center; gap: 4px; margin-top: 12px; }
	.activity-list, .layer-list { margin-top: 7px; }
	.activity-list li { border-top: 1px solid hsl(var(--border)); padding: 6px 0; font-size: 11px; overflow-wrap: anywhere; }
	.run-heading a, .run-heading button { margin-left: auto; }
	.run-heading span, .activity-list p, .empty-text { color: hsl(var(--muted-foreground)); }
	.activity-list p, .empty-text { margin-top: 4px; font-size: 11px; }
	.activity-button, summary { text-align: left; cursor: pointer; font-size: 12px; }
	.layer-list button { width: 100%; display: flex; align-items: center; gap: 7px; min-height: 27px; padding: 3px 7px; border-radius: 5px; text-align: left; font-size: 11px; }
	.layer-list button:hover, .layer-list button[aria-pressed='true'] { background: hsl(var(--accent)); }
	.layer-list button span { min-width: 0; flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	.layer-list button i { width: 7px; height: 7px; flex: none; border-radius: 2px; }
	@media (max-width: 790px) {
		.canvas-inspector { flex: 0 0 auto; max-height: 40%; border-left: 0; border-top: 1px solid hsl(var(--border)); }
	}
</style>
