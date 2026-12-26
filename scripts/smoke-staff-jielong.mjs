// Staff-only fixed-format jielong (员工接龙) smoke test.
// Covers server-side staff verification, 401/403 guards, activity creation,
// participation / update / cancel, summaries, close / deadline locks, plus the
// mini-program page flows (verify -> list -> create -> detail) against a live
// in-memory API with a stubbed wx runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadConfig, DEFAULT_STAFF_ACCESS_CODE } from '../server/config.mjs';
import { createApp } from '../server/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mpRoot = path.join(root, 'miniprogram');
// The real mini-program menu (only these four meal sets are sellable packages).
const PACKAGE_NAMES = ['38元·A招牌套餐', '38元·B时令套餐', '58元·如一科会餐（时令款）', '98元·如一科会餐（轻奢款）'];
const [PKG_A, PKG_B, PKG_58, PKG_98] = PACKAGE_NAMES;
const cache = new Map();
function loadCjs(file) {
  const full = file.endsWith('.js') ? file : `${file}.js`;
  if (cache.has(full)) return cache.get(full).exports;
  const module = { exports: {} };
  cache.set(full, module);
  const fn = vm.runInThisContext(`(function (require, module, exports) {\n${fs.readFileSync(full, 'utf8')}\n})`, { filename: full });
  fn((rel) => loadCjs(path.resolve(path.dirname(full), rel)), module, module.exports);
  return module.exports;
}

/* ---------- config resolution checks ---------- */
assert.equal(loadConfig({ WECHAT_AUTH_MODE: 'mock' }).staff.accessCode, DEFAULT_STAFF_ACCESS_CODE, '未配置时回退默认员工口令');
assert.equal(loadConfig({ WECHAT_AUTH_MODE: 'mock' }).staff.usingDefaultCode, true);
const customCfg = loadConfig({ WECHAT_AUTH_MODE: 'mock', STAFF_ACCESS_CODE: '  my-staff-code  ' });
assert.equal(customCfg.staff.accessCode, 'my-staff-code', 'STAFF_ACCESS_CODE 可覆盖默认口令');
assert.equal(customCfg.staff.usingDefaultCode, false);
const defaultForwardCfg = loadConfig({ WECHAT_AUTH_MODE: 'mock' });
assert.equal(defaultForwardCfg.staff.forwardUrl, '', 'JIELONG_FORWARD_URL 默认空字符串');
assert.equal(defaultForwardCfg.staff.forwardToken, '', 'JIELONG_FORWARD_TOKEN 默认空字符串');
assert.equal(defaultForwardCfg.staff.forwardTimeoutMs, 5000, '转发超时默认 5000ms');
const customForwardCfg = loadConfig({
  WECHAT_AUTH_MODE: 'mock',
  JIELONG_FORWARD_URL: '  https://example.com/hook  ',
  JIELONG_FORWARD_TOKEN: '  secret-token  ',
});
assert.equal(customForwardCfg.staff.forwardUrl, 'https://example.com/hook');
assert.equal(customForwardCfg.staff.forwardToken, 'secret-token');

const testConfig = loadConfig({
  DATABASE_PATH: ':memory:',
  WECHAT_AUTH_MODE: 'mock',
  JIELONG_FORWARD_TIMEOUT_MS: '120',
});
const server = createApp({
  config: testConfig,
  logger: { log() {}, warn() {}, error: console.error },
});
// Simulate local/production menu rows that are NOT sellable meal packages:
// soup category product, and a disabled legacy 38元A product. The seeded menu
// already includes 定制餐示例 (id 'd') as an available non-package demo item.
server.db.tx(() => {
  const now = new Date().toISOString();
  server.db.run("INSERT INTO categories (id, label, emoji, sort, created_at) VALUES ('soup', '例汤', '', 2, :now)", { now });
  server.db.run(`INSERT INTO products (id, category_id, name, price_fen, list_price_fen, description, emoji, image_url, available, sort, created_at, updated_at)
    VALUES ('soup', 'soup', '例汤', 500, 500, '每日例汤', '', '', 1, 10, :now, :now)`, { now });
  server.db.run(`INSERT INTO products (id, category_id, name, price_fen, list_price_fen, description, emoji, image_url, available, sort, created_at, updated_at)
    VALUES ('c', 'a', '38元A套餐：三荤三素+两主食', 3724, 3800, '已下架旧套餐', '', '', 0, 2, :now, :now)`, { now });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const apiBase = `http://127.0.0.1:${server.address().port}`;

/* ---------- mock external forward endpoint ---------- */
const mockForwardRequests = [];
let mockForwardMode = 'ok';
const mockForwardServer = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  mockForwardRequests.push({ method: req.method, url: req.url, headers: req.headers, raw, body });
  if (mockForwardMode === 'error500') {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('mock forward failure');
    return;
  }
  if (mockForwardMode === 'slow') {
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    }
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
});
await new Promise((resolve) => mockForwardServer.listen(0, '127.0.0.1', resolve));
const mockForwardUrl = `http://127.0.0.1:${mockForwardServer.address().port}/webhook`;
async function unusedLocalUrl() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}/webhook`;
}

/* ---------- wx runtime stub ---------- */
const storage = {};
const log = [];
const wxRequestLog = [];
const clipboardCalls = [];
const modalCalls = [];
const scrollCalls = [];
let privacyHook = null;
let privacyAgreed = false;
let clipboardMode = 'ok';
let activePage = null;
let loginCode = 'mock:staff-smoke-a';
const wait = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

globalThis.wx = {
  getStorageSync: (k) => storage[k] ?? '',
  setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: (k) => { delete storage[k]; },
  login: ({ success }) => success({ code: loginCode }),
  request: ({ url, method, data, header, success, fail }) => {
    wxRequestLog.push(url);
    fetch(url, {
      method,
      headers: header,
      body: method && method !== 'GET' && data !== undefined ? JSON.stringify(data) : undefined,
    })
      .then(async (r) => success({ statusCode: r.status, data: await r.json() }))
      .catch((e) => fail({ errMsg: e.message }));
  },
  navigateTo: ({ url }) => { log.push(['navigateTo', url]); },
  redirectTo: ({ url }) => { log.push(['redirectTo', url]); },
  switchTab: ({ url }) => { log.push(['switchTab', url]); },
  navigateBack: () => log.push(['navigateBack']),
  showToast: ({ title }) => log.push(['toast', title]),
  showModal: (options) => {
    modalCalls.push(options.title || '');
    log.push(['modal', options.title || '', options.content || '']);
    if (options.success) options.success({ confirm: true, cancel: false });
  },
  makePhoneCall: () => {},
  setNavigationBarTitle: () => {},
  stopPullDownRefresh: () => {},
  showShareMenu: () => {},
  pageScrollTo: (options) => {
    scrollCalls.push(options);
    log.push(['pageScrollTo', options.selector || '']);
  },
  onNeedPrivacyAuthorization: (hook) => { privacyHook = hook; },
  getPrivacySetting: ({ success }) => success({
    needAuthorization: !privacyAgreed,
    privacyContractName: '《用户隐私保护指引》',
  }),
  openPrivacyContract: () => { log.push(['openPrivacyContract']); },
  setClipboardData: ({ data, success, fail }) => {
    clipboardCalls.push(data);
    const failWith = (err) => { if (fail) fail(err); };
    if (clipboardMode === 'fail') {
      failWith({ errMsg: 'setClipboardData:fail system error' });
      return;
    }
    if (clipboardMode === 'undeclared') {
      failWith({ errno: 112, errMsg: 'setClipboardData:fail api scope is not declared in the privacy agreement' });
      return;
    }
    if (clipboardMode === 'errno112') {
      failWith({ errno: 112, errMsg: 'setClipboardData:fail system error' });
      return;
    }
    if (clipboardMode === 'undeclared-text') {
      failWith({ errMsg: 'setClipboardData:fail not declared in the privacy agreement' });
      return;
    }
    if (clipboardMode === 'privacy' && !privacyAgreed) {
      const resolve = (result) => {
        if (result && result.event === 'agree') {
          privacyAgreed = true;
          if (success) success({});
        } else {
          failWith({ errMsg: 'setClipboardData:fail privacy permission is not authorized', errno: 112 });
        }
      };
      if (typeof privacyHook === 'function') privacyHook(resolve);
      else failWith({ errMsg: 'setClipboardData:fail privacy permission is not authorized', errno: 112 });
      return;
    }
    if (success) success({});
  },
};

globalThis.getCurrentPages = () => (activePage ? [activePage] : []);
let app;
const pages = {};
let current;
globalThis.App = (def) => { app = def; };
globalThis.getApp = () => app;
globalThis.Page = (def) => { pages[current] = def; };
function page(name) {
  const inst = Object.create(pages[name]);
  inst.data = JSON.parse(JSON.stringify(pages[name].data));
  inst.setData = function setData(patch, callback) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let target = this.data;
      while (parts.length > 1) target = target[parts.shift()];
      target[parts[0]] = value;
    }
    if (typeof callback === 'function') callback();
  };
  return inst;
}
function loadPage(key, relative) {
  current = key;
  loadCjs(path.join(mpRoot, relative));
}

loadCjs(path.join(mpRoot, 'app.js'));
app.onLaunch({ query: {} });
app.globalData.apiBase = apiBase;
loadPage('me', 'pages/me/me.js');
loadPage('staff-verify', 'pages/staff-jielong/verify/verify.js');
loadPage('staff-list', 'pages/staff-jielong/list/list.js');
loadPage('staff-create', 'pages/staff-jielong/create/create.js');
loadPage('staff-detail', 'pages/staff-jielong/detail/detail.js');

const ev = (dataset = {}) => ({ currentTarget: { dataset }, detail: { value: dataset.value } });
async function api(pathname, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${apiBase}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}
function expectError(result, status, code) {
  assert.equal(result.status, status, `期望 HTTP ${status}，实际 ${result.status}: ${JSON.stringify(result.data)}`);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.error.code, code, `期望错误码 ${code}，实际 ${JSON.stringify(result.data.error)}`);
  return result.data.error;
}
function toastTitles() {
  return log.filter((entry) => entry[0] === 'toast').map((entry) => entry[1]);
}
function lastNav() {
  return log.filter((entry) => entry[0] === 'navigateTo' || entry[0] === 'redirectTo').at(-1);
}
function resetPageSession(wxLoginCode) {
  if (wxLoginCode) loginCode = wxLoginCode;
  app.clearSession();
  app.globalData.staff = null;
  delete storage.ruyiLoggedOut;
}

async function loginApi(code) {
  const result = await api('/api/auth/login', { method: 'POST', body: { code } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.session.token;
}

try {
  /* ---------- 1. app.json / page files / mini-program wiring ---------- */
  const appJson = JSON.parse(fs.readFileSync(path.join(mpRoot, 'app.json'), 'utf8'));
  for (const pagePath of [
    'pages/staff-jielong/verify/verify',
    'pages/staff-jielong/list/list',
    'pages/staff-jielong/create/create',
    'pages/staff-jielong/detail/detail',
  ]) {
    assert.ok(appJson.pages.includes(pagePath), `app.json 应注册 ${pagePath}`);
  }
  const verifyWxml = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/verify/verify.wxml'), 'utf8');
  const listWxml = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/list/list.wxml'), 'utf8');
  const listJs = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/list/list.js'), 'utf8');
  const createWxml = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/create/create.wxml'), 'utf8');
  const detailWxml = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/detail/detail.wxml'), 'utf8');
  const detailJs = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/detail/detail.js'), 'utf8');
  const detailJson = JSON.parse(fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/detail/detail.json'), 'utf8'));
  const createJs = fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong/create/create.js'), 'utf8');
  assert.match(verifyWxml, /员工口令/);
  assert.match(listJs, /进行中/);
  assert.match(listJs, /已结束/);
  assert.match(listWxml, /scopes/);
  assert.match(listWxml, /activities/);
  assert.match(listWxml, /发起接龙/);
  assert.match(createWxml, /固定格式/);
  assert.match(createWxml, /推荐/);
  assert.match(createWxml, /套餐选项/);
  assert.match(createWxml, /togglePackage/);
  assert.match(createWxml, /pickRecommended/);
  assert.match(createWxml, /packages/);
  assert.match(createWxml, /至少/);
  assert.ok(!createWxml.includes('onOptionInput'), '移除自由输入套餐名称的输入框');
  assert.ok(!createWxml.includes('addOption'), '移除添加自定义选项入口');
  assert.ok(!createWxml.includes('removeOption'), '移除自定义选项删除入口');
  assert.ok(!createWxml.includes('placeholder="如：58元套餐"'));
  assert.ok(createWxml.includes('不支持自由输入'));
  assert.match(detailWxml, /固定格式/);
  assert.match(detailWxml, /推荐/);
  assert.match(detailWxml, /关闭接龙/);
  assert.match(detailWxml, /新增客户订单/);
  assert.match(detailWxml, /我的录入/);
  assert.match(detailWxml, /复制接龙文字（转发微信）/);
  assert.match(detailWxml, /bindtap="copyShareText"/);
  assert.match(detailWxml, /bindtap="editEntry"/);
  assert.match(detailWxml, /bindtap="cancelEntry"/);
  assert.match(detailWxml, /disabled="\{\{!entries\.length\}\}"/);
  assert.match(detailWxml, /份数（正整数/);
  assert.equal(detailJson.usingComponents['privacy-popup'], '/components/privacy-popup/privacy-popup', 'detail.json 注册 privacy-popup');
  assert.match(detailWxml, /<privacy-popup/);
  assert.match(detailWxml, /show="\{\{privacyShow\}\}"/);
  assert.match(detailWxml, /contractName="\{\{privacyContractName\}\}"/);
  assert.match(detailWxml, /bind:agree="onPrivacyAgree"/);
  assert.match(detailWxml, /bind:disagree="onPrivacyDisagree"/);
  assert.match(detailWxml, /暂无我的录入，请在上方新增客户订单/);
  assert.match(detailWxml, /user-select="\{\{true\}\}"/);
  assert.match(detailWxml, /\{\{copyFallbackText\}\}/);
  assert.match(detailWxml, /bindtap="closeCopyFallback"/);
  assert.match(detailWxml, /手动复制/);
  assert.match(detailWxml, /读取你的剪切板/);
  assert.match(detailWxml, /copy-fallback-hint/);
  assert.match(detailWxml, />关闭</);
  const orderHead = detailWxml.indexOf('head-card');
  const orderForm = detailWxml.indexOf('id="order-form"');
  const orderMy = detailWxml.indexOf('my-card');
  const orderRoster = detailWxml.indexOf('roster-card');
  assert.ok(detailWxml.includes('participate-card'));
  assert.ok(orderHead >= 0 && orderForm > orderHead, '汇总卡片在新增订单表单之前');
  assert.ok(orderMy > orderForm, '新增订单表单在我的录入之前');
  assert.ok(orderRoster > orderMy, '接龙名单与复制按钮在详情页最下方');
  assert.match(detailJs, /\/api\/staff\/jielong\/activities/);
  assert.match(detailJs, /setClipboardData/);
  assert.match(detailJs, /已复制，可直接粘贴到微信发送/);
  assert.match(detailJs, /暂无接龙记录/);
  assert.match(detailJs, /需先同意隐私保护指引才能复制/);
  assert.match(detailJs, /当前《用户隐私保护指引》尚未声明剪切板用途，审核通过后即可一键复制；也可先长按下方接龙文字手动复制/);
  assert.match(detailJs, /复制失败，可长按下方文字手动复制/);
  assert.match(detailJs, /api scope is not declared/);
  assert.ok(!detailJs.includes("title: '复制提示'"), '复制失败不再用 showModal 叠加兜底区');
  assert.match(detailJs, /handlePrivacyRequest/);
  assert.match(detailJs, /onPrivacyAgree/);
  assert.match(detailJs, /onPrivacyDisagree/);
  assert.match(detailJs, /refreshPrivacySetting/);
  assert.match(detailJs, /getPrivacySetting/);
  assert.match(detailJs, /pageScrollTo/);
  assert.match(detailJs, /'#order-form'/);
  assert.match(detailJs, /'PUT'/);
  assert.match(detailJs, /'DELETE'/);
  assert.ok(!detailJs.includes('/entries/mine'), '不再使用不精确的 entries/mine');
  assert.match(createJs, /recommendedIndex/);
  assert.match(createJs, /\/api\/staff\/jielong\/packages/);
  assert.ok(!createJs.includes('onOptionInput'), '移除自由输入套餐逻辑');
  assert.ok(!createJs.includes('addOption'));
  assert.ok(!createJs.includes('removeOption'));
  const meSource = fs.readFileSync(path.join(mpRoot, 'pages/me/me.js'), 'utf8');
  assert.match(meSource, /员工接龙/);
  assert.match(meSource, /\/pages\/staff-jielong\/verify\/verify/);
  for (const rel of ['verify/verify', 'list/list', 'create/create', 'detail/detail']) {
    assert.ok(fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong', `${rel}.wxss`), 'utf8').length > 0);
    assert.ok(JSON.parse(fs.readFileSync(path.join(mpRoot, 'pages/staff-jielong', `${rel}.json`), 'utf8')).navigationBarTitleText);
  }

  /* ---------- 2. unauthenticated / non-staff guards ---------- */
  const tokenA = await loginApi('mock:staff-smoke-a');
  const tokenB = await loginApi('mock:staff-smoke-b');
  const tokenC = await loginApi('mock:staff-smoke-c');
  const tokenD = await loginApi('mock:staff-smoke-d');
  const tokenE = await loginApi('mock:staff-smoke-e');

  expectError(await api('/api/staff/me'), 401, 'AUTH_REQUIRED');
  const meA = await api('/api/staff/me', { token: tokenA });
  assert.equal(meA.status, 200);
  assert.equal(meA.data.isStaff, false);
  assert.equal(meA.data.staff, null);

  expectError(await api('/api/staff/jielong/activities'), 401, 'AUTH_REQUIRED');
  expectError(await api('/api/staff/jielong/activities', { token: tokenA }), 403, 'STAFF_ONLY');
  expectError(await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { title: 'x' } }), 403, 'STAFF_ONLY');
  expectError(await api('/api/staff/jielong/activities/jl_missing', { token: tokenA }), 403, 'STAFF_ONLY');
  expectError(await api('/api/staff/jielong/packages'), 401, 'AUTH_REQUIRED');
  expectError(await api('/api/staff/jielong/packages', { token: tokenA }), 403, 'STAFF_ONLY');
  const nonStaffPackages = await api('/api/staff/jielong/packages', { token: tokenE });
  expectError(nonStaffPackages, 403, 'STAFF_ONLY');
  assert.ok(!JSON.stringify(nonStaffPackages.data).includes('如一科会餐'), '非员工看不到真实套餐');
  expectError(await api('/api/staff/jielong/activities/jl_missing/entries', { method: 'POST', token: tokenA, body: { name: 'x' } }), 403, 'STAFF_ONLY');
  expectError(await api('/api/staff/jielong/activities/jl_missing/entries/je_missing', { method: 'PUT', token: tokenA, body: { name: 'x' } }), 403, 'STAFF_ONLY');
  expectError(await api('/api/staff/jielong/activities/jl_missing/entries/je_missing', { method: 'DELETE', token: tokenA }), 403, 'STAFF_ONLY');

  const emptyCode = expectError(await api('/api/staff/verify', { method: 'POST', token: tokenA, body: { code: '' } }), 400, 'CODE_REQUIRED');
  assert.match(emptyCode.message, /口令/);
  const wrongCode = expectError(await api('/api/staff/verify', { method: 'POST', token: tokenA, body: { code: 'wrong-code' } }), 403, 'INVALID_STAFF_CODE');
  assert.equal(wrongCode.message, '员工口令不正确');
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM staff_members WHERE user_id = :id', { id: 'mock_staff-smoke-a' }).n, 0, '口令错误不写库');

  /* ---------- 3. staff verification persists and needs no repeat code ---------- */
  const verifyA = await api('/api/staff/verify', {
    method: 'POST',
    token: tokenA,
    body: { code: DEFAULT_STAFF_ACCESS_CODE, name: '张三', phone: '13800000001', joinedAt: '2026-01-02' },
  });
  assert.equal(verifyA.status, 200, JSON.stringify(verifyA.data));
  assert.equal(verifyA.data.isStaff, true);
  assert.equal(verifyA.data.staff.name, '张三');
  assert.equal(verifyA.data.staff.phone, '13800000001');
  assert.equal(verifyA.data.staff.joinedAt, '2026-01-02');
  assert.equal(verifyA.data.staff.enabled, true);
  const staffAId = verifyA.data.staff.id;
  const verifyA2 = await api('/api/staff/verify', { method: 'POST', token: tokenA, body: { code: DEFAULT_STAFF_ACCESS_CODE } });
  assert.equal(verifyA2.status, 200);
  assert.equal(verifyA2.data.staff.id, staffAId, '重复验证不新建员工记录');
  assert.equal(verifyA2.data.staff.name, '张三', '未传姓名时保留已登记姓名');
  const staffRowA = server.db.one('SELECT * FROM staff_members WHERE user_id = :id', { id: 'mock_staff-smoke-a' });
  assert.ok(staffRowA);
  assert.equal(staffRowA.enabled, 1);
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM staff_members WHERE user_id = :id', { id: 'mock_staff-smoke-a' }).n, 1);
  const meA2 = await api('/api/staff/me', { token: tokenA });
  assert.equal(meA2.data.isStaff, true);
  assert.equal(meA2.data.staff.id, staffAId);

  expectError(
    await api('/api/staff/verify', { method: 'POST', token: tokenA, body: { code: DEFAULT_STAFF_ACCESS_CODE, phone: '12345' } }),
    400, 'INVALID_PHONE',
  );
  expectError(
    await api('/api/staff/verify', { method: 'POST', token: tokenA, body: { code: DEFAULT_STAFF_ACCESS_CODE, joinedAt: '2026/01/02' } }),
    400, 'INVALID_JOINED_AT',
  );

  for (const [token, name] of [[tokenB, '李四'], [tokenC, '王五'], [tokenD, '赵六']]) {
    const verified = await api('/api/staff/verify', { method: 'POST', token, body: { code: DEFAULT_STAFF_ACCESS_CODE, name } });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
    assert.equal(verified.data.staff.name, name);
    assert.match(verified.data.staff.joinedAt, /^\d{4}-\d{2}-\d{2}$/);
  }

  /* ---------- 3b. real menu packages: staff-only, filtered, default recommended ---------- */
  const packagesRes = await api('/api/staff/jielong/packages', { token: tokenA });
  assert.equal(packagesRes.status, 200, JSON.stringify(packagesRes.data));
  assert.deepEqual(
    packagesRes.data.packages.map((item) => item.name),
    PACKAGE_NAMES,
    '只返回真实在售套餐，过滤例汤/定制餐示例/已下架旧套餐',
  );
  assert.equal(packagesRes.data.total, 4);
  assert.equal(packagesRes.data.recommendedIndex, 2, '默认推荐 58元·如一科会餐（时令款）');
  assert.equal(packagesRes.data.recommendedId, 'b');
  assert.equal(packagesRes.data.packages.filter((item) => item.recommended).length, 1);
  assert.equal(packagesRes.data.packages[2].recommended, true);
  for (const item of packagesRes.data.packages) {
    assert.ok(item.id);
    assert.ok(item.name.length <= 20, `真实套餐名称不超过 20 字: ${item.name}=${item.name.length}`);
    assert.ok(Number.isFinite(item.price));
  }
  const packageNamesText = packagesRes.data.packages.map((item) => item.name).join('|');
  assert.ok(!packageNamesText.includes('例汤'), '过滤例汤');
  assert.ok(!packageNamesText.includes('定制餐示例'), '过滤定制餐示例');
  assert.ok(!packageNamesText.includes('三荤三素'), '过滤已下架旧 38 元 A 套餐');
  assert.ok(!packageNamesText.includes('面食套餐'), '不包含不存在的面食套餐');

  // 没有 58元时令套餐时回退推荐第一个；完全无套餐时返回空列表。
  server.db.run("UPDATE products SET available = 0 WHERE id = 'b'");
  const fallbackPackages = await api('/api/staff/jielong/packages', { token: tokenA });
  assert.equal(fallbackPackages.status, 200);
  assert.deepEqual(fallbackPackages.data.packages.map((item) => item.name), [PKG_A, PKG_B, PKG_98]);
  assert.equal(fallbackPackages.data.recommendedIndex, 0, '没有默认推荐套餐时推荐第一个');
  assert.equal(fallbackPackages.data.packages[0].recommended, true);
  server.db.run("UPDATE products SET available = 1 WHERE id = 'b'");

  server.db.run('UPDATE products SET available = 0');
  const noPackages = await api('/api/staff/jielong/packages', { token: tokenA });
  assert.equal(noPackages.status, 200);
  assert.deepEqual(noPackages.data.packages, []);
  assert.equal(noPackages.data.recommendedIndex, 0);
  assert.equal(noPackages.data.total, 0);
  server.db.run('UPDATE products SET available = 1');
  server.db.run("UPDATE products SET available = 0 WHERE id = 'c'");
  const restoredPackages = await api('/api/staff/jielong/packages', { token: tokenA });
  assert.equal(restoredPackages.data.recommendedIndex, 2);

  /* ---------- 4. create activity validations + fixed format ---------- */
  const futureDeadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const createBase = { title: '今日员工餐', deadline: futureDeadline, options: [PKG_58, PKG_A], recommendedIndex: 0 };
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, title: '' } }),
    400, 'TITLE_REQUIRED',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, title: '字'.repeat(41) } }),
    400, 'INVALID_TITLE',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, options: [] } }),
    400, 'INVALID_OPTIONS',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, options: [PKG_58, PKG_58] } }),
    400, 'DUPLICATE_OPTION',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, options: Array.from({ length: 11 }, (_, i) => `套餐${i}`) } }),
    400, 'INVALID_OPTIONS',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, options: ['x'.repeat(21)] } }),
    400, 'INVALID_OPTIONS',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, deadline: 'tomorrow' } }),
    400, 'INVALID_DEADLINE',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, deadline: new Date(Date.now() - 1000).toISOString() } }),
    400, 'DEADLINE_PASSED',
  );
  expectError(
    await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, recommendedIndex: 5 } }),
    400, 'INVALID_RECOMMENDED',
  );

  const created1 = await api('/api/staff/jielong/activities', { method: 'POST', token: tokenA, body: { ...createBase, notice: '请于 11:30 前完成' } });
  assert.equal(created1.status, 201, JSON.stringify(created1.data));
  const activity1 = created1.data.activity;
  const activity1Id = activity1.id;
  assert.equal(activity1.title, '今日员工餐');
  assert.equal(activity1.status, 'active');
  assert.equal(activity1.statusText, '进行中');
  assert.equal(activity1.canJoin, true);
  assert.equal(activity1.isCreator, true);
  assert.equal(activity1.canClose, true);
  assert.equal(activity1.creatorName, '张三');
  assert.equal(activity1.recommendedIndex, 0);
  assert.deepEqual(activity1.options, [
    { index: 0, label: PKG_58, recommended: true },
    { index: 1, label: PKG_A, recommended: false },
  ]);
  assert.match(activity1.formatText, /姓名 \+ 套餐 \+ 份数 \+ 备注/);
  assert.deepEqual(activity1.summary, {
    totalPeople: 0,
    totalQuantity: 0,
    optionCounts: [
      { index: 0, label: PKG_58, people: 0, quantity: 0 },
      { index: 1, label: PKG_A, people: 0, quantity: 0 },
    ],
  });

  // Non-staff can never see or touch jielong data.
  const nonStaffList = expectError(await api('/api/staff/jielong/activities', { token: tokenE }), 403, 'STAFF_ONLY');
  assert.equal(nonStaffList.message, '仅员工可使用');
  const nonStaffDetail = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenE });
  expectError(nonStaffDetail, 403, 'STAFF_ONLY');
  assert.ok(!JSON.stringify(nonStaffDetail.data).includes('今日员工餐'), '非员工响应不泄露接龙标题');
  expectError(await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenE, body: { name: '偷看' } }), 403, 'STAFF_ONLY');
  expectError(await api(`/api/staff/jielong/activities/${activity1Id}/entries/je_missing`, { method: 'DELETE', token: tokenE }), 403, 'STAFF_ONLY');
  expectError(await api(`/api/staff/jielong/activities/${activity1Id}/close`, { method: 'POST', token: tokenE }), 403, 'STAFF_ONLY');

  /* ---------- 5. customer-order entries: multi per staff, no 99 cap, duplicate rules, edit/cancel/ownership ---------- */
  const detailForB = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(detailForB.status, 200);
  assert.equal(detailForB.data.staffName, '李四');
  assert.equal(detailForB.data.activity.isCreator, false);
  assert.equal(detailForB.data.activity.canClose, false);
  assert.deepEqual(detailForB.data.activity.entries, []);
  assert.deepEqual(detailForB.data.activity.myEntries, []);
  assert.equal(detailForB.data.activity.shareText, '');
  assert.equal(detailForB.data.activity.myEntry, undefined, '不再有单条 myEntry');

  // 同一员工 B 可录入多条不同客户订单；未选套餐默认推荐项，份数默认 1。
  const entryB1Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '李四' } });
  assert.equal(entryB1Res.status, 201, JSON.stringify(entryB1Res.data));
  assert.equal(entryB1Res.data.created, true);
  const entryB1 = entryB1Res.data.entry;
  assert.ok(entryB1.id);
  assert.equal(entryB1.optionIndex, 0, '未选套餐时默认推荐/第一个选项');
  assert.equal(entryB1.optionLabel, PKG_58);
  assert.equal(entryB1.quantity, 1, '未填份数默认 1');
  assert.equal(entryB1.note, '');
  assert.equal(entryB1.seq, 1);
  assert.equal(entryB1.mine, true);
  assert.equal(entryB1.text, `1. 李四 ${PKG_58} 1份`);
  assert.equal(entryB1Res.data.activity.summary.totalPeople, 1);
  assert.equal(entryB1Res.data.activity.summary.totalQuantity, 1);
  assert.equal(entryB1Res.data.activity.shareText, `1. 李四 ${PKG_58} 1份`);
  assert.deepEqual(entryB1Res.data.activity.entries.map((item) => item.id), [entryB1.id]);

  const entryB2Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: '王五', optionIndex: 1, quantity: 2, note: '不要辣' },
  });
  assert.equal(entryB2Res.status, 201, '同一员工可录入多条客户订单');
  const entryB2 = entryB2Res.data.entry;
  assert.notEqual(entryB2.id, entryB1.id);
  assert.equal(entryB2.text, `2. 王五 ${PKG_A} 2份（不要辣）`);
  assert.equal(entryB2Res.data.activity.summary.totalPeople, 2);
  assert.equal(entryB2Res.data.activity.summary.totalQuantity, 3);
  assert.equal(server.db.one(
    'SELECT COUNT(*) AS n FROM jielong_entries WHERE activity_id = :a AND user_id = :u',
    { a: activity1Id, u: 'mock_staff-smoke-b' },
  ).n, 2, '同一员工在同一活动可有多条记录');

  // 份数不再限制 1-99：120、1000 均允许。
  const entryB3Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: '大份客户', optionIndex: 0, quantity: 120 },
  });
  assert.equal(entryB3Res.status, 201, JSON.stringify(entryB3Res.data));
  const entryB3 = entryB3Res.data.entry;
  assert.equal(entryB3.quantity, 120);
  assert.equal(entryB3.text, `3. 大份客户 ${PKG_58} 120份`);
  assert.equal(entryB3Res.data.activity.summary.totalPeople, 3);
  assert.equal(entryB3Res.data.activity.summary.totalQuantity, 123);

  const invalidEntries = [
    [{ name: '不合格', quantity: 0 }, 'INVALID_QUANTITY'],
    [{ name: '不合格', quantity: -1 }, 'INVALID_QUANTITY'],
    [{ name: '不合格', quantity: 1.5 }, 'INVALID_QUANTITY'],
    [{ name: '不合格', quantity: 'abc' }, 'INVALID_QUANTITY'],
    [{ name: '不合格', quantity: '9007199254740993' }, 'INVALID_QUANTITY'],
    [{ name: '不合格', optionIndex: 2 }, 'INVALID_OPTION'],
    [{ name: '不合格', optionIndex: -1 }, 'INVALID_OPTION'],
    [{ name: '' }, 'INVALID_NAME'],
    [{ name: '名'.repeat(21) }, 'INVALID_NAME'],
    [{ name: '不合格', note: '备'.repeat(61) }, 'INVALID_NOTE'],
    [{ name: '不合格', note: '第一行\n第二行' }, 'INVALID_NOTE'],
  ];
  for (const [body, code] of invalidEntries) {
    expectError(
      await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body }),
      400, code,
    );
  }
  const afterInvalid = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(afterInvalid.data.activity.entries.length, 3, '校验失败不新增记录');

  // 重复校验：同活动 + 相同客户姓名（trim/忽略大小写/多余空格）+ 相同套餐 → 409。
  const dupTrim = expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '  李四  ', optionIndex: 0 } }),
    409, 'DUPLICATE_ENTRY',
  );
  assert.match(dupTrim.message, /该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录/);
  const entryB4Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: 'Alice Smith', optionIndex: 1, quantity: 1 },
  });
  assert.equal(entryB4Res.status, 201);
  const entryB4 = entryB4Res.data.entry;
  assert.equal(entryB4.seq, 4);
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '  alice   smith ', optionIndex: 1 } }),
    409, 'DUPLICATE_ENTRY',
  );
  // 不同姓名同套餐允许。
  const entryB5Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: 'Bob', optionIndex: 1, quantity: 1 },
  });
  assert.equal(entryB5Res.status, 201, '不同姓名同套餐允许');
  const entryB5 = entryB5Res.data.entry;
  assert.equal(entryB5.seq, 5);
  // 同姓名不同套餐允许。
  const entryB6Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: 'Alice Smith', optionIndex: 0, quantity: 1 },
  });
  assert.equal(entryB6Res.status, 201, '同姓名不同套餐允许');
  const entryB6 = entryB6Res.data.entry;
  assert.equal(entryB6.seq, 6);
  assert.equal(entryB6Res.data.activity.entries.length, 6);
  assert.equal(entryB6Res.data.activity.myEntries.length, 6, '同一员工 B 的 6 条录入都在 myEntries');

  // 修改自己的记录（PUT）：排除自身不判重复；改为与别人重复时 409；份数 1000 允许。
  const editOwn1 = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, {
    method: 'PUT', token: tokenB, body: { name: '李四', optionIndex: 0, quantity: 5, note: '加辣' },
  });
  assert.equal(editOwn1.status, 200, JSON.stringify(editOwn1.data));
  assert.equal(editOwn1.data.updated, true);
  assert.equal(editOwn1.data.entry.id, entryB1.id, '修改不改变记录 ID');
  assert.equal(editOwn1.data.entry.seq, 1);
  assert.equal(editOwn1.data.entry.text, `1. 李四 ${PKG_58} 5份（加辣）`);
  assert.equal(editOwn1.data.activity.summary.totalQuantity, 130);
  const editSelfSameKey = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, {
    method: 'PUT', token: tokenB, body: { name: '李四', optionIndex: 0, quantity: 6, note: '' },
  });
  assert.equal(editSelfSameKey.status, 200, '编辑时排除自身，相同姓名+套餐可保存');
  assert.equal(editSelfSameKey.data.entry.text, `1. 李四 ${PKG_58} 6份`);
  const editToDuplicate = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, {
    method: 'PUT', token: tokenB, body: { name: '  bob ', optionIndex: 1 },
  });
  expectError(editToDuplicate, 409, 'DUPLICATE_ENTRY');
  assert.match(editToDuplicate.data.error.message, /该客户已选择该套餐/);
  // PATCH 同样可用：Alice 编辑自身（名称大小写/空格规范化后不判重复自身）。
  const patchOwn = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB4.id}`, {
    method: 'PATCH', token: tokenB, body: { name: '  alice   smith ', optionIndex: 1, quantity: 3 },
  });
  assert.equal(patchOwn.status, 200, '编辑自身排除重复且规范化空白');
  assert.equal(patchOwn.data.entry.name, 'alice smith');
  assert.equal(patchOwn.data.entry.quantity, 3);
  assert.equal(patchOwn.data.entry.text, `4. alice smith ${PKG_A} 3份`);
  const patchBob = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB5.id}`, {
    method: 'PATCH', token: tokenB, body: { name: 'Bob', optionIndex: 1, quantity: 1, note: '走PATCH' },
  });
  assert.equal(patchBob.status, 200);
  assert.equal(patchBob.data.entry.text, `5. Bob ${PKG_A} 1份（走PATCH）`);

  // 取消自己的记录：按 entryId 精确删除。
  const cancelB6 = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB6.id}`, { method: 'DELETE', token: tokenB });
  assert.equal(cancelB6.status, 200, JSON.stringify(cancelB6.data));
  assert.equal(cancelB6.data.removed, true);
  assert.equal(cancelB6.data.entryId, entryB6.id);
  assert.equal(cancelB6.data.activity.entries.length, 5);
  assert.equal(cancelB6.data.activity.myEntries.length, 5);
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB6.id}`, { method: 'DELETE', token: tokenB }),
    404, 'ENTRY_NOT_FOUND',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/mine`, { method: 'DELETE', token: tokenB }),
    404, 'ENTRY_NOT_FOUND',
  );

  // 员工 A 新增记录；不能修改/取消别人的记录（403）；自己的记录份数可改为 1000。
  const entryA1Res = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenA, body: { name: '张三', optionIndex: 0, quantity: 3, note: '客户A' },
  });
  assert.equal(entryA1Res.status, 201, JSON.stringify(entryA1Res.data));
  const entryA1 = entryA1Res.data.entry;
  assert.equal(entryA1.seq, 6);
  assert.equal(entryA1.text, `6. 张三 ${PKG_58} 3份（客户A）`);
  assert.equal(entryA1Res.data.activity.summary.totalPeople, 6);
  assert.equal(entryA1Res.data.activity.summary.totalQuantity, 135);
  const editOthersPut = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryA1.id}`, {
    method: 'PUT', token: tokenB, body: { name: '越权', optionIndex: 0, quantity: 1 },
  });
  expectError(editOthersPut, 403, 'ENTRY_FORBIDDEN');
  const cancelOthers = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryA1.id}`, { method: 'DELETE', token: tokenB });
  expectError(cancelOthers, 403, 'ENTRY_FORBIDDEN');
  const entryA1Still = server.db.one('SELECT * FROM jielong_entries WHERE id = :id', { id: entryA1.id });
  assert.equal(entryA1Still.name, '张三', '他人修改被拒后记录不变');
  assert.equal(entryA1Still.quantity, 3);
  const editA1 = await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryA1.id}`, {
    method: 'PUT', token: tokenA, body: { name: '张三', optionIndex: 0, quantity: 1000, note: '大单' },
  });
  assert.equal(editA1.status, 200, JSON.stringify(editA1.data));
  assert.equal(editA1.data.entry.quantity, 1000, '份数 1000 允许');
  assert.equal(editA1.data.entry.text, `6. 张三 ${PKG_58} 1000份（大单）`);
  assert.equal(editA1.data.activity.summary.totalPeople, 6);
  assert.equal(editA1.data.activity.summary.totalQuantity, 1132);
  assert.deepEqual(editA1.data.activity.summary.optionCounts, [
    { index: 0, label: PKG_58, people: 3, quantity: 1126 },
    { index: 1, label: PKG_A, people: 3, quantity: 6 },
  ]);

  const expectedLines = [
    `1. 李四 ${PKG_58} 6份`,
    `2. 王五 ${PKG_A} 2份（不要辣）`,
    `3. 大份客户 ${PKG_58} 120份`,
    `4. alice smith ${PKG_A} 3份`,
    `5. Bob ${PKG_A} 1份（走PATCH）`,
    `6. 张三 ${PKG_58} 1000份（大单）`,
  ];
  const detailAsA = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenA });
  assert.equal(detailAsA.status, 200);
  const entriesForA = detailAsA.data.activity.entries;
  assert.equal(entriesForA.length, 6);
  assert.deepEqual(entriesForA.map((entry) => entry.text), expectedLines);
  assert.deepEqual(entriesForA.map((entry) => entry.seq), [1, 2, 3, 4, 5, 6]);
  assert.ok(entriesForA.every((entry) => entry.mine === (entry.id === entryA1.id)));
  assert.equal(detailAsA.data.activity.myEntries.length, 1);
  assert.equal(detailAsA.data.activity.myEntries[0].id, entryA1.id);
  assert.ok(entriesForA.every((entry) => entry.id && entry.userId === undefined && entry.user_id === undefined), '名单带 id/seq/text 且不暴露用户 ID');
  assert.equal(detailAsA.data.activity.shareText, expectedLines.join('\n'));

  const detailAsB = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(detailAsB.data.activity.myEntries.length, 5, 'B 的 5 条录入都在 myEntries');
  assert.ok(detailAsB.data.activity.myEntries.every((entry) => entry.mine === true));
  assert.equal(detailAsB.data.activity.myEntries.some((entry) => entry.id === entryA1.id), false);

  // shareText：每行严格以「序号. 」开头且序号 1..N 递增，不混入标题/汇总行。
  const shareLines = detailAsB.data.activity.shareText.split('\n');
  assert.equal(shareLines.length, 6);
  assert.ok(shareLines.every((line) => /^\d+\. /.test(line)), 'shareText 每行都以「数字. 」开头');
  assert.deepEqual(shareLines.map((line) => Number(line.match(/^(\d+)\. /)[1])), [1, 2, 3, 4, 5, 6], '序号从 1 递增');
  assert.ok(shareLines.every((line) => !line.includes('今日员工餐') && !line.includes('共')), 'shareText 不混入标题或汇总行');
  assert.equal(detailAsB.data.activity.shareText, expectedLines.join('\n'));

  const listAsB = await api('/api/staff/jielong/activities?status=active', { token: tokenB });
  assert.equal(listAsB.status, 200);
  assert.equal(listAsB.data.scope, 'active');
  assert.equal(listAsB.data.activities.length, 1);
  assert.equal(listAsB.data.activities[0].id, activity1Id);
  assert.equal(listAsB.data.activities[0].summary.totalPeople, 6);
  assert.equal(listAsB.data.activities[0].summary.totalQuantity, 1132);
  assert.equal(listAsB.data.counts.active, 1);
  assert.equal(listAsB.data.counts.ended, 0);
  assert.equal(listAsB.data.activities[0].myEntries.length, 5);
  assert.equal(listAsB.data.activities[0].myEntries[0].text, expectedLines[0]);
  assert.equal(listAsB.data.activities[0].entries, undefined, '列表不返回全部名单');

  /* ---------- 6. mini-program pages: me entry / verify / list / create / detail ---------- */
  // 「我的」页仅登录用户展示员工接龙入口。
  resetPageSession('mock:staff-smoke-b');
  const mePage = page('me');
  await mePage.load();
  assert.equal(mePage.data.loggedOut, false);
  const staffRow = mePage.data.rows.find((row) => row.title === '员工接龙');
  assert.ok(staffRow, '我的页应有员工接龙入口');
  assert.equal(staffRow.url, '/pages/staff-jielong/verify/verify');
  assert.ok(mePage.data.rows.some((row) => row.title === '骑手端'), '原有入口不受影响');

  // 非员工进入列表页显示明确提示，不白屏。
  resetPageSession('mock:staff-smoke-e');
  const outsiderList = page('staff-list');
  outsiderList.onLoad();
  await outsiderList.onShow();
  assert.equal(outsiderList.data.loading, false);
  assert.equal(outsiderList.data.error, '仅员工可使用');
  assert.equal(outsiderList.data.needVerify, true);
  assert.deepEqual(outsiderList.data.activities, []);

  // 非员工打开发起页：真实套餐接口 403，显示明确提示。
  const outsiderCreate = page('staff-create');
  await outsiderCreate.onLoad();
  assert.equal(outsiderCreate.data.loadingPackages, false);
  assert.equal(outsiderCreate.data.packageError, '仅员工可使用');
  assert.equal(outsiderCreate.data.needVerify, true);
  assert.deepEqual(outsiderCreate.data.packages, []);

  // 验证页：错误口令提示、正确口令登记并进入列表、再次进入无需重复口令。
  const verifyPage = page('staff-verify');
  await verifyPage.load();
  assert.equal(verifyPage.data.loading, false);
  assert.equal(verifyPage.data.needLogin, false);
  assert.equal(verifyPage.data.staff, null);
  assert.equal(verifyPage.data.error, '');
  verifyPage.onCodeInput(ev({ value: 'wrong-code' }));
  await verifyPage.submit();
  assert.equal(verifyPage.data.error, '员工口令不正确');
  assert.equal(verifyPage.data.submitting, false);
  assert.ok(toastTitles().includes('员工口令不正确'));
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM staff_members WHERE user_id = :id', { id: 'mock_staff-smoke-e' }).n, 0);
  verifyPage.onCodeInput(ev({ value: DEFAULT_STAFF_ACCESS_CODE }));
  verifyPage.onNameInput(ev({ value: '测试员工' }));
  verifyPage.onJoinedAtChange({ detail: { value: '2026-02-01' } });
  await verifyPage.submit();
  assert.equal(verifyPage.data.error, '');
  assert.equal(verifyPage.data.staff.name, '测试员工');
  assert.deepEqual(lastNav(), ['redirectTo', '/pages/staff-jielong/list/list']);
  const verifiedE = server.db.one('SELECT * FROM staff_members WHERE user_id = :id', { id: 'mock_staff-smoke-e' });
  assert.equal(verifiedE.name, '测试员工');
  assert.equal(verifiedE.joined_at, '2026-02-01');

  const verifyAgain = page('staff-verify');
  await verifyAgain.load();
  assert.equal(verifyAgain.data.staff.name, '测试员工');
  assert.deepEqual(lastNav(), ['redirectTo', '/pages/staff-jielong/list/list'], '已登记员工再次进入无需再输口令');

  // 列表页：员工看到进行中/已结束筛选与活动统计。
  resetPageSession('mock:staff-smoke-b');
  const listPage = page('staff-list');
  listPage.onLoad();
  await listPage.onShow();
  assert.equal(listPage.data.loading, false);
  assert.equal(listPage.data.error, '');
  assert.equal(listPage.data.staff.name, '李四');
  assert.equal(listPage.data.activeScope, 'active');
  assert.equal(listPage.data.scopes[0].id, 'active');
  assert.equal(listPage.data.scopes[0].recommended, true);
  assert.equal(listPage.data.activities.length, 1);
  assert.equal(listPage.data.activities[0].id, activity1Id);
  assert.match(listPage.data.activities[0].summaryText, /共6人 · 共1132份/);
  assert.equal(listPage.data.activities[0].myEntryCount, 5, '列表展示我的录入条数');
  await listPage.pickScope(ev({ index: 1 }));
  assert.equal(listPage.data.activeScope, 'ended');
  assert.equal(listPage.data.activities.length, 0);
  assert.match(listPage.data.emptyText, /暂无已结束/);
  await listPage.pickScope(ev({ index: 0 }));
  assert.equal(listPage.data.activities.length, 1);
  listPage.openDetail(ev({ id: activity1Id }));
  assert.deepEqual(lastNav(), ['navigateTo', `/pages/staff-jielong/detail/detail?id=${activity1Id}`]);
  listPage.openCreate();
  assert.deepEqual(lastNav(), ['navigateTo', '/pages/staff-jielong/create/create']);

  // 发起接龙页：从真实菜单读取套餐，多选 chips 默认全选，默认推荐 58元时令款。
  const createPage = page('staff-create');
  await createPage.onLoad();
  assert.equal(createPage.data.loadingPackages, false);
  assert.equal(createPage.data.packageError, '');
  assert.deepEqual(createPage.data.packages.map((item) => item.name), PACKAGE_NAMES);
  assert.equal(createPage.data.packages.length, 4);
  assert.ok(createPage.data.packages.every((item) => item.selected === true), '默认全部选中');
  assert.equal(createPage.data.selectedCount, 4);
  assert.equal(createPage.data.recommendedIndex, 2);
  assert.equal(createPage.data.recommendedName, PKG_58);
  assert.equal(createPage.data.packages.filter((item) => item.recommended).length, 1);
  assert.equal(createPage.data.packages[2].recommended, true);
  assert.ok(createPage.data.packages.every((item) => item.name.length <= 20), '真实套餐名称均不超过 20 字');
  assert.match(createPage.data.deadlineText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(createPage.data.fixedFormatText, /姓名 \+ 套餐 \+ 份数 \+ 备注/);
  await createPage.submit();
  assert.equal(createPage.data.error, '请填写接龙标题');
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM jielong_activities').n, 1, '校验失败不创建活动');

  createPage.onTitleInput(ev({ value: '下午茶接龙' }));
  // 取消推荐套餐时自动改推荐第一个已选套餐；再次勾选后可手动设回推荐项。
  createPage.togglePackage(ev({ index: 2 }));
  assert.equal(createPage.data.packages[2].selected, false);
  assert.equal(createPage.data.recommendedIndex, 0, '取消推荐项后自动推荐第一个已选套餐');
  assert.equal(createPage.data.recommendedName, PKG_A);
  assert.equal(createPage.data.selectedCount, 3);
  createPage.togglePackage(ev({ index: 2 }));
  createPage.pickRecommended(ev({ index: 2 }));
  assert.equal(createPage.data.recommendedIndex, 2);
  assert.equal(createPage.data.packages[2].recommended, true);
  createPage.pickRecommended(ev({ index: 0 }));
  assert.equal(createPage.data.recommendedIndex, 0);
  assert.equal(createPage.data.recommendedName, PKG_A);
  createPage.pickRecommended(ev({ index: 2 }));
  assert.equal(createPage.data.recommendedIndex, 2);
  assert.equal(createPage.data.recommendedName, PKG_58);

  // 只保留 38元A 和 58元时令：推荐项在提交选项中的下标应自动变为 1。
  createPage.togglePackage(ev({ index: 1 }));
  createPage.togglePackage(ev({ index: 3 }));
  assert.equal(createPage.data.selectedCount, 2);
  createPage.togglePackage(ev({ index: 0 }));
  assert.equal(createPage.data.selectedCount, 1);
  createPage.togglePackage(ev({ index: 2 }));
  assert.equal(createPage.data.selectedCount, 1, '至少保留 1 个套餐选项');
  assert.equal(createPage.data.error, '请至少选择 1 个套餐选项');
  assert.ok(toastTitles().includes('至少保留 1 个套餐选项'));
  createPage.togglePackage(ev({ index: 0 }));
  assert.equal(createPage.data.selectedCount, 2);
  assert.equal(createPage.data.packages[0].selected, true);
  assert.equal(createPage.data.packages[2].recommended, true);
  createPage.onNoticeInput(ev({ value: '3 点前完成' }));
  await createPage.submit();
  assert.equal(createPage.data.error, '');
  assert.equal(createPage.data.submitting, false);
  const createdNav = lastNav();
  assert.equal(createdNav[0], 'redirectTo');
  assert.match(createdNav[1], /^\/pages\/staff-jielong\/detail\/detail\?id=jl/);
  const activity2Row = server.db.one('SELECT * FROM jielong_activities ORDER BY created_at DESC, rowid DESC LIMIT 1');
  assert.equal(activity2Row.title, '下午茶接龙');
  assert.equal(activity2Row.recommended_index, 1, '推荐选项保存为提交选项中的下标');
  assert.deepEqual(JSON.parse(activity2Row.options_json), [PKG_A, PKG_58]);
  assert.equal(activity2Row.notice, '3 点前完成');
  assert.equal(activity2Row.created_by, 'mock_staff-smoke-b');
  const activity2Id = activity2Row.id;

  // 菜单没有任何可选套餐时：发起页提示为空，提交校验「至少选择 1 个套餐选项」。
  resetPageSession('mock:staff-smoke-b');
  server.db.run('UPDATE products SET available = 0');
  const emptyMenuPage = page('staff-create');
  await emptyMenuPage.onLoad();
  assert.equal(emptyMenuPage.data.loadingPackages, false);
  assert.equal(emptyMenuPage.data.packageError, '');
  assert.equal(emptyMenuPage.data.packages.length, 0);
  emptyMenuPage.onTitleInput(ev({ value: '无套餐接龙' }));
  await emptyMenuPage.submit();
  assert.equal(emptyMenuPage.data.error, '请至少选择 1 个套餐选项');
  server.db.run('UPDATE products SET available = 1');
  server.db.run("UPDATE products SET available = 0 WHERE id = 'c'");
  const restoreCheck = await api('/api/staff/jielong/packages', { token: tokenA });
  assert.deepEqual(restoreCheck.data.packages.map((item) => item.name), PACKAGE_NAMES);

  // 详情页：默认新增客户订单（姓名留空、套餐默认推荐项、份数默认 1）；支持多条录入、修改、取消、重复提示、复制文字。
  resetPageSession('mock:staff-smoke-c');
  const detailPage = page('staff-detail');
  await detailPage.onLoad({ id: activity1Id });
  assert.equal(detailPage.data.loading, false);
  assert.equal(detailPage.data.error, '');
  assert.equal(detailPage.data.activity.title, '今日员工餐');
  assert.equal(detailPage.data.form.name, '', '客户姓名默认留空');
  assert.equal(detailPage.data.form.optionIndex, 0, '默认选推荐选项');
  assert.equal(detailPage.data.form.quantity, 1);
  assert.equal(detailPage.data.form.note, '');
  assert.equal(detailPage.data.editingEntryId, '');
  assert.equal(detailPage.data.options[0].recommended, true);
  assert.equal(detailPage.data.options[0].selected, true);
  assert.equal(detailPage.data.canJoin, true);
  assert.equal(detailPage.data.canClose, false);
  assert.equal(detailPage.data.entries.length, 6);
  assert.equal(detailPage.data.myEntries.length, 0);
  assert.equal(detailPage.data.entries[0].text, expectedLines[0]);
  assert.equal(detailPage.data.shareText, expectedLines.join('\n'));

  // 新增客户订单 1：赵六，改选套餐、份数 2、备注。
  detailPage.onNameInput(ev({ value: '赵六' }));
  detailPage.pickOption(ev({ index: 1 }));
  assert.equal(detailPage.data.form.optionIndex, 1);
  assert.equal(detailPage.data.options[1].selected, true);
  detailPage.stepQuantity(ev({ delta: 1 }));
  assert.equal(detailPage.data.form.quantity, 2);
  detailPage.onNoteInput(ev({ value: '加急' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.entries.length, 7);
  assert.equal(detailPage.data.myEntries.length, 1);
  const zhaoEntry = detailPage.data.myEntries[0];
  assert.ok(zhaoEntry.id);
  assert.equal(zhaoEntry.text, `7. 赵六 ${PKG_A} 2份（加急）`);
  assert.equal(detailPage.data.myEntries[0].mine, true);
  assert.equal(detailPage.data.summary.totalPeople, 7);
  assert.equal(detailPage.data.summary.totalQuantity, 1134);
  assert.equal(detailPage.data.form.name, '', '提交后重置为新增表单');
  assert.equal(detailPage.data.form.optionIndex, 0);
  assert.equal(detailPage.data.form.quantity, 1);
  assert.equal(detailPage.data.editingEntryId, '');
  assert.ok(toastTitles().includes('订单已提交'));

  // 同一员工 C 再新增第二条客户订单（默认推荐项 + 份数 1）。
  detailPage.onNameInput(ev({ value: '钱七' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.entries.length, 8);
  assert.equal(detailPage.data.myEntries.length, 2, '同一员工可录入多条客户订单');
  const qianEntry = detailPage.data.myEntries.find((entry) => entry.name === '钱七');
  assert.ok(qianEntry);
  assert.equal(qianEntry.text, `8. 钱七 ${PKG_58} 1份`);
  assert.equal(qianEntry.optionIndex, 0);
  assert.equal(detailPage.data.summary.totalPeople, 8);
  assert.equal(detailPage.data.summary.totalQuantity, 1135);

  // 重复提交（同客户姓名 + 同套餐）前端展示服务端 409 错误提示。
  detailPage.onNameInput(ev({ value: '赵六' }));
  detailPage.pickOption(ev({ index: 1 }));
  detailPage.onQuantityInput(ev({ value: '1' }));
  await detailPage.submitEntry();
  assert.match(detailPage.data.actionError, /该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录/);
  assert.ok(toastTitles().some((title) => title.includes('该客户已选择该套餐')));
  assert.equal(detailPage.data.entries.length, 8, '重复提交不新增记录');
  assert.equal(detailPage.data.myEntries.length, 2);
  assert.equal(detailPage.data.form.name, '赵六', '重复失败保留当前表单便于修改');

  // 客户姓名必填校验（不提交）。
  detailPage.onNameInput(ev({ value: '' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.actionError, '请填写客户姓名');
  assert.equal(detailPage.data.entries.length, 8);

  // 「我的录入」逐条修改：载入表单，份数可改 1000（不再限制 99），保存走 PUT。
  detailPage.editEntry(ev({ id: qianEntry.id }));
  assert.ok(scrollCalls.length > 0, '点「修改」后滚动到上方表单区域');
  assert.equal(scrollCalls.at(-1).selector, '#order-form');
  assert.equal(detailPage.data.editingEntryId, qianEntry.id);
  assert.equal(detailPage.data.form.name, '钱七');
  assert.equal(detailPage.data.form.optionIndex, 0);
  assert.equal(detailPage.data.form.quantity, 1);
  assert.equal(detailPage.data.form.note, '');
  detailPage.onQuantityInput(ev({ value: '1000' }));
  assert.equal(detailPage.data.form.quantity, 1000, '份数输入不再限制 99');
  detailPage.pickOption(ev({ index: 1 }));
  detailPage.onNoteInput(ev({ value: '改单' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.entries.length, 8, '修改不新增记录');
  assert.equal(detailPage.data.myEntries.length, 2);
  const qianEdited = detailPage.data.myEntries.find((entry) => entry.id === qianEntry.id);
  assert.equal(qianEdited.text, `8. 钱七 ${PKG_A} 1000份（改单）`);
  assert.equal(qianEdited.optionLabel, PKG_A);
  assert.equal(qianEdited.quantity, 1000);
  assert.equal(qianEdited.note, '改单');
  assert.equal(detailPage.data.editingEntryId, '');
  assert.equal(detailPage.data.form.name, '');
  assert.equal(detailPage.data.summary.totalPeople, 8);
  assert.equal(detailPage.data.summary.totalQuantity, 2134);
  assert.deepEqual(detailPage.data.summary.optionCounts, [
    { index: 0, label: PKG_58, people: 3, quantity: 1126 },
    { index: 1, label: PKG_A, people: 5, quantity: 1008 },
  ]);
  assert.ok(toastTitles().includes('已保存修改'));

  // 逐条取消自己的记录（DELETE /entries/:entryId）。
  await detailPage.cancelEntry(ev({ id: zhaoEntry.id }));
  assert.equal(detailPage.data.entries.length, 7);
  assert.equal(detailPage.data.myEntries.length, 1);
  assert.equal(detailPage.data.myEntries[0].id, qianEntry.id);
  assert.equal(detailPage.data.summary.totalPeople, 7);
  assert.equal(detailPage.data.summary.totalQuantity, 2132);
  assert.ok(toastTitles().includes('已取消该订单'));

  // 复制接龙文字：整场纯文字，每行严格以「1. 」序号开头且递增，提示已复制。
  assert.equal(detailPage.data.shareText, detailPage.data.entries.map((entry) => entry.text).join('\n'));
  const clipboardBefore = clipboardCalls.length;
  detailPage.copyShareText();
  assert.equal(clipboardCalls.length, clipboardBefore + 1, '调用 wx.setClipboardData');
  const copied = clipboardCalls.at(-1);
  assert.equal(copied, detailPage.data.shareText);
  const copiedLines = copied.split('\n');
  assert.equal(copiedLines.length, 7);
  assert.ok(copiedLines.every((line) => /^\d+\. /.test(line)), '复制文本每行都以「数字. 」开头');
  assert.deepEqual(copiedLines.map((line) => Number(line.match(/^(\d+)\. /)[1])), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(copiedLines[0], `1. 李四 ${PKG_58} 6份`);
  assert.equal(copiedLines[6], `7. 钱七 ${PKG_A} 1000份（改单）`);
  assert.ok(copiedLines.every((line) => !line.includes('今日员工餐') && !line.includes('共')), '复制文本不混入标题/汇总');
  assert.ok(toastTitles().includes('已复制，可直接粘贴到微信发送'));

  // 隐私授权：未同意时点击复制先弹 privacy-popup，同意后自动继续复制成功。
  activePage = detailPage;
  privacyAgreed = false;
  clipboardMode = 'privacy';
  await detailPage.refreshPrivacySetting();
  assert.equal(detailPage.data.privacyNeedAuth, true);
  assert.equal(detailPage.data.privacyContractName, '《用户隐私保护指引》');
  const copiedToastsBefore = toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length;
  const clipBeforePrivacy = clipboardCalls.length;
  detailPage.copyShareText();
  await wait(0);
  assert.equal(clipboardCalls.length, clipBeforePrivacy + 1);
  assert.equal(clipboardCalls.at(-1), detailPage.data.shareText);
  assert.equal(detailPage.data.privacyShow, true, '未同意隐私指引时先弹出隐私授权弹窗');
  assert.equal(toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length, copiedToastsBefore, '同意前不提示复制成功');
  detailPage.onPrivacyAgree();
  assert.equal(detailPage.data.privacyShow, false);
  assert.equal(detailPage.data.privacyNeedAuth, false);
  assert.equal(privacyAgreed, true);
  assert.equal(
    toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length,
    copiedToastsBefore + 1,
    '同意隐私授权后自动继续复制成功',
  );
  assert.equal(detailPage.data.copyFallbackShow, false);
  assert.equal(detailPage.data.copyError, '');

  // 同意后再次复制不再弹隐私弹窗，直接成功。
  detailPage.copyShareText();
  assert.equal(detailPage.data.privacyShow, false);
  assert.equal(
    toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length,
    copiedToastsBefore + 2,
  );
  assert.equal(detailPage.data.copyFallbackShow, false);

  // 拒绝隐私授权：明确提示需先同意，并展示可长按手动复制的兜底文字。
  privacyAgreed = false;
  clipboardMode = 'privacy';
  const copiedToastsBeforeReject = toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length;
  const modalCountBeforeReject = modalCalls.length;
  const toastCountBeforeReject = toastTitles().length;
  detailPage.copyShareText();
  await wait(0);
  assert.equal(detailPage.data.privacyShow, true);
  detailPage.onPrivacyDisagree();
  assert.equal(detailPage.data.privacyShow, false);
  assert.equal(detailPage.data.copyError, '需先同意隐私保护指引才能复制');
  assert.equal(detailPage.data.copyFallbackShow, true, '拒绝隐私授权后展示手动复制兜底');
  assert.equal(detailPage.data.copyFallbackText, detailPage.data.shareText);
  assert.equal(toastTitles().filter((title) => title === '已复制，可直接粘贴到微信发送').length, copiedToastsBeforeReject, '拒绝时不提示复制成功');
  assert.equal(modalCalls.length, modalCountBeforeReject, '拒绝时不再用 showModal 叠加在兜底区上');
  assert.equal(toastTitles().length, toastCountBeforeReject, '拒绝时只用兜底区展示提示，不叠 toast');
  detailPage.closeCopyFallback();
  assert.equal(detailPage.data.copyFallbackShow, false);
  assert.equal(detailPage.data.copyError, '');
  assert.equal(detailPage.data.copyFallbackText, '');

  // 隐私指引未声明剪切板用途（errno 112 / api scope is not declared）：准确提示不是用户拒绝，并展示兜底区。
  privacyAgreed = true;
  await detailPage.refreshPrivacySetting();
  assert.equal(detailPage.data.privacyNeedAuth, false);
  for (const mode of ['undeclared', 'errno112', 'undeclared-text']) {
    clipboardMode = mode;
    const modalCountBefore = modalCalls.length;
    const toastCountBefore = toastTitles().length;
    detailPage.copyShareText();
    assert.equal(detailPage.data.privacyShow, false, '系统能力未声明时不应误弹隐私授权');
    assert.equal(
      detailPage.data.copyError,
      '当前《用户隐私保护指引》尚未声明剪切板用途，审核通过后即可一键复制；也可先长按下方接龙文字手动复制',
      `${mode}: 准确区分未声明剪切板与用户拒绝`,
    );
    assert.equal(detailPage.data.copyFallbackShow, true);
    assert.equal(detailPage.data.copyFallbackText, detailPage.data.shareText);
    assert.equal(modalCalls.length, modalCountBefore, `${mode}: 不再叠加 showModal`);
    assert.equal(toastTitles().length, toastCountBefore, `${mode}: 失败只用兜底区展示，不叠 toast`);
    assert.ok(!toastTitles().includes('需先同意隐私保护指引才能复制'), `${mode}: 不把系统能力问题说成用户拒绝`);
    detailPage.closeCopyFallback();
    assert.equal(detailPage.data.copyFallbackShow, false);
    assert.equal(detailPage.data.copyError, '');
    assert.equal(detailPage.data.copyFallbackText, '');
  }

  // 其它复制失败（如系统错误）：提示「复制失败，可长按下方文字手动复制」并展示可长按文字兜底。
  clipboardMode = 'fail';
  const modalCountBeforeFail = modalCalls.length;
  const toastCountBeforeFail = toastTitles().length;
  detailPage.copyShareText();
  assert.equal(detailPage.data.copyError, '复制失败，可长按下方文字手动复制');
  assert.equal(detailPage.data.copyFallbackShow, true);
  assert.equal(detailPage.data.copyFallbackText, detailPage.data.shareText);
  assert.equal(modalCalls.length, modalCountBeforeFail, '普通失败不再叠加 showModal');
  assert.equal(toastTitles().length, toastCountBeforeFail, '普通失败只用兜底区展示，不叠 toast');
  assert.ok(modalCalls.every((title) => title !== '复制提示'));

  // 恢复普通复制模式，后续关闭/截止后复制用例仍可直接成功。
  clipboardMode = 'ok';
  privacyAgreed = true;
  activePage = null;
  detailPage.closeCopyFallback();

  // 未登录时进入列表页展示登录引导。
  storage.ruyiLoggedOut = 1;
  app.clearSession();
  app.globalData.staff = null;
  const loggedOutList = page('staff-list');
  loggedOutList.onLoad();
  await loggedOutList.onShow();
  assert.equal(loggedOutList.data.needLogin, true);
  assert.equal(loggedOutList.data.error, '');
  delete storage.ruyiLoggedOut;

  /* ---------- 7. close activity: creator only, then locked for everyone ---------- */
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/close`, { method: 'POST', token: tokenB }),
    403, 'NOT_CREATOR',
  );
  const closed = await api(`/api/staff/jielong/activities/${activity1Id}/close`, { method: 'POST', token: tokenA });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));
  assert.equal(closed.data.activity.closed, true);
  assert.equal(closed.data.activity.status, 'ended');
  assert.equal(closed.data.activity.statusText, '已关闭');
  assert.equal(closed.data.activity.canJoin, false);
  assert.equal(closed.data.activity.canClose, false);
  assert.ok(closed.data.activity.closedAt);
  const closedAt = closed.data.activity.closedAt;
  const closedAgain = await api(`/api/staff/jielong/activities/${activity1Id}/close`, { method: 'POST', token: tokenA });
  assert.equal(closedAgain.status, 200);
  assert.equal(closedAgain.data.activity.closedAt, closedAt, '重复关闭幂等');

  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '新客户' } }),
    409, 'JIELONG_CLOSED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenA, body: { name: '新客户2', quantity: 1 } }),
    409, 'JIELONG_CLOSED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, {
      method: 'PUT', token: tokenB, body: { name: '李四', optionIndex: 0, quantity: 9 },
    }),
    409, 'JIELONG_CLOSED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, { method: 'DELETE', token: tokenB }),
    409, 'JIELONG_CLOSED',
  );
  const detailAfterClose = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(detailAfterClose.data.activity.entries.length, 7, '关闭后名单保持不变');
  assert.equal(detailAfterClose.data.activity.shareText.split('\n').length, 7);

  const listAfterClose = await api('/api/staff/jielong/activities?status=active', { token: tokenB });
  assert.equal(listAfterClose.data.activities.length, 1);
  assert.equal(listAfterClose.data.activities[0].id, activity2Id, '关闭的活动不进入进行中列表');
  assert.ok(!listAfterClose.data.activities.some((item) => item.id === activity1Id));
  assert.equal(listAfterClose.data.counts.active, 1);
  const listEnded = await api('/api/staff/jielong/activities?status=ended', { token: tokenB });
  assert.equal(listEnded.data.activities.length, 1);
  assert.equal(listEnded.data.activities[0].id, activity1Id);
  assert.equal(listEnded.data.counts.ended, 1);

  // 详情页在关闭后禁用新增/修改/取消并给出提示；复制接龙文字仍可用。
  resetPageSession('mock:staff-smoke-b');
  const closedDetailPage = page('staff-detail');
  await closedDetailPage.onLoad({ id: activity1Id });
  assert.equal(closedDetailPage.data.canJoin, false);
  assert.equal(closedDetailPage.data.closed, true);
  assert.equal(closedDetailPage.data.statusText, '已关闭');
  await closedDetailPage.submitEntry();
  assert.equal(closedDetailPage.data.actionError, '接龙已关闭，无法操作');
  closedDetailPage.editEntry(ev({ id: entryB1.id }));
  assert.equal(closedDetailPage.data.actionError, '接龙已关闭，无法修改');
  assert.equal(closedDetailPage.data.editingEntryId, '', '关闭后不可进入修改态');
  await closedDetailPage.cancelEntry(ev({ id: entryB1.id }));
  assert.equal(closedDetailPage.data.actionError, '接龙已关闭，无法取消');
  closedDetailPage.stepQuantity(ev({ delta: 1 }));
  assert.ok(toastTitles().includes('接龙已关闭'));
  const closedClipBefore = clipboardCalls.length;
  closedDetailPage.copyShareText();
  assert.equal(clipboardCalls.length, closedClipBefore + 1, '关闭后仍可复制接龙文字转发');
  assert.equal(clipboardCalls.at(-1), closedDetailPage.data.shareText);
  assert.equal(clipboardCalls.at(-1).split('\n').length, 7);

  /* ---------- 8. expired deadline: no join / update / cancel, no data leak; empty copy handling ---------- */
  // 空活动（activity2 尚无记录）详情页：复制按钮/处理提示暂无接龙记录，不写剪贴板。
  resetPageSession('mock:staff-smoke-b');
  const emptyDetailPage = page('staff-detail');
  await emptyDetailPage.onLoad({ id: activity2Id });
  assert.equal(emptyDetailPage.data.entries.length, 0);
  assert.equal(emptyDetailPage.data.myEntries.length, 0);
  assert.equal(emptyDetailPage.data.shareText, '');
  const clipBeforeEmpty = clipboardCalls.length;
  emptyDetailPage.copyShareText();
  assert.equal(clipboardCalls.length, clipBeforeEmpty, '无记录时不调用 setClipboardData');
  assert.ok(toastTitles().includes('暂无接龙记录'));

  const joinBOnActivity2 = await api(`/api/staff/jielong/activities/${activity2Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: '李四' },
  });
  assert.equal(joinBOnActivity2.status, 201, JSON.stringify(joinBOnActivity2.data));
  const activity2Entry = joinBOnActivity2.data.entry;
  assert.equal(activity2Entry.optionIndex, 1, '默认选中推荐选项（第二个）');
  assert.equal(activity2Entry.optionLabel, PKG_58);
  assert.equal(activity2Entry.text, `1. 李四 ${PKG_58} 1份`);
  assert.equal(joinBOnActivity2.data.activity.shareText, `1. 李四 ${PKG_58} 1份`);
  const pastDeadline = new Date(Date.now() - 60 * 1000).toISOString();
  server.db.run('UPDATE jielong_activities SET deadline = :deadline WHERE id = :id', { deadline: pastDeadline, id: activity2Id });

  const expiredDetail = await api(`/api/staff/jielong/activities/${activity2Id}`, { token: tokenA });
  assert.equal(expiredDetail.status, 200);
  assert.equal(expiredDetail.data.activity.status, 'ended');
  assert.equal(expiredDetail.data.activity.statusText, '已截止');
  assert.equal(expiredDetail.data.activity.endedByDeadline, true);
  assert.equal(expiredDetail.data.activity.canJoin, false);
  assert.equal(expiredDetail.data.activity.entries.length, 1);
  assert.equal(expiredDetail.data.activity.shareText, `1. 李四 ${PKG_58} 1份`);
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries`, { method: 'POST', token: tokenB, body: { name: '王五', quantity: 9 } }),
    409, 'JIELONG_ENDED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries`, { method: 'POST', token: tokenA, body: { name: '张三' } }),
    409, 'JIELONG_ENDED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries/${activity2Entry.id}`, {
      method: 'PUT', token: tokenB, body: { name: '李四', optionIndex: 1, quantity: 99 },
    }),
    409, 'JIELONG_ENDED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries/${activity2Entry.id}`, { method: 'DELETE', token: tokenB }),
    409, 'JIELONG_ENDED',
  );
  assert.equal(
    server.db.one('SELECT COUNT(*) AS n FROM jielong_entries WHERE activity_id = :id', { id: activity2Id }).n,
    1,
    '截止后禁止新增/修改/取消',
  );
  const endedList = await api('/api/staff/jielong/activities?status=ended', { token: tokenB });
  assert.equal(endedList.data.activities.length, 2);

  resetPageSession('mock:staff-smoke-b');
  const expiredDetailPage = page('staff-detail');
  await expiredDetailPage.onLoad({ id: activity2Id });
  assert.equal(expiredDetailPage.data.canJoin, false);
  assert.equal(expiredDetailPage.data.closed, false);
  assert.equal(expiredDetailPage.data.statusText, '已截止');
  await expiredDetailPage.submitEntry();
  assert.equal(expiredDetailPage.data.actionError, '接龙已截止，无法操作');
  expiredDetailPage.editEntry(ev({ id: activity2Entry.id }));
  assert.equal(expiredDetailPage.data.actionError, '接龙已截止，无法修改');
  await expiredDetailPage.cancelEntry(ev({ id: activity2Entry.id }));
  assert.equal(expiredDetailPage.data.actionError, '接龙已截止，无法取消');
  expiredDetailPage.stepQuantity(ev({ delta: 1 }));
  assert.ok(toastTitles().includes('接龙已截止'));
  const expiredClipBefore = clipboardCalls.length;
  expiredDetailPage.copyShareText();
  assert.equal(clipboardCalls.length, expiredClipBefore + 1, '截止后仍可复制接龙文字');
  assert.equal(clipboardCalls.at(-1), `1. 李四 ${PKG_58} 1份`);

  /* ---------- 9. disabled staff + non-staff page prompts ---------- */
  server.db.run('UPDATE staff_members SET enabled = 0 WHERE user_id = :id', { id: 'mock_staff-smoke-d' });
  const meDisabled = await api('/api/staff/me', { token: tokenD });
  assert.equal(meDisabled.status, 200);
  assert.equal(meDisabled.data.isStaff, false);
  assert.equal(meDisabled.data.staff, null);
  const disabledError = expectError(await api('/api/staff/jielong/activities', { token: tokenD }), 403, 'STAFF_DISABLED');
  assert.equal(disabledError.message, '员工账号已停用，请联系管理员');
  expectError(await api('/api/staff/jielong/packages', { token: tokenD }), 403, 'STAFF_DISABLED');
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, { method: 'PUT', token: tokenD, body: { name: 'x' } }),
    403, 'STAFF_DISABLED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, { method: 'DELETE', token: tokenD }),
    403, 'STAFF_DISABLED',
  );
  expectError(
    await api('/api/staff/verify', { method: 'POST', token: tokenD, body: { code: DEFAULT_STAFF_ACCESS_CODE } }),
    403, 'STAFF_DISABLED',
  );

  resetPageSession('mock:staff-smoke-d');
  const disabledDetailPage = page('staff-detail');
  await disabledDetailPage.onLoad({ id: activity1Id });
  assert.equal(disabledDetailPage.data.error, '员工账号已停用，请联系管理员');
  assert.equal(disabledDetailPage.data.activity, null);
  assert.equal(disabledDetailPage.data.needVerify, true);

  resetPageSession('mock:staff-smoke-f');
  const freshUser = await loginApi('mock:staff-smoke-f');
  resetPageSession('mock:staff-smoke-f');
  const nonStaffDetailPage = page('staff-detail');
  await nonStaffDetailPage.onLoad({ id: activity1Id });
  assert.equal(nonStaffDetailPage.data.error, '仅员工可使用');
  assert.equal(nonStaffDetailPage.data.needVerify, true);
  assert.equal(nonStaffDetailPage.data.activity, null);
  const freshList = expectError(await api('/api/staff/jielong/activities?status=all', { token: freshUser }), 403, 'STAFF_ONLY');
  assert.equal(freshList.message, '仅员工可使用');
  expectError(await api('/api/staff/jielong/packages', { token: freshUser }), 403, 'STAFF_ONLY');
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, { method: 'PUT', token: freshUser, body: { name: 'x' } }),
    403, 'STAFF_ONLY',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/${entryB1.id}`, { method: 'DELETE', token: freshUser }),
    403, 'STAFF_ONLY',
  );

  /* ---------- 10. jielong external forwarding (backend proxy) ---------- */
  const forwardPath = `/api/staff/jielong/activities/${activity1Id}/forward`;
  const staffB = server.db.one('SELECT * FROM staff_members WHERE user_id = :userId', { userId: 'mock_staff-smoke-b' });
  assert.ok(staffB && staffB.name === '李四');

  // 小程序详情页静态检查：主按钮「转发接龙」调用后端接口，保留复制文字兜底，隐私组件不被破坏。
  assert.match(detailWxml, /转发接龙/);
  assert.match(detailWxml, /bindtap="forwardActivity"/);
  assert.match(detailWxml, /loading="\{\{forwarding\}\}"/);
  assert.match(detailWxml, /disabled="\{\{forwarding \|\| !entries\.length\}\}"/);
  assert.match(detailWxml, /forwardNotice/);
  assert.match(detailWxml, /bindtap="copyShareText"/);
  assert.match(detailJs, /forwardActivity/);
  assert.match(detailJs, /转发目标尚未配置，待服务端配置后可用/);
  assert.match(detailJs, /接龙已转发/);
  assert.equal(detailJson.usingComponents['privacy-popup'], '/components/privacy-popup/privacy-popup');
  assert.match(detailWxml, /<privacy-popup/);
  assert.ok(detailWxml.indexOf('roster-card') > detailWxml.indexOf('my-card'), '转发/复制仍在接龙名单卡片（页面最下方）');

  // 权限与 404：未登录 401、非员工 403、停用员工 403、活动不存在 404（不会外发请求）。
  expectError(await api(forwardPath, { method: 'POST' }), 401, 'AUTH_REQUIRED');
  expectError(await api(forwardPath, { method: 'POST', token: freshUser }), 403, 'STAFF_ONLY');
  expectError(await api(forwardPath, { method: 'POST', token: tokenD }), 403, 'STAFF_DISABLED');
  expectError(
    await api('/api/staff/jielong/activities/jl_missing_forward/forward', { method: 'POST', token: tokenB }),
    404, 'JIELONG_NOT_FOUND',
  );

  // 未配置 JIELONG_FORWARD_URL：返回 200 configured:false 且不外发请求，记录审计。
  assert.equal(testConfig.staff.forwardUrl, '', '初始测试配置未设置转发目标');
  const mockRequestsBeforeUnconfigured = mockForwardRequests.length;
  const auditBeforeUnconfigured = server.db.one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'jielong.forward'").n;
  const unconfiguredForward = await api(forwardPath, { method: 'POST', token: tokenB });
  assert.equal(unconfiguredForward.status, 200, JSON.stringify(unconfiguredForward.data));
  assert.equal(unconfiguredForward.data.forwarded, false);
  assert.equal(unconfiguredForward.data.configured, false);
  assert.match(unconfiguredForward.data.message, /转发目标尚未配置/);
  assert.match(unconfiguredForward.data.message, /JIELONG_FORWARD_URL/);
  assert.equal(mockForwardRequests.length, mockRequestsBeforeUnconfigured, '未配置 URL 时不得外发任何请求');
  const unconfiguredAuditRows = server.db.all("SELECT * FROM audit_log WHERE action = 'jielong.forward' ORDER BY id ASC");
  assert.equal(unconfiguredAuditRows.length, auditBeforeUnconfigured + 1, '未配置时记录 jielong.forward 审计');
  const unconfiguredAudit = JSON.parse(unconfiguredAuditRows.at(-1).detail_json);
  assert.equal(unconfiguredAudit.configured, false);
  assert.equal(unconfiguredAudit.forwarded, false);

  // 配置 URL + token 后：服务端 POST JSON payload，带 Authorization Bearer token，返回 forwarded:true。
  // activity1 此时已关闭，仍允许转发当前名单文字。
  testConfig.staff.forwardUrl = mockForwardUrl;
  testConfig.staff.forwardToken = 'forward-secret-token';
  mockForwardMode = 'ok';
  const mockRequestsBeforeSuccess = mockForwardRequests.length;
  const forwardedResult = await api(forwardPath, { method: 'POST', token: tokenB });
  assert.equal(forwardedResult.status, 200, JSON.stringify(forwardedResult.data));
  assert.equal(forwardedResult.data.forwarded, true);
  assert.equal(forwardedResult.data.configured, true);
  assert.equal(forwardedResult.data.status, 200);
  assert.equal(mockForwardRequests.length, mockRequestsBeforeSuccess + 1, '配置 URL 后应外发 1 次请求');
  const receivedForward = mockForwardRequests.at(-1);
  assert.equal(receivedForward.method, 'POST');
  assert.equal(receivedForward.url, '/webhook');
  assert.match(String(receivedForward.headers['content-type']), /application\/json/);
  assert.equal(receivedForward.headers.authorization, 'Bearer forward-secret-token');
  assert.equal(receivedForward.body.event, 'staff_jielong_forward');
  assert.equal(receivedForward.body.activityId, activity1Id);
  assert.equal(receivedForward.body.title, '今日员工餐');
  assert.equal(receivedForward.body.text, detailAfterClose.data.activity.shareText, 'payload.text 为当前完整 shareText');
  const forwardedLines = receivedForward.body.text.split('\n');
  assert.equal(forwardedLines.length, 7);
  assert.ok(forwardedLines.every((line) => /^\d+\. /.test(line)), '转发 text 每行严格以「序号. 」开头');
  assert.deepEqual(forwardedLines.map((line) => Number(line.match(/^(\d+)\. /)[1])), [1, 2, 3, 4, 5, 6, 7]);
  assert.ok(forwardedLines.every((line) => !line.includes('今日员工餐') && !line.includes('共')), '转发 text 不混入标题或汇总行');
  assert.equal(Array.isArray(receivedForward.body.entries), true);
  assert.equal(receivedForward.body.entries.length, 7);
  assert.equal(receivedForward.body.entries[0].seq, 1);
  assert.equal(receivedForward.body.entries[0].text, forwardedLines[0]);
  assert.equal(receivedForward.body.summary.totalPeople, detailAfterClose.data.activity.summary.totalPeople);
  assert.equal(receivedForward.body.summary.totalQuantity, detailAfterClose.data.activity.summary.totalQuantity);
  assert.equal(receivedForward.body.forwardedBy.id, staffB.id);
  assert.equal(receivedForward.body.forwardedBy.name, '李四');
  assert.match(receivedForward.body.forwardedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.ok(Number.isFinite(Date.parse(receivedForward.body.forwardedAt)));
  const successAuditRows = server.db.all("SELECT * FROM audit_log WHERE action = 'jielong.forward' ORDER BY id ASC");
  const successAudit = JSON.parse(successAuditRows.at(-1).detail_json);
  assert.equal(successAudit.configured, true);
  assert.equal(successAudit.forwarded, true);
  assert.equal(successAudit.status, 200);
  assert.ok(
    server.db.all("SELECT detail_json FROM audit_log WHERE action = 'jielong.forward'")
      .every((row) => !String(row.detail_json || '').includes('forward-secret-token')),
    '审计日志不泄露转发 token',
  );

  // 外部返回 500：502 FORWARD_FAILED，消息可读且不泄露 token。
  mockForwardMode = 'error500';
  const mockRequestsBefore500 = mockForwardRequests.length;
  const failed500 = await api(forwardPath, { method: 'POST', token: tokenB });
  assert.equal(failed500.status, 502);
  assert.equal(failed500.data.ok, false);
  assert.equal(failed500.data.error.code, 'FORWARD_FAILED');
  assert.match(failed500.data.error.message, /HTTP 500/);
  assert.ok(!JSON.stringify(failed500.data).includes('forward-secret-token'), '失败响应不泄露 token');
  assert.equal(mockForwardRequests.length, mockRequestsBefore500 + 1);

  // 外部超时：按配置的短超时返回 502 FORWARD_FAILED（测试配置 120ms，mock 延迟 350ms）。
  mockForwardMode = 'slow';
  const timeoutStartedAt = Date.now();
  const failedTimeout = await api(forwardPath, { method: 'POST', token: tokenB });
  assert.equal(failedTimeout.status, 502);
  assert.equal(failedTimeout.data.error.code, 'FORWARD_FAILED');
  assert.match(failedTimeout.data.error.message, /超时/);
  assert.ok(Date.now() - timeoutStartedAt < 2000, '超时应快速返回');
  assert.ok(!JSON.stringify(failedTimeout.data).includes('forward-secret-token'), '超时响应不泄露 token');

  // 网络错误（目标端口未监听）：502 FORWARD_FAILED。
  mockForwardMode = 'ok';
  testConfig.staff.forwardUrl = await unusedLocalUrl();
  const failedNetwork = await api(forwardPath, { method: 'POST', token: tokenB });
  assert.equal(failedNetwork.status, 502);
  assert.equal(failedNetwork.data.error.code, 'FORWARD_FAILED');
  assert.match(failedNetwork.data.error.message, /无法连接|转发失败/);
  assert.ok(!JSON.stringify(failedNetwork.data).includes('forward-secret-token'), '网络失败响应不泄露 token');

  // 已截止活动仍可转发当前名单文字（activity2 已过截止时间，仍有 1 条记录）。
  testConfig.staff.forwardUrl = mockForwardUrl;
  const expiredForward = await api(`/api/staff/jielong/activities/${activity2Id}/forward`, { method: 'POST', token: tokenB });
  assert.equal(expiredForward.status, 200, JSON.stringify(expiredForward.data));
  assert.equal(expiredForward.data.forwarded, true);
  assert.equal(expiredForward.data.configured, true);
  const expiredReceived = mockForwardRequests.at(-1);
  assert.equal(expiredReceived.body.activityId, activity2Id);
  assert.equal(expiredReceived.body.text, `1. 李四 ${PKG_58} 1份`);
  assert.equal(expiredReceived.body.entries.length, 1);

  // 小程序详情页转发按钮：loading 防重复点击、未配置中性提示、成功提示、失败提示不影响其他内容。
  resetPageSession('mock:staff-smoke-b');
  const forwardDetailPage = page('staff-detail');
  await forwardDetailPage.onLoad({ id: activity1Id });
  assert.equal(forwardDetailPage.data.activity.closed, true);
  assert.equal(forwardDetailPage.data.entries.length, 7);
  assert.equal(forwardDetailPage.data.forwarding, false);
  assert.equal(forwardDetailPage.data.forwardNotice, '');
  const forwardCallCount = () => wxRequestLog.filter((url) => url.includes('/forward')).length;

  testConfig.staff.forwardUrl = '';
  const forwardCallsBeforeUnconfigured = forwardCallCount();
  const pageToastsBeforeUnconfigured = toastTitles().length;
  const pageUnconfiguredPromise = forwardDetailPage.forwardActivity();
  assert.equal(forwardDetailPage.data.forwarding, true, '点击转发后进入 loading 状态');
  await forwardDetailPage.forwardActivity();
  assert.equal(forwardCallCount(), forwardCallsBeforeUnconfigured + 1, 'loading 期间防重复点击，只请求一次');
  await pageUnconfiguredPromise;
  assert.equal(forwardDetailPage.data.forwarding, false);
  assert.equal(forwardDetailPage.data.forwardNotice, '转发目标尚未配置，待服务端配置后可用');
  assert.equal(forwardDetailPage.data.forwardNoticeType, 'info', '未配置目标用中性提示，不报成红色失败');
  assert.ok(
    toastTitles().slice(pageToastsBeforeUnconfigured).includes('转发目标尚未配置，待服务端配置后可用'),
    '未配置时给出明确提示',
  );
  assert.equal(forwardDetailPage.data.activity.id, activity1Id);
  assert.equal(forwardDetailPage.data.entries.length, 7);

  testConfig.staff.forwardUrl = mockForwardUrl;
  testConfig.staff.forwardToken = 'forward-secret-token';
  mockForwardMode = 'ok';
  const forwardCallsBeforePageSuccess = forwardCallCount();
  const pageToastsBeforeSuccess = toastTitles().length;
  await forwardDetailPage.forwardActivity();
  assert.equal(forwardDetailPage.data.forwarding, false);
  assert.equal(forwardCallCount(), forwardCallsBeforePageSuccess + 1);
  assert.equal(forwardDetailPage.data.forwardNotice, '接龙已转发');
  assert.equal(forwardDetailPage.data.forwardNoticeType, 'success');
  assert.ok(toastTitles().slice(pageToastsBeforeSuccess).includes('接龙已转发'));
  assert.equal(forwardDetailPage.data.entries.length, 7);

  mockForwardMode = 'error500';
  const shareTextBeforePageFailure = forwardDetailPage.data.shareText;
  const entriesBeforePageFailure = forwardDetailPage.data.entries.length;
  const pageToastsBeforeFailure = toastTitles().length;
  await forwardDetailPage.forwardActivity();
  assert.equal(forwardDetailPage.data.forwarding, false);
  assert.equal(forwardDetailPage.data.forwardNoticeType, 'error');
  assert.match(forwardDetailPage.data.forwardNotice, /转发失败/);
  assert.match(forwardDetailPage.data.forwardNotice, /HTTP 500/);
  assert.ok(toastTitles().slice(pageToastsBeforeFailure).some((title) => /转发失败/.test(title)));
  assert.equal(forwardDetailPage.data.entries.length, entriesBeforePageFailure, '外部失败不影响页面其他内容');
  assert.equal(forwardDetailPage.data.shareText, shareTextBeforePageFailure);
  assert.equal(forwardDetailPage.data.activity.id, activity1Id);
  mockForwardMode = 'ok';
  const clipBeforeCopyAfterForwardFail = clipboardCalls.length;
  forwardDetailPage.copyShareText();
  assert.equal(clipboardCalls.length, clipBeforeCopyAfterForwardFail + 1, '转发失败后复制文字兜底仍可用');
  assert.equal(clipboardCalls.at(-1), forwardDetailPage.data.shareText);

  console.log('Staff jielong smoke test passed');
} finally {
  mockForwardServer.closeAllConnections?.();
  await new Promise((resolve) => mockForwardServer.close(resolve));
  await server.shutdown();
}
