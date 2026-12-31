export interface MessageChoice {
	index: string;
	label: string;
	detail: string;
	recommended: boolean;
	raw: string;
}

const BRACKET_OPTION_RE = /^(?:[-*•]\s+)?\[(\d{1,2})\][\s.:：)\]-]*(.+)$/;
const NUMBERED_OPTION_RE = /^(\d{1,2})[.)、]\s+(.+)$/;
const RECOMMENDED_RE = /^(?:\(Recommended\)|\[Recommended\]|（推荐）|【推荐】|推荐[:：]?)\s*/i;

function splitLabelAndDetail(text: string): { label: string; detail: string; recommended: boolean } {
	let body = text.trim();
	let recommended = false;
	if (RECOMMENDED_RE.test(body)) {
		recommended = true;
		body = body.replace(RECOMMENDED_RE, '').trim();
	} else if (/\((?:Recommended|推荐)\)\s*$/i.test(body) || /（推荐）\s*$/.test(body)) {
		recommended = true;
		body = body.replace(/(?:\((?:Recommended|推荐)\)|（推荐）)\s*$/i, '').trim();
	}
	// Strip bold markdown around title
	const boldLead = /^\*\*(.+?)\*\*\s*(?:[—–:\-：]\s*)?(.*)$/.exec(body);
	if (boldLead) {
		return { label: boldLead[1].trim(), detail: boldLead[2].trim(), recommended };
	}
	// Split at parenthetical detail or dash separator when long
	const sepMatch = /^([^（(—–\-：:]{2,48}?)\s*(?:[—–：:]\s*|（([^）]+)）|\(([^)]+)\))$/.exec(body);
	if (sepMatch) {
		const detail = (sepMatch[2] || sepMatch[3] || '').trim();
		const label = sepMatch[1].trim();
		if (detail) return { label, detail, recommended };
	}
	const colonIdx = body.search(/\s*[—–]\s*|[：:]\s+/);
	if (colonIdx > 2 && colonIdx < 48) {
		return {
			label: body.slice(0, colonIdx).trim(),
			detail: body.slice(colonIdx).replace(/^\s*[—–：:]\s*/, '').trim(),
			recommended,
		};
	}
	return { label: body, detail: '', recommended };
}

/**
 * Extracts interactive multiple-choice options from an assistant reply
 * (e.g. Antigravity `ask_question` flattened bullets `- [1] ...`, `- [2] ...`
 * or clear question + numbered choice lists).
 */
export function extractMessageChoices(content: string): MessageChoice[] {
	if (!content || content.length > 6000) return [];
	const lines = content.split(/\r?\n/);

	// Pass 1: explicit bracketed options `- [1] ...` (always interactive choices!)
	const bracketChoices: MessageChoice[] = [];
	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		const m = BRACKET_OPTION_RE.exec(trimmed);
		if (m) {
			const idx = m[1];
			const expected = String(bracketChoices.length + 1);
			if (idx === expected) {
				const parsed = splitLabelAndDetail(m[2]);
				bracketChoices.push({ index: idx, ...parsed, raw: m[2].trim() });
			}
		} else if (bracketChoices.length > 0 && trimmed !== '') {
			// Stop if another non-empty block starts after the option block
			if (bracketChoices.length >= 2) break;
			bracketChoices.length = 0;
		}
	}
	if (bracketChoices.length >= 2 && bracketChoices.length <= 8) {
		return bracketChoices;
	}

	// Pass 2: numbered options `1. ...` ONLY when the message explicitly asks the user to choose
	const asksChoice = /(?:请选择|选哪|选一个|哪种方式|哪一种|希望用哪|要哪|直接回复编号|which option|choose one|pick one|prefer\?|would you like\?|which approach)/i.test(content);
	if (!asksChoice) return [];

	const numberedChoices: MessageChoice[] = [];
	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		const m = NUMBERED_OPTION_RE.exec(trimmed);
		if (m) {
			const idx = m[1];
			const expected = String(numberedChoices.length + 1);
			if (idx === expected) {
				const parsed = splitLabelAndDetail(m[2]);
				numberedChoices.push({ index: idx, ...parsed, raw: m[2].trim() });
			}
		} else if (numberedChoices.length > 0 && trimmed !== '') {
			if (numberedChoices.length >= 2) break;
			numberedChoices.length = 0;
		}
	}
	return numberedChoices.length >= 2 && numberedChoices.length <= 6 ? numberedChoices : [];
}
