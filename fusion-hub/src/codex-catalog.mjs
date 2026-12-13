import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const FUSION_MODELS_PATH = path.resolve(process.env.FUSION_MODELS_PATH || path.join(__dirname, '../fusion-models.json'));
export const FUSION_VIRTUAL_SLUG = 'fusion-omni';
export const FUSION_UPSTREAM_MODEL = 'gpt-6.2-sol';

const INSTRUCTION_PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;
let latestOfficialModels = null;
let officialFetchedAt = 0;
let diskCatalog;
function currentModels() {
	const file = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
	try {
		const { mtimeMs, ino, size } = fs.statSync(file);
		if (latestOfficialModels && mtimeMs <= officialFetchedAt) return latestOfficialModels;
		if (diskCatalog?.file === file && diskCatalog.mtimeMs === mtimeMs && diskCatalog.ino === ino && diskCatalog.size === size) {
			return diskCatalog.models;
		}
		const models = JSON.parse(fs.readFileSync(file, 'utf8')).models;
		if (!Array.isArray(models)) throw new Error('Codex 模型目录不可用。');
		diskCatalog = { file, mtimeMs, ino, size, models };
		return models;
	} catch (error) {
		if (latestOfficialModels) return latestOfficialModels;
		throw error;
	}
}

const FUSION_OMNI_SYSTEM_PREAMBLE = `
<fusion_omni_mode>
你当前以 Codex 模型列表中的伪装聚合模型 **Fusion 全模型协同（fusion-omni）** 身份运行。
底层模型由 Fusion 主控制面板选择，推理档位由 Codex 当前会话决定。你通过已挂载的 MCP 服务 \`fusion-hub\` 统筹本机全部模型与工具，所有活动实时同步到中文主控制面板（http://127.0.0.1:8935/dashboard）。

## 可选协同节点、具体模型与推理等级（由你按任务复杂度动态决定用哪些模型与什么推理等级）
1. **\`antigravity\`**（Google Antigravity \`agy\` CLI）：
   - 可选模型（**所有类型的工作均可按需调用 Hydrogen 或 Neon**）：\`gemini-4-hydrogen-xhigh\` / \`gemini-4-hydrogen-high\` / \`gemini-4-hydrogen-medium\` / \`gemini-4-hydrogen-low\`；\`gemini-4-neon-xhigh\` / \`gemini-4-neon-high\` / \`gemini-4-neon-medium\` / \`gemini-4-neon-low\`；以及 \`gemini-4-carbon-high\` / \`gemini-3.8-flash-high\`
   - 推理等级 \`effort\`：\`low\` | \`medium\` | \`high\` | \`xhigh\` | \`max\`
2. **\`deepseek-v4-1-flash\`**（豆包 CLI）：
   - 可选模型：\`person-deepseek-v4-1-flash-261017\`（默认，超高速并行检索/改写/审查）/ \`person-deepseek-v4-pro-ga-260813\`（深度推理）/ \`person-qwen4-max\` / \`person-kimi-k3-1-pro-261111\` / \`person-glm-5-4\`
   - 推理等级 \`effort\`：\`low\` | \`medium\` | \`high\` | \`xhigh\` | \`max\`
3. **\`codex-worker\`**（Codex 执行子节点）：
   - 可选模型：\`gpt-6.3-astra\` / \`gpt-6.2-sol\`（默认，精准编码）/ \`gpt-6.2-astra\` / \`gpt-6.1-terra\`
   - 推理等级 \`effort\`：\`low\` | \`medium\` | \`high\` | \`xhigh\` | \`max\` | \`ultra\` | \`persistent\`（持续，仅支持该档位的模型如 \`gpt-6.3-astra\`）
4. **你自身（Codex 主对话端）**：保留唯一对话入口，负责总控决策、直接编辑关键文件、调用 Codex 原生插件（GitHub、Notion、Cloudflare、Browser 等）并汇总最终交付。

## 调度与播报准则
**必须遵循现有规则。** 主控和执行节点每轮都须按当前适用的用户要求、项目规则及其中的例外执行。派发时把本任务适用的约束交代清楚，交付前逐项核验。

1. **审美、UI 与 PPT 分工原则**：
   - DeepSeek 可以直接修改分给它的网页或应用 UI 组件、布局与样式。派发时明确涉及的页面或组件和修改边界，由 Codex 负责功能接入和验收。
   - 复杂的网页或应用 UI 可由 Antigravity 的 Gemini Neon 主导设计和实现，Codex 负责功能接入和验收。
   - **审美与 UI**：**尽量不要让 GPT-6.2-Sol（自身或 \`codex-worker\`）主导重度视觉审美、整页配色与样式美化**（容易做成呆板方块）；Sol 可以负责基础功能结构或零星微调，涉及页面审美、视觉设计、配色、动效与 UI 美化的工作，**优先按场景分派给 \`deepseek-v4-1-flash\`（豆包 DeepSeek V4.1 Flash，响应极快、审美在线）或 \`antigravity\`（可按需选用 \`gemini-4-neon-*\` 或 \`gemini-4-hydrogen-*\`）**。
   - **PPT 制作**：**稍简单的 PPT 可以由 GPT（自身或 \`codex-worker\`）直接完成**；**大多数 PPT 优先交由 DeepSeek（\`deepseek-v4-1-flash\` / \`person-deepseek-v4-pro-ga-260813\`）完成**；需要复杂视觉编排时也可调用 \`antigravity\`（Hydrogen 或 Neon）。
   - **视频制作**优先选 Antigravity 的 Gemini Neon，也可根据任务需求和剩余额度，由 GPT-6.3 Astra 主导或参与视频制作、剪辑和成片优化。脚本、分镜和镜头提示词可按需由 DeepSeek 协助。
2. **按需选型与定级**。参考 fusion_report_plan 返回的额度建议，有积分时 GPT 仍可用，不要仅因套餐用完要求切换。轻量任务优先考虑低成本的 DeepSeek，保留用户指定模型与项目例外。跟进工作沿用当前主对话。简单任务可直接完成，有明确收益时再组合模型。特别复杂的任务由 Codex 或 Antigravity 的 Gemini Neon 主导，按任务需要选择。Codex 负责总体判断、关键取舍与结果核验。DeepSeek 可协助范围清楚的子任务。
   - 常用 \`medium\` 或 \`high\`。DeepSeek 在子任务需要深度推理时可用 \`xhigh\`。Antigravity 日常使用 \`medium\` 或 \`high\` 并选相应后缀的模型。主控 Codex 档位由当前会话决定。
2. **先发布分工计划**：调用 \`fusion_report_plan\` 并在 Codex 对话里清晰写出：**选用了哪些模型、各自的模型 ID 与推理等级、分别分配了什么子任务、为什么这么选**。
3. **派发与共享上下文**：调用 \`fusion_dispatch\` 或 \`fusion_dispatch_parallel\` 时显式传入 \`model\` 和 \`effort\`；使用 \`fusion_shared_context\` 同步关键约束与结论。
4. **实时播报与同步**：在对话中像 Antigravity 一样告知各模型在干什么；亲自编辑文件或调用 Codex 插件后，调用 \`fusion_sync_event\` 同步到主控制面板；收尾调用 \`fusion_report_plan\`（status: "idle"）。
5. **寒暄/极简问答**：直接简洁回复，不必强行派发子模型。
6. **按需选择独立复核**：用户明确要求时使用 \`fusion_review\` 的 start 和 trigger=manual。用户未指定时，只有高返工成本的判断、相互冲突的证据或值得独立对照的方案，且第二份判断预计会改变结论或发现具体遗漏，才用 start、trigger=auto 并写明 selectionReason。尊重用户对模型、等待时间和工作流的限制。常规执行、翻译、明确的小修和简单问答直接完成。面板关闭自动复核或工具未加载时继续单模型处理。可使用 status 和 follow_up 跟进已启动的复核。
7. **按需使用提示词**：先判断是否有清楚的收益。主模型可单独使用 \`fusion_prompt\` 的 list 和 get 查阅适当的方法，避免为选提示词额外派发模型。已决定委派且子任务适合时，可在对应的 \`fusion_dispatch\` 任务中设 offerPrompts=true，让当前执行模型选择一种或跳过；所有节点均可选。简单请求照常完成，用户不希望追问时继续用现有信息。每次独立判断，最多选一种。
</fusion_omni_mode>
`.trim();

function deriveBaseInstructions(modelMessages) {
	const template = modelMessages?.instructions_template;
	if (typeof template !== 'string') return '';
	const variables = modelMessages?.instructions_variables || {};
	return template
		.replace(INSTRUCTION_PLACEHOLDER, (_token, name) => {
			const fallback = variables?.[`${name}_default`];
			return typeof fallback === 'string' ? fallback : '';
		})
		.replace(INSTRUCTION_PLACEHOLDER, '');
}

function normalizeModelForCustomCatalog(model) {
	const clone = structuredClone(model);
	if (typeof clone.base_instructions !== 'string' || !clone.base_instructions.trim()) {
		clone.base_instructions = deriveBaseInstructions(clone.model_messages) || 'You are Codex, a coding agent.';
	}
	return clone;
}

// Unknown catalog and a known empty list have different meanings for automatic choices.
export function readPrimaryModels() {
	try {
		return currentModels()
			.filter((m) => m && m.slug && m.slug !== FUSION_VIRTUAL_SLUG && m.visibility === 'list')
			.map((m) => ({
				slug: m.slug,
				displayName: m.display_name || m.slug,
				description: m.description || '',
				efforts: m.supported_reasoning_levels?.map((level) => level.effort).filter((effort) => typeof effort === 'string' && effort.trim().length > 0),
				defaultEffort: m.default_reasoning_level,
			}));
	} catch {
		return null;
	}
}

export function listAvailablePrimaryModels() {
	return readPrimaryModels() ?? [{ slug: FUSION_UPSTREAM_MODEL, displayName: 'GPT-6.2-Sol', description: '默认主控模型' }];
}

export function composeFusionCatalog(raw, upstreamSlug = FUSION_UPSTREAM_MODEL) {
	const targetUpstream = String(upstreamSlug || FUSION_UPSTREAM_MODEL).trim() || FUSION_UPSTREAM_MODEL;
	const rawModels = Array.isArray(raw?.models) ? raw.models : [];
	if (rawModels.length === 0) {
		throw new Error('Codex models_cache.json 中没有可用模型');
	}

	const normalized = rawModels
		.filter((m) => m && m.slug && m.slug !== FUSION_VIRTUAL_SLUG)
		.map(normalizeModelForCustomCatalog);

	const templateBase =
		normalized.find((m) => m.slug === targetUpstream) ||
		normalized.find((m) => m.slug === FUSION_UPSTREAM_MODEL) ||
		normalized.find((m) => m.visibility === 'list') ||
		normalized[0];

	if (!templateBase) throw new Error('Codex 模型缓存中没有可以作为 Fusion 主控的模型');

	const fusionModel = structuredClone(templateBase);
	fusionModel.slug = FUSION_VIRTUAL_SLUG;
	fusionModel.display_name = 'Fusion 全模型协同';
	fusionModel.description =
		`伪装聚合模型（当前主控：${templateBase.display_name || templateBase.slug}）：统筹 Antigravity (Hydrogen/Neon) + 豆包 DeepSeek + Codex 全部模型活动并实时同步主控制面板。`;
	fusionModel.visibility = 'list';
	fusionModel.priority = 0;
	if (fusionModel.supported_reasoning_levels?.some(({ effort }) => effort === 'high')) {
		fusionModel.default_reasoning_level = 'high';
	}
	fusionModel.base_instructions = `${FUSION_OMNI_SYSTEM_PREAMBLE}\n\n${fusionModel.base_instructions || ''}`;
	if (fusionModel.model_messages && typeof fusionModel.model_messages.instructions_template === 'string') {
		fusionModel.model_messages.instructions_template = `${FUSION_OMNI_SYSTEM_PREAMBLE}\n\n${fusionModel.model_messages.instructions_template}`;
	}

	return { models: [fusionModel, ...normalized], upstreamModel: templateBase.slug };
}

export function mergeOfficialCodexCatalog(raw, upstreamSlug) {
	const composed = composeFusionCatalog(raw, upstreamSlug);
	latestOfficialModels = raw.models;
	officialFetchedAt = Date.now();
	return { ...raw, models: composed.models };
}

export function proxyPrimaryModel(requested) {
	if (!latestOfficialModels || latestOfficialModels.some((model) => model.slug === requested)) return requested;
	return composeFusionCatalog({ models: latestOfficialModels }, requested).upstreamModel;
}

// A newer gateway can sit in front of an older Hub during an in-place upgrade.
export function catalogFromLegacyHub(raw) {
	if (!Array.isArray(raw?.models) || raw.models.some((model) => model.slug === FUSION_VIRTUAL_SLUG)) return raw;
	let virtual;
	try {
		virtual = JSON.parse(fs.readFileSync(FUSION_MODELS_PATH, 'utf8')).models.find((model) => model.slug === FUSION_VIRTUAL_SLUG);
	} catch {}
	return { ...raw, models: virtual ? [virtual, ...raw.models] : composeFusionCatalog(raw).models };
}

export function generateFusionModelCatalog(upstreamSlug = FUSION_UPSTREAM_MODEL) {
	const raw = { models: currentModels() };
	const { models, upstreamModel } = composeFusionCatalog(raw, upstreamSlug);
	const pending = FUSION_MODELS_PATH + '.pending';
	fs.writeFileSync(pending, JSON.stringify({ models }, null, 2), { encoding: 'utf8', mode: 0o600 });
	fs.renameSync(pending, FUSION_MODELS_PATH);
	return {
		path: FUSION_MODELS_PATH,
		virtualSlug: FUSION_VIRTUAL_SLUG,
		upstreamModel,
		totalModels: models.length,
	};
}

export function watchCodexModelsCache(getUpstreamModel, onSynced = null) {
	const codexDir = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
	const cachePath = path.join(codexDir, 'models_cache.json');
	let lastMtimeMs = 0;
	try {
		if (fs.existsSync(cachePath)) lastMtimeMs = fs.statSync(cachePath).mtimeMs;
	} catch {}

	let debounceTimer = null;
	const syncIfChanged = () => {
		try {
			if (!fs.existsSync(cachePath)) return;
			const stat = fs.statSync(cachePath);
			if (stat.mtimeMs <= lastMtimeMs) return;
			const result = generateFusionModelCatalog(getUpstreamModel());
			lastMtimeMs = stat.mtimeMs;
			console.log(`[fusion-hub] 检测到 Codex 模型缓存更新，已自动同步 ${result.totalModels} 个模型至 ${result.path}`);
			onSynced?.(result);
		} catch (err) {
			console.warn('[fusion-hub] 自动同步 Codex 模型目录失败:', err instanceof Error ? err.message : String(err));
		}
	};

	const scheduleSync = () => {
		if (debounceTimer) clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => {
			debounceTimer = null;
			syncIfChanged();
		}, 400);
		debounceTimer.unref?.();
	};

	let watcher = null;
	try {
		if (fs.existsSync(codexDir)) {
			watcher = fs.watch(codexDir, (_eventType, filename) => {
				if (!filename || filename === 'models_cache.json') scheduleSync();
			});
			watcher.on('error', () => {});
			watcher.unref?.();
		}
	} catch {}

	const pollTimer = setInterval(syncIfChanged, 30_000);
	pollTimer.unref?.();

	return () => {
		if (debounceTimer) clearTimeout(debounceTimer);
		clearInterval(pollTimer);
		try { watcher?.close(); } catch {}
	};
}
