import { $, esc, money, day, addDays, length, tel, api } from './shared.js';

const main = $('#main');
const LABEL = { booked: 'Booked', on_the_way: 'On the way', washing: 'Washing', done: 'Done', cancelled: 'Cancelled', no_show: 'No-show' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let tab = 'jobs', date = '', lastJobs = '';

const fail = (e) => {
  if (e.status === 401) return login();
  const box = $('#error');
  if (box) { box.textContent = e.message; box.className = 'error'; } else main.innerHTML = `<p class="error">${esc(e.message)}</p>`;
};
const saved = (msg) => { const b = $('#error'); b.textContent = msg; b.className = 'ok'; };

function login() {
  $('#nav').hidden = true;
  main.innerHTML = `<form class="ticket" id="login"><h1>Sign in</h1>
    <label class="field">Password<input type="password" name="password" required autocomplete="current-password" autofocus></label>
    <p class="error" id="loginError" role="alert"></p><button class="primary">Sign in</button></form>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('login', { password: new FormData(e.target).get('password') }); show('jobs'); } catch (err) { $('#loginError').textContent = err.message; }
  };
}

function show(name) {
  tab = name; lastJobs = '';
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === name));
  return { jobs, prices, settings }[name]().then(() => { $('#nav').hidden = false; }).catch(fail);
}

const payment = (j) => {
  const closed = ['cancelled', 'no_show'].includes(j.status);
  if (j.paid && j.pay === 'bank') return j.status === 'cancelled' ? 'Paid by bank, send it back' : 'Paid by bank';
  if (j.paid) return j.status === 'cancelled' ? 'Paid online, refund in Stripe' : 'Paid online';
  if (closed) return '';
  if (j.pay === 'bank') return 'Bank transfer not received';
  return j.pay === 'online' ? 'Card payment not finished' : 'Cash';
};
const next = (j) => ({
  booked: j.place === 'mobile' ? ['on_the_way', 'Set off'] : ['washing', 'Start wash'],
  on_the_way: ['washing', 'Start wash'], washing: ['done', 'Mark done'],
}[j.status]);
const back = (j) => ({ on_the_way: 'booked', washing: j.place === 'mobile' ? 'on_the_way' : 'booked', done: 'washing' }[j.status]);

async function jobs() {
  const d = await api(`admin/jobs${date ? `?date=${date}` : ''}`);
  if (tab !== 'jobs') return;
  const snapshot = JSON.stringify(d);
  if (snapshot === lastJobs) return; // keep the page still while nothing changed
  lastJobs = snapshot;
  date = d.date;
  const live = d.jobs.filter((j) => !['cancelled', 'no_show'].includes(j.status));
  const sums = (list) => {
    const by = {};
    list.forEach((j) => { by[j.currency] = (by[j.currency] || 0) + j.total; });
    return Object.entries(by).map(([c, n]) => money(n, c)).join(' + ') || '0';
  };
  const later = d.upcoming.filter((u) => u.date !== d.date);
  main.innerHTML = `
    <div class="dayhead"><button id="prev" aria-label="Previous day">‹</button>
      <h1>${d.date === d.today ? 'Today, ' : ''}${esc(day(d.date, { weekday: 'short', day: 'numeric', month: 'short' }))}</h1>
      <button id="next" aria-label="Next day">›</button>
      <input type="date" id="pick" value="${d.date}" aria-label="Go to date"></div>
    <section class="share"><h2>Customer app</h2><p><a href="/" target="_blank" rel="noopener">${esc(location.origin)}</a></p>
      <div class="row">${navigator.share ? '<button class="primary" id="share">Share link</button>' : ''}<button id="copy">Copy link</button><span id="copied" class="ok" role="status"></span></div></section>
    <p class="muted">${live.length} ${live.length === 1 ? 'job' : 'jobs'}, ${esc(sums(live))} booked, ${esc(sums(live.filter((j) => j.status === 'done')))} finished</p>
    <p class="error" id="error" role="alert"></p>
    ${d.jobs.length ? d.jobs.map((j) => {
      const n = next(j), b = back(j);
      return `<article class="job ${j.status}"><div class="time"><b>${j.start}</b><small>to ${j.end}</small></div>
        <div class="what"><p><span class="tag">${LABEL[j.status]}</span> #${j.id}</p>
          <h2>${esc([j.service, ...j.addons].join(' + '))}</h2>
          ${j.name ? `<p>${esc(j.vehicle)} (${esc(j.size)})</p>
          <p>${esc(j.name)} · <a href="${esc(tel(j.phone))}">${esc(j.phone)}</a></p>` : '<p class="muted">Customer details deleted</p>'}
          ${j.place !== 'mobile' ? '<p>At the shop</p>' : j.address ? `<p><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.address)}">${esc(j.address)}</a></p>` : ''}
          ${j.notes ? `<p class="note">${esc(j.notes)}</p>` : ''}</div>
        <div class="act"><b class="price">${esc(money(j.total, j.currency))}</b>
          ${payment(j) ? `<span class="tag">${payment(j)}</span>` : ''}
          ${n ? `<button class="primary" data-id="${j.id}" data-to="${n[0]}">${n[1]}</button>` : ''}
          ${j.pay === 'bank' && (j.paid || !['cancelled', 'no_show'].includes(j.status)) ? `<button class="${j.paid ? 'quiet' : ''}" data-paid="${j.id}" data-value="${j.paid ? '' : '1'}">${j.paid ? 'Not paid after all' : 'Mark as paid'}</button>` : ''}
          ${b ? `<button class="quiet" data-id="${j.id}" data-to="${b}">Undo</button>` : ''}
          ${j.status === 'booked' ? `<button class="quiet" data-id="${j.id}" data-to="no_show" data-ask="Mark this customer as a no-show?">No-show</button><button class="quiet" data-id="${j.id}" data-to="cancelled" data-ask="Cancel this job? Call the customer to tell them.">Cancel</button>` : ''}
          ${j.name && ['done', 'cancelled', 'no_show'].includes(j.status) ? `<button class="quiet" data-forget="${j.id}">Delete customer details</button>` : ''}</div></article>`;
    }).join('') : '<p class="empty">No jobs on this day. Share your booking page to get some.</p>'}
    ${later.length ? `<h2>Coming up</h2><div class="row">${later.map((u) => `<button data-go="${u.date}">${esc(day(u.date, { weekday: 'short', day: 'numeric', month: 'short' }))}: ${u.count}</button>`).join('')}</div>` : ''}`;
  const go = (x) => { if (x) { date = x; jobs().catch(fail); } };
  // Closing the share sheet rejects too, so there is nothing to report.
  if ($('#share')) $('#share').onclick = () => navigator.share({ title: 'Book a car wash', url: location.origin }).catch(() => {});
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(location.origin); $('#copied').textContent = 'Copied'; } catch { $('#copied').textContent = 'Press and hold the link to copy it.'; }
  };
  $('#prev').onclick = () => go(addDays(d.date, -1));
  $('#next').onclick = () => go(addDays(d.date, 1));
  $('#pick').onchange = (e) => go(e.target.value);
  main.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
  main.querySelectorAll('[data-forget]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Delete this customer’s name, phone, car, address and notes? This can’t be undone.')) return;
      b.disabled = true;
      try { await api(`admin/jobs/${b.dataset.forget}/details`, {}, 'DELETE'); await jobs(); } catch (e) { b.disabled = false; fail(e); }
    };
  });
  main.querySelectorAll('[data-paid]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { await api(`admin/jobs/${b.dataset.paid}/paid`, { paid: !!b.dataset.value }); await jobs(); } catch (e) { b.disabled = false; fail(e); }
    };
  });
  main.querySelectorAll('[data-to]').forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.ask && !confirm(b.dataset.ask)) return;
      b.disabled = true;
      try { await api(`admin/jobs/${b.dataset.id}`, { status: b.dataset.to }); await jobs(); } catch (e) { b.disabled = false; fail(e); }
    };
  });
}

const cents = (v) => Math.round(Number(v) * 100);

async function prices() {
  const { services, settings: s } = await api('admin/settings');
  const row = (x) => `<form class="edit" data-id="${x.id || ''}" data-kind="${x.kind}">
    <label class="field">Name<input name="name" required maxlength="60" value="${esc(x.name)}"></label>
    <label class="field wide">Description<input name="detail" maxlength="160" value="${esc(x.detail)}"></label>
    <label class="field num">Price (${esc(s.currency)})<input name="price" type="number" min="0" step="0.01" required value="${x.price === '' ? '' : x.price / 100}"></label>
    <label class="field num">Minutes<input name="minutes" type="number" min="${x.kind === 'wash' ? 5 : 0}" step="1" required value="${x.minutes}"></label>
    <button class="${x.id ? '' : 'primary'}">${x.id ? 'Save' : 'Add'}</button>${x.id ? '<button type="button" class="quiet" data-remove>Remove</button>' : ''}</form>`;
  const blank = (kind) => ({ kind, name: '', detail: '', price: '', minutes: 30 });
  main.innerHTML = `<h1>Prices</h1><p class="error" id="error" role="alert"></p>
    ${[['wash', 'Washes', 'Add a wash'], ['addon', 'Extras', 'Add an extra']].map(([k, title, add]) => `<h2>${title}</h2>${services.filter((x) => x.kind === k).map(row).join('')}<h3>${add}</h3>${row(blank(k))}`).join('')}`;
  main.querySelectorAll('.edit').forEach((f) => {
    const { id, kind } = f.dataset;
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(f));
      try {
        await api(`admin/services${id ? `/${id}` : ''}`, { kind, name: v.name, detail: v.detail, price: cents(v.price), minutes: Number(v.minutes) });
        if (!id) await prices();
        saved(`${v.name} saved.`);
      } catch (err) { fail(err); }
    };
    const r = $('[data-remove]', f);
    if (r) r.onclick = async () => {
      if (!confirm('Remove this from your booking page?')) return;
      try { await api(`admin/services/${id}`, {}, 'DELETE'); f.remove(); saved('Removed.'); } catch (err) { fail(err); }
    };
  });
}

async function settings() {
  const { settings: s, online } = await api('admin/settings');
  const field = (label, name, value, attrs = '') => `<label class="field">${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const check = (label, name, on) => `<label class="check"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`;
  main.innerHTML = `<form id="set" class="narrow"><h1>Settings</h1>
    <fieldset><legend>Business</legend>${field('Name', 'name', s.name, 'required maxlength="80"')}
      <div class="two">${field('Phone', 'phone', s.phone, 'type="tel" maxlength="40"')}${field('Currency code', 'currency', s.currency, 'required maxlength="3"')}</div>
      ${field('Shop address', 'address', s.address, 'maxlength="200"')}
      ${field('Time zone', 'timezone', s.timezone, 'required list="zones"')}<datalist id="zones">${Intl.supportedValuesOf('timeZone').map((z) => `<option value="${z}">`).join('')}</datalist></fieldset>
    <fieldset><legend>Payment</legend><p>${online ? 'Card, Apple Pay and Google Pay are on. That money goes to the bank account set in your Stripe dashboard.'
      : 'Card, Apple Pay and Google Pay are off. To turn them on, add the variable STRIPE_SECRET_KEY to the app and redeploy.'}</p>
      <h3>Your bank details for transfers</h3><p class="muted">Customers who choose bank transfer see these after booking. Leave empty to turn bank transfer off.</p>
      ${field('Account name', 'bankHolder', s.bankHolder, 'maxlength="80" autocomplete="off"')}
      <div class="two">${field('Sort code (if your bank uses one)', 'bankSort', s.bankSort, 'maxlength="20" autocomplete="off"')}${field('Account number or IBAN', 'bankAccount', s.bankAccount, 'maxlength="40" autocomplete="off"')}</div></fieldset>
    <fieldset><legend>Where you wash</legend>${check('Customers bring the car to the shop', 'shop', s.shop)}${check('I go to the customer', 'mobile', s.mobile)}
      ${field('Travel fee', 'mobileFee', s.mobileFee / 100, 'type="number" min="0" step="0.01" required')}</fieldset>
    <fieldset><legend>Extra charge by vehicle size</legend><div class="two">${s.sizes.map((z) => field(esc(z.name), `size_${z.id}`, z.extra / 100, 'type="number" min="0" step="0.01" required')).join('')}</div></fieldset>
    <fieldset><legend>Bookings</legend><div class="two">${field('Cars at the same time', 'capacity', s.capacity, 'type="number" min="1" max="50" required')}${field('Days ahead people can book', 'daysAhead', s.daysAhead, 'type="number" min="1" max="365" required')}</div></fieldset>
    <fieldset><legend>Opening hours</legend>${s.hours.map((h, i) => `<div class="hours"><label class="check"><input type="checkbox" name="open_${i}" ${h.closed ? '' : 'checked'}> ${DAYS[i]}</label>
      <input type="time" name="from_${i}" value="${h.open}" required aria-label="${DAYS[i]} opens"><span>to</span><input type="time" name="to_${i}" value="${h.close}" required aria-label="${DAYS[i]} closes"></div>`).join('')}
      <label class="field">Days off, one per line (YYYY-MM-DD)<textarea name="closedDates" rows="3">${esc(s.closedDates.join('\n'))}</textarea></label></fieldset>
    <p class="error" id="error" role="alert"></p><button class="primary">Save settings</button></form>`;
  $('#set').onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    try {
      await api('admin/settings', {
        bankHolder: v.bankHolder, bankSort: v.bankSort, bankAccount: v.bankAccount,
        name: v.name, phone: v.phone, address: v.address, currency: v.currency, timezone: v.timezone, shop: !!v.shop, mobile: !!v.mobile,
        mobileFee: cents(v.mobileFee), capacity: Number(v.capacity), daysAhead: Number(v.daysAhead),
        sizes: s.sizes.map((z) => ({ id: z.id, extra: cents(v[`size_${z.id}`]) })),
        hours: DAYS.map((_, i) => ({ closed: !v[`open_${i}`], open: v[`from_${i}`], close: v[`to_${i}`] })),
        closedDates: v.closedDates.split(/\s+/).filter(Boolean),
      });
      saved('Settings saved.');
    } catch (err) { fail(err); }
  };
}

document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => show(b.dataset.tab); });
$('#logout').onclick = async () => { try { await api('admin/logout', {}); login(); } catch (e) { fail(e); } };
setInterval(() => { if (tab === 'jobs' && !$('#nav').hidden && !document.hidden) jobs().catch(fail); }, 15000);
show('jobs');
