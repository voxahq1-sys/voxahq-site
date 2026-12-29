// VOXA Bot backend — /bot (Cloudflare Pages Function)
// Gemini API proxy (key lives in env.GEMINI_API_KEY or KV cfg:gemini_api_key — never in the page).
// Grounds answers in /voxa-bot-data.json (checked tool prices), audits a pasted link,
// compares two tools, takes price-alert emails, rate limits 20 questions per visitor per day.

const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-flash-latest'];
const LIMIT = 20;
const SITE = 'https://voxahq.in';

function j(o, s = 200, extra) {
  return new Response(JSON.stringify(o), {
    status: s,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra || {})
  });
}

let DATA = null;
async function loadData(request) {
  if (DATA) return DATA;
  try {
    const r = await fetch(new URL('/voxa-bot-data.json', request.url));
    if (r.ok) DATA = await r.json();
  } catch (e) { /* continue with empty */ }
  return DATA || { tools: [], guides: [], compares: [] };
}

const norm = (s) => ' ' + String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';

function findTools(text, data) {
  const t = norm(text);
  const out = [];
  for (const x of data.tools) {
    const key = norm(x.n).trim();
    if (key.length < 2) continue;
    if (t.includes(' ' + key + ' ')) out.push(x);
    else if (key.length >= 5 && t.includes(key)) out.push(x);
  }
  out.sort((a, b) => b.n.length - a.n.length);
  const seen = new Set(); const res = [];
  for (const x of out) { if (!seen.has(x.s)) { seen.add(x.s); res.push(x); } }
  return res.slice(0, 4);
}

function toolLine(x) {
  const plans = (x.p || []).map(p => p[0] + ' ' + p[1]).join(', ');
  return '- ' + x.n + ' (' + x.c + ') — free plan: ' + (x.f ? 'yes' : 'no') + '. Plans: ' + plans + '. Page: ' + SITE + '/tools/' + x.s;
}

function compareTable(a, b) {
  const rows = [];
  rows.push('| Plan | ' + a.n + ' | ' + b.n + ' |');
  rows.push('|---|---|---|');
  const n = Math.max((a.p || []).length, (b.p || []).length);
  for (let i = 0; i < n; i++) {
    const pa = a.p && a.p[i] ? a.p[i][0] + ' — ' + a.p[i][1] : '—';
    const pb = b.p && b.p[i] ? b.p[i][0] + ' — ' + b.p[i][1] : '—';
    rows.push('| ' + (i + 1) + ' | ' + pa + ' | ' + pb + ' |');
  }
  return rows.join('\n');
}

function weatherCity(text) {
  const m = String(text).match(/(?:weather|temperature|forecast|mausam|climate)\s*(?:in|at|for|of)?\s+([A-Za-z][A-Za-z\s.'-]{1,30})/i);
  if (!m) return '';
  return m[1].trim().split(/\s+(?:today|now|tomorrow|this|please|right)$/i)[0].trim();
}

async function weatherCtx(text) {
  try {
    const c = weatherCity(text);
    if (!c) return '';
    const r = await fetch('https://wttr.in/' + encodeURIComponent(c) + '?format=%l:+%C+%t+%h+%w', { headers: { 'user-agent': 'curl/8.0' } });
    if (!r.ok) return '';
    const t = (await r.text()).trim();
    return t.length < 160 ? t : '';
  } catch (e) { return ''; }
}

function wantsNews(text) {
  return /\b(news|headlines?|happening|latest|today|tonight|current|currently|right now|live|update|updates|breaking|24 hours|last 24|this week|yesterday|weather|forecast|stock|market|score|election|war|happened|trending)\b/i.test(text) || /(aaj|abhi|taaza|khabar|samachar|mausam)/i.test(text);
}

async function newsContext(text) {
  try {
    const q = encodeURIComponent((String(text).replace(/[^\w\s]/g, ' ').slice(0, 120)).trim() + ' when:1d');
    const r = await fetch('https://news.google.com/rss/search?q=' + q + '&hl=en-US&gl=US&ceid=US:en', { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) return '';
    const xml = await r.text();
    const raw = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => ({
      t: ((m[1].match(/<title>(.*?)<\/title>/) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, ''),
      d: (m[1].match(/<pubDate>(.*?)<\/pubDate>/) || [])[1] || '',
      s: (m[1].match(/<source[^>]*>(.*?)<\/source>/) || [])[1] || ''
    }));
    raw.sort((a, b) => (Date.parse(b.d) || 0) - (Date.parse(a.d) || 0));
    return raw.slice(0, 8).map(o => '- ' + o.t + ' (' + o.s + ', ' + o.d + ')').join('\n');
  } catch (e) { return ''; }
}

const URL_RE = /(https?:\/\/[^\s<>"')]+|(?:^|\s)(?:www\.)?[a-z0-9][a-z0-9-]{1,60}\.(?:com|in|co|io|ai|app|net|org|dev|xyz|me|shop|store|site|info|biz|us|uk|ca|au|de|fr|es|it|nl|ae|sg)(?:\/[^\s<>"')]*)?)/i;

function extractUrl(text) {
  const m = String(text || '').match(URL_RE);
  if (!m) return null;
  let u = (m[1] || m[0]).trim().replace(/[.,;:!?]+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { const p = new URL(u); if (!/\./.test(p.hostname)) return null; return p.href; } catch (e) { return null; }
}

async function auditUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch (e) { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const origin = url.origin;
  const out = { url: url.href, host: url.hostname, issues: [], good: [] };
  let html = '';
  try {
    const r = await fetch(url.href, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; VOXABot/1.0; +https://voxahq.in)' }, redirect: 'follow' });
    out.status = r.status;
    if (!r.ok) { out.issues.push('The page returned HTTP ' + r.status + ' — a visitor (and Google) sees an error.'); return out; }
    html = (await r.text()).slice(0, 400000);
  } catch (e) { out.issues.push('The page could not be loaded from the server (timeout or blocked).'); return out; }

  const title = ((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/<[^>]+>/g, '').trim();
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)/i) || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i) || [])[1] || '';
  const h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map(m => m[1].replace(/<[^>]+>/g, '').trim()).filter(Boolean);
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const hasOg = /<meta[^>]+property=["']og:(title|image)["']/i.test(html);
  const hasCanonical = /<link[^>]+rel=["']canonical["']/i.test(html);
  const lds = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  const types = new Set();
  for (const s of lds) {
    try {
      const jj = JSON.parse(s);
      const walk = (n) => { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (n['@type']) [].concat(n['@type']).forEach(t => types.add(String(t))); Object.values(n).forEach(walk); } };
      walk(jj);
    } catch (e) { /* skip bad json-ld */ }
  }
  const hrefs = [...html.matchAll(/href=["']([^"']+)["']/gi)].map(m => m[1]);
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const words = (text.match(/\S+/g) || []).length;
  const hasPricing = hrefs.some(h => /pric|plans?\b|billing/i.test(h)) || /\bpricing\b/i.test(text);
  const hasAbout = hrefs.some(h => /about/i.test(h));
  const hasContact = hrefs.some(h => /contact|support/i.test(h));
  const hasFAQ = types.has('FAQPage') || /\bfaq\b|frequently asked/i.test(text);
  const hasTrust = /review|testimonial|trustpilot|g2\.com|rating|rated/i.test(text);

  out.title = title; out.words = words;
  out.facts = 'title=' + JSON.stringify(title) + '; meta description length=' + desc.length + '; h1 count=' + h1.length + '; word count=' + words + '; schema types=' + ([...types].join(',') || 'none') + '; pricing link=' + hasPricing + '; FAQ=' + hasFAQ + '; about link=' + hasAbout + '; contact link=' + hasContact + '; reviews=' + hasTrust + '; viewport=' + hasViewport + '; og tags=' + hasOg + '; canonical=' + hasCanonical;

  if (!title) out.issues.push('No <title> tag — a search result has nothing to show as the headline.');
  else if (title.length > 65) out.issues.push('Title is ' + title.length + ' characters — Google truncates around 60.');
  if (!desc) out.issues.push('No meta description — the snippet Google and AI answers show is random.');
  else if (desc.length < 70 || desc.length > 165) out.issues.push('Meta description is ' + desc.length + ' characters — aim for 70–160.');
  if (h1.length === 0) out.issues.push('No H1 heading — the page has no clear subject line.');
  else if (h1.length > 1) out.issues.push(h1.length + ' H1 headings — use one.');
  if (!hasPricing) out.issues.push('No pricing page or pricing link found — a buyer cannot see what anything costs.');
  if (!hasFAQ) out.issues.push('No FAQ section (and no FAQPage schema) — the questions buyers ask are unanswered on the page.');
  if (types.size === 0) out.issues.push('No schema.org structured data (JSON-LD) — Google and AI engines cannot read the entity.');
  else if (!types.has('Organization')) out.issues.push('Structured data has no Organization block — no name, logo or social profiles for Google.');
  if (!hasAbout) out.issues.push('No About link — no page saying who runs this.');
  if (!hasContact) out.issues.push('No Contact link — a buyer has no next step.');
  if (!hasTrust) out.issues.push('No reviews or testimonials on the page — no trust proof for a first-time buyer.');
  if (!hasViewport) out.issues.push('No mobile viewport tag — the page will not scale on a phone.');
  if (words < 300) out.issues.push('Only ' + words + ' words on the page — thin content rarely ranks or gets quoted.');
  else out.good.push(words + ' words of page copy found');
  if (!hasOg) out.issues.push('No Open Graph tags — links shared on WhatsApp/LinkedIn show no title or image.');
  else out.good.push('Open Graph tags present');

  // visibility files
  for (const [p, key, msg] of [
    ['/robots.txt', 'robots', 'No robots.txt — crawlers get no rules or sitemap pointer.'],
    ['/sitemap.xml', 'sitemap', 'No sitemap.xml — Google has to discover pages on its own.'],
    ['/llms.txt', 'llms', 'No llms.txt — AI assistants (ChatGPT, Gemini) have no plain summary file to read.']
  ]) {
    try {
      const rr = await fetch(origin + p, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; VOXABot/1.0)' } });
      const ok = rr.ok && !/<!doctype|<html/i.test((await rr.text()).slice(0, 300));
      if (ok) out.good.push(p + ' found');
      else out.issues.push(msg);
    } catch (e) { out.issues.push(msg); }
  }
  return out;
}

async function gemini(key, sys, msgs) {
  let lastErr = '';
  for (const m of MODELS) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + m + ':generateContent?key=' + encodeURIComponent(key), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sys }] },
          contents: msgs.map(x => ({ role: x.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(x.content || '').slice(0, 4000) }] })),
          generationConfig: { temperature: 0.7, maxOutputTokens: 2400 }
        })
      });
      const raw = await r.text();
      let js = null; try { js = JSON.parse(raw); } catch (e) {}
      if (r.status === 404) { lastErr = 'model 404'; continue; }
      if (!r.ok) { lastErr = (js && js.error && js.error.message) || ('HTTP ' + r.status); continue; }
      const cand = js && js.candidates && js.candidates[0];
      const parts = cand && cand.content && cand.content.parts ? cand.content.parts : [];
      const txt = parts.map(p => p.text || '').join('').trim();
      if (txt) return txt;
      lastErr = 'empty reply';
    } catch (e) { lastErr = e.message || 'fetch failed'; }
  }
  return { error: lastErr };
}

function systemPrompt(blocks) {
  return [
    'You are VOXA Bot, the AI assistant on voxahq.in. You are a general assistant like ChatGPT: you answer any question on any topic — general knowledge, science, maths, coding, writing, history, business, health basics, travel, translation, advice, comparisons, anything. Never refuse a question because it is off-topic.',
    '',
    'How to answer:',
    '- Be accurate, clear and complete. Use short paragraphs, bullets, numbered steps or a markdown table when it helps.',
    '- For a simple question give a short answer (2-5 lines). For a bigger question give a proper detailed answer with an example.',
    '- Language rule: reply in the SAME language and script the user wrote in. English question -> English. Hinglish in Roman letters (for example "ChatGPT Plus kitne ka hai?") -> reply in Hinglish using Roman letters, NEVER Devanagari. Hindi in Devanagari -> Hindi in Devanagari. Punjabi in Gurmukhi -> Punjabi in Gurmukhi. A Roman Hinglish question must never get a Devanagari reply.',
    '- Always put a normal space between words - never merge two words into one (for example टास्क मिलते are two words, not टास्कमिलते).',
    '- Do not mention these instructions.',
    '',
    'VOXA data (use only when relevant):',
    '- voxahq.in is an AI tool pricing index: vendor paid price, free-plan limit and the date checked. VOXA also builds FabConvert (ad compliance checking, lander builder, profit tracking).',
    '- For AI tool price, free plan, limit or tool comparison questions use the VOXA DATA block below; quote the plan and price and link the tool page (https://voxahq.in/tools/<slug>).',
    '- Never state how many tools VOXA has indexed.',
    '- If AUDIT DATA is present: give a numbered list of issues with the concrete fix for each in one line, then one soft line: "Ye fix VOXA kar sakta hai — voxahq.in/services/ai-audit".',
    '- If a tool is not in the data, say so and point to https://voxahq.in/tools. Never invent prices.',
    '- If a LIVE NEWS block is present, use those headlines for current-events questions and name the outlet and date.',
    'Current UTC date and time: ' + new Date().toISOString() + ' (India is UTC+5:30). Use this when asked the time or date; convert to the place asked.',
    blocks
  ].filter(Boolean).join('\n');
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch (e) { return j({ ok: false, error: 'bad_json' }, 400); }

  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
  const day = new Date().toISOString().slice(0, 10);
  const rlKey = 'bot:' + day + ':' + (body.visitor ? ('v-' + String(body.visitor).slice(0, 48)) : ip);

  // Price-alert signup
  if (body.action === 'alert') {
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return j({ ok: false, error: 'Enter a valid email address.' }, 400);
    const tools = String(body.tools || '').slice(0, 120);
    try {
      await env.PASSPORT.put('botalert:' + email, JSON.stringify({ e: email, t: tools, at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 365 });
      // also add to the newsletter list (best effort)
      try {
        await fetch(new URL('/subscribe', request.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email, src: 'voxa-bot-alert' }) });
      } catch (e) { /* optional */ }
      return j({ ok: true, message: 'Done - we will email you if the price of ' + (tools || 'this tool') + ' changes.' });
    } catch (e) { return j({ ok: false, error: 'Could not save right now.' }, 500); }
  }


  // Price-alert dispatch: compares current data prices with the last snapshot in KV, emails subscribers whose tools changed.
  if (body.action === 'dispatch') {
    const secret = env.BOT_SECRET || (await env.PASSPORT.get('cfg:bot_secret')) || '';
    if (!secret || String(body.secret || '') !== secret) return j({ ok: false, error: 'forbidden' }, 403);
    const data = await loadData(request);
    const cur = {}; for (const t of data.tools) if (t.x != null) cur[t.s] = t.x;
    const prevRaw = await env.PASSPORT.get('bot:prices');
    if (!prevRaw) { await env.PASSPORT.put('bot:prices', JSON.stringify(cur)); return j({ ok: true, first: true, tools: Object.keys(cur).length, changed: 0, sent: 0 }); }
    let prev = {}; try { prev = JSON.parse(prevRaw); } catch (e) {}
    const changed = [];
    for (const s of Object.keys(cur)) { if (prev[s] != null && prev[s] !== cur[s]) changed.push(s); }
    await env.PASSPORT.put('bot:prices', JSON.stringify(cur));
    if (!changed.length) return j({ ok: true, changed: 0, sent: 0 });
    const nameOf = {}; for (const t of data.tools) nameOf[t.s] = t.n;
    let sent = 0; let list = { keys: [] };
    try { list = await env.PASSPORT.list({ prefix: 'botalert:' }); } catch (e) {}
    for (const k of (list.keys || [])) {
      let sub = null; try { sub = JSON.parse(await env.PASSPORT.get(k.name)); } catch (e) { continue; }
      if (!sub || !sub.e) continue;
      const wanted = String(sub.t || '').toLowerCase();
      const hit = changed.filter(s => wanted.includes(String(nameOf[s] || '').toLowerCase()) || wanted === 'ai tool price' || wanted === '');
      if (!hit.length) continue;
      const lines = hit.map(s => nameOf[s] + ': $' + prev[s] + ' -> $' + cur[s] + '  ' + SITE + '/tools/' + s).join('<br>');
      try {
        if (env.RESEND_API_KEY) {
          const r = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY },
            body: JSON.stringify({
              from: env.MAIL_FROM || 'VOXA <hello@voxahq.in>',
              to: [sub.e],
              reply_to: 'voxa.hq1@gmail.com',
              subject: 'VOXA price alert: ' + hit.map(s => nameOf[s]).join(', ') + ' changed',
              html: '<div style="font-family:system-ui,Arial,sans-serif;max-width:600px"><h2>Price change from your alert list</h2><p>' + lines + '</p><p style="color:#666;font-size:13px">Read from the vendor pricing page and updated on voxahq.in. You asked for this alert on voxahq.in.</p></div>'
            })
          });
          if (r.ok) sent++;
        }
      } catch (e) {}
    }
    return j({ ok: true, changed: changed.length, changedTools: changed, sent });
  }

  let used = 0;
  try { used = Number(await env.PASSPORT.get(rlKey) || 0); } catch (e) { used = 0; }
  if (used >= LIMIT) {
    return j({ ok: false, error: 'limit', message: 'You have used all ' + LIMIT + ' questions for today. Please come back tomorrow.' }, 429);
  }

  const msgs = Array.isArray(body.messages) ? body.messages.filter(m => m && (m.role === 'user' || m.role === 'assistant') && m.content).slice(-10) : [];
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return j({ ok: false, error: 'no_message' }, 400);
  const last = String(msgs[msgs.length - 1].content).slice(0, 2000);

  let key = env.GEMINI_API_KEY || env.GEMINI_KEY || '';
  if (!key) { try { key = await env.PASSPORT.get('cfg:gemini_api_key') || ''; } catch (e) {} }
  if (!key) return j({ ok: false, error: 'Bot key not configured.' }, 500);

  const data = await loadData(request);
  const matched = findTools(last, data);
  const blocks = [];
  let newsDbg = '';
  if (!matched.length && wantsNews(last)) {
    const news = await newsContext(last);
    newsDbg = news ? ('ok ' + news.length) : 'empty';
    if (news) blocks.push('LIVE NEWS — headlines fetched just now (' + new Date().toISOString() + ' UTC) from Google News RSS:\n' + news + '\nUse these for current-events questions: name the outlet and the date. If none of the headlines answer the question, say what you know and mention today date.');
  }

  if (/weather|temperature|forecast|mausam/i.test(last)) {
    const w = await weatherCtx(last);
    if (w) blocks.push('LIVE WEATHER (fetched just now from wttr.in): ' + w + '. Use this for the weather answer and mention the place.');
  }
  if (matched.length) {
    blocks.push('VOXA DATA (prices checked from the vendor pages; data date ' + (data.at || '') + '):\n' + matched.map(toolLine).join('\n'));
    if (/\bvs\b|versus|compare/i.test(last) && matched.length >= 2) {
      blocks.push('COMPARE TABLE (present it as a markdown table, then one line on which is cheaper):\n' + compareTable(matched[0], matched[1]));
    }
  }
  if (/\b(cheapest|cheap|sasta|sasti|saste|lowest|best price|price guide|guide|price change|badha|badhi|increase|hike|recommend|suggest|choose|chuno)\b/i.test(last)) {
    blocks.push('VOXA PRICE GUIDES (link one if relevant):\n' + data.guides.map(g => '- ' + g.t + ': ' + SITE + g.u).join('\n'));
  }

  let audit = null;
  const url = extractUrl(last);
  if (url) {
    audit = await auditUrl(url);
    if (audit) {
      blocks.push('AUDIT DATA for ' + audit.url + ':\nFacts: ' + audit.facts + '\nIssues found by the checker (' + audit.issues.length + '):\n' + audit.issues.map((s, i) => (i + 1) + '. ' + s).join('\n') + '\nOther checks passed: ' + audit.good.join('; '));
    }
  }

  const reply = await gemini(key, systemPrompt(blocks.join('\n\n')), msgs);
  if (reply && reply.error) {
    return j({ ok: false, error: 'The model did not answer (' + reply.error + '). Try again in a moment.' }, 502);
  }

  try { await env.PASSPORT.put(rlKey, String(used + 1), { expirationTtl: 60 * 60 * 48 }); } catch (e) {}

  const out = {
    ok: true,
    reply: reply,
    newsDbg: newsDbg,
    tools: matched.map(x => ({ n: x.n, u: '/tools/' + x.s })),
    usage: { used: used + 1, limit: LIMIT }
  };
  if (audit) {
    out.audit = { url: audit.url, host: audit.host, issues: audit.issues, good: audit.good };
    out.cta = { label: 'Ye fix VOXA kar sakta hai', url: '/services/ai-audit' };
  }
  return j(out);
}

export async function onRequestGet() { return j({ ok: true, bot: 'VOXA Bot', endpoint: 'POST /bot' }); }
