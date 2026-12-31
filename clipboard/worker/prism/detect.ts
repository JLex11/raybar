// SPDX-License-Identifier: GPL-3.0-or-later

import { fastCandidate } from './fast.js';

type Rule = [string, [RegExp, number][]];

// Specific constructs carry more weight than syntax shared by several languages.
const rules: Rule[] = [
	[
		'bash',
		[
			[/^[ \t]*(?:(?:if|elif|while)\s+\[|(?:for|while)\s+.+;\s*do\b)/m, 8],
			[/^[ \t]*(?:(?:tar|grep|sed|awk)\s+-\S+|chmod\s+[ugoa]*[+-][rwx]+|docker\s+(?:compose|run|build|exec|pull)\s+\S+)/m, 6],
			[/^#!.*\b(?:ba|z|da)?sh\b/m, 7],
			[
				/^\s*(?:sudo\s+(?:-\S+\s+)*[\w./-]+\b|(?:apt|apt-get|dnf)\s+(?:update|upgrade|install|remove|autoremove|search|list)\b|git\s+(?:clone|status|diff|checkout|switch|add|commit|log|fetch|pull|push)\b|(?:npm|pnpm|yarn)\s+(?:install|add|run|test|build|exec)\b|(?:curl|wget)\s+(?:-\S+|https?:\/\/)|(?:ls|find|mkdir|rm|chmod|chown)\s+(?:-\S+|[.~/])|cd\s+[.~/]|(?:echo|printf)\s+['"]|export\s+\w+=|set\s+-[euxo]+\b)/m,
				6,
			],
			[/\b(?:fi|esac|done)\s*$/m, 3],
			[/\$\{\w+[^}]*\}/, 2],
		],
	],
	[
		'c',
		[
			[/\b(?:typedef\s+(?:struct|enum|union)|(?:malloc|calloc|realloc)\s*\(|static\s+(?:int|void|char)\s+\w+\s*\()/, 5],
			[/^\s*#include\s*<[^>]+\.h>/m, 5],
			[/\b(?:malloc|printf|sizeof)\s*\(/, 2],
			[/\b(?:struct|typedef)\s+\w+/, 2],
		],
	],
	[
		'cpp',
		[
			[/^\s*#include\s*<(?:iostream|vector|string|memory|algorithm)>/m, 7],
			[/\b(?:std::|namespace\s+\w+|template\s*<)/, 6],
			[/\b(?:class|struct)\s+\w+\s*(?:final\s*)?\{/, 2],
		],
	],
	[
		'csharp',
		[
			[/\b(?:public|internal|private)\s+(?:sealed\s+)?record\s+\w+/, 7],
			[/\bvar\s+\w+\s*=\s*new\s+\w+<[^>\n]+>\s*[{(]/, 7],
			[/^\s*using\s+System(?:\.\w+)*\s*;/m, 7],
			[
				/\b(?:namespace\s+\w+|(?:public|private)\s+(?:async\s+)?(?:class|void|Task|int|string)\b)/,
				3,
			],
			[/\b(?:Console\.WriteLine|var\s+\w+\s*=\s*new)\b/, 3],
		],
	],
	[
		'css',
		[
			[/^@(?:keyframes|font-face|supports)\b[^{]*\{/m, 7],
			[/(?:^|\}|@media\b[^{}]*\{)\s*(?:[.#:][\w-]+|html|body|main|button|div|span|input|a|section|header|footer)(?:[ \t]*[>+~][ \t]*[.#]?[\w-]+|:{1,2}[\w-]+)?\s*\{\s*[\w-]+\s*:/m, 6],
			[/\b(?:color|margin|padding|display|background(?:-color)?)\s*:\s*[^;{}]+[;}]/, 2],
		],
	],
	[
		'diff',
		[
			[/^diff --git\s/m, 8],
			[/^---\s+.+\n\+\+\+\s+/m, 7],
			[/^@@\s+-\d+(?:,\d+)?\s+\+\d+/m, 6],
		],
	],
	[
		'go',
		[
			[/\bfmt\.(?:Print(?:f|ln)?|Errorf|Sprintf)\(/, 6],
			[/\btype\s+\w+\s+(?:struct|interface)\s*\{/, 7],
			[/^\s*package\s+\w+\s*$/m, 4],
			[/\bfunc\s+(?:\([^\n)]*\)\s*)?\w+\s*\(/, 7],
			[/\b(?:go|defer)\s+\w+\s*\(|:=|\b(?:chan|goroutine)\b/, 3],
		],
	],
	[
		'graphql',
		[
			[/\bfragment\s+\w+\s+on\s+\w+\s*\{/, 7],
			[/^\s*(?:query|mutation|subscription)\s+\w*\s*(?:\([^)]*\)\s*)?\{/m, 7],
			[/^\s*(?:type|input|enum)\s+\w+\s*\{[^}]*\b\w+\s*:\s*[\w!\[\]]+/m, 5],
		],
	],
	[
		'xml',
		[
			[/^<!--[\s\S]*?-->\s*<[a-z][\w:-]*\b/i, 7],
			[
				/^\s*(?:<!doctype\s+html\b|<\?xml\b|<([a-z][\w:-]*)\b[^>]*>[\s\S]*<\/\1\s*>|<[a-z][\w:-]*\b[^>]*\/>)/i,
				7,
			],
			[/^\s*<\/?[a-z][\w:-]*(?:\s+[^<>]*)?>/im, 3],
		],
	],
	[
		'java',
		[
			[/\b(?:private\s+final\s+\w+|public\s+static\s+(?:int|String|boolean|void)\s+\w+\s*\()/, 6],
			[/\bpublic\s+(?:static\s+void\s+main\s*\(|class\s+\w+)/, 7],
			[/^\s*import\s+java\.[\w.*]+\s*;/m, 7],
			[/\bSystem\.out\.println\s*\(/, 6],
		],
	],
	[
		'javascript',
		[
			[/\b(?:document\.addEventListener|Promise\.(?:all|resolve|reject|race|allSettled))\s*\(|\bthis\.#\w+/, 6],
			[/\b(?:const|let|var)\s+(?:[\w$]+|\{[^}]+\}|\[[^\]]+\])\s*=/, 5],
			[/\b(?:async\s+)?function\s*[\w$]*\s*\(|\bconsole\.(?:log|warn|error)\s*\(/, 6],
			[/^\s*import\s+[^\n]*['"][^'"\n]+['"]\s*;?\s*$/m, 6],
			[/=>/, 2],
		],
	],
	[
		'kotlin',
		[
			[/\bval\s+\w+\s*=\s*\w+\.\w+\s*\{/, 6],
			[/\bfun\s+\w+\s*\([^)]*\)\s*(?::\s*\w+)?\s*(?:\{|=)/, 7],
			[/\b(?:data\s+class|sealed\s+class|val\s+\w+\s*:)/, 5],
		],
	],
	[
		'less',
		[
			[/@[\w-]+\s*:\s*[^;\n]+;/, 9],
			[/\.[\w-]+\([^)]*\)\s*\{/, 3],
		],
	],
	[
		'lua',
		[
			[/\b(?:for\s+\w+\s*=\s*.+\s+do\b|if\s+.+\s+then\s*$|local\s+\w+\s*=\s*\{)/m, 5],
			[/\blocal\s+function\s+\w+\s*\(/, 7],
			[/^\s*(?:local\s+\w+\s*=|function\s+\w+\([^)]*\))/m, 3],
			[/^\s*end\s*$/m, 2],
		],
	],
	[
		'makefile',
		[
			[/^\s*\.PHONY\s*:/m, 7],
			[/^[\w./%-]+\s*:\s*[^\n]*\n\t\S/m, 7],
			[/^\w+\s*[:?+]?=\s*.*\$\(/m, 4],
		],
	],
	[
		'markdown',
		[
			[/^(?:[-*]\s+\S|>\s+\S|-{3,}$)/m, 2],
			[/\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60/, 3],
			[/^#{1,6}[ \t]+\S/m, 3],
			[/^\s*(?:[-*+]\s+\[[ xX]\]|```[\w+-]*\s*$)/m, 5],
			[/\[[^\]\n]+\]\([^)\n]+\)/, 3],
		],
	],
	[
		'objectivec',
		[
			[/\B@(?:interface|implementation|protocol)\s+\w+/, 8],
			[/^\s*#import\s*[<"]/m, 6],
			[/\bNS(?:String|Array|Object|Dictionary)\s*\*/, 5],
		],
	],
	[
		'perl',
		[
			[/^#!.*\bperl\b/m, 8],
			[/\buse\s+(?:strict|warnings)\s*;/, 7],
			[/\bmy\s+[$@%]\w+\s*=/, 6],
			[/\bsub\s+\w+\s*\{/, 3],
		],
	],
	[
		'php',
		[
			[/<\?php\b/i, 8],
			[/\b(?:namespace|use)\s+[\w\\]+\s*;[\s\S]*\$\w+/, 5],
			[/\$\w+\s*->\s*\w+/, 3],
		],
	],
	['php-template', [[/^<[a-z][^>]*>[\s\S]*<\?(?:php|=)/i, 12]]],
	[
		'python',
		[
			[/^[ \t]*(?:except\s+[\w.]+(?:\s+as\s+\w+)?|with\s+.+\s+as\s+\w+|for\s+[\w, ]+\s+in\s+.+|if\s+__name__\s*==\s*['"]__main__['"]):[ \t]*$/m, 7],
			[/\[[^\]\n]+[ \t]for\s+\w+\s+in\s+[^\]\n]+\]/, 6],
			[
				/^\s*(?:(?:async\s+)?def\s+\w+\([^)]*\)\s*(?:->[^:\n]+)?\s*:|class\s+\w+(?:\([^)]*\))?\s*:|from\s+[\w.]+\s+import\s+[\w*])/m,
				7,
			],
			[/^\s*(?:import\s+\w+|if\s+__name__\s*==)/m, 3],
			[/\b(?:self\.|print\s*\(|None\b)/, 2],
		],
	],
	['python-repl', [[/^\s*>>>\s+\S/m, 8]]],
	[
		'r',
		[
			[/\b(?:na\.rm\s*=\s*(?:TRUE|FALSE)|for\s*\(\w+\s+in\s+\d+:\d+\))/, 6],
			[/(?:^|\n)\s*[\w.]+\s*<-\s*(?:function\s*\(|[^\n]+)/, 6],
			[/\b(?:library|data\.frame|ggplot)\s*\(/, 4],
		],
	],
	[
		'ruby',
		[
			[/\b(?:do\s*\|[\w, ]+\||class\s+\w+\s*<\s*\w+|\w+\s*\{\s*\|\w+\|)/, 6],
			[/^#!.*\bruby\b/m, 8],
			[/^\s*(?:require\s+['"]|def\s+\w+[!?=]?(?:\([^)]*\))?\s*$)[\s\S]*\bend\b/m, 6],
			[/\b(?:puts|attr_accessor)\s+/, 3],
		],
	],
	[
		'rust',
		[
			[/\bpub\s+(?:struct|enum|trait|mod)\s+\w+|#\[(?:derive|cfg|allow)\(/, 8],
			[/\blet\s+\w+\s*=\s*(?:std|crate|super)::/, 8],
			[/\b(?:pub\s+)?(?:async\s+)?fn\s+\w+(?:<[^>\n]+>)?\s*\(/, 7],
			[/\b(?:impl\s+\w+|(?:use|match)\s+(?:std|crate|super)::|let\s+mut\s+\w+|let\s+\w+:\s*(?:Vec|Option|Result)<)/, 8],
			[/\b(?:println!|vec!|Some\(|None\b)/, 3],
		],
	],
	[
		'scss',
		[
			[/\$[\w-]+\s*:\s*[^;\n]+;/, 9],
			[/@(?:mixin|include|extend)\s+[\w-]+/, 6],
			[/&:[\w-]+\s*\{/, 3],
		],
	],
	[
		'sql',
		[
			[/^(?:WITH\s+\w+\s+AS\s*\(\s*SELECT\b|CREATE\s+(?:UNIQUE\s+)?INDEX\b|DROP\s+(?:INDEX|TABLE|VIEW)\s+\w+)/i, 7],
			[/^SELECT\b[^;]*\b(?:COUNT|SUM|MAX|MIN|AVG)\s*\([^)]*\)[^;]*\bFROM\s+\w+/i, 7],
			[
				/^\s*(?:SELECT\s+(?:\*|[\w."`]+(?:\s*,\s*[\w."`]+)*)\s+FROM\s+[\w."`]+|(?:INSERT\s+INTO|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\s+[\w."`]+|UPDATE\s+[\w."`]+\s+SET\s+\w+\s*=)/im,
				4,
			],
			[/\b(?:WHERE|JOIN|GROUP BY|ORDER BY)\b/i, 2],
		],
	],
	[
		'swift',
		[
			[/\b(?:guard\s+let\b|func\s+\w+\s*\([^)]*\)\s*->|import\s+(?:SwiftUI|UIKit|Foundation)\b)/, 8],
			[/\b(?:struct|class)\s+\w+\s*:\s*(?:View|ObservableObject)\b/, 6],
			[/\b(?:let|var)\s+\w+\s*:\s*(?:String|Int|Bool)\b/, 3],
		],
	],
	[
		'ini',
		[
			[/^\s*\[[\w.\s-]+\]\s*\n\s*[\w.-]+\s*=/m, 7],
			[/^\s*[\w.-]+\s*=\s*(?:"[^"]*"|\d+|true|false)\s*$/m, 2],
		],
	],
	[
		'typescript',
		[
			[/\bfunction\s+\w+\s*\(\s*\w+\s*:\s*\w+|\.\w+<[A-Z]\w*>\s*\(/, 8],
			[/\b(?:function\s+\w+<[^>\n]+>\s*\(|(?:private|protected|public)\s+\w+\??:\s*[\w$]+|enum\s+\w+\s*\{\s*\w+\s*=\s*['"])/, 8],
			[/\b(?:const|let|var)\s+\w+\s*:\s*\{[^}]*\}\s*=/, 8],
			[/\(\s*\w+\s*:\s*[\w<>\[\]|]+[^)\n]*\)\s*(?::\s*[\w<>\[\]|]+\s*)?=>/, 9],
			[/\b(?:export\s+)?(?:interface\s+\w+[^\n]*\{|type\s+\w+(?:<[^>]+>)?\s*=)/, 7],
			[/\b(?:const|let|var)\s+\w+\s*:\s*(?:readonly\s+)?[\w<>{}\[\]|]+\s*=/, 6],
			[/\b(?:as\s+const|implements\s+\w+|readonly\s+\w+\s*:)/, 4],
		],
	],
	[
		'vbnet',
		[
			[/^\s*Imports\s+System(?:\.\w+)*\s*$/im, 6],
			[/\b(?:End\s+(?:Sub|Function|Class|Module)|Dim\s+\w+\s+As\s+\w+)\b/i, 5],
		],
	],
	[
		'wasm',
		[
			[/\(module\s+\((?:func|memory|import|export)\b/, 8],
			[/\((?:func|export)\s+\$[\w.-]+/, 5],
			[/\b(?:i32|i64|f32|f64)\.(?:const|add|load|store)\b/, 4],
		],
	],
	[
		'yaml',
		[
			[/^\s*-\s+[\w.-]+:\s*\S/m, 5],
			[/^\s*(?:---\s*\n)?[\w.-]+:\s*(?:\n\s+[-\w]|(?:true|false|null|\d+|['"][^\n]+['"])\s*$)/m, 4],
		],
	],
];

export function candidates(code: string): { language: string; score: number }[] {
	const fast = fastCandidate(code);
	if (fast) return fast;
	// Long blank runs otherwise cause multiline patterns to rescan every suffix.
	const sample = code.slice(0, 10000).trim().replace(/\s{16,}/g, gap => gap.includes('\n') ? '\n' : ' ');
	const scores: { language: string; score: number }[] = [];
	for (const [language, signals] of rules) {
		const score = signals.reduce(
			(total, [pattern, weight]) => total + (pattern.test(sample) ? weight : 0),
			0,
		);
		if (score > 0) scores.push({ language, score });
	}
	return scores.sort((a, b) => b.score - a.score).slice(0, 3);
}
