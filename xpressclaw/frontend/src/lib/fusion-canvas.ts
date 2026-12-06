export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Tone = 'mint' | 'sand' | 'violet' | 'blue' | 'rose' | 'slate';
export type ShapeKind = 'note' | 'text' | 'frame' | 'rectangle' | 'ellipse' | 'diamond' | 'path';
export type DrawingTool = 'select' | 'hand' | 'arrow' | 'pen' | 'line' | Exclude<ShapeKind, 'path'>;
export type CanvasShape = Rect & {
	id: string; kind: ShapeKind; tone: Tone; text: string; version: number; actor: string;
	fontSize?: number; align?: 'left' | 'center' | 'right';
	strokeWidth?: number; fill?: boolean; dashed?: boolean; locked?: boolean; group?: string;
	points?: [number, number][];
};
export type CanvasLink = {
	id: string; from: string; to: string; version: number;
	label?: string; route?: 'straight' | 'elbow' | 'curve'; head?: 'end' | 'none' | 'both';
	tone?: Tone; strokeWidth?: number; dashed?: boolean;
};
export type CanvasPointer = Point & {
	id: string; session: string; worker: string; name: string; intent: 'idle' | 'draw' | 'select' | 'move'; objectId?: string;
};
export type CanvasEdit = {
	id: string; worker: string; name: string; action: string; label: string; at: string; objectId?: string; x?: number; y?: number;
};
export type CanvasRun = { id: string; worker: string; model: string; status: string; summary?: string; error?: string; prompt: string; delegationId?: string };
export type CanvasBoard = {
	id: string; width: number; height: number; revision: number; pointerLimit: number; canUndo: boolean; canRedo: boolean;
	objects: CanvasShape[]; links: CanvasLink[]; events: CanvasEdit[]; runs: CanvasRun[];
	models: { id: string; name: string; model: string; available: boolean }[]; lead: string;
};
export type CanvasAction = { op: string; [key: string]: unknown };

export const tones: { id: Tone; label: string; fill: string; line: string }[] = [
	{ id: 'mint', label: '薄荷绿', fill: '#d8eee1', line: '#39745a' },
	{ id: 'blue', label: '雾蓝', fill: '#dcebf8', line: '#416d9b' },
	{ id: 'violet', label: '淡紫', fill: '#eae2f4', line: '#795a9e' },
	{ id: 'sand', label: '沙色', fill: '#f7ebd0', line: '#9d733c' },
	{ id: 'rose', label: '玫瑰粉', fill: '#f4dce3', line: '#a85870' },
	{ id: 'slate', label: '石板灰', fill: '#edf0f4', line: '#556375' },
];
export const colors = Object.fromEntries(tones.map((tone) => [tone.id, tone])) as Record<Tone, typeof tones[number]>;
export const shapeNames: Record<ShapeKind, string> = {
	note: '便签', text: '文字', frame: '画框', rectangle: '矩形', ellipse: '椭圆', diamond: '菱形', path: '笔迹',
};
export const workerNames: Record<string, string> = { 'codex-worker': 'Codex', antigravity: 'Antigravity', 'deepseek-v4-1-flash': 'DeepSeek' };
export const runActive = (run: CanvasRun) => run.status === 'running' || run.status === 'queued';
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const snap = (value: number) => Math.round(value / 20) * 20;

export function rectFrom(a: Point, b: Point): Rect {
	return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function contentBounds(objects: Rect[]): Rect {
	if (!objects.length) return { x: 0, y: 0, width: 0, height: 0 };
	const x = Math.min(...objects.map((item) => item.x));
	const y = Math.min(...objects.map((item) => item.y));
	return {
		x, y,
		width: Math.max(...objects.map((item) => item.x + item.width)) - x,
		height: Math.max(...objects.map((item) => item.y + item.height)) - y,
	};
}

export function defaultSize(kind: ShapeKind) {
	switch (kind) {
		case 'frame': return { width: 440, height: 258 };
		case 'text': return { width: 240, height: 58 };
		case 'ellipse': return { width: 150, height: 110 };
		case 'diamond': return { width: 180, height: 112 };
		case 'rectangle': return { width: 192, height: 96 };
		default: return { width: 208, height: 114 };
	}
}

export function makeStroke(points: Point[]): Rect & { points: [number, number][] } {
	const bounds = contentBounds(points.map((point) => ({ ...point, width: 0, height: 0 })));
	const width = Math.max(1, bounds.width);
	const height = Math.max(1, bounds.height);
	return { ...bounds, width, height, points: points.map((point) => [clamp((point.x - bounds.x) / width, 0, 1), clamp((point.y - bounds.y) / height, 0, 1)]) };
}

export function strokePath(points: [number, number][], width: number, height: number) {
	return points.map(([x, y], index) => (index === 0 ? 'M ' : 'L ') + (x * width) + ' ' + (y * height)).join(' ');
}

export function diamondPoints(item: CanvasShape) {
	const w = item.width;
	const h = item.height;
	return w / 2 + ',0 ' + w + ',' + h / 2 + ' ' + w / 2 + ',' + h + ' 0,' + h / 2;
}

function boundaryFactor(item: CanvasShape, dx: number, dy: number) {
	const x = Math.abs(dx) / (item.width / 2);
	const y = Math.abs(dy) / (item.height / 2);
	if (item.kind === 'ellipse') return Math.hypot(x, y);
	if (item.kind === 'diamond') return x + y;
	return Math.max(x, y);
}

export function linkPath(from: CanvasShape, to: CanvasShape, route?: CanvasLink['route']) {
	const x = from.x + from.width / 2, y = from.y + from.height / 2;
	const dx = to.x + to.width / 2 - x, dy = to.y + to.height / 2 - y;
	if (dx === 0 && dy === 0) return { d: 'M ' + x + ' ' + y + ' h 12', x: x + 6, y };
	const a = 1 / boundaryFactor(from, dx, dy);
	const b = 1 / boundaryFactor(to, dx, dy);
	const horizontal = Math.abs(dx) >= Math.abs(dy);
	const x1 = a + b < 1 ? x + dx * a : x;
	const y1 = a + b < 1 ? y + dy * a : y;
	const x2 = a + b < 1 ? x + dx * (1 - b) : x + dx;
	const y2 = a + b < 1 ? y + dy * (1 - b) : y + dy;
	const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
	const start = 'M ' + x1 + ' ' + y1 + ' ';
	if (route === 'elbow') return { d: start + (horizontal ? 'H ' + mx + ' V ' + y2 + ' H ' + x2 : 'V ' + my + ' H ' + x2 + ' V ' + y2), x: mx, y: my };
	if (route === 'curve') {
		const handles = horizontal ? [mx, y1, mx, y2] : [x1, my, x2, my];
		return { d: start + 'C ' + handles.join(' ') + ' ' + x2 + ' ' + y2, x: mx, y: my };
	}
	return { d: start + 'L ' + x2 + ' ' + y2, x: mx, y: my };
}

type PortableShape = Omit<CanvasShape, 'version' | 'actor'>;
type PortableLink = Omit<CanvasLink, 'version'>;

export const templates: {
	name: string; shapes: PortableShape[]; links: PortableLink[];
}[] = [
	{
		name: '流程图',
		shapes: [
			{ id: 'start', kind: 'ellipse', tone: 'mint', text: '开始', x: 0, y: 136, width: 142, height: 84, align: 'center' },
			{ id: 'decision', kind: 'diamond', tone: 'sand', text: '符合条件？', x: 220, y: 121, width: 186, height: 114, align: 'center' },
			{ id: 'approve', kind: 'rectangle', tone: 'blue', text: '继续执行', x: 516, y: 42, width: 174, height: 82, align: 'center' },
			{ id: 'retry', kind: 'rectangle', tone: 'rose', text: '补充资料', x: 516, y: 232, width: 174, height: 82, align: 'center' },
		],
		links: [
			{ id: 'a', from: 'start', to: 'decision' },
			{ id: 'b', from: 'decision', to: 'approve', label: '是', route: 'elbow' },
			{ id: 'c', from: 'decision', to: 'retry', label: '否', route: 'elbow' },
		],
	}, {
		name: '三格分镜',
		shapes: ['开场', '展开', '收束'].flatMap((title, index) => {
			const x = index * 252;
			return [
				{ id: 'scene-' + index, kind: 'frame', tone: 'slate', text: title, x, y: 0, width: 226, height: 192 },
				{ id: 'caption-' + index, kind: 'note', tone: 'sand', text: '镜头说明', x, y: 208, width: 226, height: 74 },
			];
		}),
		links: [],
	}, {
		name: '网页线框',
		shapes: [
			{ id: 'layout', kind: 'frame', tone: 'slate', text: '页面线框', x: 0, y: 0, width: 650, height: 460 },
			{ id: 'nav', kind: 'rectangle', tone: 'slate', text: '品牌　　　　　导航入口', x: 22, y: 46, width: 606, height: 46 },
			{ id: 'head', kind: 'text', tone: 'slate', text: '页面标题', x: 32, y: 130, width: 325, height: 58, fontSize: 26 },
			{ id: 'image', kind: 'rectangle', tone: 'blue', text: '主视觉', x: 366, y: 126, width: 250, height: 164, align: 'center' },
			{ id: 'cta', kind: 'rectangle', tone: 'mint', text: '主要按钮', x: 36, y: 220, width: 156, height: 50, align: 'center' },
			{ id: 'one', kind: 'rectangle', tone: 'slate', text: '内容区 1', x: 32, y: 322, width: 182, height: 102 },
			{ id: 'two', kind: 'rectangle', tone: 'slate', text: '内容区 2', x: 233, y: 322, width: 182, height: 102 },
			{ id: 'three', kind: 'rectangle', tone: 'slate', text: '内容区 3', x: 434, y: 322, width: 182, height: 102 },
		],
		links: [],
	},
];

export function insertion(shapes: PortableShape[], links: PortableLink[], offset: Point, unlock = false) {
	const ids = new Map(shapes.map((shape) => [shape.id, crypto.randomUUID()]));
	const groups = new Map<string, string>();
	const actions: CanvasAction[] = shapes.map((shape) => {
		if (shape.group && !groups.has(shape.group)) groups.set(shape.group, crypto.randomUUID());
		return {
			...shape, op: 'add', id: ids.get(shape.id), group: shape.group && groups.get(shape.group),
			locked: unlock ? false : shape.locked, x: shape.x + offset.x, y: shape.y + offset.y,
		};
	});
	for (const link of links) {
		const from = ids.get(link.from);
		const to = ids.get(link.to);
		if (from && to) actions.push({ ...link, op: 'connect', id: crypto.randomUUID(), from, to });
	}
	return { actions, ids: [...ids.values()] };
}

export function canvasJson(board: CanvasBoard) {
	return JSON.stringify({ format: 'fusion-canvas', version: 1,
		objects: board.objects.map(({ actor: _actor, version: _version, ...shape }) => shape),
		links: board.links.map(({ version: _version, ...link }) => link),
	});
}

const xml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] ?? '');

export function canvasSvg(board: CanvasBoard) {
	const box = contentBounds(board.objects);
	const view = [box.x - 24, box.y - 24, Math.max(48, box.width + 48), Math.max(48, box.height + 48)];
	const shapes = new Map(board.objects.map((shape) => [shape.id, shape]));
	const svg = [
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + view.join(' ') + '" width="' + view[2] + '" height="' + view[3] + '">',
		'<rect x="' + view[0] + '" y="' + view[1] + '" width="' + view[2] + '" height="' + view[3] + '" fill="white"/>',
		'<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker></defs>',
	];
	const paintShape = (item: CanvasShape) => {
		const color = colors[item.tone] ?? colors.slate;
		const fill = (item.fill ?? !['text', 'frame', 'path'].includes(item.kind)) ? color.fill : 'none';
		const line = ' fill="' + fill + '" stroke="' + color.line + '" stroke-width="' + (item.strokeWidth ?? (item.kind === 'path' ? 3 : 1)) + '"' + ((item.dashed ?? item.kind === 'frame') ? ' stroke-dasharray="6 5"' : '');
		svg.push('<g transform="translate(' + item.x + ' ' + item.y + ')">');
		if (item.kind === 'ellipse') svg.push('<ellipse cx="' + item.width / 2 + '" cy="' + item.height / 2 + '" rx="' + item.width / 2 + '" ry="' + item.height / 2 + '"' + line + '/>');
		else if (item.kind === 'diamond') svg.push('<polygon points="' + diamondPoints(item) + '"' + line + '/>');
		else if (item.kind === 'path') svg.push('<path d="' + strokePath(item.points ?? [], item.width, item.height) + '"' + line + ' stroke-linecap="round" stroke-linejoin="round"/>');
		else if (item.kind !== 'text') svg.push('<rect width="' + item.width + '" height="' + item.height + '" rx="' + (item.kind === 'note' ? 8 : 3) + '"' + line + '/>');
		const size = item.fontSize ?? 15;
		const x = item.align === 'center' ? item.width / 2 : item.align === 'right' ? item.width - 12 : 12;
		const anchor = item.align === 'center' ? 'middle' : item.align === 'right' ? 'end' : 'start';
		const available = Math.max(1, Math.floor((item.width - 24) / Math.max(5, size * .85)));
		const lines = item.text.split('\n').flatMap((row) => {
			const chars = Array.from(row);
			return Array.from({ length: Math.max(1, Math.ceil(chars.length / available)) }, (_, index) => chars.slice(index * available, (index + 1) * available).join(''));
		}).slice(0, Math.max(1, Math.floor((item.height - 9) / (size * 1.25))));
		if (item.text) {
			const middle = item.kind === 'ellipse' || item.kind === 'diamond';
			const y = middle ? (item.height - lines.length * size * 1.25) / 2 + size : size + 7;
			svg.push('<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" font-family="system-ui,sans-serif" font-size="' + size + '" fill="#233644">');
			for (const [i, line] of lines.entries()) svg.push('<tspan x="' + x + '" dy="' + (i ? size * 1.25 : 0) + '">' + xml(line) + '</tspan>');
			svg.push('</text>');
		}
		svg.push('</g>');
	};
	for (const item of board.objects.filter((item) => item.kind === 'frame')) paintShape(item);
	for (const link of board.links) {
		const from = shapes.get(link.from), to = shapes.get(link.to);
		if (!from || !to) continue;
		const geo = linkPath(from, to, link.route);
		const tone = colors[link.tone ?? 'slate'].line;
		svg.push('<path d="' + geo.d + '" fill="none" stroke="' + tone + '" stroke-width="' + (link.strokeWidth ?? 2) + '"' +
			(link.dashed ? ' stroke-dasharray="6 5"' : '') +
			(link.head === 'both' ? ' marker-start="url(#arrow)"' : '') +
			(link.head !== 'none' ? ' marker-end="url(#arrow)"' : '') + '/>');
		if (link.label) svg.push('<text x="' + geo.x + '" y="' + (geo.y - 6) + '" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" paint-order="stroke" stroke="white" stroke-width="4" fill="' + tone + '">' + xml(link.label) + '</text>');
	}
	for (const item of board.objects.filter((item) => item.kind !== 'frame')) paintShape(item);
	return svg.join('\n') + '\n</svg>\n';
}
