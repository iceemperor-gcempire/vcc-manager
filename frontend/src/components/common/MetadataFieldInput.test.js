import React from 'react';
import { render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import MetadataFieldInput from './MetadataFieldInput';

vi.mock('./MetadataPickerModal', () => ({ default: () => null }));
vi.mock('./ModelLicenseChip', () => ({ ModelLicenseLine: () => null }));

test('고정 LoRA는 이전 입력 대신 작업판 값을 표시하고 기본값이 없을 때만 선택할 수 있다', () => {
  const slot = (defaultValue) => (
    <MetadataFieldInput kind="lora" field={{ name: 'pinned_lora', defaultValue }}
      value="old.safetensors" workboardId="board" />
  );
  const { rerender } = render(slot('style.safetensors'));
  expect(screen.getByRole('textbox').value).toBe('style.safetensors');
  expect(screen.queryByRole('button')).toBeNull();
  rerender(slot(''));
  expect(screen.getByRole('textbox').value).toBe('old.safetensors');
  expect(screen.getByRole('button', { name: '선택' }).disabled).toBe(false);
});
