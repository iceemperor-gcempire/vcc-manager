// 사용자의 자격 증명 필드가 응답으로 나가지 않는다 (#1402) — 비밀번호 해시, 재설정 토큰 해시.
const express = require('express');
const request = require('supertest');
const User = require('../models/User');

const HASH = '$2a$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
const RESET_HASH = 'f'.repeat(64);
const make = (fields = {}) => new User({
  email: 'someone@example.com', nickname: 'someone', password: HASH, googleId: 'google-sub-123456',
  passwordResetToken: RESET_HASH, passwordResetExpires: new Date('2030-01-01T00:00:00Z'), ...fields,
});

describe('User 문서를 내보낼 때', () => {
  test('JSON 으로 바꾸면 자격 증명 필드가 빠진다 — res.json 이 쓰는 경로', () => {
    const text = JSON.stringify({ user: make(), users: [make()] });
    for (const secret of [HASH, RESET_HASH, 'google-sub-123456']) expect(text).not.toContain(secret);
    const out = make().toJSON();
    for (const field of User.CREDENTIAL_FIELDS) expect(out).not.toHaveProperty(field);
    expect(out).toMatchObject({ email: 'someone@example.com', nickname: 'someone' });
  });

  test('문서 자체에는 그대로 있다 — 로그인 · 재설정이 읽는다', () => {
    const user = make();
    expect(user.password).toBe(HASH);
    expect(user.passwordResetToken).toBe(RESET_HASH);
    expect(user.googleId).toBe('google-sub-123456');
    // 백업은 lean 으로 읽고 toObject 를 쓴다 — 거기서는 빠지면 안 된다 (복원 뒤 로그인이 안 된다)
    expect(user.toObject()).toMatchObject({ password: HASH, passwordResetToken: RESET_HASH });
  });

  test('필드 목록과 select 가 같은 것을 가리킨다', () => {
    expect([...User.CREDENTIAL_FIELDS].sort()).toEqual(['googleId', 'password', 'passwordResetExpires', 'passwordResetToken']);
    expect(User.SAFE_SELECT.split(' ').sort()).toEqual(User.CREDENTIAL_FIELDS.map((f) => `-${f}`).sort());
    for (const field of User.CREDENTIAL_FIELDS) expect(User.schema.path(field)).toBeTruthy(); // 이름이 바뀌면 여기서 드러난다
  });
});

describe('GET /api/admin/users — 관리자에게도 해시를 주지 않는다', () => {
  let selected;
  let app;
  beforeAll(() => {
    jest.resetModules();
    jest.doMock('../middleware/auth', () => {
      const pass = (req, res, next) => { req.user = { _id: 'admin-id', isAdmin: true }; next(); };
      return new Proxy({}, { get: () => pass });
    });
    const RealUser = require('../models/User');
    const docs = [new RealUser({ email: 'a@example.com', nickname: 'a', password: HASH, passwordResetToken: RESET_HASH, passwordResetExpires: new Date() })];
    const chain = { select: jest.fn((s) => { selected = s; return chain; }), populate: () => chain, sort: () => chain, skip: () => chain, limit: () => Promise.resolve(docs) };
    jest.spyOn(RealUser, 'find').mockReturnValue(chain);
    jest.spyOn(RealUser, 'countDocuments').mockResolvedValue(1);
    app = express();
    app.use(express.json());
    app.use('/api/admin', require('../routes/admin'));
  });
  afterAll(() => { jest.dontMock('../middleware/auth'); jest.restoreAllMocks(); jest.resetModules(); });

  test('조회가 자격 증명 필드를 빼고 읽고, 응답 본문에 해시가 없다', async () => {
    const res = await request(app).get('/api/admin/users');
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(1);
    expect(selected.split(' ').sort()).toEqual(['-googleId', '-password', '-passwordResetExpires', '-passwordResetToken']);
    // 조회가 빼지 못했더라도(여기 모의 조회는 그대로 돌려준다) 내보낼 때 빠진다
    expect(res.text).not.toContain(HASH);
    expect(res.text).not.toContain(RESET_HASH);
    expect(res.body.users[0]).toMatchObject({ email: 'a@example.com', nickname: 'a' });
  });
});
