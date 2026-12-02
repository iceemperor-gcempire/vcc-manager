# 표식 값이 나가는 곳마다 몇 번 나오는지 센다. 값은 출력하지 않는다 — 이름과 횟수만.
import json, os, re, base64, urllib.parse, sys
D = os.environ['CANARY_WORK']; O = os.path.join(D, 'out')
M = json.load(open(os.path.join(D, 'markers.json'))); M.update(json.load(open(os.path.join(D, 'dynamic.json'))))
mail = open(os.path.join(O, 'mail', 'mail.txt'), 'rb').read().decode('latin1')
import quopri
body = quopri.decodestring(mail.encode('latin1')).decode('utf-8', 'replace')
m = re.search(r'#token=([0-9a-f]{64})', body) or re.search(r'reset-password[/#?=a-z]*([0-9a-f]{64})', body)
if m: M['RESET_TOKEN'] = m.group(1)
print('reset token captured:', bool(m))
groups = {'log:backend': ['logs/backend.txt'], 'log:mcp': ['logs/mcp-server.txt'], 'log:mongo': ['logs/mongodb.txt'], 'log:redis': ['logs/redis.txt'],
          'redis': ['redis'], 'mongo': ['mongo'], 'backup': ['backup/unzipped'], 'resp': ['resp']}
def files(rel):
    p = os.path.join(O, rel)
    if os.path.isfile(p): yield p; return
    for r, _, fs in os.walk(p):
        for f in fs: yield os.path.join(r, f)
data = {g: [(f, open(f, 'rb').read()) for rel in rels for f in files(rel)] for g, rels in groups.items()}
# 모은 것이 비어 있으면 0 은 아무 뜻이 없다
empty = [g for g, items in data.items() if g not in ('log:mongo', 'log:redis') and sum(len(b) for _, b in items) == 0]
if empty:
    print('[canary] 모으지 못한 곳이 있다: ' + ', '.join(empty)); sys.exit(2)
if not m:
    print('[canary] 재설정 메일에서 토큰을 찾지 못했다'); sys.exit(2)
detail = len(sys.argv) > 1
print('%-24s' % 'name', ' '.join('%-11s' % g for g in groups))
for name, val in sorted(M.items()):
    forms = {'': val.encode(), 'b64': base64.b64encode(val.encode()).rstrip(b'='), 'url': urllib.parse.quote(val, safe='').encode()}
    if forms['url'] == forms['']: del forms['url']
    for fn, needle in forms.items():
        row = [sum(b.count(needle) for _, b in data[g]) for g in groups]
        if fn and not any(row): continue
        print('%-24s' % (name + ('(' + fn + ')' if fn else '')), ' '.join('%-11d' % c for c in row))
        if detail and name in sys.argv[1:]:
            for g in groups:
                for f, b in data[g]:
                    c = b.count(needle)
                    if c: print('     ', g, os.path.relpath(f, O), c)
