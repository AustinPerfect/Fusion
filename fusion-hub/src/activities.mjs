const trackedTypes = new Set([
	'function_call', 'custom_tool_call', 'mcp_call', 'mcp_tool_call',
	'web_search_call', 'web_search', 'computer_call', 'tool_search_call',
	'command_execution', 'file_change', 'dynamic_tool_call', 'sub_agent_activity',
]);

export const isToolItem = (item) => trackedTypes.has(item?.type);

export function safeText(value, max = 900) {
	if (Array.isArray(value)) value = value.filter((part) => typeof part === 'string').join(' ');
	if (typeof value !== 'string') return '';
	return value
		.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [隐藏]')
		.replace(/(\b(?:--)?[\w-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret|authorization)[\w-]*[\x22\x27]?\s*(?:=\s*|:\s*|\s+))(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|"'<>]+)/gi, '$1[隐藏]')
		.replace(/\b(?:sk-(?:proj-)?|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}\b/g, '[隐藏]')
		.slice(0, max);
}

function argsObject(value) {
	if (value && typeof value === 'object') return value;
	try { return typeof value === 'string' && value.startsWith('{') ? JSON.parse(value) : null; }
	catch { return null; }
}

function strings(...values) {
	return [...new Set(values.flat().filter((value) => typeof value === 'string' && value.trim()))];
}

function fileTargets(input, files) {
	return strings(files ?? [], input.file_path, input.filePath, input.FilePath, input.TargetFile,
		input.path, input.Path, input.AbsolutePath, input.absolute_path, input.file_paths, input.paths);
}

function stableUrl(raw) {
	try {
		const url = new URL(raw);
		url.username = '';
		url.password = '';
		for (const key of url.searchParams.keys()) {
			if (/token|password|secret|^key$|api.?key|code|session/i.test(key)) url.searchParams.set(key, '[隐藏]');
		}
		return url.toString();
	} catch { return raw; }
}

function linkTargets(input) {
	const items = [...(input.open ?? []), ...(input.find ?? []), ...(input.click ?? [])];
	return strings(input.url, input.URL, input.Url, input.uri, input.href, input.ref_id, input.urls,
		items.map((item) => item?.ref_id ?? item?.url)).map(stableUrl);
}

function queriesFor(input) {
	const values = Array.isArray(input.search_query) ? input.search_query.map((item) => item?.q) : [input.search_query];
	return strings(input.query, input.Query, input.SearchQuery, input.q, input.queries, values);
}

function mcpParts(name, server) {
	if (server) return { server, tool: name };
	const match = /^mcp__(.+?)__(.+)$/.exec(name);
	return match ? { server: match[1], tool: match[2] } : { server: '', tool: name };
}

function patchFiles(patch) {
	return typeof patch !== 'string' ? [] : [...patch.matchAll(/^\*\*\*\s+(?:Add|Update|Delete|Move to) File:\s+(.+)$/gm)].map((part) => part[1]);
}

function wrapperCalls(code) {
	const matches = [...code.matchAll(/\btools\.([a-z][\w_]*)\s*\(/gi)];
	return strings(matches.map((match) => match[1])).slice(0, 10);
}

function wrapperCommand(code) {
	const prefix = /\bexec_command\s*\(\s*\{[\s\S]{0,120}?\bcmd\s*:\s*(["'`])/g;
	const commands = [];
	for (const match of code.matchAll(prefix)) {
		const start = match.index + match[0].length;
		const quote = match[1];
		const end = Math.min(code.length - 1, start + 1100);
		for (let i = start; i <= end; i += 1) {
			if (code[i] === '\\') {
				i += 1;
			} else if (code[i] === quote) {
				commands.push(code.slice(start, i).replace(/\\n/g, '\n'));
				break;
			}
		}
	}
	return strings(commands);
}

export function describeActivity({ name, server, type, args, command, files, action }) {
	const source = argsObject(args) || {};
	const input = { ...source, ...(argsObject(action) || {}) };
	const raw = typeof args === 'string' ? args : '';
	const { server: declaredPlugin, tool } = mcpParts(name || type || 'tool', server);
	const signature = [type, declaredPlugin, tool].join(' ');
	const code = input.code || input.script || input.javascript || input.expression || (tool === 'exec' ? raw : '');
	const calls = typeof code === 'string' && tool === 'exec' ? wrapperCalls(code) : [];
	const plugin = declaredPlugin || calls.map((call) => mcpParts(call).server).find(Boolean) || '';
	const lookup = signature + ' ' + calls.join(' ');
	const commandText = strings(command, input.command, input.Command, input.cmd, input.CommandLine, input.command_line,
		...((tool === 'exec' && typeof code === 'string') ? wrapperCommand(code) : []));
	const paths = fileTargets(input, files);
	const patches = /patch/.test(lookup) ? patchFiles(input.patch || input.input || raw) : [];
	const links = Array.isArray(input.open ?? []) && Array.isArray(input.find ?? []) && Array.isArray(input.click ?? []) ? linkTargets(input) : [];
	const queries = queriesFor(input);
	const categories = [];
	if (/browser|playwright|cua|computer_call/i.test(lookup)) categories.push('browser');
	if (/web.?search|web__run|search_web|read_url|web_fetch|fetch_url/i.test(lookup) || queries.length || links.length && /web/i.test(lookup)) categories.push('web');
	if (/file_change|apply_patch|write_file|edit_file|replace_file|\b(?:write|edit|multiedit|replace)\b/i.test(lookup)) categories.push('file_write');
	if (/read_file|view_file|file_read|\b(?:read|glob|grep|list_directory)\b/i.test(lookup)) categories.push('file_read');
	if (commandText.length || /command_execution|exec_command|run_command|\b(?:shell|bash|terminal)\b/i.test(lookup)) categories.push('command');
	if (/tool_search|discover_tools/.test(lookup)) categories.push('discovery');
	if (plugin || /mcp|plugin/i.test(lookup)) categories.push('plugin');
	if (!categories.length) categories.push('tool');

	// For direct shell reads, identify simple explicit file operands. Compound commands remain visible as commands.
	if (categories[0] === 'command' && !paths.length) {
		for (const cmd of commandText) {
			const simpleRead = /(?:^|\s(?:-c|-lc)\s+['"])(?:cat|head|tail|nl)\s+(?:-[\w-]+\s+|\d+\s+)*["']?(\.?\.?\/?[^\s"';&|<>]+)["']?\s*['"]?$/.exec(cmd.trim());
			if (simpleRead && !simpleRead[1].startsWith('-')) paths.push(simpleRead[1]);
		}
		if (paths.length) categories.push('file_read');
	}

	const browserAction = categories.includes('browser')
		? safeText(typeof action?.type === 'string' ? action.type : input.action || input.title || input.operation || '', 160)
		: '';
	return {
		categories, tool: safeText(tool, 160), plugin: safeText(plugin, 120),
		commands: commandText.slice(0, 6).map((value) => safeText(value, 1000)),
		paths: strings(paths, patches).slice(0, 12).map((value) => safeText(value, 400)),
		queries: queries.slice(0, 10).map((value) => safeText(value, 350)),
		urls: links.slice(0, 10).map((value) => safeText(value, 550)),
		browserAction,
		script: categories.includes('browser') ? safeText(code, 1200) : '',
		calls,
	};
}

function integrationNamespace(namespace) {
	if (typeof namespace !== 'string') return '';
	return namespace.startsWith('mcp__') ? namespace.slice(5) : '';
}

export function itemActivity(item) {
	if (item.type === 'sub_agent_activity') {
		const action = ({ started: '启动', completed: '完成', failed: '失败', interrupted: '中断', stopped: '停止' })[item.kind] || '更新';
		const label = [item.agent_path ?? item.agentPath, item.model, item.reasoning_effort ?? item.reasoningEffort]
			.map(part => safeText(part, 60)).filter(Boolean).join(' · ');
		return { ...describeActivity({ name: 'Codex 子 Agent ' + action + ' · ' + label, type: item.type }), nativeAgent: true };
	}
	return describeActivity({
		name: item.name || item.tool, type: item.type, server: item.server || item.server_label || integrationNamespace(item.namespace),
		args: item.arguments ?? item.input ?? (item.query ? { query: item.query } : null),
		command: item.command, files: Array.isArray(item.changes) ? item.changes.map((change) => change?.path) : [], action: item.action,
	});
}

export function activityTitle(activity) {
	const destination = activity.plugin ? activity.plugin + ' · ' + activity.tool : activity.tool;
	if (activity.browserAction) return destination + ' · ' + activity.browserAction;
	const target = activity.commands[0] || activity.paths[0] || activity.queries[0] || activity.urls[0];
	return target ? destination + ' · ' + target.slice(0, 100) : destination;
}

export function inventoryLabels(entries) {
	if (!Array.isArray(entries)) return [];
	return strings(entries.flatMap((entry) => {
		if (typeof entry === 'string') return [entry];
		if (!entry || typeof entry !== 'object') return [];
		if (Array.isArray(entry.tools)) {
			const namespace = entry.namespace || entry.name || entry.server_label;
			return inventoryLabels(entry.tools).map((name) => namespace ? namespace + '.' + name : name);
		}
		const name = entry.name || entry.function?.name || entry.server_label || entry.type;
		const integration = integrationNamespace(entry.namespace);
		return [integration && name ? integration + '.' + name : name];
	})).slice(0, 240).map((entry) => safeText(entry, 160));
}

export function mergeInventory(previous, ...entries) {
	return strings(previous ?? [], ...entries.map(inventoryLabels)).slice(0, 240);
}

export function upsertActivity(run, eventId, data, status, at) {
	run.activities ??= [];
	const index = run.activities.findIndex((entry) => entry.id === eventId);
	const previous = run.activities[index];
	const activity = { ...previous, ...data, id: eventId, status, at: previous?.at || at, updatedAt: at };
	if (previous) {
		for (const field of ['commands', 'paths', 'queries', 'urls', 'calls']) {
			if (!activity[field]?.length) activity[field] = previous[field];
		}
		for (const field of ['script', 'plugin', 'browserAction']) {
			if (!activity[field]) activity[field] = previous[field];
		}
		activity.categories = strings(previous.categories, activity.categories);
		if (activity.categories.length > 1) activity.categories = activity.categories.filter((category) => category !== 'tool');
		run.activities[index] = activity;
	} else {
		run.activities.push(activity);
		if (run.activities.length > 120) run.activities.shift();
	}
	return { activity, added: !previous };
}
