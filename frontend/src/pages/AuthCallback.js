import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Container, Box, CircularProgress, Typography, Alert } from '@mui/material';
import { useAuth } from '../contexts/AuthContext';

function AuthCallback() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();
  const [error, setError] = useState(null);

  // Google 에서 돌아온 응답이 이미 로그인 쿠키를 심었다 (#1417) — 주소에서는 아무것도 읽지 않고, 로그인됐는지만 확인한다
  const started = useRef(false);

  useEffect(() => {
    const fail = (code) => {
      setError(code);
      setTimeout(() => navigate('/login'), 3000);
    };
    const queryError = searchParams.get('error');
    if (queryError) { fail(queryError); return; }
    if (started.current) return;
    started.current = true;

    login().then(() => navigate('/dashboard'), () => fail('login_failed'));
  }, [searchParams, login, navigate]);

  return (
    <Container maxWidth="sm">
      <Box
        display="flex"
        flexDirection="column"
        justifyContent="center"
        alignItems="center"
        minHeight="100vh"
        gap={2}
      >
        {error ? (
          <>
            <Alert severity="error" sx={{ mb: 2 }}>
              로그인 중 오류가 발생했습니다: {error}
            </Alert>
            <Typography variant="body2" color="text.secondary">
              잠시 후 로그인 페이지로 이동합니다...
            </Typography>
          </>
        ) : (
          <>
            <CircularProgress size={60} />
            <Typography variant="h6" gutterBottom>
              로그인 중...
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Google 계정으로 로그인을 처리하고 있습니다.
            </Typography>
          </>
        )}
      </Box>
    </Container>
  );
}

export default AuthCallback;
