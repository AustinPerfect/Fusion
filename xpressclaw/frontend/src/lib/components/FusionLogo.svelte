<script lang="ts">
	let {
		size = 22,
		class: className = '',
	}: {
		size?: number;
		class?: string;
	} = $props();

	const uid = $props.id();
	const bgId = $derived(`fusion-bg-${uid}`);
	const glowId = $derived(`fusion-glow-${uid}`);
	const rimId = $derived(`fusion-rim-${uid}`);
	const backId = $derived(`fusion-back-${uid}`);
	const frontId = $derived(`fusion-front-${uid}`);
	const shadowId = $derived(`fusion-shadow-${uid}`);
</script>

<svg
	class="fusion-logo-svg {className}"
	width={size}
	height={size}
	viewBox="0 0 64 64"
	fill="none"
	xmlns="http://www.w3.org/2000/svg"
	aria-hidden="true"
>
	<defs>
		<linearGradient id={bgId} x1="0.15" y1="0" x2="0.85" y2="1">
			<stop offset="0%" stop-color="#1A2C52" />
			<stop offset="52%" stop-color="#0E1932" />
			<stop offset="100%" stop-color="#080F20" />
		</linearGradient>
		<radialGradient id={glowId} cx="0.32" cy="0.16" r="0.82">
			<stop offset="0%" stop-color="#38BDF8" stop-opacity="0.40" />
			<stop offset="48%" stop-color="#2563EB" stop-opacity="0.18" />
			<stop offset="100%" stop-color="#080F20" stop-opacity="0" />
		</radialGradient>
		<linearGradient id={rimId} x1="0" y1="0" x2="0" y2="1">
			<stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.28" />
			<stop offset="40%" stop-color="#FFFFFF" stop-opacity="0.08" />
			<stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.03" />
		</linearGradient>
		<linearGradient id={backId} x1="0" y1="0" x2="1" y2="1">
			<stop offset="0%" stop-color="#7DD3FC" stop-opacity="0.94" />
			<stop offset="100%" stop-color="#3B82F6" stop-opacity="0.72" />
		</linearGradient>
		<linearGradient id={frontId} x1="0" y1="0" x2="0.8" y2="1">
			<stop offset="0%" stop-color="#FFFFFF" />
			<stop offset="100%" stop-color="#DBEAFE" />
		</linearGradient>
		{#if size >= 32}
			<filter id={shadowId} x="-25%" y="-25%" width="150%" height="150%">
				<feDropShadow dx="1.1" dy="2.0" stdDeviation="2.0" flood-color="#020617" flood-opacity="0.46" />
			</filter>
		{/if}
	</defs>
	<rect width="64" height="64" rx="15" fill="url(#{bgId})" />
	<rect width="64" height="64" rx="15" fill="url(#{glowId})" />
	<path
		d="M 28.00 24.40 Q 28.00 20.00 32.05 18.28 L 42.75 13.72 Q 46.80 12.00 46.80 16.40 L 46.80 33.20 Q 46.80 37.60 42.75 39.32 L 32.05 43.88 Q 28.00 45.60 28.00 41.20 Z"
		fill="url(#{backId})"
	/>
	<path
		d="M 17.20 30.80 Q 17.20 26.40 21.25 24.68 L 31.95 20.12 Q 36.00 18.40 36.00 22.80 L 36.00 39.60 Q 36.00 44.00 31.95 45.72 L 21.25 50.28 Q 17.20 52.00 17.20 47.60 Z"
		fill="url(#{frontId})"
		filter={size >= 32 ? `url(#${shadowId})` : undefined}
	/>
	<rect x="0.75" y="0.75" width="62.5" height="62.5" rx="14.25" stroke="url(#{rimId})" stroke-width="1.5" />
</svg>

<style>
	.fusion-logo-svg {
		display: inline-block;
		flex: none;
		vertical-align: middle;
	}
</style>
