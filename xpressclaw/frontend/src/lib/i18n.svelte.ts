import { browser } from '$app/environment';
import { postNativeWindowMessage } from './theme';

export type LocalePreference = 'system' | 'zh' | 'en';
export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'fusion.locale';

function detectSystemLocale(): Locale {
	if (!browser) return 'zh';
	const lang = (navigator.language || navigator.languages?.[0] || '').toLowerCase();
	return lang.startsWith('zh') ? 'zh' : 'en';
}

function readStoredPreference(): LocalePreference {
	if (!browser) return 'system';
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw === 'zh' || raw === 'en' || raw === 'system') return raw;
	} catch {}
	return 'system';
}

function resolve(pref: LocalePreference): Locale {
	return pref === 'system' ? detectSystemLocale() : pref;
}

function applyDocumentLocale(locale: Locale) {
	if (!browser) return;
	document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
	document.documentElement.dataset.fusionLocale = locale;
	postNativeWindowMessage({ action: 'locale', locale });
}

class I18nStore {
	preference = $state<LocalePreference>('system');
	locale = $state<Locale>('zh');

	constructor() {
		if (browser) {
			const pref = readStoredPreference();
			this.preference = pref;
			this.locale = resolve(pref);
			applyDocumentLocale(this.locale);
		}
	}

	setPreference(next: LocalePreference) {
		this.preference = next;
		this.locale = resolve(next);
		if (browser) {
			try {
				localStorage.setItem(STORAGE_KEY, next);
			} catch {}
			applyDocumentLocale(this.locale);
		}
	}

	get isEn(): boolean {
		return this.locale === 'en';
	}
}

export const i18n = new I18nStore();

export function t(zh: string, en: string): string {
	return i18n.locale === 'en' ? en : zh;
}

export function formatLocaleDate(date: Date | string, opts?: Intl.DateTimeFormatOptions): string {
	const d = typeof date === 'string' ? new Date(date) : date;
	if (Number.isNaN(d.valueOf())) return '';
	return new Intl.DateTimeFormat(i18n.locale === 'en' ? 'en-US' : 'zh-CN', opts).format(d);
}
