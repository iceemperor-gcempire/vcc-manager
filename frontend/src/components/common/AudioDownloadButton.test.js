import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import toast from 'react-hot-toast';
import { imageAPI } from '../../services/api';
import { downloadBlob } from '../../utils/download';
import AudioViewerDialog from './AudioViewerDialog';

vi.mock('../../services/api', () => ({ imageAPI: { downloadAudio: vi.fn() } }));
vi.mock('../../utils/download', () => ({ downloadBlob: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));

test('여러 오디오 중 선택한 곡의 원본을 저장하고 오류 응답은 저장하지 않는다', async () => {
  const data = new Blob(['test'], { type: 'audio/flac' });
  imageAPI.downloadAudio.mockResolvedValueOnce({ data }).mockRejectedValueOnce(new Error());
  const audios = [{ _id: '1', originalName: 'a.mp3' }, { _id: '2', originalName: '음악.flac' }];
  render(<AudioViewerDialog open audios={audios} />);
  const [first, second] = screen.getAllByRole('button', { name: '다운로드' });
  fireEvent.click(second);
  expect(second.disabled).toBe(true);
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(data, '음악.flac'));
  expect(imageAPI.downloadAudio).toHaveBeenCalledWith('2');
  fireEvent.click(first);
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(downloadBlob).toHaveBeenCalledTimes(1);
  expect(first.disabled).toBe(false);
});
