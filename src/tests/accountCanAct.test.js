/**
 * 지금 요청을 낼 수 있는 계정인가 (#1452) — middleware/auth 의 accountCanAct.
 *
 * 요청에서는 requireAuth 가 계정의 활성 · 승인을 보고 막는다. 요청이 없는 자리(대기열에서 꺼낸 작업 · 도는 실행의 단계)와 재시도는
 * 저장된 주인을 지금 읽어 이 함수로 묻는다 (services/workboardUse 의 loadWorkboardForOwner). 두 답이 어긋나면 요청으로는 못 하는 일을
 * 대기열 · 실행 루프가 해 주거나, 요청은 되는데 대기 중인 작업만 멈춘다. 여기서 보는 것:
 *   - **스키마가 남기는 값의 범위**(활성은 참 · 거짓, 승인은 세 값)에서 requireAuth 가 통과시키는 계정과 accountCanAct 가 참인 계정이 같다
 *   - 계정 상태 칸이 없는 옛 문서를 사용자 모델로 읽으면 스키마의 기본값(켜짐 · 승인 대기)이 채워진다 — 그래서 주인은 문서로 읽는다
 *
 * 견주는 범위는 위의 여섯 꼴과 사용자가 없는 경우다. 범위 밖의 값(참 · 거짓이 아닌 활성, 세 값이 아닌 승인)은 견주지 않는다.
 * 판정 파일이 주인을 실제로 그렇게 읽는지는 workboardUse.test.js 가, 소스에 적힌 꼴은 workboardUseGuard.test.js 가 본다.
 */
const { requireAuth, accountCanAct } = require('../middleware/auth');
const User = require('../models/User');

const ACCOUNT = '6e0000000000000000000001';
// 판정 파일이 주인을 읽을 때 고르는 칸 (workboardUse 의 ownerNow)
const SELECTED = { _id: 1, isAdmin: 1, groupIds: 1, isActive: 1, approvalStatus: 1 };

// requireAuth 에 그 계정의 요청을 넣어 본다 — 통과했는가(next 를 불렀는가)와 응답으로 막았는가
function asked(user) {
  const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
  const next = jest.fn();
  requireAuth({ user }, res, next);
  return { passed: next.mock.calls.length, refused: res.json.mock.calls.length };
}
const PASSED = { passed: 1, refused: 0 };
const REFUSED = { passed: 0, refused: 1 };

// 손으로 적은 표다 — 두 함수 어느 쪽으로도 계산하지 않는다
const STATES = [
  // [활성, 승인, 지금 요청을 낼 수 있는가]
  [true, 'approved', true],
  [true, 'pending', false],
  [true, 'rejected', false],
  [false, 'approved', false],
  [false, 'pending', false],
  [false, 'rejected', false],
];

describe('스키마가 남기는 값의 범위', () => {
  test('활성 칸은 참 · 거짓이고 승인 칸은 세 값이다 — 아래 표는 그 여섯 꼴을 모두 적는다', () => {
    expect(User.schema.path('isActive').instance).toBe('Boolean');
    expect(User.schema.path('approvalStatus').enumValues).toEqual(['pending', 'approved', 'rejected']);
    const every = [true, false].flatMap((isActive) => User.schema.path('approvalStatus').enumValues.map((status) => `${isActive} · ${status}`));
    expect(STATES.map(([isActive, status]) => `${isActive} · ${status}`).sort()).toEqual(every.sort());
  });

  test('통과하는 꼴은 켜져 있고 승인된 계정 하나다', () => {
    expect(STATES.filter(([, , canAct]) => canAct)).toEqual([[true, 'approved', true]]);
  });
});

describe('requireAuth 가 통과시키는 계정 = accountCanAct 가 참인 계정', () => {
  // 같은 상태를 세 가지 꼴로: 값만 든 객체, 사용자 모델로 통째로 읽은 문서, 판정 파일이 고르는 칸으로 읽은 문서
  const FORMS = [
    ['값', (state) => ({ _id: ACCOUNT, ...state })],
    ['통째로 읽은 문서', (state) => User.hydrate({ _id: ACCOUNT, ...state })],
    ['고른 칸으로 읽은 문서', (state) => User.hydrate({ _id: ACCOUNT, ...state }, SELECTED)],
  ];

  describe.each(FORMS)('%s', (_form, make) => {
    test.each(STATES)('활성 %s · 승인 %s → %s', (isActive, approvalStatus, canAct) => {
      const user = make({ isActive, approvalStatus });
      expect({ isActive: user.isActive, approvalStatus: user.approvalStatus }).toEqual({ isActive, approvalStatus });
      expect(asked(user)).toEqual(canAct ? PASSED : REFUSED);
      expect(accountCanAct(user)).toBe(canAct);
    });
  });

  test('관리자 칸은 답을 바꾸지 않는다 — 꺼졌거나 승인되지 않은 관리자 계정도 같다', () => {
    for (const [isActive, approvalStatus, canAct] of STATES) {
      const user = User.hydrate({ _id: ACCOUNT, isAdmin: true, isActive, approvalStatus }, SELECTED);
      expect({ isActive, approvalStatus, asked: asked(user), canAct: accountCanAct(user) })
        .toEqual({ isActive, approvalStatus, asked: canAct ? PASSED : REFUSED, canAct });
    }
  });

  test('사용자가 없으면 둘 다 아니다', () => {
    for (const nobody of [null, undefined]) {
      expect(asked(nobody)).toEqual(REFUSED);
      expect(accountCanAct(nobody)).toBe(false);
    }
  });
});

// 계정 상태 칸은 나중에 생겼다 — 그 전에 만든 문서에는 칸이 없다. 요청의 인증은 사용자 모델로 문서를 읽으므로 스키마 기본값을 본다.
// 주인도 같은 식으로 읽어야 같은 답이 나온다 (lean 으로 읽으면 칸이 없는 값이 그대로 온다)
describe('계정 상태 칸이 없는 옛 문서', () => {
  test('사용자 모델로 고른 칸만 읽어도 스키마 기본값이 채워진다 — 켜짐 · 승인 대기', () => {
    const old = User.hydrate({ _id: ACCOUNT }, SELECTED);
    expect({ isActive: old.isActive, approvalStatus: old.approvalStatus, isAdmin: old.isAdmin, groupIds: Array.from(old.groupIds) })
      .toEqual({ isActive: true, approvalStatus: 'pending', isAdmin: false, groupIds: [] });
    // 승인을 기다리는 계정이다 — 요청도 못 내고, 주인으로도 읽히지 않는다
    expect(asked(old)).toEqual(REFUSED);
    expect(accountCanAct(old)).toBe(false);
  });

  test('활성 칸만 없는 승인된 계정 — 문서로 읽으면 켜진 계정이고, 두 함수가 같이 통과시킨다', () => {
    const stored = { _id: ACCOUNT, approvalStatus: 'approved' };
    for (const doc of [User.hydrate(stored), User.hydrate(stored, SELECTED)]) {
      expect(doc.isActive).toBe(true);
      expect(asked(doc)).toEqual(PASSED);
      expect(accountCanAct(doc)).toBe(true);
    }
    // 같은 저장 값을 lean 으로 읽은 꼴에는 그 칸이 없다 — 주인으로 읽히지 않는다. 그래서 판정 파일은 주인을 문서로 읽는다
    expect(stored.isActive).toBeUndefined();
    expect(accountCanAct(stored)).toBe(false);
  });

  test('계정 상태 칸을 고르지 않고 읽은 문서에는 기본값도 채워지지 않는다 — 고르는 칸에 두 칸이 있어야 한다', () => {
    const narrow = User.hydrate({ _id: ACCOUNT, isActive: true, approvalStatus: 'approved' }, { _id: 1, isAdmin: 1, groupIds: 1 });
    expect({ isActive: narrow.isActive, approvalStatus: narrow.approvalStatus }).toEqual({ isActive: undefined, approvalStatus: undefined });
    expect(accountCanAct(narrow)).toBe(false);
  });
});
