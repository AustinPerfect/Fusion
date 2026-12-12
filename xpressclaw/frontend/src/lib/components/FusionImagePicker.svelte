<script lang="ts">
	import { Plus } from '@lucide/svelte';
	import type { ImageAttachmentUpload } from '$lib/api';
	import { appendImageFiles, IMAGE_FILE_ACCEPT, pastedImageFiles, shouldHandleImagePaste } from '$lib/imageAttachments';

	let { target, images = $bindable([]), busy = $bindable(false), disabled = false, onerror }:
		{ target?: HTMLElement; images?: ImageAttachmentUpload[]; busy?: boolean; disabled?: boolean; onerror: (message: string) => void } = $props();
	let picker = $state<HTMLInputElement>();

	async function add(load: () => Promise<File[]>) {
		if (busy || disabled) return;
		busy = true;
		onerror('');
		try { images = await appendImageFiles(images, await load()); }
		catch (error) { onerror((error as Error).message); }
		finally { busy = false; }
	}

	$effect(() => {
		if (!target) return;
		const area = target;
		function paste(event: ClipboardEvent) {
			if (disabled || !shouldHandleImagePaste(event)) return;
			event.preventDefault();
			void add(() => pastedImageFiles(event));
		}
		function dragover(event: DragEvent) {
			if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
		}
		function drop(event: DragEvent) {
			const files = Array.from(event.dataTransfer?.files ?? []);
			if (!files.length) return;
			event.preventDefault();
			void add(async () => files);
		}
		area.addEventListener('paste', paste);
		area.addEventListener('dragover', dragover);
		area.addEventListener('drop', drop);
		return () => {
			area.removeEventListener('paste', paste);
			area.removeEventListener('dragover', dragover);
			area.removeEventListener('drop', drop);
		};
	});
</script>

<input type="file" hidden accept={IMAGE_FILE_ACCEPT} multiple bind:this={picker} aria-label="选择图片"
	onchange={(event) => {
		const files = Array.from(event.currentTarget.files ?? []);
		event.currentTarget.value = '';
		if (files.length) void add(async () => files);
	}} />
<button type="button" class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-50"
	aria-label="添加图片" title="添加图片" disabled={disabled || busy} onclick={() => picker?.click()}>
	<Plus size={19} />
</button>
