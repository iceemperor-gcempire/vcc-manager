import React from 'react';
import { Box, Typography, CircularProgress } from '@mui/material';
import ReactMarkdown from 'react-markdown';
import { BRAND_GRADIENTS } from '../../../utils/brandGradients';
import { useAttachedMedia } from '../../../hooks/useAttachedMedia';

// 마크다운 본문 — 말풍선 안에서 문단·목록·코드의 간격을 본문 크기에 맞춘다
const MARKDOWN_SX = {
  wordBreak: 'break-word', fontSize: 13.5, lineHeight: 1.65,
  '& > :first-of-type': { mt: 0 },
  '& > :last-child': { mb: 0 },
  '& p': { my: 2 },
  '& ul, & ol': { my: 2, pl: 5 },
  '& h1, & h2, & h3, & h4': { fontSize: 14, fontWeight: 700, mt: 3, mb: 1.5 },
  '& code': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, bgcolor: 'action.hover', px: 1, borderRadius: 1 },
  '& pre': { my: 2, p: 2.5, borderRadius: 2, bgcolor: 'action.hover', overflowX: 'auto' },
  '& pre code': { bgcolor: 'transparent', px: 0 },
  '& a': { color: 'primary.main' },
  '& table': { borderCollapse: 'collapse', display: 'block', overflowX: 'auto' },
  '& th, & td': { border: 1, borderColor: 'divider', px: 2, py: 1 },
};

// 메시지의 첨부 이미지 (#1419) — 메시지에 적힌 id 로 지금 읽은 이미지를 그린다. 메시지에 함께 적힌 주소는 그리지 않는다.
// 읽어 오지 못한 이미지(지워졌다 · 내가 첨부할 수 있는 것이 아니다)는 그리지 않는다.
// 첫 답이 오기 전에는 채팅 화면이 보내며 넣어 둔 미리보기를 그릴 수 있다 (useAttachedMedia.js 의 primeAttachedMedia, #1483)
function BubbleAttachments({ attachments }) {
  const ids = attachments.map((a) => a?.imageId).filter(Boolean).map(String);
  const media = useAttachedMedia('image', ids);
  const shown = ids.map((id) => media.get(id.toLowerCase())).filter(Boolean);
  if (shown.length === 0) return null;
  return (
    <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', mb: 2 }}>
      {shown.map((image, index) => (
        <Box
          key={`${image._id}-${index}`}
          component="img"
          src={image.url}
          alt="첨부 이미지"
          sx={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 2, border: '1px solid', borderColor: 'divider' }}
        />
      ))}
    </Box>
  );
}

/**
 * v2 채팅 말풍선 (#572) — 대화형 화면 공용.
 * - user: 테라코타 틴트 버블, 우측 정렬
 * - assistant: 카드형 버블, 좌측 정렬
 * - system: 중앙 캡션
 * streaming 이면 content 대신 streamingText + 커서를 표시한다 (로직은 호출측 소유).
 * markdown 이면 완성된 content 를 마크다운으로 그린다 (채팅 화면 #1288 — 받는 중에는 글자 그대로).
 */
export default function ChatBubble({ role, content, attachments, actions, streaming, streamingText, markdown }) {
  if (role === 'system') {
    return (
      <Box sx={{ alignSelf: 'center', maxWidth: '92%', textAlign: 'center', py: 1 }}>
        <Typography variant="caption" sx={{ color: 'text.tertiary', whiteSpace: 'pre-wrap' }}>
          {content}
        </Typography>
      </Box>
    );
  }

  const isUser = role === 'user';
  return (
    <Box
      sx={{
        display: 'flex', gap: 2.5, maxWidth: '88%',
        alignSelf: isUser ? 'flex-end' : 'flex-start',
        flexDirection: isUser ? 'row-reverse' : 'row',
      }}
    >
      <Box
        sx={{
          width: 28, height: 28, borderRadius: '50%', flex: '0 0 auto',
          display: 'grid', placeItems: 'center', fontSize: 10.5, fontWeight: 800, mt: 0.5,
          ...(isUser
            ? { background: BRAND_GRADIENTS[0], color: 'common.white' }
            : { bgcolor: 'info.light', color: 'info.main' }),
        }}
      >
        {isUser ? '나' : 'AI'}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Box
          sx={{
            borderRadius: '14px', px: 3.5, py: 2.75,
            ...(isUser
              ? { bgcolor: 'primary.light', borderBottomRightRadius: '4px' }
              : {
                  bgcolor: 'background.paper', border: 1, borderColor: 'divider',
                  boxShadow: 1, borderBottomLeftRadius: '4px',
                }),
          }}
        >
          {attachments?.length > 0 && <BubbleAttachments attachments={attachments} />}
          {markdown && !streaming ? (
            <Typography component="div" variant="body2" sx={MARKDOWN_SX}>
              <ReactMarkdown>{content}</ReactMarkdown>
            </Typography>
          ) : (
          <Typography component="div" variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13.5, lineHeight: 1.65 }}>
            {streaming ? (
              <>
                {streamingText}
                {!streamingText && <CircularProgress size={14} sx={{ ml: 0.5 }} />}
                {streamingText && <Box component="span" sx={{ opacity: 0.5 }}>▍</Box>}
              </>
            ) : content}
          </Typography>
          )}
        </Box>
        {actions && <Box sx={{ display: 'flex', gap: 1.5, mt: 1.5, justifyContent: isUser ? 'flex-end' : 'flex-start' }}>{actions}</Box>}
      </Box>
    </Box>
  );
}
