import { $, esc, money, day, addDays, length, tel, api } from './shared.js';

const main = $('#main');
let shop, services, state, slotRequest = 0;
const cash = (n) => money(n, shop.currency);

const STEPS = { booked: 'Booked', on_the_way: 'On the way', washing: 'Washing', done: 'Done' };

const radio = (name, value, checked, title, detail, price) => `
  <label class="pick"><input type="radio" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}>
    <span class="pick-text"><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}</span>
    ${price ? `<span class="price">${esc(price)}</span>` : ''}</label>`;

// This phone's recent bookings, so a customer who closes the page can find theirs again.
const saved = () => { try { return JSON.parse(localStorage.getItem('bookings')) || []; } catch { return []; } };
function remember({ token, date, time }) {
  try { localStorage.setItem('bookings', JSON.stringify([{ token, date, time }, ...saved().filter((b) => b.token !== token)].slice(0, 5))); } catch { /* private browsing */ }
}

function bookingPage() {
  const washes = services.filter((s) => s.kind === 'wash');
  const addons = services.filter((s) => s.kind === 'addon');
  if (!washes.length) { main.innerHTML = '<h1>Online booking is closed</h1><p>Please check back later.</p>'; return; }
  state = { pay: shop.online ? 'online' : 'cash', serviceId: washes[0].id, size: shop.sizes[0].id, addonIds: [], place: shop.shop ? 'shop' : 'mobile', date: shop.today, time: '' };
  const both = shop.shop && shop.mobile;
  const mine = saved().filter((b) => b.date >= shop.today).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  main.innerHTML = `
  <h1>Book a car wash</h1>
  ${mine.length ? `<section class="share"><h2>Your bookings</h2><div class="row">${mine.map((b) => `<a class="button" href="#${esc(b.token)}">${esc(day(b.date, { weekday: 'short', day: 'numeric', month: 'short' }))}, ${esc(b.time)}</a>`).join('')}</div></section>` : ''}
  <form id="form" class="layout">
    <div class="steps">
      <fieldset><legend>Wash</legend>
        ${washes.map((s, i) => radio('serviceId', s.id, !i, s.name, [s.detail, length(s.minutes)].filter(Boolean).join(' · '), cash(s.price))).join('')}
      </fieldset>
      <fieldset><legend>Vehicle size</legend><div class="row">
        ${shop.sizes.map((z, i) => radio('size', z.id, !i, z.name, '', z.extra ? `+${cash(z.extra)}` : '')).join('')}</div>
      </fieldset>
      ${addons.length ? `<fieldset><legend>Extras</legend><div class="row">
        ${addons.map((a) => radio('addonIds', a.id, false, a.name, a.detail, `+${cash(a.price)}`).replace('type="radio"', 'type="checkbox"')).join('')}</div></fieldset>` : ''}
      <fieldset><legend>Where</legend>
        <div class="row" ${both ? '' : 'hidden'}>
          ${shop.shop ? radio('place', 'shop', state.place === 'shop', 'I’ll bring it to you', shop.address, '') : ''}
          ${shop.mobile ? radio('place', 'mobile', state.place === 'mobile', 'Come to me', '', shop.mobileFee ? `+${cash(shop.mobileFee)}` : '') : ''}
        </div>
        ${both ? '' : `<p>${shop.shop ? `At our shop${shop.address ? `, ${esc(shop.address)}` : ''}` : 'We come to you'}</p>`}
        <label class="field" id="addressField">Address where the car is<input name="address" maxlength="200" autocomplete="street-address"></label>
      </fieldset>
      <fieldset><legend>Date and time</legend>
        <div class="dates" id="dates"></div>
        <div id="slots" class="slots" aria-live="polite"></div>
      </fieldset>
      ${shop.online || shop.bank ? `<fieldset><legend>Payment</legend><div class="row">
        ${shop.online ? radio('pay', 'online', true, 'Pay online', 'Apple Pay, Google Pay or card', '') : ''}
        ${shop.bank ? radio('pay', 'bank', false, 'Bank transfer', 'Details shown after booking', '') : ''}
        ${radio('pay', 'cash', !shop.online, 'Cash', 'When the job is done', '')}</div>
      </fieldset>` : ''}
      <fieldset><legend>Your details</legend>
        <div class="two">
          <label class="field">Name<input name="name" required maxlength="80" autocomplete="name"></label>
          <label class="field">Phone<input name="phone" type="tel" required maxlength="30" autocomplete="tel"></label>
        </div>
        <label class="field">Car and plate<input name="vehicle" required maxlength="80" placeholder="White Corolla, ABC 1234"></label>
        <label class="field">Notes (optional)<textarea name="notes" rows="2" maxlength="500"></textarea></label>
      </fieldset>
    </div>
    <aside class="slip"><div id="slip"></div>
      <p class="error" id="error" role="alert"></p>
      <button class="primary" id="submit">Book wash</button>
      <small class="muted" id="payNote"></small>
    </aside>
  </form>`;

  $('#dates').innerHTML = Array.from({ length: shop.daysAhead + 1 }, (_, i) => addDays(shop.today, i)).map((d, i) => {
    const closed = shop.hours[new Date(`${d}T00:00:00Z`).getUTCDay()].closed;
    return `<label class="date"><input type="radio" name="date" value="${d}" ${i ? '' : 'checked'} ${closed ? 'disabled' : ''}>
      <span><small>${i ? day(d, { weekday: 'short' }) : 'Today'}</small><b>${day(d, { day: 'numeric' })}</b><small>${day(d, { month: 'short' })}</small></span></label>`;
  }).join('');

  const form = $('#form');
  form.addEventListener('change', (e) => {
    const { name, value } = e.target;
    if (name === 'addonIds') state.addonIds = [...form.querySelectorAll('[name=addonIds]:checked')].map((x) => Number(x.value));
    else if (name === 'serviceId') state.serviceId = Number(value);
    else if (['size', 'place', 'date', 'time', 'pay'].includes(name)) state[name] = value;
    else return;
    if (['serviceId', 'addonIds', 'date'].includes(name)) loadSlots();
    refresh();
  });
  form.addEventListener('submit', submit);
  refresh();
  openOnFreeDay();
}

// Late in the day, or on a day off, start the customer on the next day that has times.
async function openOnFreeDay() {
  const form = $('#form');
  const start = state.date;
  for (const input of [...form.querySelectorAll('[name=date]:not(:disabled)')].slice(0, 14)) {
    const date = input.value;
    let slots;
    try { ({ slots } = await api('slots', { ...state, date })); } catch { break; }
    if (state.date !== start || !form.isConnected) return; // the customer has chosen already
    if (!slots.length) continue;
    input.checked = true;
    state.date = date;
    refresh();
    break;
  }
  loadSlots();
}

function refresh() {
  const pick = (id) => services.find((s) => s.id === id);
  const size = shop.sizes.find((z) => z.id === state.size);
  const items = [pick(state.serviceId), ...state.addonIds.map(pick)];
  const lines = items.map((x) => [x.name, x.price]);
  if (size.extra) lines.push([size.name, size.extra]);
  if (state.place === 'mobile' && shop.mobileFee) lines.push(['Travel', shop.mobileFee]);
  const mobile = state.place === 'mobile';
  $('#addressField').hidden = !mobile;
  $('[name=address]').required = mobile;
  $('#slip').innerHTML = `
    <h2>Your wash</h2>
    <p class="when">${esc(day(state.date))}${state.time ? `, ${state.time}` : ''}</p>
    <dl>${lines.map(([n, p]) => `<div><dt>${esc(n)}</dt><dd>${esc(cash(p))}</dd></div>`).join('')}
      <div class="sum"><dt>Total</dt><dd>${esc(cash(lines.reduce((n, l) => n + l[1], 0)))}</dd></div></dl>
    <p class="muted">Takes about ${length(items.reduce((n, x) => n + x.minutes, 0))}</p>`;
  const online = state.pay === 'online';
  $('#submit').textContent = online ? 'Book and pay' : 'Book wash';
  $('#payNote').textContent = online ? 'Next you’ll pay on Stripe’s secure page.'
    : state.pay === 'bank' ? 'You’ll get our bank details after booking.' : 'Pay the washer in cash when the job is done.';
}

async function loadSlots() {
  const mine = ++slotRequest;
  const box = $('#slots');
  try {
    const { slots } = await api('slots', state);
    if (mine !== slotRequest) return; // a newer choice replaced this one
    if (!slots.includes(state.time)) state.time = '';
    box.innerHTML = slots.length
      ? slots.map((t) => `<label class="slot"><input type="radio" name="time" value="${t}" ${t === state.time ? 'checked' : ''}><span>${t}</span></label>`).join('')
      : '<p class="muted">No free times on this day. Choose another date.</p>';
    refresh();
  } catch (e) {
    if (mine === slotRequest) box.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

async function submit(e) {
  e.preventDefault();
  const error = $('#error'), button = $('#submit');
  error.textContent = '';
  if (!state.time) { error.textContent = 'Choose a time first.'; $('#slots').scrollIntoView({ block: 'center' }); return; }
  button.disabled = true;
  const f = new FormData(e.target);
  try {
    const { token, payUrl } = await api('bookings', { ...state, ...Object.fromEntries(['name', 'phone', 'vehicle', 'address', 'notes'].map((k) => [k, f.get(k)])) });
    remember({ token, date: state.date, time: state.time });
    location.hash = token;
    if (payUrl) location.assign(payUrl);
  } catch (err) {
    error.textContent = err.message;
    if (err.status === 409) loadSlots();
    button.disabled = false;
  }
}

async function bookingStatus(token, quiet) {
  let b;
  try { b = await api(`bookings/${encodeURIComponent(token)}`); } catch (e) {
    if (!quiet) main.innerHTML = `<h1>Booking not found</h1><p>${esc(e.message)}</p><p><a class="button" href="/">Book a wash</a></p>`;
    return;
  }
  if (location.hash.slice(1) !== token) return;
  remember({ token, date: b.date, time: b.start });
  const steps = Object.keys(STEPS).filter((s) => s !== 'on_the_way' || b.place === 'mobile');
  const at = steps.indexOf(b.status);
  const closed = { cancelled: 'Booking cancelled', no_show: 'Marked as missed' }[b.status];
  const title = closed || { booked: 'You’re booked', on_the_way: 'Your washer is on the way', washing: 'Your car is being washed', done: 'Your car is ready' }[b.status];
  const unpaid = b.pay === 'online' && !b.paid;
  const due = unpaid && !closed;
  const paidBy = b.pay === 'bank' ? 'Paid by bank transfer' : 'Paid online';
  const payment = b.paid ? (closed ? `${paidBy}. Call us about a refund.` : paidBy)
    : unpaid ? (closed ? 'Nothing was taken' : 'Card payment not finished') : closed ? '' : b.pay === 'bank' ? 'Bank transfer' : 'Cash when the job is done';
  const bank = b.bankDetails;
  main.innerHTML = `
    <div class="ticket"><h1>${title}</h1>
      ${closed ? '' : `<ol class="track">${steps.map((s, i) => `<li class="${i <= at ? 'on' : ''}" ${i === at ? 'aria-current="step"' : ''}>${STEPS[s]}</li>`).join('')}</ol>`}
      <div class="slip"><p class="when">${esc(day(b.date))}, ${b.start}</p>
        <dl><div><dt>Booking</dt><dd>#${b.ref}</dd></div>
        <div><dt>Wash</dt><dd>${esc([b.service, ...b.addons].join(', '))}</dd></div>
        <div><dt>Car</dt><dd>${esc(b.vehicle)} (${esc(b.size)})</dd></div>
        <div><dt>Where</dt><dd>${esc(b.place === 'mobile' ? b.address : shop.address || 'At our shop')}</dd></div>
        ${payment ? `<div><dt>Payment</dt><dd>${payment}</dd></div>` : ''}
        <div class="sum"><dt>Total</dt><dd>${esc(money(b.total, b.currency))}</dd></div></dl></div>
      ${bank ? `<div class="slip"><h2>Send your payment to</h2><dl>
        <div><dt>Account name</dt><dd>${esc(bank.holder)}</dd></div>
        ${bank.sort ? `<div><dt>Sort code</dt><dd>${esc(bank.sort)}</dd></div>` : ''}
        <div><dt>Account number</dt><dd>${esc(bank.account)}</dd></div>
        <div><dt>Reference</dt><dd>Wash ${b.ref}</dd></div>
        <div><dt>Amount</dt><dd>${esc(money(b.total, b.currency))}</dd></div></dl></div>` : ''}
      ${due ? `<p>Pay within 30 minutes of booking to keep this time.</p>
        <div class="actions">${b.pay_url ? `<a class="button primary" href="${esc(b.pay_url)}">Pay now</a>` : ''}<button id="cash">Pay cash instead</button></div>` : ''}
      ${closed ? '' : '<p class="muted">Save this page’s link to check on your wash.</p>'}
      <p class="error" id="error" role="alert"></p>
      <div class="actions"><button id="copy">Copy link</button>
        ${b.status === 'booked' ? '<button id="cancel" class="quiet">Cancel booking</button>' : ''}
        <a class="button" href="/">Book another wash</a></div></div>`;
  $('#copy').onclick = async (e) => {
    try { await navigator.clipboard.writeText(location.href); e.target.textContent = 'Link copied'; } catch { $('#error').textContent = 'Copy the link from your browser’s address bar.'; }
  };
  if ($('#cash')) $('#cash').onclick = async () => {
    try { await api(`bookings/${token}/cash`, {}); bookingStatus(token); } catch (e) { $('#error').textContent = e.message; }
  };
  if ($('#cancel')) $('#cancel').onclick = async () => {
    if (!confirm('Cancel this booking?')) return;
    try { await api(`bookings/${token}/cancel`, {}); bookingStatus(token); } catch (e) { $('#error').textContent = e.message; }
  };
}

const route = () => { const t = location.hash.slice(1); scrollTo(0, 0); return t ? bookingStatus(t) : bookingPage(); };
try {
  ({ settings: shop, services } = await api('shop'));
  document.title = `${shop.name}: book a car wash`;
  $('#brand').textContent = shop.name;
  if (shop.phone) Object.assign($('#call'), { hidden: false, href: tel(shop.phone), textContent: `Call ${shop.phone}` });
  await route();
  addEventListener('hashchange', route);
  setInterval(() => { const t = location.hash.slice(1); if (t && !document.hidden) bookingStatus(t, true); }, 20000);
} catch (e) {
  main.innerHTML = `<h1>We can’t load the page</h1><p>${esc(e.message)}</p>`;
}
