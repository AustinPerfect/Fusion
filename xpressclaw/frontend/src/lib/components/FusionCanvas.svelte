<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { ChevronDown, File, GalleryHorizontalEnd, Grid3X3, Layers2, PanelRight, Scan } from '@lucide/svelte';
	import { subscribeLiveUpdates } from '$lib/liveUpdates';
	import { loadComposerTarget, saveComposerTarget } from '$lib/composerDrafts';
	import {
		canvasJson, canvasSvg, clamp, colors, contentBounds, defaultSize, insertion,
		makeStroke, rectFrom, runActive, snap, templates,
	} from '$lib/fusion-canvas';
	import type { CanvasAction, CanvasBoard, CanvasEdit, CanvasPointer, CanvasShape, DrawingTool, Point, Rect, ShapeKind } from '$lib/fusion-canvas';
	import FusionCanvasToolbar from './FusionCanvasToolbar.svelte';
	import FusionCanvasScene from './FusionCanvasScene.svelte';
	import FusionCanvasInspector from './FusionCanvasInspector.svelte';
	import FusionSwarmPreview from './FusionSwarmPreview.svelte';

	type Gesture =
		| { mode: 'move'; pointer: number; start: Point; delta: Point; shapes: CanvasShape[]; target: string }
		| { mode: 'size'; pointer: number; start: Point; delta: Point; shape: CanvasShape; proportional: boolean }
		| { mode: 'mark'; pointer: number; start: Point; current: Point; previous: Set<string> }
		| { mode: 'draw'; pointer: number; start: Point; current: Point; tool: DrawingTool; points: Point[] }
		| { mode: 'pan'; pointer: number; client: Point; scroll: Point };
	type InputPointer = Pick<CanvasPointer, 'name' | 'x' | 'y' | 'intent' | 'objectId'> & { id: string };
	type Clipboard = { objects: CanvasBoard['objects']; links: CanvasBoard['links'] };

	let { conversationId }: { conversationId: string } = $props();
	const endpoint = $derived('/api/fusion/chats/' + encodeURIComponent(conversationId) + '/canvas');
	const settingsKey = $derived('fusion.canvas.' + conversationId);
	const shortcuts: Record<string, DrawingTool> = { v: 'select', h: 'hand', n: 'note', t: 'text', r: 'rectangle', o: 'ellipse', d: 'diamond', f: 'frame', p: 'pen', l: 'line', c: 'arrow' };

	let board = $state<CanvasBoard>();
	let tool = $state<DrawingTool>('select');
	let picked = $state(new Set<string>());
	let pickedLink = $state('');
	let connectFrom = $state('');
	let zoom = $state(1);
	let viewport = $state<HTMLDivElement>();
	let sheet = $state<HTMLDivElement>();
	let inspector = $state<ReturnType<typeof FusionCanvasInspector>>();
	let importField = $state<HTMLInputElement>();
	let camera = $state<Rect>({ x: 0, y: 0, width: 0, height: 0 });
	let gesture = $state<Gesture>();
	let space = $state(false);
	let showCursors = $state(true);
	let snapping = $state(false);
	let showGrid = $state(true);
	let showPanel = $state(true);
	let showSwarm = $state(false);
	let tab = $state<'ai' | 'objects'>('ai');
	let following = $state('');
	let worker = $state('');
	let prompt = $state('');
	let scope = $state<'canvas' | 'selection'>('canvas');
	let busy = $state(false);
	let error = $state('');
	let latestRequest = 0;
	let mounted = false;
	let pendingRun: { worker: string; prompt: string; selection: string; id: string } | undefined;
	let previousClick: { id: string; at: number } | undefined;
	let clipboard: Clipboard | undefined;

	let remotePointers = $state<CanvasPointer[]>([]);
	let streamLimit = $state<number>();
	let simulateCount = $state(0);
	let session = '';
	let simulationSession = '';
	let presence: EventSource | undefined;
	let presenceTimer: ReturnType<typeof setTimeout> | undefined;
	let simulationTimer: ReturnType<typeof setInterval> | undefined;
	let localSending = false;
	let simulationSending = false;
	let presenceDirty = false;
	let simulationStart = 0;
	const local = new Map<number, InputPointer>();

	const selected = $derived(board?.objects.filter((item) => picked.has(item.id)) ?? []);
	const selectedLink = $derived(board?.links.find((link) => link.id === pickedLink));
	const canDelete = $derived(!!selectedLink || selected.some((item) => !item.locked));
	const model = $derived(board?.models.find((entry) => entry.id === worker));
	const pointerLimit = $derived(streamLimit ?? board?.pointerLimit ?? 160);
	const visiblePointers = $derived(remotePointers.filter((pointer) => pointer.session !== session).slice(0, pointerLimit));
	const drawnShapes = $derived.by(() => (board?.objects ?? []).map((item) => {
		const motion = gesture;
		if (motion?.mode === 'move') {
			const original = motion.shapes.find((shape) => shape.id === item.id);
			if (original) return { ...item, x: original.x + motion.delta.x, y: original.y + motion.delta.y };
		}
		if (motion?.mode === 'size' && motion.shape.id === item.id) return { ...item, ...resized(motion) };
		return item;
	}));
	const visibleArea = $derived({ x: camera.x / zoom, y: camera.y / zoom, width: camera.width / zoom, height: camera.height / zoom });
	const marquee = $derived(gesture?.mode === 'mark' ? rectFrom(gesture.start, gesture.current) : undefined);
	const drawing = $derived.by(() => {
		const current = gesture;
		if (current?.mode !== 'draw') return undefined;
		const box = rectFrom(current.start, current.current);
		if (current.tool === 'pen') return { ...box, points: current.points };
		if (current.tool === 'line') return { ...box, points: [current.start, current.current] };
		return box;
	});

	async function request(path = '', body?: unknown): Promise<CanvasBoard> {
		const response = await fetch(endpoint + path, body === undefined
			? { cache: 'no-store' }
			: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
		const data = await response.json();
		if (!response.ok || !Array.isArray(data.objects)) throw new Error(data.error || '暂时无法访问画布。');
		return data;
	}

	function apply(snapshot: CanvasBoard) {
		board = snapshot;
		if (!worker) worker = snapshot.models.find((item) => item.id === snapshot.lead && item.available)?.id
			?? snapshot.models.find((item) => item.available)?.id ?? '';
		const next = new Set(snapshot.objects.filter((item) => picked.has(item.id)).map((item) => item.id));
		if (next.size !== picked.size) picked = next;
		if (pickedLink && !snapshot.links.some((link) => link.id === pickedLink)) pickedLink = '';
	}

	async function load() {
		if (!mounted || busy) return;
		const number = ++latestRequest;
		try {
			const snapshot = await request();
			if (number === latestRequest && !busy) apply(snapshot);
		} catch (caught) {
			if (number === latestRequest && !board) error = (caught as Error).message;
		}
	}

	async function submit(path: string, body: unknown) {
		if (busy || !mounted) return false;
		busy = true;
		latestRequest += 1;
		error = '';
		try {
			const result = await request(path, body);
			if (!mounted) return false;
			apply(result);
			return true;
		} catch (caught) {
			error = (caught as Error).message;
			return false;
		} finally {
			busy = false;
			void load();
		}
	}

	const edit = (actions: CanvasAction[]) => actions.length
		? submit('', { actions, clientId: crypto.randomUUID() })
		: Promise.resolve(false);

	function consumePointers(event: MessageEvent) {
		const frame = JSON.parse(event.data) as { limit: number; pointers: CanvasPointer[] };
		streamLimit = frame.limit;
		remotePointers = frame.pointers;
	}

	async function publish(owner: string, pointers: InputPointer[], ending = false) {
		const response = await fetch(endpoint + '/pointers', {
			method: 'POST', headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ session: owner, pointers }), keepalive: ending,
		}).catch(() => null);
		return response?.ok ?? false;
	}

	function schedulePresence() {
		presenceDirty = true;
		if (presenceTimer || localSending || !mounted) return;
		presenceTimer = setTimeout(async () => {
			presenceTimer = undefined;
			presenceDirty = false;
			localSending = true;
			await publish(session, [...local.values()].slice(0, pointerLimit));
			localSending = false;
			if (!mounted) void publish(session, [], true);
			else if (presenceDirty) schedulePresence();
		}, 65);
	}

	function clearNativePointer(event: PointerEvent) {
		if (local.delete(event.pointerId)) schedulePresence();
	}

	async function simulationFrame() {
		if (!simulateCount || simulationSending || !viewport) return;
		const others = remotePointers.filter((pointer) => pointer.session !== simulationSession).length;
		const count = Math.min(simulateCount, Math.max(0, pointerLimit - others));
		const width = Math.min(visibleArea.width, board?.width ?? visibleArea.width);
		const height = Math.min(visibleArea.height, board?.height ?? visibleArea.height);
		if (!width || !height) return;
		const columns = Math.max(1, Math.ceil(Math.sqrt(count * (width / height))));
		const rows = Math.max(1, Math.ceil(count / columns));
		const phase = (performance.now() - simulationStart) / 650;
		const next = Array.from({ length: count }, (_, index): InputPointer => {
			const harmonic = index * .73 + phase;
			return {
				id: 'pointer-' + (index + 1), name: '演练指针 ' + (index + 1), intent: 'move',
				x: visibleArea.x + (index % columns + .5 + Math.sin(harmonic) * .32) * width / columns,
				y: visibleArea.y + (Math.floor(index / columns) + .45 + Math.cos(harmonic) * .28) * height / rows,
			};
		});
		simulationSending = true;
		await publish(simulationSession, next);
		simulationSending = false;
		if (!simulateCount) void publish(simulationSession, [], true);
	}

	function setSimulation(count: number) {
		clearInterval(simulationTimer);
		simulationTimer = undefined;
		simulateCount = clamp(count, 0, pointerLimit);
		if (!simulateCount) { void publish(simulationSession, [], true); return; }
		local.clear();
		schedulePresence();
		if (!showCursors) toggleCursors();
		simulationStart = performance.now();
		simulationTimer = setInterval(() => void simulationFrame(), 135);
		void simulationFrame();
	}

	onMount(() => {
		mounted = true;
		session = crypto.randomUUID();
		simulationSession = crypto.randomUUID();
		showCursors = loadComposerTarget('fusion.canvas.cursors.' + conversationId) !== 'off';
		snapping = loadComposerTarget(settingsKey + '.snap') === 'on';
		showGrid = loadComposerTarget(settingsKey + '.grid') !== 'off';
		void load();
		const unsubscribe = subscribeLiveUpdates(['conversations', 'tasks'], load);
		presence = new EventSource(endpoint + '/pointers');
		presence.addEventListener('pointers', consumePointers);
		return () => {
			mounted = false;
			latestRequest += 1;
			unsubscribe();
			presence?.close();
			clearTimeout(presenceTimer);
			clearInterval(simulationTimer);
			simulateCount = 0;
			if (local.size || localSending) void publish(session, [], true);
			void publish(simulationSession, [], true);
		};
	});

	function measure() {
		if (viewport) camera = { x: viewport.scrollLeft, y: viewport.scrollTop, width: viewport.clientWidth, height: viewport.clientHeight };
	}

	$effect(() => {
		const node = viewport;
		if (!node) return;
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		node.addEventListener('wheel', wheel, { passive: false });
		measure();
		return () => { observer.disconnect(); node.removeEventListener('wheel', wheel); };
	});

	function wheel(event: WheelEvent) {
		following = '';
		if (!event.ctrlKey && !event.metaKey) return;
		event.preventDefault();
		const bounds = viewport?.getBoundingClientRect();
		if (bounds) setZoom(zoom * Math.exp(-event.deltaY / 420), { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
	}

	function setZoom(value: number, center = { x: camera.width / 2, y: camera.height / 2 }) {
		const next = clamp(Math.round(value * 100) / 100, .25, 2.4);
		const x = (camera.x + center.x) / zoom;
		const y = (camera.y + center.y) / zoom;
		zoom = next;
		void tick().then(() => {
			viewport?.scrollTo(x * next - center.x, y * next - center.y);
			measure();
		});
	}

	function center(point: Point, scale = zoom) {
		void tick().then(() => {
			viewport?.scrollTo(point.x * scale - camera.width / 2, point.y * scale - camera.height / 2);
			measure();
		});
	}

	function focusActivity(event: CanvasEdit) {
		if (event.x != null && event.y != null) {
			following = '';
			center({ x: event.x, y: event.y });
		}
	}

	$effect(() => {
		const pointer = visiblePointers.find((row) => row.id === following);
		if (pointer) center(pointer);
		else if (following) following = '';
	});

	function fit(items = board?.objects ?? []) {
		following = '';
		if (!items.length) { reset(); return; }
		const box = contentBounds(items);
		zoom = clamp(Math.min(1.4, (camera.width - 64) / Math.max(1, box.width), (camera.height - 64) / Math.max(1, box.height)), .25, 2.4);
		center({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, zoom);
	}

	function reset() {
		following = '';
		zoom = 1;
		viewport?.scrollTo(0, 0);
		measure();
	}

	function toggleCursors() {
		showCursors = !showCursors;
		if (!showCursors) following = '';
		saveComposerTarget('fusion.canvas.cursors.' + conversationId, showCursors ? 'on' : 'off');
	}

	function chooseTool(next: DrawingTool) {
		tool = next;
		connectFrom = '';
		gesture = undefined;
		viewport?.focus({ preventScroll: true });
	}

	function clearSelection() {
		picked = new Set();
		pickedLink = '';
	}

	function expanded(id: string, isolate = false): string[] {
		const group = board?.objects.find((item) => item.id === id)?.group;
		return group && !isolate ? (board?.objects.filter((item) => item.group === group).map((item) => item.id) ?? [id]) : [id];
	}

	function chooseObject(id: string, extend: boolean, isolate = false) {
		const next = expanded(id, isolate);
		const set = extend ? new Set(picked) : new Set<string>();
		const removing = extend && next.every((id) => set.has(id));
		for (const key of next) {
			if (removing) set.delete(key);
			else set.add(key);
		}
		picked = set;
		pickedLink = '';
		tab = 'objects';
	}

	function chooseLayer(id: string, extend: boolean) {
		const link = board?.links.find((row) => row.id === id);
		if (link) { chooseLink(id); return; }
		const item = board?.objects.find((row) => row.id === id);
		if (item) {
			chooseObject(item.id, extend, true);
			if (!extend) center({ x: item.x + item.width / 2, y: item.y + item.height / 2 });
		}
	}

	function chooseLink(id: string) {
		picked = new Set();
		pickedLink = id;
		tab = 'objects';
	}

	function keyboardPick(id: string) {
		chooseObject(id, false);
		viewport?.focus({ preventScroll: true });
	}

	function focusText() {
		tab = 'objects';
		showPanel = true;
		void tick().then(() => inspector?.focusText());
	}

	function world(event: PointerEvent): Point {
		const bounds = sheet?.getBoundingClientRect();
		return {
			x: clamp((event.clientX - (bounds?.left ?? 0)) / zoom, 0, board?.width ?? 2400),
			y: clamp((event.clientY - (bounds?.top ?? 0)) / zoom, 0, board?.height ?? 1600),
		};
	}

	function drawPoint(event: PointerEvent) {
		const point = world(event);
		if (snapping && tool !== 'pen') return { x: snap(point.x), y: snap(point.y) };
		return point;
	}

	function capture(event: PointerEvent) {
		viewport?.focus({ preventScroll: true });
		viewport?.setPointerCapture(event.pointerId);
	}

	function beginGesture(event: PointerEvent) {
		if (!board || gesture || !(event.target instanceof Element) || !sheet?.contains(event.target)) return;
		if (event.button !== 0 && event.button !== 1) return;
		following = '';
		const pointer = event.pointerId;
		if (space || tool === 'hand' || event.button === 1) {
			event.preventDefault();
			capture(event);
			gesture = { mode: 'pan', pointer, client: { x: event.clientX, y: event.clientY }, scroll: { x: camera.x, y: camera.y } };
			return;
		}
		if (busy) return;
		const origin = drawPoint(event);
		const target = event.target.closest('[data-shape-id]')?.getAttribute('data-shape-id');
		const resize = event.target.closest('[data-resize-id]')?.getAttribute('data-resize-id');
		const link = event.target.closest('[data-link-id]')?.getAttribute('data-link-id');
		const item = board.objects.find((row) => row.id === (resize ?? target));
		const extend = event.shiftKey || event.metaKey || event.ctrlKey;
		if (tool === 'arrow') {
			const destination = item?.kind === 'path' ? document.elementsFromPoint(event.clientX, event.clientY)
				.map((element) => element.closest('[data-shape-kind]'))
				.find((element) => element && sheet?.contains(element))?.getAttribute('data-shape-id') ?? item.id : item?.id;
			if (destination && connectFrom && connectFrom !== destination) {
				void edit([{ op: 'connect', from: connectFrom, to: destination }]);
				connectFrom = '';
			} else {
				connectFrom = destination ?? '';
			}
			viewport?.focus({ preventScroll: true });
			return;
		}
		if (tool === 'select') {
			if (link && !item) {
				chooseLink(link);
				viewport?.focus({ preventScroll: true });
				return;
			}
			if (item) {
				if (resize && !item.locked) {
					capture(event);
					gesture = { mode: 'size', pointer, start: origin, delta: { x: 0, y: 0 }, shape: item, proportional: event.shiftKey };
					return;
				}
				const already = picked.has(item.id);
				if (!already || extend || event.altKey) chooseObject(item.id, extend, event.altKey);
				if (item.locked || !picked.has(item.id) || extend) return;
				capture(event);
				gesture = { mode: 'move', pointer, start: origin, delta: { x: 0, y: 0 },
					shapes: board.objects.filter((row) => picked.has(row.id) && !row.locked), target: item.id };
				return;
			}
			const previous = extend ? new Set(picked) : new Set<string>();
			if (!extend) clearSelection();
			capture(event);
			gesture = { mode: 'mark', pointer, start: origin, current: origin, previous };
			return;
		}
		capture(event);
		gesture = { mode: 'draw', pointer, start: origin, current: origin, tool, points: [origin] };
	}

	function moveDelta(shapes: CanvasShape[], dx: number, dy: number): Point {
		const box = contentBounds(shapes);
		return {
			x: clamp(snapping ? snap(dx) : Math.round(dx), -box.x, (board?.width ?? 0) - box.x - box.width),
			y: clamp(snapping ? snap(dy) : Math.round(dy), -box.y, (board?.height ?? 0) - box.y - box.height),
		};
	}

	function resized(motion: Extract<Gesture, { mode: 'size' }>) {
		const { shape, delta } = motion;
		const ratio = shape.width / shape.height;
		const minWidth = shape.kind === 'path' ? 1 : 28;
		const minHeight = shape.kind === 'path' ? 1 : 24;
		const maxWidth = (board?.width ?? 2400) - shape.x;
		const maxHeight = (board?.height ?? 1600) - shape.y;
		let width = clamp(shape.width + delta.x, minWidth, maxWidth);
		let height = clamp(shape.height + delta.y, minHeight, maxHeight);
		if (motion.proportional) {
			width = clamp(width, Math.min(maxWidth, minHeight * ratio), Math.min(maxWidth, maxHeight * ratio));
			height = clamp(width / ratio, minHeight, maxHeight);
		}
		return { width: Math.round(width), height: Math.round(height) };
	}

	function motionEnd(event: PointerEvent) {
		if (event.pointerType !== 'mouse') clearNativePointer(event);
		if (gesture?.pointer !== event.pointerId) return;
		const current = gesture;
		gesture = undefined;
		switch (current.mode) {
			case 'move': {
				if (Math.hypot(current.delta.x, current.delta.y) > 1) {
					void edit(current.shapes.map((item) => ({ op: 'update', id: item.id, version: item.version,
						x: item.x + current.delta.x, y: item.y + current.delta.y })));
					previousClick = undefined;
				} else {
					const now = performance.now();
					if (previousClick?.id === current.target && now - previousClick.at < 350 && picked.size === 1) focusText();
					previousClick = { id: current.target, at: now };
				}
				break;
			}
			case 'size':
				if (Math.hypot(current.delta.x, current.delta.y) > 1) void edit([{ op: 'update', id: current.shape.id, version: current.shape.version, ...resized(current) }]);
				break;
			case 'mark': {
				const box = rectFrom(current.start, current.current);
				if (box.width < 3 || box.height < 3) break;
				const next = new Set(current.previous);
				for (const item of board?.objects ?? []) {
					const overlap = item.x <= box.x + box.width && item.y <= box.y + box.height && item.x + item.width >= box.x && item.y + item.height >= box.y;
					const fullyInside = item.x >= box.x && item.y >= box.y && item.x + item.width <= box.x + box.width && item.y + item.height <= box.y + box.height;
					if (item.kind === 'frame' ? fullyInside : overlap) next.add(item.id);
				}
				picked = next;
				if (next.size) tab = 'objects';
				break;
			}
			case 'draw': void commitDrawing(current);
		}
	}

	function motionMove(event: PointerEvent) {
		const point = drawPoint(event);
		const current = gesture?.pointer === event.pointerId ? gesture : undefined;
		const bounds = viewport?.getBoundingClientRect();
		const inside = bounds && event.clientX >= bounds.left && event.clientX <= bounds.right
			&& event.clientY >= bounds.top && event.clientY <= bounds.bottom;
		if (!simulateCount && inside && (current || sheet?.contains(event.target as Node))) {
			const target = (event.target as Element).closest?.('[data-shape-id]')?.getAttribute('data-shape-id');
			const kind = current?.mode === 'draw' ? 'draw' : current?.mode === 'move' || current?.mode === 'size' ? 'move' : 'idle';
			local.set(event.pointerId, { id: 'pointer-' + event.pointerId, name: '协作指针', x: point.x, y: point.y, intent: kind, objectId: target ?? undefined });
			schedulePresence();
		}
		if (!current) return;
		if (current.mode === 'pan') {
			viewport?.scrollTo(current.scroll.x - event.clientX + current.client.x, current.scroll.y - event.clientY + current.client.y);
			return;
		}
		if (current.mode === 'move') current.delta = moveDelta(current.shapes, point.x - current.start.x, point.y - current.start.y);
		if (current.mode === 'size') {
			current.proportional = event.shiftKey;
			current.delta = { x: point.x - current.start.x, y: point.y - current.start.y };
		}
		if (current.mode === 'mark' || current.mode === 'draw') current.current = point;
		if (current.mode === 'draw' && current.tool === 'pen') {
			const last = current.points.at(-1) ?? current.start;
			if (Math.hypot(point.x - last.x, point.y - last.y) >= 1.6) {
				if (current.points.length >= 354) current.points = current.points.filter((_, index) => index % 2 === 0);
				current.points.push(point);
			}
		}
	}

	async function commitDrawing(current: Extract<Gesture, { mode: 'draw' }>) {
		const id = crypto.randomUUID();
		if (current.tool === 'pen' || current.tool === 'line') {
			const points = current.tool === 'line' ? [current.start, current.current] : [...current.points, current.current];
			if (points.length < 2 || (points.length === 2 && Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) < 2)) return;
			const geometry = makeStroke(points);
			if (await edit([{ op: 'add', id, kind: 'path', tone: 'slate', ...geometry }])) picked = new Set([id]);
			return;
		}
		const kind = current.tool as ShapeKind;
		const rect = rectFrom(current.start, current.current);
		const drawn = rect.width >= 16 && rect.height >= 16;
		const dimensions = drawn ? rect : { ...current.start, ...defaultSize(kind) };
		const tone = kind === 'text' || kind === 'frame' ? 'slate' : kind === 'diamond' ? 'sand' : kind === 'note' ? 'mint' : 'blue';
		if (await edit([{ op: 'add', id, kind, tone, text: '', ...dimensions }])) {
			tool = 'select';
			chooseObject(id, false);
			if (kind === 'note' || kind === 'text' || kind === 'frame') focusText();
		}
	}

	function history(side: 'undo' | 'redo') {
		if (!board || !(side === 'undo' ? board.canUndo : board.canRedo)) return;
		void submit('', { [side]: true, revision: board.revision, clientId: crypto.randomUUID() });
	}

	function removeSelection() {
		const rows = selectedLink ? [selectedLink] : selected.filter((item) => !item.locked);
		void edit(rows.map(({ id, version }) => ({ op: 'remove', id, version })));
	}

	function selectedDocument(): Clipboard {
		return { objects: selected, links: board?.links.filter((link) => picked.has(link.from) && picked.has(link.to)) ?? [] };
	}

	async function duplicate(document = selectedDocument(), nearSelection = true) {
		if (!board || !document.objects.length) return;
		const box = contentBounds(document.objects);
		const x = nearSelection ? box.x + 24 : visibleArea.x + 48;
		const y = nearSelection ? box.y + 24 : visibleArea.y + 48;
		const offset = { x: clamp(x, 0, Math.max(0, board.width - box.width)) - box.x, y: clamp(y, 0, Math.max(0, board.height - box.height)) - box.y };
		const next = insertion(document.objects, document.links, offset, true);
		if (await edit(next.actions)) { picked = new Set(next.ids); pickedLink = ''; tab = 'objects'; }
	}

	function keyboard(event: KeyboardEvent) {
		if (event.isComposing || (event.target instanceof HTMLElement && event.target.matches('textarea, input, select, [contenteditable]'))) return;
		const key = event.key.toLowerCase();
		const command = event.metaKey || event.ctrlKey;
		if (command) {
			if (!['a', 'z', 'y', 'd', 'c', 'v'].includes(key)) return;
			event.preventDefault();
			if (key === 'a') { picked = new Set(board?.objects.map((item) => item.id)); pickedLink = ''; tab = 'objects'; }
			if (key === 'z') history(event.shiftKey ? 'redo' : 'undo');
			if (key === 'y') history('redo');
			if (key === 'd') void duplicate();
			if (key === 'c' && selected.length) clipboard = selectedDocument();
			if (key === 'v' && clipboard) void duplicate(clipboard, false);
			return;
		}
		if (key === ' ') { event.preventDefault(); space = true; return; }
		if (key === 'escape') { chooseTool('select'); clearSelection(); return; }
		if (key === 'delete' || key === 'backspace') { event.preventDefault(); removeSelection(); return; }
		if (shortcuts[key] && !event.altKey) { event.preventDefault(); chooseTool(shortcuts[key]); return; }
		if (key === '0') { event.preventDefault(); fit(); return; }
		if (key === 'enter' && selected.length === 1 && !selected[0].locked) { event.preventDefault(); focusText(); return; }
		if (!['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) return;
		const rows = selected.filter((item) => !item.locked);
		if (!rows.length) return;
		event.preventDefault();
		const delta = snapping ? 20 : event.shiftKey ? 10 : 1;
		const shift = moveDelta(rows, key === 'arrowleft' ? -delta : key === 'arrowright' ? delta : 0, key === 'arrowup' ? -delta : key === 'arrowdown' ? delta : 0);
		void edit(rows.map((item) => ({ op: 'update', id: item.id, version: item.version, x: item.x + shift.x, y: item.y + shift.y })));
	}

	async function requestDrawing() {
		if (!prompt.trim() || !model?.available || board?.runs.some((run) => run.worker === worker && runActive(run))) return;
		const content = prompt.trim();
		const selection = [...picked, ...(pickedLink ? [pickedLink] : [])];
		const signature = JSON.stringify([scope, selection]);
		if (pendingRun?.worker !== worker || pendingRun.prompt !== content || pendingRun.selection !== signature) {
			pendingRun = { worker, prompt: content, selection: signature, id: crypto.randomUUID() };
		}
		if (await submit('/runs', { worker, prompt: content, scope, selection, view: visibleArea, clientId: pendingRun.id })) {
			if (prompt.trim() === content) prompt = '';
			pendingRun = undefined;
		}
	}

	async function insertTemplate(template: typeof templates[number]) {
		if (!board) return;
		const box = contentBounds(template.shapes);
		const offset = {
			x: clamp(visibleArea.x + 44, 0, board.width - box.width),
			y: clamp(visibleArea.y + 58, 0, board.height - box.height),
		};
		const next = insertion(template.shapes, template.links, offset);
		if (await edit(next.actions)) {
			picked = new Set(next.ids);
			pickedLink = '';
			tab = 'objects';
			await tick();
			fit(selected);
		}
	}

	function download(format: 'json' | 'svg') {
		if (!board?.objects.length) return;
		const blob = new Blob([format === 'json' ? canvasJson(board) : canvasSvg(board)],
			{ type: format === 'json' ? 'application/json' : 'image/svg+xml' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = 'Fusion-画布.' + format;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 3000);
	}

	async function importBoard(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		try {
			if (file.size > 4_600_000) throw new Error('请选择 4.6 MB 以内的画布 JSON 文件。');
			const parsed = JSON.parse(await file.text());
			if (parsed?.format !== 'fusion-canvas' || parsed.version !== 1 || !Array.isArray(parsed.objects) || !Array.isArray(parsed.links) || !parsed.objects.length) {
				throw new Error('请选择从 Fusion 导出的画布 JSON 文件。');
			}
			const next = insertion(parsed.objects, parsed.links, { x: 0, y: 0 });
			if (await edit(next.actions)) {
				picked = new Set(next.ids);
				pickedLink = '';
				tab = 'objects';
				await tick();
				fit(selected);
			}
		} catch (caught) {
			error = caught instanceof SyntaxError ? '无法读取此画布文件。' : (caught as Error).message;
		}
	}

	function minimapPoint(event: MouseEvent) {
		if (!board) return;
		const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
		following = '';
		center({ x: (event.clientX - bounds.left) / bounds.width * board.width, y: (event.clientY - bounds.top) / bounds.height * board.height });
	}

	function showDemo() {
		setSimulation(0);
		local.clear();
		schedulePresence();
		following = '';
		showSwarm = true;
	}
</script>

<section class="canvas-editor" aria-label="对话画布">
	{#if showSwarm}
		<header class="canvas-head">
			<h2>网页搭建演示</h2>
			<button type="button" class="fusion-toolbar-button" onclick={() => (showSwarm = false)}>返回画布</button>
		</header>
		<FusionSwarmPreview />
	{:else}
		<header class="canvas-head">
			<div class="canvas-title"><Scan size={16} /><h2>对话画布</h2></div>
			<div class="canvas-actions">
				<details class="canvas-menu">
					<summary><Layers2 size={14} />模板<ChevronDown size={12} /></summary>
					<div class="menu-items">
						{#each templates as template (template.name)}
							<button type="button" disabled={!board || busy} onclick={(event) => {
								const menu = event.currentTarget.closest('details');
								if (menu) menu.open = false;
								void insertTemplate(template);
							}}>{template.name}</button>
						{/each}
					</div>
				</details>
				<details class="canvas-menu">
					<summary><File size={14} />文件<ChevronDown size={12} /></summary>
					<div class="menu-items">
						<button type="button" disabled={!board || busy} onclick={() => importField?.click()}>导入画布 JSON</button>
						<button type="button" disabled={!board?.objects.length} onclick={() => download('json')}>导出画布 JSON</button>
						<button type="button" disabled={!board?.objects.length} onclick={() => download('svg')}>导出 SVG</button>
					</div>
				</details>
				<input type="file" bind:this={importField} accept=".json,application/json" aria-label="选择画布 JSON" hidden onchange={importBoard} />
				<button type="button" class="canvas-head-button" aria-label="网页搭建演示" title="网页搭建演示" onclick={showDemo}><GalleryHorizontalEnd size={15} /><span>网页演示</span></button>
				<button type="button" class="canvas-head-button panel-button" aria-label="画布侧栏" aria-expanded={showPanel} title="显示或隐藏画布侧栏" onclick={() => (showPanel = !showPanel)}>
					<PanelRight size={16} />
				</button>
			</div>
		</header>
		<div class="canvas-top-tools">
			<FusionCanvasToolbar {tool} {zoom} canUndo={Boolean(board?.canUndo) && !busy} canRedo={Boolean(board?.canRedo) && !busy}
				canDelete={canDelete && !busy} onTool={chooseTool} onZoom={(delta) => setZoom(zoom + delta)}
				onFit={() => fit()} onReset={reset} onHistory={history} onDelete={removeSelection} />
			<div class="view-switches" role="group" aria-label="对齐辅助">
				<button type="button" class="canvas-head-button" aria-pressed={showGrid} aria-label="显示网格" title="显示网格" onclick={() => {
					showGrid = !showGrid;
					saveComposerTarget(settingsKey + '.grid', showGrid ? 'on' : 'off');
				}}><Grid3X3 size={14} /></button>
				<button type="button" class="canvas-head-button" aria-pressed={snapping} onclick={() => {
					snapping = !snapping;
					saveComposerTarget(settingsKey + '.snap', snapping ? 'on' : 'off');
				}}>吸附</button>
			</div>
		</div>
		{#if error}<p class="canvas-error" role="alert">{error}</p>{/if}
		{#if !board}
			<p class="canvas-empty">{error ? '暂时无法打开画布。' : '正在打开画布…'}</p>
		{:else}
			<div class="canvas-body">
				<div class="canvas-workspace">
					<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (The graphics editor has its own keyboard shortcuts.) -->
					<div class="canvas-viewport" role="application" aria-label="画布视图" tabindex="0" bind:this={viewport}
						onpointerdown={beginGesture} onpointermove={motionMove} onpointerup={motionEnd}
						onpointerleave={clearNativePointer} onlostpointercapture={(event) => { if (gesture?.pointer === event.pointerId) gesture = undefined; }}
						onpointercancel={(event) => { clearNativePointer(event); if (gesture?.pointer === event.pointerId) gesture = undefined; }}
						onkeydown={keyboard} onkeyup={(event) => { if (event.key === ' ') space = false; }}
						onfocusout={(event) => { if (!viewport?.contains(event.relatedTarget as Node)) space = false; }} onscroll={measure}>
						<div class="canvas-extent" style:width={board.width * zoom + 'px'} style:height={board.height * zoom + 'px'}>
							<div class="canvas-sheet" bind:this={sheet} class:grid={showGrid} class:panning={space || tool === 'hand'}
								class:in-motion={gesture?.mode === 'pan' || gesture?.mode === 'move'}
								style:width={board.width + 'px'} style:height={board.height + 'px'} style:transform={'scale(' + zoom + ')'} data-tool={tool}>
								<FusionCanvasScene width={board.width} height={board.height} shapes={drawnShapes} links={board.links} {picked} {pickedLink}
									{connectFrom} pointers={showCursors ? visiblePointers : []} {following}
									preview={drawing} {marquee} locked={busy} onKeyboardPick={keyboardPick} />
								{#if !board.objects.length && !gesture}
									<div class="canvas-empty-hint">
										<strong>从第一笔开始</strong>
										<p>选一个工具绘制，或从模板插入流程图、分镜和网页线框。</p>
									</div>
								{/if}
							</div>
						</div>
					</div>
					<button class="minimap" type="button" aria-label="画布小地图" title="点击定位画布"
						onclick={(event) => event.detail ? minimapPoint(event) : fit()}>
						<svg viewBox={'0 0 ' + board.width + ' ' + board.height} aria-hidden="true">
							{#each board.objects as item (item.id)}
								<rect x={item.x} y={item.y} width={Math.max(6, item.width)} height={Math.max(6, item.height)}
									fill={(colors[item.tone] ?? colors.slate).line} opacity={item.kind === 'frame' ? .24 : .55} />
							{/each}
							<rect x={visibleArea.x} y={visibleArea.y} width={Math.min(board.width, visibleArea.width)}
								height={Math.min(board.height, visibleArea.height)} class="map-viewport" stroke-width="18" fill="transparent" />
						</svg>
					</button>
					<footer class="canvas-status">
						<span>{board.objects.length} 个对象 · {board.links.length} 条连线{picked.size ? ' · 已选 ' + picked.size : ''}</span>
						{#if connectFrom}
							<span class="connect-hint">选择连线终点</span>
						{:else}
							<button type="button" class="status-pointers" onclick={() => { showPanel = true; tab = 'ai'; }}>
								{visiblePointers.length} / {pointerLimit} 指针
							</button>
						{/if}
					</footer>
				</div>
				{#if showPanel}
					<FusionCanvasInspector bind:this={inspector} {board} {tab} {selected} chosenLink={selectedLink} {busy}
						pointers={visiblePointers} {pointerLimit} {following} simulation={simulateCount > 0} {showCursors}
						bind:worker bind:prompt bind:scope
						onTab={(value) => (tab = value)} onApply={(actions) => void edit(actions)} onChoose={chooseLayer}
						onCenter={focusActivity} onDuplicate={() => void duplicate()} onFitSelection={() => fit(selected)} onFollow={(id) => (following = id)}
						onSimulate={setSimulation} onToggleCursors={toggleCursors} onDraw={() => void requestDrawing()}
						onCancel={(id) => void submit('/runs/' + encodeURIComponent(id) + '/cancel', {})} />
				{/if}
			</div>
		{/if}
	{/if}
</section>

<style>
	.canvas-editor { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; font-size: 13px; }
	.canvas-head, .canvas-top-tools, .canvas-title, .canvas-actions, .view-switches, .canvas-status { display: flex; align-items: center; gap: 7px; }
	.canvas-head, .canvas-top-tools, .canvas-status { justify-content: space-between; }
	.canvas-head { padding: 8px 14px; border-bottom: 1px solid hsl(var(--border)); min-height: 43px; }
	.canvas-head h2 { font-size: 13px; font-weight: 640; white-space: nowrap; }
	.canvas-title > :global(svg) { color: hsl(var(--muted-foreground)); }
	.canvas-actions { flex-wrap: wrap; justify-content: flex-end; }
	.canvas-top-tools { padding: 7px 12px; align-items: flex-start; border-bottom: 1px solid hsl(var(--border)); }
	.view-switches { flex: 0 0 auto; min-height: 32px; gap: 3px; }
	.canvas-head-button, .canvas-menu summary { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 27px; padding: 4px 7px; border-radius: 6px; color: hsl(var(--muted-foreground)); white-space: nowrap; font-size: 11px; }
	.canvas-head-button:hover, .canvas-head-button[aria-pressed='true'], .panel-button[aria-expanded='true'], .canvas-menu[open] summary, .canvas-menu summary:hover { background: hsl(var(--accent)); color: hsl(var(--foreground)); }
	.canvas-menu { position: relative; }
	.canvas-menu summary { cursor: pointer; list-style: none; }
	.canvas-menu summary::-webkit-details-marker { display: none; }
	.menu-items { position: absolute; z-index: 15; right: 0; top: calc(100% + 6px); min-width: max-content; padding: 5px; border: 1px solid hsl(var(--border)); background: hsl(var(--card)); border-radius: 8px; box-shadow: var(--shadow-overlay, 0 6px 18px #14253d1a); }
	.menu-items button { display: block; width: 100%; border-radius: 4px; padding: 6px 9px; text-align: left; font-size: 12px; }
	.menu-items button:hover:not(:disabled) { background: hsl(var(--accent)); }
	.menu-items button:disabled { opacity: .45; }
	.canvas-body { display: flex; flex: 1; min-width: 0; min-height: 0; }
	.canvas-workspace { display: flex; position: relative; flex: 1; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
	.canvas-viewport { flex: 1; min-width: 0; min-height: 0; overflow: auto; scrollbar-width: thin; overscroll-behavior: contain; background: hsl(var(--muted) / .5); touch-action: none; }
	.canvas-viewport:focus { outline: none; }
	.canvas-extent { position: relative; overflow: hidden; }
	.canvas-sheet { position: absolute; inset: 0 auto auto 0; transform-origin: top left; background-color: hsl(var(--background)); isolation: isolate; user-select: none; touch-action: none; }
	.canvas-sheet.grid { background-image: radial-gradient(hsl(var(--muted-foreground) / .3) 1px, transparent 1px); background-size: 20px 20px; }
	.canvas-sheet[data-tool]:not([data-tool='select']) { cursor: crosshair; }
	.canvas-sheet.panning { cursor: grab !important; }
	.canvas-sheet.in-motion { cursor: grabbing !important; }
	.canvas-empty-hint { position: absolute; top: 30px; left: 30px; max-width: min(310px, 75vw); padding: 12px 14px; background: hsl(var(--background)); border: 1px solid hsl(var(--border)); border-radius: 9px; pointer-events: none; }
	.canvas-empty-hint p { color: hsl(var(--muted-foreground)); font-size: 11px; margin-top: 3px; }
	.canvas-empty { padding: 18px; color: hsl(var(--muted-foreground)); }
	.canvas-error { padding: 7px 14px; background: hsl(var(--destructive) / .08); color: hsl(var(--destructive)); font-size: 12px; }
	.minimap { position: absolute; bottom: 42px; right: 13px; width: 114px; aspect-ratio: 1.5; padding: 0; background: hsl(var(--card) / .95); border: 1px solid hsl(var(--border)); border-radius: 7px; overflow: hidden; box-shadow: 0 2px 10px #14253d17; }
	.map-viewport { stroke: hsl(var(--ring)); }
	.canvas-status { min-height: 29px; padding: 4px 12px; border-top: 1px solid hsl(var(--border)); color: hsl(var(--muted-foreground)); font-size: 11px; font-variant-numeric: tabular-nums; }
	.status-pointers:hover, .connect-hint { color: hsl(var(--primary)); }
	@media (max-width: 790px) {
		.canvas-body { flex-direction: column; }
		.canvas-workspace { min-height: 154px; }
	}
	@media (max-width: 560px) {
		.canvas-head, .canvas-top-tools { padding-inline: 8px; }
		.canvas-top-tools { flex-wrap: wrap; }
		.canvas-head-button span { display: none; }
		.minimap { width: 78px; right: 8px; }
	}
</style>
