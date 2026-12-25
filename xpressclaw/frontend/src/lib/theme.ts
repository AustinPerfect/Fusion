export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = Exclude<ThemePreference, 'system'>;
export type ThemeStyleId = 'codex' | 'claude' | 'linear' | 'sage' | 'nord';

export interface ThemeStyleMeta {
	id: ThemeStyleId;
	name: string;
	tagline: string;
	swatches: {
		light: [string, string, string];
		dark: [string, string, string];
	};
	windowBg: {
		light: string;
		dark: string;
	};
}

export const THEME_STORAGE_KEY = 'xpressclaw.theme';
export const STYLE_STORAGE_KEY = 'fusion.style';
export const DEFAULT_THEME: ThemePreference = 'system';
export const DEFAULT_STYLE: ThemeStyleId = 'codex';

export const THEME_STYLES: ThemeStyleMeta[] = [
	{
		id: 'codex',
		name: 'Codex 原生',
		tagline: '苹果桌面极简 · 清爽中性',
		swatches: {
			light: ['#ffffff', '#f3f4f6', '#0071e3'],
			dark: ['#111214', '#18191d', '#3b9eff'],
		},
		windowBg: { light: '#f3f4f6', dark: '#111214' },
	},
	{
		id: 'claude',
		name: 'Claude 暖纸',
		tagline: '温润米白书卷 · 柔和耐看',
		swatches: {
			light: ['#faf8f5', '#f1ece4', '#c96442'],
			dark: ['#1a1816', '#141210', '#e07b53'],
		},
		windowBg: { light: '#f1ece4', dark: '#141210' },
	},
	{
		id: 'linear',
		name: 'Linear 极客',
		tagline: '锐利高密度 · 专注工程',
		swatches: {
			light: ['#fcfcfd', '#f2f3f7', '#5e6ad2'],
			dark: ['#0b0c10', '#101218', '#7c86f5'],
		},
		windowBg: { light: '#f2f3f7', dark: '#0b0c10' },
	},
	{
		id: 'sage',
		name: '青瓷松绿',
		tagline: 'Fusion 经典焕新 · 清雅松翠',
		swatches: {
			light: ['#fcfdfc', '#f0f5f3', '#0f766e'],
			dark: ['#0c1211', '#111918', '#3ec9ad'],
		},
		windowBg: { light: '#f0f5f3', dark: '#0c1211' },
	},
	{
		id: 'nord',
		name: '北欧冰蓝',
		tagline: '低饱和冰川护眼 · 持久舒适',
		swatches: {
			light: ['#f8fafc', '#ecf0f6', '#5e81ac'],
			dark: ['#1e222a', '#242933', '#88c0d0'],
		},
		windowBg: { light: '#ecf0f6', dark: '#1e222a' },
	},
];

const listeners = new Set<() => void>();

function notifyListeners() {
	for (const listener of listeners) {
		try {
			listener();
		} catch {}
	}
}

export function subscribeTheme(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function isThemePreference(value: unknown): value is ThemePreference {
	return value === 'light' || value === 'dark' || value === 'system';
}

export function isThemeStyle(value: unknown): value is ThemeStyleId {
	return value === 'codex' || value === 'claude' || value === 'linear' || value === 'sage' || value === 'nord';
}

export function getThemeStyleMeta(id: ThemeStyleId): ThemeStyleMeta {
	return THEME_STYLES.find((item) => item.id === id) ?? THEME_STYLES[0];
}

export function getThemePreference(): ThemePreference {
	if (typeof window === 'undefined') return DEFAULT_THEME;
	try {
		const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
		return isThemePreference(stored) ? stored : DEFAULT_THEME;
	} catch {
		return DEFAULT_THEME;
	}
}

export function getThemeStyle(): ThemeStyleId {
	if (typeof window === 'undefined') return DEFAULT_STYLE;
	try {
		const stored = window.localStorage.getItem(STYLE_STORAGE_KEY);
		return isThemeStyle(stored) ? stored : DEFAULT_STYLE;
	} catch {
		return DEFAULT_STYLE;
	}
}

export function resolveTheme(
	preference: ThemePreference,
	systemPrefersDark = typeof window !== 'undefined'
		&& window.matchMedia('(prefers-color-scheme: dark)').matches,
): ResolvedTheme {
	if (preference === 'system') return systemPrefersDark ? 'dark' : 'light';
	return preference;
}

export function postNativeWindowMessage(payload: Record<string, unknown>): void {
	if (typeof window === 'undefined') return;
	try {
		const webkit = (window as unknown as {
			webkit?: { messageHandlers?: { fusionWindow?: { postMessage: (msg: unknown) => void } } };
		}).webkit;
		webkit?.messageHandlers?.fusionWindow?.postMessage(payload);
	} catch {}
}

export function isNativeMacOSApp(): boolean {
	if (typeof window === 'undefined' || typeof document === 'undefined') return false;
	const flagged = (window as unknown as { __FUSION_MACOS__?: boolean }).__FUSION_MACOS__ === true;
	if (flagged && document.documentElement.dataset.fusionMacos !== '1') {
		document.documentElement.dataset.fusionMacos = '1';
	}
	return flagged || document.documentElement.dataset.fusionMacos === '1';
}

function syncNativeAppearance(preference: ThemePreference, resolved: ResolvedTheme, style: ThemeStyleId) {
	const meta = getThemeStyleMeta(style);
	const background = resolved === 'dark' ? meta.windowBg.dark : meta.windowBg.light;
	postNativeWindowMessage({
		action: 'appearance',
		preference,
		mode: resolved,
		style,
		background,
	});
}

export function applyTheme(
	preference: ThemePreference,
	systemPrefersDark = typeof window !== 'undefined'
		&& window.matchMedia('(prefers-color-scheme: dark)').matches,
): ResolvedTheme {
	const resolved = resolveTheme(preference, systemPrefersDark);
	const style = getThemeStyle();
	if (typeof document !== 'undefined') {
		document.documentElement.classList.toggle('dark', resolved === 'dark');
		document.documentElement.dataset.theme = preference;
		document.documentElement.dataset.fusionStyle = style;
	}
	syncNativeAppearance(preference, resolved, style);
	return resolved;
}

export function applyThemeStyle(style: ThemeStyleId): ThemeStyleId {
	const valid = isThemeStyle(style) ? style : DEFAULT_STYLE;
	const preference = getThemePreference();
	const resolved = resolveTheme(preference);
	if (typeof document !== 'undefined') {
		document.documentElement.dataset.fusionStyle = valid;
	}
	syncNativeAppearance(preference, resolved, valid);
	return valid;
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.setItem(THEME_STORAGE_KEY, preference);
		} catch {
			// The theme still applies for this page when storage is unavailable.
		}
	}
	const resolved = applyTheme(preference);
	notifyListeners();
	return resolved;
}

export function setThemeStyle(style: ThemeStyleId): ThemeStyleId {
	const valid = isThemeStyle(style) ? style : DEFAULT_STYLE;
	if (typeof window !== 'undefined') {
		try {
			window.localStorage.setItem(STYLE_STORAGE_KEY, valid);
		} catch {}
	}
	const applied = applyThemeStyle(valid);
	notifyListeners();
	return applied;
}

export function initializeTheme(): () => void {
	if (typeof window === 'undefined') return () => {};

	const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
	const syncAll = () => {
		applyTheme(getThemePreference(), systemTheme.matches);
		notifyListeners();
	};
	const syncStored = (event: StorageEvent) => {
		if (event.key === THEME_STORAGE_KEY || event.key === STYLE_STORAGE_KEY || event.key === null) {
			syncAll();
		}
	};

	syncAll();
	if (typeof systemTheme.addEventListener === 'function') {
		systemTheme.addEventListener('change', syncAll);
	} else {
		systemTheme.addListener(syncAll);
	}
	window.addEventListener('storage', syncStored);

	return () => {
		if (typeof systemTheme.removeEventListener === 'function') {
			systemTheme.removeEventListener('change', syncAll);
		} else {
			systemTheme.removeListener(syncAll);
		}
		window.removeEventListener('storage', syncStored);
	};
}
