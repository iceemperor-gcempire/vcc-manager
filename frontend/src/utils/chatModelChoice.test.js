import { describe, test, expect } from 'vitest';
import { chosenModelFor, effectiveModel, withModelChoice, modelLabel } from './chatModelChoice';

const board = (extra = {}) => ({ _id: 'b1', model: 'board-model', canChooseModel: true, ...extra });

describe('chosenModelFor · effectiveModel', () => {
  test('고른 적이 없으면 판의 기본 모델', () => {
    expect(chosenModelFor({}, board())).toBe('');
    expect(effectiveModel({}, board())).toBe('board-model');
    expect(effectiveModel(undefined, board())).toBe('board-model');
  });

  test('판마다 따로 기억한다', () => {
    const choices = { b1: 'other-model', b2: 'third-model' };
    expect(effectiveModel(choices, board())).toBe('other-model');
    expect(effectiveModel(choices, board({ _id: 'b2' }))).toBe('third-model');
    expect(effectiveModel(choices, board({ _id: 'b3' }))).toBe('board-model');
  });

  test('모델을 고를 수 없는 판은 기억된 값이 있어도 기본 모델', () => {
    expect(chosenModelFor({ b1: 'other-model' }, board({ canChooseModel: false }))).toBe('');
    expect(effectiveModel({ b1: 'other-model' }, board({ canChooseModel: false }))).toBe('board-model');
  });

  test('기본 모델이 없는 판은 고르기 전까지 빈 값', () => {
    expect(effectiveModel({}, board({ model: '' }))).toBe('');
    expect(effectiveModel({ b1: 'other-model' }, board({ model: '' }))).toBe('other-model');
  });

  test('저장된 값이 문자열이 아니면 무시한다', () => {
    expect(chosenModelFor({ b1: { value: 'x' } }, board())).toBe('');
    expect(chosenModelFor('oops', board())).toBe('');
    expect(chosenModelFor({ b1: 'other-model' }, null)).toBe('');
  });
});

describe('withModelChoice', () => {
  test('고르면 그 판에만 기억하고 원래 맵은 바꾸지 않는다', () => {
    const before = { b2: 'third-model' };
    const after = withModelChoice(before, board(), 'other-model');
    expect(after).toEqual({ b1: 'other-model', b2: 'third-model' });
    expect(before).toEqual({ b2: 'third-model' });
  });

  test('빈 값이나 기본 모델을 고르면 기억을 지운다', () => {
    expect(withModelChoice({ b1: 'other-model' }, board(), '')).toEqual({});
    expect(withModelChoice({ b1: 'other-model' }, board(), 'board-model')).toEqual({});
  });

  test('깨진 저장값에서도 시작할 수 있다', () => {
    expect(withModelChoice('oops', board(), 'other-model')).toEqual({ b1: 'other-model' });
    expect(withModelChoice(null, null, 'other-model')).toEqual({});
  });
});

test('modelLabel — 경로가 붙은 이름은 마지막 조각만', () => {
  expect(modelLabel('folder/sub\\other-model')).toBe('other-model');
  expect(modelLabel('other-model')).toBe('other-model');
  expect(modelLabel('')).toBe('');
});
