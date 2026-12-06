<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { FileUp, MousePointer2, Pause, Play, RotateCcw } from '@lucide/svelte';
	import example from '$lib/fusion-swarm-example.html?raw';

	type Phase = 'loading' | 'ready' | 'playing' | 'paused' | 'complete';
	type Cursor = { x: number; y: number; visible: boolean };

	const agents = [
		{ name: '布局', color: '#176b59' },
		{ name: '文字', color: '#295caa' },
		{ name: '组件', color: '#7652aa' },
	];
	const hiddenAttribute = 'data-fusion-swarm-hidden';
	const candidateSelector = 'header,nav,section,article,footer,h1,h2,h3,p,li,img,figure,button,a,td,svg';
	let html = $state('');
	let sourceName = $state('内置示例');
	let phase = $state<Phase>('loading');
	let progress = $state(0);
	let total = $state(0);
	let speed = $state(1);
	let error = $state('');
	let viewport = $state<HTMLDivElement>();
	let fileInput: HTMLInputElement;
	let panelWidth = $state(960);
	let pageHeight = $state(585);
	let cursors = $state<Cursor[]>(agents.map(() => ({ x: 28, y: 30, visible: false })));
	let steps: HTMLElement[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	let generation = 0;
	const pageWidth = $derived(Math.max(220, Math.min(960, panelWidth - (panelWidth < 600 ? 20 : 42))));
	const interval = $derived(Math.max(100, 480 / speed));

	function frameDocument(source: string) {
		const parsed = new DOMParser().parseFromString(source, 'text/html');
		parsed.querySelectorAll('script,iframe,frame,object,embed,base,link,meta[http-equiv]').forEach((element) => element.remove());
		const csp = parsed.createElement('meta');
		csp.httpEquiv = 'Content-Security-Policy';
		csp.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
		parsed.head.prepend(csp);
		const style = parsed.createElement('style');
		style.textContent = `html{overflow:hidden} [${hiddenAttribute}]{opacity:0 !important} *{animation:none !important}`;
		parsed.head.append(style);
		parsed.querySelectorAll(`[${hiddenAttribute}]`).forEach((element) => element.removeAttribute(hiddenAttribute));
		return '<!doctype html>' + parsed.documentElement.outerHTML;
	}

	function stopTimer() {
		clearTimeout(timer);
		timer = undefined;
	}

	async function load(source: string, title: string) {
		stopTimer();
		error = '';
		progress = 0;
		total = 0;
		steps = [];
		cursors = agents.map(() => ({ x: 28, y: 30, visible: false }));
		pageHeight = 585;
		sourceName = title;
		phase = 'loading';
		html = '';
		await tick();
		html = frameDocument(source);
		viewport?.scrollTo(0, 0);
	}

	onMount(() => {
		void load(example, '内置示例');
		return () => { stopTimer(); generation += 1; };
	});

	function frameLoaded(event: Event) {
		const iframe = event.currentTarget as HTMLIFrameElement;
		const doc = iframe.contentDocument;
		if (!doc?.body) {
			phase = 'ready';
			error = '这份 HTML 暂时无法预览。';
			return;
		}
		const proposed = doc.querySelectorAll<HTMLElement>('[data-swarm-step]');
		const candidates = proposed.length ? proposed : doc.querySelectorAll<HTMLElement>(candidateSelector);
		const fullHeight = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight);
		pageHeight = Math.max(420, Math.min(3600, fullHeight));
		steps = Array.from(candidates).filter((element) => {
			const box = element.getBoundingClientRect();
			const style = doc.defaultView?.getComputedStyle(element);
			return box.width > 8 && box.height > 8 && box.top < pageHeight && box.bottom > 0
				&& box.left < iframe.clientWidth && box.right > 0 && style?.visibility !== 'hidden';
		}).slice(0, 72);
		total = steps.length;
		phase = 'ready';
		if (!total) error = '这份 HTML 没有可演示的静态页面元素。';
	}

	function buildNext() {
		if (phase !== 'playing') return;
		const batch = steps.slice(progress, progress + agents.length);
		if (!batch.length) {
			phase = 'complete';
			stopTimer();
			return;
		}
		let firstY = Infinity;
		cursors = agents.map((_, index) => {
			const element = batch[index];
			if (!element) return { ...cursors[index], visible: false };
			const area = element.getBoundingClientRect();
			firstY = Math.min(firstY, area.top);
			return {
				x: Math.max(6, Math.min(pageWidth - 55, area.left + Math.min(76, area.width * .32) + index * 7)),
				y: Math.max(6, Math.min(pageHeight - 35, area.top + Math.min(24, area.height * .48) + index * 6)),
				visible: true,
			};
		});
		if (viewport && (firstY < viewport.scrollTop || firstY > viewport.scrollTop + viewport.clientHeight - 55)) {
			viewport.scrollTo({ top: Math.max(0, firstY - 70), behavior: 'auto' });
		}
		timer = setTimeout(() => {
			for (const element of batch) element.removeAttribute(hiddenAttribute);
			progress += batch.length;
			buildNext();
		}, interval);
	}

	async function play() {
		if (!total || phase === 'loading') return;
		if (phase === 'playing') {
			stopTimer();
			phase = 'paused';
			return;
		}
		if (phase === 'paused') {
			phase = 'playing';
			buildNext();
			return;
		}
		progress = 0;
		viewport?.scrollTo(0, 0);
		for (const element of steps) element.setAttribute(hiddenAttribute, '');
		phase = 'playing';
		await tick();
		buildNext();
	}

	function replay() {
		stopTimer();
		phase = 'ready';
		void play();
	}

	async function importFile(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		const file = target.files?.[0];
		target.value = '';
		if (!file) return;
		if (!/\.html?$/i.test(file.name) || file.size > 2_000_000) {
			error = '请选择 2 MB 以内的 HTML 文件。';
			return;
		}
		const request = ++generation;
		try {
			const text = await file.text();
			if (request === generation) await load(text, file.name);
		} catch {
			if (request === generation) error = '无法读取这份 HTML。';
		}
	}

	function useExample() {
		generation += 1;
		void load(example, '内置示例');
	}
</script>

<div class="swarm-demo" role="region" aria-label="网页搭建演示">
	<div class="swarm-controls" aria-label="播放设置">
		<div class="swarm-source">
			<input type="file" accept=".html,.htm,text/html" bind:this={fileInput} onchange={importFile} hidden aria-label="选择 HTML 文件" />
			<button type="button" onclick={() => fileInput.click()} title="导入 HTML"><FileUp size={15} /><span>导入 HTML</span></button>
			{#if sourceName !== '内置示例'}<button type="button" onclick={useExample}>用示例</button>{/if}
			<span class="swarm-filename" title={sourceName}>{sourceName}</span>
		</div>
		<div class="swarm-playback">
			<select bind:value={speed} aria-label="播放速度">
				<option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option>
			</select>
			<button type="button" aria-label="重播" title="重播" disabled={!total} onclick={replay}><RotateCcw size={15} /></button>
			<button type="button" class="primary" disabled={!total} onclick={() => void play()}>
				{#if phase === 'playing'}<Pause size={15} />暂停{:else}<Play size={15} />{phase === 'paused' ? '继续' : '播放'}{/if}
			</button>
		</div>
	</div>
	{#if error}<p class="swarm-error" role="alert">{error}</p>{/if}
	<div class="swarm-viewport" bind:this={viewport} bind:clientWidth={panelWidth}>
		{#if html}
			<div class="swarm-page" style:width={pageWidth + 'px'} style:height={pageHeight + 'px'}>
				<iframe title="搭建演示页面" srcdoc={html} sandbox="allow-same-origin" onload={frameLoaded} tabindex="-1"></iframe>
				{#each cursors as cursor, index (agents[index].name)}
					<span class="swarm-cursor" class:visible={cursor.visible} aria-hidden="true"
						style:--cursor-color={agents[index].color} style:--duration={interval + 'ms'} style:left={cursor.x + 'px'} style:top={cursor.y + 'px'}>
						<MousePointer2 size={20} fill="currentColor" /><span>{agents[index].name}</span>
					</span>
				{/each}
			</div>
		{/if}
	</div>
	<footer class="swarm-footer">
		<span>按静态页面元素播放 · 支持内联样式</span>
		<span aria-live="polite">{phase === 'loading' ? '正在读取页面' : phase === 'ready' ? `${total} 个元素` : `${progress} / ${total}`}</span>
	</footer>
</div>

<style>
	.swarm-demo { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
	.swarm-controls, .swarm-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 9px 14px; border-block: 1px solid hsl(var(--border)); font-size: 12px; }
	.swarm-source, .swarm-playback { display: flex; align-items: center; gap: 6px; min-width: 0; }
	.swarm-controls button, .swarm-controls select { display: inline-flex; align-items: center; gap: 5px; min-height: 29px; max-width: 100%; padding: 4px 8px; border: 1px solid hsl(var(--border)); border-radius: 7px; background: hsl(var(--card)); white-space: nowrap; }
	.swarm-controls button:hover:not(:disabled) { background: hsl(var(--accent)); }
	.swarm-controls button.primary { background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); border-color: transparent; }
	.swarm-controls button.primary:hover:not(:disabled) { background: hsl(var(--primary) / .86); }
	.swarm-controls button:disabled { opacity: .45; }
	.swarm-filename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; color: hsl(var(--muted-foreground)); }
	.swarm-viewport { flex: 1; min-height: 0; min-width: 0; padding: 20px; overflow: auto; overscroll-behavior: contain; background: hsl(var(--muted) / .48); }
	.swarm-page { margin-inline: auto; position: relative; background: #fff; overflow: hidden; border: 1px solid hsl(var(--border)); border-radius: 11px; box-shadow: 0 6px 22px #15232b13; }
	.swarm-page iframe { display: block; width: 100%; height: 100%; border: 0; pointer-events: none; }
	.swarm-cursor { position: absolute; z-index: 1; display: flex; opacity: 0; align-items: flex-start; gap: 1px; color: var(--cursor-color); pointer-events: none; transition: top var(--duration) ease, left var(--duration) ease, opacity 130ms ease; }
	.swarm-cursor.visible { opacity: 1; }
	.swarm-cursor > span { margin-top: 13px; background: var(--cursor-color); color: #fff; border-radius: 4px; padding: 2px 5px; font-size: 10px; white-space: nowrap; }
	.swarm-footer, .swarm-error { color: hsl(var(--muted-foreground)); font-size: 11px; }
	.swarm-error { color: hsl(var(--destructive)); padding: 5px 14px; }
	@media (max-width: 600px) {
		.swarm-viewport { padding: 10px; }
		.swarm-filename { max-width: 110px; }
	}
	@media (prefers-reduced-motion: reduce) { .swarm-cursor { transition: none; } }
</style>
