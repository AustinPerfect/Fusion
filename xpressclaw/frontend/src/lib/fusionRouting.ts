import type { UsageSnapshot } from './api';

type Model = { id: string; model: string; available: boolean };
type Routing = UsageSnapshot['routing'] | null;
const textTask = /^(?:(?:请|帮我|麻烦|给我|先|再|直接|简单|一下|把|将|这段话|这句话|这段(?!话)|下面|以下|文字|内容|文本|文案|的|\s)*)(?:翻译|译成|翻成|润色|优化措辞|校对|改写|精简|摘录|提取要点|总结|整理成|写一段|写一封|起个标题|写个标题|列出要点|概括|纠错|改错别字)|^(?:please\s+)?(?:translate|proofread|rewrite|summari[sz]e|paraphrase|shorten)\b/i;
const toolsOrCode = /代码|编译|部署|调试|执行|运行|命令|仓库|网页|插件|文件|截图|视频|脚本|测试|上传|发布|发送|联网|搜索|打开|下载|浏览器|终端|调研|架构|重构|接口|修复|排查|数据库|https?:\/\/|\x60\x60\x60|\b(code|git|deploy|debug|script|file|test|plugin|browser)\b/i;
const namedModel = /codex|gpt|gemini|antigravity|deepseek|neon|hydrogen|豆包|深度求索/i;

// Choose locally, before sending. No prompt is sent to a classifier or a second provider.
export function detectLead(models: Model[], current: string, text: string, hasImages: boolean, routing: Routing) {
	const gpt = models.find(m => m.available && m.id === 'codex-worker');
	const gemini = models.find(m => m.available && m.id === 'antigravity' && m.model.startsWith('gemini-'));
	const ds = models.find(m => m.available && m.id === 'deepseek-v4-1-flash' && /deepseek/i.test(m.model));
	const prompt = text.trim();
	const capable = (routing?.gpt === 'empty' ? undefined : gpt) ?? (routing?.gemini === 'empty' ? undefined : gemini);
	if (hasImages && current === 'deepseek-v4-1-flash') return capable;
	if (namedModel.test(prompt)) return undefined;
	if (ds && !hasImages && textTask.test(prompt) && !toolsOrCode.test(prompt)) return ds;
	if (current === 'deepseek-v4-1-flash' && toolsOrCode.test(prompt)) return capable;
	if (current === 'codex-worker' && routing?.gpt === 'empty') {
		if (routing.prefer === 'antigravity' && gemini) return gemini;
		if (!hasImages && !toolsOrCode.test(prompt)) return ds;
	}
	if (current === 'antigravity' && gemini && routing?.gemini === 'empty') {
		if (routing.prefer === 'codex-worker' && gpt) return gpt;
		if (!hasImages && !toolsOrCode.test(prompt)) return ds;
	}
	return undefined;
}
