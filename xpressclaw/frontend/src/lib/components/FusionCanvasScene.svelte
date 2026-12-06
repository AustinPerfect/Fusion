<script lang="ts">
	import { Lock, MousePointer2 } from '@lucide/svelte';
	import { colors, diamondPoints, linkPath, shapeNames, strokePath } from '$lib/fusion-canvas';
	import type { CanvasLink, CanvasPointer, CanvasShape, Point, Rect } from '$lib/fusion-canvas';

	let { width, height, shapes, links, picked, pickedLink, connectFrom, pointers, following, preview, marquee, locked, onKeyboardPick }: {
		width: number; height: number; shapes: CanvasShape[]; links: CanvasLink[]; picked: Set<string>; pickedLink: string; connectFrom: string;
		pointers: CanvasPointer[]; following: string; preview?: (Rect & { points?: Point[] }); marquee?: Rect; locked: boolean;
		onKeyboardPick: (id: string) => void;
	} = $props();

	const byId = $derived(new Map(shapes.map((item) => [item.id, item])));
	const frames = $derived(shapes.filter((item) => item.kind === 'frame'));
	const ordinary = $derived(shapes.filter((item) => item.kind !== 'frame'));
	const resize = $derived(picked.size === 1 && !locked ? byId.get(picked.values().next().value ?? '') : undefined);

	function pointerColor(pointer: CanvasPointer) {
		if (pointer.worker === 'codex-worker') return '#1f765e';
		if (pointer.worker === 'antigravity') return '#8056ba';
		if (pointer.worker === 'deepseek-v4-1-flash') return '#2c61ad';
		let hash = 0;
		for (const char of pointer.id.slice(-12)) hash = (hash * 31 + char.charCodeAt(0)) % 360;
		return 'hsl(' + hash + ' 58% 39%)';
	}
</script>

{#snippet tile(item: CanvasShape, z: number)}
	{@const color = colors[item.tone] ?? colors.slate}
	{@const filled = item.fill ?? !['frame', 'path', 'text'].includes(item.kind)}
	{@const dashed = item.dashed ?? item.kind === 'frame'}
	{@const shapeLabel = item.text.trim().split('\n')[0] || shapeNames[item.kind]}
	{#if item.kind === 'path'}
		{@const d = strokePath(item.points ?? [], item.width, item.height)}
		<svg class="painted-stroke" class:object-picked={picked.has(item.id)} aria-hidden="true"
			style:left={item.x + 'px'} style:top={item.y + 'px'} style:z-index={z}
			width={item.width} height={item.height}>
			<path d={d} stroke={color.line} fill="none" stroke-width={item.strokeWidth ?? 3}
				stroke-dasharray={dashed ? '6 5' : undefined} stroke-linejoin="round" stroke-linecap="round" />
			<path class="hit-stroke" data-shape-id={item.id} d={d} stroke="transparent" stroke-width={Math.max(14, (item.strokeWidth ?? 3) + 8)} fill="none" />
		</svg>
	{:else}
		<button type="button" class="canvas-object" class:object-picked={picked.has(item.id) || connectFrom === item.id}
			data-shape-id={item.id} data-shape-kind={item.kind}
			aria-label={shapeLabel} aria-pressed={picked.has(item.id)} title={shapeLabel}
			onclick={(event) => { if (!event.detail) onKeyboardPick(item.id); }}
			style:left={item.x + 'px'} style:top={item.y + 'px'} style:width={item.width + 'px'} style:height={item.height + 'px'} style:z-index={z}
			style:--shape-line={color.line} style:--shape-fill={filled ? color.fill : 'transparent'}
			style:--stroke-width={(item.strokeWidth ?? 1) + 'px'} style:--stroke-style={dashed ? 'dashed' : 'solid'}
			style:--type-size={(item.fontSize ?? 15) + 'px'} style:--type-align={item.align ?? 'left'}>
			{#if item.kind === 'diamond'}
				<svg class="diamond-geometry" width={item.width} height={item.height} aria-hidden="true">
					<polygon points={diamondPoints(item)} fill={filled ? color.fill : 'none'} stroke={color.line}
						stroke-width={item.strokeWidth ?? 1} stroke-dasharray={dashed ? '6 5' : undefined} />
				</svg>
			{/if}
			<span>{item.text}</span>
			{#if item.locked}<Lock class="object-lock" size={12} aria-label="已锁定" />{/if}
		</button>
	{/if}
{/snippet}

{#each frames as item (item.id)}
	{@render tile(item, 1)}
{/each}

<svg class="canvas-wires" width={width} height={height} aria-hidden="true">
	<defs>
		<marker id="fusion-arrowhead" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
			<path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
		</marker>
	</defs>
	{#each links as link (link.id)}
		{@const from = byId.get(link.from)}
		{@const to = byId.get(link.to)}
		{#if from && to}
			{@const path = linkPath(from, to, link.route)}
			{@const color = (colors[link.tone ?? 'slate'] ?? colors.slate).line}
			<path class="wire" class:wire-picked={pickedLink === link.id} d={path.d} fill="none"
				style:--wire-color={color} stroke-width={link.strokeWidth ?? 2}
				stroke-dasharray={link.dashed ? '6 5' : undefined}
				marker-start={link.head === 'both' ? 'url(#fusion-arrowhead)' : undefined}
				marker-end={link.head !== 'none' ? 'url(#fusion-arrowhead)' : undefined} />
			<path class="hit-stroke wire-hit" data-link-id={link.id} d={path.d} fill="none" stroke="transparent" stroke-width={Math.max(16, (link.strokeWidth ?? 2) + 8)} />
			{#if link.label}
				<text class="wire-label" data-link-id={link.id} x={path.x} y={path.y - 5} text-anchor="middle">{link.label}</text>
			{/if}
		{/if}
	{/each}
</svg>

{#each ordinary as item, index (item.id)}
	{@render tile(item, index + 3)}
{/each}

{#if resize && !resize.locked}
	<button type="button" class="resize-handle" data-resize-id={resize.id}
		style:left={resize.x + resize.width + 'px'} style:top={resize.y + resize.height + 'px'}
		aria-label="拖动调整对象大小" title="拖动调整大小"></button>
{/if}

{#if preview?.points}
	<svg class="preview-ink" width={width} height={height} aria-hidden="true">
		<path d={preview.points.map((point, index) => (index ? 'L ' : 'M ') + point.x + ' ' + point.y).join(' ')}
			fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
	</svg>
{:else if preview}
	<div class="drawing-outcome" aria-hidden="true" style:left={preview.x + 'px'} style:top={preview.y + 'px'}
		style:width={preview.width + 'px'} style:height={preview.height + 'px'}></div>
{/if}

{#if marquee}
	<div class="drawing-outcome marquee" aria-hidden="true" style:left={marquee.x + 'px'} style:top={marquee.y + 'px'}
		style:width={marquee.width + 'px'} style:height={marquee.height + 'px'}></div>
{/if}

<div class="pointer-overlay" aria-hidden="true">
	{#each pointers as pointer (pointer.id)}
		<span class="workspace-pointer" class:followed={following === pointer.id}
			data-canvas-pointer={pointer.id} title={pointer.name} style:--pointer={pointerColor(pointer)}
			style:transform={'translate3d(' + pointer.x + 'px,' + pointer.y + 'px,0)'}>
			<MousePointer2 size={16} fill="currentColor" />
			{#if pointers.length <= 18 || following === pointer.id}<span>{pointer.name}</span>{/if}
		</span>
	{/each}
</div>

<style>
	.canvas-object { position: absolute; display: flex; align-items: flex-start; justify-content: flex-start; padding: 9px 11px; color: #233647; background: var(--shape-fill); border: var(--stroke-width) var(--stroke-style) var(--shape-line); border-radius: 4px; text-align: var(--type-align); font-size: var(--type-size); cursor: inherit; }
	.canvas-object > span { position: relative; width: 100%; max-height: 100%; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; line-height: 1.25; pointer-events: none; }
	.canvas-object[data-shape-kind='note'] { border-radius: 9px; border-color: color-mix(in srgb, var(--shape-fill), var(--shape-line) 34%); box-shadow: 0 2px 6px #172d3912; }
	.canvas-object[data-shape-kind='text'] { background: transparent; color: hsl(var(--foreground)); border-color: transparent; font-weight: 590; }
	.canvas-object[data-shape-kind='frame'] { color: hsl(var(--foreground)); border-radius: 6px; }
	.canvas-object[data-shape-kind='frame'] > span { opacity: .75; }
	.canvas-object[data-shape-kind='ellipse'] { border-radius: 50%; align-items: center; padding: 12px 15px; }
	.canvas-object[data-shape-kind='diamond'] { background: transparent; border: none; align-items: center; padding-inline: 15px; }
	.canvas-object[data-shape-kind='diamond'] > span { width: 66%; margin-inline: auto; }
	.canvas-object.object-picked, .painted-stroke.object-picked { outline: 2px solid hsl(var(--ring)); outline-offset: 2px; }
	.canvas-object :global(.object-lock) { position: absolute; top: 5px; right: 5px; color: var(--shape-line); }
	.diamond-geometry { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
	.painted-stroke, .canvas-wires, .preview-ink { position: absolute; pointer-events: none; overflow: visible; }
	.canvas-wires, .preview-ink { inset: 0; }
	.canvas-wires { z-index: 2; }
	.hit-stroke { pointer-events: stroke; }
	.wire { stroke: var(--wire-color); }
	.wire-picked { stroke: hsl(var(--ring)); }
	.wire-label { fill: hsl(var(--foreground)); font-size: 13px; paint-order: stroke; stroke: hsl(var(--background)); stroke-width: 5px; pointer-events: painted; }
	.preview-ink { z-index: 425; color: hsl(var(--ring)); }
	.resize-handle { position: absolute; z-index: 426; width: 11px; height: 11px; transform: translate(-50%, -50%); background: hsl(var(--background)); border: 1.5px solid hsl(var(--ring)); border-radius: 3px; cursor: nwse-resize; }
	.drawing-outcome { position: absolute; z-index: 424; background: hsl(var(--primary) / .07); border: 1px dashed hsl(var(--ring)); pointer-events: none; border-radius: 3px; }
	.marquee { background: hsl(var(--primary) / .11); }
	.pointer-overlay { position: absolute; z-index: 430; inset: 0; pointer-events: none; }
	.workspace-pointer { position: absolute; left: 0; top: 0; display: inline-flex; align-items: flex-start; gap: 2px; width: max-content; color: var(--pointer); transition: transform 125ms linear; }
	.workspace-pointer > span { margin-top: 13px; border-radius: 4px; padding: 2px 5px; background: var(--pointer); color: white; font-size: 10px; font-weight: 630; white-space: nowrap; }
	.workspace-pointer.followed { filter: drop-shadow(0 0 2px hsl(var(--foreground))); }
	@media (prefers-reduced-motion: reduce) { .workspace-pointer { transition: none; } }
</style>
