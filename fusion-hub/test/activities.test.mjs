import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { describeActivity } from '../src/activities.mjs';

const invocation = 'tools.exec_command({cmd:';

test('an incomplete escaped command does not stall activity parsing', () => {
	const code = invocation + '"' + '\\'.repeat(72) + 'still-open';
	const moduleUrl = new URL('../src/activities.mjs', import.meta.url).href;
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
		import assert from 'node:assert/strict';
		import { describeActivity } from ${JSON.stringify(moduleUrl)};
		const activity = describeActivity({ name: 'exec', args: { code: ${JSON.stringify(code)} } });
		assert.deepEqual(activity.commands, []);
	`], { encoding: 'utf8', timeout: 3000 });
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr);
});

test('completed escaped commands keep their contents', () => {
	const command = 'printf "hello"';
	const code = invocation + JSON.stringify(command) + '})';
	assert.deepEqual(describeActivity({ name: 'exec', args: { code } }).commands, [JSON.stringify(command).slice(1, -1)]);
});
