import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const protocolError = (message, status = 502) => Object.assign(new Error(message), { status });

export class AcpConnection {
	constructor(executable, args, cwd, onUpdate, onClose, env = process.env) {
		this.requests = new Map();
		this.permissions = new Map();
		this.nextId = 0;
		this.closed = false;
		this.onUpdate = onUpdate;
		this.onClose = onClose;
		this.child = spawn(executable, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], shell: false });
		const stop = () => this.close('运行器连接已关闭。');
		this.child.once('error', stop);
		this.child.stdin.on('error', stop);
		this.child.stdout.on('error', stop);
		this.child.once('exit', stop);
		this.reader = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
		this.reader.on('error', stop);
		this.reader.on('line', (line) => {
			if (!line.trim()) return;
			try {
				this.receive(JSON.parse(line));
			} catch {
				this.close('适配器未返回有效的 ACP 消息。');
			}
		});
	}

	write(message) {
		if (this.closed) throw protocolError('运行器已断开。', 409);
		this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
	}

	request(method, params, timeoutMs = 45000) {
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => this.close('运行器响应超时，请检查登录或网络后重连。'), timeoutMs);
			timer.unref();
			this.requests.set(id, { resolve, reject, timer });
			try { this.write({ id, method, params }); }
			catch (error) { this.requests.delete(id); clearTimeout(timer); reject(error); }
		});
	}

	receive(data) {
		if (this.closed || data.jsonrpc !== '2.0') return;
		if (!data.method) {
			const request = this.requests.get(data.id);
			if (!request) return;
			clearTimeout(request.timer);
			this.requests.delete(data.id);
			if (data.error) {
				const hint = data.error.code === -32000 ? '请先在运行器中登录。' : '';
				request.reject(protocolError(hint + String(data.error.message || 'ACP 请求失败').slice(0, 500)));
			} else request.resolve(data.result || {});
			return;
		}
		if (data.id == null) {
			if (data.method === 'session/update') this.onUpdate(data.params);
			return;
		}
		if (data.method === 'session/request_permission' && this.sessionId && data.params?.sessionId === this.sessionId && this.promptActive) {
			const key = randomUUID();
			this.permissions.set(key, {
				rpcId: data.id, title: String(data.params.toolCall?.title || '工具请求').slice(0, 350),
				options: (data.params.options || []).filter((o) => typeof o.optionId === 'string')
					.map((o) => ({ id: o.optionId, kind: o.kind, name: String(o.name || o.optionId).slice(0, 180) })),
			});
			this.onPermission?.(key);
		} else if (data.method === 'session/request_permission') {
			this.write({ id: data.id, result: { outcome: { outcome: 'cancelled' } } });
		} else {
			this.write({ id: data.id, error: { code: -32601, message: 'Client capability unavailable' } });
		}
	}

	answer(key, choice) {
		const item = this.permissions.get(key);
		if (!item) throw protocolError('该操作请求已经结束。', 409);
		if (choice !== null && !item.options.some((option) => option.id === choice)) throw protocolError('无效的权限选项。', 400);
		const outcome = choice === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: choice };
		this.write({ id: item.rpcId, result: { outcome } });
		this.permissions.delete(key);
	}

	clearPermissions() {
		for (const key of this.permissions.keys()) this.answer(key, null);
	}

	close(reason = '运行器连接已关闭。') {
		if (this.closed) return;
		this.closed = true;
		this.reader.close();
		this.child.stdin.destroy();
		this.child.kill();
		const child = this.child;
		const killTimer = setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
		}, 2500);
		killTimer.unref();
		const error = protocolError(reason);
		for (const { timer, reject } of this.requests.values()) { clearTimeout(timer); reject(error); }
		this.requests.clear();
		this.permissions.clear();
		this.onClose();
	}
}
