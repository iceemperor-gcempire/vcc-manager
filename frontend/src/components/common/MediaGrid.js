import AudioDownloadButton from './AudioDownloadButton';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Grid,
  Card,
  CardMedia,
  CardContent,
  CardActions,
  Typography,
  Button,
  Box,
  TextField,
  InputAdornment,
  IconButton,
  Chip,
  Menu,
  MenuItem,
  CircularProgress,
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  Checkbox
} from '@mui/material';
import {
  Search,
  Download,
  Delete,
  MoreVert,
  Edit,
  Info,
  Close,
  Videocam,
  MusicNote,
  CheckCircle
} from '@mui/icons-material';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { imageAPI } from '../../services/api';
import { downloadBlob, downloadFromUrl } from '../../utils/download';
import Pagination from './Pagination';
import VideoViewerDialog from './VideoViewerDialog';
import ProjectTagChip from './ProjectTagChip';
import { relativeTime } from '../../utils/relativeTime';
import { MONO } from '../../theme';

function ImageDetailDialog({ image, open, onClose, type }) {
  if (!image) return null;

  const handleDownload = async () => {
    if (type === 'generated') {
      try {
        const response = await imageAPI.downloadGenerated(image._id);
        downloadBlob(new Blob([response.data]), image.originalName);
        toast.success('다운로드 완료');
      } catch (error) {
        console.error('Download error:', error);
        toast.error('다운로드 실패. 잠시 후 다시 시도해주세요.');
      }
    } else {
      try {
        await downloadFromUrl(image.url, image.originalName);
        toast.success('다운로드 완료');
      } catch (error) {
        console.error('Download error:', error);
        toast.error('다운로드 실패. 잠시 후 다시 시도해주세요.');
      }
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="lg"
      fullWidth
      PaperProps={{ sx: { bgcolor: 'common.black', maxHeight: '90vh' } }}
    >
      <DialogTitle sx={{ color: 'common.white', pb: 1 }}>
        <Box display="flex" justifyContent="space-between" alignItems="center">
          <Typography variant="h6">이미지 상세보기</Typography>
          <Box>
            <IconButton aria-label="다운로드" onClick={handleDownload} sx={{ color: 'common.white', mr: 1 }}><Download /></IconButton>
            <IconButton aria-label="닫기" onClick={onClose} sx={{ color: 'common.white' }}><Close /></IconButton>
          </Box>
        </Box>
      </DialogTitle>
      <DialogContent sx={{ textAlign: 'center', p: 2, bgcolor: 'common.black' }}>
        <img
          src={image.url}
          alt={image.originalName}
          style={{ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain', borderRadius: '8px' }}
        />
        <Box mt={2} sx={{ color: 'common.white' }}>
          <Typography variant="body2">{image.originalName}</Typography>
          {image.metadata && (
            <Typography variant="body2">크기: {image.metadata.width} x {image.metadata.height}</Typography>
          )}
        </Box>
      </DialogContent>
    </Dialog>
  );
}

function ImageCard({ image, type, onEdit, onDelete, onView, readOnly = false, showTags = true, bulkMode = false, bulkSelected = false, onBulkToggle }) {
  const [anchorEl, setAnchorEl] = useState(null);

  const handleDownload = async () => {
    if (type === 'generated') {
      try {
        const response = await imageAPI.downloadGenerated(image._id);
        downloadBlob(new Blob([response.data]), image.originalName);
        toast.success('다운로드 완료');
      } catch (error) {
        toast.error('다운로드 실패. 잠시 후 다시 시도해주세요.');
      }
    }
    setAnchorEl(null);
  };

  const formatFileSize = (bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <Card sx={{
      height: '100%', display: 'flex', flexDirection: 'column', position: 'relative',
      ...(bulkMode && bulkSelected && { border: '2px solid', borderColor: 'primary.main' })
    }}>
      {bulkMode && (
        <Checkbox
          checked={bulkSelected}
          onChange={(e) => { e.stopPropagation(); onBulkToggle?.(image._id); }}
          onClick={(e) => e.stopPropagation()}
          sx={{ position: 'absolute', top: 4, left: 4, zIndex: 2, bgcolor: 'rgba(255,255,255,0.8)', borderRadius: 1, p: 0.5 }}
        />
      )}
      <CardMedia
        component="img"
        height="200"
        image={image.url}
        alt={image.originalName}
        sx={{ cursor: 'pointer' }}
        onClick={() => bulkMode ? onBulkToggle?.(image._id) : onView(image)}
      />
      <CardContent sx={{ flexGrow: 1, pb: 1 }}>
        <Typography variant="subtitle2" noWrap gutterBottom>{image.originalName}</Typography>
        <Typography variant="caption" color="text.secondary" display="block">
          {image.metadata?.width && image.metadata?.height
            ? `${image.metadata.width}x${image.metadata.height}`
            : '크기 정보 없음'}
        </Typography>
        <Typography variant="caption" color="text.secondary" display="block">{formatFileSize(image.size)}</Typography>
        <Typography variant="caption" color="text.secondary" display="block">
          {relativeTime(image.createdAt)}
        </Typography>

        {showTags && image.tags?.length > 0 && (
          <Box mt={1}>
            {image.tags.slice(0, 2).map((tag) => (
              <ProjectTagChip key={tag._id || tag} tag={typeof tag === 'object' ? tag : { name: tag }} />
            ))}
            {image.tags.length > 2 && (
              <Chip label={`+${image.tags.length - 2}`} variant="outlined" />
            )}
          </Box>
        )}

        {type === 'uploaded' && image.isReferenced && (
          <Chip label="참조됨" color="primary" variant="outlined" sx={{ mt: 1 }} />
        )}
        {type === 'generated' && image.isPublic && (
          <Chip label="공개" color="success" variant="outlined" sx={{ mt: 1 }} />
        )}
      </CardContent>
      {!readOnly && !bulkMode && (
        <CardActions sx={{ justifyContent: 'space-between', pt: 0 }}>
          <Button onClick={() => onView(image)} startIcon={<Info />}>상세보기</Button>
          <IconButton aria-label="더보기" size="small" onClick={(e) => setAnchorEl(e.currentTarget)}><MoreVert /></IconButton>
          <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>
            <MenuItem onClick={() => { onEdit(image); setAnchorEl(null); }}>
              <Edit sx={{ mr: 1 }} fontSize="small" />편집
            </MenuItem>
            {type === 'generated' && (
              <MenuItem onClick={handleDownload}>
                <Download sx={{ mr: 1 }} fontSize="small" />다운로드
              </MenuItem>
            )}
            <MenuItem onClick={() => { onDelete(image); setAnchorEl(null); }} sx={{ color: 'error.main' }}>
              <Delete sx={{ mr: 1 }} fontSize="small" />삭제
            </MenuItem>
          </Menu>
        </CardActions>
      )}
    </Card>
  );
}

function VideoCard({ video, onEdit, onDelete, onView, readOnly = false, showTags = true, bulkMode = false, bulkSelected = false, onBulkToggle }) {
  const [anchorEl, setAnchorEl] = useState(null);

  const handleDownload = async () => {
    try {
      const response = await imageAPI.downloadVideo(video._id);
      downloadBlob(new Blob([response.data]), video.originalName);
      toast.success('다운로드 완료');
    } catch (error) {
      toast.error('다운로드 실패');
    }
    setAnchorEl(null);
  };

  const formatFileSize = (bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <Card sx={{
      height: '100%', display: 'flex', flexDirection: 'column', position: 'relative',
      ...(bulkMode && bulkSelected && { border: '2px solid', borderColor: 'primary.main' })
    }}>
      {bulkMode && (
        <Checkbox
          checked={bulkSelected}
          onChange={(e) => { e.stopPropagation(); onBulkToggle?.(video._id); }}
          onClick={(e) => e.stopPropagation()}
          sx={{ position: 'absolute', top: 4, left: 4, zIndex: 2, bgcolor: 'rgba(255,255,255,0.8)', borderRadius: 1, p: 0.5 }}
        />
      )}
      <Box
        sx={{
          position: 'relative', height: 200, bgcolor: 'common.black',
          display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer'
        }}
        onClick={() => bulkMode ? onBulkToggle?.(video._id) : onView(video)}
      >
        <video
          src={video.url}
          poster={video.thumbnailUrl || undefined}
          preload="metadata"
          playsInline
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
          muted
          onMouseEnter={(e) => e.target.play()}
          onMouseLeave={(e) => { e.target.pause(); e.target.currentTime = 0; }}
        />
        <Box sx={{ position: 'absolute', top: 8, right: 8, bgcolor: 'rgba(0,0,0,0.6)', borderRadius: 1, px: 1, py: 0.5 }}>
          <Videocam sx={{ color: 'common.white', fontSize: 20 }} />
        </Box>
      </Box>
      <CardContent sx={{ flexGrow: 1, pb: 1 }}>
        <Typography variant="subtitle2" noWrap gutterBottom>{video.originalName}</Typography>
        <Typography variant="caption" color="text.secondary" display="block">
          {video.metadata?.width && video.metadata?.height
            ? `${video.metadata.width}x${video.metadata.height}`
            : '크기 정보 없음'}
        </Typography>
        <Typography variant="caption" color="text.secondary" display="block">{formatFileSize(video.size)}</Typography>
        <Typography variant="caption" color="text.secondary" display="block">
          {relativeTime(video.createdAt)}
        </Typography>

        {showTags && video.tags?.length > 0 && (
          <Box mt={1}>
            {video.tags.slice(0, 2).map((tag) => (
              <ProjectTagChip key={tag._id || tag} tag={typeof tag === 'object' ? tag : { name: tag }} />
            ))}
            {video.tags.length > 2 && (
              <Chip label={`+${video.tags.length - 2}`} variant="outlined" />
            )}
          </Box>
        )}
        {video.isPublic && (
          <Chip label="공개" color="success" variant="outlined" sx={{ mt: 1 }} />
        )}
      </CardContent>
      {!readOnly && !bulkMode && (
        <CardActions sx={{ justifyContent: 'space-between', pt: 0 }}>
          <Button onClick={() => onView(video)} startIcon={<Info />}>상세보기</Button>
          <IconButton aria-label="더보기" size="small" onClick={(e) => setAnchorEl(e.currentTarget)}><MoreVert /></IconButton>
          <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>
            <MenuItem onClick={() => { onEdit(video); setAnchorEl(null); }}>
              <Edit sx={{ mr: 1 }} fontSize="small" />편집
            </MenuItem>
            <MenuItem onClick={handleDownload}>
              <Download sx={{ mr: 1 }} fontSize="small" />다운로드
            </MenuItem>
            <MenuItem onClick={() => { onDelete(video); setAnchorEl(null); }} sx={{ color: 'error.main' }}>
              <Delete sx={{ mr: 1 }} fontSize="small" />삭제
            </MenuItem>
          </Menu>
        </CardActions>
      )}
    </Card>
  );
}


// 빈 상태 문구 (#805)
const EMPTY_LABELS = {
  video: '생성된 동영상',
  audio: '생성된 오디오',
  uploaded: '업로드된 이미지',
  uploadedAudio: '업로드된 오디오',
  generated: '생성된 이미지',
};

// 오디오 목록 (#805) — 썸네일이 없어 카드 그리드 대신 행 목록 + 인라인 플레이어로 그린다.
// 생성물은 프롬프트가, 업로드본은 파일명이 식별자가 된다.
function AudioList({ items, onDelete, readOnly, generated }) {
  const fmt = (sec) => {
    if (sec == null) return '길이 미상';
    const t = Math.round(sec);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      {items.map((item) => (
        <Card key={item._id} sx={{ p: 1.5, display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
          <MusicNote fontSize="small" color="action" sx={{ mt: 0.5 }} />
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="body2" noWrap title={item.generationParams?.prompt || item.originalName}>
              {item.generationParams?.prompt || item.originalName || '오디오'}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: MONO }}>
              {fmt(item.metadata?.duration)}
              {item.metadata?.channels ? ` · ${item.metadata.channels}ch` : ''}
              {item.metadata?.sampleRate ? ` · ${Math.round(item.metadata.sampleRate / 1000)}kHz` : ''}
              {item.createdAt ? ` · ${relativeTime(item.createdAt)}` : ''}
            </Typography>
            <Box component="audio" controls preload="none" src={item.url}
              sx={{ display: 'block', width: '100%', mt: 0.5, height: 32 }} />
            {generated && !readOnly && <AudioDownloadButton audio={item} />}
          </Box>
          {!readOnly && onDelete && (
            <IconButton aria-label="삭제" size="small" onClick={() => onDelete(item)}>
              <Delete fontSize="small" />
            </IconButton>
          )}
        </Card>
      ))}
    </Box>
  );
}

const EMPTY_ITEMS = Object.freeze([]);
const EMPTY_PAGINATION = Object.freeze({});

function MediaGrid({
  type,
  fetchFn = null,
  queryKey,
  readOnly = false,
  showSearch = true,
  showTags = true,
  pageSize = 12,
  columns = { xs: 12, sm: 6, md: 4, lg: 3 },
  onEdit,
  onDelete,
  selectable = false,
  multiSelect = false,
  selectedItems = [],
  onSelectionChange,
  responseExtractor,
  bulkMode = false,
  bulkSelectedIds = new Set(),
  onBulkToggle,
  onStateChange,
  extraQuery = null,  // 추가 query params (e.g. tags 필터) — Phase 5c 후속
  // 전역 기본값(5분, App.js)을 덮어쓴다. 선택 다이얼로그처럼 "열 때마다 현재 상태여야 하는"
  // 곳은 0 을 준다 (#827) — 방금 생성한 이미지가 안 보이던 원인.
  staleTime,
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedMedia, setSelectedMedia] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // 오디오는 썸네일이 없어 그리드가 아니라 목록으로 그린다 (#805)
  const isAudio = type === 'audio' || type === 'uploadedAudio';

  // Default fetch functions based on type
  const defaultFetchFn = (params) => {
    if (type === 'video') return imageAPI.getVideos(params);
    if (type === 'audio') return imageAPI.getAudios(params);              // #805
    if (type === 'uploadedAudio') return imageAPI.getUploadedAudios(params);
    if (type === 'uploaded') return imageAPI.getUploaded(params);
    return imageAPI.getGenerated(params);
  };

  const actualFetchFn = fetchFn || defaultFetchFn;
  const actualQueryKey = queryKey || `media-${type}`;

  // extraQuery 변화 시 자동으로 새 쿼리 — queryKey 에 직렬화 포함
  const extraQueryKey = extraQuery ? JSON.stringify(extraQuery) : '';
  useEffect(() => { setPage(1); }, [extraQueryKey]);
  const { data, isLoading, isPlaceholderData } = useQuery({ queryKey: [actualQueryKey, search, page, pageSize, extraQueryKey], queryFn: () => actualFetchFn({ search: search || undefined, page, limit: pageSize, ...(extraQuery || {}) }), placeholderData: keepPreviousData, ...(staleTime !== undefined && { staleTime }) });

  const defaultExtractor = (data) => {
    const d = data?.data?.data || data?.data || {};
    let items;
    if (type === 'video') items = d.videos;
    else if (type === 'audio' || type === 'uploadedAudio') items = d.audios;   // #805
    else items = d.images;
    // 응답이 오기 전에는 늘 같은 빈 값을 돌려준다 — 매 렌더마다 새 [] · {} 를 만들면 아래 onStateChange 가
    // 렌더마다 불려 부모와 서로를 계속 다시 그린다 (#1314)
    return { items: items || EMPTY_ITEMS, pagination: d.pagination || EMPTY_PAGINATION };
  };

  const extractor = responseExtractor || defaultExtractor;
  const { items, pagination } = extractor(data);

  // onStateChange 콜백 — 내용이 같으면 다시 부르지 않는다. 추출기가 렌더마다 새 배열 · 객체를 만들어도
  // (ProjectDetail 의 responseExtractor 처럼) 부모와 서로를 끝없이 다시 그리지 않게, 값으로 견준다 (#1314)
  const itemsKey = items.map((item) => item?._id).join(',');
  const paginationKey = JSON.stringify(pagination || {});
  useEffect(() => {
    if (onStateChange) {
      // tags · isStale — 이 목록이 어떤 조건의 응답인지. 조건을 바꾼 직후에는 예전 목록이 잠깐 남는다(keepPreviousData).
      // 일괄 삭제는 화면에 보인 것과 같은 범위만 지워야 해서 이걸 본다
      onStateChange({ items, search, pagination, tags: extraQuery?.tags || '', isStale: isLoading || isPlaceholderData });
    }
  }, [itemsKey, search, paginationKey, extraQueryKey, isLoading, isPlaceholderData]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleView = (media) => {
    if (selectable) {
      handleSelectItem(media);
      return;
    }
    setSelectedMedia(media);
    setTimeout(() => setDetailOpen(true), 10);
  };

  const handleSelectItem = (media) => {
    if (!onSelectionChange) return;
    const imageType = type === 'uploaded' ? 'UploadedImage' : 'GeneratedImage';
    const isSelected = selectedItems.some(item => item.imageId === media._id);

    if (multiSelect) {
      if (isSelected) {
        onSelectionChange(selectedItems.filter(item => item.imageId !== media._id));
      } else {
        onSelectionChange([...selectedItems, { imageId: media._id, imageType, image: media }]);
      }
    } else {
      if (isSelected) {
        onSelectionChange([]);
      } else {
        onSelectionChange([{ imageId: media._id, imageType, image: media }]);
      }
    }
  };

  const isItemSelected = (mediaId) => selectedItems.some(item => item.imageId === mediaId);

  return (
    <>
      {showSearch && (
        <Box mb={3}>
          <TextField
            fullWidth
            placeholder="이름이나 태그로 검색..."
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start"><Search /></InputAdornment>
              ),
            }}
            sx={{ maxWidth: 500 }}
          />
        </Box>
      )}

      {isLoading ? (
        <Box display="flex" justifyContent="center" mt={8}>
          <CircularProgress />
        </Box>
      ) : items.length === 0 ? (
        <Alert severity="info">
          {search ? '검색 결과가 없습니다.' : `${EMPTY_LABELS[type] || '생성된 이미지'}가 없습니다.`}
        </Alert>
      ) : isAudio ? (
        <>
          <AudioList
            generated={type === 'audio'}
            items={items}
            onDelete={onDelete}
            readOnly={readOnly}
          />
        </>
      ) : (
        <>
          <Grid container spacing={selectable ? 2 : 3}>
            {items.map((item) => {
              if (selectable) {
                const isSelected = isItemSelected(item._id);
                return (
                  <Grid item {...columns} key={item._id}>
                    <Card
                      sx={{
                        cursor: 'pointer',
                        border: isSelected ? '3px solid' : '1px solid',
                        borderColor: isSelected ? 'primary.main' : 'grey.300',
                        transition: 'all 0.2s',
                        position: 'relative',
                        '&:hover': { borderColor: 'primary.light', transform: 'scale(1.02)' }
                      }}
                      onClick={() => handleSelectItem(item)}
                    >
                      {isSelected && (
                        <CheckCircle
                          sx={{
                            position: 'absolute', top: 8, right: 8,
                            color: 'primary.main', bgcolor: 'common.white', borderRadius: '50%', zIndex: 1
                          }}
                        />
                      )}
                      <CardMedia
                        component="img"
                        height="120"
                        image={item.thumbnailUrl || item.url}
                        alt={item.originalName || 'Image'}
                        sx={{ objectFit: 'cover' }}
                      />
                      <CardContent sx={{ p: 1 }}>
                        <Typography variant="caption" noWrap>
                          {item.originalName || new Date(item.createdAt).toLocaleDateString()}
                        </Typography>
                      </CardContent>
                    </Card>
                  </Grid>
                );
              }

              return (
                <Grid item {...columns} key={item._id}>
                  {type === 'video' ? (
                    <VideoCard
                      video={item}
                      onView={handleView}
                      onEdit={onEdit || (() => {})}
                      onDelete={onDelete || (() => {})}
                      readOnly={readOnly}
                      showTags={showTags}
                      bulkMode={bulkMode}
                      bulkSelected={bulkSelectedIds.has(item._id)}
                      onBulkToggle={onBulkToggle}
                    />
                  ) : (
                    <ImageCard
                      image={item}
                      type={type}
                      onView={handleView}
                      onEdit={onEdit || (() => {})}
                      onDelete={onDelete || (() => {})}
                      readOnly={readOnly}
                      showTags={showTags}
                      bulkMode={bulkMode}
                      bulkSelected={bulkSelectedIds.has(item._id)}
                      onBulkToggle={onBulkToggle}
                    />
                  )}
                </Grid>
              );
            })}
          </Grid>

          {pagination.pages > 1 && (
            <Box mt={4}>
              <Pagination
                currentPage={page}
                totalPages={pagination.pages}
                totalItems={pagination.total}
                onPageChange={setPage}
                showInfo={false}
                showFirstLast={true}
                showGoToPage={true}
                maxVisible={3}
              />
            </Box>
          )}
        </>
      )}

      {/* Detail viewers (non-selectable mode) */}
      {!selectable && type === 'video' && (
        <VideoViewerDialog
          videos={selectedMedia ? [selectedMedia] : []}
          open={detailOpen}
          onClose={() => setDetailOpen(false)}
          title="동영상 상세보기"
        />
      )}
      {!selectable && type !== 'video' && (
        <ImageDetailDialog
          image={selectedMedia}
          open={detailOpen}
          onClose={() => setDetailOpen(false)}
          type={type}
        />
      )}
    </>
  );
}

export default MediaGrid;
