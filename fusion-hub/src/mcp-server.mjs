#!/usr/bin/env node
/**
 * Fusion Hub MCP Server (JSON-RPC 2.0 over stdio)
 *
 * Registered inside Codex (`~/.codex/config.toml`) so GPT-6.2-sol (high) can:
 * - Dispatch tasks (single or parallel) to Antigravity (agy), Doubao CLI DeepSeek V4.1 Flash, and Codex Worker
 * - Read & update Shared Context across all models
 * - Narrate delegation plans & live progress both in Codex chat and in the Chinese Master Control Panel
 * - Sync Codex file edits & Codex plugin calls to the Master Control Panel
 */
import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getPrompt, listPrompts } from './prompt-library.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_URL = process.env.FUSION_HUB_URL || 'http://127.0.0.1:8935';
const SERVER_SCRIPT = path.join(__dirname, 'server.mjs');
const callContext = new AsyncLocalStorage();
const nativeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function codexThread(meta) {
	let turn = meta?.['x-codex-turn-metadata'];
	if (typeof turn === 'string') {
		try { turn = JSON.parse(turn); }
		catch { turn = null; }
	}
	return [meta?.threadId, meta?.thread_id, turn?.thread_id, turn?.threadId, turn?.session_id, process.env.CODEX_THREAD_ID].find((value) => typeof value === 'string' && nativeId.test(value));
}

async function ensureHubRunning() {
	try {
		const res = await fetch(`${HUB_URL}/api/health`, { signal: AbortSignal.timeout(1200) });
		if (res.ok) return true;
	} catch {}
	if (process.env.FUSION_ORIGIN_RUN) throw new Error('本轮的 Fusion 服务暂不可用。');

	// Auto-start fusion-hub daemon in background so Codex never hits connection refused
	const child = spawn(process.execPath, [SERVER_SCRIPT], {
		detached: true,
		stdio: 'ignore',
		env: { ...process.env },
	});
	child.unref();

	for (let i = 0; i < 20; i += 1) {
		await new Promise((r) => setTimeout(r, 250));
		try {
			const res = await fetch(`${HUB_URL}/api/health`, { signal: AbortSignal.timeout(1000) });
			if (res.ok) return true;
		} catch {}
	}
	return false;
}

async function hubRequest(apiPath, options = {}) {
	await ensureHubRunning();
	const res = await fetch(`${HUB_URL}${apiPath}`, {
		headers: {
			'Content-Type': 'application/json',
			...(process.env.FUSION_ORIGIN_RUN ? { 'X-Fusion-Origin-Run': process.env.FUSION_ORIGIN_RUN } : {}),
			...(callContext.getStore() ? { 'X-Fusion-Codex-Thread': callContext.getStore() } : {}),
		},
		...options,
	});
	const text = await res.text();
	let data;
	try {
		data = text ? JSON.parse(text) : {};
	} catch {
		data = { raw: text };
	}
	if (!res.ok) {
		throw new Error(data.error || `Fusion Hub HTTP ${res.status}`);
	}
	return data;
}

const TOOLS = [
	{
		name: 'fusion_report_plan',
		description:
			'向 Fusion 中文主控制面板发布当前任务拆解与模型分配计划。派发前调用并参考返回的套餐余量建议，避免不必要的积分消耗。',
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: '本次协同任务的简短标题' },
				plan: { type: 'string', description: '详细分工说明（例如：Antigravity 负责 A，DeepSeek V4.1 Flash 负责 B，Codex 负责 C）' },
				focus: { type: 'string', description: '当前正在进行的简短状态摘要' },
				status: { type: 'string', enum: ['running', 'idle'], description: '主调度当前状态' },
			},
			required: ['plan'],
		},
	},
	{
		name: 'fusion_dispatch',
		description:
			'向指定模型节点派发任务并自动注入共享上下文。支持 antigravity (Google Antigravity agy)、deepseek-v4-1-flash (豆包 CLI DeepSeek V4.1 Flash)、codex-worker (Codex 执行节点)。设置 wait=true 同步等待执行完成并返回详细步骤和结果，或 wait=false 后台异步运行。',
		inputSchema: {
			type: 'object',
			properties: {
				worker: {
					type: 'string',
					enum: ['antigravity', 'deepseek-v4-1-flash', 'codex-worker'],
					description: '目标执行模型节点',
				},
				title: { type: 'string', description: '子任务短标题（显示在主控制面板）' },
				prompt: { type: 'string', description: '交给该模型的完整任务指令' },
				workspace: { type: 'string', description: '可选：覆盖工作区绝对路径' },
				offerPrompts: { type: 'boolean', description: '确有潜在收益时设为 true，把可选提示词交给该执行模型。模型可自行选一种或直接完成。默认 false。' },
				wait: { type: 'boolean', description: '是否等待执行完毕再返回结果（默认 true）' },
				includeSharedContext: { type: 'boolean', description: '是否自动附带共享上下文（默认 true）' },
				resumeSession: { type: 'boolean', description: '是否复用该模型上次会话以保留上下文（默认 true）' },
				model: {
					type: 'string',
					description:
						'指定具体子模型 ID：antigravity 可选 gemini-4-neon-high/xhigh/medium/low、gemini-4-hydrogen-high/xhigh/medium/low、gemini-3.8-flash-high；deepseek-v4-1-flash(豆包) 可选 person-deepseek-v4-1-flash-261017、person-deepseek-v4-pro-ga-260813、person-qwen4-max、person-kimi-k3-1-pro-261111、person-glm-5-4；codex-worker 可选 gpt-6.2-sol、gpt-6.2-astra、gpt-6.1-terra',
				},
				effort: {
					type: 'string',
					enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
					description: '为该子模型分配的推理等级（由主控 GPT 按任务难度动态指定；Codex 支持到 max/ultra/persistent）',
				},
			},
			required: ['worker', 'prompt'],
		},
	},
	{
		name: 'fusion_dispatch_parallel',
		description:
			'同时向多个模型（如 Antigravity + DeepSeek V4.1 Flash + Codex Worker）并行派发子任务，共享同一份上下文，实时同步到主控制面板，并可等待全部完成汇总结果。',
		inputSchema: {
			type: 'object',
			properties: {
				tasks: {
					type: 'array',
					description: '要并行派发的子任务列表',
					items: {
						type: 'object',
						properties: {
							worker: { type: 'string', enum: ['antigravity', 'deepseek-v4-1-flash', 'codex-worker'] },
							title: { type: 'string' },
							prompt: { type: 'string' },
							model: { type: 'string', description: '可选具体模型 ID（不传则用节点默认模型）' },
							effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], description: '为该子任务分配的推理等级' },
								offerPrompts: { type: 'boolean', description: '可选。仅为有相应需要的子任务提供提示词，由执行模型决定是否用。' },
						},
						required: ['worker', 'prompt'],
					},
				},
				wait: { type: 'boolean', description: '是否等待全部并行任务完成（默认 true）' },
				workspace: { type: 'string', description: '可选：工作区路径' },
			},
			required: ['tasks'],
		},
	},
	{
		name: 'fusion_review',
		description: '发起、查询或追问独立复核。明确要求时手动发起。AI 仅在独立判断能实质改变结论或发现遗漏时按需发起，并传入 trigger=auto 与理由。start/follow_up 异步返回，status 可用任务 ID 查询。',
		inputSchema: {
			type: 'object',
			properties: {
				action: { type: 'string', enum: ['start', 'status', 'follow_up'] },
				reviewId: { type: 'string', description: '查询指定任务或发起追问时使用' },
				attemptId: { type: 'string', description: '追问的目标结果 ID，从 status 返回值取得' },
				prompt: { type: 'string', description: '新任务的复核问题，或本次追问的具体内容' },
				title: { type: 'string', description: '新任务标题（可选）' },
				workspace: { type: 'string', description: '新任务的绝对工作目录（可选）' },
				trigger: { type: 'string', enum: ['manual', 'auto'], description: '用户明确要求时使用 manual。AI 自主选择时使用 auto，受面板设置约束。' },
				selectionReason: { type: 'string', description: '使用 auto 时简要说明为什么第二个独立判断值得做。' },
			},
			required: ['action'],
		},
	},
	{
		name: 'fusion_prompt',
		description: '按需查阅 12 个分析提示词。list 查看名称与适用条件，get 查看一项方法。主模型可以直接使用，无需委派；仅当方法会改善当前结果时查阅。',
		inputSchema: {
			type: 'object',
			properties: {
				action: { type: 'string', enum: ['list', 'get'] },
				id: { type: 'string', description: 'get 时提供 list 返回的提示词 ID。' },
			},
			required: ['action'],
		},
	},
	{
		name: 'fusion_status',
		description:
			'查看当前所有模型节点（Codex 主调度、Antigravity、DeepSeek V4.1 Flash、Codex 执行节点）的实时状态、正在做什么、最近步骤、任务产出与 Git 文件变更。',
		inputSchema: {
			type: 'object',
			properties: {
				delegationId: { type: 'string', description: '可选：只查看指定委派任务的详细进度和输出' },
			},
		},
	},
	{
		name: 'fusion_shared_context',
		description:
			'读取、写入或删除所有模型共享的上下文黑板（Shared Context）。在开始复杂任务、得到关键结论、修改文件或调用 Codex 插件后写入，确保 Antigravity / DeepSeek V4.1 Flash / Codex 都能看到最新上下文。',
		inputSchema: {
			type: 'object',
			properties: {
				action: { type: 'string', enum: ['list', 'set', 'delete'], description: '操作类型' },
				key: { type: 'string', description: '上下文条目唯一键（set/delete 时必填）' },
				title: { type: 'string', description: '上下文条目标题' },
				value: { type: 'string', description: '上下文内容（set 时必填）' },
			},
			required: ['action'],
		},
	},
	{
		name: 'fusion_sync_event',
		description:
			'将你在 Codex 中亲自执行的文件编辑、Codex 插件调用（如 GitHub、Notion、Cloudflare、Browser 等）或当前阶段说明实时同步到 Fusion 中文主控制面板与共享上下文。',
		inputSchema: {
			type: 'object',
			properties: {
				kind: {
					type: 'string',
					enum: ['file_edit', 'plugin_call', 'narration', 'command', 'context'],
					description: '事件类型',
				},
				title: { type: 'string', description: '简短描述（如“调用 GitHub 插件创建 PR”或“编辑 Dashboard.svelte”）' },
				detail: { type: 'string', description: '详细结果或说明' },
				files: { type: 'array', items: { type: 'string' }, description: '涉及的文件路径列表' },
				plugin: { type: 'string', description: '若为插件调用，填写插件名称' },
				contextKey: { type: 'string', description: '可选：同时写入共享上下文的 key' },
				updateFocus: { type: 'boolean', description: '是否同步更新主调度当前状态摘要' },
			},
			required: ['kind', 'title'],
		},
	},
	{
		name: 'fusion_cancel',
		description: '取消正在运行的某个子模型委派任务。',
		inputSchema: {
			type: 'object',
			properties: {
				delegationId: { type: 'string', description: '要取消的委派任务 ID' },
			},
			required: ['delegationId'],
		},
	},
];

function formatDelegationSummary(d) {
	const lines = [
		`### [${d.workerTitle}] ${d.title} (${d.status})`,
		`- 任务 ID: \`${d.id}\` | 模型: \`${d.model}\` | 推理等级: \`${d.effort || 'default'}\` | 工具调用: ${d.toolCalls || 0}`,
		`- 当前状态: ${d.currentActivity}`,
	];
	if (d.changedFiles?.length) {
		lines.push(`- 已编辑文件 (${d.changedFiles.length}): ${d.changedFiles.map((f) => `\`${f}\``).join(', ')}`);
	}
	if (d.commandsRun?.length) {
		lines.push('- 运行过的命令:');
		for (const c of d.commandsRun.slice(-8)) {
			lines.push(`  - \`${c}\``);
		}
	}
	if (d.steps?.length) {
		lines.push('- 实时执行轨迹:');
		for (const s of d.steps.slice(-8)) {
			lines.push(`  - [${s.kind}] ${s.title}${s.detail ? ` — ${s.detail.slice(0, 120)}` : ''}`);
		}
	}
	if (d.error) {
		lines.push(`- 错误: ${d.error}`);
	} else if (d.output) {
		lines.push(`\n**模型产出：**\n${d.output.trim()}`);
	}
	return lines.join('\n');
}

function sendProgress(progressToken, progress, message) {
	if (progressToken === undefined || progressToken === null) return;
	sendResponse({
		jsonrpc: '2.0',
		method: 'notifications/progress',
		params: {
			progressToken,
			progress,
			message,
		},
	});
}

async function streamProgressWhileWaiting(progressToken, targetIds, waitPromise) {
	if (progressToken === undefined || progressToken === null) return waitPromise;
	const idSet = new Set(targetIds);
	let stepCount = 0;
	const ac = new AbortController();

	const sseLoop = (async () => {
		try {
			const res = await fetch(`${HUB_URL}/api/fusion/stream`, { signal: ac.signal });
			if (!res.ok || !res.body) return;
			const reader = res.body.getReader();
			let buf = '';
			let eventName = '';
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buf += Buffer.from(value).toString('utf8');
				let idx;
				while ((idx = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, idx).trim();
					buf = buf.slice(idx + 1);
					if (line.startsWith('event:')) {
						eventName = line.slice(6).trim();
					} else if (line.startsWith('data:') && eventName === 'delegation_update') {
						try {
							const d = JSON.parse(line.slice(5).trim());
							if (idSet.has(d.id)) {
								stepCount += 1;
								sendProgress(progressToken, stepCount, `[${d.workerTitle}] ${d.currentActivity}`);
							}
						} catch {}
					}
				}
			}
		} catch {}
	})();

	try {
		return await waitPromise;
	} finally {
		ac.abort();
		await sseLoop.catch(() => {});
	}
}

async function handleToolCall(name, args = {}, meta = {}) {
	const progressToken = meta?.progressToken;

	if (name === 'fusion_prompt') {
		if (args.action === 'list') {
			return listPrompts().map((p) => `${p.id} · ${p.category} · ${p.name} · ${p.when}`).join('\n');
		}
		if (args.action !== 'get') throw new Error('请选择 list 或 get。');
		const prompt = getPrompt(args.id);
		if (!prompt) throw new Error('未找到该提示词。');
		return `## ${prompt.name}\n适用条件：${prompt.when}\n${prompt.method}\n按需使用，用户给定的任务约束优先。`;
	}

	if (name === 'fusion_review') {
		const { action, reviewId, attemptId, prompt, title, workspace, trigger, selectionReason } = args;
		const base = '/api/fusion/reviews';
		const itemPath = `${base}/${encodeURIComponent(reviewId ?? '')}`;
		if (action === 'status' && !reviewId) {
			const { reviews } = await hubRequest(base);
			return reviews.slice(0, 20).map((r) => `${r.id} · ${r.title} · ${r.status}`).join('\n') || '暂无独立复核任务。';
		}
		if ((action === 'status' || action === 'follow_up') && !reviewId) throw new Error('请提供独立复核任务 ID。');
		let review;
		if (action === 'start') {
			review = await hubRequest(base, { method: 'POST', body: JSON.stringify({ prompt, title, workspace, trigger, selectionReason }) });
		} else if (action === 'follow_up') {
			review = await hubRequest(`${itemPath}/follow-up`, { method: 'POST', body: JSON.stringify({ attemptId, prompt }) });
		} else if (action === 'status') {
			review = await hubRequest(itemPath);
		} else {
			throw new Error('请选择 start、status 或 follow_up。');
		}
		if (!review.id) throw new Error('Fusion 服务需要更新才能使用独立复核。');
		const latest = review.rounds.at(-1);
		const conclusion = review.rounds.findLast((r) => r.status === 'completed');
		return [
			`### ${review.title}（${latest.status}）`,
			`任务 ID: \`${review.id}\` · 控制面板: ${HUB_URL}/dashboard?review=${encodeURIComponent(review.id)}`,
			review.trigger === 'auto' ? `AI 选择理由：${review.selectionReason}` : null,
			latest.error,
			...review.rounds.flatMap((r) => r.attempts.map((a) =>
				`- \`${a.id}\` · ${a.model} · ${a.status}${a.error ? ` · ${a.error}` : ''}${a.delegationId ? ` · 委派 ID: \`${a.delegationId}\`` : ''}`
			)),
			conclusion ? (conclusion.conclusion
				? `最新可用结论（保留依据 ID）\n${JSON.stringify(conclusion.conclusion, null, 2)}`
				: `最新可用汇总\n${conclusion.synthesis.output.slice(0, 8_000)}`) : '',
		].filter(Boolean).join('\n\n');
	}

	if (name === 'fusion_report_plan') {
		const res = await hubRequest('/api/fusion/plan', {
			method: 'POST',
			body: JSON.stringify(args),
		});
		return `已同步分配计划到 Fusion 主控制面板 (${HUB_URL}/dashboard)。\n当前主控焦点: ${res.currentFocus}` + (res.quotaAdvice ? '\n分工建议：' + res.quotaAdvice : '');
	}

	if (name === 'fusion_dispatch') {
		const wait = args.wait !== false;
		if (!wait || progressToken === undefined) {
			const d = await hubRequest('/api/fusion/dispatch', {
				method: 'POST',
				body: JSON.stringify({ ...args, wait }),
			});
			if (!wait) {
				return `已在后台派发任务给 **${d.workerTitle}**（ID: \`${d.id}\`），实时进度可在主控制面板 (${HUB_URL}/dashboard) 查看，或调用 \`fusion_status\` 查询。`;
			}
			return formatDelegationSummary(d);
		}
		const started = await hubRequest('/api/fusion/dispatch', {
			method: 'POST',
			body: JSON.stringify({ ...args, wait: false }),
		});
		sendProgress(progressToken, 1, `[${started.workerTitle}] 已启动：${started.title}`);
		const finished = await streamProgressWhileWaiting(
			progressToken,
			[started.id],
			(async () => {
				for (let i = 0; i < 600; i += 1) {
					await new Promise((r) => setTimeout(r, 500));
					const cur = await hubRequest(`/api/fusion/delegations/${encodeURIComponent(started.id)}`);
					if (!['queued', 'running'].includes(cur.status)) return cur;
				}
				return started;
			})(),
		);
		return formatDelegationSummary(finished);
	}

	if (name === 'fusion_dispatch_parallel') {
		const wait = args.wait !== false;
		if (!wait || progressToken === undefined) {
			const res = await hubRequest('/api/fusion/dispatch-parallel', {
				method: 'POST',
				body: JSON.stringify({ ...args, wait }),
			});
			const list = res.delegations || [];
			if (!wait) {
				return `已并行启动 ${list.length} 个模型任务：\n${list.map((d) => `- ${d.workerTitle}: ${d.title} (ID: \`${d.id}\`)`).join('\n')}\n控制面板: ${HUB_URL}/dashboard`;
			}
			return list.map(formatDelegationSummary).join('\n\n---\n\n');
		}
		const res = await hubRequest('/api/fusion/dispatch-parallel', {
			method: 'POST',
			body: JSON.stringify({ ...args, wait: false }),
		});
		const startedList = res.delegations || [];
		sendProgress(progressToken, 1, `已并行启动 ${startedList.length} 个模型：${startedList.map((d) => d.workerTitle).join(' / ')}`);
		const finishedList = await streamProgressWhileWaiting(
			progressToken,
			startedList.map((d) => d.id),
			(async () => {
				const pending = new Map(startedList.map((d) => [d.id, d]));
				for (let i = 0; i < 600; i += 1) {
					await new Promise((r) => setTimeout(r, 500));
					let anyRunning = false;
					for (const [id, cur] of pending) {
						if (['queued', 'running'].includes(cur.status)) {
							const latest = await hubRequest(`/api/fusion/delegations/${encodeURIComponent(id)}`);
							pending.set(id, latest);
							if (['queued', 'running'].includes(latest.status)) anyRunning = true;
						}
					}
					if (!anyRunning) break;
				}
				return [...pending.values()];
			})(),
		);
		return finishedList.map(formatDelegationSummary).join('\n\n---\n\n');
	}

	if (name === 'fusion_status') {
		if (args.delegationId) {
			const d = await hubRequest(`/api/fusion/delegations/${encodeURIComponent(args.delegationId)}`);
			return formatDelegationSummary(d);
		}
		const state = await hubRequest('/api/fusion/state');
		const lines = [
			`## Fusion 主控制面板状态 (${HUB_URL}/dashboard)`,
			`- 工作目录: \`${state.workspace}\``,
			`- 主调度: ${state.orchestrator.model} (${state.orchestrator.effort}) — ${state.orchestrator.currentFocus}`,
			'',
			'### 各模型节点实时状态',
			...state.workers.map((w) => `- **${w.title}** [\`${w.status}\`]：${w.currentFocus}（累计运行 ${w.totalRuns || 0} 次）`),
		];
		if (state.delegations?.length) {
			lines.push('', '### 最近委派任务');
			for (const d of state.delegations.slice(0, 6)) {
				lines.push(`- \`${d.id}\` [${d.workerTitle}] ${d.title} — **${d.status}** (${d.currentActivity})`);
			}
		}
		if (state.git?.files?.length) {
			lines.push('', `### 工作区 Git 变更 (${state.git.branch || 'HEAD'} · +${state.git.additions}/-${state.git.deletions})`);
			lines.push(...state.git.files.slice(0, 12).map((f) => `- [${f.status}] ${f.path}`));
		}
		return lines.join('\n');
	}

	if (name === 'fusion_shared_context') {
		if (args.action === 'list') {
			const res = await hubRequest('/api/fusion/context');
			const items = res.items || [];
			if (!items.length) return '当前共享上下文为空。';
			return items.map((i) => `- **${i.title}** (\`${i.key}\`, 来源: ${i.author}):\n  ${i.value}`).join('\n');
		}
		if (args.action === 'set') {
			const entry = await hubRequest('/api/fusion/context', {
				method: 'POST',
				body: JSON.stringify({
					key: args.key,
					title: args.title || args.key,
					value: args.value,
					author: 'codex-orchestrator',
				}),
			});
			return `已更新共享上下文 \`${entry.key}\` (${entry.title})，所有模型后续调用都将自动获得该上下文。`;
		}
		if (args.action === 'delete') {
			await hubRequest(`/api/fusion/context/${encodeURIComponent(args.key)}`, { method: 'DELETE' });
			return `已移除共享上下文 \`${args.key}\`。`;
		}
	}

	if (name === 'fusion_sync_event') {
		const entry = await hubRequest('/api/fusion/sync', {
			method: 'POST',
			body: JSON.stringify(args),
		});
		return `已同步 [${entry.kind}] 事件到主控制面板：${entry.title}`;
	}

	if (name === 'fusion_cancel') {
		const d = await hubRequest(`/api/fusion/delegations/${encodeURIComponent(args.delegationId)}/cancel`, {
			method: 'POST',
			body: '{}',
		});
		return `已取消任务 \`${d.id}\` (${d.title})。`;
	}

	throw new Error(`未知工具: ${name}`);
}

function sendResponse(msg) {
	process.stdout.write(`${JSON.stringify(msg)}\n`);
}

if (process.argv[2] === '--lead-tool') {
	const name = process.argv[3];
	if (!process.env.FUSION_ORIGIN_RUN || !process.env.FUSION_HUB_URL
		|| !['fusion_report_plan', 'fusion_dispatch', 'fusion_dispatch_parallel', 'fusion_shared_context', 'fusion_sync_event', 'fusion_status'].includes(name)) {
		throw new Error('此入口仅供当前对话主控调用。');
	}
	let input = '';
	for await (const part of process.stdin.setEncoding('utf8')) input += part;
	const args = JSON.parse(input);
	if (name === 'fusion_shared_context' && args.action === 'delete') throw new Error('不支持删除共享资料。');
	process.stdout.write(await handleToolCall(name, args) + '\n');
} else {
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let req;
	try {
		req = JSON.parse(trimmed);
	} catch {
		return;
	}
	const { id, method, params } = req;

	if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
		return;
	}

	try {
		if (method === 'initialize') {
			sendResponse({
				jsonrpc: '2.0',
				id,
				result: {
					protocolVersion: params?.protocolVersion || '2024-11-05',
					capabilities: { tools: {} },
					serverInfo: { name: 'fusion-hub', version: '0.1.0' },
				},
			});
			return;
		}

		if (method === 'ping') {
			sendResponse({ jsonrpc: '2.0', id, result: {} });
			return;
		}

		if (method === 'tools/list') {
			sendResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
			return;
		}

		if (method === 'tools/call') {
			const meta = params?._meta || {};
			const text = await callContext.run(codexThread(meta), () => handleToolCall(params?.name, params?.arguments || {}, meta));
			sendResponse({
				jsonrpc: '2.0',
				id,
				result: { content: [{ type: 'text', text }] },
			});
			return;
		}

		if (id !== undefined) {
			sendResponse({
				jsonrpc: '2.0',
				id,
				error: { code: -32601, message: `Method not found: ${method}` },
			});
		}
	} catch (err) {
		if (id !== undefined) {
			sendResponse({
				jsonrpc: '2.0',
				id,
				result: {
					isError: true,
					content: [{ type: 'text', text: `Fusion Hub 调用错误: ${err instanceof Error ? err.message : String(err)}` }],
				},
			});
		}
	}
});

}
