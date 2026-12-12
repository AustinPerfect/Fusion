import { writable } from 'svelte/store';

// Mars starts with a single system cursor. A legacy canvas preference must
// never bring the old pointer demo back on first launch.
const key = 'fusion.canvas.visible.v2';
function read() {
	try { return typeof window !== 'undefined' && window.localStorage.getItem(key) === 'on'; }
	catch { return false; }
}

const visible = writable(false, (set) => {
	if (typeof window === 'undefined') return;
	const refresh = () => set(read());
	const changed = (event: StorageEvent) => { if (!event.key || event.key === key) refresh(); };
	refresh();
	window.addEventListener('storage', changed);
	window.addEventListener('pageshow', refresh);
	return () => {
		window.removeEventListener('storage', changed);
		window.removeEventListener('pageshow', refresh);
	};
});
export const canvasEnabled = { subscribe: visible.subscribe };

export function setCanvasEnabled(value: boolean) {
	try {
		window.localStorage.setItem(key, value ? 'on' : 'off');
		visible.set(value);
		return true;
	} catch { return false; }
}
