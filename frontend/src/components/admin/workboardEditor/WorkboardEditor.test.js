import React from 'react';
import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { workboardAPI } from '../../../services/api';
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
  const fields = [
    { name: 'mode', label: '방식', type: 'select', defaultValue: 'text',
      options: [{ key: '텍스트', value: 'text' }, { key: '스케치', value: 'sketch' }] },
    { name: 'source', label: '원본', type: 'image', required: true,
      activeWhen: { field: 'mode', oneOf: ['sketch'] }, imageConfig: { maxImages: 2 },
      anchorSizeField: 'size', anchorFitField: 'fit' },
    { name: 'duration', label: '길이', type: 'number', defaultValue: 120, validation: { min: 1, max: 600 } },
    { name: 'frames', label: '프레임', type: 'number', defaultValue: null },
    { name: 'offset', label: '시작', type: 'number', defaultValue: 0 },
    { name: 'title', defaultValue: '', description: '', placeholder: '', label: '제목', type: 'string', validation: { maxLength: 80, pattern: '^.+$' } },
    { name: 'video', label: '영상', type: 'video', videoConfig: { maxVideos: 2 } },
    { name: 'sound', label: '소리', type: 'boolean', defaultValue: false, audioOfVideoField: 'video' },
  ];
  // 활성 서버 목록이 비어 있어도 관리자 상세 조회에서 받은 서버 유형은 유효하다.
  const board = {
    _id: 'board', name: '기존 판', description: '기존 설명', outputFormat: 'image',
    serverId: { _id: 'server', serverType: 'ComfyUI' }, workflowData: '{}',
    additionalInputFields: fields,
  };
  const expected = structuredClone(fields);
  workboardAPI.getByIdAdmin.mockResolvedValue({ data: { workboard: board } });
  const onSave = vi.fn();
  render(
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
});
