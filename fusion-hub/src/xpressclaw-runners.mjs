// Native ACP command and reference version from XpressClaw’s pinned runner manifest.
export const manifestSource = "https://github.com/XpressAI/xpressclaw/blob/9f6f0cd302d03152d2a8174af5cf31b949b7b082/harnesses/runner-versions.json";
export const runners = [
	{ id: "codex", name: "Codex", version: "2.10.0", command: ["codex-acp"] },
	{ id: "claude", name: "Claude Code", version: "0.110.0", command: ["claude-agent-acp"] },
	{ id: "antigravity", name: "Antigravity", version: "1.5.16", command: ["agy", "acp", "--process-per-session"] },
	{ id: "deepseek-harness", name: "DeepSeek Harness", version: "0.4.24", command: ["dsh-acp"] },
	{ id: "github-copilot", name: "GitHub Copilot", version: "1.0.114", command: ["copilot", "--acp"] },
	{ id: "junie", name: "JetBrains Junie", version: "4171.4.0", command: ["junie", "--acp=true"] },
	{ id: "kimi", name: "Kimi CLI", version: "1.52.0", command: ["kimi", "acp"] },
	{ id: "opencode", name: "OpenCode", version: "2.4.1", command: ["opencode", "acp"] },
	{ id: "jouzu", name: "Jouzu", version: "0.2.6", command: ["jouzu", "acp"] },
	{ id: "pi", name: "Pi", version: "0.0.35", command: ["pi-acp"] },
	{ id: "qwen", name: "Qwen Code", version: "0.24.3", command: ["qwen", "--acp", "--experimental-skills"] },
	{ id: "cline", name: "Cline", version: "3.0.75", command: ["cline", "--acp"] },
	{ id: "cursor", name: "Cursor Agent", version: "2026.11.22", command: ["cursor-agent", "acp"] },
	{ id: "glm", name: "GLM Agent", version: "1.17.1", command: ["glm-acp-agent"] },
	{ id: "grok", name: "Grok Build", version: "1.0.93", command: ["grok", "agent", "stdio"] },
	{ id: "kilo", name: "Kilo Code", version: "7.8.32", command: ["kilo", "acp"] },
	{ id: "mistral-vibe", name: "Mistral Vibe", version: "3.1.4", command: ["vibe-acp"] },
];
