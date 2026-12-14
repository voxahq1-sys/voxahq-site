// v4 Razorpay payment webhook: turns a captured payment into a FabConvert plan.
function jsonW(o, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function hmacHex(secret, body) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(body));
  return toHex(sig);
}
const PLAN_BY_PAISE = [[5299900, 'agency'], [3499900, 'team'], [1299900, 'solo']];
function planFor(amount, notes) {
  const n = String((notes && (notes.plan || notes.Plan)) || '').toLowerCase();
  if (n === 'solo' || n === 'team' || n === 'agency') return n;
  for (const [paise, name] of PLAN_BY_PAISE) if (amount >= paise) return name;
  return null;
}
async function sendMail(env, to, subject, html) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: 'FabConvert <alerts@voxahq.in>', reply_to: 'voxa.hq1@gmail.com', to: [to], subject, html })
    });
    return r.ok;
  } catch (e) { return false; }
}
export async function onRequestGet() { return jsonW({ ok: true, endpoint: 'rzp-webhook' }); }
export async function onRequestPost({ request, env }) {
  if (!env.PASSPORT) return jsonW({ ok: false, error: 'storage not configured' }, 500);
  const raw = await request.text();
  const sig = request.headers.get('x-razorpay-signature') || '';
  const secret = env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!secret) return jsonW({ ok: false, error: 'webhook secret not configured' }, 500);
  const want = await hmacHex(secret, raw);
  if (want !== sig) return jsonW({ ok: false, error: 'bad signature' }, 401);
  let body = {};
  try { body = JSON.parse(raw); } catch (e) { return jsonW({ ok: false, error: 'bad json' }, 400); }
  const event = String(body.event || '');
  if (event !== 'payment.captured' && event !== 'payment.authorized') return jsonW({ ok: true, ignored: event });
  const p = (body.payload && body.payload.payment && body.payload.payment.entity) || {};
  const amount = Number(p.amount || 0);
  const email = String(p.email || (p.notes && p.notes.email) || '').trim().toLowerCase();
  const plan = planFor(amount, p.notes);
  if (!plan || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return jsonW({ ok: true, skipped: 'no plan or email', amount });
  const until = new Date(Date.now() + 30 * 86400000).toISOString();
  await env.PASSPORT.put('plan:' + email, plan);
  await env.PASSPORT.put('plan_until:' + email, until);
  await env.PASSPORT.put('pay:' + new Date().toISOString() + ':' + email, JSON.stringify({ email, plan, amount, until, payment_id: p.id || '', ts: Date.now() }));
  await sendMail(env, email, 'Your FabConvert ' + plan + ' plan is active', '<div style="font-family:system-ui,sans-serif;max-width:560px"><h2>Payment received</h2><p>Your <b>' + plan.toUpperCase() + '</b> plan is active until <b>' + until.slice(0, 10) + '</b>.</p><p>Sign in with this email address at <a href="https://voxahq.in/fabconvert/login/">voxahq.in/fabconvert/login</a>, and you will get a one-time code. Your limits are already upgraded.</p><p style="color:#666;font-size:13px">Payment ID: ' + String(p.id || '') + ' · FabConvert by VOXA</p></div>');
  await sendMail(env, 'voxa.hq1@gmail.com', 'FabConvert payment: ' + plan + ' · ' + email, '<p><b>Plan:</b> ' + plan + '</p><p><b>Buyer:</b> ' + email + '</p><p><b>Amount:</b> ₹' + (amount / 100).toLocaleString('en-IN') + '</p><p><b>Until:</b> ' + until.slice(0, 10) + '</p><p><b>Payment ID:</b> ' + String(p.id || '') + '</p>');
  return jsonW({ ok: true, plan, email, until });
}
