import React from 'react';
import { Box, Button, Divider, Typography } from '@mui/material';
import { Google as GoogleIcon } from '@mui/icons-material';
import { useQuery } from '@tanstack/react-query';
import { authAPI } from '../../services/api';

// Google 로그인 버튼 — 서버가 쓴다고 알려 준 설치본에서만 보인다 (#1416).
// 알기 전 · 알아내지 못했을 때는 보이지 않는다: 눌러도 동작하지 않는 버튼을 내놓지 않는다.
function GoogleLoginButton({ label }) {
  const { data } = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => authAPI.getStatus().then((response) => response.data),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  if (data?.googleLogin !== true) return <Box sx={{ mt: 3 }} />;

  return (
    <>
      <Divider sx={{ my: 3 }}>
        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
          또는
        </Typography>
      </Divider>
      <Button
        fullWidth
        variant="outlined"
        size="large"
        startIcon={<GoogleIcon />}
        onClick={() => { window.location.href = '/api/auth/google'; }}
        sx={{ mb: 3, py: 1.5 }}
      >
        {label}
      </Button>
    </>
  );
}

export default GoogleLoginButton;
