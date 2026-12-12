import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- public 下的零依赖纯 JS UMD SDK，无类型声明
import SpaceportOpen from '../../public/sdk/spaceport-open-sdk.js';

// SDK（public/sdk/spaceport-open-sdk.js）单测：mock 全局 fetch，
// 覆盖 grantBadge 双通道参数校验与公开数据方法的 query 拼接。

const API_BASE = 'https://spaceport.example.com';
const CREDENTIALS = { apiBase: API_BASE, clientId: 'sp_test', clientSecret: 'secret' };

/** SDK 只用到 response.ok 与 response.json()，构造最小响应形状 */
function mockResponse(ok: boolean, body: unknown): Response {
  return { ok, json: () => Promise.resolve(body) } as unknown as Response;
}

/** 取最近一次 fetch 调用的 url 与 init */
function lastFetchCall(): [string, RequestInit] {
  const call = vi.mocked(fetch).mock.calls.at(-1);
  expect(call).toBeDefined();
  return call as unknown as [string, RequestInit];
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SDK 导出', () => {
  it('版本为 1.1.0，保留原有导出并新增四个方法', () => {
    expect(SpaceportOpen.version).toBe('1.1.0');
    expect(SpaceportOpen.defaultScope).toBe('basic');
    for (const name of [
      'buildAuthorizeUrl',
      'handleCallback',
      'exchangeCode',
      'fetchUserInfo',
      'grantBadge',
      'fetchOpenGroups',
      'fetchOpenSites',
      'fetchOpenGallery',
    ]) {
      expect(typeof SpaceportOpen[name]).toBe('function');
    }
  });
});

describe('grantBadge 参数校验', () => {
  // 参数校验与既有方法一致：同步抛出 Error（不发请求）
  it('缺少凭证组合（既无 clientId/clientSecret 也无 accessToken）抛参数错误且不发请求', () => {
    expect(() =>
      SpaceportOpen.grantBadge({ apiBase: API_BASE, uid: 100001, badgeKey: 'k', requestId: 'r' }),
    ).toThrow('[SpaceportOpen] 需提供 clientId + clientSecret');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('只传 clientId 不传 clientSecret 视为无有效凭证', () => {
    expect(() =>
      SpaceportOpen.grantBadge({ apiBase: API_BASE, clientId: 'sp_test', uid: 100001, badgeKey: 'k', requestId: 'r' }),
    ).toThrow('[SpaceportOpen] 需提供');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('badgeKey / requestId 为空时抛参数错误', () => {
    expect(() => SpaceportOpen.grantBadge({ ...CREDENTIALS, uid: 100001, requestId: 'r' })).toThrow(
      '参数 badgeKey 不能为空',
    );
    expect(() => SpaceportOpen.grantBadge({ ...CREDENTIALS, uid: 100001, badgeKey: 'k' })).toThrow(
      '参数 requestId 不能为空',
    );
  });

  it('通道 A：uid 缺失或非正整数（0 / 负数 / 小数 / 字符串）抛参数错误', () => {
    for (const uid of [undefined, 0, -1, 1.5, '100001', NaN]) {
      expect(() => SpaceportOpen.grantBadge({ ...CREDENTIALS, uid, badgeKey: 'k', requestId: 'r' })).toThrow(
        '参数 uid 必须为正整数',
      );
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('grantBadge 请求构造', () => {
  it('通道 A：POST JSON，携带 X-Client-Id / X-Client-Secret 头与 uid', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      mockResponse(true, { granted: true, duplicate: false, badgeKey: 'k', grantedAt: '2026-01-01' }),
    );

    const result = await SpaceportOpen.grantBadge({ ...CREDENTIALS, uid: 100001, badgeKey: 'k', requestId: 'r' });

    expect(result).toEqual({ granted: true, duplicate: false, badgeKey: 'k', grantedAt: '2026-01-01' });
    const [url, init] = lastFetchCall();
    expect(url).toBe(`${API_BASE}/api/open/badges/grant`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'content-type': 'application/json',
      'x-client-id': 'sp_test',
      'x-client-secret': 'secret',
    });
    expect(JSON.parse(init.body as string)).toEqual({ badgeKey: 'k', requestId: 'r', uid: 100001 });
  });

  it('通道 B：Bearer 头，uid 省略时 body 不含 uid', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse(true, { granted: true, duplicate: true }));

    await SpaceportOpen.grantBadge({ apiBase: API_BASE, accessToken: 'tok', badgeKey: 'k', requestId: 'r' });

    const [, init] = lastFetchCall();
    expect(init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer tok' });
    expect(JSON.parse(init.body as string)).toEqual({ badgeKey: 'k', requestId: 'r' });
  });

  it('通道 B：显式传合法 uid 时透传，非法 uid 仍校验', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse(true, { granted: true }));
    await SpaceportOpen.grantBadge({ apiBase: API_BASE, accessToken: 'tok', uid: 100001, badgeKey: 'k', requestId: 'r' });
    expect(JSON.parse(lastFetchCall()[1].body as string)).toEqual({ badgeKey: 'k', requestId: 'r', uid: 100001 });

    expect(() =>
      SpaceportOpen.grantBadge({ apiBase: API_BASE, accessToken: 'tok', uid: -3, badgeKey: 'k', requestId: 'r' }),
    ).toThrow('参数 uid 必须为正整数');
  });

  it('错误响应抛出统一格式的中文错误（含错误码）', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      mockResponse(false, { error: { code: 'BADGE_GRANT_FORBIDDEN', message: '该应用未开通勋章发放权限' } }),
    );

    await expect(
      SpaceportOpen.grantBadge({ ...CREDENTIALS, uid: 100001, badgeKey: 'k', requestId: 'r' }),
    ).rejects.toThrow('[SpaceportOpen] 该应用未开通勋章发放权限（code=BADGE_GRANT_FORBIDDEN）');
  });
});

describe('公开数据方法 query 拼接', () => {
  const pageBody = { page: 1, pageSize: 20, total: 0, items: [] };

  it('fetchOpenGroups：完整筛选参数逐一编码进 query，携带应用凭证头', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse(true, pageBody));

    await SpaceportOpen.fetchOpenGroups({
      ...CREDENTIALS,
      page: 2,
      pageSize: 50,
      regionCode: '440100',
      type: 'GAME',
      tag: 'minecraft',
      q: '交流 群',
    });

    const [url, init] = lastFetchCall();
    expect(url).toBe(`${API_BASE}/api/open/groups?page=2&pageSize=50&regionCode=440100&type=GAME&tag=minecraft&q=%E4%BA%A4%E6%B5%81%20%E7%BE%A4`);
    expect(init.headers).toEqual({ 'x-client-id': 'sp_test', 'x-client-secret': 'secret' });
  });

  it('fetchOpenGroups：undefined / 空串参数被忽略，全部省略时无 query 串', async () => {
    vi.mocked(fetch).mockResolvedValue(mockResponse(true, pageBody));

    await SpaceportOpen.fetchOpenGroups({ ...CREDENTIALS, page: 1, regionCode: '', tag: undefined, q: '' });
    expect(lastFetchCall()[0]).toBe(`${API_BASE}/api/open/groups?page=1`);

    await SpaceportOpen.fetchOpenGroups({ ...CREDENTIALS });
    expect(lastFetchCall()[0]).toBe(`${API_BASE}/api/open/groups`);
  });

  it('fetchOpenSites：仅拼接 page/pageSize/tag/q', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse(true, pageBody));

    await SpaceportOpen.fetchOpenSites({ ...CREDENTIALS, page: 1, pageSize: 10, tag: 'fansite', q: '' });

    expect(lastFetchCall()[0]).toBe(`${API_BASE}/api/open/sites?page=1&pageSize=10&tag=fansite`);
  });

  it('fetchOpenGallery：拼接 mediaType/tag/sort，空值忽略', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse(true, pageBody));

    await SpaceportOpen.fetchOpenGallery({
      ...CREDENTIALS,
      page: 1,
      pageSize: 12,
      mediaType: 'PAINTING',
      tag: '',
      sort: 'latest',
    });

    expect(lastFetchCall()[0]).toBe(`${API_BASE}/api/open/gallery?page=1&pageSize=12&mediaType=PAINTING&sort=latest`);
  });

  it('缺少 clientId / clientSecret 时抛参数错误且不发请求', () => {
    expect(() => SpaceportOpen.fetchOpenGroups({ apiBase: API_BASE })).toThrow('参数 clientId 不能为空');
    expect(() => SpaceportOpen.fetchOpenSites({ apiBase: API_BASE, clientId: 'sp_test' })).toThrow(
      '参数 clientSecret 不能为空',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('429 限流错误按统一格式抛出', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      mockResponse(false, { error: { code: 'OPEN_DATA_RATE_LIMIT', message: '请求过于频繁' } }),
    );

    await expect(SpaceportOpen.fetchOpenGallery({ ...CREDENTIALS })).rejects.toThrow(
      '[SpaceportOpen] 请求过于频繁（code=OPEN_DATA_RATE_LIMIT）',
    );
  });
});
