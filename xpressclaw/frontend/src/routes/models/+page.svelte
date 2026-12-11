<script lang="ts">
	import { page } from '$app/stores';
	import FusionXpressClawModels from '$lib/components/FusionXpressClawModels.svelte';
	const conversationId = $derived($page.url.searchParams.get('conversation') || '');
	const cwd = $derived($page.url.searchParams.get('cwd') || '');
</script>

<svelte:head><title>扩展模型 · Fusion</title></svelte:head>
{#key conversationId + '\n' + cwd}
	<FusionXpressClawModels {conversationId} {cwd} />
{/key}
