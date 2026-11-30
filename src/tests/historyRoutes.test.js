// GET /api/history · /api/history/counts (#1348)
const express = require('express');
const request = require('supertest');

let mockUser = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' };
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => (mockUser ? ((req.user = mockUser), next()) : res.status(401).json({ message: 'Unauthorized' })),
}));
jest.mock('../services/historyList', () => {
  const actual = jest.requireActual('../services/historyList');
  return { ...actual, listHistory: jest.fn(), countHistory: jest.fn() };
});
jest.mock('../models/HistoryEntry', () => ({ HISTORY_MEDIA_TYPES: ['image', 'video', 'audio', 'text', 'pipeline'] }));
jest.mock('../services/historyKinds', () => ({ KINDS: [], LISTED_KINDS: [] }));

const { listHistory, countHistory } = require('../services/historyList');

let app;
beforeAll(() => { app = express(); app.use('/api/history', require('../routes/history')); });
beforeEach(() => {
  mockUser = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' };
  listHistory.mockReset().mockResolvedValue({ items: [], nextBefore: null, hasMore: false });
  countHistory.mockReset().mockResolvedValue({ all: 0, image: 0, video: 0, audio: 0, text: 0, pipeline: 0 });
});

describe('GET /api/history', () => {
  test('로그인하지 않으면 401 이고 조회하지 않는다', async () => {
    mockUser = null;
    expect((await request(app).get('/api/history')).status).toBe(401);
    expect((await request(app).get('/api/history/counts')).status).toBe(401);
    expect(listHistory).not.toHaveBeenCalled();
    expect(countHistory).not.toHaveBeenCalled();
  });

  test('주인은 로그인한 사용자다 — 요청의 userId 는 쓰지 않는다', async () => {
    const res = await request(app).get('/api/history?userId=bbbbbbbbbbbbbbbbbbbbbbbb&type=video&q=cat&limit=5');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { items: [], nextBefore: null, hasMore: false } });
    expect(listHistory).toHaveBeenCalledTimes(1);
    const [userId, params] = listHistory.mock.calls[0];
    expect(userId).toBe('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(params).toEqual({ type: 'video', q: 'cat', before: null, limit: 5 });
    expect(params.userId).toBeUndefined();
  });

  test.each([
    ['type=movie'],
    ['type[$ne]=image'],
    ['q[$regex]=.*'],
    ['q[]=a'],
    ['before=abc'],
    ['before[$gt]='],
    ['limit=0'],
    ['limit=1000'],
    ['limit[$gt]=0'],
  ])('형식이 틀린 요청 %s 는 400 이고 조회하지 않는다', async (qs) => {
    const res = await request(app).get(`/api/history?${qs}`);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(listHistory).not.toHaveBeenCalled();
  });

  test('조회가 실패하면 500', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    listHistory.mockRejectedValue(new Error('db down'));
    expect((await request(app).get('/api/history')).status).toBe(500);
    console.error.mockRestore();
  });
});

describe('GET /api/history/counts', () => {
  test('검색어만 받는다 — 다른 값은 건수에 영향을 주지 않는다', async () => {
    const res = await request(app).get('/api/history/counts?q=cat&type=video&limit=3&userId=bbbbbbbbbbbbbbbbbbbbbbbb');
    expect(res.status).toBe(200);
    expect(res.body.data.counts).toEqual({ all: 0, image: 0, video: 0, audio: 0, text: 0, pipeline: 0 });
    expect(countHistory).toHaveBeenCalledWith('aaaaaaaaaaaaaaaaaaaaaaaa', { q: 'cat' });
  });

  test('검색어 형식이 틀리면 400', async () => {
    expect((await request(app).get('/api/history/counts?q[$ne]=x')).status).toBe(400);
    expect(countHistory).not.toHaveBeenCalled();
  });
});
