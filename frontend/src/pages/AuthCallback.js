import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Container, Box, CircularProgress, Typography, Alert } from '@mui/material';
import { useAuth } from '../contexts/AuthContext';
import { authAPI } from '../services/api';

function AuthCallback() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();
  const [error, setError] = useState(null);

  // 토큰은 주소로 받지 않는다 (#1415) — 주소로 받은 토큰을 쓰면 남이 만든 주소를 여는 것만으로 남의 계정에 로그인된다.
  // 서버가 이 브라우저에 맡겨 둔 것을 한 번 꺼내 온다. 꺼내는 요청은 한 번만 보낸다 (두 번째는 이미 비어 있다)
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

    (async () => {
      let token = null;
      try {
        const response = await authAPI.completeGoogleLogin();
        token = response.data?.token || null;
      } catch (err) {
        token = null;
      }
      if (!token) { fail('no_token'); return; }
      try {
        await login(token);
        navigate('/dashboard');
      } catch (err) {
        fail('login_failed');
      }
    })();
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
