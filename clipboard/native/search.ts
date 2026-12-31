import { searchEntries } from '../worker/search';

declare function selectRows(sql: string, bindings: string[]): string;

Object.assign(globalThis, {
	search(input: string) {
		return JSON.stringify(searchEntries(JSON.parse(input), (sql, bindings) =>
			JSON.parse(selectRows(sql, bindings))));
	},
});
