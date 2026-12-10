/**
 * 작업판 상세 창의 "생성자" 줄 (#1437)
 *
 * 만든 사람은 관리자가 받는 목록에만 실린다. 창은 역할을 보지 않고 응답에 그 칸이 실려 있는가로 줄을 그린다:
 * 실려 있으면(값이 null 이어도) 줄이 있고, 실려 있지 않으면 줄이 없다.
 * 값마다 무엇을 적는지는 `utils/workboardResponseText.test.js` 가 고정한다 — 여기는 창이 그 결과를 줄로 그리는지를
 * 세 경우(이름이 실림 · null 이 실림 · 실리지 않음)로 본다. 역할마다 무엇이 실리는지는 백엔드의 테스트가 본다.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { WorkboardDetailDialog } from './WorkboardCatalogPage';

const board = { _id: 'w1', name: '시험 판', outputFormat: 'image', version: 3, serverId: { name: '그림 서버', serverType: 'ComfyUI' } };
const open = (workboard) => render(<WorkboardDetailDialog workboard={workboard} open onClose={() => {}} onSelect={() => {}} />);

describe('작업판 상세 창 — 생성자 줄', () => {
  test('만든 사람이 실린 응답은 이름을 적는다', () => {
    open({ ...board, createdBy: { _id: 'u1', nickname: '만든이' } });
    expect(screen.getByText('생성자: 만든이')).toBeInTheDocument();
  });

  test('칸은 실렸는데 값이 null 이면(계정이 없어진 판) "알 수 없음" 으로 적는다 — 줄을 빼지 않는다', () => {
    open({ ...board, createdBy: null });
    expect(screen.getByText('생성자: 알 수 없음')).toBeInTheDocument();
  });

  test('만든 사람이 실리지 않은 응답은 줄을 그리지 않는다 — 앞뒤의 서버 · 버전 줄은 그대로 있다', () => {
    open(board);
    expect(screen.queryByText(/생성자/)).toBeNull();
    expect(screen.getByText('서버: 그림 서버')).toBeInTheDocument();
    expect(screen.getByText('버전: v3')).toBeInTheDocument();
  });
});
