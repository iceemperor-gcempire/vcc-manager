import { describe, test, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setContinueJobOwner, storeContinueJobData, readContinueJobData, clearContinueJobData } from './continueJob';

// 이어 하기용으로 브라우저에 두는 작업 입력은 계정의 것이다 (#1417).
// 탭마다 따로인 저장소에 두고(다른 탭 · 다음 사용자가 읽지 못한다), 누가 둔 것인지 적어 그 계정일 때만 읽는다.
const KEY = 'continueJobData';
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); setContinueJobOwner(null); });

describe('이어 하기 데이터의 주인', () => {
  test('둔 계정이 읽으면 그대로 돌려준다 (주인 표시는 빼고)', () => {
    setContinueJobOwner('A');
    storeContinueJobData({ workboardId: 'w', inputData: { prompt: 'p' } });
    expect(readContinueJobData()).toEqual({ workboardId: 'w', inputData: { prompt: 'p' } });
  });

  test('다른 계정이 읽으면 주지 않고 지운다 — 다른 탭에 남은 앞 계정의 화면이 뒤늦게 써 넣은 경우', () => {
    setContinueJobOwner('A');
    storeContinueJobData({ inputData: { prompt: 'from A' } });
    setContinueJobOwner('B');
    expect(readContinueJobData()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  test('주인이 적히지 않은 옛 값 · 깨진 값은 주지 않고 지운다', () => {
    setContinueJobOwner('A');
    sessionStorage.setItem(KEY, JSON.stringify({ inputData: { prompt: 'old' } }));
    expect(readContinueJobData()).toBeNull();
    sessionStorage.setItem(KEY, '{broken');
    expect(readContinueJobData()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  test('로그인 전에는 읽지도 쓰지도 않는다', () => {
    storeContinueJobData({ inputData: { prompt: 'p' } });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    sessionStorage.setItem(KEY, JSON.stringify({ owner: 'A', inputData: {} }));
    expect(readContinueJobData()).toBeNull();
  });

  test('모든 탭이 함께 쓰는 저장소에는 두지 않는다', () => {
    setContinueJobOwner('A');
    expect(storeContinueJobData({ inputData: { prompt: 'p' } })).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(sessionStorage.getItem(KEY)).toContain('"owner":"A"');
  });

  test('저장하지 못해도 던지지 않는다 — 화면 이동을 막지 않는다', () => {
    setContinueJobOwner('A');
    const circular = {}; circular.self = circular;
    expect(storeContinueJobData(circular)).toBe(false);
  });

  test('저장에 실패하면 앞서 둔 입력도 남기지 않는다 — 옛 입력이 대신 채워지지 않게', () => {
    setContinueJobOwner('A');
    storeContinueJobData({ inputData: { prompt: 'earlier' } });
    const circular = {}; circular.self = circular;
    expect(storeContinueJobData(circular)).toBe(false);
    expect(readContinueJobData()).toBeNull();
  });

  test('지우기', () => {
    setContinueJobOwner('A');
    storeContinueJobData({ inputData: {} });
    clearContinueJobData();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe('소스 검사 — 이 키는 정해 둔 함수로만 읽고 쓴다', () => {
  const root = path.resolve(__dirname, '..');
  const files = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (/\.js$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) files.push(full); } };
  walk(root);

  test('검사할 파일을 찾았다', () => { expect(files.length).toBeGreaterThan(150); });

  test("'continueJobData' 를 직접 적는 곳은 utils/continueJob.js 뿐이다", () => {
    const users = files.filter((file) => fs.readFileSync(file, 'utf8').includes("'continueJobData'")).map((file) => path.relative(root, file));
    expect(users).toEqual(['utils/continueJob.js']);
  });
});
