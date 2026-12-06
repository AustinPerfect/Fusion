import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const output = process.env.FUSION_FRONTEND_BUILD || 'build';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),

	kit: {
		adapter: adapter({
			pages: output,
			assets: output,
			fallback: 'index.html',
			precompress: false,
			strict: false
		}),
		alias: {
			$lib: './src/lib'
		}
	}
};

export default config;
