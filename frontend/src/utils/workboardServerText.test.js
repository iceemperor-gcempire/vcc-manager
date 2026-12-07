import { describe, it, expect } from 'vitest';
import { workboardServerText } from './workboardServerText';

describe('workboardServerText — 생성 화면의 서버 표시', () => {
  it('응답에 서버 주소가 있으면 host 를 적는다 (관리자가 받는 응답)', () => {
    const workboard = { serverUrl: 'http://comfy.example.com:8188/path', serverId: { name: '그림 서버' } };
    expect(workboardServerText(workboard)).toEqual({ text: 'comfy.example.com:8188', isAddress: true });
  });

  it('주소가 없으면 서버의 이름을 적는다 (일반 사용자가 받는 응답)', () => {
    expect(workboardServerText({ serverId: { name: '그림 서버', serverType: 'ComfyUI' } })).toEqual({ text: '그림 서버', isAddress: false });
  });

  it('읽지 못하는 주소는 적힌 그대로 보인다 — 렌더가 죽지 않는다', () => {
    expect(workboardServerText({ serverUrl: 'not a url', serverId: { name: '그림 서버' } })).toEqual({ text: 'not a url', isAddress: true });
  });

  it('주소도 서버도 없으면 "서버 미설정"', () => {
    for (const workboard of [undefined, null, {}, { serverId: null }, { serverId: 'a'.repeat(24) }, { serverUrl: '' }, { serverUrl: 7 }]) {
      expect(workboardServerText(workboard)).toEqual({ text: '서버 미설정', isAddress: false });
    }
  });
});
