import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { FieldBody } from './CustomFieldControl';

const field = {
  type: 'select',
  name: 'upscale_model',
  label: '업스케일 (인코딩 전)',
  options: [
    { key: '없음', value: '0' },
    { key: '2배', value: 'upscale.safetensors' },
  ],
};

function setPointer(coarse) {
  vi.stubGlobal('matchMedia', (query) => ({
    matches: coarse && query === '(pointer: coarse)',
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

afterEach(() => vi.unstubAllGlobals());

test('터치 환경에서는 기기 선택기를 열고 항목 이름 대신 모델 값을 전달한다', () => {
  setPointer(true);
  const onChange = vi.fn();
  render(<FieldBody field={field} value="0" onChange={onChange} />);
  const select = screen.getByRole('combobox', { name: field.label });
  expect(select.tagName).toBe('SELECT');
  expect(select).toHaveDisplayValue('없음');
  fireEvent.change(select, { target: { value: 'upscale.safetensors' } });
  expect(onChange).toHaveBeenCalledWith('upscale.safetensors');
});

test('터치 환경에서 빈 값과 작업판 미리보기의 비활성 상태를 유지한다', () => {
  setPointer(true);
  render(<FieldBody field={field} value="" disabled />);
  const select = screen.getByRole('combobox', { name: field.label });
  expect(select).toHaveValue('');
  expect(select).toBeDisabled();
});

test('마우스 환경은 기존 팝업에서 모델을 선택한다', () => {
  setPointer(false);
  const onChange = vi.fn();
  render(<FieldBody field={field} value="0" onChange={onChange} />);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: field.label }));
  fireEvent.click(screen.getByRole('option', { name: '2배' }));
  expect(onChange).toHaveBeenCalledWith('upscale.safetensors');
});
