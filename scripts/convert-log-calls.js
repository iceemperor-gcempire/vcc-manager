#!/usr/bin/env node
// 로그 호출을 규칙에 맞게 옮긴다 (#1410). 규칙의 본문은 scripts/log-call-rule.js.
//
//   node scripts/convert-log-calls.js            # 무엇이 바뀔지만 본다
//   node scripts/convert-log-calls.js --write    # 고친다
//
// 다시 돌려도 결과가 같다 — 이미 옮긴 호출은 건드리지 않는다. 다른 브랜치를 합친 뒤에 다시 돌린다.
// 기계로 옮기는 것: 오류 객체를 넘기던 호출 → logError / logWarn, 글과 값을 따로 넘기던 호출 → 템플릿 하나.
// 값의 모양을 사람이 보고 정해야 하는 호출(객체 · 외부 응답 · 요청 본문)은 목록으로 내놓는다 — logFields({ 이름: 값 }) 로 옮긴다.
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT: root, isTheOnePlace, listSourceFiles, findLogCallViolations, parse } = require('./log-call-rule');

const WRITE = process.argv.includes('--write');
const files = listSourceFiles();
const ERR_NAME = /^(e|err|error|ex|reason|[a-z]\w*(Error|Err))$/;
const SAFE_MEMBER = /\.(message|stack|code|status|statusCode|name|length)$/;
// 글 안의 err.message → errorMessage(err). 오류로 보이는 이름만 옮긴다 (그 밖의 .message 는 규칙 검사가 알려 준다)
const viaErrorMessage = (text) => text.replace(/(^|[^.\w$])((?:e|err|error|ex|reason|[a-z]\w*(?:Error|Err)))\??\.message\b(?!\s*\()/g, '$1errorMessage($2)');
const manual = []; let changedFiles = 0; const stats = { kept: 0, merged: 0, toLogError: 0, message: 0, manual: 0 };
for (const f of files) {
  const rel = path.relative(root, f).split(path.sep).join('/');
  if (isTheOnePlace(rel)) continue;
  const code = fs.readFileSync(f, 'utf8'); let ast;
  try { ast = parse(code); } catch (e) { manual.push(`${rel}: 구문 분석 실패`); continue; }
  const src = (n) => code.slice(n.start, n.end);
  const hasStringify = (n) => /JSON\.stringify|\binspect\(|util\.format/.test(src(n));
  const kind = (a) => {
    if (a.type === 'StringLiteral') return 'str';
    if (a.type === 'TemplateLiteral') return hasStringify(a) ? 'manual' : 'tpl';
    if (a.type === 'NumericLiteral') return 'scalar';
    if ((a.type === 'MemberExpression' || a.type === 'OptionalMemberExpression') && SAFE_MEMBER.test(src(a))) return 'scalar';
    if (a.type === 'Identifier' && ERR_NAME.test(a.name)) return 'err';
    return 'manual';
  };
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  const piece = (a) => (a.type === 'StringLiteral' ? esc(a.value) : a.type === 'TemplateLiteral' ? code.slice(a.start + 1, a.end - 1) : '${' + src(a) + '}');
  const edits = []; const need = new Set(); const isEsm = /^\s*(import|export)\s/m.test(code);
  traverse(ast, { CallExpression(p) {
    const c = p.node.callee;
    if (c.type !== 'MemberExpression' || c.object.type !== 'Identifier' || c.object.name !== 'console' || c.property.type !== 'Identifier') return;
    const args = p.node.arguments; const kinds = args.map(kind); const where = `${rel}:${p.node.loc.start.line}`;
    if (args.length === 1 && (kinds[0] === 'str' || kinds[0] === 'tpl')) {
      const next = viaErrorMessage(src(p.node));
      if (next !== src(p.node) && !isEsm) { need.add('errorMessage'); edits.push([p.node.start, p.node.end, next]); stats.message++; } else stats.kept++;
      return;
    }
    if (args.length === 0) { stats.kept++; return; }
    if (kinds.includes('manual')) { stats.manual++; manual.push(`${where}: ${src(p.node).replace(/\s+/g, ' ').slice(0, 150)}`); return; }
    const last = kinds[kinds.length - 1]; const head = last === 'err' ? args.slice(0, -1) : args;
    if (head.some((a, i) => kinds[i] === 'err')) { stats.manual++; manual.push(`${where}: ${src(p.node).replace(/\s+/g, ' ').slice(0, 150)}`); return; }
    let text = '`' + head.map(piece).join(' ') + '`';
    if (!isEsm) { const next = viaErrorMessage(text); if (next !== text) { need.add('errorMessage'); text = next; } }
    if (last === 'err') {
      if (isEsm) { stats.manual++; manual.push(`${where}: (ESM) ${src(p.node).replace(/\s+/g, ' ').slice(0, 150)}`); return; }
      const fn = c.property.name === 'warn' ? 'logWarn' : 'logError'; need.add(fn);
      edits.push([p.node.start, p.node.end, `${fn}(${head.length ? text : "''"}, ${src(args[args.length - 1])})`]); stats.toLogError++;
    } else { edits.push([p.node.start, p.node.end, `console.${c.property.name}(${text})`]); stats.merged++; }
  } });
  if (!edits.length) continue;
  let out = code; edits.sort((a, b) => b[0] - a[0]).forEach(([s, e, t]) => { out = out.slice(0, s) + t + out.slice(e); });
  if (need.size) {
    let relPath = path.relative(path.dirname(f), path.join(root, 'src/utils/logError')).split(path.sep).join('/'); if (!relPath.startsWith('.')) relPath = './' + relPath;
    const existing = out.match(/const \{([^}]*)\} = require\((['"])[^'"]*utils\/logError\2\);?\n/);
    const names = new Set(need); if (existing) existing[1].split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => names.add(x));
    const lineText = `const { ${[...names].sort().join(', ')} } = require('${relPath}');\n`;
    if (existing) out = out.replace(existing[0], lineText);
    else {
      for (const n of need) if (new RegExp(`\\b(const|let|var|function)\\s+${n}\\b`).test(out)) manual.push(`${rel}: 이름 겹침 ${n}`);
      // 맨 위의 require 묶음 뒤에 넣는다. 없으면 첫 문장 앞
      const body = ast.program.body; let at = body.length ? body[0].start : 0; let lastReq = null;
      for (const st of body) { const t = code.slice(st.start, st.end); if ((st.type === 'VariableDeclaration' || st.type === 'ExpressionStatement') && /\brequire\(/.test(t) && !/\n/.test(t.trim())) lastReq = st; else if (lastReq) break; }
      // 편집은 뒤에서부터 했으므로, 삽입 위치는 원문 기준 → 앞쪽 편집이 없을 때만 그대로 쓸 수 있다. 줄 내용으로 찾는다
      if (lastReq) { const reqLine = code.slice(lastReq.start, lastReq.end); const i = out.indexOf(reqLine); const eol = out.indexOf('\n', i + reqLine.length); out = out.slice(0, eol + 1) + lineText + out.slice(eol + 1); }
      else { const first = code.slice(at, Math.min(code.length, at + 40)); const i = out.indexOf(first); out = out.slice(0, i) + lineText + out.slice(i); }
    }
  }
  if (out !== code) { changedFiles++; if (WRITE) fs.writeFileSync(f, out); }
}
console.log(`파일 ${files.length}개 · 바뀐 파일 ${changedFiles}개 · 그대로 ${stats.kept} · 글 하나로 합침 ${stats.merged} · logError 로 ${stats.toLogError} · errorMessage 로 ${stats.message}${WRITE ? '' : ' (쓰지 않음 — 고치려면 --write)'}`);

// 남은 것 — 규칙으로 다시 본다 (기계로 못 옮긴 것 포함)
let left = 0;
for (const f of files) {
  const rel = path.relative(root, f).split(path.sep).join('/');
  if (isTheOnePlace(rel)) continue;
  for (const v of findLogCallViolations(fs.readFileSync(f, 'utf8'))) {
    left += 1;
    console.log(`${rel}:${v.line} ${v.reason} — ${v.text}`);
  }
}
console.log(`사람이 옮길 것 ${left}건`);
process.exitCode = left ? 1 : 0;
