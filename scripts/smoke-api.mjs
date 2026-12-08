import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseStoreHours } from '../server/data.mjs';

assert.deepEqual(parseStoreHours('99:99-88:88', { warn() {} }), { open: '10:00', close: '20:00' });
assert.deepEqual(parseStoreHours('20:00-10:00', { warn() {} }), { open: '10:00', close: '20:00' });
assert.deepEqual(parseStoreHours('00:00-24:00', { warn() {} }), { open: '00:00', close: '24:00' });

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 8788;
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server/index.mjs'], {
  cwd: root,
    env: { ...process.env, DATABASE_PATH: ':memory:', RUYI_API_PORT: String(port), STORE_HOURS: '00:00-24:00' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (chunk) => { output += chunk; });
child.stderr.on('data', (chunk) => { output += chunk; });

async function request(pathname, options) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options?.headers || {}) },
  });
  const body = await response.json();
  return { response, body };
}

try {
  let health;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      health = await request('/api/health');
      break;
    } catch {
      await wait(50);
    }
  }
  assert.equal(health?.response.status, 200, output || 'API 未在预期端口启动');
  assert.equal(health.body.ok, true);

  const bootstrap = await request('/api/bootstrap');
  assert.equal(bootstrap.response.status, 200);
  assert.equal(bootstrap.body.products.length, 5);

  const products = await request('/api/products?category=recommend');
  assert.equal(products.response.status, 200);
  assert.ok(products.body.products.some((p) => p.id === 'd'));
  const setA = await request('/api/products?category=a');
  assert.equal(setA.body.products[0].id, 'a');
  assert.ok(String(setA.body.products[0].imageUrl || '').includes('/images/products/'));
  assert.equal((await request('/api/products?category=set38b')).body.products[0].id, 'set38b');
  assert.equal((await request('/api/products?category=set98')).body.products[0].id, 'set98');

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ code: 'smoke-api-user' }),
  });
  assert.equal(login.response.status, 200);
  const authHeaders = { authorization: `Bearer ${login.body.session.token}` };

  const address = await request('/api/addresses', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name: '测试', phone: '15805320100', detail: '测试路 1 号' }),
  });
  assert.equal(address.response.status, 201);

  const order = await request('/api/orders', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      items: [{ productId: 'a', quantity: 2 }, { productId: 'd', quantity: 1 }],
      customer: { phone: '15805320100', nickname: '本地测试' },
      fulfillment: 'delivery',
      addressId: address.body.address.id,
      schedule: '尽快送达',
      note: 'smoke test',
      requestId: 'smoke-api-order-1',
    }),
  });
  assert.equal(order.response.status, 201);
  assert.match(order.body.order.id, /^RY/);
  assert.equal(order.body.order.items.length, 2);
  assert.equal(order.body.order.totals.total, 74.49);

  const orders = await request('/api/orders', { headers: authHeaders });
  assert.equal(orders.response.status, 200);
  assert.equal(orders.body.total, 1);

  console.log('API smoke test passed');
} finally {
  child.kill('SIGTERM');
}

