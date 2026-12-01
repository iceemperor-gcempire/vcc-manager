import React, { useState, useEffect } from 'react';
import {
  Container,
  Paper,
  Typography,
  Button,
  Box,
  TextField,
  Link,
  InputAdornment,
  IconButton,
  CircularProgress,
  Alert,
  LinearProgress
} from '@mui/material';
import {
  Lock,
  Visibility,
  VisibilityOff,
  ArrowBack,
  CheckCircle,
  Error as ErrorIcon
} from '@mui/icons-material';
import { useForm, Controller } from 'react-hook-form';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { authAPI } from '../services/api';
import { readResetToken } from '../utils/resetToken';
import AuthLayout, { AuthTitle } from '../components/auth/AuthLayout';

const validatePassword = (password) => {
  const requirements = {
    length: password.length >= 8,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    special: /[!@#$%^&*]/.test(password)
  };

  const score = Object.values(requirements).filter(Boolean).length;
  return { requirements, score };
};

function PasswordStrengthIndicator({ password }) {
  const { requirements, score } = validatePassword(password || '');

  const getColor = () => {
    if (score < 2) return 'error';
    if (score < 4) return 'warning';
    if (score < 5) return 'info';
    return 'success';
  };

  const getLabel = () => {
    if (score < 2) return '약함';
    if (score < 4) return '보통';
    if (score < 5) return '강함';
    return '매우 강함';
  };

  return (
    <Box mt={1}>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
        <Typography variant="caption">비밀번호 강도</Typography>
        <Typography variant="caption" color={`${getColor()}.main`}>
          {getLabel()}
        </Typography>
      </Box>
      <LinearProgress
        variant="determinate"
        value={(score / 5) * 100}
        color={getColor()}
        sx={{ height: 6, borderRadius: 3 }}
      />
      <Box mt={1}>
        {Object.entries(requirements).map(([key, met]) => (
          <Typography
            key={key}
            variant="caption"
            display="block"
            color={met ? 'success.main' : 'text.secondary'}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
          >
            {met ? <CheckCircle sx={{ fontSize: 12 }} /> : <ErrorIcon sx={{ fontSize: 12 }} />}
            {key === 'length' && '8자 이상'}
            {key === 'uppercase' && '대문자 포함'}
            {key === 'lowercase' && '소문자 포함'}
            {key === 'number' && '숫자 포함'}
            {key === 'special' && '특수문자 포함 (!@#$%^&*)'}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}

/**
 * 재설정 화면은 **주소만 보고 그린다** (#1402).
 *
 * 토큰은 주소의 조각(#token=…)에 있다 — 조각은 서버로 전송되지 않아 서버 · 프록시의 로그와 Referer 에 남지 않는다.
 * 토큰을 주소에서 지우거나 따로 들고 있지 않는다: 그릴 때마다 주소에서 읽고, 조각이 바뀌면 화면을 통째로 새로 만든다 (key).
 * 그래서 뒤로 · 앞으로 · 새로 고침 · 같은 탭에서 다른 링크 열기가 브라우저가 하는 대로 맞는다 — 주소가 곧 어느 링크인지다.
 *
 * 토큰이 경로에 든 옛 링크(/reset-password/<토큰>)는 쓰지 않는다 — 다시 요청하라고 안내한다.
 */
function ResetPassword() {
  const { pathname, hash } = useLocation();
  const { token: legacyPathToken } = useParams();
  const token = legacyPathToken ? null : readResetToken(hash);
  // 주소(경로 + 조각)가 바뀌면 새 화면이다 — 조각이 같아도 경로가 다르면(옛 형식의 주소) 앞 화면을 이어 쓰지 않는다
  return <ResetPasswordLink key={`${pathname}${hash}`} token={token} />;
}

/** 링크 하나의 화면 — 검증 · 입력 · 제출 · 완료. 상태는 전부 여기 있고, 주소의 조각이 바뀌면 새로 만들어진다 */
function ResetPasswordLink({ token }) {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [resetSuccess, setResetSuccess] = useState(false);
  // 이 화면만의 번호 — 검증 캐시의 열쇠에 토큰 대신 쓴다 (열쇠는 개발 도구 · 오류 보고에 그대로 나온다)
  const [screenId] = useState(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  // 이 화면이 사라진 뒤(다른 링크로 바뀜 · 화면을 떠남)에 온 응답은 반영하지 않는다
  const alive = React.useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const { control, handleSubmit, watch, formState: { errors } } = useForm();
  const watchedPassword = watch('password');

  // 검증 — 응답에서 필요한 것만 남긴다 (응답 · 오류 객체에는 요청 본문, 곧 토큰이 들어 있다).
  // "유효하지 않음"(400)과 "지금 확인할 수 없음"(유지보수 · 연결 실패)을 나눈다 — 뒤의 것을 만료라고 알리지 않는다
  const { data: tokenData, isLoading: isVerifying, isError: isTokenError, refetch: retryVerify } = useQuery({
    queryKey: ['verifyResetToken', screenId],
    queryFn: async () => {
      try {
        const res = await authAPI.verifyResetToken(token);
        return { valid: !!res?.data?.valid };
      } catch (error) {
        if (error?.response?.status === 400) return { valid: false };
        throw new Error('재설정 링크를 확인하지 못했습니다');
      }
    },
    enabled: !!token,
    // 오프라인이어도 미루지 않고 바로 시도해 실패로 끝낸다 — 미뤄 두면 검증 없이 입력 화면이 열린다
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false });

  // 토큰은 제출하는 순간의 값을 요청에 실어 보낸다 (변수로 넘긴다).
  // 결과 · 오류는 필요한 것만 남긴다 — 응답 · 오류 객체에는 요청 본문(토큰 · 새 비밀번호)이 들어 있다
  const resetPasswordMutation = useMutation({
    // 오프라인이어도 미루지 않고 바로 시도해 실패로 끝낸다 — 미뤄 둔 제출이 화면을 떠난 뒤 저절로 나가지 않고,
    // 그동안 토큰과 새 비밀번호가 캐시에 남지 않는다
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async ({ token: submittedToken, password, confirmPassword }) => {
      try {
        await authAPI.resetPassword({ token: submittedToken, password, confirmPassword });
        return true;
      } catch (error) {
        throw new Error(error?.response?.data?.message || '비밀번호 재설정 중 오류가 발생했습니다');
      }
    },
    onSuccess: () => {
      if (!alive.current) return;
      setResetSuccess(true);
      toast.success('비밀번호가 성공적으로 변경되었습니다');
    },
    onError: (error) => {
      if (!alive.current) return;
      toast.error(error.message);
    } });

  const onSubmit = (data) => {
    // 변수에는 토큰과 새 비밀번호가 들어간다 — 끝나면 캐시에서 지운다
    resetPasswordMutation.mutate(
      { token, password: data.password, confirmPassword: data.confirmPassword },
      { onSettled: () => { if (alive.current) resetPasswordMutation.reset(); } },
    );
  };

  const togglePasswordVisibility = () => {
    setShowPassword(!showPassword);
  };

  const toggleConfirmPasswordVisibility = () => {
    setShowConfirmPassword(!showConfirmPassword);
  };

  // Token verification loading state
  if (isVerifying) {
    return (
      <AuthLayout>
        <Box sx={{ textAlign: 'center' }}>
          <CircularProgress sx={{ mb: 2 }} />
          <Typography>토큰 검증 중...</Typography>
        </Box>
      </AuthLayout>
    );
  }

  // 지금 확인할 수 없는 경우 (유지보수 · 연결 실패) — 링크가 만료된 것이 아니다
  if (token && isTokenError) {
    return (
      <AuthLayout>
        <Box textAlign="center" mb={3}>
          <Typography variant="h4" gutterBottom>잠시 뒤 다시 시도해주세요</Typography>
        </Box>
        <Alert severity="warning" sx={{ mb: 3 }}>
          <Typography variant="body2">
            지금은 재설정 링크를 확인할 수 없습니다. 링크는 그대로 유효할 수 있습니다 — 잠시 뒤 다시 확인해주세요.
          </Typography>
        </Alert>
        <Button fullWidth variant="contained" onClick={() => retryVerify()} sx={{ mb: 2 }}>
          다시 확인
        </Button>
      </AuthLayout>
    );
  }

  // 유효하지 않거나 만료된 링크. 토큰이 없는 주소(직접 들어옴 · 옛 형식의 링크 · 읽을 수 없는 조각)도 같은 안내다
  if (!token || (tokenData && !tokenData.valid)) {
    return (
      <AuthLayout>
            <Box textAlign="center" mb={3}>
              <Typography variant="h4" gutterBottom color="error">
                링크 만료
              </Typography>
            </Box>

            <Alert severity="error" sx={{ mb: 3 }}>
              <Typography variant="body2">
                비밀번호 재설정 링크가 유효하지 않거나 만료되었습니다.
              </Typography>
            </Alert>

            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              비밀번호 재설정 링크는 1시간 동안만 유효합니다.
              새로운 링크를 요청하려면 아래 버튼을 클릭해주세요.
            </Typography>

            <Button
              fullWidth
              variant="contained"
              onClick={() => navigate('/forgot-password')}
              sx={{ mb: 2 }}
            >
              새 링크 요청하기
            </Button>

            <Button
              fullWidth
              variant="outlined"
              startIcon={<ArrowBack />}
              onClick={() => navigate('/login')}
            >
              로그인 페이지로 돌아가기
            </Button>
          </AuthLayout>
    );
  }

  // Reset success state
  if (resetSuccess) {
    return (
      <AuthLayout>
            <Box textAlign="center" mb={3}>
              <CheckCircle color="success" sx={{ fontSize: 64, mb: 2 }} />
              <Typography variant="h4" gutterBottom>
                비밀번호 변경 완료
              </Typography>
            </Box>

            <Alert severity="success" sx={{ mb: 3 }}>
              <Typography variant="body2">
                비밀번호가 성공적으로 변경되었습니다.
              </Typography>
            </Alert>

            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              새 비밀번호로 로그인해주세요.
            </Typography>

            <Button
              fullWidth
              variant="contained"
              onClick={() => navigate('/login')}
              sx={{ py: 1.5 }}
            >
              로그인 페이지로 이동
            </Button>
          </AuthLayout>
    );
  }

  // Password reset form
  return (
    <AuthLayout>
          <AuthTitle title="새 비밀번호 설정" sub="새로운 비밀번호를 입력해주세요" />

          <form onSubmit={handleSubmit(onSubmit)}>
            <Box mb={3}>
              <Controller
                name="password"
                control={control}
                defaultValue=""
                rules={{
                  required: '비밀번호를 입력해주세요',
                  minLength: {
                    value: 8,
                    message: '비밀번호는 최소 8자 이상이어야 합니다'
                  },
                  validate: (value) => {
                    const { requirements, score } = validatePassword(value);

                    if (!requirements.length) {
                      return '비밀번호는 최소 8자 이상이어야 합니다';
                    }
                    if (!requirements.uppercase) {
                      return '비밀번호에 대문자를 포함해야 합니다';
                    }
                    if (!requirements.lowercase) {
                      return '비밀번호에 소문자를 포함해야 합니다';
                    }
                    if (!requirements.number) {
                      return '비밀번호에 숫자를 포함해야 합니다';
                    }
                    if (!requirements.special) {
                      return '비밀번호에 특수문자(!@#$%^&*)를 포함해야 합니다';
                    }

                    return score >= 4 || '비밀번호 조건을 모두 만족해야 합니다';
                  }
                }}
                render={({ field }) => (
                  <Box>
                    <TextField
                      {...field}
                      fullWidth
                      label="새 비밀번호"
                      type={showPassword ? 'text' : 'password'}
                      error={!!errors.password}
                      helperText={errors.password?.message}
                      InputProps={{
                        startAdornment: (
                          <InputAdornment position="start">
                            <Lock />
                          </InputAdornment>
                        ),
                        endAdornment: (
                          <InputAdornment position="end">
                            <IconButton aria-label="비밀번호 표시 전환"
                              onClick={togglePasswordVisibility}
                              edge="end"
                            >
                              {showPassword ? <VisibilityOff /> : <Visibility />}
                            </IconButton>
                          </InputAdornment>
                        ),
                      }}
                    />
                    {watchedPassword && (
                      <PasswordStrengthIndicator password={watchedPassword} />
                    )}
                  </Box>
                )}
              />
            </Box>

            <Box mb={3}>
              <Controller
                name="confirmPassword"
                control={control}
                defaultValue=""
                rules={{
                  required: '비밀번호 확인을 입력해주세요',
                  validate: (value) =>
                    value === watchedPassword || '비밀번호가 일치하지 않습니다'
                }}
                render={({ field }) => (
                  <TextField
                    {...field}
                    fullWidth
                    label="비밀번호 확인"
                    type={showConfirmPassword ? 'text' : 'password'}
                    error={!!errors.confirmPassword}
                    helperText={errors.confirmPassword?.message}
                    InputProps={{
                      startAdornment: (
                        <InputAdornment position="start">
                          <Lock />
                        </InputAdornment>
                      ),
                      endAdornment: (
                        <InputAdornment position="end">
                          <IconButton aria-label="비밀번호 표시 전환"
                            onClick={toggleConfirmPasswordVisibility}
                            edge="end"
                          >
                            {showConfirmPassword ? <VisibilityOff /> : <Visibility />}
                          </IconButton>
                        </InputAdornment>
                      ),
                    }}
                  />
                )}
              />
            </Box>

            <Button
              type="submit"
              fullWidth
              variant="contained"
              size="large"
              disabled={resetPasswordMutation.isPending}
              sx={{ mb: 3, py: 1.5 }}
            >
              {resetPasswordMutation.isPending ? (
                <CircularProgress size={24} color="inherit" />
              ) : (
                '비밀번호 변경'
              )}
            </Button>
          </form>

          <Box textAlign="center">
            <Link
              component="button"
              variant="body2"
              onClick={() => navigate('/login')}
              sx={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 0.5 }}
            >
              <ArrowBack fontSize="small" />
              로그인 페이지로 돌아가기
            </Link>
          </Box>
        </AuthLayout>
  );
}

export default ResetPassword;
