import React, { useState, useEffect, useMemo } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, Link, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { Box, Button } from '@mui/material';
import EmptyState from './components/common/EmptyState';
import { buildVccTheme } from './theme';
import { ColorSchemeProvider, useColorScheme } from './contexts/ColorSchemeContext';
import CssBaseline from '@mui/material/CssBaseline';
import { Toaster } from 'react-hot-toast';

import { AuthProvider } from './contexts/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import AdminRoute from './components/AdminRoute';
import Header from './components/Header';
import Sidebar from './components/Sidebar';
import UpdateNoticeDialog from './components/common/UpdateNoticeDialog';
import CommandPalette from './components/common/CommandPalette';
import { ConfirmProvider } from './components/common/ConfirmDialog';
import { refreshListsOnEnter } from './utils/queryInvalidation';
import Login from './pages/Login';
import Signup from './pages/Signup';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import Dashboard from './pages/Dashboard';
import Workboards from './pages/Workboards';
import ImageGeneration from './pages/ImageGeneration';
import PromptGeneration from './pages/PromptGeneration';
import MyImages from './pages/MyImages';
import JobHistory from './pages/JobHistory';
import PromptDataList from './pages/PromptDataList';
import Profile from './pages/Profile';
import Settings from './pages/Settings';
import TagSearch from './pages/TagSearch';
import ProjectList from './pages/ProjectList';
import ProjectDetail from './pages/ProjectDetail';
import {
  AdminDashboardPage,
  UserManagementPage,
  WorkboardManagementPage,
  WorkboardEditorPage,
  WorkboardCreatePage,
  ServerManagementPage,
  SystemStatsPage,
  BackupRestorePage,
  IntegrityPage,
  MetadataManagementPage,
  GroupManagementPage,
  PromptGuidePage,
  SequenceManagementPage
} from './pages/admin';
import Sequences from './pages/Sequences';
import Chat from './pages/Chat';
import AuthCallback from './pages/AuthCallback';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 5 * 60 * 1000, // 5 minutes
    },
  },
});

function ThemedApp({ children }) {
  // ColorScheme 변화에 반응해 light/dark theme 재계산
  const { effective } = useColorScheme();
  const theme = useMemo(() => createTheme(buildVccTheme(effective)), [effective]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {children}
    </ThemeProvider>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ColorSchemeProvider>
        <ThemedApp>
          <ConfirmProvider>
          <AuthProvider>
            <Router>
              <div className="App">
                <Toaster position="top-right" />
                <Routes>
                <Route path="/login" element={<Login />} />
                <Route path="/signup" element={<Signup />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                {/* 토큰은 주소의 조각(#token=…)으로 온다 (#1402). 토큰이 경로에 든 옛 링크는 받지 않고 다시 요청하라고 안내한다 */}
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/reset-password/:token" element={<ResetPassword />} />
                <Route path="/auth/callback" element={<AuthCallback />} />
                <Route
                  path="/*"
                  element={
                    <ProtectedRoute>
                      <MainLayout />
                    </ProtectedRoute>
                  }
                />
              </Routes>
            </div>
          </Router>
          </AuthProvider>
          </ConfirmProvider>
        </ThemedApp>
      </ColorSchemeProvider>
    </QueryClientProvider>
  );
}

function MainLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  const queryClient = useQueryClient();

  // 작업 히스토리·내 콘텐츠로 들어올 때 목록을 새로 받는다 (#829)
  useEffect(() => {
    refreshListsOnEnter(queryClient, location.pathname);
  }, [location.pathname, queryClient]);

  // ⌘K / Ctrl+K 로 명령 팔레트 열기 (Phase 6)
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleMobileToggle = () => {
    setMobileOpen(!mobileOpen);
  };

  return (
    // v2 셸 (#558): 사이드바 전고(全高) — 로고가 좌상단 앵커, 헤더는 콘텐츠 컬럼 폭만 차지
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <Sidebar mobileOpen={mobileOpen} onMobileToggle={handleMobileToggle} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      {/* 새 버전 배포 후 처음 접속 시 업데이트 내역을 한 번 (#999) */}
      <UpdateNoticeDialog />
      <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <Header onMobileToggle={handleMobileToggle} onOpenPalette={() => setPaletteOpen(true)} />
        <Box component="main" sx={{
          flexGrow: 1,
          minWidth: 0, // flex item 이 content intrinsic width 로 늘어나 body 가로 스크롤 유발하는 것 방지 (#383)
          overflowX: 'hidden',
          // 디자인 .vcc-body: padding 24px 32px 48px (모바일 16px). theme.spacing=4 → px/4.
          pt: { xs: 4, sm: 6 },   // 16 / 24px
          px: { xs: 4, sm: 8 },   // 16 / 32px
          pb: { xs: 4, sm: 12 },  // 16 / 48px
          bgcolor: 'background.default',
          minHeight: 'calc(100vh - 64px)'
        }}>
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/workboards" element={<Workboards />} />
            <Route path="/prompt-workboards" element={<Navigate to="/workboards" replace />} />
            <Route path="/generate/:id" element={<ImageGeneration />} />
            <Route path="/prompt-generate/:workboardId" element={<PromptGeneration />} />
            <Route path="/content" element={<MyImages />} />
            <Route path="/images" element={<Navigate to="/content" replace />} />
            <Route path="/jobs" element={<JobHistory />} />
            <Route path="/sequences" element={<Sequences />} />
            {/* 채팅 (#1288) — /chat 은 새 대화, /chat/:id 는 지난 대화. 한 라우트라 대화를 열어도 화면 상태가 유지된다 */}
            <Route path="/chat/:id?" element={<Chat />} />
            <Route path="/prompt-data" element={<PromptDataList />} />
            <Route path="/projects" element={<ProjectList />} />
            <Route path="/projects/:id" element={<ProjectDetail />} />
            <Route path="/tags" element={<TagSearch />} />
            {/* LoRA 목록 메뉴 제거 — 이제 작업판 실행 화면에서만 조회. 직접 접근은 작업판으로 리다이렉트 */}
            <Route path="/loras" element={<Navigate to="/workboards" replace />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/settings" element={<Settings />} />
            <Route
              path="/admin/dashboard"
              element={
                <AdminRoute>
                  <AdminDashboardPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/users"
              element={
                <AdminRoute>
                  <UserManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/workboards"
              element={
                <AdminRoute>
                  <WorkboardManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/workboards/new"
              element={
                <AdminRoute>
                  <WorkboardCreatePage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/workboards/:id/edit"
              element={
                <AdminRoute>
                  <WorkboardEditorPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/servers"
              element={
                <AdminRoute>
                  <ServerManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/models"
              element={
                <AdminRoute>
                  <MetadataManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/groups"
              element={
                <AdminRoute>
                  <GroupManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/prompt-guides"
              element={
                <AdminRoute>
                  <PromptGuidePage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/sequences"
              element={
                <AdminRoute>
                  <SequenceManagementPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/loras"
              element={<Navigate to="/admin/models" replace />}
            />
            <Route
              path="/admin/stats"
              element={
                <AdminRoute>
                  <SystemStatsPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/backup"
              element={
                <AdminRoute>
                  <BackupRestorePage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin/integrity"
              element={
                <AdminRoute>
                  <IntegrityPage />
                </AdminRoute>
              }
            />
            <Route
              path="/admin"
              element={<Navigate to="/admin/dashboard" replace />}
            />
            <Route
              path="*"
              element={
                <EmptyState
                  title="페이지를 찾을 수 없습니다"
                  description="주소가 정확한지 확인해 주세요."
                  action={
                    <Button component={Link} to="/dashboard" replace variant="contained">
                      대시보드로 이동
                    </Button>
                  }
                />
              }
            />
          </Routes>
        </Box>
      </Box>
    </Box>
  );
}

export default App;