import { invalidateUsage, quotaAdvice, sanitizeRoutingPreferences, setUsagePolicyReader } from './usage.mjs';
import { nativeRoom } from './conversation-work.mjs';
import { currentNativeOrigin } from './live-codex.mjs';
import http from 'node:http';
import { handleCodexNativeRoutes } from './codex-native.mjs';
import { handleCodexWorkspaceRoutes } from './codex-workspace.mjs';
import { handleCodexAssistRoutes } from './codex-assist.mjs';
import { handlePluginPortability } from './plugin-portability.mjs';
import { handleXpressClawRoutes } from './xpressclaw-models.mjs';
import { handleScheduleRoutes, startScheduler } from './schedules.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { nowIso, store, WORKER_DEFINITIONS } from './state.mjs';
import { detectCodexPlugins, getHarnessUsageSnapshot, getSystemResources, getWorkspaceGitDiff, getWorkspaceGitSummary } from './system.mjs';
import { duplicateUltraWorker } from './native-reasoning.mjs';
import { backfillAntigravityDesktopProjects, cancelDelegation, dispatchToWorker, resolvePendingApproval, waitForDelegation, normalizeWorkerId } from './workers.mjs';
import { generateFusionModelCatalog, listAvailablePrimaryModels, watchCodexModelsCache } from './codex-catalog.mjs';
import { handleCodexProxyRequest } from './codex-proxy.mjs';
import { createReview, followUpReview, getReview, listReviews, ReviewError } from './reviews.mjs';
import { listPrompts } from './prompt-library.mjs';
import { nativeConversationWork, cancelChatTurn, cancelQueuedTurn, runQueuedTurnNow, retryChatTurn, forkChat, exportChatMarkdown, chatModelSettings, chatSnapshot, createChat, listChats, sendChatMessage, setChatTrash, startChatReview, updateChat, ChatError } from './chats.mjs';

import { isBackgroundConversation, isImportedChat, listHistory, refreshConversationHistory, startCodexMirror, startHistoryImport, startProviderMirrors } from './history-import.mjs';
import { ConversationLinkError, canonicalConversation, initializeConversationLinks, linkSettings, linksForView, updateConversationLinks } from './conversation-links.mjs';

import { modelSettings, validateWorkerSelection, workerSelection } from './model-options.mjs';
import { CanvasError, canvasSnapshot, editCanvas, startCanvasRun, cancelCanvasRun } from './canvas.mjs';
import { visibleConversationMessage } from './conversation-content.mjs';
import { AttachmentError, attachmentBodyLimit, serveAttachment } from './attachments.mjs';
import { conversationId } from './history-identity.mjs';
import { assignProject, catalogStatus, getProject, nativeThreadSelection, ProjectError, startProjectMirror, syncProjects } from './projects.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { version, releaseName } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const PORT = Number(process.env.FUSION_PORT || 8935);
const HOST = process.env.FUSION_HOST || '127.0.0.1';
const FRONTEND_BUILD_DIR = process.env.FUSION_FRONTEND_BUILD || path.resolve(__dirname, '../../xpressclaw/frontend/build');

const MODEL_CATALOG_ENABLED = process.env.FUSION_MODEL_CATALOG !== 'off';

function setPrimaryModel(model) {
	const orchestrator = store.state.orchestrator;
	orchestrator.upstreamModel = model;
	orchestrator.model = model;
	orchestrator.lastUpdatedAt = nowIso();
	const worker = store.state.workerState['codex-orchestrator'];
	if (worker) {
		worker.model = `fusion-omni → ${model}`;
		worker.lastActivityAt = orchestrator.lastUpdatedAt;
	}
	store.scheduleSave();
}

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.mjs': 'application/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.wasm': 'application/wasm',
};

function sendJson(res, status, data) {
	const rev = store.state.revisions;
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'x-ui-revisions': JSON.stringify(rev),
		'Access-Control-Allow-Origin': '*',
		'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type, X-XpressClaw-CSRF',
	});
	res.end(JSON.stringify(data));
}

function readJsonBody(req, limit = 5 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on('data', (chunk) => {
			size += chunk.length;
			if (size > limit) {
				chunks.length = 0;
				reject(new AttachmentError('请求内容过大。', 413));
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (size > limit) return;
			const raw = Buffer.concat(chunks).toString('utf8').trim();
			if (!raw) return resolve({});
			try {
				resolve(JSON.parse(raw));
			} catch (err) {
				reject(err);
			}
		});
		req.on('error', reject);
	});
}

function originRun(req) {
	const id = req.headers['x-fusion-origin-run'];
	if (!id) return null;
	const run = store.state.delegations.find((entry) => entry.id === id);
	if (!run) throw new ChatError(409, '发起本次协作的任务已不存在。');
	return run;
}

// Validate the entire batch before launching any worker. Cross-model requests
// remain available even when the native parent is running at Ultra effort.
function checkNativeDispatch(req, origin, items) {
	const parent = originRun(req) || nativeThreadSelection(req.headers['x-fusion-codex-thread']);
	if (parent?.effort !== 'ultra') return;
	for (const item of items) {
		const worker = normalizeWorkerId(item.worker || item.agent);
		if (worker !== 'codex-worker') continue;
		const model = item.model || workerSelection(worker, store.state.chatRooms[origin.conversationId]?.modelSettings, true).model;
		if (duplicateUltraWorker(parent, worker, model)) throw new ChatError(409,
			'Ultra 的同模型子任务请使用 Codex 原生 Agent。Fusion 可继续分配给其他模型。');
	}
}

function dispatchOrigin(req) {
	const parent = originRun(req);
	if (parent && parent.status !== 'running') throw new ChatError(409, '该轮已结束，不能再派发任务。');
	if (parent) return parent.conversationId ? {
		conversationId: parent.conversationId, conversationTurnId: parent.conversationTurnId, parentDelegationId: parent.id,
		assignedBy: parent.workerId, model: parent.model, nativeTurnId: parent.nativeTurnId,
	} : {};
	const thread = req.headers['x-fusion-codex-thread'];
	if (typeof thread !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread)) return {};
	const id = conversationId('codex', thread);
	const entry = nativeRoom(store.state, thread);
	const origin = currentNativeOrigin(id);
	if (entry) return { conversationId: entry.id, ...origin };
	if (store.state.backgroundSessions[id]) return {};
	const at = nowIso();
	store.state.conversations.push({
		id, title: 'Codex 对话', project_id: store.state.projects[0]?.id, created_at: at, updated_at: at, participants: [],
		imported: { source: 'codex', label: 'Codex', nativeThreadId: thread, historyStatus: 'index-only' },
	});
	store.bumpRevision('conversations');
	return { conversationId: id, ...origin };
}

function buildAgentsList() {
	return WORKER_DEFINITIONS.map((def) => {
		const ws = store.state.workerState[def.id] || {};
		return {
			id: def.id,
			name: def.name,
			title: def.title,
			backend: def.backend,
			project_id: 'fusion-main',
			status: ws.status || 'idle',
			desired_status: 'running',
			observed_status: ws.status || 'idle',
			container_id: null,
			config: {
				model: ws.model || def.model,
				runner: {
					kind: def.backend,
					image: 'local-native',
					workspace: store.state.workspace,
					project_name: 'Fusion 多模型协同',
					model: ws.model || def.model,
					session_config: {},
					mcp_servers: [],
					environment: {},
					startup_commands: [],
					command: [def.cli],
					subscription_auth: true,
					ssh_agent_forwarding: false,
					container_engine: 'none',
				},
				tools: [],
				skills: [],
				volumes: [],
				idle_prompt: null,
			},
			created_at: store.state.recordingStartedAt,
			started_at: ws.lastActivityAt || store.state.recordingStartedAt,
			stopped_at: null,
			error_message: ws.lastError || null,
			restart_count: 0,
		};
	});
}

function delegationToTask(d) {
	return {
		id: d.id,
		title: d.title,
		description: d.prompt,
		status: d.status === 'running' ? 'in_progress' : d.status === 'queued' ? 'pending' : d.status === 'failed' ? 'blocked' : d.status,
		activity_status: d.status,
		priority: 1,
		agent_id: d.workerId,
		parent_task_id: null,
		sop_id: null,
		conversation_id: d.conversationId || null,
		project_id: 'fusion-main',
		created_at: d.createdAt,
		updated_at: d.updatedAt,
		completed_at: d.finishedAt,
		error_message: d.error,
		context: { assignedBy: d.assignedBy, model: d.model, changedFiles: d.changedFiles },
	};
}

function buildTaskCounts(tasks) {
	const counts = { pending: 0, in_progress: 0, waiting_for_input: 0, blocked: 0, completed: 0, cancelled: 0 };
	for (const t of tasks) {
		if (t.status in counts) counts[t.status] += 1;
	}
	return counts;
}

function buildDashboardSnapshot(limit = 40) {
	const activeDelegations = store.state.delegations.filter((d) => ['running', 'queued'].includes(d.status));
	const attentionDelegations = store.state.delegations.filter((d) => d.status === 'failed');
	const workingAgents = new Set(activeDelegations.map((d) => d.workerId)).size;
	const totalToolCalls = store.state.delegations.reduce((sum, d) => sum + (d.toolCalls || 0), 0);

	const feedEvents = store.state.feedEvents.slice(0, limit);
	const hasMore = store.state.feedEvents.length > limit;

	return {
		generated_at: nowIso(),
		cursor: store.state.cursor,
		projects: store.state.projects.map((p) => ({ id: p.id, name: p.name })),
		counters: {
			working_agents: workingAgents,
			active_work: activeDelegations.length,
			needs_attention: attentionDelegations.length,
			tool_calls: totalToolCalls,
		},
		token_usage: store.state.tokenUsage,
		series: store.state.series,
		active_work: activeDelegations.map((d) => ({
			work_kind: 'attempt',
			work_id: d.id,
			project_id: 'fusion-main',
			project_name: 'Fusion 多模型协同',
			agent_id: d.workerId,
			agent_name: d.workerTitle,
			target_type: 'task',
			target_id: d.id,
			target_title: d.title,
			href: `/tasks/${d.id}`,
			phase: d.status === 'queued' ? 'queued' : 'working',
			queued_at: d.createdAt,
			started_at: d.startedAt,
			activity: d.currentActivity,
		})),
		attention: attentionDelegations.slice(0, 10).map((d) => ({
			id: `att_${d.id}`,
			kind: 'task_failed',
			project_id: 'fusion-main',
			project_name: 'Fusion 多模型协同',
			agent_id: d.workerId,
			agent_name: d.workerTitle,
			target_type: 'task',
			target_id: d.id,
			target_title: d.title,
			href: `/tasks/${d.id}`,
			summary: d.error || '执行出错',
			updated_at: d.updatedAt,
			work_kind: 'task',
			work_id: d.id,
		})),
		feed: {
			events: feedEvents,
			next_before: feedEvents.at(-1)?.cursor ?? null,
			has_more: hasMore,
		},
	};
}

async function buildFusionState() {
	const [git, codexInfo] = await Promise.all([
		getWorkspaceGitSummary(store.state.workspace),
		Promise.resolve(detectCodexPlugins()),
	]);

	const activeUpstream = store.state.orchestrator.upstreamModel || codexInfo.model || 'gpt-6.2-sol';
	return {
		generatedAt: nowIso(),
		workspace: store.state.workspace,
		orchestrator: {
			...store.state.orchestrator,
			model: activeUpstream,
			upstreamModel: activeUpstream,
			availablePrimaryModels: listAvailablePrimaryModels(),
			effort: codexInfo.effort,
			plugins: codexInfo.plugins,
			mcpServers: codexInfo.mcpServers,
		},
		workers: WORKER_DEFINITIONS.map((def) => ({
			...def,
			...(store.state.workerState[def.id] || {}),
			available: fs.existsSync(def.cli),
		})),
		delegations: store.state.delegations.slice(0, 60),
		sharedContext: store.state.sharedContext,
		syncLog: store.state.syncLog.slice(0, 80),
		git,
		tokenUsage: store.state.tokenUsage,
	};
}

function serveStaticFile(req, res, pathname) {
	if (!fs.existsSync(FRONTEND_BUILD_DIR)) {
		res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
		res.end('Fusion Hub API is running on :' + PORT + '. Build frontend or open Vite dev server on :5173.');
		return;
	}
	const safeRel = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
	let filePath = path.join(FRONTEND_BUILD_DIR, safeRel === '/' ? 'index.html' : safeRel);
	if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
		const htmlCandidate = `${filePath}.html`;
		if (fs.existsSync(htmlCandidate) && !fs.statSync(htmlCandidate).isDirectory()) {
			filePath = htmlCandidate;
		} else if (safeRel.startsWith('/_app/')) {
			res.writeHead(404);
			res.end('Not found');
			return;
		} else {
			filePath = path.join(FRONTEND_BUILD_DIR, 'index.html');
		}
	}
	if (!fs.existsSync(filePath)) {
		res.writeHead(404);
		res.end('Not found');
		return;
	}
	const ext = path.extname(filePath);
	res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
	if (req.method === 'HEAD') return res.end();

	const stream = fs.createReadStream(filePath);
	stream.on('error', (error) => {
		console.warn('[fusion-hub] 无法读取前端文件:', filePath, error.code || error.message);
		if (res.destroyed) return;
		if (res.headersSent) {
			res.destroy();
			return;
		}
		res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
		res.end('前端文件暂时无法读取，请刷新重试。');
	});
	res.once('close', () => stream.destroy());
	stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
	try {
		if (req.method === 'OPTIONS') {
			res.writeHead(204, {
				'Access-Control-Allow-Origin': '*',
				'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
				'Access-Control-Allow-Headers': 'Content-Type, X-XpressClaw-CSRF',
			});
			res.end();
			return;
		}

		const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
		const pathname = url.pathname;
		const method = req.method || 'GET';
		if (method === 'GET' && (pathname === '/conversations/conv-codex-main' && !url.searchParams.has('archive')
			|| pathname === '/' && !url.searchParams.has('compose') && !url.searchParams.has('layout'))) {
			res.writeHead(302, { Location: '/conversations/new', 'Cache-Control': 'no-store' });
			return res.end();
		}
		const chatId = decodeURIComponent(pathname).match(/^\/api\/(?:fusion\/chats|conversations)\/([^/]+)(?:\/|$)/)?.[1];
		if (pathname === '/api/usage' || pathname.startsWith('/api/fusion/codex/') || pathname.startsWith('/api/fusion/plugins/') || pathname.startsWith('/api/fusion/xpressclaw/')
			|| pathname.startsWith('/api/fusion/attachments/') || ['/api/fusion/dispatch', '/api/fusion/dispatch-parallel', '/api/fusion/plan', '/api/fusion/sync', '/api/fusion/reviews'].includes(pathname)
			|| pathname === '/api/schedules' || pathname.startsWith('/api/schedules/') || ['/api/fusion/history', '/api/fusion/model-settings', '/api/fusion/routing-preferences', '/api/fusion/chats', '/api/fusion/conversation-links', '/api/fusion/projects', '/api/fusion/open-file'].includes(pathname) || pathname.startsWith('/api/fusion/chats/') || pathname.startsWith('/api/fusion/projects/') || pathname.startsWith('/api/fusion/approvals/')
			|| (chatId && (isImportedChat(chatId) || chatId.startsWith('chat-')))) {
			const allowedHost = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`].includes(req.headers.host);
			const sameOrigin = !req.headers.origin || req.headers.origin === `http://${req.headers.host}`;
			const fetchSite = req.headers['sec-fetch-site'];
			if (!allowedHost || !sameOrigin || (fetchSite && !['same-origin', 'none'].includes(fetchSite))) {
				return sendJson(res, 403, { error: '此接口只能从本机 Fusion 打开。' });
			}
		}

		const attachment = pathname.match(/^\/api\/fusion\/attachments\/([^/]+)$/);
		if (attachment && ['GET', 'HEAD'].includes(method)) return serveAttachment(req, res, attachment[1]);

		if (pathname.startsWith('/api/fusion/codex/')) {
			if (pathname === '/api/fusion/codex/conversation-work' && method === 'GET') {
				const entry = nativeRoom(store.state, url.searchParams.get('threadId'));
				return sendJson(res, 200, entry && !entry.trashAt ? nativeConversationWork(entry.id) : []);
			}
			if (await handleCodexWorkspaceRoutes(req, res, url)) return;
			if (await handleCodexAssistRoutes(req, res, url, { sendJson, readJsonBody })) return;
			if (await handleCodexNativeRoutes(req, res, url)) return;
			return sendJson(res, 404, { error: '未知的 Codex 工作台接口。' });
		}

		if (await handlePluginPortability(req, res, url, { sendJson, readJsonBody })) return;
		if (await handleXpressClawRoutes(req, res, url, { sendJson, readJsonBody })) return;

		// Transparent Codex proxy for virtual disguised model `fusion-omni` + live activity mirror
		if (pathname.startsWith('/codex-proxy/')) {
			return handleCodexProxyRequest(req, res, url);
		}

		// Open Master Control Panel by default when visiting root
		if (pathname === '/' && method === 'GET' && !url.searchParams.has('compose')) {
			res.writeHead(302, { Location: '/dashboard' });
			res.end();
			return;
		}

		// --- Auth & Health ---
		if (pathname === '/api/auth/bootstrap') {
			return sendJson(res, 200, {
				instance_id: 'fusion-local',
				identity_public_key: 'fusion-local-key',
				authentication_enabled: false,
				credential_kind: 'disabled',
				authenticated: true,
				csrf_token: null,
			});
		}

		if (pathname === '/api/health') {
			const activeDelegations = store.state.delegations.filter((d) => ['queued', 'running'].includes(d.status)).length;
			const activeTurns = Object.values(store.state.chatRooms || {}).reduce(
				(sum, room) => sum + (room?.turns || []).filter((t) => ['queued', 'running'].includes(t.status)).length,
				0,
			);
			return sendJson(res, 200, {
				status: 'ok',
				version,
				release: releaseName,
				pid: process.pid,
				active_runs: activeDelegations + activeTurns,
				build: 'local',
				git_hash: 'fusion',
				capabilities: ['conversation-images', 'scoped-model-activity', 'dynamic-codex-catalog', 'in-chat-delegation', 'account-quotas', 'smart-detection', 'desktop-continuation-sync', 'native-reasoning', 'plan-aware-routing'],
			});
		}

		const approvalMatch = pathname.match(/^\/api\/fusion\/approvals\/([^/]+)$/);
		if (approvalMatch && method === 'POST') {
			const body = await readJsonBody(req);
			const resolved = resolvePendingApproval(decodeURIComponent(approvalMatch[1]), {
				optionId: typeof body.optionId === 'string' ? body.optionId : null,
				decision: typeof body.decision === 'string' ? body.decision : null,
			});
			if (!resolved) return sendJson(res, 404, { error: '该审批已处理或已过期。' });
			return sendJson(res, 200, { ok: true, approval: resolved });
		}

		if (pathname === '/api/fusion/open-file' && method === 'POST') {
			const body = await readJsonBody(req);
			let raw = String(body.url || body.path || '').trim();
			if (!raw) return sendJson(res, 400, { error: '缺少文件路径。' });
			if (raw.startsWith('file://')) {
				raw = raw.slice('file://'.length).split(/[?#]/, 1)[0];
				try { raw = decodeURIComponent(raw); } catch {}
			}
			raw = raw.replace(/:\d+(?::\d+)?$/, '');
			if (!path.isAbsolute(raw) || /[\x00-\x1f\x7f]/.test(raw)) {
				return sendJson(res, 400, { error: '无效的本地文件路径。' });
			}
			if (!fs.existsSync(raw)) {
				return sendJson(res, 404, { error: '文件或目录不存在。' });
			}
			const { spawn } = await import('node:child_process');
			const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
			const args = process.platform === 'win32' ? ['/c', 'start', '', raw] : [raw];
			const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
			child.unref();
			return sendJson(res, 200, { ok: true, path: raw });
		}

		if (pathname === '/api/fusion/dev-servers' && method === 'GET') {
			const net = await import('node:net');
			const candidates = [
				{ port: 5173, label: 'Vite' },
				{ port: 5174, label: 'Vite' },
				{ port: 3000, label: 'Next / Node' },
				{ port: 3001, label: 'Dev' },
				{ port: 4173, label: 'Vite Preview' },
				{ port: 4321, label: 'Astro' },
				{ port: 8000, label: 'Python / FastAPI' },
				{ port: 8080, label: 'HTTP Dev' },
				{ port: 8888, label: 'Dev' },
			];
			const probe = ({ port, label }) => new Promise((resolve) => {
				const socket = new net.Socket();
				let done = false;
				const finish = (open) => {
					if (done) return;
					done = true;
					socket.destroy();
					resolve(open ? { port, label, url: `http://localhost:${port}` } : null);
				};
				socket.setTimeout(180);
				socket.once('connect', () => finish(true));
				socket.once('timeout', () => finish(false));
				socket.once('error', () => finish(false));
				socket.connect(port, '127.0.0.1');
			});
			const found = (await Promise.all(candidates.map(probe))).filter(Boolean);
			return sendJson(res, 200, { servers: found });
		}

		if (pathname === '/api/ui/revisions') {
			return sendJson(res, 200, store.state.revisions);
		}

		if (pathname === '/api/ui/stream') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
			});
			res.write(`event: revisions\ndata: ${JSON.stringify(store.state.revisions)}\n\n`);
			store.revisionStreams.add(res);
			const heartbeat = setInterval(() => {
				try {
					res.write(': keepalive\n\n');
				} catch {}
			}, 15_000);
			req.on('close', () => {
				clearInterval(heartbeat);
				store.revisionStreams.delete(res);
			});
			return;
		}

		// --- Setup & System ---
		if (pathname === '/api/setup/status') {
			return sendJson(res, 200, { setup_complete: true });
		}
		if (pathname === '/api/setup/check-docker') {
			return sendJson(res, 200, {
				available: true,
				installed: true,
				can_start: false,
				runtime: 'docker',
				version: 'fusion-native-local',
				socket: null,
				rootless: false,
				ssh_agent_forwarding_unsupported_reason: null,
				error: null,
			});
		}
		if (pathname === '/api/setup/system-info') {
			return sendJson(res, 200, {
				total_memory_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
				available_memory_gb: Math.round((os.freemem() / 1024 ** 3) * 10) / 10,
				cpu_count: os.cpus().length,
				gpu: { available: true, name: 'Apple Silicon', vram_gb: null },
				os: os.platform(),
				arch: os.arch(),
				working_directory: store.state.workspace,
				ssh_agent_available: false,
				ssh_agent_socket: null,
			});
		}
		if (pathname === '/api/setup/config') {
			return sendJson(res, 200, {
				instance: {
					config_path: path.join(os.homedir(), '.fusion-hub/state.json'),
					data_dir: path.join(os.homedir(), '.fusion-hub'),
					workspace_dir: store.state.workspace,
				},
				llm: { providers: [] },
				agents: buildAgentsList().map((a) => ({
					name: a.name,
					title: a.title,
					backend: a.backend,
					model: a.config.model,
					runner: a.config.runner,
					tools: [],
					skills: [],
					volumes: [],
				})),
				system: { budget: { daily: '$0', monthly: null, on_exceeded: 'alert' } },
				mcp_servers: [],
			});
		}
		if (pathname === '/api/setup/mcp-servers') {
			const codex = detectCodexPlugins();
			return sendJson(res, 200, {
				servers: codex.mcpServers.map((name) => ({
					name,
					type: 'stdio',
					command: 'codex-configured',
					args: [],
					env: {},
				})),
			});
		}

		// --- Dashboard & Usage ---
		if (pathname === '/api/dashboard/resources') {
			const resources = await getSystemResources(store.state.workspace);
			return sendJson(res, 200, resources);
		}
		if (pathname === '/api/dashboard/snapshot') {
			const limit = Number(url.searchParams.get('limit') || 40);
			return sendJson(res, 200, buildDashboardSnapshot(limit));
		}
		if (pathname === '/api/dashboard/feed') {
			const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
			const limit = Number(url.searchParams.get('limit') || 40);
			const filtered = store.state.feedEvents.filter((e) => e.cursor < before);
			const page = filtered.slice(0, limit);
			return sendJson(res, 200, {
				events: page,
				next_before: page.at(-1)?.cursor ?? null,
				has_more: filtered.length > limit,
			});
		}
		if (pathname === '/api/dashboard/stream') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
			});
			res.write(`event: cursor\ndata: ${JSON.stringify({ cursor: store.state.cursor })}\n\n`);
			store.dashboardStreams.add(res);
			const heartbeat = setInterval(() => {
				try {
					res.write(`event: cursor\ndata: ${JSON.stringify({ cursor: store.state.cursor })}\n\n`);
				} catch {}
			}, 15_000);
			req.on('close', () => {
				clearInterval(heartbeat);
				store.dashboardStreams.delete(res);
			});
			return;
		}
		if (pathname === '/api/usage' && method === 'GET') {
			const refresh = url.searchParams.get('refresh') === 'true';
			const usage = await getHarnessUsageSnapshot(refresh);
			const provider = url.searchParams.get('provider');
			res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
			return res.end(JSON.stringify(provider ? { ...usage, accounts: usage.accounts.filter(a => a.provider === provider) } : usage));
		}

		// --- Fusion Master Control Panel APIs ---
		if (pathname === '/api/fusion/state' && method === 'GET') {
			return sendJson(res, 200, await buildFusionState());
		}

		if (pathname === '/api/fusion/history') {
			if (method === 'GET') {
				const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
				return sendJson(res, 200, listHistory({
					query: url.searchParams.get('q') || '', source: url.searchParams.get('source') || 'all', offset,
				}));
			}
			if (method === 'POST') {
				const source = (await readJsonBody(req)).source || 'all';
				if (!['all', 'codex', 'antigravity', 'doubao', 'claude-code'].includes(source)) return sendJson(res, 400, { error: '请选择有效的对话来源。' });
				return sendJson(res, 202, startHistoryImport(source));
			}
			return sendJson(res, 405, { error: '历史对话接口不支持此请求方法。' });
		}

		if (pathname === '/api/fusion/routing-preferences') {
			if (method === 'GET') {
				return sendJson(res, 200, sanitizeRoutingPreferences(store.state.routingPreferences));
			}
			if (method === 'PATCH') {
				const body = await readJsonBody(req);
				store.state.routingPreferences = sanitizeRoutingPreferences(body, store.state.routingPreferences);
				invalidateUsage();
				store.bumpRevision('agents');
				return sendJson(res, 200, store.state.routingPreferences);
			}
			return sendJson(res, 405, { error: '模型调度偏好接口不支持此请求方法。' });
		}

		if (pathname === '/api/fusion/model-settings') {
			if (method === 'GET') return sendJson(res, 200, await modelSettings(null, true));
			if (method === 'PATCH') {
				const body = await readJsonBody(req);
				await modelSettings(null, true);
				let selection;
				try { selection = validateWorkerSelection(body); }
				catch (error) { return sendJson(res, 400, { error: error.message }); }
				const { worker, model, effort } = selection;
				store.state.nodeModels ??= {};
				store.state.nodeModels[worker] = { model, effort };
				if (worker === 'codex-worker' && model) {
					setPrimaryModel(model);
					if (MODEL_CATALOG_ENABLED) {
						try { generateFusionModelCatalog(model); } catch {}
					}
					store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
				}
				store.bumpRevision('agents');
				return sendJson(res, 200, selection);
			}
		}
		if (pathname === '/api/fusion/chats') {
			if (method === 'GET') {
				const requested = Number.parseInt(url.searchParams.get('limit') || '', 10);
				const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, 1001)) : undefined;
				return sendJson(res, 200, listChats(url.searchParams.get('q') || '', url.searchParams.get('view') === 'trash', undefined, limit));
			}
			if (method === 'POST') {
				const body = await readJsonBody(req, attachmentBodyLimit);
				if (Array.isArray(body.workerModels) && body.workerModels.some(item => item?.worker !== 'codex-worker')) await chatModelSettings('new');
				return sendJson(res, 201, createChat(body));
			}
			return sendJson(res, 405, { error: '此对话接口不支持该请求方法。' });
		}

		if (pathname === '/api/fusion/projects' && method === 'GET') {
			const status = catalogStatus();
			const counts = new Map();
			for (const row of listChats('', false, undefined, Infinity)) counts.set(row.projectId, (counts.get(row.projectId) || 0) + 1);
			return sendJson(res, 200, { ...status,
				projects: status.projects.map((entry) => ({ ...entry, count: counts.get(entry.id) || 0 })),
				unassigned: counts.get(null) || 0,
			});
		}
		if (pathname === '/api/fusion/projects/sync' && method === 'POST') {
			const status = syncProjects();
			if (status.error) return sendJson(res, 409, { error: status.error });
			return sendJson(res, 202, { ...status, history: startHistoryImport('all') });
		}
		const projectMatch = pathname.match(/^\/api\/fusion\/projects\/([^/]+)$/);
		if (projectMatch && method === 'GET') {
			const id = decodeURIComponent(projectMatch[1]);
			const project = id === 'unassigned' ? null : getProject(id);
			if (id !== 'unassigned' && !project) return sendJson(res, 404, { error: '未找到这个项目。' });
			return sendJson(res, 200, { project, conversations: listChats('', false, project?.id ?? null, Infinity) });
		}

		if (pathname === '/api/fusion/conversation-links') {
			if (method === 'GET') return sendJson(res, 200, linkSettings(isBackgroundConversation));
			if (method === 'PATCH') return sendJson(res, 200, updateConversationLinks(await readJsonBody(req), isBackgroundConversation));
			return sendJson(res, 405, { error: '此接口仅支持读取和修改关联。' });
		}

		const chatModelMatch = pathname.match(/^\/api\/fusion\/chats\/([^/]+)\/models$/);
		if (chatModelMatch && method === 'GET') {
			return sendJson(res, 200, await chatModelSettings(decodeURIComponent(chatModelMatch[1])));
		}

		const canvasMatch = pathname.match(/^\/api\/fusion\/chats\/([^/]+)\/canvas(?:\/(pointers|runs)(?:\/([^/]+)\/cancel)?)?$/);
		if (canvasMatch) {
			const [, room, action, run] = canvasMatch;
			const id = decodeURIComponent(room);
			if (!action && method === 'GET') return sendJson(res, 200, canvasSnapshot(id));
			if (!action && method === 'POST') return sendJson(res, 200, editCanvas(id, await readJsonBody(req)));
			if (action === 'pointers') return sendJson(res, 410, { error: '已停用画布指针同步。' });
			if (action === 'runs' && !run && method === 'POST') return sendJson(res, 202, startCanvasRun(id, await readJsonBody(req)));
			if (action === 'runs' && run && method === 'POST') return sendJson(res, 200, cancelCanvasRun(id, decodeURIComponent(run)));
			return sendJson(res, 405, { error: '画布接口不支持此请求。' });
		}

		const chatMatch = pathname.match(/^\/api\/fusion\/chats\/([^/]+)(?:\/(turns|reviews|queue|fork|export)(?:\/([^/]+)(?:\/(cancel|retry|run))?)?)?$/);
		if (chatMatch) {
			const id = decodeURIComponent(chatMatch[1]);
			const [, , operation, itemId, action] = chatMatch;
			if (id === 'conv-codex-main' && method !== 'GET') return sendJson(res, 410, { error: '旧任务记录只供查阅，请新建对话。' });
			if (method === 'GET' && operation === 'export' && !itemId) {
				const { filename, markdown } = exportChatMarkdown(id);
				res.writeHead(200, {
					'Content-Type': 'text/markdown; charset=utf-8',
					'Content-Disposition': `attachment; filename="fusion-chat.md"; filename*=UTF-8''${encodeURIComponent(filename)}`,
					'Cache-Control': 'no-store',
				});
				return res.end(markdown);
			}
			if (!operation && method === 'GET') {
				const before = Number(url.searchParams.get('before'));
				if (!(before > 0)) {
					const foreground = url.searchParams.get('sync') === '1';
					const sync = refreshConversationHistory(id, { force: foreground });
					if (sync && foreground) {
						let timer;
						try { await Promise.race([sync, new Promise((resolve) => { timer = setTimeout(resolve, 8_000); })]); }
						finally { clearTimeout(timer); }
					}
				}
				return sendJson(res, 200, chatSnapshot(id, before > 0 ? before : undefined, url.searchParams.get('beforeSource') || id, url.searchParams.get('project')));
			}
			if (!operation && method === 'PATCH') {
				const body = await readJsonBody(req);
				if (body?.trash === false) return sendJson(res, 200, setChatTrash(id, false));
				if (Object.hasOwn(body ?? {}, 'projectId')) {
					const target = canonicalConversation(id, linksForView());
					assignProject(store.state.conversations.find((entry) => entry.id === target), body.projectId);
					return sendJson(res, 200, chatSnapshot(target));
				}
				if (body?.workerModel !== undefined) await chatModelSettings(id);
				return sendJson(res, 200, updateChat(id, body));
			}
			if (!operation && method === 'DELETE') return sendJson(res, 200, setChatTrash(id, true));
			if (method === 'POST' && operation === 'fork' && !itemId) return sendJson(res, 201, forkChat(id));
			if (method === 'DELETE' && operation === 'queue' && itemId && !action) return sendJson(res, 200, cancelQueuedTurn(id, decodeURIComponent(itemId)));
			if (method === 'POST' && operation === 'queue' && itemId && action === 'run') return sendJson(res, 202, runQueuedTurnNow(id, decodeURIComponent(itemId)));
			if (method === 'POST' && operation === 'turns' && itemId && action === 'cancel') return sendJson(res, 200, cancelChatTurn(id, decodeURIComponent(itemId)));
			if (method === 'POST' && operation === 'turns' && itemId && action === 'retry') return sendJson(res, 202, retryChatTurn(id, decodeURIComponent(itemId)));
			if (method === 'POST' && (operation === 'turns' || operation === 'reviews') && !itemId) {
				const body = await readJsonBody(req, operation === 'turns' ? attachmentBodyLimit : undefined);
				await refreshConversationHistory(id);
				const run = operation === 'turns' ? sendChatMessage : startChatReview;
				return sendJson(res, 202, run(id, body));
			}
			return sendJson(res, 405, { error: '此对话接口不支持该请求方法。' });
		}

		if (pathname === '/api/fusion/workflow-options') {
			if (method === 'PATCH') {
				const body = await readJsonBody(req);
				if (typeof body?.autoReview !== 'boolean') return sendJson(res, 400, { error: '请选择是否允许 AI 按需运行独立复核。' });
				store.state.autoReviewEnabled = body.autoReview;
				store.bumpRevision('workflows');
			} else if (method !== 'GET') {
				return sendJson(res, 405, { error: '此接口仅支持读取与修改设置。' });
			}
			return sendJson(res, 200, { autoReview: store.state.autoReviewEnabled, prompts: listPrompts() });
		}

		if (pathname === '/api/fusion/reviews') {
			if (method === 'GET') return sendJson(res, 200, { reviews: listReviews() });
			if (method === 'POST') {
				const { conversationId } = dispatchOrigin(req);
				return sendJson(res, 202, createReview(await readJsonBody(req), { conversationId }));
			}
			return sendJson(res, 405, { error: '复核列表仅支持查询与新建。' });
		}

		const reviewMatch = pathname.match(/^\/api\/fusion\/reviews\/([^/]+)(\/follow-up)?$/);
		if (reviewMatch) {
			const id = decodeURIComponent(reviewMatch[1]);
			if (reviewMatch[2] && method === 'POST') return sendJson(res, 202, followUpReview(id, await readJsonBody(req)));
			if (!reviewMatch[2] && method === 'GET') return sendJson(res, 200, getReview(id));
			return sendJson(res, 405, { error: '此复核接口不支持该请求方法。' });
		}

		if (pathname === '/api/fusion/stream' && method === 'GET') {
			res.writeHead(200, {
				'Content-Type': 'text/event-stream; charset=utf-8',
				'Cache-Control': 'no-cache, no-transform',
				Connection: 'keep-alive',
			});
			const initial = await buildFusionState();
			res.write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);
			store.fusionStreams.add(res);
			const heartbeat = setInterval(() => {
				try {
					res.write(': keepalive\n\n');
				} catch {}
			}, 12_000);
			req.on('close', () => {
				clearInterval(heartbeat);
				store.fusionStreams.delete(res);
			});
			return;
		}

		if (pathname === '/api/fusion/dispatch' && method === 'POST') {
			const body = await readJsonBody(req);
			const origin = dispatchOrigin(req);
			checkNativeDispatch(req, origin, [body]);
			const delegation = await dispatchToWorker({
				...origin,
				worker: body.worker || body.agent,
				title: body.title,
				prompt: body.prompt,
				assignedBy: origin.assignedBy || body.assignedBy || 'codex-orchestrator',
				workspace: body.workspace || store.state.chatRooms[origin.conversationId]?.workspace || store.state.workspace,
				includeSharedContext: body.includeSharedContext !== false,
				resumeSession: body.resumeSession !== false,
				model: body.model || null,
				effort: body.effort || null,
				offerPrompts: body.offerPrompts === true,
			});
			if (body.wait) {
				const finished = await waitForDelegation(delegation.id, Number(body.timeoutMs || 300_000));
				return sendJson(res, 200, finished || delegation);
			}
			return sendJson(res, 202, delegation);
		}

		if (pathname === '/api/fusion/dispatch-parallel' && method === 'POST') {
			const body = await readJsonBody(req);
			const items = Array.isArray(body.tasks) ? body.tasks : [];
			const origin = dispatchOrigin(req);
			checkNativeDispatch(req, origin, items);
			const started = [];
			for (const item of items) {
				const d = await dispatchToWorker({
					...origin,
					worker: item.worker || item.agent,
					title: item.title,
					prompt: item.prompt,
					assignedBy: origin.assignedBy || body.assignedBy || 'codex-orchestrator',
					workspace: item.workspace || body.workspace || store.state.chatRooms[origin.conversationId]?.workspace || store.state.workspace,
					includeSharedContext: item.includeSharedContext !== false,
					resumeSession: item.resumeSession !== false,
					model: item.model || null,
					effort: item.effort || null,
					offerPrompts: item.offerPrompts === true,
				});
				started.push(d);
			}
			if (body.wait) {
				const finished = await Promise.all(started.map((d) => waitForDelegation(d.id, Number(body.timeoutMs || 300_000))));
				return sendJson(res, 200, { delegations: finished });
			}
			return sendJson(res, 202, { delegations: started });
		}

		const cancelMatch = pathname.match(/^\/api\/fusion\/delegations\/([^/]+)\/cancel$/);
		if (cancelMatch && method === 'POST') {
			const cancelled = cancelDelegation(decodeURIComponent(cancelMatch[1]));
			if (!cancelled) return sendJson(res, 404, { error: '未找到该委派任务' });
			return sendJson(res, 200, cancelled);
		}

		const getDelegationMatch = pathname.match(/^\/api\/fusion\/delegations\/([^/]+)$/);
		if (getDelegationMatch && method === 'GET') {
			const d = store.state.delegations.find((x) => x.id === decodeURIComponent(getDelegationMatch[1]));
			if (!d) return sendJson(res, 404, { error: '未找到该委派任务' });
			return sendJson(res, 200, d);
		}

		if (pathname === '/api/fusion/plan' && method === 'POST') {
			const body = await readJsonBody(req);
			const origin = dispatchOrigin(req);
			store.state.orchestrator.currentPlan = body.plan || body.summary || '';
			store.state.orchestrator.currentFocus = body.focus || body.summary || '正在协调多模型执行';
			store.state.orchestrator.status = body.status || 'running';
			store.state.orchestrator.lastUpdatedAt = nowIso();
			const ws = store.state.workerState['codex-orchestrator'];
			if (ws) {
				ws.status = body.status || 'running';
				ws.currentFocus = store.state.orchestrator.currentFocus;
				ws.lastActivityAt = store.state.orchestrator.lastUpdatedAt;
			}
			store.addSyncEvent({
				...origin,
				kind: 'plan',
				actor: origin.assignedBy || 'codex-orchestrator',
				title: body.title || 'Codex 主调度发布任务分配计划',
				detail: body.plan || body.summary || '',
				status: body.status === 'idle' ? 'completed' : 'running',
			});
			store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
			store.bumpRevision('agents', 'conversations');
			const plan = { ...store.state.orchestrator };
			if (plan.status !== 'idle') plan.quotaAdvice = await quotaAdvice(10_000);
			return sendJson(res, 200, plan);
		}

		if (pathname === '/api/fusion/sync' && method === 'POST') {
			const body = await readJsonBody(req);
			const origin = dispatchOrigin(req);
			const entry = store.addSyncEvent({
				...origin,
				kind: body.kind || 'narration',
				actor: origin.assignedBy || body.actor || 'codex-orchestrator',
				title: body.title || '同步状态更新',
				detail: body.detail || '',
				files: Array.isArray(body.files) ? body.files : [],
				plugin: body.plugin || null,
				status: body.status || 'completed',
			});
			if (body.updateFocus) {
				store.state.orchestrator.currentFocus = body.title || body.detail;
				store.state.orchestrator.lastUpdatedAt = nowIso();
				store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
			}
			if (body.contextKey) {
				store.upsertSharedContext({
					key: body.contextKey,
					title: body.title || body.contextKey,
					value: body.detail || (body.files || []).join(', '),
					author: origin.assignedBy || body.actor || 'codex-orchestrator',
					conversationId: origin.conversationId || null,
				});
			}
			return sendJson(res, 200, entry);
		}

		if (pathname === '/api/fusion/context' && method === 'GET') {
			const parentId = req.headers['x-fusion-origin-run'];
			const parentConv = parentId ? store.state.delegations.find((entry) => entry.id === parentId)?.conversationId : null;
			const thread = req.headers['x-fusion-codex-thread'];
			const threadConv = typeof thread === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread)
				? (nativeRoom(store.state, thread)?.id ?? conversationId('codex', thread)) : null;
			const scopeId = url.searchParams.get('conversationId') || parentConv || threadConv || null;
			return sendJson(res, 200, { items: store.listSharedContext(scopeId) });
		}
		if (pathname === '/api/fusion/context' && method === 'POST') {
			const body = await readJsonBody(req);
			const origin = dispatchOrigin(req);
			const scopeId = origin.conversationId || body.conversationId || null;
			const entry = store.upsertSharedContext({
				key: body.key,
				title: body.title,
				value: body.value,
				author: origin.assignedBy || body.author || 'user',
				conversationId: scopeId,
			});
			if (scopeId) store.bumpRevision('conversations');
			return sendJson(res, 200, entry);
		}
		const ctxDeleteMatch = pathname.match(/^\/api\/fusion\/context\/([^/]+)$/);
		if (ctxDeleteMatch && method === 'DELETE') {
			const origin = dispatchOrigin(req);
			const scopeId = origin.conversationId ?? (url.searchParams.get('conversationId') || undefined);
			const ok = store.deleteSharedContext(decodeURIComponent(ctxDeleteMatch[1]), scopeId);
			if (ok && scopeId) store.bumpRevision('conversations');
			return sendJson(res, ok ? 200 : 404, { deleted: ok });
		}

		if (pathname === '/api/fusion/primary-model' && method === 'POST') {
			const body = await readJsonBody(req);
			const nextModel = typeof body.model === 'string' ? body.model.trim() : '';
			const hasAutoEffort = typeof body.allowAutoEffort === 'boolean';
			const available = listAvailablePrimaryModels();
			if (!nextModel && !hasAutoEffort) {
				return sendJson(res, 400, { error: '请选择 Codex 模型目录中的模型或更新自动档位设置。' });
			}
			let effectiveModel = store.state.orchestrator.upstreamModel || 'gpt-6.2-sol';
			if (hasAutoEffort) {
				store.state.orchestrator.allowAutoEffort = body.allowAutoEffort;
				store.scheduleSave();
			}
			if (nextModel) {
				if (!available.some((entry) => entry.slug === nextModel)) {
					return sendJson(res, 400, { error: '请选择 Codex 模型目录中的模型。' });
				}
				effectiveModel = nextModel;
				if (MODEL_CATALOG_ENABLED) {
					try {
						effectiveModel = generateFusionModelCatalog(nextModel).upstreamModel;
					} catch (error) {
						return sendJson(res, 503, { error: `无法更新 Codex 模型目录：${error.message}` });
					}
				}
				setPrimaryModel(effectiveModel);
				store.state.nodeModels ??= {};
				store.state.nodeModels['codex-worker'] = {
					model: effectiveModel,
					effort: store.state.nodeModels['codex-worker']?.effort ?? null,
				};
				store.addSyncEvent({
					kind: 'context',
					actor: 'codex-orchestrator',
					title: `切换全模型协同主模型为 ${effectiveModel}`,
					detail: `Codex 中选择 Fusion 全模型协同 (fusion-omni) 时，下一轮起自动路由至 ${effectiveModel}`,
					status: 'completed',
				});
			}
			store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator);
			store.bumpRevision('agents');
			return sendJson(res, 200, {
				upstreamModel: effectiveModel,
				allowAutoEffort: store.state.orchestrator.allowAutoEffort !== false,
				availablePrimaryModels: available,
			});
		}

		if (pathname === '/api/fusion/workspace' && method === 'POST') {
			const body = await readJsonBody(req);
			const nextDir = String(body.workspace || '').trim();
			if (!nextDir || !fs.existsSync(nextDir)) {
				return sendJson(res, 400, { error: '目录不存在: ' + nextDir });
			}
			store.state.workspace = nextDir;
			store.broadcastFusionEvent('workspace_updated', { workspace: nextDir });
			store.scheduleSave();
			return sendJson(res, 200, { workspace: nextDir });
		}

		if (pathname === '/api/fusion/git/diff' && method === 'GET') {
			const filePath = url.searchParams.get('path') || '';
			return sendJson(res, 200, await getWorkspaceGitDiff(store.state.workspace, filePath));
		}

		// --- XpressClaw-compatible Projects / Agents / Conversations / Tasks / Workflows / Schedules / Settings ---
		if (pathname === '/api/projects' && method === 'GET') {
			return sendJson(res, 200, store.state.projects);
		}
		if (pathname.startsWith('/api/projects/') && method === 'GET') {
			const id = decodeURIComponent(pathname.split('/')[3] || '');
			const project = store.state.projects.find((p) => p.id === id) || store.state.projects[0];
			if (pathname.endsWith('/tasks')) {
				return sendJson(res, 200, store.state.delegations.map(delegationToTask));
			}
			return sendJson(res, 200, project);
		}

		if (pathname === '/api/agents' && method === 'GET') {
			return sendJson(res, 200, buildAgentsList());
		}
		if (pathname.startsWith('/api/agents/') && method === 'GET') {
			const id = decodeURIComponent(pathname.split('/')[3] || '');
			const agent = buildAgentsList().find((a) => a.id === id) || buildAgentsList()[0];
			if (pathname.endsWith('/logs')) return sendJson(res, 200, { logs: '' });
			if (pathname.endsWith('/environment')) return sendJson(res, 200, { preserved_environments: [] });
			return sendJson(res, 200, agent);
		}

		if (pathname === '/api/conversations' && method === 'GET') {
			return sendJson(res, 200, store.state.conversations.filter((conversation) => conversation.id !== 'conv-codex-main' && !conversation.imported && !conversation.trashAt));
		}
		const convMsgMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
		if (convMsgMatch && method === 'GET') {
			const id = decodeURIComponent(convMsgMatch[1]);
			return sendJson(res, 200, (store.state.conversationMessages[id] || []).map(visibleConversationMessage));
		}
		if (convMsgMatch && method === 'POST') {
			const body = await readJsonBody(req);
			const msg = store.addConversationMessage({
				senderType: 'user',
				senderId: 'user',
				senderName: '你',
				content: body.content || '',
			});
			return sendJson(res, 200, { message: msg, queued_agents: [] });
		}
		if (pathname.match(/^\/api\/conversations\/([^/]+)\/turns$/)) {
			return sendJson(res, 200, []);
		}
		if (pathname.match(/^\/api\/conversations\/([^/]+)\/tasks$/)) {
			return sendJson(res, 200, store.state.delegations.map(delegationToTask));
		}
		if (pathname.match(/^\/api\/conversations\/([^/]+)$/) && method === 'GET') {
			const conversation = store.state.conversations.find((entry) => entry.id === chatId);
			return conversation ? sendJson(res, 200, conversation) : sendJson(res, 404, { error: '未找到对话。' });
		}

		if (pathname === '/api/tasks' && method === 'GET') {
			const tasks = store.state.delegations.map(delegationToTask);
			return sendJson(res, 200, { tasks, counts: buildTaskCounts(tasks) });
		}
		if (pathname === '/api/tasks/attention') {
			const tasks = store.state.delegations.filter((d) => d.status === 'failed').map(delegationToTask);
			return sendJson(res, 200, { tasks });
		}
		if (pathname === '/api/tasks/recent-by-agent') {
			const tasks = store.state.delegations.slice(0, 10).map(delegationToTask);
			return sendJson(res, 200, { tasks });
		}
		if (pathname === '/api/tasks/planning') {
			const tasks = store.state.delegations.map(delegationToTask);
			return sendJson(res, 200, { tasks, total: tasks.length, counts: buildTaskCounts(tasks) });
		}
		const taskStatusMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/status$/);
		if (taskStatusMatch && method === 'PATCH') {
			const body = await readJsonBody(req);
			const id = decodeURIComponent(taskStatusMatch[1]);
			if (body.status === 'cancelled') {
				const d = cancelDelegation(id);
				return sendJson(res, 200, d ? delegationToTask(d) : { id, status: 'cancelled' });
			}
			const d = store.state.delegations.find((x) => x.id === id);
			if (d) {
				d.status = body.status;
				d.updatedAt = nowIso();
				store.scheduleSave();
				return sendJson(res, 200, delegationToTask(d));
			}
			return sendJson(res, 404, { error: 'Task not found' });
		}
		const taskMessagesMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/messages$/);
		if (taskMessagesMatch && method === 'GET') {
			const d = store.state.delegations.find((x) => x.id === decodeURIComponent(taskMessagesMatch[1]));
			if (!d) return sendJson(res, 200, []);
			const msgs = [
				{ id: 1, task_id: d.id, agent_id: d.assignedBy, role: 'user', content: d.prompt, timestamp: d.createdAt, attachments: [] },
			];
			if (d.output || d.error) {
				msgs.push({
					id: 2,
					task_id: d.id,
					agent_id: d.workerId,
					role: 'assistant',
					content: d.output || `错误: ${d.error}`,
					timestamp: d.finishedAt || d.updatedAt,
					attachments: [],
				});
			}
			return sendJson(res, 200, msgs);
		}
		const taskActivityMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/activity$/);
		if (taskActivityMatch && method === 'GET') {
			const d = store.state.delegations.find((x) => x.id === decodeURIComponent(taskActivityMatch[1]));
			if (!d) return sendJson(res, 200, { attempts: [], events: [], has_more_before: false, has_more_after: false, delegated_work: [] });
			return sendJson(res, 200, {
				attempts: [
					{
						id: d.id,
						session_id: d.workerId,
						task_id: d.id,
						queue_id: null,
						kind: 'delegation',
						runner: d.workerId,
						status: d.status,
						prompt: d.prompt,
						native_session_id: d.nativeSessionId,
						container_id: null,
						result: d.output,
						error_message: d.error,
						created_at: d.createdAt,
						started_at: d.startedAt,
						completed_at: d.finishedAt,
						context_used: d.usage?.total_tokens ?? null,
						context_size: 200000,
					},
				],
				events: d.steps.map((s, idx) => ({
					id: idx + 1,
					session_id: d.workerId,
					attempt_id: d.id,
					task_id: d.id,
					source_type: 'agent',
					source_id: d.workerId,
					event_type: s.kind === 'tool' ? 'tool_call' : s.kind === 'thought' ? 'agent_thought' : 'runner_progress',
					summary: s.title,
					payload: { detail: s.detail },
					created_at: s.timestamp,
				})),
				has_more_before: false,
				has_more_after: false,
				delegated_work: [],
			});
		}
		const taskGetMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
		if (taskGetMatch && method === 'GET') {
			const d = store.state.delegations.find((x) => x.id === decodeURIComponent(taskGetMatch[1]));
			if (!d) return sendJson(res, 404, { error: 'Task not found' });
			return sendJson(res, 200, delegationToTask(d));
		}

		// Sessions sendMessage (from "新建任务" composer -> directly dispatches to the selected local model!)
		const sessMsgMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
		if (sessMsgMatch && method === 'POST') {
			const agentId = decodeURIComponent(sessMsgMatch[1]);
			const body = await readJsonBody(req);
			const delegation = await dispatchToWorker({
				worker: agentId,
				prompt: body.content || '',
				assignedBy: 'user-panel',
				resumeSession: !body.new_session,
			});
			return sendJson(res, 200, {
				event: { id: 1, session_id: agentId, attempt_id: delegation.id, task_id: delegation.id, source_type: 'user', source_id: 'user', event_type: 'user_message', summary: delegation.title, payload: {}, created_at: delegation.createdAt },
				task: delegationToTask(delegation),
				attempt_id: delegation.id,
				queued: true,
			});
		}

		if (pathname === '/api/workflows' && method === 'GET') return sendJson(res, 200, []);
		if (pathname === '/api/workflows' || pathname.startsWith('/api/workflows/')) {
			return sendJson(res, 501, { error: '当前 Fusion 服务提供内置的独立复核，通用工作流模板仅供参考。' });
		}
		if (await handleScheduleRoutes(req, res, url, { sendJson, readJsonBody })) return;
		if (pathname === '/api/settings/profile') return sendJson(res, 200, { name: process.env.USER || '本机用户', avatar: null });
		if (pathname === '/api/settings/instance') {
			return sendJson(res, 200, {
				instance_id: 'fusion-local',
				effective: { bind: HOST, port: PORT, authentication_enabled: false, allow_unauthenticated_remote: false },
				saved: { bind: HOST, port: PORT, authentication_enabled: false, allow_unauthenticated_remote: false },
				restart_required: false,
				credential_kind: 'disabled',
				password_configured: false,
				config_path: path.join(os.homedir(), '.fusion-hub/state.json'),
				data_dir: path.join(os.homedir(), '.fusion-hub'),
				workspace_dir: store.state.workspace,
				transport_encryption: 'operator_managed',
			});
		}
		if (pathname === '/api/settings/sync') return sendJson(res, 200, { projects: [] });

		// Fallback for other /api/* reads so XpressClaw subpages never crash
		if (pathname.startsWith('/api/')) {
			return sendJson(res, 200, {});
		}

		return serveStaticFile(req, res, pathname);
	} catch (err) {
		if (err instanceof ReviewError || err instanceof ChatError || err instanceof ConversationLinkError || err instanceof CanvasError || err instanceof ProjectError || err instanceof AttachmentError) return sendJson(res, err.status, { error: err.message });
		console.error('[fusion-hub] HTTP error:', err);
		sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
	}
});

server.on('upgrade', (_req, socket) => {
	socket.on('error', () => {});
	socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
});

setUsagePolicyReader(() => store.state.routingPreferences);

function flushStateOnExit(signal) {
	try { store.saveNow(); } catch {}
	process.exit(signal === 'SIGINT' ? 130 : 143);
}
process.once('SIGINT', () => flushStateOnExit('SIGINT'));
process.once('SIGTERM', () => flushStateOnExit('SIGTERM'));

server.listen(PORT, HOST, () => {
	try { initializeConversationLinks(); }
	catch (error) { console.warn('[fusion-hub] 未能初始化对话关联配置:', error.message); }
	console.log(`[fusion-hub] 主控制面板与协同引擎已启动: http://${HOST}:${PORT}`);
	console.log(`[fusion-hub] 工作区目录: ${store.state.workspace}`);
	try {
		if (MODEL_CATALOG_ENABLED) {
			const cat = generateFusionModelCatalog(store.state.orchestrator.upstreamModel);
			if (cat.upstreamModel !== store.state.orchestrator.upstreamModel) setPrimaryModel(cat.upstreamModel);
			console.log(`[fusion-hub] 已生成 Codex 伪装模型目录 (${cat.virtualSlug} → ${cat.upstreamModel}, 共 ${cat.totalModels} 个模型): ${cat.path}`);
			watchCodexModelsCache(
				() => store.state.orchestrator.upstreamModel,
				() => store.broadcastFusionEvent('orchestrator_updated', store.state.orchestrator),
			);
		}
	} catch (err) {
		console.warn('[fusion-hub] 生成 Codex 伪装模型目录失败:', err instanceof Error ? err.message : String(err));
	}
	// Warm up CPU sampler
	getSystemResources(store.state.workspace).catch(() => {});
	try {
		const moved = backfillAntigravityDesktopProjects(store.state);
		if (moved > 0) console.log(`[fusion-hub] 已将 ${moved} 条历史 Antigravity 会话从 CLI Project 归回真实项目`);
	} catch {}
	startCodexMirror();
	startProjectMirror();
	startProviderMirrors();
	startScheduler();
});
