#!/usr/bin/env node
/**
 * 저장소의 작업판 export(workboards/comfyui/*.json)를 VCC 인스턴스에 **제자리 갱신**한다 (#886).
 *
 *   node scripts/sync-workboards.js --base-url https://vcc.example --api-key $VCC_ADMIN_API_KEY \
 *        [--yes] [--apply] [--server-id <id>] workboards/comfyui/*.json
 *
 * 기본은 dry-run: 파일마다 `mode:'update', dryRun:true` 로 diff·경고만 받아 표로 보여준다.
 * `--apply` 를 붙여야 실제 갱신하며, 경고가 있는 판은 `--yes` 없이는 서버가 409 로 거부한다
 * (그 판만 건너뛰고 나머지는 진행). 같은 이름의 판이 없으면 새로 만든다 (서버 자동 매칭 실패 시
 * `--server-id` 필요).
 *
 * 환경변수 VCC_BASE_URL / VCC_API_KEY 로도 줄 수 있다. API 키는 관리자 계정의 것이어야 한다
 * (프로필 > 보안 설정). 키를 명령줄 인자로 넘기면 셸 히스토리에 남으니 환경변수를 권장.
 *
 * 퇴역 판 (#1049) — 저장소 이력에 있던 판 이름 중 지금 작업본에 없는 것(파일 삭제·판 이름 변경)이 서버에 활성으로 남아 있으면
 * dry-run 에 `would-retire` 로 보이고, `--apply` 때 **비활성화**한다 (되돌릴 수 있음. 완전 삭제는 따로 — 관리자 키의 DELETE 나 웹 화면, #1061).
 * 저장소에 한 번도 없던 판(운영에서만 만든 판)은 표시만 하고 건드리지 않는다. `--no-retire` 로 끈다.
 * 판정 기준은 넘긴 파일이 아니라 저장소 전체 작업본이라, 일부 파일만 동기화해도 다른 판을 퇴역으로 오인하지 않는다.
 *
 * 준비 검사 (#1087) — 서버(v4.13.0+)가 판마다 대상 ComfyUI 와 맞춰 본 결과를 함께 돌려준다: 노드가 설치됐는지,
 * 선택형 입력의 값(파일 이름 등)이 서버 목록에 있는지, 베이스 모델 기본값이 모델 선택 목록에 나오는지. 문제는 `✗` 로,
 * 문제가 없어도 판마다 검사 수를 한 줄 남긴다. 적용을 막지는 않는다 (판을 먼저 넣고 모델을 나중에 받는 순서도 있다).
 *
 * 종료 코드: 0 전부 처리 · 3 준비 검사 문제/확인 못 함 있음 · 2 승인 필요/건너뜀 있음 · 1 오류
 */
const fs = require('fs');
const path = require('path');
const { retiredBoards, planRetirement } = require('./lib/workboardHistory');
const { formatReadiness, summarizeReadiness } = require('./lib/readinessReport');

function parseArgs(argv) {
  const o = { files: [], apply: false, yes: false, baseUrl: process.env.VCC_BASE_URL, apiKey: process.env.VCC_API_KEY, serverId: null, json: false, retire: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--yes' || a === '-y') o.yes = true;
    else if (a === '--json') o.json = true;
    else if (a === '--no-retire') o.retire = false;
    else if (a === '--base-url') o.baseUrl = argv[++i];
    else if (a === '--api-key') o.apiKey = argv[++i];
    else if (a === '--server-id') o.serverId = argv[++i];
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
    else o.files.push(a);
  }
  return o;
}

async function api(baseUrl, apiKey, method, p, body) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 비 JSON 응답 */ }
  return { status: res.status, json };
}

function fmtChange(c) {
  return `${c.kind} ${c.target}${c.detail ? ` (${c.detail})` : ''}`;
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (!opt.baseUrl || !opt.apiKey || opt.files.length === 0) {
    console.error('사용법: sync-workboards.js --base-url <url> --api-key <key> [--apply] [--yes] <export.json ...>');
    process.exit(1);
  }

  // 버전 가드 (#934) — major 가 다르면 그 판을 건너뛰고, minor 차이는 경고만 하고 진행한다.
  // (작업판 필드 스키마는 minor 릴리스에서 바뀌지 않는 것이 규칙이고, 바뀌면 major 를 올린다)
  // 서버의 가져오기는 major 가 달라도 경고만 붙이고 받는다 — 이 도구는 여러 판을 한꺼번에 덮어쓰므로 더 엄격하다.
  // 저장소의 판 파일은 앱 major 와 같아야 한다 (workboardFilesAppVersion.test.js, #1497)
  const health = await api(opt.baseUrl, opt.apiKey, 'GET', '/health');
  const serverVersion = health.json && health.json.version;
  if (!serverVersion) {
    console.error(`서버 버전을 확인할 수 없습니다 (${opt.baseUrl}/health → ${health.status}). v4.0.7+ 이어야 합니다.`);
    process.exit(1);
  }
  const [sMaj, sMin] = serverVersion.split('.').map(Number);

  const rows = [];
  let needAck = 0, failed = 0;
  for (const file of opt.files) {
    const name = path.basename(file);
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { rows.push({ file: name, result: 'error', note: `JSON 파싱 실패: ${e.message}` }); failed++; continue; }
    const av = data.appVersion || {};
    if (av.major !== sMaj) {
      rows.push({ file: name, board: data.workboard && data.workboard.name, result: 'skipped', note: `appVersion ${av.major}.${av.minor} ≠ 서버 ${sMaj}.${sMin} (major 불일치)` });
      failed++; continue;
    }
    const minorNote = av.minor !== sMin ? ` · ⚠ appVersion ${av.major}.${av.minor} vs 서버 ${sMaj}.${sMin} (minor 차이 — 진행)` : '';

    const body = { data, mode: 'update', dryRun: !opt.apply, acknowledge: opt.yes };
    if (opt.serverId) body.serverId = opt.serverId;
    const { status, json } = await api(opt.baseUrl, opt.apiKey, 'POST', '/api/workboards/import', body);
    const board = (json && json.workboard && json.workboard.name) || (data.workboard && data.workboard.name);
    const diff = json && json.diff;
    const summary = diff ? `+${diff.summary.fieldsAdded}/-${diff.summary.fieldsRemoved}/~${diff.summary.fieldsChanged} 필드 · +${diff.summary.nodesAdded}/-${diff.summary.nodesRemoved}/~${diff.summary.nodesChanged} 노드 · 경고 ${diff.summary.warnings}` : '';

    if (status === 200 && json.dryRun) {
      rows.push({ file: name, board, result: json.action === 'create' ? 'would-create' : (diff && diff.identical ? 'unchanged' : 'would-update'), note: (summary || json.message || '') + minorNote, diff, readiness: json.readiness });
      if (diff && diff.warnings.length) needAck++;
    } else if (status === 200 && json.needsServer) {
      rows.push({ file: name, board, result: 'skipped', note: `서버 미매칭 (${(json.servers || []).map((s) => `${s.name}:${s._id}`).join(', ') || '활성 서버 없음'}) — --server-id 필요` }); failed++;
    } else if (status === 200 || status === 201) {
      rows.push({ file: name, board, result: json.action === 'create' ? 'created' : (json.updated ? `updated v${json.workboard.version}${json.acknowledged ? ' (승인)' : ''}` : 'unchanged'), note: (summary || json.message || '') + minorNote, diff, readiness: json.readiness });
    } else if (status === 409) {
      rows.push({ file: name, board, result: 'needs-ack', note: (summary || '') + minorNote, diff, readiness: json && json.readiness }); needAck++;
    } else {
      rows.push({ file: name, board, result: 'error', note: `${status} ${(json && json.message) || ''}` }); failed++;
    }
  }

  // 퇴역 판 (#1049)
  const retire = { skipped: null, toRetire: [], alreadyInactive: [], unmanaged: [], results: [] };
  if (!opt.retire) retire.skipped = '--no-retire';
  else {
    let hist = null;
    try { hist = retiredBoards(path.resolve(__dirname, '..')); } catch (e) { retire.skipped = `저장소 이력을 읽을 수 없음 (${e.message.split('\n')[0]})`; }
    if (hist) {
      const serverBoards = [];
      for (let page = 1; page <= 40; page++) {
        const r = await api(opt.baseUrl, opt.apiKey, 'GET', `/api/workboards?includeInactive=true&includeAll=true&limit=50&page=${page}`);
        const list = (r.json && (r.json.workboards || (r.json.data && r.json.data.workboards))) || [];
        if (r.status !== 200) { retire.skipped = `서버 판 목록 조회 실패 (${r.status})`; break; }
        serverBoards.push(...list.map((w) => ({ _id: w._id, name: w.name, isActive: w.isActive !== false })));
        const pages = (r.json.pagination && r.json.pagination.pages) || 1;
        if (page >= pages || list.length === 0) break;
      }
      if (!retire.skipped) {
        Object.assign(retire, planRetirement({ serverBoards, currentNames: new Set(hist.current.keys()), retired: hist.retired }));
        retire.historyRetired = hist.retired.size;
        for (const b of retire.toRetire) {
          if (!opt.apply) { retire.results.push({ board: b.name, result: 'would-retire', note: `저장소에서 ${b.lastSeen.date} ${b.lastSeen.commit} 이후 없음 (${b.lastSeen.path})` }); continue; }
          const r = await api(opt.baseUrl, opt.apiKey, 'PATCH', `/api/workboards/${b._id}/deactivate`);
          if (r.status === 200) retire.results.push({ board: b.name, result: 'retired', note: '비활성화 (되돌리려면 작업판 관리에서 활성화)' });
          else { retire.results.push({ board: b.name, result: 'error', note: `비활성화 실패 ${r.status} ${(r.json && r.json.message) || ''}` }); failed++; }
        }
      }
    }
  }

  // 준비 검사 (#1087) — 서버 응답이 있었던 판만 (파싱 실패·버전 불일치·서버 미매칭은 위에서 오류로 센다)
  const readinessStatuses = [];
  for (const r of rows) {
    if (!['unchanged', 'would-update', 'would-create', 'needs-ack', 'created'].includes(r.result) && !String(r.result).startsWith('updated')) continue;
    r.readinessReport = formatReadiness(r.readiness);
    readinessStatuses.push({ status: r.readinessReport.status, issueCount: (r.readiness && r.readiness.issues || []).length });
  }
  const readinessTrouble = readinessStatuses.some((x) => x.status === 'issues' || x.status === 'unavailable');

  if (opt.json) { console.log(JSON.stringify({ serverVersion, apply: opt.apply, rows, retire }, null, 2)); }
  else {
    console.log(`\n서버 ${opt.baseUrl} (v${serverVersion}) · ${opt.apply ? '적용' : 'dry-run'}${opt.yes ? ' · 경고 승인' : ''}\n`);
    for (const r of rows) {
      console.log(`${r.result.padEnd(14)} ${(r.board || r.file).padEnd(36)} ${r.note || ''}`);
      if (r.diff && !r.diff.identical) {
        for (const c of r.diff.changes.slice(0, 40)) console.log(`     · ${fmtChange(c)}`);
        if (r.diff.changes.length > 40) console.log(`     · … 외 ${r.diff.changes.length - 40}건`);
        for (const w of r.diff.warnings) console.log(`     ⚠ [${w.code}] ${w.message}`);
      }
      if (r.readinessReport) for (const line of r.readinessReport.lines) console.log(`     ${line}`);
    }
    if (readinessStatuses.length) console.log(`\n${summarizeReadiness(readinessStatuses)}`);
    // 퇴역 판 — 0건이어도 한 줄 남긴다 ("없었다" 와 "안 돌았다" 를 구분)
    if (retire.skipped) console.log(`\n퇴역 판 판정 건너뜀: ${retire.skipped}`);
    else {
      console.log(`\n퇴역 판 (저장소 이력 ${retire.historyRetired}개 중) — 서버에 활성 ${retire.toRetire.length} · 이미 비활성 ${retire.alreadyInactive.length}`);
      for (const r of retire.results) console.log(`${r.result.padEnd(14)} ${r.board.padEnd(36)} ${r.note}`);
      if (retire.unmanaged.length) console.log(`저장소에 없는 판 ${retire.unmanaged.length}개 (운영 전용 — 건드리지 않음): ${retire.unmanaged.map((b) => b.name).join(', ')}`);
    }
    console.log('');
    if (!opt.apply) console.log('dry-run 입니다. 실제 갱신은 --apply, 경고가 있는 판까지 갱신하려면 --apply --yes.');
    else if (needAck) console.log(`경고가 있어 갱신하지 않은 판 ${needAck}개 — 내용을 확인한 뒤 --yes 로 다시 실행하세요.`);
  }
  process.exit(failed ? 1 : needAck ? 2 : readinessTrouble ? 3 : 0);
}

main().catch((e) => { console.error(`sync-workboards 실패: ${e.message}`); process.exit(1); });
