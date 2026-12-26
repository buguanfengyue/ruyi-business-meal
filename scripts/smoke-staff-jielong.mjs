// Staff-only fixed-format jielong (员工接龙) smoke test.
// Covers server-side staff verification, 401/403 guards, activity creation,
// participation / update / cancel, summaries, close / deadline locks, plus the
// mini-program page flows (verify -> list -> create -> detail) against a live
// in-memory API with a stubbed wx runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

const server = createApp({
  config: loadConfig({ DATABASE_PATH: ':memory:', WECHAT_AUTH_MODE: 'mock' }),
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

/* ---------- wx runtime stub ---------- */
const storage = {};
const log = [];
let loginCode = 'mock:staff-smoke-a';
const wait = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

globalThis.wx = {
  getStorageSync: (k) => storage[k] ?? '',
  setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: (k) => { delete storage[k]; },
  login: ({ success }) => success({ code: loginCode }),
  request: ({ url, method, data, header, success, fail }) => {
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
  showModal: ({ success }) => success && success({ confirm: true }),
  makePhoneCall: () => {},
  setNavigationBarTitle: () => {},
  stopPullDownRefresh: () => {},
  showShareMenu: () => {},
};

globalThis.getCurrentPages = () => [];
let app;
const pages = {};
let current;
globalThis.App = (def) => { app = def; };
globalThis.getApp = () => app;
globalThis.Page = (def) => { pages[current] = def; };
function page(name) {
  const inst = Object.create(pages[name]);
  inst.data = JSON.parse(JSON.stringify(pages[name].data));
  inst.setData = function setData(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let target = this.data;
      while (parts.length > 1) target = target[parts.shift()];
      target[parts[0]] = value;
    }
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
  assert.match(detailWxml, /取消接龙/);
  assert.match(detailWxml, /提交接龙/);
  assert.match(detailJs, /\/api\/staff\/jielong\/activities/);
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
  expectError(await api(`/api/staff/jielong/activities/${activity1Id}/entries/mine`, { method: 'DELETE', token: tokenE }), 403, 'STAFF_ONLY');
  expectError(await api(`/api/staff/jielong/activities/${activity1Id}/close`, { method: 'POST', token: tokenE }), 403, 'STAFF_ONLY');

  /* ---------- 5. participation defaults / duplicate update / validation / summary ---------- */
  const detailForB = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(detailForB.status, 200);
  assert.equal(detailForB.data.staffName, '李四');
  assert.equal(detailForB.data.activity.isCreator, false);
  assert.equal(detailForB.data.activity.canClose, false);
  assert.equal(detailForB.data.activity.myEntry, null);

  const joinB1 = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '李四' } });
  assert.equal(joinB1.status, 201, JSON.stringify(joinB1.data));
  assert.equal(joinB1.data.created, true);
  assert.equal(joinB1.data.entry.optionIndex, 0, '未选套餐时默认推荐/第一个选项');
  assert.equal(joinB1.data.entry.optionLabel, PKG_58);
  assert.equal(joinB1.data.entry.quantity, 1, '未填份数默认 1');
  assert.equal(joinB1.data.entry.note, '');
  assert.equal(joinB1.data.entry.text, `1. 李四 ${PKG_58} 1份`);
  assert.equal(joinB1.data.activity.summary.totalPeople, 1);
  assert.equal(joinB1.data.activity.summary.totalQuantity, 1);

  const joinB2 = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: '李四', optionIndex: 1, quantity: 2, note: '不要辣' },
  });
  assert.equal(joinB2.status, 200, '重复提交更新原记录');
  assert.equal(joinB2.data.created, false);
  assert.equal(joinB2.data.entry.id, joinB1.data.entry.id, '同一活动同一员工仅一条记录');
  assert.equal(joinB2.data.entry.optionLabel, PKG_A);
  assert.equal(joinB2.data.entry.quantity, 2);
  assert.equal(joinB2.data.entry.note, '不要辣');
  assert.equal(joinB2.data.entry.text, `1. 李四 ${PKG_A} 2份（不要辣）`);
  assert.equal(server.db.one(
    'SELECT COUNT(*) AS n FROM jielong_entries WHERE activity_id = :a AND user_id = :u',
    { a: activity1Id, u: 'mock_staff-smoke-b' },
  ).n, 1);
  assert.equal(joinB2.data.activity.entries.length, 1);
  assert.deepEqual(joinB2.data.activity.summary.optionCounts[0], { index: 0, label: PKG_58, people: 0, quantity: 0 });
  assert.deepEqual(joinB2.data.activity.summary.optionCounts[1], { index: 1, label: PKG_A, people: 1, quantity: 2 });

  const invalidEntries = [
    [{ name: '李四', quantity: 0 }, 'INVALID_QUANTITY'],
    [{ name: '李四', quantity: 100 }, 'INVALID_QUANTITY'],
    [{ name: '李四', quantity: 1.5 }, 'INVALID_QUANTITY'],
    [{ name: '李四', optionIndex: 2 }, 'INVALID_OPTION'],
    [{ name: '李四', optionIndex: -1 }, 'INVALID_OPTION'],
    [{ name: '' }, 'INVALID_NAME'],
    [{ name: '名'.repeat(21) }, 'INVALID_NAME'],
    [{ name: '李四', note: '备'.repeat(61) }, 'INVALID_NOTE'],
    [{ name: '李四', note: '第一行\n第二行' }, 'INVALID_NOTE'],
  ];
  for (const [body, code] of invalidEntries) {
    expectError(
      await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body }),
      400, code,
    );
  }
  const bStill = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(bStill.data.activity.myEntry.optionLabel, PKG_A, '校验失败不覆盖原记录');
  assert.equal(bStill.data.activity.myEntry.quantity, 2);

  const joinA = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenA, body: { name: '张三', optionIndex: 0, quantity: 3, note: '' },
  });
  assert.equal(joinA.status, 201, JSON.stringify(joinA.data));
  assert.equal(joinA.data.entry.text, `2. 张三 ${PKG_58} 3份`);
  assert.equal(joinA.data.activity.summary.totalPeople, 2);
  assert.equal(joinA.data.activity.summary.totalQuantity, 5);
  assert.deepEqual(joinA.data.activity.summary.optionCounts, [
    { index: 0, label: PKG_58, people: 1, quantity: 3 },
    { index: 1, label: PKG_A, people: 1, quantity: 2 },
  ]);

  const joinC = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenC, body: { name: '王五', optionIndex: 0, quantity: 2, note: '加班' },
  });
  assert.equal(joinC.status, 201);
  assert.equal(joinC.data.entry.text, `3. 王五 ${PKG_58} 2份（加班）`);
  assert.equal(joinC.data.activity.summary.totalPeople, 3);
  assert.equal(joinC.data.activity.summary.totalQuantity, 7);
  const updateC = await api(`/api/staff/jielong/activities/${activity1Id}/entries`, {
    method: 'POST', token: tokenC, body: { name: '王五', optionIndex: 1, quantity: 4, note: '' },
  });
  assert.equal(updateC.status, 200);
  assert.equal(updateC.data.activity.summary.totalQuantity, 9);
  const cancelC = await api(`/api/staff/jielong/activities/${activity1Id}/entries/mine`, { method: 'DELETE', token: tokenC });
  assert.equal(cancelC.status, 200, JSON.stringify(cancelC.data));
  assert.equal(cancelC.data.removed, true);
  assert.equal(cancelC.data.activity.summary.totalPeople, 2);
  assert.equal(cancelC.data.activity.summary.totalQuantity, 5);
  assert.equal(cancelC.data.activity.entries.length, 2);
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/mine`, { method: 'DELETE', token: tokenC }),
    404, 'ENTRY_NOT_FOUND',
  );

  const detailAsA = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenA });
  assert.equal(detailAsA.status, 200);
  const entriesForA = detailAsA.data.activity.entries;
  assert.equal(entriesForA.length, 2);
  assert.equal(entriesForA[0].mine, false);
  assert.equal(entriesForA[0].text, `1. 李四 ${PKG_A} 2份（不要辣）`);
  assert.equal(entriesForA[1].mine, true);
  assert.equal(entriesForA[1].text, `2. 张三 ${PKG_58} 3份`);
  assert.ok(entriesForA.every((entry) => entry.userId === undefined && entry.user_id === undefined), '名单不暴露用户 ID');

  const listAsB = await api('/api/staff/jielong/activities?status=active', { token: tokenB });
  assert.equal(listAsB.status, 200);
  assert.equal(listAsB.data.scope, 'active');
  assert.equal(listAsB.data.activities.length, 1);
  assert.equal(listAsB.data.activities[0].id, activity1Id);
  assert.equal(listAsB.data.activities[0].summary.totalPeople, 2);
  assert.equal(listAsB.data.counts.active, 1);
  assert.equal(listAsB.data.counts.ended, 0);
  assert.ok(listAsB.data.activities[0].myEntry);
  assert.equal(listAsB.data.activities[0].myEntry.text, `1. 李四 ${PKG_A} 2份（不要辣）`);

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
  assert.match(listPage.data.activities[0].summaryText, /共2人 · 共5份/);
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

  // 详情页：未参与员工默认带出员工姓名、默认选推荐选项、份数默认 1；参与/修改/取消。
  resetPageSession('mock:staff-smoke-c');
  const detailPage = page('staff-detail');
  await detailPage.onLoad({ id: activity1Id });
  assert.equal(detailPage.data.loading, false);
  assert.equal(detailPage.data.error, '');
  assert.equal(detailPage.data.activity.title, '今日员工餐');
  assert.equal(detailPage.data.hasEntry, false);
  assert.equal(detailPage.data.form.name, '王五', '默认带出员工姓名');
  assert.equal(detailPage.data.form.optionIndex, 0, '默认选推荐选项');
  assert.equal(detailPage.data.form.quantity, 1);
  assert.equal(detailPage.data.form.note, '');
  assert.equal(detailPage.data.options[0].recommended, true);
  assert.equal(detailPage.data.options[0].selected, true);
  assert.equal(detailPage.data.canJoin, true);
  assert.equal(detailPage.data.canClose, false);
  assert.equal(detailPage.data.entries.length, 2);
  assert.equal(detailPage.data.entries[0].text, `1. 李四 ${PKG_A} 2份（不要辣）`);

  detailPage.pickOption(ev({ index: 1 }));
  assert.equal(detailPage.data.form.optionIndex, 1);
  assert.equal(detailPage.data.options[1].selected, true);
  detailPage.stepQuantity(ev({ delta: 1 }));
  assert.equal(detailPage.data.form.quantity, 2);
  detailPage.onNoteInput(ev({ value: '加急' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.hasEntry, true);
  assert.equal(detailPage.data.myEntry.optionLabel, PKG_A);
  assert.equal(detailPage.data.myEntry.quantity, 2);
  assert.equal(detailPage.data.myEntry.note, '加急');
  assert.equal(detailPage.data.entries.length, 3);
  assert.equal(detailPage.data.entries[2].text, `3. 王五 ${PKG_A} 2份（加急）`);
  assert.equal(detailPage.data.summary.totalPeople, 3);
  assert.equal(detailPage.data.summary.totalQuantity, 7);
  assert.equal(detailPage.data.form.name, '王五');

  detailPage.onNameInput(ev({ value: '' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.actionError, '请填写姓名');
  assert.equal(detailPage.data.myEntry.quantity, 2, '前端校验失败不提交');
  detailPage.onNameInput(ev({ value: '王五' }));
  detailPage.pickOption(ev({ index: 0 }));
  detailPage.onQuantityInput(ev({ value: '5' }));
  detailPage.onNoteInput(ev({ value: '' }));
  await detailPage.submitEntry();
  assert.equal(detailPage.data.hasEntry, true);
  assert.equal(detailPage.data.myEntry.optionLabel, PKG_58);
  assert.equal(detailPage.data.myEntry.quantity, 5);
  assert.equal(detailPage.data.myEntry.note, '');
  assert.equal(detailPage.data.entries.length, 3, '修改后仍只有一条记录');
  assert.equal(detailPage.data.summary.totalQuantity, 10);
  assert.ok(toastTitles().includes('已修改接龙'));

  await detailPage.cancelEntry();
  assert.equal(detailPage.data.hasEntry, false);
  assert.equal(detailPage.data.entries.length, 2);
  assert.equal(detailPage.data.summary.totalQuantity, 5);
  assert.ok(toastTitles().includes('已取消接龙'));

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
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenB, body: { name: '李四' } }),
    409, 'JIELONG_CLOSED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries`, { method: 'POST', token: tokenA, body: { name: '张三', quantity: 1 } }),
    409, 'JIELONG_CLOSED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity1Id}/entries/mine`, { method: 'DELETE', token: tokenB }),
    409, 'JIELONG_CLOSED',
  );
  const detailAfterClose = await api(`/api/staff/jielong/activities/${activity1Id}`, { token: tokenB });
  assert.equal(detailAfterClose.data.activity.entries.length, 2, '关闭后名单保持不变');

  const listAfterClose = await api('/api/staff/jielong/activities?status=active', { token: tokenB });
  assert.equal(listAfterClose.data.activities.length, 1);
  assert.equal(listAfterClose.data.activities[0].id, activity2Id, '关闭的活动不进入进行中列表');
  assert.ok(!listAfterClose.data.activities.some((item) => item.id === activity1Id));
  assert.equal(listAfterClose.data.counts.active, 1);
  const listEnded = await api('/api/staff/jielong/activities?status=ended', { token: tokenB });
  assert.equal(listEnded.data.activities.length, 1);
  assert.equal(listEnded.data.activities[0].id, activity1Id);
  assert.equal(listEnded.data.counts.ended, 1);

  // 详情页在关闭后禁用表单并给出提示。
  resetPageSession('mock:staff-smoke-b');
  const closedDetailPage = page('staff-detail');
  await closedDetailPage.onLoad({ id: activity1Id });
  assert.equal(closedDetailPage.data.canJoin, false);
  assert.equal(closedDetailPage.data.closed, true);
  assert.equal(closedDetailPage.data.statusText, '已关闭');
  await closedDetailPage.submitEntry();
  assert.equal(closedDetailPage.data.actionError, '接龙已关闭，无法操作');
  closedDetailPage.stepQuantity(ev({ delta: 1 }));
  assert.ok(toastTitles().includes('接龙已关闭'));

  /* ---------- 8. expired deadline: no join / update / cancel, no data leak ---------- */
  const joinBOnActivity2 = await api(`/api/staff/jielong/activities/${activity2Id}/entries`, {
    method: 'POST', token: tokenB, body: { name: '李四' },
  });
  assert.equal(joinBOnActivity2.status, 201, JSON.stringify(joinBOnActivity2.data));
  assert.equal(joinBOnActivity2.data.entry.optionIndex, 1, '默认选中推荐选项（第二个）');
  assert.equal(joinBOnActivity2.data.entry.optionLabel, PKG_58);
  const pastDeadline = new Date(Date.now() - 60 * 1000).toISOString();
  server.db.run('UPDATE jielong_activities SET deadline = :deadline WHERE id = :id', { deadline: pastDeadline, id: activity2Id });

  const expiredDetail = await api(`/api/staff/jielong/activities/${activity2Id}`, { token: tokenA });
  assert.equal(expiredDetail.status, 200);
  assert.equal(expiredDetail.data.activity.status, 'ended');
  assert.equal(expiredDetail.data.activity.statusText, '已截止');
  assert.equal(expiredDetail.data.activity.endedByDeadline, true);
  assert.equal(expiredDetail.data.activity.canJoin, false);
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries`, { method: 'POST', token: tokenB, body: { name: '李四', quantity: 9 } }),
    409, 'JIELONG_ENDED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries/mine`, { method: 'DELETE', token: tokenB }),
    409, 'JIELONG_ENDED',
  );
  expectError(
    await api(`/api/staff/jielong/activities/${activity2Id}/entries`, { method: 'POST', token: tokenA, body: { name: '张三' } }),
    409, 'JIELONG_ENDED',
  );
  assert.equal(
    server.db.one('SELECT COUNT(*) AS n FROM jielong_entries WHERE activity_id = :id', { id: activity2Id }).n,
    1,
    '截止后禁止新增/取消',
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
    await api('/api/staff/verify', { method: 'POST', token: tokenD, body: { code: DEFAULT_STAFF_ACCESS_CODE } }),
    403, 'STAFF_DISABLED',
  );

  resetPageSession('mock:staff-smoke-d');
  const disabledDetailPage = page('staff-detail');
  await disabledDetailPage.onLoad({ id: activity1Id });
  assert.equal(disabledDetailPage.data.error, '员工账号已停用，请联系管理员');
  assert.equal(disabledDetailPage.data.activity, null);
  assert.equal(disabledDetailPage.data.needVerify, true);

  resetPageSession('mock:staff-smoke-e');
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

  console.log('Staff jielong smoke test passed');
} finally {
  await server.shutdown();
}
