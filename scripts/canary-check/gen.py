# 표식 값 생성: markers.json (이름→값) 과 compose 용 canary.env. 값은 출력하지 않는다.
import json, secrets, os, sys
d = os.environ['CANARY_WORK']
def tag(n): return 'CNRY' + n + secrets.token_hex(12)
m = {
 'JWT_SECRET': tag('JWT'), 'MONGO_ROOT_PASSWORD': tag('MDB'), 'REDIS_PASSWORD': tag('RDS'),
 'SMTP_PASSWORD': tag('SMTP'), 'GOOGLE_CLIENT_SECRET': tag('GOOG'), 'E2E_ADMIN_SECRET': tag('E2E'),
 'BACKUP_ENCRYPTION_KEY': secrets.token_hex(32), 'CONFIG_ENCRYPTION_KEY': secrets.token_hex(32),
 'ADMIN_PASSWORD': tag('PwA') + 'a1!', 'USER_PASSWORD': tag('PwU') + 'a1!',
 'KEY_OPENAI': tag('KOA'), 'KEY_COMPAT': tag('KOC'), 'KEY_GEMINI': tag('KGM'),
 'PROMPT_TEXT': tag('PROMPT'),
}
json.dump(m, open(os.path.join(d, 'markers.json'), 'w'))
env_names = ['JWT_SECRET','MONGO_ROOT_PASSWORD','REDIS_PASSWORD','SMTP_PASSWORD','GOOGLE_CLIENT_SECRET','E2E_ADMIN_SECRET','BACKUP_ENCRYPTION_KEY','CONFIG_ENCRYPTION_KEY']
with open(os.path.join(d, 'canary.env'), 'w') as f:
    for n in env_names: f.write('%s=%s\n' % (n, m[n]))
print('markers', len(m), 'env', len(env_names))
