"""Compare complete protocol responses on the same synthetic data."""
import json
import subprocess
import sys
from pathlib import Path


def run(command, requests):
    payload = ''.join(json.dumps(dict(id=i, op=op, params=params)) + '\n'
                      for i, (op, params) in enumerate(requests, 1))
    result = subprocess.run(command, input=payload, stdout=subprocess.PIPE,
                            text=True, timeout=30, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


def compare(script, native, images):
    gjs = ['gjs', '-m', script]
    languages = run(gjs, [])[0]['languages']
    requests = [('db.init', {'path': None})]
    for kind, content, metadata in [
        ('Text', 'Informe mensual 🐶\nSegundo informe', None),
        ('Text', 'A' * 2100 + ' informe', None),
        ('Text', 'Informe informe', None),
        ('Code', 'const n = 42;', {'language': {'id': 'javascript', 'name': 'JavaScript'}}),
        ('Link', 'https://example.org', {'title': 'Ejemplo', 'description': 'Texto del enlace'}),
        ('Image', 'file:///hidden.png', None),
    ]:
        requests.append(('db.insert', dict(type=kind, content=content, metadata=metadata,
                                           datetime='2026-01-01T00:00:00Z')))
    requests += [
        ('db.updateProperty', dict(id=1, property='pinned', value=True)),
        ('db.updateProperty', dict(id=2, property='tag', value='blue')),
        ('db.updateProperty', dict(id=6, property='title', value='Landscape')),
        ('db.updateProperty', dict(id=2, property='content', value='Informe informe')),
        ('db.entries', {}),
    ]
    for query in ['', 'informe', 'in', '/INFORME/i', 'type:image hidden', 'landscape', 'is:pinned',
                  'tag:blue', 'lang:javascript', 'type:link ejemplo', '"informe mensual"', '🐶']:
        requests.append(('db.search', dict(query=query, pinned=False, excludePinned=False,
                                           tag=None, excludeTagged=False, type=None)))
    for mode, categories in [('emoji', [str(i) for i in range(10)]), ('kaomoji', ['happy', 'sad'])]:
        for category in ['recent', *categories]:
            for tone in ([0, 3] if mode == 'emoji' else [0]):
                requests.append(('emoji.query', dict(mode=mode, query='', category=category,
                                                     skinTone=tone, limit=2000)))
        for query in ['perro', '👋🏿', 'feliz', 'corazón', 'cat face', 'happy']:
            requests.append(('emoji.query', dict(mode=mode, query=query, category='recent', skinTone=2)))
    requests += [('emoji.recordUsage', dict(char='🐶', kind='emoji')),
                 ('emoji.query', dict(mode='emoji', query='', category='recent', skinTone=0))]
    code = 'function sum(a, b) { return a + b; } // <test> & 🎨'
    # Exercise embedded grammars before automatic detection initializes the full set.
    for language, sample in [
        ('javascript', 'const q = gql`query { user { id } }`; const el = <span id="word"/>;'),
        ('typescript', 'const rules = css`p { color: red; }`;'),
        ('xml', '<style>p { color: red }</style><script>const n = 1;</script>'),
        ('shell', '$ echo "hello"\nhello'), ('python', 'def f(): return 1'),
        ('sql', 'SELECT * FROM items'), ('json', '{"text": "🐶"}'),
    ]:
        for light in [False, True]:
            requests.append(('hljs.highlight', dict(language=language, code=sample, light=light)))
    for language in [None, *(lang['id'] for lang in languages)]:
        for light in [False, True]:
            requests.append(('hljs.highlight', dict(language=language, code=code, light=light)))
    for sample in [code, 'def foo():\n    return True', 'git status', 'un texto sencillo']:
        requests.append(('hljs.detect', dict(code=sample)))
    requests.extend(('img.info', {'path': str(Path(image).resolve())}) for image in images)
    requests.append(('db.close', {}))
    expected = run(gjs, requests)
    actual = run([native], requests)
    if len(actual) != len(requests) + 1 or len(expected) != len(actual):
        raise AssertionError('Missing response')
    for i, (left, right) in enumerate(zip(expected, actual)):
        if left != right or not right.get('ok', i == 0):
            raise AssertionError(f"Mismatch at {i} {requests[i-1][0] if i else 'ready'}: "
                                 f"{str(left)[:200]} vs {str(right)[:200]}")
    print(f'Parity OK ({len(requests)} requests, {len(languages)} languages)')


if __name__ == '__main__':
    compare(sys.argv[1], sys.argv[2], sys.argv[3:])
