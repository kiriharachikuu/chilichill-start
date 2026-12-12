/**
 * 厚嘴唇空间站开放平台 SDK v1.1.0
 * ------------------------------------------------------------------
 * 零依赖、单文件 UMD 构建，浏览器与 Node.js 双端可用：
 *
 * 浏览器（<script> 引入）：
 *   <script src="https://<空间站域名>/sdk/spaceport-open-sdk.js"></script>
 *   SpaceportOpen.buildAuthorizeUrl({ apiBase, clientId, redirectUri, scope: 'basic badges' })
 *   SpaceportOpen.handleCallback()
 *
 * Node.js（CommonJS，client_secret 绝不能出现在浏览器）：
 *   const SpaceportOpen = require('./spaceport-open-sdk.js');
 *   await SpaceportOpen.exchangeCode({ apiBase, clientId, clientSecret, redirectUri, code });
 *   await SpaceportOpen.fetchUserInfo({ apiBase, accessToken });
 *
 *   // 勋章发放（通道 A：应用凭证，需后台开通 badgeGrantEnabled）
 *   await SpaceportOpen.grantBadge({ apiBase, clientId, clientSecret, uid: 100001, badgeKey: 'fan-site-2026', requestId: 'order-42' });
 *   // 勋章发放（通道 B：用户令牌，只能发给令牌本人，uid 可省略）
 *   await SpaceportOpen.grantBadge({ apiBase, accessToken, badgeKey: 'fan-site-2026', requestId: 'order-42' });
 *
 *   // 公开只读数据（仅应用凭证通道，按应用限流 120 次/分钟）
 *   await SpaceportOpen.fetchOpenGroups({ apiBase, clientId, clientSecret, page: 1, pageSize: 20, regionCode: '440100', tag: 'minecraft', q: '关键词' });
 *   await SpaceportOpen.fetchOpenSites({ apiBase, clientId, clientSecret, page: 1, pageSize: 20, tag: 'fansite' });
 *   await SpaceportOpen.fetchOpenGallery({ apiBase, clientId, clientSecret, page: 1, pageSize: 20, mediaType: 'PAINTING', sort: 'latest' });
 *
 * 授权流程遵循 OAuth2 授权码模式：
 *   1. 引导用户跳转 authorize 授权页（buildAuthorizeUrl 自动生成并暂存 state）
 *   2. 用户确认后回到回调地址，前端用 handleCallback 校验 state 并取出 code
 *   3. 服务端用 exchangeCode 以 client_secret 换取访问令牌（secret 不得出现在浏览器）
 *   4. 用 fetchUserInfo 读取用户基础信息（id / uid / 昵称 / 头像）；
 *      scope 含 badges 时额外返回 badges 勋章列表
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SpaceportOpen = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SDK_VERSION = '1.1.0';
  // 默认授权范围为基础信息；可传 'basic badges'（空格分隔）追加勋章列表
  var DEFAULT_SCOPE = 'basic';
  var STATE_STORAGE_KEY = 'spaceport_open_oauth_state';

  function assertNonEmpty(value, name) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error('[SpaceportOpen] 参数 ' + name + ' 不能为空');
    }
    return value.trim();
  }

  function normalizeBase(apiBase) {
    var base = assertNonEmpty(apiBase, 'apiBase');
    return base.replace(/\/+$/, '');
  }

  /** 拼接 query 串：忽略 undefined / null / 空串参数 */
  function buildQuery(params) {
    var parts = [];
    for (var key in params) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) continue;
      var value = params[key];
      if (value === undefined || value === null || value === '') continue;
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    }
    return parts.length ? '?' + parts.join('&') : '';
  }

  /** 统一解包 JSON 响应：非 2xx 抛出与既有方法一致的中文错误 */
  function unwrapJson(response, fallbackMessage) {
    return response.json().then(function (data) {
      if (!response.ok) {
        var message = (data && data.error && data.error.message) || fallbackMessage;
        throw new Error('[SpaceportOpen] ' + message + '（code=' + ((data && data.error && data.error.code) || 'UNKNOWN') + '）');
      }
      return data;
    });
  }

  /** 生成 32 字节随机 state（优先 Web Crypto，Node 与旧环境回退 Math.random） */
  function randomState() {
    var bytes = new Uint8Array(32);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    var hex = '';
    for (var j = 0; j < bytes.length; j += 1) {
      hex += (bytes[j] < 16 ? '0' : '') + bytes[j].toString(16);
    }
    return hex;
  }

  /**
   * 构造授权页地址并暂存 state（浏览器专用）。
   * @param {object} options
   * @param {string} options.apiBase     空间站 API 根地址，如 https://spaceport.example.com
   * @param {string} options.clientId    后台「接入应用」分配的 client_id
   * @param {string} options.redirectUri 已在后台白名单注册的回调地址（精确匹配）
   * @param {string} [options.scope]     授权范围，空格分隔：basic（默认）/ badges，如 'basic badges'
   * @returns {string} 授权页完整 URL，直接 window.location.href 跳转即可
   */
  function buildAuthorizeUrl(options) {
    options = options || {};
    var base = normalizeBase(options.apiBase);
    var clientId = assertNonEmpty(options.clientId, 'clientId');
    var redirectUri = assertNonEmpty(options.redirectUri, 'redirectUri');
    var state = randomState();

    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem(STATE_STORAGE_KEY, state);
      } catch (error) {
        // 隐私模式下可能禁用存储：state 校验将退化为仅透传比对
      }
    }

    var params = [
      'client_id=' + encodeURIComponent(clientId),
      'redirect_uri=' + encodeURIComponent(redirectUri),
      'state=' + encodeURIComponent(state),
      'scope=' + encodeURIComponent(options.scope || DEFAULT_SCOPE),
    ];
    return base + '/oauth/authorize?' + params.join('&');
  }

  /**
   * 处理授权回调（浏览器专用）：在回调地址页调用。
   * 校验 state 防 CSRF，返回 { ok, code } / { ok:false, error } / { ok:false, error:'invalid_state' }。
   * @param {object} [options]
   * @param {string} [options.search] 回调 URL 的 query 串，默认取当前页面 location.search
   */
  function handleCallback(options) {
    options = options || {};
    var search = options.search;
    if (typeof search !== 'string') {
      if (typeof location === 'undefined') {
        throw new Error('[SpaceportOpen] handleCallback 仅能在浏览器环境调用，或显式传入 options.search');
      }
      search = location.search;
    }

    var params = new URLSearchParams(search);
    var error = params.get('error');
    if (error) {
      return { ok: false, error: error, errorDescription: params.get('error_description') };
    }

    var code = params.get('code');
    var state = params.get('state');
    if (!code || !state) {
      return { ok: false, error: 'invalid_request', errorDescription: '回调缺少 code 或 state 参数' };
    }

    var expectedState = null;
    if (typeof sessionStorage !== 'undefined') {
      try {
        expectedState = sessionStorage.getItem(STATE_STORAGE_KEY);
        sessionStorage.removeItem(STATE_STORAGE_KEY);
      } catch (error2) {
        // 同上：读取失败时跳过本地比对
      }
    }
    if (expectedState && expectedState !== state) {
      return { ok: false, error: 'invalid_state', errorDescription: 'state 校验失败，可能存在 CSRF 风险' };
    }

    return { ok: true, code: code, state: state };
  }

  /**
   * 授权码换取访问令牌（服务端专用，client_secret 绝不能在前端使用）。
   * @param {object} options
   * @param {string} options.apiBase       空间站 API 根地址
   * @param {string} options.clientId
   * @param {string} options.clientSecret
   * @param {string} options.redirectUri   必须与授权时完全一致
   * @param {string} options.code          回调拿到的授权码
   * @returns {Promise<{access_token, token_type, expires_in, scope, user}>}
   */
  function exchangeCode(options) {
    options = options || {};
    var base = normalizeBase(options.apiBase);
    var body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: assertNonEmpty(options.clientId, 'clientId'),
      client_secret: assertNonEmpty(options.clientSecret, 'clientSecret'),
      redirect_uri: assertNonEmpty(options.redirectUri, 'redirectUri'),
      code: assertNonEmpty(options.code, 'code'),
    });

    return fetch(base + '/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok) {
          var message = (data && data.error && data.error.message) || '令牌交换失败';
          throw new Error('[SpaceportOpen] ' + message + '（code=' + ((data && data.error && data.error.code) || 'UNKNOWN') + '）');
        }
        return data;
      });
    });
  }

  /**
   * 读取授权用户的基础信息（服务端专用）。
   * @param {object} options
   * @param {string} options.apiBase    空间站 API 根地址
   * @param {string} options.accessToken 访问令牌
   * @returns {Promise<{user:{id,uid,nickname,avatarUrl}, badges?:Array<{key,name,icon,grantedAt}>}>}
   *          scope 含 badges 时额外返回 badges 字段；仅 basic 时无该字段
   */
  function fetchUserInfo(options) {
    options = options || {};
    var base = normalizeBase(options.apiBase);
    var token = assertNonEmpty(options.accessToken, 'accessToken');

    return fetch(base + '/api/oauth/userinfo', {
      headers: { authorization: 'Bearer ' + token },
    }).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok) {
          var message = (data && data.error && data.error.message) || '读取用户信息失败';
          throw new Error('[SpaceportOpen] ' + message + '（code=' + ((data && data.error && data.error.code) || 'UNKNOWN') + '）');
        }
        return data;
      });
    });
  }

  /** 校验 uid 为正整数（勋章发放的目标用户对外编号） */
  function assertPositiveUid(uid) {
    if (typeof uid !== 'number' || !isFinite(uid) || Math.floor(uid) !== uid || uid <= 0) {
      throw new Error('[SpaceportOpen] 参数 uid 必须为正整数');
    }
    return uid;
  }

  /**
   * 发放外部勋章（POST /api/open/badges/grant），双通道二选一：
   * - 通道 A（服务端）：clientId + clientSecret，uid 必填，应用需后台开通 badgeGrantEnabled；
   * - 通道 B（用户令牌）：accessToken，只能给令牌本人发放，uid 可省略。
   * requestId 幂等：同一应用重复 requestId 返回 duplicate:true，不会重复发放。
   * @param {object} options
   * @param {string} options.apiBase        空间站 API 根地址
   * @param {string} [options.clientId]     通道 A：应用标识（与 clientSecret 成对）
   * @param {string} [options.clientSecret] 通道 A：应用密钥，只可在服务端使用
   * @param {string} [options.accessToken]  通道 B：用户访问令牌
   * @param {number} [options.uid]          目标用户 uid（正整数）；通道 A 必填，通道 B 可省略
   * @param {string} options.badgeKey       勋章 key（需为启用中的外部类勋章）
   * @param {string} options.requestId      幂等请求号，建议使用业务单号
   * @returns {Promise<{granted:boolean, duplicate:boolean, badgeKey:string, grantedAt:string}>}
   */
  function grantBadge(options) {
    options = options || {};
    var base = normalizeBase(options.apiBase);
    var badgeKey = assertNonEmpty(options.badgeKey, 'badgeKey');
    var requestId = assertNonEmpty(options.requestId, 'requestId');

    var hasClientCredentials =
      typeof options.clientId === 'string' && options.clientId.trim() !== '' &&
      typeof options.clientSecret === 'string' && options.clientSecret.trim() !== '';
    var hasAccessToken = typeof options.accessToken === 'string' && options.accessToken.trim() !== '';

    var headers = { 'content-type': 'application/json' };
    var payload = { badgeKey: badgeKey, requestId: requestId };

    if (hasClientCredentials) {
      // 通道 A：应用凭证，可指定任意用户
      headers['x-client-id'] = assertNonEmpty(options.clientId, 'clientId');
      headers['x-client-secret'] = assertNonEmpty(options.clientSecret, 'clientSecret');
      payload.uid = assertPositiveUid(options.uid);
    } else if (hasAccessToken) {
      // 通道 B：用户令牌，只能给令牌本人发放
      headers.authorization = 'Bearer ' + assertNonEmpty(options.accessToken, 'accessToken');
      if (options.uid !== undefined) {
        payload.uid = assertPositiveUid(options.uid);
      }
    } else {
      throw new Error('[SpaceportOpen] 需提供 clientId + clientSecret（应用凭证通道）或 accessToken（用户令牌通道）');
    }

    return fetch(base + '/api/open/badges/grant', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload),
    }).then(function (response) {
      return unwrapJson(response, '勋章发放失败');
    });
  }

  /** 公开只读数据接口通用请求（仅应用凭证通道，按应用限流 120 次/分钟） */
  function fetchOpenData(path, options, filterKeys, fallbackMessage) {
    options = options || {};
    var base = normalizeBase(options.apiBase);
    var headers = {
      'x-client-id': assertNonEmpty(options.clientId, 'clientId'),
      'x-client-secret': assertNonEmpty(options.clientSecret, 'clientSecret'),
    };

    var params = { page: options.page, pageSize: options.pageSize };
    for (var i = 0; i < filterKeys.length; i += 1) {
      params[filterKeys[i]] = options[filterKeys[i]];
    }

    return fetch(base + path + buildQuery(params), { headers: headers }).then(function (response) {
      return unwrapJson(response, fallbackMessage);
    });
  }

  /**
   * 公开群组列表（GET /api/open/groups，服务端专用，只返回已发布内容）。
   * @param {object} options
   * @param {string} options.apiBase       空间站 API 根地址
   * @param {string} options.clientId      应用标识
   * @param {string} options.clientSecret  应用密钥，只可在服务端使用
   * @param {number} [options.page]        页码，默认 1
   * @param {number} [options.pageSize]    每页条数，1–50，默认 20
   * @param {string} [options.regionCode]  行政区划代码筛选
   * @param {string} [options.type]        群类型筛选
   * @param {string} [options.tag]         标签 slug 筛选
   * @param {string} [options.q]           关键词搜索
   * @returns {Promise<{page,pageSize,total,items:Array}>}
   */
  function fetchOpenGroups(options) {
    return fetchOpenData('/api/open/groups', options, ['regionCode', 'type', 'tag', 'q'], '读取公开群组数据失败');
  }

  /**
   * 公开站点导航列表（GET /api/open/sites，服务端专用，只返回已发布内容）。
   * @param {object} options
   * @param {string} options.apiBase       空间站 API 根地址
   * @param {string} options.clientId      应用标识
   * @param {string} options.clientSecret  应用密钥，只可在服务端使用
   * @param {number} [options.page]        页码，默认 1
   * @param {number} [options.pageSize]    每页条数，1–50，默认 20
   * @param {string} [options.tag]         标签 slug 筛选
   * @param {string} [options.q]           关键词搜索
   * @returns {Promise<{page,pageSize,total,items:Array}>}
   */
  function fetchOpenSites(options) {
    return fetchOpenData('/api/open/sites', options, ['tag', 'q'], '读取公开站点数据失败');
  }

  /**
   * 公开画廊作品列表（GET /api/open/gallery，服务端专用，只返回已发布内容）。
   * @param {object} options
   * @param {string} options.apiBase       空间站 API 根地址
   * @param {string} options.clientId      应用标识
   * @param {string} options.clientSecret  应用密钥，只可在服务端使用
   * @param {number} [options.page]        页码，默认 1
   * @param {number} [options.pageSize]    每页条数，1–50，默认 20
   * @param {string} [options.mediaType]   PAINTING | PHOTOGRAPHY
   * @param {string} [options.tag]         标签名称筛选
   * @param {string} [options.sort]        latest | hot，默认 hot
   * @returns {Promise<{page,pageSize,total,items:Array}>}
   */
  function fetchOpenGallery(options) {
    return fetchOpenData('/api/open/gallery', options, ['mediaType', 'tag', 'sort'], '读取公开画廊数据失败');
  }

  return {
    version: SDK_VERSION,
    defaultScope: DEFAULT_SCOPE,
    buildAuthorizeUrl: buildAuthorizeUrl,
    handleCallback: handleCallback,
    exchangeCode: exchangeCode,
    fetchUserInfo: fetchUserInfo,
    grantBadge: grantBadge,
    fetchOpenGroups: fetchOpenGroups,
    fetchOpenSites: fetchOpenSites,
    fetchOpenGallery: fetchOpenGallery,
  };
});
