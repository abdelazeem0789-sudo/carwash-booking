export const $ = (s, el = document) => el.querySelector(s);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const money = (n, currency) => {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: n % 100 ? Math.max(digits, 2) : 0 }).format(n / 100);
};
export const day = (d, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const length = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
export const tel = (p) => `tel:${p.replace(/[^\d+]/g, '')}`;
export async function api(path, body, method = body ? 'POST' : 'GET') {
  let r;
  try {
    r = await fetch(`/api/${path}`, { method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: r.status });
  return data;
}

// One "Install app" button on every phone. Where the browser can install by itself it does,
// otherwise the button shows the steps.
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const button = $('#install');
let prompt;
function steps() {
  const box = document.createElement('dialog');
  box.innerHTML = `<h2>Put this app on your phone</h2><ol>${ios
    ? '<li>Tap the <b>Share</b> button in your browser.</li><li>Choose <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>.</li>'
    : '<li>Tap the <b>⋮</b> menu in your browser.</li><li>Choose <b>Install app</b> or <b>Add to Home screen</b>.</li>'}</ol>
    <p class="muted">Don’t see it? Open this link in ${ios ? 'Safari' : 'Chrome'}.</p><form method="dialog"><button class="primary">OK</button></form>`;
  box.onclose = () => box.remove();
  document.body.append(box);
  box.showModal();
}
if (!installed && (ios || /Android/.test(navigator.userAgent))) button.hidden = false;
button.onclick = async () => {
  if (!prompt) return steps();
  const p = prompt;
  prompt = null; // a browser prompt can only be used once
  await p.prompt();
  if ((await p.userChoice).outcome === 'accepted') button.hidden = true;
};
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  prompt = e;
  button.hidden = false;
});
addEventListener('appinstalled', () => { button.hidden = true; });
