import React, { useState } from 'react';
import { Button } from '@mui/material';
import { Download } from '@mui/icons-material';
import toast from 'react-hot-toast';
import { imageAPI } from '../../services/api';
import { downloadBlob } from '../../utils/download';

export default function AudioDownloadButton({ audio }) {
  const [busy, setBusy] = useState(false);
  if (!audio?._id) return null;

  const download = async () => {
    setBusy(true);
    try {
      const { data } = await imageAPI.downloadAudio(audio._id);
      downloadBlob(data, audio.originalName || 'audio');
    } catch {
      toast.error('오디오 다운로드에 실패했습니다. 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button size="small" startIcon={<Download />} onClick={download} disabled={busy}>
      {busy ? '다운로드 중' : '다운로드'}
    </Button>
  );
}
