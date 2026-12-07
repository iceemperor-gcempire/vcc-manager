/**
 * 파이프라인 단계 카드 — AI 프롬프트 늘려 쓰기 (#1212)
 *
 * 카드를 펼치면 이미지·영상 단계에만 늘려 쓰기 설정이 나오고, 켜면 텍스트 판·지침·문서 안내가 보인다.
 * 알파에서 카드를 펼칠 때 화면이 죽은 일(지역 변수가 helper 이름을 가림)이 있어 렌더 자체를 고정한다.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';

vi.mock('../../services/api', () => {
  const textBoard = { _id: 't1', name: '프롬프트 LLM', outputFormat: 'text', additionalInputFields: [{ name: 'system_prompt', label: '시스템 프롬프트', type: 'string' }] };
  return {
    workboardAPI: {
      getAll: vi.fn(async () => ({ data: { workboards: [textBoard] } })),
      getById: vi.fn(async (id) => ({ data: { workboard: id === 't1' ? textBoard : { _id: id, promptGeneratorInstructions: 'H3 세 필드로 쓴다' } } })),
    },
    pipelineAPI: {}, pipelineRunAPI: {}, projectAPI: {}, jobAPI: {}, tagAPI: {}, textAPI: {}, promptDataAPI: {},
  };
});

import { StepLaneCard, StepInputsDialog } from './PipelinePanel';
import { workboardAPI } from '../../services/api';

const renderCard = (step, props = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StepLaneCard
        step={step}
        index={1}
        isLast
        isMobile={false}
        isSelected
        onSelect={() => {}}
        onOpenInputs={() => {}}
        onOpenDocs={() => {}}
        onMovePrev={() => {}}
        onMoveNext={() => {}}
        onDelete={() => {}}
        onChangeNote={() => {}}
        onChangeInputs={() => {}}
        onToggleAutoInject={() => {}}
        onChangePromptEnhance={() => {}}
        {...props}
      />
    </QueryClientProvider>,
  );
};

const videoBoard = { _id: 'v1', name: 'H3 I2V', outputFormat: 'video', additionalInputFields: [{ name: 'first_frame', type: 'image' }] };

describe('StepLaneCard — AI 프롬프트 늘려 쓰기 (#1212)', () => {
  test('펼친 영상 단계에 늘려 쓰기 스위치가 나오고, 켜면 알린다', () => {
    const onChangePromptEnhance = vi.fn();
    renderCard({ workboardId: 'v1', workboard: videoBoard, inputs: {} }, { onChangePromptEnhance });
    const toggle = screen.getByLabelText('AI 프롬프트로 먼저 늘려 쓰기');
    fireEvent.click(toggle);
    expect(onChangePromptEnhance).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, includeImages: true }));
  });

  test('켠 단계는 텍스트 판·이미지 넘기기·지침·문서 안내를 보여 준다', async () => {
    renderCard({ workboardId: 'v1', workboard: videoBoard, inputs: {}, promptEnhance: { enabled: true, workboardId: 't1', inputs: {}, includeImages: true } });
    expect(await screen.findByRole('option', { name: '프롬프트 LLM' })).toBeInTheDocument();
    expect(screen.getByLabelText('이 단계의 이미지도 LLM 에 보여 주기')).toBeChecked();
    expect(await screen.findByText('작업판 지침 적용됨')).toBeInTheDocument();
    expect(screen.getByText(/이 단계에 연결한 문서/)).toBeInTheDocument();
    expect(screen.getByText(/AI 프롬프트: /)).toBeInTheDocument();
  });

  test('텍스트 단계에는 늘려 쓰기 설정이 없다', () => {
    renderCard({ workboardId: 't1', workboard: { _id: 't1', name: 'LLM', outputFormat: 'text', additionalInputFields: [] }, inputs: {} });
    expect(screen.queryByLabelText('AI 프롬프트로 먼저 늘려 쓰기')).toBeNull();
  });
});

// 불러온 정의에 지금 접근할 수 없는 판이 적혀 있으면 식별자만 붙어 온다 (#1437).
// 화면은 그 판을 지워진 판 · 꺼진 판처럼 적지 않고, 그 판의 상세를 다시 청하지 않는다 (거절된다)
describe('StepLaneCard — 접근할 수 없는 판 (#1437)', () => {
  const requested = () => workboardAPI.getById.mock.calls.map(([id]) => id);
  beforeEach(() => { workboardAPI.getById.mockClear(); });

  test('늘려 쓰기의 텍스트 판이 접근할 수 없는 판이면 그렇게 적고, 그 판의 상세를 청하지 않는다', async () => {
    const stepBoard = { ...videoBoard, promptGeneratorInstructions: '세 필드로 쓴다' };
    renderCard({
      workboardId: 'v1', workboard: stepBoard, inputs: {},
      promptEnhance: { enabled: true, workboardId: 'x9', workboard: { _id: 'x9' }, inputs: {}, includeImages: true },
    });
    // 고를 수 있는 판 목록이 온 뒤에도 지금 값은 "접근할 수 없는 작업판"으로 보인다 — 식별자를 그대로 적지 않는다
    expect(await screen.findByRole('option', { name: '프롬프트 LLM' })).toBeInTheDocument();
    const current = screen.getByRole('option', { name: '접근할 수 없는 작업판' });
    expect(current).toHaveValue('x9');
    expect(screen.queryByRole('option', { name: 'x9' })).toBeNull();
    expect(screen.getByText('이 텍스트 판에 접근할 수 없습니다 — 다른 판을 고르세요')).toBeInTheDocument();
    expect(screen.getByText('AI 프롬프트: 접근할 수 없는 작업판')).toBeInTheDocument();
    expect(requested()).toEqual([]);
  });

  test('다른 텍스트 판을 고르면 붙어 온 값을 지우고 알린다 — 고른 판으로 다시 읽게 된다', async () => {
    const onChangePromptEnhance = vi.fn();
    renderCard({
      workboardId: 'v1', workboard: { ...videoBoard, promptGeneratorInstructions: '' }, inputs: {},
      promptEnhance: { enabled: true, workboardId: 'x9', workboard: { _id: 'x9' }, inputs: { a: 1 }, includeImages: true },
    }, { onChangePromptEnhance });
    await screen.findByRole('option', { name: '프롬프트 LLM' });
    fireEvent.change(screen.getByLabelText('텍스트 판'), { target: { value: 't1' } });
    expect(onChangePromptEnhance).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, workboardId: 't1', workboard: undefined, inputs: {} }));
  });

  test('접근할 수 있는 텍스트 판은 예전처럼 상세를 읽는다', async () => {
    renderCard({
      workboardId: 'v1', workboard: { ...videoBoard, promptGeneratorInstructions: '' }, inputs: {},
      promptEnhance: { enabled: true, workboardId: 't1', workboard: { _id: 't1', name: '프롬프트 LLM', outputFormat: 'text' }, inputs: {}, includeImages: true },
    });
    expect(await screen.findByText('AI 프롬프트: 프롬프트 LLM')).toBeInTheDocument();
    expect(await screen.findByLabelText('시스템 프롬프트')).toBeInTheDocument();
    expect(requested()).toEqual(['t1']);
  });

  test('단계의 판이 접근할 수 없는 판이면 그렇게 적는다 — 이름을 불러오는 중이 아니다', () => {
    renderCard({ workboardId: 'w1', workboard: { _id: 'w1' }, inputs: {} });
    expect(screen.getByText('접근할 수 없는 작업판')).toBeInTheDocument();
    expect(screen.queryByText('(이름 불러오는 중)')).toBeNull();
    // 어떤 판인지 모른다 — 늘려 쓰기 설정을 그리지 않고, 판의 상세도 청하지 않는다
    expect(screen.queryByLabelText('AI 프롬프트로 먼저 늘려 쓰기')).toBeNull();
    expect(requested()).toEqual([]);
  });

  // 접힌 카드의 "입력 설정" 창 — 이름 줄도 같은 함수로 읽는다 (식별자만 실린 판의 이름 줄이 비지 않는다)
  test.each([
    ['접근할 수 없는 판', { _id: 'w1' }, '접근할 수 없는 작업판'],
    ['표시가 실린 판', { _id: 'w1', name: '영상 판', outputFormat: 'video', additionalInputFields: [] }, '영상 판'],
  ])('입력 설정 창의 이름 줄 — %s', (_label, workboard, shown) => {
    render(<StepInputsDialog open step={{ workboardId: 'w1', workboard, inputs: {} }} onClose={() => {}} onSave={() => {}} />);
    expect(screen.getByText('단계 입력 설정')).toBeInTheDocument();
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.getByText('설정 가능한 입력 필드가 없습니다.')).toBeInTheDocument();
    expect(requested()).toEqual([]);
  });
});
