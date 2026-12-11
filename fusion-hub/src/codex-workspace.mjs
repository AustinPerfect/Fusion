import { execFile } from 'node:child_process';
import { lstat, mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execGit = promisify(execFile);
const endpoint = '/api/fusion/codex/workspace';
const maxDiffBytes = 512 * 1024;
const conflictStatuses = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
const methods = new Map([
	['', 'GET'],
	['/diff', 'GET'],
	['/stage', 'POST'],
	['/unstage', 'POST'],
	['/worktree', 'POST'],
]);

class WorkspaceError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

async function git(cwd, args, { acceptable = [], limit = 4 * 1024 * 1024, truncate = false, literal = true } = {}) {
	const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
	for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_NAMESPACE',
		'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']) {
		delete env[name];
	}
	try {
		const flags = literal ? ['--no-pager', '--literal-pathspecs'] : ['--no-pager'];
		const result = await execGit('git', [...flags, '-c', 'core.quotepath=false', ...args], {
			cwd, env, encoding: 'utf8', timeout: 15_000, maxBuffer: limit, windowsHide: true,
		});
		return { output: result.stdout, code: 0, truncated: false };
	} catch (error) {
		if (acceptable.includes(error.code)) {
			return { output: error.stdout || '', code: error.code, truncated: false };
		}
		if (truncate && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
			return { output: (error.stdout || '').slice(0, limit), code: 0, truncated: true };
		}
		throw new WorkspaceError(
			error.code === 'ENOENT' ? 503 : 409,
			error.code === 'ENOENT' ? '找不到 Git。' : error.stderr?.trim().slice(0, 500) || 'Git 操作未完成。',
		);
	}
}

const endsAt = (value) => value.replace(/\r?\n$/, '');

async function workspace(cwd) {
	if (typeof cwd !== 'string' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
		throw new WorkspaceError(400, '请提供当前对话的绝对工作目录。');
	}
	let dir;
	try {
		dir = await realpath(cwd);
		if (!(await stat(dir)).isDirectory()) throw new Error();
	} catch {
		throw new WorkspaceError(404, '工作目录不存在。');
	}
	const rootAt = async (candidate) => {
		const { output, code } = await git(candidate, ['rev-parse', '--show-toplevel'], { acceptable: [128] });
		return code === 0 ? realpath(endsAt(output)) : null;
	};

	let root = await rootAt(dir);
	if (!root) {
		// The Fusion source directory contains a separately tracked XpressClaw checkout.
		const nested = path.join(dir, 'xpressclaw');
		const metadata = await lstat(nested).catch(() => null);
		if (metadata?.isDirectory()) root = await rootAt(nested);
	}
	if (!root) throw new WorkspaceError(404, '当前工作目录没有 Git 仓库。');
	return { cwd: dir, root };
}

function parseStatus(output) {
	const entries = output.split('\0');
	const files = [];
	for (let i = 0; i < entries.length && entries[i]; i++) {
		const [indexStatus, worktreeStatus] = entries[i];
		const file = entries[i].slice(3);
		const rename = indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C';
		const originalPath = rename ? entries[++i] : undefined;
		files.push({
			path: file, originalPath, indexStatus, worktreeStatus,
			untracked: indexStatus === '?',
			conflicted: conflictStatuses.has(indexStatus + worktreeStatus),
		});
	}
	return files;
}

async function changedFiles(root) {
	const { output } = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
	return parseStatus(output);
}

function parseWorktrees(output) {
	const worktrees = [];
	for (const row of output.split('\0\0')) {
		if (!row) continue;
		const record = Object.fromEntries(row.split('\0').map((line) => {
			const firstSpace = line.indexOf(' ');
			return firstSpace === -1 ? [line, true] : [line.slice(0, firstSpace), line.slice(firstSpace + 1)];
		}));
		if (typeof record.worktree !== 'string') continue;
		worktrees.push({
			path: record.worktree,
			branch: typeof record.branch === 'string' ? record.branch.replace(/^refs\/heads\//, '') : null,
			head: record.HEAD ?? null,
			bare: Boolean(record.bare),
			locked: Object.hasOwn(record, 'locked'),
			prunable: Object.hasOwn(record, 'prunable'),
		});
	}
	return worktrees;
}

async function snapshot({ cwd, root }) {
	const [files, head, branch, worktreeResult, branchResult] = await Promise.all([
		changedFiles(root),
		git(root, ['rev-parse', '--short', 'HEAD'], { acceptable: [128] }),
		git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { acceptable: [1] }),
		git(root, ['worktree', 'list', '--porcelain', '-z']),
		git(root, ['for-each-ref', '--sort=refname', '--format=%(refname:short)%00%(objectname:short)', 'refs/heads/']),
	]);
	const name = endsAt(branch.output) || null;
	const worktrees = parseWorktrees(worktreeResult.output);
	const locations = new Map(worktrees.filter((entry) => entry.branch).map((entry) => [entry.branch, entry.path]));
	const branches = branchResult.output.split('\n').filter(Boolean).map((entry) => {
		const [ref, commit] = entry.split('\0');
		return { name: ref, head: commit, current: ref === name, worktreePath: locations.get(ref) };
	});
	return { cwd, root, files, head: endsAt(head.output) || null, branch: name, branches, worktrees };
}

function pathInside(root, file) {
	const relative = path.relative(root, path.resolve(root, file));
	return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function checkPath(root, file) {
	if (typeof file !== 'string' || !file || file.includes('\0') || path.isAbsolute(file) || !pathInside(root, file)) {
		throw new WorkspaceError(400, '请选择仓库内的文件。');
	}
}

async function diff(root, file, staged) {
	const options = { acceptable: [1], limit: maxDiffBytes, truncate: true };
	const params = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
	if (staged) params.push('--cached');
	if (file !== null) {
		checkPath(root, file);
		const changed = (await changedFiles(root)).find((entry) => entry.path === file);
		if (changed?.untracked && !staged) {
			const result = await git(root, [...params, '--no-index', '--', '/dev/null', file], options);
			return { diff: result.output, truncated: result.truncated };
		}
		params.push('--', file);
		if (changed?.originalPath && (staged ? changed.indexStatus : changed.worktreeStatus) === 'R') {
			params.push(changed.originalPath);
		}
	}
	const result = await git(root, params, options);
	return { diff: result.output, truncated: result.truncated };
}

async function changeIndex(root, file, stage) {
	checkPath(root, file);
	const entry = (await changedFiles(root)).find((item) => item.path === file);
	if (!entry || (stage ? entry.worktreeStatus === ' ' : entry.untracked || entry.indexStatus === ' ')) {
		throw new WorkspaceError(409, '文件的状态已变更，请刷新工作区。');
	}

	const status = stage ? entry.worktreeStatus : entry.indexStatus;
	const files = [file];
	if (status === 'R' && entry.originalPath) files.push(entry.originalPath);
	if (stage) {
		await git(root, ['add', '--', ...files]);
		return;
	}
	const head = await git(root, ['rev-parse', '--verify', 'HEAD'], { acceptable: [128] });
	const args = head.code === 0 ? ['restore', '--staged'] : ['rm', '--cached', '--force'];
	await git(root, [...args, '--', ...files]);
}

async function createWorktree(root, name, existing) {
	if (typeof name !== 'string' || name.length > 100 || !/^[\p{L}\p{N}._/-]+$/u.test(name) || name.startsWith('-')) {
		throw new WorkspaceError(400, '请输入有效的分支名称。');
	}
	await git(root, ['check-ref-format', 'refs/heads/' + name]);
	if (existing) await git(root, ['show-ref', '--verify', 'refs/heads/' + name]);
	const directory = name.replaceAll('/', '-');
	const ignored = await git(root, ['check-ignore', '--quiet', '--', path.join('.worktrees', directory)], { acceptable: [1], literal: false });
	const parent = ignored.code === 0 ? path.join(root, '.worktrees') : root + '.worktrees';
	try {
		await mkdir(parent);
	} catch (error) {
		if (error.code !== 'EEXIST') throw error;
	}
	if (!(await lstat(parent)).isDirectory() || await realpath(parent) !== parent) {
		throw new WorkspaceError(409, '工作树父目录不是普通目录。');
	}
	const target = path.join(parent, directory);
	const occupied = await lstat(target).then(() => true, (error) => {
		if (error.code === 'ENOENT') return false;
		throw error;
	});
	if (occupied) throw new WorkspaceError(409, '工作树目录已存在。');

	const options = existing ? [] : ['-b', name];
	const revision = existing ? name : 'HEAD';
	await git(root, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--no-guess-remote', ...options, '--', target, revision]);
	return target;
}

function json(res, status, data) {
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
	res.end(JSON.stringify(data));
}

async function readJson(req) {
	const chunks = [];
	let total = 0;
	for await (const chunk of req) {
		total += chunk.length;
		if (total > 16 * 1024) throw new WorkspaceError(413, '工作区请求过大。');
		chunks.push(chunk);
	}
	try {
		const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error();
		return body;
	} catch {
		throw new WorkspaceError(400, '工作区请求格式无效。');
	}
}

export async function handleCodexWorkspaceRoutes(req, res, url) {
	if (!url.pathname.startsWith(endpoint)) return false;
	const action = url.pathname.slice(endpoint.length);
	if (!methods.has(action)) return false;
	if (req.method !== methods.get(action)) {
		json(res, 405, { error: '工作区接口不支持此请求方法。' });
		return true;
	}

	try {
		const body = req.method === 'POST' ? await readJson(req) : null;
		const location = await workspace(body?.cwd ?? url.searchParams.get('cwd'));
		if (action === '/diff') {
			json(res, 200, await diff(location.root, url.searchParams.get('path'), url.searchParams.get('staged') === '1'));
		} else if (action === '/worktree') {
			const worktreePath = await createWorktree(location.root, body.branch, body.existing === true);
			json(res, 201, { worktreePath, ...await snapshot(location) });
		} else {
			if (body) await changeIndex(location.root, body.path, action === '/stage');
			json(res, 200, await snapshot(location));
		}
	} catch (error) {
		if (!res.destroyed) json(res, error instanceof WorkspaceError ? error.status : 500, {
			error: error instanceof WorkspaceError ? error.message : '无法读取或更新 Git 工作区。',
		});
	}
	return true;
}
