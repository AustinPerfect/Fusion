// This applies only to real GPT models. The user-selected Fusion virtual model
// retains its own orchestration, and other providers have separate effort scales.
export function nativeReasoning(model, effort) {
	return typeof model === 'string' && /^gpt-/i.test(model) && (effort === 'ultra' || effort === 'persistent');
}

export function duplicateUltraWorker(origin, worker, model) {
	return origin?.effort === 'ultra' && nativeReasoning(origin.model, origin.effort)
		&& worker === 'codex-worker' && origin.model === model;
}
