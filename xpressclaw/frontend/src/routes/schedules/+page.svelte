<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/api';
	import FusionSchedules from './FusionSchedules.svelte';
	import AutomationsPage from '../workflows/+page.svelte';

	let fusionHost = $state<boolean | null>(null);
	onMount(() => {
		void auth.bootstrap().then((session) => { fusionHost = session.instance_id === 'fusion-local'; })
			.catch(() => { fusionHost = true; });
	});
</script>

{#if fusionHost === true}
	<FusionSchedules />
{:else if fusionHost === false}
	<AutomationsPage />
{:else}
	<p class="p-5 text-sm text-muted-foreground">正在加载定时任务…</p>
{/if}
