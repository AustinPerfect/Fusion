<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/api';
	import FusionProjects from '$lib/components/FusionProjects.svelte';
	import ProjectsPage from './ProjectsPage.svelte';

	let fusion = $state<boolean>();
	onMount(() => {
		void auth.bootstrap().then((session) => { fusion = session.instance_id === 'fusion-local'; }).catch(() => { fusion = false; });
	});
</script>

{#if fusion}<FusionProjects />
{:else if fusion === false}<ProjectsPage />
{:else}<p class="p-5 text-sm text-muted-foreground">正在读取项目…</p>{/if}
