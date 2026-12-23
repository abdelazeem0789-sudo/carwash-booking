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

// Browsers that support installing fire this event; iPhones use Share, Add to Home Screen instead.
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  const b = $('#install');
  b.hidden = false;
  b.onclick = async () => { b.hidden = true; await e.prompt(); };
});
