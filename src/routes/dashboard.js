const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { logError } = require('../utils/logError');
const router = express.Router();

const { requireAuth } = require('../middleware/auth');
const PipelineRun = require('../models/PipelineRun');
const { GENERATED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const Workboard = require('../models/Workboard');
const { openableWorkboardFilter } = require('../services/workboardUse');
const { boardCard, SERVER_LABEL_FIELDS } = require('../services/workboardView');

// 대시보드 위젯 전용 읽기 전용 집계 엔드포인트 (#453).
// req.user 는 server.js 의 전역 /api 인증 미들웨어가 주입한다.

const TZ = 'Asia/Seoul'; // 한국어 사용자 기준 — 일 경계를 KST 로 맞춘다

// 실행 목록 항목의 모양은 services/historyItems 에 있다 — 통합 히스토리(/history)와 같은 함수를 쓴다 (#1348)
const { toRunItem: mapRun, withRunListFields } = require('../services/historyItems');

// 1) 실행 중 파이프라인 — 요청 사용자의 전 프로젝트에서 pending/running 인 런.
//    단계 완료 비율로 progress 를 계산해 함께 반환. 대시보드에서 polling.
router.get('/active-pipeline-runs', requireAuth, async (req, res) => {
  try {
    const runs = await withRunListFields(PipelineRun.find({
      userId: req.user._id,
      status: { $in: ['pending', 'running'] },
    })
      .sort({ startedAt: -1, createdAt: -1 })
      .limit(10));

    res.json({ success: true, data: { runs: runs.map(mapRun) } });
  } catch (error) {
    logError(`대시보드 active-pipeline-runs 오류:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// 1b) 전역 파이프라인 런 — 작업 히스토리 통합 피드용. 모든 상태, 전 프로젝트, 페이지네이션.
router.get('/pipeline-runs', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const filter = { userId: req.user._id };

    const [total, runs] = await Promise.all([
      PipelineRun.countDocuments(filter),
      withRunListFields(PipelineRun.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)),
    ]);

    res.json({
      success: true,
      data: {
        runs: runs.map(mapRun),
        pagination: { current: page, pages: Math.ceil(total / limit), total },
      },
    });
  } catch (error) {
    logError(`대시보드 pipeline-runs 오류:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// 2) 일별 생성물 추이 — 최근 N일(기본 7, 최대 31). KST 기준 일별 카운트.
//    빈 날짜는 0 으로 채워 연속 배열을 반환. 오늘/평균/피크 요약 포함.
//
//    이미지·영상·오디오 세 축을 모두 센다 (#807). 예전에는 GeneratedImage 만 세어
//    영상·음악을 주로 만드는 사용자는 그래프가 거의 비어 보였다.
//    `/image-trend` 는 이미지만 세던 시절의 이름 — 기존 호출 호환으로 남긴다.
router.get(['/media-trend', '/image-trend'], requireAuth, async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 31);

    const since = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
    since.setHours(0, 0, 0, 0);

    const perType = await Promise.all(
      Object.entries(GENERATED_MEDIA_MODELS_BY_TYPE).map(async ([type, Model]) => {
        const rows = await Model.aggregate([
          { $match: { userId: req.user._id, createdAt: { $gte: since } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } },
              count: { $sum: 1 },
            },
          },
        ]);
        return [type, new Map(rows.map((r) => [r._id, r.count]))];
      })
    );

    const fmt = (d) => d.toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD

    const trend = [];
    const now = Date.now();
    for (let i = days - 1; i >= 0; i--) {
      const key = fmt(new Date(now - i * 24 * 60 * 60 * 1000));
      // count 는 합계 — 그래프가 쓰는 값. byType 은 내역 (툴팁·범례용)
      const byType = Object.fromEntries(perType.map(([type, m]) => [type, m.get(key) || 0]));
      const count = Object.values(byType).reduce((a, b) => a + b, 0);
      trend.push({ date: key, count, byType });
    }

    const values = trend.map((t) => t.count);
    const sum = values.reduce((a, b) => a + b, 0);
    const today = values[values.length - 1] || 0;
    const average = Math.round(sum / days);
    const peak = values.length ? Math.max(...values) : 0;

    res.json({ success: true, data: { trend, today, average, peak, days } });
  } catch (error) {
    logError(`대시보드 media-trend 오류:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// 3) 자주 쓰는 작업판 — usageCount 상위 N(기본 4, 최대 10).
//    그 사용자가 열 수 있는 판만 (켜져 있고 접근 그룹에 드는 판 — 조건은 판정 파일의 것이다).
router.get('/workboard-usage', requireAuth, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 4, 1), 10);
    const filter = openableWorkboardFilter(req.user);

    const workboards = await Workboard.find(filter)
      .select('name usageCount outputFormat serverId')
      .populate('serverId', SERVER_LABEL_FIELDS)
      .sort({ usageCount: -1, createdAt: -1 })
      .limit(limit)
      .lean();

    res.json({ success: true, data: { workboards: boardCard(workboards) } });
  } catch (error) {
    logError(`대시보드 workboard-usage 오류:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

module.exports = router;
