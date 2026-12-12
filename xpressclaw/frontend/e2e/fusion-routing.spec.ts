import { test, expect } from '@playwright/test';
import { detectLead } from '../src/lib/fusionRouting';

const gpt = { id: 'codex-worker', available: true, model: 'gpt' };
const gemini = { id: 'antigravity', available: true, model: 'gemini-4-neon-high' };
const ds = { id: 'deepseek-v4-1-flash', available: true, model: 'person-deepseek-v4-1-flash' };
const models = [gpt, gemini, ds];
const credits = { gpt: 'credits', gpt_allowance: 'empty', gemini: 'ok', prefer: null, may_spend_credits: true, advice: '' } as const;

test('usable credits preserve GPT for normal work and allow low-cost text routing', () => {
	for (const text of ['', '运行测试', '润色这个文件', '整理成表格并上传', '请总结 GPT 的进展']) {
		expect(detectLead(models, gpt.id, text, false, credits)).toBeUndefined();
	}
	for (const text of ['帮我把这段话翻译成英文', '请总结下面的内容', 'Please rewrite this sentence']) {
		expect(detectLead(models, gpt.id, text, false, credits)).toEqual(ds);
		expect(detectLead([gpt, gemini], gpt.id, text, false, credits)).toBeUndefined();
	}
});

test('images never auto-route to a text-only worker', () => {
	expect(detectLead(models, gpt.id, '翻译', true, credits)).toBeUndefined();
	expect(detectLead(models, ds.id, '翻译', true, credits)).toEqual(gpt);
	expect(detectLead(models, ds.id, '检查代码', false, credits)).toEqual(gpt);
});

test('only confirmed depletion causes a quota-driven switch', () => {
	expect(detectLead(models, gpt.id, '执行测试', false, null)).toBeUndefined();
	expect(detectLead(models, gpt.id, '执行测试', false, { ...credits, gpt: 'empty', prefer: 'antigravity', may_spend_credits: false })).toEqual(gemini);
	expect(detectLead(models, gpt.id, '执行测试', false, { ...credits, gpt: 'unknown' })).toBeUndefined();
});
