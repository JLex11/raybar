import { detectLanguage, highlightCode } from '../worker/highlight';

Object.assign(globalThis, {
	highlight(op: string, input: string) {
		const { code, language, light } = JSON.parse(input);
		return JSON.stringify(op === 'hljs.detect'
			? { language: detectLanguage(code) }
			: highlightCode(code, language, light));
	},
});
