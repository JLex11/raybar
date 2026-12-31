// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';

const examples = {
    bash: 'echo "$HOME" && exit 0',
    c: 'int main(void) { return 0; }',
    csharp: 'public string Label => "ok";',
    cpp: 'std::vector<int> a{1,2};',
    css: '.item { color: #abc; }',
    diff: '-old\n+new',
    go: 'func main() { println("hi") }',
    graphql: 'query { user { id } }',
    xml: '<style>p {color: red}</style><script>const x = 3;</script>',
    java: 'class Example { int n = 42; }',
    javascript: 'const view = <div id="x">{name}</div>;',
    json: '{"name":"🌍","value":true}',
    kotlin: 'val text = "hi"',
    less: '@color: red; p { color: @color; }',
    lua: 'local x = 42',
    makefile: 'all:\n\techo hello',
    markdown: '# Notes\n\n```python\ndef f(): return 1\n```',
    objectivec: '@interface App : NSObject\n@end',
    perl: 'my $x = 123;',
    php: '<?php echo "hello"; ?>',
    'php-template': '<b><?= $name ?></b>',
    plaintext: 'plain <span> & "test"',
    python: 'def hello(): return True',
    'python-repl': '>>> print("hello")\nhello',
    r: 'x <- c(1, 2, 3)',
    ruby: 'def hello\n puts "ok"\nend',
    rust: 'fn main() { let n = 42; }',
    scss: '$bg: #fff; p { color: $bg; }',
    shell: '$ echo "a&b"\na&b',
    sql: 'SELECT id FROM users WHERE id = 2;',
    swift: 'let message = "Hello"',
    ini: '[main]\nfoo = true',
    typescript: 'const value: number = 2;',
    vbnet: 'Dim counter As Integer = 2',
    wasm: '(module (func (result i32) i32.const 1))',
    yaml: 'enabled: true',
};
const cases = [
    ...Object.entries(examples),
    ['javascript', 'const x = gql`query { book { id } }`;'],
    ['typescript', 'const cssText = css`p {color: red}`;'],
    ['xml', '<a title="x &amp; y">🐶 &lt; 🌿</a>'],
    ['javascript', 'const raw = "</span><b>untrusted</b> &";'],
    ['plaintext', '<span weight="bold">injected</span> &amp;'],
    ['python', 'x = 42\n# \" < > & 🐶'],
];
const standalone = ARGV[0] === '--standalone';
if (standalone) {
    ARGV.shift();
    cases.push(
        ['js', 'const x = "<b> &</b>";'],
        ['C#', 'public class Example {}'],
        ['py', 'def greet(): return "Hello"'],
        [null, 'fn greet() { println!("Hello"); }'],
        ['unknown', 'const x = 1;'],
        ['constructor', 'plain <span> & "test"'],
    );
}
const requests = cases.flatMap(([language, code]) => [false, true].map(light =>
    ({op: 'hljs.highlight', params: {language, code, light}})));
const input = requests.map((r, id) => JSON.stringify({...r, id: id + 1}) + '\n').join('');

function verify(path) {
    const proc = Gio.Subprocess.new(['gjs', '-m', path], Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
    const [, output] = proc.communicate_utf8(input, null);
    const [ready, ...rows] = output.trim().split('\n').map(line => JSON.parse(line));
    if (!proc.get_successful() || rows.length !== requests.length || ready.languages.length !== 36 ||
        !ready.languages.every(({id}) => Object.hasOwn(examples, id))) throw Error('Incomplete catalog or responses');
    return rows.map(({id, result, error}, i) => {
        const {code, language} = requests[i].params;
        if (error || id !== i + 1) throw Error(language + ' ' + error);
        const [ok, attrs, plain] = Pango.parse_markup(result.markup, -1, '');
        if (!ok || plain !== code) throw Error('Text changed in ' + language + ' ' + result.markup);
        if (language === null && result.language?.id !== 'rust') throw Error('Automatic Rust detection failed');
        if (language === 'unknown' && result.language?.id !== 'javascript') throw Error('Unknown ID fallback failed');
        if (language === 'constructor' && result.language !== null) throw Error('Unexpected inherited language');
        if (!['plaintext', 'constructor'].includes(language) && !result.markup.includes('<span'))
            throw Error('No highlighting for ' + language);
        return attrs.to_string();
    });
}
if (!ARGV.length) throw Error('Pass at least one Prism worker path');
const reference = verify(ARGV[0]);
for (const path of ARGV.slice(1)) {
    const actual = verify(path);
    for (let i = 0; i < actual.length; i++) {
        if (actual[i] !== reference[i]) throw Error('Pango styles differ for ' + requests[i].params.language);
    }
}
print(`Pango OK (${requests.length} previews per worker, 36 languages, both themes)`);
