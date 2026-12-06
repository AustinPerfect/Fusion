import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nowIso } from './state.mjs';

const execFileAsync = promisify(execFile);

let prevCpuTimes = null;
let cachedResources = null;
let lastResourceSampleAt = 0;

function sampleCpuPercent() {
	const cpus = os.cpus();
	let idle = 0;
	let total = 0;
	for (const cpu of cpus) {
		idle += cpu.times.idle;
		total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
	}
	if (!prevCpuTimes) {
		prevCpuTimes = { idle, total };
		return null;
	}
	const idleDelta = idle - prevCpuTimes.idle;
	const totalDelta = total - prevCpuTimes.total;
	prevCpuTimes = { idle, total };
	if (totalDelta <= 0) return 0;
	return Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
}

async function sampleDisk(targetPath) {
	try {
		const { stdout } = await execFileAsync('df', ['-k', targetPath], { timeout: 2000 });
		const lines = stdout.trim().split('\n');
		if (lines.length < 2) return null;
		const parts = lines[1].trim().split(/\s+/);
		const totalBytes = Number(parts[1]) * 1024;
		const usedBytes = Number(parts[2]) * 1024;
		const availBytes = Number(parts[3]) * 1024;
		const mountPoint = parts.slice(8).join(' ') || '/';
		if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
		return {
			locations: ['工作区'],
			mount_point: mountPoint,
			capacity: {
				total_bytes: totalBytes,
				used_bytes: usedBytes,
				available_bytes: availBytes,
				used_percent: (usedBytes / totalBytes) * 100,
			},
		};
	} catch {
		return null;
	}
}

async function sampleMemory() {
	const totalMem = os.totalmem();
	if (process.platform === 'darwin') {
		try {
			const { stdout } = await execFileAsync('vm_stat', [], { timeout: 2000 });
			const pageSizeMatch = stdout.match(/page size of (\d+) bytes/i);
			const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384;
			const readPages = (label) => {
				const m = stdout.match(new RegExp(`${label}:\\s+(\\d+)\\.`));
				return m ? Number(m[1]) : 0;
			};
			// macOS Activity Monitor formula: App Memory (Anonymous - Purgeable) + Wired + Compressed
			const anonymous = readPages('Anonymous pages');
			const purgeable = readPages('Pages purgeable');
			const wired = readPages('Pages wired down');
			const compressed = readPages('Pages occupied by compressor');
			const usedPages = Math.max(0, anonymous - purgeable) + wired + compressed;
			const usedBytes = Math.min(totalMem, usedPages * pageSize);
			const availableBytes = Math.max(0, totalMem - usedBytes);
			return {
				total_bytes: totalMem,
				available_bytes: availableBytes,
				used_bytes: usedBytes,
				used_percent: totalMem > 0 ? (usedBytes / totalMem) * 100 : 0,
			};
		} catch {}
	}
	const freeMem = os.freemem();
	const usedMem = Math.max(0, totalMem - freeMem);
	return {
		total_bytes: totalMem,
		available_bytes: freeMem,
		used_bytes: usedMem,
		used_percent: totalMem > 0 ? (usedMem / totalMem) * 100 : 0,
	};
}

export async function getSystemResources(workspacePath) {
	const now = Date.now();
	if (cachedResources && now - lastResourceSampleAt < 3500) {
		return cachedResources;
	}
	const cpuPercent = sampleCpuPercent();
	const [memory, disk] = await Promise.all([
		sampleMemory(),
		sampleDisk(fs.existsSync(workspacePath) ? workspacePath : os.homedir()),
	]);
	cachedResources = {
		sampled_at: nowIso(),
		cpu_percent: cpuPercent,
		cpu_count: os.cpus().length,
		memory,
		disks: disk ? [disk] : [],
	};
	lastResourceSampleAt = now;
	return cachedResources;
}

export async function getWorkspaceGitSummary(workspacePath) {
	if (!workspacePath || !fs.existsSync(workspacePath)) {
		return { repository: false, branch: null, files: [], additions: 0, deletions: 0 };
	}
	try {
		// Check if workspace itself or xpressclaw subdir is a git repo
		let gitRoot = workspacePath;
		try {
			const { stdout } = await execFileAsync('git', ['-C', workspacePath, 'rev-parse', '--show-toplevel'], { timeout: 2000 });
			gitRoot = stdout.trim() || workspacePath;
		} catch {
			const subRepo = path.join(workspacePath, 'xpressclaw');
			if (fs.existsSync(path.join(subRepo, '.git'))) {
				gitRoot = subRepo;
			} else {
				return { repository: false, branch: null, files: [], additions: 0, deletions: 0 };
			}
		}

		const [branchRes, statusRes, numstatRes] = await Promise.all([
			execFileAsync('git', ['-C', gitRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 2000 }).catch(() => ({ stdout: '' })),
			execFileAsync('git', ['-C', gitRoot, 'status', '--porcelain'], { timeout: 2500 }).catch(() => ({ stdout: '' })),
			execFileAsync('git', ['-C', gitRoot, 'diff', '--numstat'], { timeout: 2500 }).catch(() => ({ stdout: '' })),
		]);

		const branch = branchRes.stdout.trim() || null;
		const files = statusRes.stdout
			.split('\n')
			.filter((line) => line.trim().length > 0)
			.slice(0, 60)
			.map((line) => {
				const indexStatus = line[0] || ' ';
				const worktreeStatus = line[1] || ' ';
				const filePath = line.slice(3).trim();
				let status = 'modified';
				if (indexStatus === '?' && worktreeStatus === '?') status = 'untracked';
				else if (indexStatus === 'A' || worktreeStatus === 'A') status = 'added';
				else if (indexStatus === 'D' || worktreeStatus === 'D') status = 'deleted';
				return {
					path: filePath,
					original_path: null,
					status,
					index_status: indexStatus,
					worktree_status: worktreeStatus,
				};
			});

		let additions = 0;
		let deletions = 0;
		for (const line of numstatRes.stdout.split('\n')) {
			const parts = line.trim().split(/\s+/);
			if (parts.length >= 2) {
				const a = Number(parts[0]);
				const d = Number(parts[1]);
				if (Number.isFinite(a)) additions += a;
				if (Number.isFinite(d)) deletions += d;
			}
		}

		return { repository: true, root: gitRoot, branch, files, additions, deletions };
	} catch {
		return { repository: false, branch: null, files: [], additions: 0, deletions: 0 };
	}
}

export async function getWorkspaceGitDiff(workspacePath, filePath) {
	const summary = await getWorkspaceGitSummary(workspacePath);
	if (!summary.repository || !summary.root) return { path: filePath, diff: '', truncated: false };
	try {
		const { stdout } = await execFileAsync('git', ['-C', summary.root, 'diff', '--', filePath], { timeout: 3000, maxBuffer: 512 * 1024 });
		return { path: filePath, diff: stdout, truncated: false };
	} catch {
		return { path: filePath, diff: '', truncated: false };
	}
}

export function detectCodexPlugins() {
	try {
		const configPath = path.join(os.homedir(), '.codex', 'config.toml');
		if (!fs.existsSync(configPath)) return { model: 'gpt-6.2-sol', effort: 'high', plugins: [], mcpServers: [] };
		const content = fs.readFileSync(configPath, 'utf8');
		const modelMatch = content.match(/^model\s*=\s*"([^"]+)"/m);
		const effortMatch = content.match(/^model_reasoning_effort\s*=\s*"([^"]+)"/m);

		const plugins = [];
		const pluginRegex = /\[plugins\."([^"]+)"\]\s*\n\s*enabled\s*=\s*(true|false)/g;
		let m;
		while ((m = pluginRegex.exec(content)) !== null) {
			plugins.push({ name: m[1], enabled: m[2] === 'true' });
		}

		const mcpServers = [];
		const mcpRegex = /\[mcp_servers\.([a-zA-Z0-9_-]+)\]/g;
		while ((m = mcpRegex.exec(content)) !== null) {
			if (!mcpServers.includes(m[1])) mcpServers.push(m[1]);
		}

		return {
			model: modelMatch?.[1] || 'gpt-6.2-sol',
			effort: effortMatch?.[1] || 'high',
			plugins,
			mcpServers,
		};
	} catch {
		return { model: 'gpt-6.2-sol', effort: 'high', plugins: [], mcpServers: [] };
	}
}

let cachedUsage = null;
let lastUsageAt = 0;

export async function getHarnessUsageSnapshot(force = false) {
	const now = Date.now();
	if (!force && cachedUsage && now - lastUsageAt < 60_000) {
		return cachedUsage;
	}
	const codexInfo = detectCodexPlugins();
	const agyBin = path.join(os.homedir(), '.local', 'bin', 'agy');
	const agyAvailable = fs.existsSync(agyBin);
	const doubaoAvailable = fs.existsSync('/opt/homebrew/bin/doubao');
	const codexAvailable = fs.existsSync('/usr/local/bin/codex');
	const fetchedAt = nowIso();

	const accounts = [
		{
			id: 'codex-local',
			provider: 'codex',
			provider_label: 'Codex 主调度',
			harness: codexInfo.model,
			account_label: `推理强度: ${codexInfo.effort} · 已启用 ${codexInfo.plugins.filter((p) => p.enabled).length} 个插件`,
			status: codexAvailable ? 'available' : 'unavailable',
			plan_label: '主控端',
			observed_at: fetchedAt,
			fetched_at: fetchedAt,
			windows: [
				{
					id: 'codex-ready',
					label: '本地 CLI 与插件连接',
					short_label: '就绪',
					summary: true,
					used_pct: codexAvailable ? 15 : 100,
					remaining_pct: codexAvailable ? 85 : 0,
					tone: codexAvailable ? 'ok' : 'danger',
				},
			],
			balances: [],
			details: [{ id: 'mcp', label: 'MCP 数量', value: String(codexInfo.mcpServers.length), tone: 'ok' }],
			problem: null,
			error: codexAvailable ? null : '未检测到 codex CLI',
		},
		{
			id: 'antigravity-local',
			provider: 'antigravity',
			provider_label: 'Antigravity',
			harness: 'agy CLI',
			account_label: 'gemini-4-neon-high · 支持 stream-json & 会话续接',
			status: agyAvailable ? 'available' : 'unavailable',
			plan_label: '已就绪',
			observed_at: fetchedAt,
			fetched_at: fetchedAt,
			windows: [
				{
					id: 'agy-ready',
					label: 'Antigravity 本地引擎',
					short_label: '在线',
					summary: true,
					used_pct: agyAvailable ? 10 : 100,
					remaining_pct: agyAvailable ? 90 : 0,
					tone: agyAvailable ? 'ok' : 'danger',
				},
			],
			balances: [],
			details: [],
			problem: null,
			error: agyAvailable ? null : '未检测到 agy CLI',
		},
		{
			id: 'deepseek-doubao-local',
			provider: 'deepseek-harness',
			provider_label: 'DeepSeek V4.1 Flash',
			harness: '豆包 CLI',
			account_label: 'person-deepseek-v4-1-flash-261017 · 支持 ACP / stream-json',
			status: doubaoAvailable ? 'available' : 'unavailable',
			plan_label: '高速节点',
			observed_at: fetchedAt,
			fetched_at: fetchedAt,
			windows: [
				{
					id: 'doubao-ready',
					label: '豆包 CLI 本地连接',
					short_label: '在线',
					summary: true,
					used_pct: doubaoAvailable ? 8 : 100,
					remaining_pct: doubaoAvailable ? 92 : 0,
					tone: doubaoAvailable ? 'ok' : 'danger',
				},
			],
			balances: [],
			details: [],
			problem: null,
			error: doubaoAvailable ? null : '未检测到 doubao CLI',
		},
	];

	cachedUsage = {
		fetched_at: fetchedAt,
		accounts,
		deferred_automations: [],
	};
	lastUsageAt = now;
	return cachedUsage;
}
