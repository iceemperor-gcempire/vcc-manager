import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import MetadataFieldInput from './MetadataFieldInput';

vi.mock('./MetadataPickerModal', () => ({ default: ({ open, onPrimary }) => open ? <button onClick={() => onPrimary({ filename: "new.safetensors" })}>새 파일</button> : null }));
vi.mock('./ModelLicenseChip', () => ({ ModelLicenseLine: () => null }));

test('기본 LoRA가 있어도 선택값을 표시하고 변경하거나 해제한다', () => {
  const onChange = vi.fn();
  render(<MetadataFieldInput kind="lora" field={{ name: 'pinned_lora', defaultValue: 'style.safetensors' }}
    value="old.safetensors" onChange={onChange} workboardId="board" />);
  expect(screen.getByRole('textbox').value).toBe('old.safetensors');
  fireEvent.click(screen.getByRole('button', { name: '선택' }));
  fireEvent.click(screen.getByText('새 파일'));
  expect(onChange).toHaveBeenCalledWith('new.safetensors');
  fireEvent.click(screen.getByRole('button', { name: '해제' }));
  expect(onChange).toHaveBeenLastCalledWith('');
});
