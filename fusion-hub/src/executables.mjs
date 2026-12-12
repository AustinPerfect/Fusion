import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function executable(name, configured, fallback) {
	if (configured) return path.resolve(configured);
	const local = path.join(os.homedir(), '.local', 'bin');
	const locations = [fallback, ...((process.env.PATH || '').split(path.delimiter).filter(Boolean)
		.map((directory) => path.join(directory, name))),
		path.join(local, name), '/opt/homebrew/bin/' + name, '/usr/local/bin/' + name];
	for (const candidate of locations) {
		try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; }
		catch {}
	}
	return fallback;
}

export const executables = {
	codex: executable('codex', process.env.FUSION_CODEX_BIN, '/usr/local/bin/codex'),
	agy: executable('agy', process.env.FUSION_AGY_BIN, path.join(os.homedir(), '.local/bin/agy')),
	doubao: executable('doubao', process.env.FUSION_DOUBAO_BIN, '/opt/homebrew/bin/doubao'),
};

const desktopCodex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
export const appServerCodex = process.env.FUSION_CODEX_BIN || !fs.existsSync(desktopCodex) ? executables.codex : desktopCodex;
