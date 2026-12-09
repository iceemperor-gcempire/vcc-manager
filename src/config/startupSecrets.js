/**
 * 서버를 켜기 전에 보는 비밀 값 (#1409).
 *
 * 없거나 예시 값 그대로면 서버를 켜지 않는다 — 암호화하지 않은 API 키를 저장하거나, 누구나 아는 키로 로그인 토큰을 서명하지 않는다.
 * 보는 값은 둘이다: 암호화 키(CONFIG_ENCRYPTION_KEY, 없으면 BACKUP_ENCRYPTION_KEY)와 JWT 키(JWT_SECRET).
 */
const { encryptionKeyProblem } = require('../utils/secretCrypto');

// 저장소의 예시 설정 파일과 문서에 적혀 있는 JWT 키 값 — 그대로 쓰면 누구나 아는 값이다
const EXAMPLE_JWT_SECRETS = Object.freeze([
  'your_jwt_secret_key',
  'CHANGE_THIS_TO_SECURE_32_CHAR_SECRET',
  'production_jwt_secret_min_32_chars',
  'your-super-secret-jwt-key-here',
]);
const MIN_JWT_SECRET_LENGTH = 32;

// 문제가 있을 때 함께 보여 주는 안내 (고치는 법)
const STARTUP_SECRET_HELP = Object.freeze([
  '값을 만드는 법: openssl rand -hex 32   또는   node scripts/env-doctor.js --fix --generate-secrets',
  '암호화 키는 외부 서비스의 API 키와 백업을 암호화합니다. 잃어버리면 암호화된 값을 되살릴 수 없으니 따로 보관하세요.',
]);

/** JWT 키의 문제 — 'missing' · 'example' · 'short'. 문제가 없으면 null */
function jwtSecretProblem(env = process.env) {
  const secret = env.JWT_SECRET;
  if (typeof secret !== 'string' || secret === '') return 'missing';
  if (EXAMPLE_JWT_SECRETS.includes(secret)) return 'example';
  return secret.length < MIN_JWT_SECRET_LENGTH ? 'short' : null;
}

const ENCRYPTION_KEY_TEXT = Object.freeze({
  missing: '암호화 키가 없습니다 — .env 의 BACKUP_ENCRYPTION_KEY 에 64자리 hex 값을 넣으세요 (CONFIG_ENCRYPTION_KEY 를 따로 쓰면 그 값)',
  malformed: '암호화 키의 형식이 틀렸습니다 — CONFIG_ENCRYPTION_KEY(없으면 BACKUP_ENCRYPTION_KEY)는 64자리 hex 여야 합니다',
});
const JWT_SECRET_TEXT = Object.freeze({
  missing: `JWT_SECRET 이 없습니다 — ${MIN_JWT_SECRET_LENGTH}자 이상의 값을 넣으세요`,
  example: 'JWT_SECRET 이 예시 설정 파일의 값 그대로입니다 — 직접 만든 값으로 바꾸세요',
  short: `JWT_SECRET 이 너무 짧습니다 — ${MIN_JWT_SECRET_LENGTH}자 이상이어야 합니다`,
});

/**
 * 서버를 켤 수 없는 까닭의 목록. 비어 있으면 켜도 된다. 글에는 값이 들어가지 않는다 (이름과 고치는 법만)
 * @returns {string[]}
 */
function startupSecretProblems(env = process.env) {
  const problems = [];
  const key = encryptionKeyProblem(env);
  if (key) problems.push(ENCRYPTION_KEY_TEXT[key]);
  const jwt = jwtSecretProblem(env);
  if (jwt) problems.push(JWT_SECRET_TEXT[jwt]);
  return problems;
}

module.exports = { startupSecretProblems, jwtSecretProblem, EXAMPLE_JWT_SECRETS, MIN_JWT_SECRET_LENGTH, STARTUP_SECRET_HELP };
