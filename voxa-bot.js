/* VOXA Bot — floating chat + voice assistant on every voxahq.in page.
   Talks to /bot (Cloudflare Pages Function). History stays in this browser (localStorage);
   no personal data is sent except the messages typed (plus the link when auditing). */
(function () {
  if (window.__vxbLoaded) return; window.__vxbLoaded = true;
  var API = '/bot';
  var LIMIT = 20;

  // ---------- state ----------
  var hist = [];
  try { hist = JSON.parse(localStorage.getItem('vxb_hist') || '[]'); if (!Array.isArray(hist)) hist = []; } catch (e) { hist = []; }
  hist = hist.filter(function (m) { return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'; }).slice(-20);
  var vid = '';
  try { vid = localStorage.getItem('vxb_vid') || ''; } catch (e) {}
  if (!vid) { vid = 'v-' + Math.random().toString(36).slice(2) + Date.now().toString(36); try { localStorage.setItem('vxb_vid', vid); } catch (e) {} }
  var busy = false, voiceOn = true, recog = null, listening = false, lastTools = '', usedCount = 0;

  // ---------- css ----------
  var css = document.createElement('style');
  css.textContent = ''
    + '#vxb-fab{position:fixed;right:18px;bottom:18px;height:52px;padding:0 18px 0 14px;border-radius:26px;background:#0E7C66;color:#fff;border:0;box-shadow:0 8px 24px rgba(14,124,102,.45);font:700 14px "Plus Jakarta Sans",system-ui,sans-serif;cursor:pointer;z-index:2147483000;display:flex;align-items:center;gap:8px}'
    + '#vxb-fab:hover{background:#0b6a57}'
    + '#vxb-panel{position:fixed;right:18px;bottom:84px;width:380px;max-width:calc(100vw - 24px);height:580px;max-height:calc(100vh - 110px);background:#fff;border:1px solid #DAD4C8;border-radius:16px;box-shadow:0 18px 48px rgba(15,23,41,.25);z-index:2147483000;display:none;flex-direction:column;overflow:hidden;font-family:Inter,system-ui,-apple-system,sans-serif}'
    + '#vxb-panel.vxb-open{display:flex}'
    + '@media(max-width:520px){#vxb-panel{right:8px;left:8px;width:auto;bottom:78px;height:calc(100vh - 100px);max-height:none}}'
    + '#vxb-head{background:#0F1729;color:#fff;padding:10px 12px;display:flex;align-items:center;gap:8px;font-family:"Plus Jakarta Sans",system-ui,sans-serif}'
    + '#vxb-head .vxb-t{font-weight:800;font-size:15px;flex:1;line-height:1.1}'
    + '#vxb-head .vxb-s{display:block;font-weight:400;font-size:11px;color:#9fb3ad}'
    + '#vxb-head button{background:transparent;border:0;color:#fff;font-size:18px;cursor:pointer;padding:2px 6px;line-height:1}'
    + '#vxb-head select{background:#1c2740;color:#fff;border:1px solid #33405a;border-radius:6px;font-size:11px;padding:2px 4px}'
    + '#vxb-body{flex:1;overflow-y:auto;padding:12px;background:#FDFDFC;font-size:14px;line-height:1.5;color:#0F1729}'
    + '.vxb-m{margin:0 0 10px;padding:9px 12px;border-radius:14px;max-width:90%;word-wrap:break-word}'
    + '.vxb-u{background:#0E7C66;color:#fff;margin-left:auto;border-bottom-right-radius:4px;white-space:pre-wrap}'
    + '.vxb-a{background:#fff;border:1px solid #DAD4C8;border-bottom-left-radius:4px}'
    + '.vxb-a table{border-collapse:collapse;font-size:12.5px;margin:6px 0;width:100%}'
    + '.vxb-a td,.vxb-a th{border:1px solid #DAD4C8;padding:3px 5px;vertical-align:top}'
    + '.vxb-a ul{margin:4px 0 4px 16px;padding:0}'
    + '.vxb-a a{color:#0E7C66}'
    + '.vxb-cta{display:inline-block;margin-top:6px;background:#0E7C66;color:#fff !important;text-decoration:none;border-radius:8px;padding:7px 12px;font-weight:700;font-size:13px}'
    + '#vxb-chips{display:flex;gap:6px;flex-wrap:wrap;padding:8px 12px 0;background:#fff;border-top:1px solid #eee}'
    + '.vxb-chip{border:1px solid #DAD4C8;background:#fff;border-radius:999px;padding:4px 10px;font-size:12.5px;cursor:pointer;color:#0F1729}'
    + '.vxb-chip:hover{border-color:#0E7C66;color:#0E7C66}'
    + '#vxb-form{display:flex;gap:6px;align-items:center;padding:8px 10px;background:#fff}'
    + '#vxb-in{flex:1;border:1px solid #DAD4C8;border-radius:10px;padding:9px 10px;font-size:14px;font-family:inherit;outline:none}'
    + '#vxb-in:focus{border-color:#0E7C66}'
    + '.vxb-b{width:38px;height:38px;border-radius:10px;border:1px solid #DAD4C8;background:#fff;cursor:pointer;font-size:16px;line-height:1;flex:none}'
    + '.vxb-b.on{background:#E7F5F1;border-color:#0E7C66;color:#0E7C66}'
    + '#vxb-send{background:#0E7C66;border-color:#0E7C66;color:#fff}'
    + '#vxb-alert{display:none;padding:8px 12px;background:#E7F5F1;border-top:1px solid #cfe7e1;gap:6px;align-items:center}'
    + '#vxb-alert.vxb-show{display:flex}'
    + '#vxb-alert input{flex:1;border:1px solid #9cc9bd;border-radius:8px;padding:7px 8px;font-size:13px}'
    + '#vxb-alert button{background:#0E7C66;color:#fff;border:0;border-radius:8px;padding:8px 10px;font-size:13px;cursor:pointer}'
    + '#vxb-note{font-size:11px;color:#6b7684;padding:0 12px 6px;background:#fff}';
  document.head.appendChild(css);

  // ---------- dom ----------
  var fab = document.createElement('button');
  fab.id = 'vxb-fab'; fab.type = 'button'; fab.setAttribute('aria-label', 'Open VOXA Bot'); fab.title = 'VOXA Bot - AI assistant'; fab.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3"></rect><path d="M12 8V5"></path><circle cx="12" cy="3.5" r="1.5"></circle><circle cx="9" cy="13.5" r="1.1" fill="currentColor" stroke="none"></circle><circle cx="15" cy="13.5" r="1.1" fill="currentColor" stroke="none"></circle><path d="M9.5 17h5"></path><path d="M2 12v3M22 12v3"></path></svg><span>VOXA Bot</span>';
  document.body.appendChild(fab);

  var panel = document.createElement('div');
  panel.id = 'vxb-panel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'VOXA Bot');
  panel.innerHTML = ''
    + '<div id="vxb-head"><span class="vxb-t">VOXA Bot<span class="vxb-s">AI tool prices, free limits, site audit</span></span>'
    + '<select id="vxb-lang" title="Voice language"><option value="en-IN">EN</option><option value="hi-IN">हिं</option><option value="pa-IN">ਪੰ</option></select>'
    + '<button type="button" id="vxb-close" aria-label="Close">×</button></div>'
    + '<div id="vxb-body"></div>'
    + '<div id="vxb-chips">'
    + '<button class="vxb-chip" data-q="ChatGPT price?">ChatGPT price</button>'
    + '<button class="vxb-chip" data-q="Compare ChatGPT vs Claude">Compare tools</button>'
    + '<button class="vxb-chip" data-q="__audit">Audit my site</button>'
    + '<button class="vxb-chip" data-q="Cheapest AI tools">Cheapest AI tools</button>'
    + '<button class="vxb-chip" data-q="__alert">Price alert</button>'
    + '</div>'
    + '<div id="vxb-alert"><input id="vxb-email" type="email" placeholder="you@email.com"><button type="button" id="vxb-alert-btn">Get price alerts</button></div>'
    + '<form id="vxb-form" autocomplete="off"><button type="button" class="vxb-b" id="vxb-mic" title="Voice input" aria-label="Voice input">🎤</button>'
    + '<input id="vxb-in" placeholder="Ask anything… e.g. Is ChatGPT free?" aria-label="Message">'
    + '<button type="button" class="vxb-b on" id="vxb-voice" title="Speak replies">🔊</button>'
    + '<button type="submit" class="vxb-b" id="vxb-send" aria-label="Send">➤</button></form>';
  document.body.appendChild(panel);

  var body = panel.querySelector('#vxb-body');
  var form = panel.querySelector('#vxb-form');
  var input = panel.querySelector('#vxb-in');
  var mic = panel.querySelector('#vxb-mic');
  var voiceBtn = panel.querySelector('#vxb-voice');
  var langSel = panel.querySelector('#vxb-lang');
  var alertBox = panel.querySelector('#vxb-alert');
  var emailIn = panel.querySelector('#vxb-email');

  // ---------- markdown-lite ----------
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function inline(s) {
    s = esc(s);
    s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/(^|\s)(\/[a-z0-9][a-z0-9\-\/]*)($|\s|[.,])/gi, function (m, p, u, q) { return p + '<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>' + q; });
    return s;
  }
  function md(src) {
    var lines = String(src || '').split(/\r?\n/);
    var out = '', list = false, table = false;
    function closeList() { if (list) { out += '</ul>'; list = false; } }
    function closeTable() { if (table) { out += '</table>'; table = false; } }
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (/^\|/.test(l)) {
        if (!table) { closeList(); table = true; out += '<table>'; }
        var cells = l.replace(/^\|/, '').replace(/\|$/, '').split('|');
        if (/^[\s:\-]+$/.test(cells[0])) continue;
        out += '<tr>' + cells.map(function (c) { return '<td>' + inline(c.trim()) + '</td>'; }).join('') + '</tr>';
        continue;
      } else closeTable();
      if (/^[-*•]\s+/.test(l)) { if (!list) { list = true; out += '<ul>'; } out += '<li>' + inline(l.replace(/^[-*•]\s+/, '')) + '</li>'; continue; } else closeList();
      if (!l) continue;
      out += '<p style="margin:4px 0">' + inline(l) + '</p>';
    }
    closeList(); closeTable(); return out;
  }
  function stripMd(s) { return String(s || '').replace(/[#*`|_>]/g, ' ').replace(/\s+/g, ' ').trim(); }

  // ---------- voice out ----------
  function speak(text) {
    if (!voiceOn || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      var t = stripMd(text).slice(0, 700);
      var u = new SpeechSynthesisUtterance(t);
      u.lang = /[\u0900-\u097F]/.test(t) ? 'hi-IN' : (/[\u0A00-\u0A7F]/.test(t) ? 'pa-IN' : (langSel.value || 'en-IN'));
      u.rate = 1.02;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }
  voiceBtn.addEventListener('click', function () {
    voiceOn = !voiceOn;
    voiceBtn.classList.toggle('on', voiceOn);
    if (!voiceOn && 'speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) {} }
  });

  // ---------- messages ----------
  function addMsg(role, text, opts) {
    opts = opts || {};
    var d = document.createElement('div');
    d.className = 'vxb-m ' + (role === 'user' ? 'vxb-u' : 'vxb-a');
    if (role === 'user') d.textContent = text; else d.innerHTML = md(text);
    if (opts.cta) {
      var a = document.createElement('a'); a.href = opts.cta.url; a.className = 'vxb-cta'; a.textContent = opts.cta.label; a.target = '_blank'; a.rel = 'noopener';
      d.appendChild(document.createElement('br')); d.appendChild(a);
    }
    body.appendChild(d); body.scrollTop = body.scrollHeight;
    return d;
  }
  function pushHist(role, content) { hist.push({ role: role, content: content }); hist = hist.slice(-20); try { localStorage.setItem('vxb_hist', JSON.stringify(hist)); } catch (e) {} }

  // render stored history on open
  function renderHistory() {
    if (hist.length === 0) {
      addMsg('assistant', "Hi! I'm VOXA Bot. Ask me any AI tool's price or free plan, compare two tools, or paste a website link and I'll audit it.");
      return;
    }
    addMsg('assistant', 'Welcome back — our last chat is below. Ask anything.');
    hist.forEach(function (m) { addMsg(m.role, m.content); });
  }

  // ---------- send ----------
  function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    addMsg('user', text);
    pushHist('user', text);
    input.value = '';
    busy = true;
    var wait = addMsg('assistant', '…');
    fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: hist, visitor: vid }) })
      .then(function (r) { return r.json().then(function (j) { return { s: r.status, j: j }; }); })
      .then(function (res) {
        var j = res.j || {};
        wait.remove();
        if (!j.ok) {
          var msg = j.message || j.error || 'Something went wrong. Please try again.';
          addMsg('assistant', msg); return;
        }
        var out = j.reply || '';
        if (j.cta) { addMsg('assistant', out, { cta: j.cta }); } else { addMsg('assistant', out); }
        pushHist('assistant', out);
        if (j.tools && j.tools.length) lastTools = j.tools.map(function (t) { return t.n; }).join(', ');
        if (j.usage) { usedCount = j.usage.used; }
        speak(out);
        busy = false;
      })
      .catch(function () { wait.remove(); addMsg('assistant', 'Network problem. Try again.'); busy = false; });
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });
  panel.querySelector('#vxb-chips').addEventListener('click', function (e) {
    var b = e.target.closest('.vxb-chip'); if (!b) return;
    var q = b.getAttribute('data-q');
    if (q === '__audit') { input.value = 'Audit '; input.focus(); return; }
    if (q === '__alert') { alertBox.classList.toggle('vxb-show'); if (alertBox.classList.contains('vxb-show')) emailIn.focus(); return; }
    send(q);
  });

  // ---------- price alert ----------
  panel.querySelector('#vxb-alert-btn').addEventListener('click', function () {
    var email = (emailIn.value || '').trim();
    if (!email) { emailIn.focus(); return; }
    fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'alert', email: email, tools: lastTools || 'AI tool price' }) })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        addMsg('assistant', j.ok ? (j.message || 'Done — price alert set.') : (j.error || 'That email address does not look right.'));
        if (j.ok) { alertBox.classList.remove('vxb-show'); emailIn.value = ''; }
      })
      .catch(function () { addMsg('assistant', 'Network problem. Try again.'); });
  });

  // ---------- voice in ----------
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { mic.style.display = 'none'; }
  else {
    mic.addEventListener('click', function () {
      if (listening) { try { recog.stop(); } catch (e) {} return; }
      try {
        recog = new SR();
        recog.lang = langSel.value || 'en-IN';
        recog.interimResults = true; recog.maxAlternatives = 1;
        var finalText = '';
        recog.onstart = function () { listening = true; mic.classList.add('on'); };
        recog.onresult = function (ev) {
          var t = '';
          for (var i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript;
          input.value = t; if (ev.results[ev.results.length - 1].isFinal) finalText = t;
        };
        recog.onerror = function () { listening = false; mic.classList.remove('on'); };
        recog.onend = function () {
          listening = false; mic.classList.remove('on');
          if (finalText.trim()) send(finalText.trim());
        };
        recog.start();
      } catch (e) { listening = false; mic.classList.remove('on'); }
    });
  }

  // ---------- open/close ----------
  var opened = false;
  function openPanel() {
    panel.classList.add('vxb-open');
    if (!opened) { opened = true; renderHistory(); }
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 60);
  }
  function closePanel() { panel.classList.remove('vxb-open'); if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) {} } }
  fab.addEventListener('click', function () { if (panel.classList.contains('vxb-open')) closePanel(); else openPanel(); });
  panel.querySelector('#vxb-close').addEventListener('click', closePanel);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel.classList.contains('vxb-open')) closePanel(); });
})();
