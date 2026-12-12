import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeRoom, proxyRunConfig, recoveredReports, reportMetadata, safeResumeConflict } from '../src/conversation-work.mjs';
import { fromCodexRollout } from '../src/history-sources.mjs';

const id = 'dlg_l8u10_ae0f17';
const room = { id: 'history-a', imported: { source: 'codex', nativeThreadId: 'original' } };
const job = { id, status: 'completed', workerId: 'antigravity', model: 'gemini-4-neon-high', output: '窄屏正常',
	activities: [{ id: 'read', categories: ['file_read'], paths: ['styles.css'] }] };
const state = { conversations: [room], chatRooms: { [room.id]: { sessions: { 'codex-worker': 'resumed' } } },
	delegations: [job], conversationMessages: {} };

test('both original and resumed IDs map to their owner, an empty or unrelated ID never does', () => {
	for (const thread of ['original','resumed']) assert.equal(nativeRoom(state, thread), room);
	for (const thread of ['',null,'other']) assert.equal(nativeRoom(state, thread), undefined);
});

test('a recovered report requires one verified owner and must never duplicate a scoped message', () => {
	const config = { enabled: true, work: { [id]: [room.id] } };
	const recover = (s, opts = {}) => recoveredReports(s, new Set([room.id]), { ...config, ...opts });
	assert.equal(recover(state)[0].metadata.model, job.model);
	assert.deepEqual(recover(state)[0].metadata.recordedRun.activities, job.activities);
	for (const owners of [[],['other'],[room.id,'other']]) assert.deepEqual(recover(state,{work:{[id]:owners}}), []);
	assert.deepEqual(recover(state,{enabled:false}),[]);
	for (const change of [{conversationId:'other'}, {isolatedReview:true}, {status:'running'}]) {
		assert.deepEqual(recover({...state,delegations:[{...job,...change}]}),[]);
	}
	assert.deepEqual(recover({...state,conversationMessages:{[room.id]:[{linked_task_id:id,message_type:'response'}]}}),[]);
});

test('worker metadata survives rolling execution history and preserves both parent and turn', () => {
	const meta = reportMetadata({...job, parentDelegationId:'parent',conversationTurnId:'turn',nativeTurnId:'native',changedFiles:['a.ts']});
	assert.deepEqual([meta.parentDelegationId,meta.turnId,meta.nativeTurnId],['parent','turn','native']);
	assert.deepEqual(meta.recordedRun.files,['a.ts']);
	assert.equal(meta.recordedRun.delegationId,id);
});

test('retry only on an explicit writer conflict before any execution', () => {
	const error = 'thread-store conflict: thread 01234567-89ab-cdef-0123-456789abc012 already has an active writer';
	assert(safeResumeConflict({},error));
	for (const active of [{nativeSessionId:'opened'},{output:'done'},{activities:[{}]},{proxyActivities:[{}]},{toolCalls:1}]) {
		assert(!safeResumeConflict(active,error));
	}
	assert(!safeResumeConflict({},'network failed'));
});

const receipt = '已在后台派发任务给 **Gemini**（ID: `' + id + '`），实时进度可在主控制面板查看。';
async function history({ tool='dispatch', outputId='c1', inherited=false, text=receipt }={}) {
	const messages = [
		{type:'session_meta',payload:{session_id:inherited?'parent':'current'}},
		{type:'event_msg',payload:{type:'task_started',turn_id:'turn-1'}},
		{type:'turn_context',payload:{model:'gpt-6.3-astra'}},
		...[{type:'message',role:'user',content:[{type:'input_text',text:receipt}]},
			{type:'custom_tool_call',name:'exec',call_id:'c1',input:'await tools.mcp__fusion_hub__fusion_'+tool+'({})'},
			{type:'custom_tool_call_output',call_id:outputId,output:[{type:'input_text',text:JSON.stringify([{type:'text',text}])}]},
			{type:'message',role:'assistant',content:[{type:'output_text',text:'完成'}]},
		].map(payload=>({type:'response_item',payload})),
	];
	const result = await fromCodexRollout(messages.map(row=>JSON.stringify(row)),'current');
	return result.at(-1);
}

test('code-mode dispatch pairs by call ID, retains the true model and native turn', async () => {
	const row = await history();
	assert.equal(row.model,'gpt-6.3-astra');
	assert.equal(row.nativeTurnId,'turn-1');
	assert.deepEqual(row.trace.originWorkIds,[id]);
});

test('status, arbitrary text, unmatched calls and inherited dispatches cannot claim work', async () => {
	for (const options of [{tool:'status'}, {text:id}, {outputId:'other'}, {inherited:true}]) {
		assert.deepEqual((await history(options)).trace?.originWorkIds ?? [], []);
	}
});

test('a clean Codex home never gets a partial provider or an unrelated trace header', () => {
	const url = 'base_url = "http://127.0.0.1:8937/codex-proxy/v1"';
	const header = '[model_providers.fusion]';
	for (const config of ['', url, header, '# ' + header + '\n' + url, '[model_providers.other]\n' + url,
		header + '\n[other]\n' + url, header + '\n' + url.replace('127.0.0.1', 'example.org')]) {
		assert.deepEqual(proxyRunConfig(id, config), []);
	}
	for (const port of [8935, 8937]) {
		const config = header + '\nname = "Fusion"\n' + url.replace('8937', port) + '\n[next]';
		assert.deepEqual(proxyRunConfig(id, config), ['-c', 'model_providers.fusion.http_headers.x-fusion-run=' + JSON.stringify(id)]);
	}
});

test('resumed desktop timeline is read-only, scoped and never shows the shared Fusion prompt', async () => {
	const { desktopMessages, continuationOwner } = await import('../src/conversation-work.mjs');
	assert.equal(continuationOwner(state, 'resumed'), room.id);
	assert.equal(continuationOwner(state, 'original'), undefined);
	assert.equal(continuationOwner({ ...state, conversations: [room, { id: 'chat-other', codexThreadId: 'resumed' }] }, 'resumed'), undefined);
	const at = '2026-12-12T11:00:00.000Z';
	const existing = [{ id: 1, content: '原问题', sender_type: 'user', created_at: at, metadata: {turnId:'t1'} }];
	const rows = [
		{role:'user',text:'你是当前 Fusion 对话的主控，历史记录',at}, {role:'assistant',text:'已存回答',at},
		{role:'user',text:'原问题',at}, {role:'assistant',text:'同一轮',at},
		{role:'user',text:'继续',at}, {role:'assistant',text:'新回复',at,model:'gpt-6.3-astra',trace:{count:1}},
	];
	const result = desktopMessages('resumed', rows, existing);
	assert.deepEqual(result.map(r=>r.content),['继续','新回复']);
	assert.equal(result[1].metadata.model, 'gpt-6.3-astra');
	assert.equal(result[1].metadata.codexTrace.count,1);
	assert.equal(existing.length,1);
	assert.notEqual(result[0].conversation_id,room.id);
});

test('only a complete image manifest is hidden in the imported message view', async () => {
	const { visibleConversationMessage } = await import('../src/conversation-content.mjs');
	const content = '# Files mentioned by the user:\n\n## codex-clipboard-abc.png: /tmp/codex-clipboard-abc.png\nImage attachment: true\n\n## My request:\n看看图片\n<image name=[Image #1] path="/tmp/codex-clipboard-abc.png">\n</image>';
	const msg = {sender_type:'user',content,metadata:{imported:true,images:[{url:'/local/image', name:'图片.png'}]}};
	assert.equal(visibleConversationMessage(msg).content, '看看图片');
	assert.equal(msg.content,content);
	assert.equal(visibleConversationMessage({...msg,metadata:{imported:true}}).content,content);
	const mixed = content.replace('## My request:', '## notes.txt: /tmp/notes.txt\n## My request:');
	assert.equal(visibleConversationMessage({...msg,content:mixed}).content,mixed);
});

test('a continuation only projects its own messages, not the parent transcript', async () => {
	const lines = ['parent','resumed'].flatMap(name=>[
		{ type:'session_meta',payload:{id:name} },
		{ type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:name}]} },
	]).map(row=>JSON.stringify(row));
	assert.deepEqual((await fromCodexRollout(lines,'resumed',true)).map(r=>r.text),['resumed']);
});
