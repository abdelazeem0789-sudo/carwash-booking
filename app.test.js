import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './server.js';

async function start(t) {
  const clock = { now: new Date('2030-01-07T10:10:00Z') }; // a Monday
  const app = createApp({ dbFile: ':memory:', password: 'pw', now: () => clock.now });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { app.closeAllConnections(); app.close(); });
  let cookie = '';
  const call = async (path, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(`http://localhost:${app.address().port}/api/${path}`, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { status: r.status, ...(await r.json()) };
  };
  await call('login', { password: 'pw' });
  const { settings } = await call('admin/settings');
  await call('admin/settings', { ...settings, timezone: 'UTC' });
  return { base: `http://localhost:${app.address().port}`, call, clock, settings: { ...settings, timezone: 'UTC' } };
}
const job = { serviceId: 2, size: 'suv', addonIds: [4], place: 'mobile', date: '2030-01-08', time: '10:00', address: '1 Road', name: 'A', phone: '0100000000', vehicle: 'Red', total: 1 };

test('price is computed on the server and the slot is then taken', async (t) => {
  const { call } = await start(t);
  const { token } = await call('bookings', job);
  const b = await call(`bookings/${token}`);
  assert.equal(b.total, 3000 + 1000 + 500 + 500);
  assert.equal(b.end, '11:15');
  assert.equal((await call('bookings', job)).status, 409);
  const { slots } = await call('slots', job); // 75 minutes
  assert.ok(!slots.includes('09:00') && !slots.includes('11:00') && slots.includes('11:30'));
  await call(`bookings/${token}/cancel`, {});
  assert.equal((await call('bookings', job)).status, 200);
});

test('simultaneous requests cannot double book', async (t) => {
  const { call } = await start(t);
  const r = await Promise.all(Array.from({ length: 6 }, () => call('bookings', job)));
  assert.equal(r.filter((x) => x.status === 200).length, 1);
});

test('capacity counts overlap, not jobs in the window', async (t) => {
  const { call, settings } = await start(t);
  await call('admin/settings', { ...settings, capacity: 2 });
  const small = { ...job, serviceId: 1, addonIds: [] };
  await call('bookings', { ...small, time: '10:00' });
  await call('bookings', { ...small, time: '10:30' });
  assert.equal((await call('bookings', { ...job, addonIds: [], time: '10:00' })).status, 200);
  assert.equal((await call('bookings', { ...small, time: '10:30' })).status, 409);
});

test('past times, closed days and far dates are not offered', async (t) => {
  const { call, settings } = await start(t);
  assert.equal((await call('slots', { ...job, date: '2030-01-07' })).slots[0], '10:30');
  assert.deepEqual((await call('slots', { ...job, date: '2030-01-06' })).slots, []);
  assert.deepEqual((await call('slots', { ...job, date: '2031-01-07' })).slots, []);
  await call('admin/settings', { ...settings, closedDates: ['2030-01-08'] });
  assert.deepEqual((await call('slots', job)).slots, []);
});

test('washer data needs a session', async (t) => {
  const { call } = await start(t);
  await call('admin/logout', {});
  assert.equal((await call('admin/jobs')).status, 401);
  assert.equal((await call('login', { password: 'no' })).status, 401);
  assert.equal((await call('bookings', { ...job, address: '' })).status, 400);
});

test('washer moves a job along and the customer sees it', async (t) => {
  const { call } = await start(t);
  const { token } = await call('bookings', job);
  const { jobs } = await call('admin/jobs?date=2030-01-08');
  await call(`admin/jobs/${jobs[0].id}`, { status: 'washing' });
  assert.equal((await call(`bookings/${token}`)).status, 'washing');
  assert.equal((await call(`bookings/${token}/cancel`, {})).status, 409);
});

test('customer and washer apps are installable under the business name', async (t) => {
  const { base } = await start(t);
  for (const [path, url] of [['app', '/'], ['washer', '/admin']]) {
    const m = await (await fetch(`${base}/${path}.webmanifest`)).json();
    assert.equal(m.start_url, url);
    assert.match(m.name, /^My Car Wash/);
    for (const i of m.icons) assert.equal((await fetch(base + i.src)).headers.get('content-type'), 'image/png');
  }
});

test('attempt limits are per visitor address behind a proxy', async (t) => {
  const app = createApp({ dbFile: ':memory:', password: 'pw', trustProxy: true, ipHeader: 'x-real-ip' });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const login = async (ip) => (await fetch(`http://localhost:${app.address().port}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip }, body: '{"password":"no"}' })).status;
  for (let i = 0; i < 10; i++) assert.equal(await login('1.1.1.1'), 401);
  assert.equal(await login('1.1.1.1'), 429);
  assert.equal(await login('2.2.2.2'), 401);
});

test('card payment: one checkout page, marked paid from Stripe, then no online cancel', async (t) => {
  const sessions = {};
  const stripe = async (path, params) => {
    if (path === 'checkout/sessions') return (sessions.cs_1 = { id: 'cs_1', url: 'https://pay.test/1', status: 'open', payment_status: 'unpaid', amount: params['line_items[0][price_data][unit_amount]'] });
    return sessions.cs_1;
  };
  const app = createApp({ dbFile: ':memory:', password: 'pw', stripe, now: () => new Date('2030-01-07T10:00:00Z') });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const call = async (path, body) => {
    const r = await fetch(`http://localhost:${app.address().port}/api/${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { http: r.status, ...(await r.json()) };
  };
  const { token } = await call('bookings', job);
  assert.equal((await call(`bookings/${token}/pay`, {})).url, 'https://pay.test/1');
  assert.equal((await call(`bookings/${token}/pay`, {})).url, 'https://pay.test/1');
  assert.equal(sessions.cs_1.amount, '5000');
  assert.equal((await call(`bookings/${token}`)).paid, '');
  Object.assign(sessions.cs_1, { status: 'complete', payment_status: 'paid' });
  const b = await call(`bookings/${token}`);
  assert.equal(b.paid, 'online');
  assert.equal(b.checkout, undefined);
  assert.equal((await call(`bookings/${token}/cancel`, {})).http, 409);
  assert.equal((await call(`bookings/${token}/pay`, {})).http, 409);
});
