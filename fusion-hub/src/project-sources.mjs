import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { conversationId } from './history-identity.mjs';

export const projectHome = process.env.FUSION_PROJECT_SOURCE_HOME || os.homedir();

export function localRoot(value) {
	if (typeof value !== 'string' || !value) return null;
	try {
		const resolved = value.startsWith('file:') ? fileURLToPath(value) : value;
		if (!path.isAbsolute(resolved)) return null;
		const normalized = path.normalize(resolved).replace(/\/+$/, '') || '/';
		try { return fs.realpathSync.native(normalized).normalize('NFC'); }
		catch { return normalized.normalize('NFC'); }
	} catch { return null; }
}

const rootsOf = (values) => [...new Set(values.map(localRoot).filter(Boolean))].sort();
const namesIn = (directory) => fs.existsSync(directory) ? fs.readdirSync(directory).sort() : [];
const readJson = (filename) => JSON.parse(fs.readFileSync(filename, 'utf8'));
const columns = (db, table) => new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map((field) => field.name));

function inspectDatabase(file, visit) {
	const db = new DatabaseSync(file, { readOnly: true });
	try { return visit(db); }
	finally { db.close(); }
}

function catalogEntry(provider, id, name, roots) {
	if (typeof id !== 'string' || typeof name !== 'string' || !id.trim() || !name.trim()) return null;
	return { provider, id, name: name.trim().slice(0, 180), roots: rootsOf(roots) };
}

export function codexProjects() {
	const root = process.env.FUSION_HISTORY_CODEX_DIR || path.join(projectHome, '.codex');
	const projects = new Map();
	const assignments = new Map();
	const db = namesIn(root).filter((name) => /^state_\d+\.sqlite$/.test(name)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
	const metadata = path.join(root, '.codex-global-state.json');
	const global = fs.existsSync(metadata) ? readJson(metadata) : {};
	const localAliases = global['app-server-project-id-by-legacy-project-id-by-host']?.local || {};
	const oldIds = new Map(Object.entries(localAliases));
	const projectless = new Set(Array.isArray(global['projectless-thread-ids']) ? global['projectless-thread-ids'] : []);
	for (const p of Object.values(global['local-projects'] ?? {})) {
		const id = oldIds.get(p?.id) || p?.id;
		const entry = catalogEntry('codex', id, p?.name, Array.isArray(p?.rootPaths) ? p.rootPaths : []);
		if (entry) projects.set(entry.id, { ...entry, primaryRoot: localRoot(p.rootPaths?.[0]) });
	}
	for (const [id, value] of Object.entries(global['thread-project-assignments'] ?? {})) {
		const project = oldIds.get(value?.projectId) || value?.projectId;
		if (typeof project === 'string' && /^[a-f0-9-]{36}$/i.test(id)) assignments.set(conversationId('codex', id), { project, cwd: null });
	}
	if (db) inspectDatabase(path.join(root, db), (database) => {
		if (columns(database, 'projects').has('id') && columns(database, 'project_roots').has('project_id')) {
			const rows = database.prepare('SELECT p.id, p.name, r.path FROM projects p LEFT JOIN project_roots r ON r.project_id = p.id ORDER BY p.position, r.position').all();
			const native = new Map();
			for (const row of rows) {
				const entry = native.get(row.id) ?? catalogEntry('codex', row.id, row.name, []);
				if (!entry) continue;
				entry.primaryRoot ??= localRoot(row.path);
				entry.roots = rootsOf([...entry.roots, row.path]);
				native.set(row.id, entry);
			}
			for (const entry of native.values()) projects.set(entry.id, entry);
			// Desktop may expose both its old local record and a migrated native record.
			for (const old of [...projects.values()].filter((p) => !native.has(p.id))) {
				const same = [...native.values()].filter((p) => p.name === old.name && p.roots.join('\n') === old.roots.join('\n'));
				if (same.length !== 1) continue;
				projects.delete(old.id);
				for (const membership of assignments.values()) if (membership.project === old.id) membership.project = same[0].id;
			}
		}
		const fields = columns(database, 'threads');
		if (fields.has('id') && fields.has('cwd')) {
			const optional = ['project_id', 'model', 'reasoning_effort'].filter(name => fields.has(name));
			const query = 'SELECT ' + ['id', 'cwd', ...optional].join(', ') + ' FROM threads';
			for (const row of database.prepare(query).iterate()) {
				const id = conversationId('codex', row.id);
				const project = row.project_id || assignments.get(id)?.project || null;
				assignments.set(id, { project, cwd: localRoot(row.cwd), projectless: !project && projectless.has(row.id),
					model: row.model, effort: row.reasoning_effort });
			}
		}
	});
	// Some Desktop versions leave threads.project_id empty and resolve membership by
	// the first project root. Preserve the original root order before normalizing paths.
	const primary = new Map();
	for (const p of projects.values()) {
		if (p.primaryRoot) primary.set(p.primaryRoot, primary.has(p.primaryRoot) ? null : p.id);
	}
	for (const member of assignments.values()) member.primaryProject = primary.get(member.cwd);
	return { provider: 'codex', available: Boolean(db || fs.existsSync(metadata)), projects: [...projects.values()], assignments };
}

export function antigravityProjects() {
	const root = path.join(projectHome, '.gemini');
	const directory = path.join(root, 'config', 'projects');
	const projects = new Map();
	const assignments = new Map();
	for (const name of namesIn(directory).filter((name) => name.endsWith('.json'))) {
		const value = readJson(path.join(directory, name));
		const resources = value.projectResources?.resources;
		const entry = catalogEntry('antigravity', value.id || name.slice(0, -5), value.name,
			Array.isArray(resources) ? resources.map((res) => res?.folderUri) : []);
		if (entry) projects.set(entry.id, entry);
	}
	const extraRoots = new Map();
	for (const folder of ['antigravity-cli', 'antigravity']) {
		const database = path.join(root, folder, 'conversation_summaries.db');
		if (!fs.existsSync(database)) continue;
		inspectDatabase(database, (db) => {
			const keys = columns(db, 'conversation_summaries');
			if (!keys.has('conversation_id') || !keys.has('workspace_uris')) return;
			const rows = db.prepare('SELECT conversation_id, workspace_uris, ' +
				(keys.has('project_id') ? 'project_id' : 'NULL AS project_id') + ' FROM conversation_summaries' +
				(keys.has('nesting_depth') ? ' WHERE nesting_depth = 0' : ''));
			for (const row of rows.iterate()) {
				let roots = [];
				try {
					const data = JSON.parse(row.workspace_uris);
					if (Array.isArray(data)) roots = rootsOf(data);
				} catch {}
				const id = conversationId('antigravity-desktop', row.conversation_id);
				const existing = assignments.get(id);
				assignments.set(id, { project: row.project_id || existing?.project || null, cwd: roots[0] || existing?.cwd || null });
				if (row.project_id && roots.length) extraRoots.set(row.project_id, rootsOf([...(extraRoots.get(row.project_id) ?? []), ...roots]));
			}
		});
	}
	for (const entry of projects.values()) {
		const candidates = extraRoots.get(entry.id) ?? [];
		if (!entry.roots.length && candidates.length === 1) entry.roots = candidates;
	}
	return { provider: 'antigravity', available: projects.size > 0 || assignments.size > 0, projects: [...projects.values()], assignments };
}

export function doubaoProjects(delegations, configured = []) {
	const projects = new Map();
	const assignments = new Map();
	for (const row of configured) {
		const entry = catalogEntry('doubao', row?.id, row?.name, Array.isArray(row?.roots) ? row.roots : []);
		if (!entry) continue;
		projects.set(entry.id, entry);
		for (const session of Array.isArray(row.sessions) ? row.sessions : []) {
			if (typeof session === 'string' && session) assignments.set(conversationId('doubao', session), { project: entry.id, cwd: null });
		}
	}
	for (const run of delegations) {
		if (run.workerId !== 'deepseek-v4-1-flash' || !run.nativeSessionId) continue;
		const id = conversationId('doubao', run.nativeSessionId);
		const root = localRoot(run.workspace);
		if (!root || root === projectHome || /\/(?:var\/folders|private\/var\/folders|tmp|Codex专用废纸篓)\//.test(root)) continue;
		const membership = assignments.get(id);
		const workspaceId = 'workspace-' + createHash('sha256').update(root).digest('hex').slice(0, 20);
		const explicit = [...projects.values()].find((entry) => entry.roots.includes(root) && !entry.inferred);
		const project = membership?.project || explicit?.id || workspaceId;
		if (!projects.has(project)) projects.set(project, { ...catalogEntry('doubao', project, path.basename(root), [root]), inferred: true });
		assignments.set(id, { project, cwd: root });
	}
	return { provider: 'doubao', available: projects.size > 0 || assignments.size > 0, projects: [...projects.values()], assignments };
}
