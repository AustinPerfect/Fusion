<script lang="ts">
	import type { Component } from 'svelte';
	import { Circle, Diamond, Frame, Hand, Maximize, Minus, MousePointer2, Pencil, Plus, Redo2, Slash, Spline, Square, StickyNote, Trash2, Type, Undo2 } from '@lucide/svelte';
	import type { DrawingTool } from '$lib/fusion-canvas';

	let { tool, zoom, canUndo, canRedo, canDelete, onTool, onZoom, onFit, onReset, onHistory, onDelete }: {
		tool: DrawingTool; zoom: number; canUndo: boolean; canRedo: boolean; canDelete: boolean;
		onTool: (tool: DrawingTool) => void; onZoom: (delta: number) => void;
		onFit: () => void; onReset: () => void; onHistory: (side: 'undo' | 'redo') => void; onDelete: () => void;
	} = $props();

	const tools: { id: DrawingTool; label: string; hotkey: string; icon: Component }[] = [
		{ id: 'select', label: '选择', hotkey: 'V', icon: MousePointer2 },
		{ id: 'hand', label: '平移', hotkey: 'H', icon: Hand },
		{ id: 'note', label: '便签', hotkey: 'N', icon: StickyNote },
		{ id: 'text', label: '文字', hotkey: 'T', icon: Type },
		{ id: 'rectangle', label: '矩形', hotkey: 'R', icon: Square },
		{ id: 'ellipse', label: '椭圆', hotkey: 'O', icon: Circle },
		{ id: 'diamond', label: '菱形', hotkey: 'D', icon: Diamond },
		{ id: 'frame', label: '画框', hotkey: 'F', icon: Frame },
		{ id: 'pen', label: '画笔', hotkey: 'P', icon: Pencil },
		{ id: 'line', label: '直线', hotkey: 'L', icon: Slash },
		{ id: 'arrow', label: '连线', hotkey: 'C', icon: Spline },
	];
</script>

<div class="canvas-toolbar" role="toolbar" aria-label="画布工具栏" data-fusion-canvas-toolbar>
	<div role="group" aria-label="绘制工具" class="tool-group tool-drawing">
		{#each tools as option (option.id)}
			{@const Icon = option.icon}
			<button type="button" onclick={() => onTool(option.id)} aria-pressed={tool === option.id}
				aria-label={option.label} title={option.label + ' · ' + option.hotkey}>
				<Icon size={16} aria-hidden="true" />
			</button>
		{/each}
	</div>
	<div role="group" aria-label="撤销和删除" class="tool-group">
		<button type="button" onclick={() => onHistory('undo')} disabled={!canUndo} aria-label="撤销画布改动" title="撤销 · ⌘Z"><Undo2 size={16} /></button>
		<button type="button" onclick={() => onHistory('redo')} disabled={!canRedo} aria-label="重做画布改动" title="重做 · ⇧⌘Z"><Redo2 size={16} /></button>
		<button type="button" onclick={onDelete} disabled={!canDelete} aria-label="删除选中对象" title="删除所选"><Trash2 size={15} /></button>
	</div>
	<div role="group" aria-label="视图缩放" class="tool-group">
		<button type="button" onclick={() => onZoom(-.15)} disabled={zoom <= .25} aria-label="缩小" title="缩小"><Minus size={15} /></button>
		<button type="button" class="zoom-value" onclick={onReset} aria-label="重置视图" title="重置视图">{Math.round(zoom * 100)}%</button>
		<button type="button" onclick={() => onZoom(.15)} disabled={zoom >= 2.4} aria-label="放大" title="放大"><Plus size={15} /></button>
		<button type="button" onclick={onFit} aria-label="适配内容" title="适配内容"><Maximize size={15} /></button>
	</div>
</div>

<style>
	.canvas-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 6px; min-width: 0; }
	.tool-group { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 2px; padding: 3px; border: 1px solid hsl(var(--border)); border-radius: 9px; background: hsl(var(--card)); }
	.tool-drawing { flex-shrink: 1; flex-wrap: wrap; }
	button { width: 27px; height: 27px; display: inline-grid; flex: none; place-items: center; color: hsl(var(--muted-foreground)); border-radius: 5px; }
	button:hover:not(:disabled) { background: hsl(var(--accent)); color: hsl(var(--foreground)); }
	button[aria-pressed='true'] { background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); }
	button:disabled { opacity: .34; }
	.zoom-value { width: 43px; color: hsl(var(--foreground)); font-size: 11px; font-variant-numeric: tabular-nums; }
	@media (max-width: 560px) {
		.tool-drawing { width: 100%; }
		button { width: 26px; }
	}
</style>
