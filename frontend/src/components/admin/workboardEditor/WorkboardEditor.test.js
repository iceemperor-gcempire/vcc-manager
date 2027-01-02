import React from 'react';
import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { workboardAPI } from '../../../services/api';
import editorFields from './editorFields.fixture.json';
import { WorkboardEditor } from './WorkboardEditor';

vi.mock('../../../services/api', () => {
  const empty = async () => ({ data: { data: {} } });
  return {
    workboardAPI: { getByIdAdmin: vi.fn() },
    serverAPI: { getServers: empty, getDetailedModels: empty, getLoras: empty },
    groupAPI: { getAll: empty },
    promptGuideAPI: { getAll: empty },
  };
});

test.each(['기존 설명', '수정한 설명'])('저장 시 화면에 없는 규칙과 기본값도 보존한다 (#1563, %s)', async (description) => {
  const fields = structuredClone(editorFields);
  // 활성 서버 목록이 비어 있어도 관리자 상세 조회에서 받은 서버 유형은 유효하다.
  const board = {
    _id: 'board', name: '기존 판', description: '기존 설명', outputFormat: 'image',
    serverId: { _id: 'server', serverType: 'ComfyUI' }, workflowData: '{}',
    additionalInputFields: fields,
  };
  fields[0].futureRule = { enabled: false, threshold: 0 };
  const expected = structuredClone(fields);
  workboardAPI.getByIdAdmin.mockResolvedValue({ data: { workboard: board } });
  const onSave = vi.fn();
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkboardEditor workboard={board} onSave={onSave} onCancel={vi.fn()} />
    </QueryClientProvider>
  );
  const input = await screen.findByDisplayValue('기존 설명');
  if (description !== board.description) fireEvent.change(input, { target: { value: description } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSave.mock.calls[0][0]).toMatchObject({
    description, workflowData: '{}', additionalInputFields: expected,
  });
  const saved = onSave.mock.calls[0][0];
  unmount();
  workboardAPI.getByIdAdmin.mockResolvedValue({ data: { workboard: { ...board, ...saved, serverId: board.serverId } } });
  const saveAgain = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkboardEditor workboard={board} onSave={saveAgain} onCancel={vi.fn()} />
    </QueryClientProvider>
  );
  await screen.findByDisplayValue(description);
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(saveAgain).toHaveBeenCalledTimes(1));
  expect(saveAgain.mock.calls[0][0].additionalInputFields).toEqual(saved.additionalInputFields);
});
