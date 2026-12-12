// 미디어 주소에 서명을 붙이는 한 곳 (#1419)
//
// 서명 주소(`/api/files/…?expires=…&sig=…`)는 그 글을 가진 사람이 로그인 없이 파일을 받는 값이다.
// 서명은 이 파일의 함수로만 만든다 (`generateSignedUrl` 을 들이는 곳은 여기 하나다 — mediaAddressGuard.test.js).
//
// 서명이 붙는 칸: 미디어 문서의 `url` · `thumbnailUrl`.
//   미디어 문서는 올린 · 만든 이미지 · 영상 · 소리의 여섯 모델이다 (constants/mediaTypes 의 모델 이름). 그 두 칸은 서버가 파일을 저장하며 적는다.
//
// 서명이 붙는 때: 응답 본문을 만드는 동안.
//   - `signedResponses` 를 건 길의 `res.json` 이 받은 본문을 글로 바꾸는 그 호출 동안 — Mongoose 문서는 스키마의 toJSON 을
//     지나며 서명된다. 다른 문서에 붙여 읽은 미디어 문서(작업의 결과물 등)도 같은 변환을 지난다
//   - 라우트가 문서를 응답에 실을 꼴로 미리 바꾸는 자리는 `forResponse` 로 감싼다
//   - lean 으로 읽은 문서에 붙어 있는 미디어를 응답에 실을 때는 `signedMediaAt` 에 그 자리의 경로를 적어 바꿔 싣는다
//   - 식별자로 찾은 미디어의 주소 하나만 실을 때는 `addressOf` 를 쓴다 (프로젝트 표지 · 프롬프트 데이터의 대표 이미지)
//   응답 본문을 만드는 동안이 아닐 때 문서를 글로 바꾸면 저장된 경로(`/uploads/…`)가 그대로 나온다 —
//   대기열에 넣는 값 · 백업 · 모델 서버에 보내는 글이 그렇게 만들어진다.
//
// 서명을 붙이는 값은 그 두 칸에 적힌 저장 경로(`/uploads/…`)다. 그 밖의 글 — 메모 · 프롬프트, 그리고 다른 문서에 적혀 있는
// 주소 사본(작업 입력에 든 첨부의 사본 · 대화의 첨부) — 은 저장된 글 그대로 응답에 실린다. 화면은 그 사본을 그리지 않고
// 식별자로 미디어를 다시 읽는다 (`GET /api/images/attachments`).
const { generateSignedUrl } = require('./signedUrl');

const ADDRESS_FIELDS = Object.freeze(['url', 'thumbnailUrl']);
const STORED_PREFIX = '/uploads/';

// 응답 본문을 만드는 중인가. 본문을 글로 바꾸는 일은 한 번의 호출 안에서 끝난다 (기다리는 지점이 없다) —
// 그래서 요청마다 따로 둘 필요 없이 수 하나로 센다
let responding = 0;

/**
 * 응답에 실을 꼴을 만드는 동안 `make` 를 돌린다. 그 안에서 글로 바뀌는 미디어 문서의 주소에 서명이 붙는다.
 * `make` 는 기다리지 않고 끝나는 함수여야 한다 (Promise 를 돌려주면 던진다 — 기다리는 사이의 다른 일이 서명을 얻지 않게).
 */
function forResponse(make) {
  responding += 1;
  try {
    const made = make();
    if (made && typeof made.then === 'function') throw new Error('mediaAddress.forResponse: 기다리는 함수는 감쌀 수 없다');
    return made;
  } finally {
    responding -= 1;
  }
}

const signedText = (value) => (typeof value === 'string' && value.startsWith(STORED_PREFIX) ? generateSignedUrl(value) : value);

// 받은 객체의 주소 칸을 서명 주소로 바꾼다 (받은 것을 고친다 — 부르는 쪽이 사본을 넘긴다)
function signFields(target) {
  for (const name of ADDRESS_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(target, name)) target[name] = signedText(target[name]);
  }
  return target;
}

/**
 * 미디어 스키마의 `toJSON` 설정으로 적는다 — 응답 본문을 만드는 동안 글로 바뀔 때 주소 칸이 서명 주소로 나간다.
 * 문서 자체 · toObject() · lean() 조회는 저장된 경로 그대로다.
 */
const signedAddressJSON = {
  transform(doc, ret) {
    return responding > 0 && ret !== null && typeof ret === 'object' ? signFields(ret) : ret;
  },
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

// lean 으로 읽은 미디어 하나를 응답에 실을 꼴로 — 주소 칸이 서명 주소인 사본. 목록이면 원소마다 바꾼다.
// 일반 객체가 아닌 값(붙여 읽지 않아 식별자만 있는 자리 · null)은 받은 그대로 돌려준다
function signedMedia(media) {
  if (Array.isArray(media)) return media.map(signedMedia);
  return isPlainObject(media) ? signFields({ ...media }) : media;
}

// 경로를 따라 내려가 그 자리의 미디어를 바꾼 사본을 만든다. 목록은 원소마다 내려간다.
// 경로가 닿는 자리에 일반 객체가 없으면(붙여 읽지 않은 식별자 · null · 그 칸이 없다) 받은 값 그대로다
function signedAlong(node, keys) {
  if (Array.isArray(node)) return node.map((one) => signedAlong(one, keys));
  if (keys.length === 0) return signedMedia(node);
  if (!isPlainObject(node) || !Object.prototype.hasOwnProperty.call(node, keys[0])) return node;
  return { ...node, [keys[0]]: signedAlong(node[keys[0]], keys.slice(1)) };
}

/**
 * lean 으로 읽은 값 안의 미디어를 응답에 실을 꼴로 바꾼 사본을 돌려준다.
 * `paths` 는 미디어가 붙어 있는 자리다 — 점으로 이은 칸 이름, 목록을 지나는 자리도 칸 이름만 적는다
 * (예: `steps.imageGenerationJobId.resultImages`).
 * @param {object|object[]} value lean 으로 읽은 문서 또는 그 목록
 * @param {string[]} paths
 */
function signedMediaAt(value, paths) {
  return paths.reduce((made, path) => signedAlong(made, path.split('.')), value);
}

/**
 * 미디어 한 건의 서명 주소. 문서든 lean 객체든 받는다. 저장된 경로가 없으면 null.
 */
function addressOf(media) {
  const stored = media ? media.url : null;
  return typeof stored === 'string' && stored.startsWith(STORED_PREFIX) ? generateSignedUrl(stored) : null;
}

/**
 * `/api` 아래에 건다 — `res.json` 이 받은 본문을 글로 바꾸는 그 호출이 "응답 본문을 만드는 동안"이다.
 * 글로 바꾼 것을 다시 값으로 읽어 원래의 `res.json` 에 넘긴다 (보내는 일은 그 동안에 들지 않는다).
 */
function signedResponses(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    const text = forResponse(() => JSON.stringify(body));
    return json(text === undefined ? body : JSON.parse(text));
  };
  next();
}

module.exports = {
  ADDRESS_FIELDS,
  forResponse,
  signedAddressJSON,
  signedMediaAt,
  addressOf,
  signedResponses,
};
