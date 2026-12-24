import test from 'node:test';
import http from 'node:http';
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

test('card payment: paid, abandoned and switched to cash', async (t) => {
  const sessions = new Map();
  const fake = http.createServer(async (req, res) => {
    const [, id, expire] = /sessions\/?([^/]*)(\/expire)?$/.exec(req.url);
    let form = '';
    for await (const c of req) form += c;
    let s = sessions.get(id);
    if (!id) {
      s = { id: `cs_${sessions.size}`, url: 'https://pay.example', status: 'open', payment_status: 'unpaid', form: new URLSearchParams(form) };
      sessions.set(s.id, s);
    }
    if (expire) s.status = 'expired';
    res.end(JSON.stringify(s));
  });
  await new Promise((r) => fake.listen(0, r));
  const app = createApp({ dbFile: ':memory:', password: 'pw', stripeKey: 'sk_test', stripeApi: `http://localhost:${fake.address().port}`, now: () => new Date('2030-01-07T10:10:00Z') });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { for (const s of [app, fake]) { s.closeAllConnections(); s.close(); } });
  const call = async (path, body) => (await fetch(`http://localhost:${app.address().port}/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const card = { ...job, pay: 'online' };

  const paid = await call('bookings', card);
  assert.equal(paid.payUrl, 'https://pay.example');
  assert.equal(sessions.get('cs_0').form.get('line_items[0][price_data][unit_amount]'), '5000');
  assert.equal((await call(`bookings/${paid.token}`)).paid, 0);
  sessions.get('cs_0').payment_status = 'paid';
  assert.equal((await call(`bookings/${paid.token}`)).paid, 1);

  const abandoned = await call('bookings', { ...card, time: '12:00' });
  sessions.get('cs_1').status = 'expired';
  assert.equal((await call(`bookings/${abandoned.token}`)).status, 'cancelled');

  const switched = await call('bookings', { ...card, time: '14:00' });
  assert.equal((await call(`bookings/${switched.token}/cash`, {})).pay, 'cash');
  assert.equal(sessions.get('cs_2').status, 'expired');
});

test('bank details are set by the owner and shown only to a customer paying by transfer', async (t) => {
  const { call, settings } = await start(t);
  assert.equal((await call('bookings', { ...job, pay: 'bank' })).status, 400);
  await call('admin/settings', { ...settings, bankHolder: 'Sam', bankSort: '00-00-00', bankAccount: '12345678' });
  const shop = await call('shop');
  assert.equal(shop.settings.bank, true);
  assert.ok(!JSON.stringify(shop).includes('12345678'));
  const { token } = await call('bookings', { ...job, pay: 'bank' });
  const b = await call(`bookings/${token}`);
  assert.equal(b.bankDetails.account, '12345678');
  await call(`admin/jobs/${b.ref}/paid`, { paid: true });
  const after = await call(`bookings/${token}`);
  assert.equal(after.paid, 1);
  assert.equal(after.bankDetails, undefined);
  await call('admin/logout', {});
  assert.equal((await call('admin/settings', { ...settings, bankAccount: '999' })).status, 401);
});

test('owner can delete a customer’s details once the job is closed', async (t) => {
  const { call } = await start(t);
  const { token } = await call('bookings', job);
  const { ref } = await call(`bookings/${token}`);
  assert.equal((await call(`admin/jobs/${ref}/details`, {}, 'DELETE')).status, 409);
  await call(`bookings/${token}/cancel`, {});
  const gone = await call(`admin/jobs/${ref}/details`, {}, 'DELETE');
  assert.deepEqual([gone.name, gone.phone, gone.vehicle, gone.address, gone.total], ['', '', '', '', 5000]);
  assert.equal((await call(`bookings/${token}`)).status, 404);
});
