<script lang="ts">
	import { onMount } from 'svelte';
	import { openExternal } from '$lib/utils';
	import { postNativeWindowMessage } from '$lib/theme';

	let error = $state('');

	function hasNativeBridge(): boolean {
		return typeof window !== 'undefined' && Boolean((window as unknown as { webkit?: { messageHandlers?: { fusionWindow?: unknown } } }).webkit?.messageHandlers?.fusionWindow);
	}

	async function openLocalFile(rawHref: string) {
		if (hasNativeBridge()) {
			postNativeWindowMessage({ action: 'openFile', url: rawHref });
			return;
		}
		const res = await fetch('/api/fusion/open-file', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ url: rawHref }),
		});
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			throw new Error(data.error || `HTTP ${res.status}`);
		}
	}

	function handleLinkClick(event: MouseEvent) {
		if (event.defaultPrevented || event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
		const link = event.composedPath().find((element): element is HTMLAnchorElement => element instanceof HTMLAnchorElement);
		if (!link || link.hasAttribute('download')) return;
		const rawHref = link.getAttribute('href') || link.href || '';
		if (!rawHref) return;

		if (rawHref.startsWith('file://')) {
			event.preventDefault();
			error = '';
			void openLocalFile(rawHref).catch((cause) => {
				error = `无法打开本地文件：${cause instanceof Error ? cause.message : String(cause)}`;
			});
			return;
		}

		let url: URL;
		try {
			url = new URL(link.href);
		} catch {
			return;
		}
		if (!['http:', 'https:'].includes(url.protocol) || url.origin === window.location.origin) return;

		event.preventDefault();
		error = '';
		if (hasNativeBridge()) {
			postNativeWindowMessage({ action: 'openExternal', url: url.href });
			return;
		}
		void openExternal(url.href).catch((cause) => {
			error = `Could not open link: ${cause instanceof Error ? cause.message : String(cause)}`;
		});
	}

	onMount(() => {
		// Run after component handlers, but before the opener plugin's window
		// listener, so Desktop links use the identity-checked native command.
		document.addEventListener('click', handleLinkClick);
		document.addEventListener('auxclick', handleLinkClick);
		return () => {
			document.removeEventListener('click', handleLinkClick);
			document.removeEventListener('auxclick', handleLinkClick);
		};
	});
</script>

{#if error}
	<div role="alert" class="fixed bottom-4 left-1/2 z-[100] flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-center gap-3 rounded-lg border border-destructive/30 bg-card p-3 text-sm text-destructive shadow-lg">
		<span class="min-w-0 flex-1 break-words">{error}</span>
		<button type="button" onclick={() => error = ''} aria-label="Dismiss link error" class="shrink-0 rounded px-2 py-1 hover:bg-accent">Dismiss</button>
	</div>
{/if}
