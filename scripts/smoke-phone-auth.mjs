// 手机号授权链路（真实 wechat 模式，微信接口用本地 stub 顶替）。
// 覆盖线上最隐蔽的两个坑：
// 1. access_token 被微信判失效（40001/40014/42001）时，必须丢弃缓存重取并重试一次，
//    否则缓存的坏 token 会让所有手机号授权一直 502，直到服务重启。
// 2. 手机号 code 本身无效（40029）时不能重试、不能吞错，要原样返回 502。
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/app.mjs';

const calls = { token: 0, phone: [] };

const fake = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://stub');
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  if (url.pathname === '/cgi-bin/token') {
    calls.token += 1;
    return send({ access_token: `stub-token-${calls.token}`, expires_in: 7200 });
  }
  if (url.pathname === '/sns/jscode2session') {
    return send({ openid: 'stub-openid', session_key: 'stub-session-key' });
  }
  if (url.pathname === '/wxa/business/getuserphonenumber') {
    const token = url.searchParams.get('access_token');
    const code = JSON.parse(body || '{}').code;
    calls.phone.push({ token, code });
    if (token === 'stub-token-1') return send({ errcode: 40001, errmsg: 'invalid credential' });
    if (code === 'bad-code') return send({ errcode: 40029, errmsg: 'invalid code' });
    return send({
      errcode: 0,
      errmsg: 'ok',
      phone_info: { phoneNumber: '13800138000', purePhoneNumber: '13800138000', countryCode: '86' },
    });
  }
  res.writeHead(404);
  res.end('{}');
});

await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
const config = loadConfig({
  DATABASE_PATH: ':memory:',
  WECHAT_AUTH_MODE: 'wechat',
  WECHAT_APPID: 'wx_stub_app',
  WECHAT_APPSECRET: 'stub-secret',
  WECHAT_API_BASE_URL: `http://127.0.0.1:${fake.address().port}`,
  MOCK_WECHAT_PHONE: '15805320100',
});
// 40029 是测试里刻意注入的业务错误，不要让 logger 把预期内的 502 打成堆栈。
const app = createApp({ config, logger: { log() {}, warn() {}, error() {} } });
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.address().port}`;

const api = async (path, { token, body } = {}) => {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

try {
  const login = await api('/api/auth/login', { body: { code: 'wx-login-code' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.session.token;
  assert.match(token, /^ruyi_/);
  assert.equal(login.body.user.phone, '', '新用户不应自带手机号');

  // 第一次取号：缓存的 access_token 被微信判定失效，服务端应重取 token 再试一次。
  const phone = await api('/api/auth/phone', { token, body: { code: 'stale-token' } });
  assert.equal(phone.status, 200, JSON.stringify(phone.body));
  assert.equal(phone.body.user.phone, '13800138000');
  assert.equal(calls.token, 2, '失效后应重新获取一次 access_token');
  assert.deepEqual(calls.phone.slice(0, 2), [
    { token: 'stub-token-1', code: 'stale-token' },
    { token: 'stub-token-2', code: 'stale-token' },
  ], '第二次请求应使用刷新后的 token');

  // 手机号 code 无效：属于业务错误，不应重试，也不能吞掉。
  const bad = await api('/api/auth/phone', { token, body: { code: 'bad-code' } });
  assert.equal(bad.status, 502);
  assert.equal(bad.body.error.code, 'WECHAT_API_ERROR');
  assert.match(bad.body.error.message, /40029/);
  assert.equal(calls.token, 2, '业务错误不应再次刷新 token');

  // 已绑定的手机号要保持一致，且出现在 /api/me。
  const me = await api('/api/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.phone, '13800138000');

  // 未登录 / 会话失效时必须是 401，而不是 502。
  const anonymous = await api('/api/auth/phone', { body: { code: 'stale-token' } });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error.code, 'AUTH_REQUIRED');

  console.log('Phone authorization smoke test passed');
} finally {
  await new Promise((resolve) => app.close(resolve));
  await new Promise((resolve) => fake.close(resolve));
}
