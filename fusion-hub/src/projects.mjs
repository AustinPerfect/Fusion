import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { conversationId } from './history-identity.mjs';
import { nowIso, store, uid } from './state.mjs';
import { antigravityProjects, codexProjects, doubaoProjects, localRoot, projectHome } from './project-sources.mjs';

const dataDir = process.env.FUSION_DATA_DIR || path.join(os.homedir(), '.fusion-hub');
const file = path.join(dataDir, 'projects.json');
const defaultConfig = () => ({ version: 1, projects: [], manual: [], assignments: {}, doubao: [] });
const providers = { codex: 'Codex', antigravity: 'Antigravity', doubao: '豆包 CLI' };
const aliasKey = (source) => source.provider + ':' + source.id;
const idFor = (source) => 'project-' + createHash('sha256').update(aliasKey(source)).digest('hex').slice(0, 22);
const union = (a, b) => [...new Set([...a, ...b])].sort();
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

export class ProjectError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

let catalog = defaultConfig();
let assignments = new Map();
let sourceIndex = new Map();
let discovery = [];
let syncedAt = null;
let syncNotice = '';

function readConfig() {
	try {
		const data = JSON.parse(fs.readFileSync(file, 'utf8'));
		if (data?.version !== 1 || !Array.isArray(data.projects) || !Array.isArray(data.manual)
			|| !Array.isArray(data.doubao) || !object(data.assignments)) throw new Error('format');
		return data;
	} catch (error) {
		if (error.code !== 'ENOENT') throw new ProjectError(409, 'projects.json 格式无法读取，请检查配置中的版本和字段。');
		return defaultConfig();
	}
}

function saveConfig(next) {
	fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const temp = path.join(dataDir, uid('projects') + '.pending');
	fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
	fs.renameSync(temp, file);
}

function consistentRoots(project, record) {
	return record.roots.length > 0 && record.roots.some((root) => project.roots.includes(root));
}

function groupProjects(config, scanned) {
	const rows = [];
	const old = new Map(config.projects.flatMap((entry) => (entry.sources ?? []).map((source) => [aliasKey(source), entry])));
	const used = new Set();
	for (const project of config.manual) {
		if (typeof project?.id !== 'string' || !/^project-[\w-]{1,90}$/.test(project.id)
			|| typeof project.name !== 'string' || !project.name.trim() || used.has(project.id)) continue;
		const roots = (Array.isArray(project.roots) ? project.roots : []).map(localRoot).filter(Boolean);
		rows.push({
			id: project.id, name: project.name.trim().slice(0, 180), roots: union([], roots), manual: true,
			sources: (Array.isArray(project.sources) ? project.sources : []).filter((source) =>
				Object.hasOwn(providers, source?.provider) && typeof source.id === 'string'),
		});
		used.add(project.id);
	}
	for (const record of scanned.flatMap((source) => source.projects)) {
		const alias = aliasKey(record);
		let target = rows.find((entry) => entry.sources.some((source) => aliasKey(source) === alias));
		if (!target) {
			const candidates = rows.filter((entry) => consistentRoots(entry, record)
				&& !entry.sources.some((source) => source.provider === record.provider));
			const identical = candidates.filter((entry) => entry.name.normalize('NFKC').toLocaleLowerCase() === record.name.normalize('NFKC').toLocaleLowerCase());
			target = candidates.length === 1 ? candidates[0] : identical.length === 1 ? identical[0] : undefined;
		}
		if (!target) {
			const previousId = old.get(alias)?.id;
			const id = previousId && !used.has(previousId) ? previousId : idFor(record);
			target = { id, name: record.name, roots: [], sources: [] };
			rows.push(target);
			used.add(id);
		}
		target.roots = union(target.roots, record.roots);
		const source = { provider: record.provider, id: record.id, name: record.name, ...(record.inferred ? { inferred: true } : {}) };
		target.sources = [...target.sources.filter((entry) => aliasKey(entry) !== alias), source];
	}
	for (const project of config.projects) {
		if (!used.has(project.id) && project.sources?.length && !project.manual &&
			!project.sources.some((source) => rows.some((row) => row.sources.some((entry) => aliasKey(entry) === aliasKey(source))))) {
			rows.push(project);
			used.add(project.id);
		}
	}
	return rows;
}

export function syncProjects() {
	try {
		const current = readConfig();
		const scanned = Object.entries({ codex: codexProjects, antigravity: antigravityProjects,
			doubao: () => doubaoProjects(store.state.delegations, current.doubao) }).map(([provider, read]) => {
			try { return read(); }
			catch { return { provider, available: false, error: true, projects: [], assignments: new Map() }; }
		});
		const next = { ...current, projects: groupProjects(current, scanned) };
		if (JSON.stringify(next) !== JSON.stringify(current) || !fs.existsSync(file)) saveConfig(next);
		const changed = JSON.stringify(next) !== JSON.stringify(catalog)
			|| scanned.reduce((count, source) => count + source.assignments.size, 0) !== assignments.size
			|| scanned.some(source => [...source.assignments].some(([id, membership]) => {
				const old = assignments.get(id);
				return !old || Object.keys(membership).some(key => membership[key] !== old[key]);
			}));
		catalog = next;
		const previousAssignments = assignments;
		assignments = new Map(scanned.flatMap((source) => [...source.assignments].map(([id, row]) => [id, { ...row, provider: source.provider }])));
		// Retire the one-turn exception once Desktop has moved on. A later manual
		// choice of the same lightweight model must be respected.
		for (const room of Object.values(store.state.chatRooms)) {
			const temporary = room.temporaryCodex;
			const thread = room.sessions?.['codex-worker'];
			if (!temporary || !thread) continue;
			const id = conversationId('codex', thread);
			const before = previousAssignments.get(id);
			const after = assignments.get(id);
			if (before?.model === temporary.model && before.effort === temporary.effort &&
				after?.model && after.effort && (after.model !== temporary.model || after.effort !== temporary.effort)) {
				delete room.temporaryCodex;
			}
		}
		sourceIndex = new Map(catalog.projects.flatMap((entry) => entry.sources.map((source) => [aliasKey(source), entry])));
		discovery = scanned.map(({ provider, available, error, projects, assignments }) => ({
			provider, label: providers[provider], available, error: Boolean(error), projects: projects.length, knownSessions: assignments.size,
		}));
		syncedAt = nowIso();
		syncNotice = '';
		if (changed) store.bumpRevision('conversations', 'projects');
	} catch (error) {
		syncNotice = error.message;
	}
	return catalogStatus();
}

export function startProjectMirror() {
	syncProjects();
	if (process.env.FUSION_PROJECT_SYNC !== 'off') setInterval(syncProjects, 15_000).unref();
}

export function catalogStatus() {
	return { projects: catalog.projects, sources: discovery, syncedAt, error: syncNotice || null };
}

export function getProject(id) {
	return catalog.projects.find((project) => project.id === id);
}

function nativeMembership(conversation) {
	const native = conversation.imported?.continuationId || conversation.codexThreadId ||
		(conversation.imported?.source === 'codex' && conversation.imported.nativeThreadId);
	return (native && assignments.get(conversationId('codex', native))) || assignments.get(conversation.id);
}

export function nativeThreadSelection(threadId) {
	const row = assignments.get(conversationId('codex', threadId));
	return row && { model: row.model, effort: row.effort };
}

export function nativeSelection(conversation) {
	const member = nativeMembership(conversation);
	return member?.provider === 'codex' && /^gpt-/.test(member.model) && member.effort
		? { model: member.model, effort: member.effort } : null;
}

export function projectFor(conversation) {
	if (!conversation) return null;
	if (Object.hasOwn(catalog.assignments, conversation.id)) return getProject(catalog.assignments[conversation.id]) ?? null;
	const explicit = getProject(conversation.project_id);
	if (explicit) return explicit;
	const membership = nativeMembership(conversation);
	if (membership?.projectless) return null;
	if (membership?.project) {
		const project = sourceIndex.get(aliasKey({ provider: membership.provider, id: membership.project }));
		if (project) return project;
	}
	if (membership?.primaryProject) {
		const primary = sourceIndex.get('codex:' + membership.primaryProject);
		if (primary) return primary;
	}
	const roomPath = store.state.chatRooms[conversation.id]?.workspace;
	const importedPath = conversation.imported && (Object.hasOwn(conversation.imported, 'workspace')
		? conversation.imported.workspace : roomPath !== store.state.workspace && roomPath);
	const cwd = localRoot(membership?.cwd || (conversation.imported ? importedPath : roomPath));
	if (!cwd) return null;
	const matches = catalog.projects.flatMap((project) => project.roots
		.filter((root) => root === cwd || (root !== '/' && root !== projectHome && cwd.startsWith(root + path.sep)))
		.map((root) => ({ project, length: root.length }))).sort((a, b) => b.length - a.length);
	if (!matches.length) return null;
	const best = matches.filter((match) => match.length === matches[0].length);
	return best.every(({ project }) => project.id === best[0].project.id) ? best[0].project : null;
}

export function assignProject(conversation, projectId) {
	if (projectId !== null && !getProject(projectId)) throw new ProjectError(404, '未找到这个项目。');
	if (!conversation || conversation.id === 'new' || conversation.trashAt) throw new ProjectError(404, '未找到可移动的对话。');
	const current = readConfig();
	current.assignments[conversation.id] = projectId;
	saveConfig(current);
	catalog.assignments = current.assignments;
	store.bumpRevision('conversations', 'projects');
}
