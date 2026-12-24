import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SLOT_STEP = 30; // minutes between offered start times
const STATUSES = ['booked', 'on_the_way', 'washing', 'done', 'cancelled', 'no_show'];
const PAY_WINDOW = 31; // minutes to finish a card payment; Stripe's shortest is 30

const DEFAULTS = {
  name: 'My Car Wash',
  phone: '',
  address: '',
  currency: 'USD',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  capacity: 1, // cars that can be washed at the same time
  daysAhead: 30,
  shop: true,
  mobile: true,
  mobileFee: 500,
  // Where customers send bank transfers. Only the owner can change these.
  bankHolder: '',
  bankSort: '',
  bankAccount: '',
  hours: Array.from({ length: 7 }, () => ({ closed: false, open: '09:00', close: '18:00' })), // index 0 = Sunday
  closedDates: [],
  sizes: [
    { id: 'car', name: 'Car', extra: 0 },
    { id: 'suv', name: 'SUV', extra: 500 },
    { id: 'van', name: 'Van or pickup', extra: 1000 },
  ],
};
// Prices are whole minor units (cents).
const STARTER_SERVICES = [
  ['wash', 'Outside wash', 'Hand wash, wheels, windows and dry', 1500, 30],
  ['wash', 'Inside and out', 'Outside wash plus vacuum, dash and door trims', 3000, 60],
  ['wash', 'Full detail', 'Inside and out, seats shampooed, paint polished', 12000, 180],
  ['addon', 'Wax', '', 1000, 15],
  ['addon', 'Engine bay clean', '', 1500, 30],
  ['addon', 'Pet hair removal', '', 1200, 30],
];

class Bad extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const validTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const validDate = (d) => {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const x = new Date(`${d}T00:00:00Z`);
  return !isNaN(x) && x.toISOString().slice(0, 10) === d;
};
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const text = (v, label, max, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Bad(`Enter ${label}.`);
  if (s.length > max) throw new Bad(`That is too long for ${label}. The limit is ${max} characters.`);
  return s;
};
const int = (v, label, min, max) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new Bad(`Check ${label}.`);
  return v;
};

export function createApp({ dbFile, password, trustProxy = false, ipHeader = 'x-forwarded-for', now = () => new Date(),
  stripeKey = '', stripeApi = 'https://api.stripe.com' }) {
  const db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL,
      price INTEGER NOT NULL, minutes INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, date TEXT NOT NULL, start INTEGER NOT NULL,
      minutes INTEGER NOT NULL, service TEXT NOT NULL, addons TEXT NOT NULL, size TEXT NOT NULL,
      place TEXT NOT NULL, address TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL,
      vehicle TEXT NOT NULL, notes TEXT NOT NULL, total INTEGER NOT NULL, currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'booked', created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bookings_date ON bookings (date);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `);
  // Added after the first release, so databases that already hold bookings get them here.
  const columns = db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
  for (const [name, type] of [['pay', "TEXT NOT NULL DEFAULT 'cash'"], ['paid', 'INTEGER NOT NULL DEFAULT 0'],
    ['session', "TEXT NOT NULL DEFAULT ''"], ['pay_url', "TEXT NOT NULL DEFAULT ''"]]) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE bookings ADD COLUMN ${name} ${type}`);
  }
  if (!db.prepare('SELECT 1 FROM settings').get()) {
    db.prepare('INSERT INTO settings VALUES (1, ?)').run(JSON.stringify(DEFAULTS));
    const add = db.prepare('INSERT INTO services (kind, name, detail, price, minutes) VALUES (?,?,?,?,?)');
    STARTER_SERVICES.forEach((s) => add.run(...s));
  }

  const settings = () => ({ ...DEFAULTS, ...JSON.parse(db.prepare('SELECT json FROM settings').get().json) });
  const services = () => db.prepare('SELECT id, kind, name, detail, price, minutes FROM services WHERE active = 1 ORDER BY kind DESC, id').all();
  const localNow = (s) => {
    const [date, time] = now().toLocaleString('sv-SE', { timeZone: s.timezone }).split(' ');
    return { date, minute: toMin(time.slice(0, 5)) };
  };

  function quote(s, q) {
    const all = services();
    const service = all.find((x) => x.kind === 'wash' && x.id === Number(q.serviceId));
    if (!service) throw new Bad('Choose a wash.');
    const size = s.sizes.find((x) => x.id === q.size);
    if (!size) throw new Bad('Choose your vehicle size.');
    if (!Array.isArray(q.addonIds)) throw new Bad('Check the extras.');
    const addons = [...new Set(q.addonIds.map(Number))].map((id) => {
      const a = all.find((x) => x.kind === 'addon' && x.id === id);
      if (!a) throw new Bad('One of those extras is no longer offered. Reload the page.');
      return a;
    });
    if (!['shop', 'mobile'].includes(q.place) || !s[q.place]) throw new Bad('Choose where to wash the car.');
    const items = [service, ...addons];
    return {
      service, size, addons,
      minutes: items.reduce((n, x) => n + x.minutes, 0),
      total: items.reduce((n, x) => n + x.price, 0) + size.extra + (q.place === 'mobile' ? s.mobileFee : 0),
    };
  }

  function slots(s, date, minutes) {
    if (!validDate(date)) throw new Bad('Choose a date.');
    const today = localNow(s);
    if (date < today.date || date > addDays(today.date, s.daysAhead) || s.closedDates.includes(date)) return [];
    const h = s.hours[new Date(`${date}T00:00:00Z`).getUTCDay()];
    if (h.closed) return [];
    const taken = db.prepare(`SELECT start, start + minutes AS end FROM bookings WHERE date = ? AND status NOT IN ('cancelled','no_show')`).all(date);
    const out = [];
    for (let t = toMin(h.open); t + minutes <= toMin(h.close); t += SLOT_STEP) {
      if (date === today.date && t <= today.minute) continue;
      // The busiest moment in a window is always at its start or at the start of a job inside it.
      const points = [t, ...taken.filter((b) => b.start > t && b.start < t + minutes).map((b) => b.start)];
      const busy = Math.max(...points.map((p) => taken.filter((b) => b.start <= p && b.end > p).length));
      if (busy < s.capacity) out.push(toTime(t));
    }
    return out;
  }

  // Card payments go through Stripe's hosted checkout page; card details never reach this server.
  async function stripe(path, form) {
    const r = await fetch(`${stripeApi}/v1/checkout/sessions${path}`, {
      method: form ? 'POST' : 'GET', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${stripeKey}` }, body: form && new URLSearchParams(form),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(`Stripe: ${data.error?.message || r.status}`);
    return data;
  }
  // Stripe counts in the currency's own smallest unit; prices here are always hundredths.
  const stripeAmount = (total, currency) =>
    Math.round(total / 100 * 10 ** new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits);
  const getBooking = (id) => db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);

  // Brings one unpaid card booking up to date with what Stripe knows.
  function apply(b, session) {
    if (session.payment_status === 'paid') {
      db.prepare(`UPDATE bookings SET paid = 1, pay_url = '' WHERE id = ?`).run(b.id);
    } else if (session.status === 'expired') {
      // Never paid: give the time back. A job the washer already started is collected in cash instead.
      db.prepare(`UPDATE bookings SET session = '', pay_url = '',
        pay = CASE WHEN status IN ('on_the_way','washing','done') THEN 'cash' ELSE pay END,
        status = CASE WHEN status = 'booked' THEN 'cancelled' ELSE status END WHERE id = ?`).run(b.id);
    }
  }
  // Asking Stripe, rather than waiting for a webhook, means the secret key is the only setting needed.
  const checked = new Map();
  async function refresh(only) {
    if (!stripeKey) return;
    const open = db.prepare(`SELECT id, session FROM bookings WHERE pay = 'online' AND paid = 0 AND session != ''`).all()
      .filter((b) => (only ? b.id === only : Date.now() - (checked.get(b.id) || 0) > 15000));
    await Promise.all(open.map(async (b) => {
      checked.set(b.id, Date.now());
      try { apply(b, await stripe(`/${encodeURIComponent(b.session)}`)); } catch (e) { console.error(e.message); }
    }));
  }
  // Closes the payment page, so nobody can pay for a booking that no longer wants a card payment.
  async function closePayment(b) {
    if (!stripeKey || b.pay !== 'online' || b.paid || !b.session) return;
    try {
      await stripe(`/${encodeURIComponent(b.session)}/expire`, {});
      db.prepare(`UPDATE bookings SET session = '', pay_url = '' WHERE id = ?`).run(b.id);
    } catch (e) {
      console.error(e.message);
      await refresh(b.id); // it may have just been paid
    }
  }

  const shape = ({ session, ...b }) => ({ ...b, start: toTime(b.start), end: toTime(b.start + b.minutes), addons: JSON.parse(b.addons) });
  const forCustomer = ({ id, created, ...b }) => {
    const { bankHolder: holder, bankSort: sort, bankAccount: account } = settings();
    const transfer = b.pay === 'bank' && !b.paid && !['cancelled', 'no_show'].includes(b.status) && account;
    return { ...b, ref: id, ...(transfer && { bankDetails: { holder, sort, account } }) };
  };

  // Attempts per address inside a sliding window.
  const hits = new Map();
  function limit(key, max, windowMs) {
    const t = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.at(-1) < t - 36e5) hits.delete(k);
    const recent = (hits.get(key) || []).filter((x) => x > t - windowMs);
    if (recent.length >= max) throw new Bad('Too many attempts. Wait a while and try again.', 429);
    recent.push(t);
    hits.set(key, recent);
  }
  const sha = (v) => crypto.createHash('sha256').update(v).digest();
  const cookie = (req) => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const signedIn = (req) => {
    const c = cookie(req);
    return !!c && !!db.prepare('SELECT 1 FROM sessions WHERE hash = ? AND expires > ?').get(sha(c).toString('hex'), Date.now());
  };

  function cleanSettings(b) {
    const s = { ...settings() };
    s.name = text(b.name, 'a business name', 80);
    s.phone = text(b.phone, 'the phone number', 40, false);
    s.address = text(b.address, 'the address', 200, false);
    try { new Intl.NumberFormat('en', { style: 'currency', currency: b.currency }); } catch { throw new Bad('Use a three-letter currency code, such as USD.'); }
    s.currency = b.currency.toUpperCase();
    try { new Intl.DateTimeFormat('en', { timeZone: text(b.timezone, 'a time zone', 60) }); } catch { throw new Bad('Choose a time zone from the list.'); }
    s.timezone = b.timezone.trim();
    s.bankHolder = text(b.bankHolder, 'the account name', 80, false);
    s.bankSort = text(b.bankSort, 'the sort code', 20, false);
    s.bankAccount = text(b.bankAccount, 'the account number', 40, false);
    if (!s.bankHolder !== !s.bankAccount || (s.bankSort && !s.bankAccount)) throw new Bad('For bank transfer, enter both the account name and the account number.');
    s.capacity = int(b.capacity, 'cars at the same time', 1, 50);
    s.daysAhead = int(b.daysAhead, 'how far ahead people can book', 1, 365);
    s.shop = !!b.shop;
    s.mobile = !!b.mobile;
    if (!s.shop && !s.mobile) throw new Bad('Offer at least one place: your shop or the customer’s address.');
    s.mobileFee = int(b.mobileFee, 'the travel fee', 0, 1e9);
    if (!Array.isArray(b.hours) || b.hours.length !== 7) throw new Bad('Check the opening hours.');
    s.hours = b.hours.map((h) => {
      if (!h || !validTime(h.open) || !validTime(h.close) || (!h.closed && h.open >= h.close)) throw new Bad('Closing time must be later than opening time.');
      return { closed: !!h.closed, open: h.open, close: h.close };
    });
    if (!Array.isArray(b.closedDates) || b.closedDates.length > 400 || !b.closedDates.every(validDate)) throw new Bad('Write days off as YYYY-MM-DD.');
    s.closedDates = [...new Set(b.closedDates)].sort();
    if (!Array.isArray(b.sizes)) throw new Bad('Check the vehicle sizes.');
    s.sizes = s.sizes.map((z) => ({ ...z, extra: int(b.sizes.find((x) => x?.id === z.id)?.extra, `the extra charge for ${z.name}`, 0, 1e9) }));
    return s;
  }
  function cleanService(b) {
    if (!['wash', 'addon'].includes(b.kind)) throw new Bad('Choose wash or extra.');
    return [b.kind, text(b.name, 'a name', 60), text(b.detail, 'the description', 160, false),
      int(b.price, 'the price', 0, 1e9), int(b.minutes, 'the minutes', b.kind === 'wash' ? 5 : 0, 720)];
  }

  const publicSettings = (s) => {
    // The account itself is only shown to someone who has booked and chosen to pay that way.
    const { capacity, closedDates, bankHolder, bankSort, bankAccount, ...rest } = s;
    return { ...rest, online: !!stripeKey, bank: !!bankAccount, today: localNow(s).date };
  };

  async function api(req, res, url) {
    const p = url.pathname;
    const key = `${req.method} ${p}`;
    const ip = (trustProxy && req.headers[ipHeader]?.split(',').at(-1).trim()) || req.socket.remoteAddress;
    let body = {};
    if (req.method !== 'GET') {
      // Requiring JSON makes browsers preflight cross-site calls, which this server never allows.
      if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new Bad('Send JSON.', 415);
      const chunks = [];
      let size = 0;
      for await (const c of req) { if ((size += c.length) > 65536) throw new Bad('Request is too large.', 413); chunks.push(c); }
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new Bad('Invalid JSON.'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Bad('Invalid JSON.');
    }

    if (key === 'GET /api/shop') { const s = settings(); return { settings: publicSettings(s), services: services() }; }
    if (key === 'POST /api/slots') { await refresh(); const s = settings(); return { slots: slots(s, body.date, quote(s, body).minutes) }; }
    if (key === 'POST /api/bookings') {
      await refresh();
      const s = settings();
      const q = quote(s, body);
      const name = text(body.name, 'your name', 80);
      const phone = text(body.phone, 'your phone number', 30);
      if (phone.replace(/\D/g, '').length < 6) throw new Bad('Check your phone number.');
      const vehicle = text(body.vehicle, 'your car and plate', 80);
      const address = body.place === 'mobile' ? text(body.address, 'the address where the car is', 200) : '';
      const notes = text(body.notes, 'notes', 500, false);
      const pay = body.pay ?? 'cash';
      const offered = { cash: true, online: stripeKey && q.total > 0, bank: s.bankAccount && q.total > 0 };
      if (!Object.hasOwn(offered, pay) || !offered[pay]) throw new Bad('Choose how to pay.');
      // No await between this check and the insert, so two people cannot take the same slot.
      if (!slots(s, body.date, q.minutes).includes(body.time)) throw new Bad('That time has just been taken. Choose another one.', 409);
      limit(`book:${ip}`, 10, 36e5);
      const token = crypto.randomBytes(16).toString('base64url');
      const { lastInsertRowid: id } = db.prepare(`INSERT INTO bookings (token, date, start, minutes, service, addons, size, place, address, name, phone, vehicle, notes, total, currency, created, pay)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(token, body.date, toMin(body.time), q.minutes, q.service.name,
        JSON.stringify(q.addons.map((a) => a.name)), q.size.name, body.place, address, name, phone, vehicle, notes, q.total, s.currency, now().toISOString(), pay);
      if (pay !== 'online') return { token };
      const back = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}/#${token}`;
      try {
        const session = await stripe('', {
          mode: 'payment', 'payment_method_types[0]': 'card', success_url: back, cancel_url: back,
          expires_at: Math.floor(Date.now() / 1000) + PAY_WINDOW * 60, client_reference_id: String(id),
          'line_items[0][quantity]': 1,
          'line_items[0][price_data][currency]': s.currency.toLowerCase(),
          'line_items[0][price_data][unit_amount]': stripeAmount(q.total, s.currency),
          'line_items[0][price_data][product_data][name]': `${s.name}: ${[q.service.name, ...q.addons.map((a) => a.name)].join(', ')}`,
        });
        db.prepare('UPDATE bookings SET session = ?, pay_url = ? WHERE id = ?').run(session.id, session.url, id);
        return { token, payUrl: session.url };
      } catch (e) {
        console.error(e.message);
        db.prepare('DELETE FROM bookings WHERE id = ?').run(id);
        throw new Bad('Card payment is not working right now. Choose cash, or try again in a moment.', 502);
      }
    }
    let m = /^\/api\/bookings\/([\w-]{22})(\/cancel|\/cash)?$/.exec(p);
    if (m) {
      let b = db.prepare('SELECT * FROM bookings WHERE token = ?').get(m[1]);
      if (!b) throw new Bad('We can’t find that booking.', 404);
      await refresh(b.id);
      b = getBooking(b.id);
      if (req.method === 'GET' && !m[2]) return forCustomer(shape(b));
      if (req.method === 'POST' && m[2] === '/cancel') {
        if (b.status !== 'booked') throw new Bad('This booking can’t be cancelled online any more. Call us instead.', 409);
        db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`).run(b.id);
        await closePayment({ ...b, status: 'cancelled' });
        return forCustomer(shape(getBooking(b.id)));
      }
      if (req.method === 'POST' && m[2] === '/cash') {
        if (b.status === 'cancelled' || b.pay !== 'online' || b.paid) throw new Bad('This booking can’t be changed to cash.', 409);
        await closePayment(b);
        b = getBooking(b.id);
        if (!b.paid) {
          if (b.session) throw new Bad('We couldn’t reach the payment company. Try again in a moment.', 502);
          db.prepare(`UPDATE bookings SET pay = 'cash' WHERE id = ?`).run(b.id);
        }
        return forCustomer(shape(getBooking(b.id)));
      }
    }

    if (key === 'POST /api/login') {
      limit(`login:${ip}`, 10, 9e5);
      if (!crypto.timingSafeEqual(sha(String(body.password ?? '')), sha(password))) throw new Bad('Wrong password.', 401);
      hits.delete(`login:${ip}`);
      const sid = crypto.randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
      db.prepare('INSERT INTO sessions VALUES (?, ?)').run(sha(sid).toString('hex'), Date.now() + 30 * 864e5);
      const secure = trustProxy && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `sid=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`);
      return { ok: true };
    }
    if (p.startsWith('/api/admin/')) {
      if (!signedIn(req)) throw new Bad('Sign in first.', 401);
      if (key === 'POST /api/admin/logout') {
        db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha(cookie(req)).toString('hex'));
        res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
        return { ok: true };
      }
      if (key === 'GET /api/admin/jobs') {
        const today = localNow(settings()).date;
        const date = url.searchParams.get('date') || today;
        if (!validDate(date)) throw new Bad('Choose a date.');
        await refresh();
        return {
          date, today,
          jobs: db.prepare('SELECT * FROM bookings WHERE date = ? ORDER BY start, id').all(date).map(shape),
          upcoming: db.prepare(`SELECT date, COUNT(*) AS count FROM bookings WHERE date >= ? AND status NOT IN ('cancelled','no_show') GROUP BY date ORDER BY date LIMIT 60`).all(today),
        };
      }
      if ((m = /^\/api\/admin\/jobs\/(\d+)$/.exec(p)) && req.method === 'POST') {
        const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(Number(m[1]));
        if (!b) throw new Bad('Job not found.', 404);
        if (!STATUSES.includes(body.status)) throw new Bad('Unknown status.');
        // The slot may already belong to someone else.
        if (['cancelled', 'no_show'].includes(b.status)) throw new Bad('This job is closed. Make a new booking instead.', 409);
        db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(body.status, b.id);
        if (['cancelled', 'no_show'].includes(body.status)) await closePayment(b);
        return shape(getBooking(b.id));
      }
      // For a customer who asks to be forgotten. The job stays, so the day's totals still add up.
      if ((m = /^\/api\/admin\/jobs\/(\d+)\/details$/.exec(p)) && req.method === 'DELETE') {
        const b = getBooking(Number(m[1]));
        if (!b) throw new Bad('Job not found.', 404);
        if (!['done', 'cancelled', 'no_show'].includes(b.status)) throw new Bad('Finish or cancel this job first.', 409);
        await closePayment(b);
        // A new token stops the customer's old link from opening it.
        db.prepare(`UPDATE bookings SET name = '', phone = '', vehicle = '', notes = '', address = '', token = ? WHERE id = ?`)
          .run(crypto.randomBytes(16).toString('base64url'), b.id);
        return shape(getBooking(b.id));
      }
      // The owner confirms a bank transfer after seeing it arrive.
      if ((m = /^\/api\/admin\/jobs\/(\d+)\/paid$/.exec(p)) && req.method === 'POST') {
        const b = getBooking(Number(m[1]));
        if (!b) throw new Bad('Job not found.', 404);
        if (b.pay !== 'bank') throw new Bad('Only bank transfers are marked by hand.', 409);
        db.prepare('UPDATE bookings SET paid = ? WHERE id = ?').run(body.paid ? 1 : 0, b.id);
        return shape(getBooking(b.id));
      }
      if (key === 'GET /api/admin/settings') return { settings: settings(), services: services(), online: !!stripeKey };
      if (key === 'POST /api/admin/settings') {
        const s = cleanSettings(body);
        db.prepare('UPDATE settings SET json = ? WHERE id = 1').run(JSON.stringify(s));
        return { settings: s };
      }
      if (key === 'POST /api/admin/services') {
        db.prepare('INSERT INTO services (kind, name, detail, price, minutes) VALUES (?,?,?,?,?)').run(...cleanService(body));
        return { services: services() };
      }
      if ((m = /^\/api\/admin\/services\/(\d+)$/.exec(p))) {
        if (req.method === 'POST') db.prepare('UPDATE services SET kind=?, name=?, detail=?, price=?, minutes=? WHERE id=?').run(...cleanService(body), Number(m[1]));
        else if (req.method === 'DELETE') db.prepare('UPDATE services SET active = 0 WHERE id = ?').run(Number(m[1]));
        else throw new Bad('Not found.', 404);
        return { services: services() };
      }
    }
    throw new Bad('Not found.', 404);
  }

  const PAGES = { '/': 'index.html', '/admin': 'admin.html', '/style.css': 'style.css', '/shared.js': 'shared.js', '/book.js': 'book.js', '/admin.js': 'admin.js',
    '/icon-180.png': 'icon-180.png', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png' };
  const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' };
  // Built per request so the installed app carries the business name from Settings.
  const manifest = (admin) => {
    const { name } = settings();
    return {
      id: admin ? '/admin' : '/', start_url: admin ? '/admin' : '/', scope: '/', display: 'standalone',
      name: admin ? `${name} washer` : name, short_name: admin ? 'Washer' : name,
      background_color: '#edf3f1', theme_color: '#0d3b3a',
      icons: [192, 512].flatMap((n) => ['any', 'maskable'].map((purpose) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose }))),
    };
  };

  // Both app stores ask for a public privacy policy. It takes the business details from Settings.
  const privacy = () => {
    const s = settings();
    const h = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const contact = [s.phone && `phone ${h(s.phone)}`, s.address && `write to ${h(s.address)}`].filter(Boolean).join(' or ') || 'contact us';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy</title><link rel="stylesheet" href="/style.css"></head><body>
<header class="bar"><a class="brand" href="/">${h(s.name)}</a></header><main class="narrow"><h1>Privacy policy</h1>
<h2>What we collect</h2><p>When you book, we collect your name, phone number, car and plate, any notes you write and, if we come to you, the address where the car is.</p>
<h2>Why</h2><p>To carry out your booking and to contact you about it. We do not sell your details or use them for advertising.</p>
<h2>Who can see it</h2><p>${h(s.name)}, and the company that hosts this app for us. Anyone you give your booking link to can see that booking.</p>
${stripeKey ? '<h2>Card payments</h2><p>If you pay online, you pay by card, Apple Pay or Google Pay on a page run by Stripe, which processes the payment. We never see or keep your card number.</p>\n' : ''}${s.bankAccount ? '<h2>Bank transfers</h2><p>If you pay by bank transfer, your bank shows us the name on your account and the reference you use.</p>\n' : ''}<h2>Cookies</h2><p>Customers get no cookies. A sign-in cookie is used only on the staff page.</p>
<p>Your phone or browser also remembers the links to your recent bookings, so you can find them again.</p>
<h2>How long we keep it</h2><p>Bookings are kept until we delete them.</p>
<h2>Your choices</h2><p>To see, correct or delete your details, ${contact}.</p></main></body></html>`;
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/api/')) {
        const out = await api(req, res, url);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(out));
      }
      if (['/app.webmanifest', '/washer.webmanifest'].includes(url.pathname)) {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' });
        return res.end(JSON.stringify(manifest(url.pathname === '/washer.webmanifest')));
      }
      if (url.pathname === '/privacy') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(privacy());
      }
      const file = Object.hasOwn(PAGES, url.pathname) && PAGES[url.pathname];
      if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Page not found'); }
      res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? TYPES['.png'] : `${TYPES[path.extname(file)]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(path.join(ROOT, 'public', file)));
    } catch (e) {
      if (!(e instanceof Bad)) console.error(e);
      if (res.headersSent) return res.end();
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e instanceof Bad ? e.message : 'Something went wrong on our side. Try again.' }));
    }
  });
  // Releases unpaid times even while nobody has the app open.
  const timer = setInterval(refresh, 60000);
  timer.unref();
  server.on('close', () => { clearInterval(timer); db.close(); });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.env.DATA_DIR || path.join(ROOT, 'data');
  fs.mkdirSync(dir, { recursive: true });
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    console.log(`ADMIN_PASSWORD is not set. Password for this run only: ${password}`);
  }
  const port = Number(process.env.PORT) || 3000;
  // Railway documents X-Real-IP as the visitor's address; it does not document X-Forwarded-For.
  const ipHeader = process.env.RAILWAY_ENVIRONMENT_NAME ? 'x-real-ip' : 'x-forwarded-for';
  const stripeKey = process.env.STRIPE_SECRET_KEY || '';
  if (!stripeKey) console.log('STRIPE_SECRET_KEY is not set. Card payment is off; customers can only choose cash.');
  createApp({ dbFile: path.join(dir, 'carwash.db'), password, stripeKey, trustProxy: process.env.TRUST_PROXY === '1', ipHeader })
    .listen(port, () => console.log(`Booking page: http://localhost:${port}   Washer page: http://localhost:${port}/admin`));
}
