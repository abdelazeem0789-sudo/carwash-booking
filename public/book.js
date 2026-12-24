import { $, esc, money, day, addDays, length, tel, api } from './shared.js';

const main = $('#main');
let shop, services, state, slotRequest = 0;
let online = false;
const cash = (n) => money(n, shop.currency);

const STEPS = { booked: 'Booked', on_the_way: 'On the way', washing: 'Washing', done: 'Done' };

const radio = (name, value, checked, title, detail, price) => `
  <label class="pick"><input type="radio" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}>
    <span class="pick-text"><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}</span>
    ${price ? `<span class="price">${esc(price)}</span>` : ''}</label>`;

function bookingPage() {
  const washes = services.filter((s) => s.kind === 'wash');
  const addons = services.filter((s) => s.kind === 'addon');
  if (!washes.length) { main.innerHTML = '<h1>Online booking is closed</h1><p>Please check back later.</p>'; return; }
  state = { serviceId: washes[0].id, size: shop.sizes[0].id, addonIds: [], place: shop.shop ? 'shop' : 'mobile', date: shop.today, time: '' };
  const both = shop.shop && shop.mobile;
  main.innerHTML = `
  <h1>Book a car wash</h1>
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
      <fieldset><legend>Your details</legend>
        <div class="two">
          <label class="field">Name<input name="name" required maxlength="80" autocomplete="name"></label>
          <label class="field">Phone<input name="phone" type="tel" required maxlength="30" autocomplete="tel"></label>
        </div>
        <label class="field">Car and plate<input name="vehicle" required maxlength="80" placeholder="White Corolla, ABC 1234"></label>
        <label class="field">Notes (optional)<textarea name="notes" rows="2" maxlength="500"></textarea></label>
      </fieldset>
      <fieldset><legend>Payment</legend><div class="row">
        ${radio('pay', 'cash', true, 'Cash', 'Pay at the wash', '')}
        ${online ? radio('pay', 'card', false, 'Card', 'Pay online now or later', '') : ''}</div>
      </fieldset>
    </div>
    <aside class="slip"><div id="slip"></div>
      <p class="error" id="error" role="alert"></p>
      <button class="primary" id="submit">Book wash</button>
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
    else if (['size', 'place', 'date', 'time'].includes(name)) state[name] = value;
    else return;
    if (['serviceId', 'addonIds', 'date'].includes(name)) loadSlots();
    refresh();
  });
  form.addEventListener('submit', submit);
  refresh();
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
    const { token } = await api('bookings', { ...state, ...Object.fromEntries(['name', 'phone', 'vehicle', 'address', 'notes', 'pay'].map((k) => [k, f.get(k)])) });
    location.hash = token;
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
  const steps = Object.keys(STEPS).filter((s) => s !== 'on_the_way' || b.place === 'mobile');
  const at = steps.indexOf(b.status);
  const closed = { cancelled: 'Booking cancelled', no_show: 'Marked as missed' }[b.status];
  const title = closed || { booked: 'You’re booked', on_the_way: 'Your washer is on the way', washing: 'Your car is being washed', done: 'Your car is ready' }[b.status];
  main.innerHTML = `
    <div class="ticket"><h1>${title}</h1>
      ${closed ? '' : `<ol class="track">${steps.map((s, i) => `<li class="${i <= at ? 'on' : ''}" ${i === at ? 'aria-current="step"' : ''}>${STEPS[s]}</li>`).join('')}</ol>`}
      <div class="slip"><p class="when">${esc(day(b.date))}, ${b.start}</p>
        <dl><div><dt>Booking</dt><dd>#${b.ref}</dd></div>
        <div><dt>Wash</dt><dd>${esc([b.service, ...b.addons].join(', '))}</dd></div>
        <div><dt>Car</dt><dd>${esc(b.vehicle)} (${esc(b.size)})</dd></div>
        <div><dt>Where</dt><dd>${esc(b.place === 'mobile' ? b.address : shop.address || 'At our shop')}</dd></div>
        <div class="sum"><dt>Total</dt><dd>${esc(money(b.total, b.currency))}</dd></div></dl>
        ${b.paid ? '<p class="ok">Paid. Thank you.</p>' : closed ? ''
          : b.method === 'card' && online ? `<button id="pay" class="primary">Pay ${esc(money(b.total, b.currency))} by card</button><p class="muted">Or pay in cash at the wash.</p>`
          : `<p class="muted">Pay in cash at the wash.</p>${online ? '<button id="pay">Pay by card instead</button>' : ''}`}</div>
      ${closed ? '' : '<p class="muted">Save this page’s link to check on your wash.</p>'}
      <p class="error" id="error" role="alert"></p>
      <div class="actions"><button id="copy">Copy link</button>
        ${b.status === 'booked' && !b.paid ? '<button id="cancel" class="quiet">Cancel booking</button>' : ''}
        <a class="button" href="/">Book another wash</a></div></div>`;
  $('#copy').onclick = async (e) => {
    try { await navigator.clipboard.writeText(location.href); e.target.textContent = 'Link copied'; } catch { $('#error').textContent = 'Copy the link from your browser’s address bar.'; }
  };
  if ($('#pay')) $('#pay').onclick = async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try { location.assign((await api(`bookings/${token}/pay`, {})).url); } catch (err) { button.disabled = false; $('#error').textContent = err.message; }
  };
  if ($('#cancel')) $('#cancel').onclick = async () => {
    if (!confirm('Cancel this booking?')) return;
    try { await api(`bookings/${token}/cancel`, {}); bookingStatus(token); } catch (e) { $('#error').textContent = e.message; }
  };
}

const route = () => { const t = location.hash.slice(1); scrollTo(0, 0); return t ? bookingStatus(t) : bookingPage(); };
try {
  ({ settings: shop, services, onlinePay: online } = await api('shop'));
  document.title = `${shop.name}: book a car wash`;
  $('#brand').textContent = shop.name;
  if (shop.phone) Object.assign($('#call'), { hidden: false, href: tel(shop.phone), textContent: `Call ${shop.phone}` });
  await route();
  addEventListener('hashchange', route);
  setInterval(() => { const t = location.hash.slice(1); if (t && !document.hidden) bookingStatus(t, true); }, 20000);
} catch (e) {
  main.innerHTML = `<h1>We can’t load the page</h1><p>${esc(e.message)}</p>`;
}
