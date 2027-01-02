import React, { useState, useEffect, useRef } from 'react';
import {
  Container,
  Paper,
  Typography,
  Grid,
  Autocomplete,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Button,
  Box,
  Alert,
  CircularProgress,
  Card,
  CardContent,
  CardMedia,
  IconButton,
  LinearProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  FormControlLabel,
  Switch,
  InputAdornment,
  Chip
} from '@mui/material';
import {
  Send,
  Image as ImageIcon,
  Delete,
  Add,
  ArrowBack,
  Shuffle,
  FolderOpen,
  AutoAwesome,
  AutoFixHigh,
  Storage as StorageIcon,
  ContentCopy,
  MusicNote,
  OpenInFull
} from '@mui/icons-material';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useForm, Controller, useWatch } from 'react-hook-form';
import { useDropzone } from 'react-dropzone';
import toast from 'react-hot-toast';
import { workboardAPI, jobAPI, imageAPI, promptDataAPI, userAPI, projectAPI } from '../services/api';
import { copyToClipboard } from '../utils/clipboard';
import MetadataPickerModal from '../components/common/MetadataPickerModal';
import CustomFieldControl from '../components/common/CustomFieldControl';
import { extractLoraName, insertLoraTag, insertTriggerWordWithLora } from '../utils/promptUtils';
import Pagination from '../components/common/Pagination';
import ImageSelectDialog from '../components/common/ImageSelectDialog';
import PromptEditorDialog from '../components/common/PromptEditorDialog';   // #900
import VideoSelectDialog from '../components/common/VideoSelectDialog';
import AudioSelectDialog from '../components/common/AudioSelectDialog';
import PromptGeneratorDialog from '../components/PromptGeneratorDialog';
import { MONO } from '../theme';
import { isPromptHidden } from '../utils/promptVisibility';
import { workboardServerText } from '../utils/workboardResponseText';
import { restorableAdditionalParams, storedAttachments, readContinueJobData, clearContinueJobData } from '../utils/continueJob';
import { isAttachmentType, restoreStoredAttachments, attachmentRestoreNotice } from '../utils/attachedMedia';
import { retiredReferenceNotice } from '../utils/retiredReferenceInput';
import { BRAND_GRADIENTS } from '../utils/brandGradients';
import config from '../config';
import { ATTACHMENT_FIELD_TYPES } from '../templates/capabilities';
import { useAlert } from '../components/common/ConfirmDialog';
import WorkboardFavoriteButton from '../components/common/WorkboardFavoriteButton';
import { useWorkboardFavorites } from '../hooks/useWorkboardFavorites';

function PromptDataSelectDialog({ open, onClose, onSelect }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const limit = 8;

  const { data, isLoading } = useQuery({ queryKey: ['promptDataList', page, limit, search], queryFn: () => promptDataAPI.getAll({ page, limit, search: search || undefined }), enabled: open, placeholderData: keepPreviousData });

  const promptDataList = data?.data?.data?.promptDataList || [];
  const pagination = data?.data?.data?.pagination || { total: 0, pages: 1 };

  const handleSelect = (promptData) => {
    promptDataAPI.use(promptData._id);
    onSelect(promptData);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>프롬프트 데이터 불러오기</DialogTitle>
      <DialogContent>
        <TextField
          fullWidth
          placeholder="프롬프트 검색..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          sx={{ mb: 2 }}
        />

        {isLoading ? (
          <Box display="flex" justifyContent="center" py={4}>
            <CircularProgress />
          </Box>
        ) : promptDataList.length === 0 ? (
          <Alert severity="info">
            {search ? '검색 결과가 없습니다.' : '저장된 프롬프트 데이터가 없습니다.'}
          </Alert>
        ) : (
          <>
            <Grid container spacing={2}>
              {promptDataList.map((item) => (
                <Grid item xs={12} sm={6} key={item._id}>
                  <Card
                    sx={{
                      cursor: 'pointer',
                      '&:hover': { boxShadow: 3 },
                      height: '100%'
                    }}
                    onClick={() => handleSelect(item)}
                  >
                    <Box sx={{ display: 'flex', height: '100%' }}>
                      {item.representativeImage?.url ? (
                        <CardMedia
                          component="img"
                          sx={{ width: 80, height: 80, objectFit: 'cover' }}
                          image={item.representativeImage.url}
                          alt={item.name}
                        />
                      ) : (
                        <Box
                          sx={{
                            width: 80,
                            height: 80,
                            bgcolor: 'grey.100',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                        >
                          <ImageIcon sx={{ color: 'grey.400' }} />
                        </Box>
                      )}
                      <CardContent sx={{ flex: 1, py: 1, px: 1.5 }}>
                        <Typography variant="subtitle2" noWrap>
                          {item.name}
                        </Typography>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden'
                          }}
                        >
                          {item.prompt}
                        </Typography>
                      </CardContent>
                    </Box>
                  </Card>
                </Grid>
              ))}
            </Grid>

            {pagination.pages > 1 && (
              <Box mt={2}>
                <Pagination
                  currentPage={page}
                  totalPages={pagination.pages}
                  totalItems={pagination.total}
                  onPageChange={setPage}
                />
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>취소</Button>
      </DialogActions>
    </Dialog>
  );
}

function activeInputFields(fields, params) {
  return fields.filter(({ activeWhen }) => {
    if (!activeWhen) return true;
    const value = params?.[activeWhen.field] ?? fields.find((f) => f.name === activeWhen.field)?.defaultValue;
    return activeWhen.oneOf.includes(String(value?.value ?? value));
  });
}

// 사용자 정의 이미지 입력 필드 컴포넌트 — 작업 절차 실행 화면(#953)도 같은 컴포넌트를 쓴다
export function CustomImageField({ field, value, onChange, maxImages = 1, isComfyUI = false, omitConditioned = false }) {
  const alert = useAlert();
  const [selectedImages, setSelectedImages] = useState(value || []);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    if (value && Array.isArray(value) && value.length > 0) {
      const hasValidImages = value.every(item => item.imageId && item.image?.url);
      if (hasValidImages && selectedImages.length === 0) {
        setSelectedImages(value);
      }
    }
  }, [value]);

  const handleRemove = (imageId) => {
    const updated = selectedImages.filter(img => img.imageId !== imageId);
    setSelectedImages(updated);
    onChange(updated);
  };

  const handleNewUpload = async (files) => {
    if (files.length === 0) return;
    
    try {
      const uploadPromises = files.map(async (file) => {
        const formData = new FormData();
        formData.append('image', file);
        const response = await imageAPI.upload(formData);
        return response.data.image;
      });

      const uploadedImgs = await Promise.all(uploadPromises);
      const newSelections = uploadedImgs.map(image => ({
        imageId: image._id,
        image: image
      }));

      const remainingSlots = maxImages - selectedImages.length;
      const toAdd = newSelections.slice(0, remainingSlots);
      
      const updated = [...selectedImages, ...toAdd];
      setSelectedImages(updated);
      onChange(updated);
      toast.success(`${toAdd.length}개 이미지 업로드 완료`);
    } catch (error) {
      await alert({ title: '이미지 업로드 실패', severity: 'error',
        description: error.response?.data?.message || '알 수 없는 오류로 업로드하지 못했습니다.' });
    }
  };

  const handleGallerySelect = (selected) => {
    let updated;
    if (Array.isArray(selected)) {
      updated = selected.map(item => ({
        imageId: item.imageId,
        image: item.image
      }));
    } else {
      updated = [{
        imageId: selected.imageId,
        image: selected.image
      }];
    }
    setSelectedImages(updated);
    onChange(updated);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: { 'image/*': ['.jpeg', '.jpg', '.png', '.webp'] },
    // 필터에 걸린 파일이 소리 없이 사라지지 않게 한다 (#842) — 이전에는 아무 표시가 없었다
    onDropRejected: (rejected) => alert({ title: '첨부할 수 없는 파일입니다', severity: 'error',
      description: `${rejected.map((r) => r.file.name).join(', ')} — JPEG·PNG·WebP 이미지만 첨부할 수 있습니다.` }),
    maxFiles: maxImages - selectedImages.length,
    disabled: selectedImages.length >= maxImages,
    onDrop: handleNewUpload
  });

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="subtitle2">
          {field.label} ({selectedImages.length}/{maxImages})
        </Typography>
        <Button
          variant="outlined"
          onClick={() => setDialogOpen(true)}
          startIcon={<ImageIcon />}
        >
          갤러리에서 선택
        </Button>
      </Box>

      {field.description && (
        <Typography variant="caption" color="text.secondary" display="block" mb={1}>
          {field.description}
        </Typography>
      )}

      {selectedImages.length === 0 ? (
        <Box
          {...getRootProps()}
          sx={{
            border: '2px dashed',
            borderColor: isDragActive ? 'primary.main' : 'grey.300',
            borderRadius: 1,
            p: 3,
            textAlign: 'center',
            cursor: 'pointer',
            bgcolor: isDragActive ? 'primary.light' : 'grey.50'
          }}
        >
          <input {...getInputProps()} />
          <ImageIcon sx={{ fontSize: 48, color: 'grey.400', mb: 1 }} />
          <Typography variant="body2" color="text.secondary">
            이미지를 드래그하거나 클릭하여 업로드
          </Typography>
          <Typography variant="caption" color="text.secondary">
            최대 {maxImages}장
          </Typography>
          {/* 조건부 생략(_vcc.omitInputsUnless, #771) 대상이면 흰 이미지가 모델에 도달하지 않는다.
              입력 키가 제거되어 상류 LoadImage 가 고아가 되기 때문 — 안내를 사실에 맞춘다 (#774) */}
          {isComfyUI && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              {omitConditioned
                ? '첨부하지 않으면 이 항목은 사용되지 않습니다'
                : '미첨부 시 1024×1024 흰색 이미지가 자동으로 사용됩니다'}
            </Typography>
          )}
        </Box>
      ) : (
        <Grid container spacing={1}>
          {selectedImages.map((item, index) => (
            <Grid item xs={6} sm={4} key={index}>
              <Card sx={{ position: 'relative' }}>
                <CardMedia
                  component="img"
                  image={item.image.url}
                  alt={`Image ${index + 1}`}
                  sx={{
                    height: 150,
                    objectFit: 'contain',
                    bgcolor: 'grey.100'
                  }}
                />
                <IconButton aria-label="삭제"
                  size="small"
                  onClick={() => handleRemove(item.imageId)}
                  sx={{
                    position: 'absolute',
                    top: 4,
                    right: 4,
                    bgcolor: 'rgba(255,255,255,0.9)',
                    '&:hover': { bgcolor: 'rgba(255,255,255,1)' }
                  }}
                >
                  <Delete fontSize="small" />
                </IconButton>
              </Card>
            </Grid>
          ))}
          {selectedImages.length < maxImages && (
            <Grid item xs={6} sm={4}>
              <Box
                {...getRootProps()}
                sx={{
                  height: 150,
                  border: '2px dashed',
                  borderColor: 'grey.300',
                  borderRadius: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  bgcolor: 'grey.50',
                  '&:hover': { borderColor: 'primary.main', bgcolor: 'grey.100' }
                }}
              >
                <input {...getInputProps()} />
                <Add sx={{ color: 'grey.400', fontSize: 32 }} />
              </Box>
            </Grid>
          )}
        </Grid>
      )}

      <ImageSelectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSelect={handleGallerySelect}
        title={`${field.label} 선택`}
        multiple={maxImages > 1}
        maxImages={maxImages}
        initialSelected={selectedImages.map(item => ({
          imageId: item.imageId,
          image: item.image
        }))}
      />
    </Box>
  );
}

// "소리도 참조" 스위치 (#859) — audioOfVideoField 로 선언된 boolean 필드 전용 래퍼.
// 짝지어진 video 필드의 첨부물에 오디오 트랙이 없으면(hasAudio === false) 스위치를 끄고
// 비활성화한다. hasAudio 미상(구 레코드)은 허용 — 서버 제출 가드가 최종 백스톱.
function VideoAudioToggleField({ field, control, name, setValue }) {
  const pairedValue = useWatch({ control, name: `additionalParams.${field.audioOfVideoField}` });
  const first = Array.isArray(pairedValue) ? pairedValue[0] : pairedValue;
  const noAudio = first?.video?.metadata?.hasAudio === false;

  useEffect(() => {
    if (noAudio) setValue(name, false);
  }, [noAudio, name, setValue]);

  const effectiveField = noAudio
    ? { ...field, description: '첨부한 영상에 오디오 트랙이 없어 사용할 수 없습니다' }
    : field;
  return <CustomFieldControl field={effectiveField} control={control} name={name} disabled={noAudio} />;
}

// 참조 비디오 필드 (#753) — CustomImageField 와 대칭. MiniMax H3 등 비디오 참조 워크플로우용.
export function CustomVideoField({ field, value, onChange, maxVideos = 1 }) {
  const alert = useAlert();
  const [selectedVideos, setSelectedVideos] = useState(value || []);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    if (value && Array.isArray(value) && value.length > 0) {
      const hasValidVideos = value.every(item => item.videoId && item.video?.url);
      if (hasValidVideos && selectedVideos.length === 0) {
        setSelectedVideos(value);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const handleRemove = (videoId) => {
    const updated = selectedVideos.filter(v => v.videoId !== videoId);
    setSelectedVideos(updated);
    onChange(updated);
  };

  const handleNewUpload = async (files) => {
    if (files.length === 0) return;

    try {
      const uploadPromises = files.map(async (file) => {
        const formData = new FormData();
        formData.append('video', file);
        const response = await imageAPI.uploadVideo(formData);
        return response.data.video;
      });

      const uploadedVideos = await Promise.all(uploadPromises);
      const newSelections = uploadedVideos.map(video => ({
        videoId: video._id,
        video
      }));

      const remainingSlots = maxVideos - selectedVideos.length;
      const toAdd = newSelections.slice(0, remainingSlots);

      const updated = [...selectedVideos, ...toAdd];
      setSelectedVideos(updated);
      onChange(updated);
      toast.success(`${toAdd.length}개 비디오 업로드 완료`);
    } catch (error) {
      await alert({ title: '비디오 업로드 실패', severity: 'error',
        description: error.response?.data?.message || '알 수 없는 오류로 업로드하지 못했습니다.' });
    }
  };

  const handleGallerySelect = (selected) => {
    const updated = Array.isArray(selected) ? selected : [selected];
    setSelectedVideos(updated);
    onChange(updated);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: { 'video/*': ['.mp4', '.webm', '.mov', '.mkv'] },   // MKV 는 서버가 mp4 로 재포장 (#844)
    onDropRejected: (rejected) => alert({ title: '첨부할 수 없는 파일입니다', severity: 'error',
      description: `${rejected.map((r) => r.file.name).join(', ')} — MP4·WebM·MOV·MKV 영상만 첨부할 수 있습니다.` }),
    maxFiles: maxVideos - selectedVideos.length,
    disabled: selectedVideos.length >= maxVideos,
    onDrop: handleNewUpload
  });

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="subtitle2">
          {field.label} ({selectedVideos.length}/{maxVideos})
        </Typography>
        <Button
          variant="outlined"
          onClick={() => setDialogOpen(true)}
          startIcon={<ImageIcon />}
        >
          갤러리에서 선택
        </Button>
      </Box>

      {field.description && (
        <Typography variant="caption" color="text.secondary" display="block" mb={1}>
          {field.description}
        </Typography>
      )}

      {selectedVideos.length === 0 ? (
        <Box
          {...getRootProps()}
          sx={{
            border: '2px dashed',
            borderColor: isDragActive ? 'primary.main' : 'grey.300',
            borderRadius: 1,
            p: 3,
            textAlign: 'center',
            cursor: 'pointer',
            bgcolor: isDragActive ? 'primary.light' : 'grey.50'
          }}
        >
          <input {...getInputProps()} />
          <Typography variant="body2" color="text.secondary">
            비디오를 드래그하거나 클릭하여 업로드 (MP4/WebM/MOV/MKV)
          </Typography>
          <Typography variant="caption" color="text.secondary">
            최대 {maxVideos}개
          </Typography>
        </Box>
      ) : (
        <Grid container spacing={1}>
          {selectedVideos.map((item, index) => (
            <Grid item xs={12} sm={6} key={index}>
              <Card sx={{ position: 'relative' }}>
                <Box
                  component="video"
                  src={item.video.url}
                  poster={item.video.thumbnailUrl || undefined}
                  controls
                  muted
                  sx={{
                    width: '100%',
                    height: 180,
                    objectFit: 'contain',
                    bgcolor: 'grey.900'
                  }}
                />
                <IconButton aria-label="삭제"
                  size="small"
                  onClick={() => handleRemove(item.videoId)}
                  sx={{
                    position: 'absolute',
                    top: 4,
                    right: 4,
                    bgcolor: 'rgba(255,255,255,0.9)',
                    '&:hover': { bgcolor: 'rgba(255,255,255,1)' }
                  }}
                >
                  <Delete fontSize="small" />
                </IconButton>
              </Card>
            </Grid>
          ))}
        </Grid>
      )}

      <VideoSelectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSelect={handleGallerySelect}
        title={`${field.label} 선택`}
        multiple={maxVideos > 1}
        maxVideos={maxVideos}
      />
    </Box>
  );
}

// 참조 오디오 필드 (#772) — CustomVideoField 와 대칭.
// 오디오는 썸네일이 없어 카드 대신 파일명 + 인라인 플레이어로 보여준다.
export function CustomAudioField({ field, value, onChange, maxAudios = 1 }) {
  const alert = useAlert();
  const [selectedAudios, setSelectedAudios] = useState(value || []);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    if (value && Array.isArray(value) && value.length > 0) {
      const hasValidAudios = value.every(item => item.audioId && item.audio?.url);
      if (hasValidAudios && selectedAudios.length === 0) {
        setSelectedAudios(value);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const handleRemove = (audioId) => {
    const updated = selectedAudios.filter(a => a.audioId !== audioId);
    setSelectedAudios(updated);
    onChange(updated);
  };

  const handleNewUpload = async (files) => {
    if (files.length === 0) return;

    try {
      const uploadPromises = files.map(async (file) => {
        const formData = new FormData();
        formData.append('audio', file);
        const response = await imageAPI.uploadAudio(formData);
        return response.data.audio;
      });

      const uploadedAudios = await Promise.all(uploadPromises);
      const newSelections = uploadedAudios.map(audio => ({
        audioId: audio._id,
        audio
      }));

      const remainingSlots = maxAudios - selectedAudios.length;
      const toAdd = newSelections.slice(0, remainingSlots);

      const updated = [...selectedAudios, ...toAdd];
      setSelectedAudios(updated);
      onChange(updated);
      toast.success(`${toAdd.length}개 오디오 업로드 완료`);
    } catch (error) {
      await alert({ title: '오디오 업로드 실패', severity: 'error',
        description: error.response?.data?.message || '알 수 없는 오류로 업로드하지 못했습니다.' });
    }
  };

  const handleGallerySelect = (selected) => {
    const updated = Array.isArray(selected) ? selected : [selected];
    setSelectedAudios(updated);
    onChange(updated);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: { 'audio/*': ['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac'] },
    onDropRejected: (rejected) => alert({ title: '첨부할 수 없는 파일입니다', severity: 'error',
      description: `${rejected.map((r) => r.file.name).join(', ')} — MP3·WAV·FLAC·OGG·M4A·AAC 오디오만 첨부할 수 있습니다.` }),
    maxFiles: maxAudios - selectedAudios.length,
    disabled: selectedAudios.length >= maxAudios,
    onDrop: handleNewUpload
  });

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="subtitle2">
          {field.label} ({selectedAudios.length}/{maxAudios})
        </Typography>
        <Button
          variant="outlined"
          onClick={() => setDialogOpen(true)}
          startIcon={<MusicNote />}
        >
          갤러리에서 선택
        </Button>
      </Box>

      {field.description && (
        <Typography variant="caption" color="text.secondary" display="block" mb={1}>
          {field.description}
        </Typography>
      )}

      {selectedAudios.length === 0 ? (
        <Box
          {...getRootProps()}
          sx={{
            border: '2px dashed',
            borderColor: isDragActive ? 'primary.main' : 'grey.300',
            borderRadius: 1,
            p: 3,
            textAlign: 'center',
            cursor: 'pointer',
            bgcolor: isDragActive ? 'primary.light' : 'grey.50'
          }}
        >
          <input {...getInputProps()} />
          <Typography variant="body2" color="text.secondary">
            오디오를 드래그하거나 클릭하여 업로드 (MP3/WAV/FLAC/OGG/M4A/AAC)
          </Typography>
          <Typography variant="caption" color="text.secondary">
            최대 {maxAudios}개
          </Typography>
        </Box>
      ) : (
        <Grid container spacing={1}>
          {selectedAudios.map((item, index) => (
            <Grid item xs={12} key={index}>
              <Card sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1 }}>
                <MusicNote fontSize="small" color="action" />
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography variant="body2" noWrap>
                    {item.audio?.originalName || '오디오'}
                  </Typography>
                  <Box
                    component="audio"
                    controls
                    preload="none"
                    src={item.audio?.url}
                    sx={{ width: '100%', height: 32, mt: 0.5 }}
                  />
                </Box>
                <IconButton aria-label="삭제" size="small" onClick={() => handleRemove(item.audioId)}>
                  <Delete fontSize="small" />
                </IconButton>
              </Card>
            </Grid>
          ))}
        </Grid>
      )}

      <AudioSelectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSelect={handleGallerySelect}
        title={`${field.label} 선택`}
        multiple={maxAudios > 1}
        maxAudios={maxAudios}
      />
    </Box>
  );
}

// 출력 형식별 명사 (#805) — 토스트 문구용
const OUTPUT_NOUN = { image: '이미지', video: '동영상', audio: '오디오', text: '텍스트' };

// 반칸(sm=6) 이 아니라 한 줄을 다 쓰는 필드 (#816).
// 첨부형은 미리보기 때문에, 텍스트는 여러 줄 입력이라 좁으면 쓰기 어렵다.
const FULL_WIDTH_FIELD_TYPES = [...ATTACHMENT_FIELD_TYPES, 'string'];

// 64비트 부호없는 정수 범위에서 랜덤 시드 생성
const generateRandomSeed = () => {
  // ComfyUI는 64비트 부호없는 정수를 사용 (음수 불가)
  // JavaScript의 안전한 정수 범위 내에서 생성 (0 ~ Number.MAX_SAFE_INTEGER)
  return Math.floor(Math.random() * (Number.MAX_SAFE_INTEGER + 1));
};

function ImageGeneration() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const favorites = useWorkboardFavorites();   // 헤더의 즐겨찾기 별 (#1216)
  const [searchParams, setSearchParams] = useSearchParams();
  const projectId = searchParams.get('projectId');
  const [generating, setGenerating] = useState(false);
  const [randomSeed, setRandomSeed] = useState(true);
  const [seedValue, setSeedValue] = useState(generateRandomSeed);
  const [loraModalOpen, setLoraModalOpen] = useState(false);
  const [promptDataDialogOpen, setPromptDataDialogOpen] = useState(false);
  // 프롬프트 크게 편집 (#900) — 'prompt' | 'negativePrompt' | null
  const [promptEditorField, setPromptEditorField] = useState(null);
  const [promptGeneratorDialogOpen, setPromptGeneratorDialogOpen] = useState(false);
  const [continuedTags, setContinuedTags] = useState([]);
  const initializedRef = useRef(null);
  const promptInputRef = useRef(null);

  const { data: projectList, isLoading: loadingProjects, isError: projectListFailed } = useQuery({
    queryKey: ['projects', 'generation'],
    queryFn: () => projectAPI.getAll({}),
  });
  const projects = projectList?.data?.data?.projects || [];
  const selected = projects.find((project) => project._id === projectId);
  // 목록 밖의 프로젝트를 직접 연 경우에도 원래 선택을 유지한다.
  const { data: projectData, isError: invalidProject } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectAPI.getById(projectId), enabled: !!projectId && !loadingProjects && !selected });
  const projectContext = selected || projectData?.data?.data?.project
    || (projectId ? { _id: projectId, name: invalidProject ? '사용할 수 없는 프로젝트' : '프로젝트 확인 중…' } : null);
  const chooseProject = (_, project) => {
    const next = new URLSearchParams(searchParams);
    if (project) next.set('projectId', project._id);
    else next.delete('projectId');
    setSearchParams(next, { replace: true });
  };

  const handleCopyWorkboardId = async () => {
    if (!workboardData?._id) return;

    try {
      await copyToClipboard(workboardData._id);
      toast.success('작업판 ID를 복사했습니다.');
    } catch (error) {
      toast.error('작업판 ID 복사에 실패했습니다.');
    }
  };

  const handleLoraModalOpen = () => {
    setLoraModalOpen(true);
  };

  const handleLoraModalClose = () => {
    setLoraModalOpen(false);
  };

  // F2: handleModelModalOpen / handleCheckpointModelSelect 제거 — customField (type=baseModel) 가 picker 통합

  // LoRA 모달에서 프롬프트 변경 핸들러
  const handlePromptChangeFromLora = (newPrompt) => {
    setValue('prompt', newPrompt, { shouldValidate: true, shouldDirty: true });
  };

  // MetadataPickerModal (LoRA, prompt-insert 모드) 의 onPrimary — LoRA 태그를 프롬프트 커서 위치에 삽입.
  const handleAddLoraToPrompt = (lora) => {
    const filename = lora.filename || lora;
    const currentPrompt = getValues('prompt') || '';
    const cursorPosition = promptInputRef?.current?.selectionStart ?? currentPrompt.length;
    const result = insertLoraTag(currentPrompt, filename, cursorPosition);

    if (!result.added) {
      const displayName = lora.civitai?.name || extractLoraName(filename);
      toast(`"${displayName}" LoRA가 이미 프롬프트에 있습니다.`);
      return;
    }

    handlePromptChangeFromLora(result.newPrompt);

    setTimeout(() => {
      if (promptInputRef?.current) {
        promptInputRef.current.focus();
        promptInputRef.current.setSelectionRange(result.newCursorPosition, result.newCursorPosition);
      }
    }, 0);

    const displayName = lora.civitai?.name || extractLoraName(filename);
    toast.success(`${displayName} LoRA가 프롬프트에 추가되었습니다.`);
  };

  // 트리거 워드 chip 클릭 — 프롬프트에 삽입 (LoRA 태그도 자동 추가)
  const handleInsertTriggerWord = (word, lora) => {
    const cursorPosition = promptInputRef?.current?.selectionStart;
    const result = insertTriggerWordWithLora(getValues('prompt') || '', word, lora.filename, cursorPosition);

    if (!result.addedTrigger && !result.addedLora) {
      toast(`"${word}"가 이미 프롬프트에 있습니다.`);
      return;
    }

    handlePromptChangeFromLora(result.newPrompt);

    setTimeout(() => {
      if (promptInputRef?.current) promptInputRef.current.focus();
    }, 0);

    if (result.addedLora && result.addedTrigger) {
      toast.success(`"${word}" + LoRA 태그가 프롬프트에 추가되었습니다.`);
    } else if (result.addedTrigger) {
      toast.success(`"${word}"가 프롬프트에 추가되었습니다.`);
    } else if (result.addedLora) {
      toast.success('LoRA 태그가 프롬프트에 추가되었습니다.');
    }
  };

  const handlePromptDataSelect = (promptData) => {
    setValue('prompt', promptData.prompt || '', { shouldValidate: true, shouldDirty: true });
    setValue('negativePrompt', promptData.negativePrompt || '');
    if (promptData.seed) {
      setSeedValue(promptData.seed);
      setRandomSeed(false);
    }

    // 대표 이미지가 있고, 작업판에 이미지 필드가 있으면 자동 첨부
    if (promptData.representativeImage?.imageId && workboardData?.additionalInputFields) {
      const imageField = workboardData.additionalInputFields.find(f => f.type === 'image');
      if (imageField) {
        const currentValue = getValues(`additionalParams.${imageField.name}`);
        if (!currentValue || currentValue.length === 0) {
          const { imageId, imageType, url } = promptData.representativeImage;
          setValue(`additionalParams.${imageField.name}`, [{
            imageId,
            image: { _id: imageId, imageType, url }
          }]);
        }
      }
    }

    toast.success(`프롬프트 "${promptData.name}" 불러옴`);
  };

  const handleGeneratedPromptApply = (generatedPrompt) => {
    setValue('prompt', generatedPrompt, { shouldValidate: true, shouldDirty: true });
    toast.success('AI 생성 프롬프트가 적용되었습니다');
  };

  const { control, handleSubmit, setValue, reset, getValues, watch, formState: { errors } } = useForm({
    mode: 'onChange',
    shouldUnregister: false,
    shouldFocusError: true
  });

  const { data: workboard, isLoading, error } = useQuery({ queryKey: ['workboard', id], queryFn: () => workboardAPI.getById(id) });

  // 사용자 설정 가져오기
  const { data: profileData } = useQuery({ queryKey: ['userProfile'], queryFn: () => userAPI.getProfile() });
  const userPreferences = profileData?.data?.user?.preferences || {};

  // 프롬프트의 <lora:이름:가중치> 태그 → 칩 표시용 파싱 (#552, 목업 06)
  const watchedPrompt = watch('prompt') || '';
  const promptLoras = React.useMemo(() => {
    const out = [];
    for (const m of watchedPrompt.matchAll(/<lora:([^:>]+):([0-9.]+)>/g)) {
      out.push({ tag: m[0], name: m[1], weight: m[2] });
    }
    return out;
  }, [watchedPrompt]);

  const handleRemoveLoraTag = (tag) => {
    const next = watchedPrompt
      .replace(tag, '')
      .replace(/,\s*,/g, ',')
      .replace(/(^\s*,\s*)|(\s*,\s*$)/g, '')
      .replace(/[ \t]{2,}/g, ' ');
    setValue('prompt', next, { shouldDirty: true });
  };

  // 대기 큐 — 우측 레일 표시 (#552)
  const { data: queueStatsData } = useQuery({ queryKey: ['queueStats'], queryFn: jobAPI.getQueueStats,
    refetchInterval: config.monitoring.queueStatusInterval, });
  const qs = queueStatsData?.data?.stats;
  const queueStatsText = qs ? `대기 ${qs.waiting ?? 0} · 진행 ${qs.active ?? 0}` : '—';

  const generateMutation = useMutation({ mutationFn: jobAPI.create,
      onSuccess: (data) => {
        // 출력 형식에 맞춘 문구 (#805) — 오디오 작업판에서도 "이미지" 라고 뜨던 것
        toast.success(`${OUTPUT_NOUN[workboardData?.outputFormat] || '이미지'} 생성 작업이 시작되었습니다`);
        queryClient.invalidateQueries({ queryKey: ['history'] });
        navigate('/jobs');
      },
      onError: (error) => {
        toast.error('작업 생성 실패: ' + error.message);
      } });

  const workboardData = workboard?.data?.workboard;
  const fields = workboardData?.additionalInputFields || [];
  const conditional = fields.some((field) => field.activeWhen);
  const params = conditional ? watch('additionalParams') : undefined;
  const visible = activeInputFields(fields, params);
  const isComfyUIWorkboard = workboardData?.serverId?.serverType === 'ComfyUI';
  // 워크플로가 실제로 쓰는 내장 입력 (#820). 백엔드가 계산해 내려준다.
  // 예전 작업판(필드 미제공)은 전부 표시 — 감추는 쪽이 안전한 기본값이 아니다.
  const supportedInputs = workboardData?.supportedInputs
    || { prompt: true, negativePrompt: true, seed: true, lora: isComfyUIWorkboard };
  // 워크플로가 프롬프트를 쓰지 않는 ComfyUI 판은 프롬프트 칸을 숨기고 비워서 생성한다 (#1035)
  const promptHidden = isPromptHidden({ serverType: workboardData?.serverId?.serverType, supportedInputs: workboardData?.supportedInputs });
  const showPromptCard = !promptHidden || supportedInputs.lora || supportedInputs.negativePrompt || supportedInputs.seed;

  // 계속하기로 넘어온 입력 — 이 작업판의 것일 때만 쓴다. 지금 계정이 둔 것만 읽힌다 (#1417).
  // 여기서는 읽기만 하고, 폼에 옮기는 그때 지운다 (아래 초기화)
  const continueData = React.useMemo(() => {
    if (!workboardData?._id) return null;
    const stored = readContinueJobData();
    return stored && stored.workboardId === workboardData._id ? stored : null;
  }, [workboardData?._id]);

  // #1613 이전 채팅 작업에서 부정 칸과 다른 마지막 줄은 사용자가 확인한 뒤에만 옮긴다.
  const lastLine = continueData?.fromChatImage && watchedPrompt === continueData.inputData?.prompt
    ? watchedPrompt.trimEnd().lastIndexOf('\n') : -1;
  const moveLastLine = () => {
    const current = (getValues('negativePrompt') || '').trimEnd();
    const tail = watchedPrompt.slice(lastLine + 1).trim();
    setValue('negativePrompt', [current, tail].filter(Boolean).join('\n'), { shouldDirty: true });
    setValue('prompt', watchedPrompt.slice(0, lastLine).trimEnd(), { shouldDirty: true });
  };

  // 저장된 입력의 첨부는 그대로 옮기지 않는다 (#1419) — 적힌 id 로 미디어를 다시 찾아, 찾은 것으로만 첨부 칸을 채운다.
  // 찾아 올 때까지 폼을 열지 않고 기다렸다가 다른 값과 함께 한 번에 채운다: 첨부 칸이 그리는 목록과 폼이 보내는 목록이 같게
  const continuedAttachments = React.useMemo(
    () => (continueData ? storedAttachments({ inputData: continueData.inputData, fields: workboardData?.additionalInputFields }) : {}),
    [continueData, workboardData?._id]
  );
  const hasContinuedAttachments = Object.keys(continuedAttachments).length > 0;
  const attachmentRestore = useQuery({
    queryKey: ['continueAttachments', workboardData?._id, continuedAttachments],
    queryFn: () => restoreStoredAttachments(continuedAttachments),
    enabled: hasContinuedAttachments,
    staleTime: Infinity,   // 이 계속하기에 한 번 읽는다
    gcTime: 0,
  });
  const awaitingAttachments = hasContinuedAttachments && attachmentRestore.isPending;

  // 작업판 데이터가 로드되면 선택 필드들의 기본값 설정
  useEffect(() => {

    if (workboardData) {
      // 이미 초기화된 작업판이면 스킵 (중복 초기화 방지)
      if (initializedRef.current === workboardData._id) {
        return;
      }
      // 계속하기의 첨부를 찾는 중이면 기다린다 (#1419) — 조회가 끝나면(실패로 끝나도) 이 효과가 다시 돈다
      if (awaitingAttachments) {
        return;
      }

      let jobInputData = null;

      let lastGeneratedMedia = null;
      let prevOutputFormat = null; // 이전 작업의 출력 타입 (#673 — base_model prefill 조건 판단용)
      let sameWorkboardContinue = false; // #762 — 같은 작업판 계속하기 여부

      if (continueData) {
        jobInputData = continueData.inputData;
        lastGeneratedMedia = continueData.lastGeneratedMedia || null;
        prevOutputFormat = continueData.prevOutputFormat || null; // #673
        sameWorkboardContinue = continueData.sameWorkboard === true; // #762
        clearContinueJobData(); // 폼에 옮기는 지금 지운다
      }

      // 초기화 완료 표시
      initializedRef.current = workboardData._id;

      if (jobInputData) {
        // 스마트 필드 매칭: 작업판에 존재하는 필드만 적용
        const safeSetValue = (fieldName, value) => {
          try {
            if (value !== undefined && value !== null) {
              setValue(fieldName, value);
            }
          } catch (error) {
            console.warn(`Failed to set value for field ${fieldName}:`, error);
          }
        };

        // #673: 이전 작업의 base_model 을 prefill 할지 결정 — 단, #673 의 조건은 **다른 작업판으로
        // 이어가기(크로스)** 안전장치다. 같은 작업판 계속하기는 히스토리의 모델이 이 작업판에서
        // 선택됐던 유효값이므로 기본값보다 항상 우선 복원한다 (#762 — 기본값이 실사용 모델을 덮던 회귀).
        //  크로스: ① 출력 타입이 다르면 skip  ② 작업판에 base_model 기본값이 있으면 skip  ③ 그 외 prefill
        const bmField = (workboardData.additionalInputFields || []).find((f) => f.type === 'baseModel');
        const bmHasDefault = bmField && bmField.defaultValue !== undefined && bmField.defaultValue !== null && bmField.defaultValue !== '';
        const allowBaseModelPrefill = sameWorkboardContinue
          || (!(prevOutputFormat && prevOutputFormat !== workboardData.outputFormat) && !bmHasDefault);

        // F2: 기본 필드 (prompt, negativePrompt) 만 직접 매핑 — aiModel/imageSize 등은 customField 가 처리.
        // legacy job 의 {key,value} 객체 값도 그대로 set 됨 (Controller 가 value 만 추출). 이전 매칭 로직은
        // baseInputFields 의 옵션 풀에 의존했는데, F2 에서 풀이 제거되어 단순화.
        if (jobInputData.prompt) {
          safeSetValue('prompt', jobInputData.prompt);
        }
        // 빈 문자열도 그 작업의 값이다 (#1262) — 칸을 비우고 만든 작업을 이어받을 때 칸을 비운 채로 둔다.
        // 값을 넣지 않으면 폼이 부정 프롬프트를 아예 보내지 않아 서버가 판의 기본 부정 프롬프트를 쓴다.
        // 부정 프롬프트 기록이 없는 옛 작업(API 가 생략해 만든 것 등)만 판 기본값으로 돈다.
        if (typeof jobInputData.negativePrompt === 'string') {
          safeSetValue('negativePrompt', jobInputData.negativePrompt);
        }
        // 칸 값 복원 — 이 작업판에 그 이름의 칸이 있을 때만 (#1304). 옛 작업의 최상위 값(aiModel · imageSize 등)도 같은 규칙.
        const restored = restorableAdditionalParams({
          inputData: jobInputData,
          fields: workboardData.additionalInputFields,
          allowBaseModelPrefill,
        });
        Object.entries(restored.values).forEach(([k, v]) => safeSetValue(`additionalParams.${k}`, v));

        // 추가 파라미터 매칭
        if (jobInputData.additionalParams && workboardData.additionalInputFields) {
          Object.keys(jobInputData.additionalParams).forEach(paramKey => {
            const field = workboardData.additionalInputFields.find(f => f.name === paramKey);
            if (field) {
              const inputValue = jobInputData.additionalParams[paramKey];

              // select 타입의 경우 키-값 매칭
              if (field.type === 'select' && field.options) {
                let matchedValue = null;

                const previous = inputValue?.value ?? inputValue;
                if (typeof previous === 'boolean') {
                  // 스위치에서 선택 칸으로 바뀐 판도 기존 OFF를 복원한다.
                  matchedValue = field.options.find(option => option.value === String(previous))?.value;
                } else if (inputValue && typeof inputValue === 'object' && inputValue.value) {
                  // 키-값 객체인 경우, 먼저 값으로 매칭
                  matchedValue = field.options.find(option => option.value === inputValue.value)?.value;

                  // 값 매칭 실패 시 키로 매칭
                  if (!matchedValue) {
                    matchedValue = field.options.find(option => option.key === inputValue.key)?.value;
                  }
                } else if (typeof inputValue === 'string') {
                  // 문자열인 경우, 먼저 값으로 매칭
                  matchedValue = field.options.find(option => option.value === inputValue)?.value;

                  // 값 매칭 실패 시 키로 매칭
                  if (!matchedValue) {
                    matchedValue = field.options.find(option => option.key === inputValue)?.value;
                  }
                }

                if (matchedValue) {
                  safeSetValue(`additionalParams.${paramKey}`, matchedValue);
                } else {
                  console.warn(`Option ${JSON.stringify(inputValue)} not found for field ${paramKey}, using default`);
                  safeSetValue(`additionalParams.${paramKey}`, field.defaultValue || field.options[0]?.value);
                }
              } else if (field.type === 'baseModel' && !allowBaseModelPrefill) {
                // #673 비호환/기본값 → 이전 base_model 안 가져옴 (작업판 기본값/빈값 유지)
              } else if (isAttachmentType(field.type)) {
                // 첨부 칸에는 저장된 값을 옮기지 않는다 (#1419) — 아래에서, 지금 찾은 미디어로만 채운다
              } else {
                // 다른 타입의 경우 그대로 사용
                safeSetValue(`additionalParams.${paramKey}`, inputValue);
              }
            } else {
              console.warn(`Field ${paramKey} not found in workboard, skipping`);
            }
          });
        }

        // 첨부 칸 — 저장된 입력에 적힌 id 로 지금 찾은 미디어 (#1419). 찾지 못한 첨부는 여기 없다.
        // 폼의 첨부 칸에 저장된 입력의 값을 넣는 자리는 여기 하나다
        const refound = hasContinuedAttachments ? attachmentRestore.data : null;
        Object.entries(refound?.values || {}).forEach(([k, v]) => safeSetValue(`additionalParams.${k}`, v));

        // 마지막 생성 미디어 → 이미지 타입 필드 주입
        if (lastGeneratedMedia?.image && workboardData.additionalInputFields) {
          const imageField = workboardData.additionalInputFields.find(f => f.type === 'image');
          if (imageField) {
            const currentValue = getValues(`additionalParams.${imageField.name}`);
            if (!currentValue || currentValue.length === 0) {
              const image = lastGeneratedMedia.image;
              safeSetValue(`additionalParams.${imageField.name}`, [{
                imageId: image._id,
                image: { _id: image._id, url: image.url, originalName: image.originalName }
              }]);
            }
          }
        }

        // 태그 복원 (계속하기 시 프로젝트 태그 등 유지)
        if (jobInputData.tags && jobInputData.tags.length > 0) {
          setContinuedTags(jobInputData.tags);
        }

        // 시드 값 설정 (있는 경우)
        if (jobInputData.seed !== undefined) {
          setSeedValue(jobInputData.seed);
          // 사용자 설정에 따라 랜덤 시드 적용
          if (userPreferences.useRandomSeedOnContinue) {
            setRandomSeed(true);
          } else {
            setRandomSeed(false); // 고정 시드 값 사용
          }
        }

        toast.success('이전 작업 설정을 불러왔습니다');
        // 옛 작업의 참조 이미지는 옮겨 오지 않는다 (#1422) — 있었으면 알린다
        const retiredNotice = retiredReferenceNotice({ inputData: jobInputData, fields: workboardData.additionalInputFields });
        if (retiredNotice) toast(retiredNotice, { icon: '⚠️', duration: 8000 });
        // 다 옮기지 못한 첨부가 있으면 알린다 (#1419) — 조회가 실패한 것과 찾지 못한 것은 말이 다르다
        const attachmentNotice = attachmentRestoreNotice({
          failed: hasContinuedAttachments && attachmentRestore.isError,
          missing: refound?.missing,
        });
        if (attachmentNotice) toast(attachmentNotice, { icon: '⚠️', duration: 8000 });
      } else {

        // F2: baseInputFields 기반 hardcoded 기본값 제거 — customField 의 defaultValue 만 사용
        const defaultValues = {};

        // 판의 기본 프롬프트·기본 부정 프롬프트 (#1262) — 새 작업에만 채운다. 계속하기는 위 분기에서
        // 그 작업의 값을 복원하므로 여기 오지 않는다. 칸을 비우고 생성하면 빈 값이 그대로 간다.
        if (workboardData.defaultPrompt) defaultValues.prompt = workboardData.defaultPrompt;
        if (workboardData.defaultNegativePrompt) defaultValues.negativePrompt = workboardData.defaultNegativePrompt;

        // 추가 입력 필드들의 기본값 설정
        if (workboardData.additionalInputFields?.length > 0) {
          defaultValues.additionalParams = {};

          workboardData.additionalInputFields.forEach((field) => {
            if (field.type === 'select' && field.options?.length > 0) {
              const defaultValue = field.defaultValue || field.options[0].value;
              defaultValues.additionalParams[field.name] = defaultValue;
            } else if (field.defaultValue !== undefined) {
              defaultValues.additionalParams[field.name] = field.defaultValue;
            }
          });
        }


        // 렌더링 완료 후 기본값 설정 (비동기 처리로 폼 초기화 보장)
        setTimeout(() => {
          reset(defaultValues);

          // 개별 필드도 확실하게 설정 (reset이 일부 컴포넌트에서 동작하지 않을 수 있음)
          Object.keys(defaultValues).forEach(key => {
            if (key === 'additionalParams') {
              Object.keys(defaultValues.additionalParams || {}).forEach(paramKey => {
                setValue(`additionalParams.${paramKey}`, defaultValues.additionalParams[paramKey]);
              });
            } else {
              setValue(key, defaultValues[key]);
            }
          });

        }, 100);
      }
    }
  }, [workboardData, setValue, reset, getValues, userPreferences.useRandomSeedOnContinue,
    continueData, hasContinuedAttachments, awaitingAttachments, attachmentRestore.data, attachmentRestore.isError]);

  const onSubmit = async (formData) => {
    setGenerating(true);
    try {

      // 시드 값 처리
      const finalSeedValue = randomSeed ? generateRandomSeed() : seedValue;

      // F2: baseInputFields hardcoded 매핑 제거 — customField 값이 raw string 으로 그대로 전달됨.
      // 서비스 코드의 extractValue() 가 string / {key,value} 양쪽 모두 처리하므로 backward compat.
      const processedFormData = { ...formData };
      if (conditional) {
        const active = activeInputFields(fields, formData.additionalParams);
        processedFormData.additionalParams = { ...formData.additionalParams };
        for (const field of fields) {
          if (!active.includes(field)) delete processedFormData.additionalParams[field.name];
        }
      }

      const finalPayload = {
        workboardId: id,
        ...processedFormData,
        seed: finalSeedValue,
        randomSeed,
        ...(projectId && { projectId }),
        ...(continuedTags.length > 0 && { tags: continuedTags })
      };


      await generateMutation.mutateAsync(finalPayload);
    } catch (error) {
      console.error('❌ Submission error:', error);
      console.error('🔍 Error details:', {
        message: error.message,
        response: error.response?.data,
        status: error.response?.status
      });
    } finally {
      setGenerating(false);
    }
  };

  // 계속하기의 첨부를 찾는 동안에도 폼을 열지 않는다 (#1419) — 찾기 전에 고른 첨부와 되살린 첨부가 엇갈리지 않게
  if (isLoading || awaitingAttachments) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4 }}>
        <Box display="flex" justifyContent="center">
          <CircularProgress />
        </Box>
      </Container>
    );
  }

  if (error) {
    return (
      <Container maxWidth="lg" sx={{ mt: 4 }}>
        <Alert severity="error">
          작업판을 불러올 수 없습니다: {error.message}
        </Alert>
      </Container>
    );
  }

  // 서버 표시 — 응답에 서버 주소 칸이 실려 있으면(관리자) 그 host 를, 실려 있지 않으면 서버의 이름을 적는다 (#1437)
  const serverText = workboardServerText(workboardData);

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 8 }}>
      <Button startIcon={<ArrowBack />} onClick={() => navigate('/workboards')} sx={{ mb: 3 }}>
        작업판 목록
      </Button>

      {/* 페이지 헤더 — 목업 06 (#552): 아이콘 타일 + h1 + mono ID + 메타 */}
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 4, flexWrap: 'wrap', mb: 5 }}>
        <Box sx={{
          width: 56, height: 56, borderRadius: 2, background: BRAND_GRADIENTS[0],
          color: 'common.white', display: 'grid', placeItems: 'center', boxShadow: 2, flex: '0 0 auto',
        }}>
          <ImageIcon />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
            <Typography variant="h1">{workboardData?.name}</Typography>
            {workboardData?._id && (
              <WorkboardFavoriteButton
                active={favorites.isFavorite(workboardData._id)}
                onToggle={() => favorites.toggle(workboardData._id)}
                disabled={favorites.isPending(workboardData._id)}
              />
            )}
            <Autocomplete
              size="small"
              sx={{ width: { xs: '100%', sm: 280 }, maxWidth: '100%' }}
              options={projectContext && !selected ? [projectContext, ...projects] : projects}
              getOptionLabel={(project) => project.name}
              getOptionKey={(project) => project._id}
              isOptionEqualToValue={(a, b) => a._id === b._id}
              value={projectContext || null}
              onChange={chooseProject}
              disabled={generating}
              loading={loadingProjects}
              loadingText="프로젝트를 불러오는 중…"
              noOptionsText={projectListFailed ? '목록을 불러오지 못했습니다' : '일치하는 프로젝트가 없습니다'}
              clearText="프로젝트 선택 해제"
              openText="프로젝트 목록 열기"
              closeText="프로젝트 목록 닫기"
              renderInput={(props) => <TextField {...props} label="프로젝트 (선택)" placeholder="지정 안 함" error={!!projectId && !selected && invalidProject} />}
            />
          </Box>
          {workboardData?.description && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, textWrap: 'pretty' }}>
              {workboardData.description}
            </Typography>
          )}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1, flexWrap: 'wrap' }}>
            <Typography variant="caption" sx={{ fontFamily: MONO, color: 'text.tertiary' }}>
              ID: {workboardData?._id}
            </Typography>
            <IconButton size="small" onClick={handleCopyWorkboardId} aria-label="작업판 ID 복사">
              <ContentCopy fontSize="inherit" />
            </IconButton>
            <Typography variant="caption" sx={{ color: 'text.tertiary' }}>
              {serverText.text} · v{workboardData?.version || 1} · 사용횟수 {workboardData?.usageCount || 0}회
            </Typography>
          </Box>
        </Box>
      </Box>

      <form key={workboardData?._id} onSubmit={handleSubmit(onSubmit)}>
        <Grid container spacing={3}>
          <Grid item xs={12} md={8}>
            {showPromptCard && (
            <Paper variant="outlined" sx={{ mb: 4 }}>
              {/* 카드 헤더 — 목업 06: 제목 + 우측 텍스트 액션 */}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 4, py: 2.5, borderBottom: 1, borderColor: 'divider' }}>
                <Typography variant="h6">{promptHidden ? '생성 설정' : '프롬프트'}</Typography>
                <Box sx={{ flex: 1 }} />
                {!promptHidden && (<>
                <Button startIcon={<OpenInFull />} onClick={() => setPromptEditorField('prompt')}>
                  크게 편집
                </Button>
                <Button startIcon={<FolderOpen />} onClick={() => setPromptDataDialogOpen(true)}>
                  프롬프트 불러오기
                </Button>
                <Button color="secondary" startIcon={<AutoAwesome />} onClick={() => setPromptGeneratorDialogOpen(true)}>
                  AI 프롬프트 생성
                </Button>
                </>)}
              </Box>
              <Box sx={{ p: 4, display: 'flex', flexDirection: 'column', gap: 3.5 }}>
              {!promptHidden && (
              <Controller
                name="prompt"
                control={control}
                rules={{ required: '프롬프트를 입력해주세요' }}
                render={({ field }) => (
                  <TextField
                    {...field}
                    inputRef={promptInputRef}
                    fullWidth
                    multiline
                    minRows={4}
                    maxRows={24}   // 계속하기·불러오기로 긴 텍스트가 오면 그만큼 커진다 (#900)
                    label="프롬프트"
                    required // 고급 설정의 '베이스 모델*' 등과 필수 표시를 맞춤 (#730)
                    placeholder="생성하고 싶은 이미지에 대한 설명을 입력하세요..."
                    error={!!errors.prompt}
                    helperText={errors.prompt?.message || '명사 위주, 콤마로 구분. 가중치는 (word:1.2) 문법.'}
                    value={field.value || ''}
                  />
                )}
              />
              )}

              {!promptHidden && supportedInputs.negativePrompt && lastLine > 0 && watchedPrompt.slice(0, lastLine).trim() && (
                <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={moveLastLine}>
                  마지막 줄을 부정 프롬프트에 추가하고 본문에서 빼기
                </Button>
              )}

              {/* LoRA — 프롬프트의 <lora:이름:가중치> 태그를 칩으로 표시 (목업 06, #552). 추가는 기존 prompt-insert 모달 */}
              {supportedInputs.lora && (
                <Box>
                  <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 500, display: 'block', mb: 1 }}>
                    LoRA
                  </Typography>
                  <Box sx={{
                    display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'center',
                    p: 2.5, minHeight: 44, border: '1px dashed', borderColor: 'divider', borderRadius: 1.5,
                  }}>
                    {promptLoras.map((l) => (
                      <Chip
                        key={l.tag}
                        variant="outlined"
                        icon={<AutoFixHigh sx={{ fontSize: 13 }} />}
                        label={(
                          <Box component="span">
                            {l.name}
                            <Box component="span" sx={{ fontFamily: MONO, fontSize: 11, color: 'text.tertiary', ml: 0.5 }}>· {l.weight}</Box>
                          </Box>
                        )}
                        onDelete={() => handleRemoveLoraTag(l.tag)}
                        sx={{ bgcolor: 'background.paper' }}
                      />
                    ))}
                    <Button startIcon={<Add />} onClick={handleLoraModalOpen} sx={{ height: 26 }}>
                      LoRA 추가
                    </Button>
                  </Box>
                </Box>
              )}

              {/* 부정 프롬프트 — 워크플로가 실제로 쓸 때만 (#820) */}
              {supportedInputs.negativePrompt && (
              <Controller
                name="negativePrompt"
                control={control}
                render={({ field }) => (
                  <TextField
                    {...field}
                    fullWidth
                    multiline
                    minRows={2}
                    maxRows={12}
                    label="부정 프롬프트 (선택사항)"
                    placeholder="생성하지 않았으면 하는 요소들을 입력하세요..."
                    // 값이 없을 때도 '' 를 넘겨 처음부터 제어 입력으로 둔다. undefined 로 시작하면 MUI 가 비제어로 굳어,
                    // 판 기본값·계속하기로 나중에 들어온 값 위에 라벨이 겹친다 (#1271)
                    value={field.value || ''}
                    InputProps={{
                      endAdornment: (
                        <IconButton size="small" aria-label="부정 프롬프트 크게 편집" onClick={() => setPromptEditorField('negativePrompt')} sx={{ alignSelf: 'flex-start' }}>
                          <OpenInFull sx={{ fontSize: 16 }} />
                        </IconButton>
                      ),
                    }}
                  />
                )}
              />
              )}

              {/* 시드 값 설정 — 워크플로가 실제로 쓸 때만 (#820) */}
              {supportedInputs.seed && (
              <Paper variant="outlined" sx={{ p: 3 }}>
                <Box display="flex" alignItems="center" justifyContent="space-between" mb={2}>
                  <Typography variant="subtitle1">시드 (Seed)</Typography>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={randomSeed}
                        onChange={(e) => {
                          setRandomSeed(e.target.checked);
                          if (e.target.checked) {
                            setSeedValue(generateRandomSeed());
                          }
                        }}
                        color="primary"
                      />
                    }
                    label="무작위"
                  />
                </Box>
                <TextField
                  fullWidth
                  type="number"
                  label="시드 값"
                  value={seedValue}
                  onChange={(e) => setSeedValue(parseInt(e.target.value) || 0)}
                  disabled={randomSeed}
                  placeholder="-9223372036854775808 ~ 9223372036854775807"
                  helperText={randomSeed ? "무작위 모드에서는 자동으로 시드가 생성됩니다" : "동일한 시드는 동일한 결과를 생성합니다"}
                  InputProps={{
                    endAdornment: randomSeed ? (
                      <InputAdornment position="end">
                        <IconButton aria-label="시드 무작위 생성"
                          onClick={() => setSeedValue(generateRandomSeed())}
                        >
                          <Shuffle />
                        </IconButton>
                      </InputAdornment>
                    ) : null,
                  }}
                />
              </Paper>
              )}
              </Box>
            </Paper>
            )}

            {/* 추가 설정 — customField 단일 경로 (F2 이후) */}
            {workboardData?.additionalInputFields?.length > 0 && (
              <Paper variant="outlined" sx={{ mb: 4 }}>
                <Box sx={{ px: 4, py: 2.5, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography variant="h6">입력 항목</Typography>
                </Box>
                <Grid container spacing={3.5} sx={{ p: 4 }}>
                  {visible.map((field) => (
                    <Grid item xs={12} sm={FULL_WIDTH_FIELD_TYPES.includes(field.type) ? 12 : 6} key={field.name}>
                      {field.type === 'image' ? (
                        <Controller
                          name={`additionalParams.${field.name}`}
                          control={control}
                          defaultValue={[]}
                          rules={field.required ? {
                            validate: (v) => (Array.isArray(v) && v.length > 0) || `${field.label}을(를) 첨부해주세요`
                          } : undefined}
                          render={({ field: formField, fieldState }) => (
                            <Box>
                              <CustomImageField
                                field={field}
                                value={formField.value || []}
                                onChange={formField.onChange}
                                maxImages={field.imageConfig?.maxImages || 3}
                                isComfyUI={workboardData?.serverId?.serverType === 'ComfyUI'}
                                omitConditioned={(workboardData?.omitConditionedFields || []).includes(field.name)}
                              />
                              {fieldState.error && (
                                <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                                  {fieldState.error.message}
                                </Typography>
                              )}
                            </Box>
                          )}
                        />
                      ) : field.type === 'video' ? (
                        <Controller
                          name={`additionalParams.${field.name}`}
                          control={control}
                          defaultValue={[]}
                          rules={field.required ? {
                            validate: (v) => (Array.isArray(v) && v.length > 0) || `${field.label}을(를) 첨부해주세요`
                          } : undefined}
                          render={({ field: formField, fieldState }) => (
                            <Box>
                              <CustomVideoField
                                field={field}
                                value={formField.value || []}
                                onChange={formField.onChange}
                                maxVideos={field.videoConfig?.maxVideos || 1}
                              />
                              {fieldState.error && (
                                <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                                  {fieldState.error.message}
                                </Typography>
                              )}
                            </Box>
                          )}
                        />
                      ) : field.type === 'audio' ? (
                        <Controller
                          name={`additionalParams.${field.name}`}
                          control={control}
                          defaultValue={[]}
                          rules={field.required ? {
                            validate: (v) => (Array.isArray(v) && v.length > 0) || `${field.label}을(를) 첨부해주세요`
                          } : undefined}
                          render={({ field: formField, fieldState }) => (
                            <Box>
                              <CustomAudioField
                                field={field}
                                value={formField.value || []}
                                onChange={formField.onChange}
                                maxAudios={field.audioConfig?.maxAudios || 1}
                              />
                              {fieldState.error && (
                                <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                                  {fieldState.error.message}
                                </Typography>
                              )}
                            </Box>
                          )}
                        />
                      ) : field.type === 'boolean' && field.audioOfVideoField ? (
                        // 소리 참조 스위치 (#859) — 무음 영상 첨부 시 자동 off + 비활성화
                        <VideoAudioToggleField
                          field={field}
                          control={control}
                          name={`additionalParams.${field.name}`}
                          setValue={setValue}
                        />
                      ) : (
                        // 공용 렌더러 (#711) — required 강제 포함. 편집기 프리뷰와 동일 렌더 보장
                        <CustomFieldControl
                          field={field}
                          control={control}
                          name={`additionalParams.${field.name}`}
                          workboardId={id}
                          serverId={workboardData?.serverId?._id || workboardData?.serverId}
                          allowedModelTypes={workboardData?.allowedModelTypes}
                        />
                      )}
                    </Grid>
                  ))}
                </Grid>
              </Paper>
            )}
          </Grid>

          {/* 우측 레일 — 목업 06 (#552) */}
          <Grid item xs={12} md={4}>
            <Paper variant="outlined" sx={{ p: 4, position: 'sticky', top: 16 }}>
              <Typography variant="overline" sx={{ color: 'text.tertiary' }}>작업판 정보</Typography>

              <Box sx={{ mt: 2, mb: 3.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                {[
                  ['서버', serverText.text, serverText.isAddress],
                  ['버전', `v${workboardData?.version || 1}`, false],
                  ['사용횟수', `${workboardData?.usageCount || 0}회`, false],
                  ['대기 큐', queueStatsText, false],
                ].map(([k, v, mono]) => (
                  <Box key={k} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
                    <Typography variant="body2" sx={{ color: 'text.tertiary' }}>{k}</Typography>
                    <Typography variant="body2" sx={{ fontFamily: mono ? MONO : undefined, fontSize: mono ? 12 : undefined, textAlign: 'right' }}>
                      {v}
                    </Typography>
                  </Box>
                ))}
              </Box>

              {generating && (
                <Box mb={3}>
                  <Typography variant="body2" gutterBottom>
                    작업 생성 중...
                  </Typography>
                  <LinearProgress />
                </Box>
              )}

              <Button
                type="submit"
                fullWidth
                variant="contained"
                size="large"
                disabled={generating || generateMutation.isPending}
                startIcon={generating ? <CircularProgress size={20} /> : <Send />}
              >
                {generating ? '생성 중...' : '생성 시작'}
              </Button>

              <Alert severity="info" sx={{ mt: 2.5 }}>
                생성은 백그라운드에서 처리됩니다.
                작업 히스토리에서 진행 상황을 확인할 수 있습니다.
              </Alert>
            </Paper>
          </Grid>
        </Grid>
      </form>

      {/* LoRA 목록 모달 */}
      {supportedInputs.lora && (
        <MetadataPickerModal
          kind="lora"
          open={loraModalOpen}
          onClose={handleLoraModalClose}
          workboardId={id}
          serverId={workboardData?.serverId?._id || workboardData?.serverId}
          mode="prompt-insert"
          onPrimary={handleAddLoraToPrompt}
          onTrainedWordClick={handleInsertTriggerWord}
        />
      )}

      {/* 프롬프트 데이터 선택 다이얼로그 */}
      <PromptDataSelectDialog
        open={promptDataDialogOpen}
        onClose={() => setPromptDataDialogOpen(false)}
        onSelect={handlePromptDataSelect}
      />

      {/* AI 프롬프트 생성 다이얼로그 */}
      <PromptEditorDialog
        open={!!promptEditorField}
        title={promptEditorField === 'negativePrompt' ? '부정 프롬프트 편집' : '프롬프트 편집'}
        value={promptEditorField ? (getValues(promptEditorField) || '') : ''}
        helperText={promptEditorField === 'negativePrompt' ? undefined : '명사 위주, 콤마로 구분. 가중치는 (word:1.2) 문법. Ctrl/⌘+Enter 저장'}
        onClose={() => setPromptEditorField(null)}
        onSave={(text) => { setValue(promptEditorField, text, { shouldDirty: true }); setPromptEditorField(null); }}
      />
      <PromptGeneratorDialog
        open={promptGeneratorDialogOpen}
        onClose={() => setPromptGeneratorDialogOpen(false)}
        onApply={handleGeneratedPromptApply}
        targetWorkboard={workboardData}
      />
    </Container>
  );
}

export default ImageGeneration;
