import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { listAvailablePrimaryModels, readPrimaryModels } from './codex-catalog.mjs';
import { store, WORKER_DEFINITIONS } from './state.mjs';

const run = promisify(execFile);
const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const codexLevels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const workerNames = {
	'codex-worker': 'Codex',
	antigravity: 'Antigravity',
	'deepseek-v4-1-flash': 'DeepSeek（豆包 CLI）',
};
const defaults = {
	'codex-worker': 'gpt-6.2-sol',
	antigravity: 'gemini-4-neon-medium',
	'deepseek-v4-1-flash': 'person-deepseek-v4-1-flash-261017',
};

function option(id, label, supported = levels, defaultEffort = 'medium') {
	const known = levels.filter((level) => supported.includes(level));
	const extra = supported.filter((level) => typeof level === 'string' && level && !known.includes(level));
	const efforts = [...known, ...extra];
	return { id, label, efforts, defaultEffort: efforts.includes(defaultEffort) ? defaultEffort : efforts[0] ?? null };
}

function antigravityOption(id, label) {
	const fixedEffort = levels.find((effort) => id.endsWith('-' + effort));
	return option(id, label, fixedEffort ? [fixedEffort] : [], fixedEffort);
}

const fallback = {
	antigravity: ['neon', 'hydrogen', 'carbon'].flatMap((family) => {
		const variants = family === 'carbon' ? levels.slice(0, 3) : levels.slice(0, 4);
		return variants.map((effort) => {
			const id = 'gemini-4-' + family + '-' + effort;
			return antigravityOption(id, id);
		});
	}),
	'deepseek-v4-1-flash': [
		option(defaults['deepseek-v4-1-flash'], 'DeepSeek V4.1 Flash'),
		option('person-deepseek-v4-pro-ga-260813', 'DeepSeek V4 Pro', levels, 'high'),
		option('person-qwen4-max', 'Qwen 4 Max', ['low', 'high', 'xhigh'], 'high'),
		option('person-kimi-k3-1-pro-261111', 'Kimi K3.1 Pro', levels, 'high'),
		option('person-glm-5-4', 'GLM 5.4', ['low', 'high', 'max'], 'high'),
	],
};
const cache = new Map();

function cachedOptions(worker) {
	if (worker === 'codex-worker') {
		return listAvailablePrimaryModels().map((model) => option(model.slug, model.displayName, model.efforts ?? codexLevels, model.defaultEffort));
	}
	return cache.get(worker)?.options ?? fallback[worker];
}

async function loadProviderModels(worker) {
	const previous = cache.get(worker);
	if (previous?.pending) return previous.pending;
	if (previous?.expiresAt > Date.now()) return;
	const cli = WORKER_DEFINITIONS.find((entry) => entry.id === worker)?.cli;
	const isAntigravity = worker === 'antigravity';
	const entry = { ...previous };
	cache.set(worker, entry);
	entry.pending = (async () => {
		try {
			const { stdout } = await run(cli, isAntigravity ? ['models'] : ['model', 'list', '--json'], {
				timeout: isAntigravity ? 12_000 : 5_000, maxBuffer: 512 * 1024,
			});
			const options = isAntigravity
				? stdout.trim().split(/\r?\n/).map((line) => line.split('\t')).filter(([id, label]) => label && /^[\w.-]+$/.test(id)).map(([id, label]) => antigravityOption(id, label))
				: JSON.parse(stdout).result.models.filter((model) => typeof model.id === 'string' && typeof model.name === 'string')
					.map((model) => option(model.id, model.name, model.efforts || [], model.default_effort));
			if (!options.length) throw new Error('模型目录为空');
			entry.options = options;
			entry.expiresAt = Date.now() + 10 * 60_000;
		} catch {
			entry.expiresAt = Date.now() + 30_000;
			entry.stale = true;
			return;
		} finally {
			entry.pending = null;
		}
		entry.stale = false;
	})();
	await entry.pending;
}

// Read only the top-level user choice. Never carry a provider, credential or
// virtual Fusion model into a native session. Keep explicit Fusion settings.
let previousConfig;
function desktopDefault() {
	try {
		const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
		const modified = fs.statSync(file).mtimeMs;
		if (previousConfig?.file === file && previousConfig.modified === modified) return previousConfig.value;
		const head = fs.readFileSync(file, 'utf8').split(/^\s*\[/m, 1)[0];
		const model = /^\s*model\s*=\s*["'](gpt-[\w.-]+)["']/m.exec(head)?.[1];
		const effort = /^\s*model_reasoning_effort\s*=\s*["'](\w+)["']/m.exec(head)?.[1];
		const value = model && { model, effort };
		previousConfig = { file, modified, value };
		return value;
	} catch { return null; }
}

// Only implicit defaults may fall back. Explicit selections remain visible for correction.
export function codexChoices() {
	return readPrimaryModels()?.map(m => option(m.slug, m.displayName, m.efforts ?? codexLevels, m.defaultEffort)) ?? null;
}

export function codexDefault(choices, configured, effort = 'medium') {
	const desktop = choices?.find(c => c.id === configured?.model);
	const choice = desktop ?? choices?.find(c => c.id === defaults['codex-worker'])
		?? choices?.find(c => c.id.startsWith('gpt-')) ?? choices?.[0];
	if (!choice) return { model: configured?.model || defaults['codex-worker'], effort: configured?.effort || effort };
	const desired = desktop ? configured.effort : effort;
	return { model: choice.id, effort: choice.efforts.includes(desired) ? desired : choice.defaultEffort };
}

export function workerSelection(worker, preferences, forDispatch = false, choices) {
	const model = forDispatch && worker === 'antigravity' ? 'gemini-4-neon-high' : defaults[worker];
	const effort = forDispatch && worker !== 'deepseek-v4-1-flash' ? 'high' : 'medium';
	const saved = preferences?.[worker] ?? store.state.nodeModels?.[worker];
	if (saved) return saved;
	if (worker !== 'codex-worker') return { model, effort };
	return codexDefault(choices === undefined ? codexChoices() : choices, forDispatch ? null : desktopDefault(), effort);
}

export async function modelSettings(preferences, forDispatch = false) {
	await Promise.all(['antigravity', 'deepseek-v4-1-flash'].map(loadProviderModels));
	return Object.entries(workerNames).map(([worker, name]) => ({
		worker, name, selected: workerSelection(worker, preferences, forDispatch), choices: cachedOptions(worker),
		catalogStale: Boolean(cache.get(worker)?.stale),
	}));
}

export function validateWorkerSelection(input) {
	const { worker, model, effort } = input ?? {};
	if (!Object.hasOwn(workerNames, worker)) throw new Error('请选择有效的执行节点。');
	const choice = cachedOptions(worker)?.find((entry) => entry.id === model);
	if (!choice) throw new Error('该模型不在当前节点的模型目录中。请刷新后重试。');
	if (effort != null && effort !== 'auto' && !choice.efforts.includes(effort)) throw new Error('所选模型不支持此推理档位。');
	return { worker, model, effort: effort === 'auto' ? 'auto' : (effort ?? choice.defaultEffort) };
}
