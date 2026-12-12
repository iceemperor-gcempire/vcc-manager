// 히스토리에 나오는 네 모델을 만들고 지우는 곳을 고정한다 (#1348).
//
// 원본과 히스토리 줄은 한 번에 쓰이지 않는다. 그래서 원본을 만드는 곳은 historyService.create 로,
// 지우는 곳은 지운 뒤 historyService.forget 으로 줄을 맞춘다. 새 생성 · 삭제 지점이 그 호출 없이 들어오면
// 줄 없는 원본(목록에 안 보이는 작업)이나 원본 없는 줄이 쌓인다 — 여기서 걸린다.
const fs = require('fs');
const path = require('path');
const { HISTORY_MODEL_NAMES } = require('../services/historyKinds');

const SRC = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['tests', 'node_modules']);

function sourceFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}
const rel = (file) => path.relative(SRC, file);
const MODELS = HISTORY_MODEL_NAMES.join('|');
const read = (file) => fs.readFileSync(file, 'utf8');

/** 정규식에 걸린 줄들 — { file, line, text } */
function hits(regex) {
  return sourceFiles().flatMap((file) => read(file).split('\n')
    .map((text, i) => ({ file: rel(file), line: i + 1, text: text.trim() }))
    .filter(({ text }) => !text.startsWith('//') && !text.startsWith('*') && regex.test(text)));
}

describe('등록표', () => {
  test('히스토리에 나오는 모델은 넷이다 — 늘리면 아래 생성 · 삭제 지점도 함께 본다', () => {
    expect([...HISTORY_MODEL_NAMES].sort()).toEqual(['ConversationJob', 'ImageGenerationJob', 'PipelineRun', 'SequenceRun']);
  });
});

describe('만드는 곳', () => {
  test('네 모델을 직접 만드는 코드가 없다 (new · create · insertMany)', () => {
    const direct = hits(new RegExp(`(new (${MODELS})\\()|(\\b(${MODELS})\\.(create|insertMany)\\()`));
    expect(direct).toEqual([]);
  });

  test('historyService.create 로 만드는 곳은 여섯 곳이다', () => {
    const created = hits(new RegExp(`historyService'?\\)?\\.create\\((${MODELS}),`)).map(({ file, text }) => `${file} ${text.match(new RegExp(`\\((${MODELS}),`))[1]}`);
    expect(created.sort()).toEqual([
      'routes/chat.js ConversationJob',
      'routes/jobs.js ConversationJob',
      'routes/pipelineRuns.js PipelineRun',
      'routes/sequenceRuns.js SequenceRun',
      'services/pipelineRunService.js ConversationJob',
      'services/queueService.js ImageGenerationJob',
    ]);
  });
});

describe('지우는 곳', () => {
  // 지운 뒤 줄을 맞추는 방식이 forget 이 아닌 곳. 사유를 적는다
  const WITHOUT_FORGET = {
    // 원본을 다 지운 뒤 주인의 히스토리 줄을 통째로 지운다. 그 뒤의 훑기는 forget 을 쓴다
    'services/userDeletionService.js': /Model !== HistoryEntry\)\.map\(\(Model\) => Model\.deleteMany\(\{ userId \}\)\)\);\s*\n\s*await HistoryEntry\.deleteMany\(\{ userId \}\);/,
    // USER_CONTENT_MODELS 를 돌며 주인 없는 것을 지운다 — 히스토리 줄도 같은 목록에 있다
    'services/integrityService.js': /USER_CONTENT_MODELS/,
    // 컬렉션을 통째로 갈아 끼운 뒤 맞추기를 돌린다
    'services/restoreService.js': /historyService'\)\.rebuild\(\{ full: true, settledBefore: restoreStartedAt \}\)/,
  };
  const DELETE = new RegExp(`\\b(${MODELS})\\.(deleteOne|deleteMany|findByIdAndDelete|findOneAndDelete|findByIdAndRemove)\\(`);

  test('네 모델을 지우는 파일은 줄도 맞춘다', () => {
    const files = [...new Set(hits(DELETE).map((h) => h.file))].sort();
    const direct = files.filter((f) => !WITHOUT_FORGET[f]);
    // 종류별 삭제 규칙은 historyDeletion 한 곳에 있다 (#1378) — 라우트는 그것을 부른다
    expect(direct).toEqual([
      'routes/projects.js',
      'services/historyDeletion.js',
      'services/jobDeletionService.js',
    ]);
    for (const file of direct) {
      expect({ file, forgets: /historyService'?\)?\.forget\(/.test(read(path.join(SRC, file))) }).toEqual({ file, forgets: true });
    }
    for (const [file, how] of Object.entries(WITHOUT_FORGET)) {
      expect({ file, handled: how.test(read(path.join(SRC, file))) }).toEqual({ file, handled: true });
    }
  });

  test('지우는 호출마다 바로 뒤(열 줄 안)에 그 모델의 forget 이 있다', () => {
    // 같은 파일 어딘가에 있는 것으로는 부족하다 — 삭제 경로가 둘인 파일에서 한쪽만 빠져도 걸려야 한다
    const WINDOW = 10;
    const missing = hits(DELETE)
      .filter((h) => !WITHOUT_FORGET[h.file] || h.file === 'services/userDeletionService.js' && /swept/.test(h.text))
      .filter((h) => {
        const model = h.text.match(DELETE)[1];
        const after = read(path.join(SRC, h.file)).split('\n').slice(h.line, h.line + WINDOW).join('\n');
        return !new RegExp(`\\.forget\\('${model}'`).test(after);
      })
      .map((h) => `${h.file}:${h.line} ${h.text}`);
    expect(missing).toEqual([]);
  });

  test('지우는 호출의 자리를 파일별로 고정한다 — 늘면 줄을 거두는지 본다', () => {
    const count = (file) => hits(DELETE).filter((h) => h.file === file).length;
    expect({
      projects: count('routes/projects.js'),
      historyDeletion: count('services/historyDeletion.js'),
      jobDeletion: count('services/jobDeletionService.js'),
      userDeletion: count('services/userDeletionService.js'),
    }).toEqual({ projects: 1, historyDeletion: 4, jobDeletion: 2, userDeletion: 1 });
    // historyDeletion 의 넷: 대화 · 작업 절차 실행 · 그 단계 대화 · 파이프라인 실행
    // 종류별 삭제 라우트에는 직접 지우는 코드가 없다
    for (const file of ['routes/chat.js', 'routes/conversations.js', 'routes/pipelineRuns.js', 'routes/sequenceRuns.js', 'routes/history.js', 'routes/jobs.js']) {
      expect({ file, deletes: count(file) }).toEqual({ file, deletes: 0 });
    }
  });

  test('문서를 읽어서 지우는 곳(doc.deleteOne())은 정해진 파일뿐이다', () => {
    // 모델 이름 없이 지우는 호출은 위의 검사에 안 걸린다 — 파일 단위로 고정하고, 새로 생기면 무엇을 지우는지 본다
    const byDoc = [...new Set(hits(/\b\w+\.(deleteOne|remove)\(\)/).map((h) => h.file))].sort();
    expect(byDoc).toEqual([
      'routes/texts.js', // 글 문서 (UploadedText · GeneratedText) — 히스토리에 나오지 않는다
      'services/queueService.js', // 대기열 항목(Bull)의 remove — DB 문서가 아니다
    ]);
  });
});

describe('검색용 글을 고치는 곳', () => {
  test('메모 수정과 채팅 제목 변경은 줄의 글을 다시 읽는다', () => {
    expect(read(path.join(SRC, 'routes/jobs.js'))).toMatch(/\$set: \{ memo \} \}\);\s*\n\s*\/\/[^\n]*\n\s*await historyService\.refresh\('ImageGenerationJob', job\._id\)/);
    expect(read(path.join(SRC, 'routes/chat.js'))).toMatch(/\$set: \{ title \} \}[^\n]*\n\s*\/\/[^\n]*\n\s*await historyService\.refresh\('ConversationJob', conversation\._id\)/);
  });
});

describe('맞추기가 도는 곳', () => {
  test('서버가 뜰 때는 판만 견준다 — 켤 때마다 전체를 훑지 않는다. 대기열을 붙이기 전이다', () => {
    const server = read(path.join(SRC, 'server.js'));
    expect(server).not.toMatch(/historyService'\)\.reconcile\(/);
    const reconcileAt = server.indexOf("historyService').ensureBuilt()");
    expect(reconcileAt).toBeGreaterThan(-1);
    expect(reconcileAt).toBeLessThan(server.indexOf('await initializeQueues()'));
  });
});

describe('복원', () => {
  test('원본을 쓰기 전에 "히스토리를 전부 다시 써야 한다"고 적고, 끝에서 다시 쓴다', () => {
    const restore = read(path.join(SRC, 'services/restoreService.js'));
    const flagAt = restore.indexOf("historyService').requireFullRebuild()");
    const writeAt = restore.indexOf('for (const config of BACKUP_COLLECTIONS)');
    const rebuildAt = restore.indexOf("historyService').rebuild({ full: true, settledBefore: restoreStartedAt })");
    expect(flagAt).toBeGreaterThan(-1);
    expect(flagAt).toBeLessThan(writeAt);
    expect(rebuildAt).toBeGreaterThan(writeAt);
  });

  test('유예 없이 지우는 것은 복원뿐이다 — 관리자의 수동 맞추기 · 서버 시작은 시각을 주지 않는다 (#1388)', () => {
    const users = sourceFiles().filter((f) => /settledBefore/.test(read(f))).map((f) => path.relative(SRC, f)).sort();
    expect(users).toEqual(['services/historyService.js', 'services/restoreService.js']);
  });

  test('판 표시는 백업에 넣지 않는다 — 넣으면 기록 없이 "다 만들었다"고 적힌 DB 가 복원된다', () => {
    const { BACKUP_COLLECTIONS } = require('../services/backupCollections');
    const names = BACKUP_COLLECTIONS.map((c) => c.name);
    expect(names).not.toContain('HistoryState');
    expect(names).not.toContain('HistoryEntry');
  });
});
