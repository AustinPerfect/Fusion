import fs from 'node:fs/promises';
import path from 'node:path';

const endpoint = '/api/fusion/plugins/inspect';
const maxJsonBytes = 256 * 1024;
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

function inside(root, candidate) {
	const relative = path.relative(root, candidate);
	return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function localFile(root, relative) {
	if (typeof relative !== 'string' || relative.length > 1024 || path.isAbsolute(relative)) return null;
	const candidate = path.resolve(root, relative);
	if (!inside(root, candidate)) return null;
	const real = await fs.realpath(candidate).catch(() => null);
	return real && inside(root, real) ? real : null;
}

async function readManifest(root, relative, unreadable) {
	const file = await localFile(root, relative);
	if (!file) return null;
	try {
		const stat = await fs.stat(file);
		if (!stat.isFile() || stat.size > maxJsonBytes) throw invalid('配置文件大小或类型不支持。');
		const data = JSON.parse(await fs.readFile(file, 'utf8'));
		if (!object(data)) throw invalid('配置必须是 JSON 对象。');
		return data;
	} catch {
		unreadable.add(relative);
		return null;
	}
}

async function skillsIn(root, relative) {
	const folder = await localFile(root, relative);
	if (!folder) return [];
	const names = new Set();
	if (await localFile(root, path.join(relative, 'SKILL.md'))) names.add(path.basename(folder));
	const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
	await Promise.all(entries.filter((entry) => entry.isDirectory()).slice(0, 150).map(async (entry) => {
		if (await localFile(root, path.join(relative, entry.name, 'SKILL.md'))) names.add(entry.name);
	}));
	return [...names].sort();
}

function mcpEntries(data) {
	const entries = data?.mcpServers ?? data?.mcp_servers ?? data;
	if (!object(entries)) return [];
	return Object.entries(entries).filter(([, definition]) => object(definition) &&
		['type', 'command', 'url'].some((key) => Object.hasOwn(definition, key)));
}

function transportOf(value) {
	if (['http', 'streamable-http', 'streamable_http'].includes(value.type)) return 'streamable-http';
	if (['stdio', 'sse', 'ws', 'websocket'].includes(value.type)) return value.type;
	if (value.type != null) return 'unknown';
	if (typeof value.command === 'string') return 'stdio';
	return typeof value.url === 'string' ? 'streamable-http' : 'unknown';
}

function hasAuth(value) {
	const auth = value.extensions?.['com.openai']?.auth ?? value.auth;
	return Boolean((auth?.type && auth.type !== 'none') || value.env || value.headers || value.envHttpHeaders || value.oauth || value.bearerTokenEnvVar);
}

export async function inspectPlugin(directory) {
	if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.length > 2048) {
		throw invalid('请输入插件文件夹的绝对路径。');
	}
	const root = await fs.realpath(directory).catch(() => null);
	if (!root || !(await fs.stat(root).catch(() => null))?.isDirectory()) throw invalid('找不到这个插件文件夹。', 404);

	const unreadable = new Set();
	const specs = [
		['portable', 'plugin.json'],
		['codex', '.codex-plugin/plugin.json'],
		['claude', '.claude-plugin/plugin.json'],
	];
	const manifests = (await Promise.all(specs.map(async ([kind, filename]) => ({
		kind, filename, data: await readManifest(root, filename, unreadable),
	})))).filter((manifest) => manifest.data);
	const skillFolders = new Set(['skills']);
	const mcpFiles = new Set(['mcp.json', '.mcp.json']);
	const serverMap = new Map();
	const manual = new Set();
	function addServers(data) {
		for (const [name, value] of mcpEntries(data).slice(0, 80)) {
			const variants = serverMap.get(name) ?? [];
			variants.push(value);
			serverMap.set(name, variants);
		}
	}

	for (const { data } of manifests) {
		for (const skill of [data.skills].flat().slice(0, 40)) {
			if (typeof skill === 'string') skillFolders.add(skill);
		}
		for (const server of [data.mcpServers].flat().slice(0, 40)) {
			if (typeof server === 'string') mcpFiles.add(server);
			else if (object(server)) addServers(server);
		}
		const openai = data.extensions?.['com.openai'];
		if (data.hooks || openai?.hooks) manual.add('Hooks 需要按目标客户端支持的事件重新检查。');
		if (data.apps || openai?.apps) manual.add('OpenAI Apps 映射和账号授权由原平台管理。');
		if (data.agents || data.commands || data.channels || data.lspServers) manual.add('子代理、命令、频道或 LSP 声明需要按目标客户端核对。');
	}
	for (const filename of mcpFiles) addServers(await readManifest(root, filename, unreadable));

	const skillNames = [...new Set((await Promise.all([...skillFolders].map((entry) => skillsIn(root, entry)))).flat())].sort();
	const servers = [...serverMap].slice(0, 100).map(([name, variants]) => {
		const transports = [...new Set(variants.map(transportOf))];
		return {
			name, transports, portableTransport: transports.length === 1 && ['streamable-http', 'stdio'].includes(transports[0]),
			configuresAuth: variants.some(hasAuth),
		};
	});
	if (await localFile(root, 'hooks/hooks.json') || await localFile(root, 'hooks.json')) manual.add('Hooks 需要按目标客户端支持的事件重新检查。');
	if (await localFile(root, '.app.json')) manual.add('OpenAI Apps 映射和账号授权由原平台管理。');
	if (!manifests.length && !skillNames.length && !servers.length && !unreadable.size) throw invalid('未找到插件清单、技能或 MCP 配置。', 404);
	return {
		manifests: manifests.map(({ kind, filename, data }) => ({
			kind, filename, name: typeof data.name === 'string' ? data.name.slice(0, 100) : '',
		})),
		skills: skillNames, servers, manual: [...manual], unreadable: [...unreadable].sort(),
	};
}

export async function handlePluginPortability(req, res, url, { sendJson, readJsonBody }) {
	if (url.pathname !== endpoint) return false;
	if (req.method !== 'POST') { sendJson(res, 405, { error: '此接口只接受检查请求。' }); return true; }
	try {
		const input = await readJsonBody(req);
		sendJson(res, 200, await inspectPlugin(input?.directory));
	} catch (error) {
		sendJson(res, error.status || 400, { error: error.status ? error.message : '无法读取此插件文件夹。' });
	}
	return true;
}
