// 410 Gone for URLs that were removed from the site (old news, guides, notes, picks, dropped blog posts).
// Kept in sync with _redirects: anything not redirected any more and not on the site returns 410 here.
const EXACT = new Set(["/ai-stack-audit","/ai-stack-audit.html","/blog/business","/blog/marketing","/blog/technology","/guides","/guides.html","/guides/ai-phone-answering-cost","/guides/chatgpt-business-vs-plus","/home-preview-single-file.html","/how-we-test","/how-we-test.html","/news","/newsletter","/notes","/notes.html","/notes/chatgpt-free-plan-limits","/notes/n8n-free-plan-limits","/notes/zapier-free-plan-limits","/pricing","/pricing.html","/services/seo","/services/site-fix","/services/site-fix.html","/start","/start.html"]);
const PREFIX = ["/blog/api-key-leak-cost","/blog/backup-plan-small-business","/blog/business-money-order","/blog/cash-conversion-cycle","/blog/churn-math-subscription","/blog/cold-email-first-client","/blog/contact-form-silent-failure","/blog/discount-margin-math","/blog/domain-expiry-risk","/blog/email-authentication-spf-dkim-dmarc","/blog/email-marketing-small-list","/blog/first-hire-numbers","/blog/instagram-vs-pinterest","/blog/local-lead-generation","/blog/marketing-on-200-dollars","/blog/mobile-site-speed-cost","/blog/price-increase-arithmetic","/blog/referral-offer-maths","/blog/refund-rate-pricing-math","/blog/restaurant-failure-numbers","/blog/revenue-drop-plan","/blog/selling-in-dollars-from-india","/blog/small-business-cash-reserve","/blog/ten-thousand-start","/blog/two-factor-authentication-small-business","/blog/unpaid-invoice-sequence","/blog/what-an-hour-is-worth","/guides/","/news/","/notes/","/picks/"];

const GONE_HTML = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>410 Gone | VOXA</title></head><body style="font-family:system-ui,sans-serif;max-width:640px;margin:0 auto;padding:48px 20px;color:#0F1729"><h1 style="font-size:28px;margin:0 0 10px">This page is gone</h1><p style="color:#4A5568;line-height:1.6">The URL was removed from voxahq.in and is not coming back. Use the links below to find the current page.</p><p style="line-height:2"><a href="/">Home</a> · <a href="/tools">AI tools</a> · <a href="/compare/">Comparisons</a> · <a href="/price-guides/">Price guides</a> · <a href="/blog/">Blog</a></p></body></html>';

export async function onRequest(context) {
  try {
    const url = new URL(context.request.url);
    const path = url.pathname;
    const clean = path.replace(/\/+$/, '') || '/';
    if (clean === '/tools' && /search_term_string/i.test(url.search)) {
      return new Response(GONE_HTML, { status: 410, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
    if (EXACT.has(clean) || PREFIX.some((p) => clean === p.replace(/\/$/, '') || clean.startsWith(p))) {
      return new Response(GONE_HTML, { status: 410, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' } });
    }
  } catch (e) {}
  return context.next();
}
