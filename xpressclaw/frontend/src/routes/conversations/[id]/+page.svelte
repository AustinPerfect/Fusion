<script lang="ts">
	import { page } from '$app/stores';
	import ConversationView from './ConversationView.svelte';
	import FusionChat from '$lib/components/FusionChat.svelte';

	let conversationId = $derived($page.params.id!);
</script>

{#key conversationId}
	{#if conversationId === 'new' || conversationId === 'conv-codex-main' || conversationId.startsWith('history-') || conversationId.startsWith('chat-')}
		<FusionChat {conversationId} />
	{:else}
		<ConversationView {conversationId} />
	{/if}
{/key}
