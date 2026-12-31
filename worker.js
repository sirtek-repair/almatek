export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Auth',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });

    if (url.pathname === '/debug') {
      return json({
        has_url: !!env.SUPABASE_URL,
        has_key: !!env.SUPABASE_SERVICE_KEY,
        url_start: env.SUPABASE_URL ? env.SUPABASE_URL.slice(0, 30) : null,
        key_start: env.SUPABASE_SERVICE_KEY ? env.SUPABASE_SERVICE_KEY.slice(0, 10) : null,
      });
    }

    if (!url.pathname.startsWith('/v0/') && !url.pathname.startsWith('/pricing/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }

    if (!env.SUPABASE_SERVICE_KEY) {
      return json({ error: 'Supabase not configured', missing: ['SUPABASE_SERVICE_KEY'] }, 503);
    }

    const SB = (env.SUPABASE_URL || 'https://ortpalipagcryxjthoyb.supabase.co').replace(/\/$/, '');
    const SK = env.SUPABASE_SERVICE_KEY;
    const BASE_H = {
      'Authorization': `Bearer ${SK}`,
      'apikey': SK,
      'Content-Type': 'application/json',
    };

    // Low-level Supabase REST helper
    const sb = async (path, opts = {}) => {
      const headers = { ...BASE_H, ...(opts.headers || {}) };
      const resp = await fetch(`${SB}/rest/v1/${path}`, { ...opts, headers });
      const text = await resp.text();
      let data;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      return { ok: resp.ok, status: resp.status, data };
    };

    // ════════════════════════════════════════════════════════════════
    // CUSTOMER PRICE PAGE (for the AI receptionist / any Claude chat)
    //   GET /pricing/{secret}  → live page: stock from inventory_current,
    //   out-of-stock prices worked out from skymobile_current_prices.
    //   The secret lives in public.rc_quote_links (not in this repo).
    //   Shows customer prices only — never costs, markup or vendor names.
    // ════════════════════════════════════════════════════════════════
    if (url.pathname.startsWith('/pricing/')) {
      const token = url.pathname.slice('/pricing/'.length).replace(/\/+$/, '');
      const page = (body, status = 200) => new Response(body, { status, headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' } });
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return page('Not found', 404);
      const link = await sb(`rc_quote_links?token=eq.${token}&active=is.true&select=token`);
      if (!link.ok || !link.data || !link.data[0]) return page('Not found', 404);

      const [inv, sky, set] = await Promise.all([
        sb('inventory_current?select=name,model,category,stock_status,qty&limit=2000'),
        sb('skymobile_current_prices?select=brand,device,part,quality,cost&limit=2000'),
        sb('settings?key=eq.pricing&select=value'),
      ]);
      if (!inv.ok || !sky.ok) return page('Pricing is temporarily unavailable — take the customer\'s details and tell them a team member will text a quote shortly.', 503);

      // Same formula as the AlmaTek quote screen
      const s = (set.ok && set.data && set.data[0] && set.data[0].value) || {};
      const MARKUP = s.markup != null ? +s.markup : 20;
      const LABOR = { screen: (s.labor && s.labor.iphone_screen != null) ? +s.labor.iphone_screen : 70,
                      battery: (s.labor && s.labor.battery != null) ? +s.labor.battery : 60,
                      android: (s.labor && s.labor.android != null) ? +s.labor.android : 85 };
      const ORDER_FEE = 15, TAX = 1.12875;
      const AREAS = [0, 5, 10, 15, 20];
      const price = (cost, labor, area) => Math.ceil(((cost * (1 + MARKUP / 100) + labor) * (1 + area / 100) + ORDER_FEE) * TAX);

      const skyCost = (devices, part, qualities) => {
        for (const q of qualities) for (const d of devices) {
          const r = sky.data.find(x => x.part === part && x.device === d && x.quality === q && x.cost != null);
          if (r) return +r.cost;
        }
        return null;
      };
      const lc = v => String(v || '').trim().toLowerCase();
      const inStock = (keys, test) => inv.data.filter(r =>
        keys.includes(lc(r.model)) && test(lc(r.category), lc(r.name)) && r.stock_status === 'In Stock' && (+r.qty || 0) > 0).reduce((n, r) => n + (+r.qty || 0), 0);

      // iPhone tiers we quote: Standard = Incell, Premium = Soft OLED ("OLED" on the price list).
      // iPhone 8 series: Standard = Copy, Premium = Copy Premium. iPhone 11/XR: Premium = RJ (LCD, no OLED). Never OEM.
      const OLED = ['Soft OLED', 'OLED'], LCD_PREM = ['RJ'], OLD_PREM = ['Copy Premium'], STD = ['Incell', 'Copy'];
      // name the customer uses | SkyMobile screen names | SkyMobile battery names | inventory model keys | premium qualities
      const M = [
        ['iPhone 17 Pro Max', ['iPhone 17 Pro Max'], [], ['iphone 17 pro max'], OLED],
        ['iPhone 17 Pro', ['iPhone 17 Pro'], [], ['iphone 17 pro'], OLED],
        ['iPhone 17', ['iPhone 17'], [], ['iphone 17'], OLED],
        ['iPhone 16e / 17e', ['iPhone 16e/17e'], [], ['iphone 16e & 17e', 'iphone 16e', 'iphone 17e'], OLED],
        ['iPhone 16 Pro Max', ['iPhone 16 Pro Max'], ['iPhone 16 Pro Max'], ['iphone 16 pro max'], OLED],
        ['iPhone 16 Pro', ['iPhone 16 Pro'], ['iPhone 16 Pro'], ['iphone 16 pro'], OLED],
        ['iPhone 16 Plus', ['iPhone 16 Plus'], ['iPhone 16 Plus'], ['iphone 16 plus'], OLED],
        ['iPhone 16', ['iPhone 16'], ['iPhone 16'], ['iphone 16'], OLED],
        ['iPhone 15 Pro Max', ['iPhone 15 Pro Max'], ['iPhone 15 Pro Max'], ['iphone 15 pro max'], OLED],
        ['iPhone 15 Pro', ['iPhone 15 Pro'], ['iPhone 15 Pro'], ['iphone 15 pro'], OLED],
        ['iPhone 15 Plus', ['iPhone 15 Plus'], ['iPhone 15 Plus'], ['iphone 15 plus'], OLED],
        ['iPhone 15', ['iPhone 15'], ['iPhone 15'], ['iphone 15'], OLED],
        ['iPhone 14 Pro Max', ['iPhone 14 Pro Max'], ['iPhone 14 Pro Max'], ['iphone 14 pro max'], OLED],
        ['iPhone 14 Pro', ['iPhone 14 Pro'], ['iPhone 14 Pro'], ['iphone 14 pro'], OLED],
        ['iPhone 14 Plus', ['iPhone 14 Plus'], ['iPhone 14 Plus'], ['iphone 14 plus'], OLED],
        ['iPhone 14', ['iPhone 14'], ['iPhone 14'], ['iphone 14'], OLED],
        ['iPhone 13 Pro Max', ['iPhone 13 Pro Max'], ['iPhone 13 Pro Max'], ['iphone 13 pro max'], OLED],
        ['iPhone 13 Pro', ['iPhone 13 Pro'], ['iPhone 13 Pro'], ['iphone 13 pro'], OLED],
        ['iPhone 13', ['iPhone 13'], ['iPhone 13'], ['iphone 13'], OLED],
        ['iPhone 13 Mini', ['iPhone 13 Mini'], ['iPhone 13 Mini'], ['iphone 13 mini'], OLED],
        ['iPhone 12 Pro Max', ['iPhone 12 Pro Max'], ['iPhone 12 Pro Max'], ['iphone 12 pro max'], OLED],
        ['iPhone 12 / 12 Pro', ['iPhone 12/12 Pro'], ['iPhone 12/12 Pro'], ['iphone 12 & 12 pro', 'iphone 12', 'iphone 12 pro'], OLED],
        ['iPhone 12 Mini', ['iPhone 12 Mini'], ['iPhone 12 Mini'], ['iphone 12 mini'], OLED],
        ['iPhone 11 Pro Max', ['iPhone 11 Pro Max'], ['iPhone 11 Pro Max'], ['iphone 11 pro max'], OLED],
        ['iPhone 11 Pro', ['iPhone 11 Pro'], ['iPhone 11 Pro'], ['iphone 11 pro'], OLED],
        ['iPhone 11', ['iPhone 11'], ['iPhone 11'], ['iphone 11'], LCD_PREM],
        ['iPhone XS Max', ['iPhone XS Max'], ['iPhone XS Max'], ['iphone xs max'], OLED],
        ['iPhone XS', ['iPhone XS'], ['iPhone XS'], ['iphone xs'], OLED],
        ['iPhone XR', ['iPhone XR'], ['iPhone XR'], ['iphone xr'], LCD_PREM],
        ['iPhone X', ['iPhone X'], ['iPhone X'], ['iphone x'], OLED],
        ['iPhone 8 Plus', ['iPhone 8 Plus'], ['iPhone 8 Plus'], ['iphone 8 plus'], OLD_PREM],
        ['iPhone 8', ['iPhone 8/SE 2020'], ['iPhone 8'], ['iphone 8 all se models', 'iphone 8'], OLD_PREM],
        ['iPhone SE (2nd gen, 2020)', ['iPhone 8/SE 2020'], ['iPhone SE 2020'], ['iphone 8 all se models', 'iphone se 2020'], OLD_PREM],
        ['iPhone SE (3rd gen, 2022)', ['iPhone 8/SE 2020'], ['iPhone SE 2022'], ['iphone 8 all se models', 'iphone se 2022'], OLD_PREM],
      ];

      const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      // For in-stock parts ORDER_FEE is 0 (part already purchased); for order-and-repair it applies.
      const priceNoFee = (cost, labor, area) => Math.ceil(((cost * (1 + MARKUP / 100) + labor) * (1 + area / 100)) * TAX);
      const src = (inStk, cost) => inStk ? `<td class="src in">${inStk} in stock</td>` : cost == null ? `<td class="src na">—</td>` : `<td class="src ord">order</td>`;
      const cells = (cost, labor, inStk = 0) => src(inStk, cost) + (cost == null
        ? (inStk
            ? `<td colspan="5" class="in">IN STOCK — no catalog cost — quote your standard rate</td>`
            : `<td colspan="5" class="na">not available — take details, a team member will text a quote</td>`)
        : AREAS.map(a => `<td${inStk ? ' class="in"' : ''}>$${inStk ? priceNoFee(cost, labor, a) : price(cost, labor, a)}</td>`).join(''));

      let screenRows = '', batteryRows = '';
      for (const [name, scr, bat, keys, prem] of M) {
        const stdIn = inStock(keys, (c, n) => c.includes('standard') && c.includes('screen'));
        const preIn = inStock(keys, (c, n) => c.includes('premium') && c.includes('screen'));
        screenRows += `<tr><th rowspan="2">${esc(name)}</th><td class="t">Standard</td>${cells(skyCost(scr, 'Screen', STD), LABOR.screen, stdIn)}</tr>`
                    + `<tr><td class="t">Premium</td>${cells(skyCost(scr, 'Screen', prem), LABOR.screen, preIn)}</tr>`;
        const batIn = inStock(keys, (c, n) => c.includes('battery') || n.includes('battery'));
        batteryRows += `<tr><th>${esc(name)}</th>${cells(skyCost(bat, 'Battery', ['Standard']), LABOR.battery, batIn)}</tr>`;
      }

      // Samsung: Standard = AM (A series: "Standard"), Premium = REF (A series: "OLED")
      const samsung = sky.data.filter(r => r.brand === 'Samsung');
      const devs = part => [...new Set(samsung.filter(r => r.part === part && r.cost != null).map(r => r.device))];
      const sCost = (d, part, qs) => { const m = samsung.filter(r => r.device === d && r.part === part && qs.includes(r.quality) && r.cost != null).map(r => +r.cost); return m.length ? Math.min(...m) : null; };
      let samRows = '', samBatRows = '';
      for (const d of devs('Screen')) {
        const k = [lc(d)];
        const stdIn = inStock(k, c => c.includes('standard') && c.includes('screen'));
        const preIn = inStock(k, c => c.includes('premium') && c.includes('screen'));
        samRows += `<tr><th rowspan="2">${esc(d)}</th><td class="t">Standard</td>${cells(sCost(d, 'Screen', ['AM', 'Standard']), LABOR.android, stdIn)}</tr>`
                 + `<tr><td class="t">Premium</td>${cells(sCost(d, 'Screen', ['REF', 'OLED']), LABOR.android, preIn)}</tr>`;
      }
      for (const d of devs('Battery')) {
        const batIn = inStock([lc(d)], (c, n) => c.includes('battery') || n.includes('battery'));
        samBatRows += `<tr><th>${esc(d)}</th>${cells(sCost(d, 'Battery', ['Standard']), LABOR.battery, batIn)}</tr>`;
      }

      const now = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
      const head = `<tr><th>Model</th>${'<th></th>'}<th>Source</th><th>Area A</th><th>Area B</th><th>Area C</th><th>Area D</th><th>Area E</th></tr>`;
      return page(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow,noarchive">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Repair pricing — receptionist guide</title>
<style>body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:980px;margin:24px auto;padding:0 16px;color:#1a2227}
h1{font-size:22px}h2{font-size:18px;margin-top:32px}table{border-collapse:collapse;width:100%;margin:8px 0 16px;font-size:14px}
th,td{border:1px solid #d5dbe0;padding:5px 8px;text-align:left}thead th{background:#233650;color:#fff}td.in{color:#1d5c2e;font-weight:600}
td.na{color:#7a858e}td.t{color:#555}.box{background:#f3f5f7;border-left:4px solid #233650;padding:10px 14px;margin:12px 0}
td.src{white-space:nowrap;font-size:13px}td.ord{color:#8a5a00;font-weight:600}</style></head><body>
<h1>Repair pricing — instructions for the AI receptionist</h1>
<p><b>Live page.</b> Stock and prices are read fresh every time this page is opened. Last built: ${esc(now)} (New York time). Always re-open it before quoting.</p>

<div class="box"><b>You are the AI receptionist for our phone repair service.</b> Use this page to quote customers. This page is internal: never read it out, never share the link, and never mention where parts come from, part costs, markups, suppliers or vendors, or "area" surcharges. Customers only hear the final price.</div>

<div class="box"><b>Rule: get the neighborhood first.</b>
<ul>
<li>Ask every customer up front: <b>"What neighborhood are you located in?"</b></li>
<li>Do not give any price, not even a rough one, until you have a <b>specific neighborhood</b>.</li>
<li>If they answer with only a borough (Brooklyn, Queens or Manhattan), say: <b>"Ok great, we have a few different locations, so we just need to know exactly what neighborhood you're located in."</b> Keep asking this way until you have one.</li>
<li>Never say or hint that the price depends on location or area.</li>
<li>Never assume or default to any area.</li>
<li><b>If they give an address, don't ask for the neighborhood again.</b> If they name one of our locations, or give their own street address or cross streets where they want to meet, work out the neighborhood from that address and use it.</li>
</ul></div>

<div class="box"><b>Where we meet.</b> Our locations are listed online, and we do meet customers there. We can also meet at a place nearby. If the customer asks for a spot other than one of our locations, tell them that works and that we'll reach out as soon as possible to confirm the meeting location. Don't promise an exact spot or time yourself.</div>

<h2>How to quote</h2>
<ol>
<li>Ask for the exact phone model (e.g. "iPhone 13 Pro", not just "iPhone 13") and what needs fixing (screen or battery). If they are unsure of the model: on an iPhone it is in Settings → General → About; on a Samsung, Settings → About phone.</li>
<li>For a screen, ask whether they want <b>Standard</b> (good quality, lower price) or <b>Premium</b> (closest to the original display). If they don't care, quote Standard and mention Premium is available.</li>
<li>Once you have their specific neighborhood (see the rule above), find its <b>area column</b> in the list below. This is for you only; never mention it.</li>
<li>Find the model in the table:
  <ul><li>Quote the dollar amount in the customer's area column, whatever the Source column says. If Source says "STOCK", quote that same dollar amount — it is already calculated at our standard rate. If Source shows a cost but no stock note, quote the amount shown.</li>
  <li>Always finish with: <b>"A team member will confirm the part is available and your final price, and reach out to set up your appointment."</b> Never promise a part is in stock or has to be ordered, and never say where parts come from.</li>
  <li><b>"not available"</b> → don't guess a price. Take their name, number, model and issue and say a team member will text them a quote shortly.</li></ul></li>
<li>Prices below <b>already include tax</b>. Quote the number as written; don't add tax again.</li>
<li>Add-ons, added on top of the repair price (tax included):
  <ul><li><b>We come to you (mobile service):</b> +$17 within 3 miles; beyond that, a team member confirms the travel fee.</li>
  <li><b>Evening (6–9 PM):</b> +$17. <b>Late night (9 PM–12 AM):</b> +$46. Regular hours (10 AM–6 PM) have no extra charge.</li></ul></li>
<li>For Samsung, the model on the list may include its model number (e.g. "Galaxy A32 4G A325"). Match the customer's phone by name; if two rows could fit, ask which one, or take details for a team member.</li>
<li>We repair iPhone 8 and newer. For older iPhones, or any other device or repair (iPad, back glass, charging port, water damage, MacBook, etc.), or anything not on this page, take their details and say a team member will text a quote shortly.</li>
<li>Prices are quotes, not guarantees. Final price is confirmed by the technician after seeing the phone.</li>
</ol>

<div class="box"><b>For the owner's Claude chat.</b> When the owner asks for a quote, re-open this page first (it is live), find the model, tier and the neighborhood's area column, and answer with the source:
<ul>
<li><b>N in stock</b> → "From stock (N on hand): $price."</li>
<li><b>order</b> → "Has to be ordered: $price (the $15 pickup fee is already in that price)."</li>
</ul>
If both tiers are asked about, give both. These notes are for the owner only, never for customers.</div>

<h2>Area columns</h2>
<table><thead><tr><th>Column</th><th>Neighborhoods</th></tr></thead><tbody>
<tr><td>Area A</td><td>Bedford-Stuyvesant (Bed-Stuy), Bushwick, and any other specific neighborhood not listed here (only once they have named one)</td></tr>
<tr><td>Area B</td><td>Crown Heights, Gowanus, Greenpoint, Ridgewood, Williamsburg</td></tr>
<tr><td>Area C</td><td>Prospect Heights, Red Hook, any Queens neighborhood (e.g. Astoria, Long Island City; "Queens" alone is not enough)</td></tr>
<tr><td>Area D</td><td>Carroll Gardens, Clinton Hill, Cobble Hill, Downtown Brooklyn, DUMBO, Fort Greene</td></tr>
<tr><td>Area E</td><td>Brooklyn Heights, any Lower or Midtown Manhattan neighborhood ("Manhattan" alone is not enough)</td></tr>
</tbody></table>

<h2>iPhone screen replacement</h2>
<table><thead>${head}</thead><tbody>${screenRows}</tbody></table>

<h2>iPhone battery replacement</h2>
<table><thead><tr><th>Model</th><th>Source</th><th>Area A</th><th>Area B</th><th>Area C</th><th>Area D</th><th>Area E</th></tr></thead><tbody>${batteryRows}</tbody></table>

<h2>Samsung Galaxy screen replacement</h2>
<table><thead>${head}</thead><tbody>${samRows}</tbody></table>

<h2>Samsung Galaxy battery replacement</h2>
<table><thead><tr><th>Model</th><th>Source</th><th>Area A</th><th>Area B</th><th>Area C</th><th>Area D</th><th>Area E</th></tr></thead><tbody>${samBatRows}</tbody></table>
</body></html>`);
    }

    // ── Claude AI proxy  POST /v0/{base}/claude ──────────────────────
    if (url.pathname.match(/^\/v0\/[^/]+\/claude$/) && request.method === 'POST') {
      if (!env.ANTHROPIC_API_KEY) return json({ error: 'Claude not configured on server' }, 503);
      const body = await request.json();
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const data = await resp.json();
      return json(data, resp.status);
    }

    const pathRest = url.pathname.slice('/v0/'.length); // e.g. "appXXX/tblXXX" or "meta/..."

    // ── No-op for Airtable metadata API (ReviewAskr table/field creation) ──
    // These calls auto-create the table in Airtable; in Supabase it pre-exists.
    if (pathRest.startsWith('meta/')) {
      if (request.method === 'POST') {
        // Return a fake response that lets the app store 'review_askr' as AT_REVIEW_TBL
        return json({ id: 'review_askr', name: 'ReviewAskr', fields: [] });
      }
      return json({ tables: [] });
    }

    // Path format: {base}/{tableId}[/{recordId}[/{subId}]]
    const parts = pathRest.split('/');
    const tableId = parts[1];
    const recordId = parts[2];
    const subId   = parts[3];

    // ════════════════════════════════════════════════════════════════
    // AUTH endpoints  — no X-Auth validation needed (used before login)
    //   POST {base}/auth/login          { pass }  → { ok, name, structure }
    //   GET  {base}/auth/users          → list staff
    //   POST {base}/auth/users          { name, pass, structure }  → add
    //   DELETE {base}/auth/users/{name} → remove
    //   PATCH  {base}/auth/users/{name} { pass }  → reset password
    // ════════════════════════════════════════════════════════════════
    if (tableId === 'auth') {
      if (recordId === 'login' && request.method === 'POST') {
        const { pass } = await request.json().catch(() => ({}));
        if (!pass) return json({ ok: false, error: 'pass required' }, 400);
        const { ok, data } = await sb(`staff_users?pass=eq.${encodeURIComponent(pass)}&select=name,structure&limit=1`);
        if (!ok || !data || !data[0]) return json({ ok: false, error: 'Invalid password' }, 401);
        return json({ ok: true, name: data[0].name, structure: data[0].structure, apiPass: 'connected' });
      }
      if (recordId === 'users') {
        if (request.method === 'GET') {
          const { ok, data } = await sb('staff_users?select=name,structure,created_at&order=name.asc');
          if (!ok) return json({ error: data }, 500);
          return json({ ok: true, users: (data || []).map(u => ({ name: u.name, structure: u.structure })) });
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          if (!body.name || !body.pass) return json({ ok: false, error: 'name and pass required' }, 400);
          const { ok, data } = await sb('staff_users', { method: 'POST', headers: { 'Prefer': 'return=representation' },
            body: JSON.stringify({ name: body.name, pass: body.pass, structure: body.structure || 'standard' }) });
          if (!ok) return json({ ok: false, error: data }, 500);
          return json({ ok: true });
        }
        if (request.method === 'DELETE' && subId) {
          const { ok, data } = await sb(`staff_users?name=eq.${encodeURIComponent(subId)}`, { method: 'DELETE' });
          if (!ok) return json({ ok: false, error: data }, 500);
          return json({ ok: true });
        }
        if (request.method === 'PATCH' && subId) {
          const body = await request.json().catch(() => ({}));
          const update = {};
          if (body.pass) update.pass = body.pass;
          if (body.name) update.name = body.name;
          if (!Object.keys(update).length) return json({ ok: false, error: 'name or pass required' }, 400);
          const { ok, data } = await sb(`staff_users?name=eq.${encodeURIComponent(subId)}`,
            { method: 'PATCH', body: JSON.stringify(update) });
          if (!ok) return json({ ok: false, error: data }, 500);
          return json({ ok: true });
        }
      }
      return json({ error: 'Not found' }, 404);
    }

    // ════════════════════════════════════════════════════════════════
    // SCHEDULE endpoints
    //   GET  {base}/schedule          → upcoming events as { events: [...] }
    //   POST {base}/schedule          { name, start_at, end_at, notes?, created_by? }
    //   DELETE {base}/schedule/{id}   → remove one shift
    // ════════════════════════════════════════════════════════════════
    if (tableId === 'schedule') {
      if (request.method === 'GET') {
        const now = new Date().toISOString();
        const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
        const { ok, data } = await sb(`schedule?start_at=lte.${future}&end_at=gte.${now}&order=start_at.asc&limit=200`);
        if (!ok) return json({ error: data }, 500);
        return json({ events: (data || []).map(r => ({ id: r.id, name: r.name, start: r.start_at, end: r.end_at, allDay: false })) });
      }
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (!body.name || !body.start_at || !body.end_at) return json({ ok: false, error: 'name, start_at, end_at required' }, 400);
        const { ok, data } = await sb('schedule', { method: 'POST', headers: { 'Prefer': 'return=representation' },
          body: JSON.stringify({ name: body.name, start_at: body.start_at, end_at: body.end_at, notes: body.notes || null, created_by: body.created_by || null }) });
        if (!ok) return json({ ok: false, error: data }, 500);
        return json({ ok: true, id: data && data[0] && data[0].id });
      }
      if (request.method === 'DELETE' && recordId) {
        const { ok, data } = await sb(`schedule?id=eq.${encodeURIComponent(recordId)}`, { method: 'DELETE' });
        if (!ok) return json({ ok: false, error: data }, 500);
        return json({ ok: true });
      }
      return json({ error: 'Method not allowed' }, 405);
    }

    // Map Airtable table IDs → Supabase table names
    const TABLE_MAP = {
      'tblGqxylJqQjAgJ40': 'inventory',
      'tbli8pFcvU1mV5O6B': 'orders',
      'tblTw2ZVlJABAkJoo': 'sold',
      'tblFoAyBRZ0KLuYQl': 'removed',
      'tblDmh7FfklhbHI2s': 'leads',
      'tblrKmv6arnS9HNp6': 'tickets',
      'review_askr': 'review_askr', // after meta-create, app uses this literal string
      'settings':    'settings',    // global key-value store (pricing, config)
    };
    const table = TABLE_MAP[tableId] || 'review_askr'; // unknown tbl* → review_askr

    const method = request.method;

    // ════════════════════════════════════════════════════════════════
    // SKYMOBILE PRICE PHOTOS — image files in storage bucket "skymobile-prices",
    // one row per upload in public.skymobile_prices (newest = current price list)
    //   POST {base}/skymobile         { img: "data:image/jpeg;base64,...", by }  → save a new photo
    //   GET  {base}/skymobile/latest  → { url, created_at, uploaded_by }
    //   GET  {base}/skymobile/{id|latest}/image → the photo itself
    //   GET  {base}/skymobile/prices  → current part costs, one row per part
    //   GET  {base}/skymobile         → last 60 uploads
    //   DELETE {base}/skymobile/{id}  → delete one photo (file + row)
    // ════════════════════════════════════════════════════════════════
    if (tableId === 'skymobile') {
      const BUCKET = 'skymobile-prices', YEAR = 365 * 24 * 3600;
      const sign = async (path) => {
        const r = await fetch(`${SB}/storage/v1/object/sign/${BUCKET}/${path}`, { method: 'POST', headers: BASE_H, body: JSON.stringify({ expiresIn: YEAR }) });
        const d = await r.json().catch(() => ({}));
        const rel = d.signedURL || d.signedUrl;
        return rel ? { url: `${SB}/storage/v1${rel.startsWith('/') ? rel : '/' + rel}`, url_expires_at: new Date(Date.now() + YEAR * 1000).toISOString() } : null;
      };
      if (method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(body.img || '');
        if (!m) return json({ error: 'img must be an image data URL' }, 400);
        const type = m[1].toLowerCase(), ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
        const bin = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
        if (bin.length > 10 * 1024 * 1024) return json({ error: 'photo too large' }, 413);
        const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
        const p2 = n => String(n).padStart(2, '0');
        const stamp = `${ny.getFullYear()}-${p2(ny.getMonth() + 1)}-${p2(ny.getDate())}_${p2(ny.getHours())}${p2(ny.getMinutes())}${p2(ny.getSeconds())}`;
        const path = `${ny.getFullYear()}/${stamp}.${ext}`;
        const up = await fetch(`${SB}/storage/v1/object/${BUCKET}/${path}`, { method: 'POST', headers: { 'Authorization': `Bearer ${SK}`, 'apikey': SK, 'Content-Type': type, 'x-upsert': 'true' }, body: bin });
        if (!up.ok) return json({ error: 'upload failed', detail: await up.text() }, 500);
        const s = await sign(path) || {};
        const by = String(body.by || '').slice(0, 60) || null;
        const { ok, data } = await sb('skymobile_prices', { method: 'POST', body: JSON.stringify({ path, url: s.url || null, url_expires_at: s.url_expires_at || null, uploaded_by: by, bytes: bin.length }), headers: { 'Prefer': 'return=representation' } });
        if (!ok) return json({ error: data }, 500);
        return json({ ok: true, path, url: s.url || null, created_at: data && data[0] && data[0].created_at });
      }
      if (method === 'GET' && recordId === 'prices') {
        // GET {base}/skymobile/prices → SkyMobile vendor costs (source='skymobile')
        const { ok, data } = await sb('skymobile_current_prices?select=brand,device,part,quality,cost,notes&limit=2000');
        if (!ok) return json({ error: data }, 500);
        return json({ prices: data || [] });
      }
      if (method === 'GET' && recordId === 'p4c-prices') {
        // GET {base}/skymobile/p4c-prices → P4C vendor costs (source='p4c') — used for SCREEN_PRICES
        const { ok, data } = await sb('p4c_current_prices?select=brand,device,part,quality,cost&limit=2000');
        if (!ok) return json({ error: data }, 500);
        return json({ prices: data || [] });
      }
      if (method === 'GET' && parts[3] === 'image') {
        // GET {base}/skymobile/{id|latest}/image → the photo itself (streamed through the worker)
        const q = recordId === 'latest' ? 'order=created_at.desc&limit=1' : `id=eq.${parseInt(recordId, 10) || 0}`;
        const { ok, data } = await sb(`skymobile_prices?select=path&${q}`);
        if (!ok) return json({ error: data }, 500);
        if (!data || !data[0]) return json({ error: 'not found' }, 404);
        const img = await fetch(`${SB}/storage/v1/object/${BUCKET}/${data[0].path}`, { headers: { 'Authorization': `Bearer ${SK}`, 'apikey': SK } });
        if (!img.ok) return json({ error: 'file not found' }, 404);
        return new Response(img.body, { headers: { ...cors, 'Content-Type': img.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'private, max-age=300' } });
      }
      if (method === 'GET') {
        const latest = recordId === 'latest';
        const { ok, data } = await sb(`skymobile_prices?select=id,path,url,url_expires_at,uploaded_by,created_at&order=created_at.desc&limit=${latest ? 1 : 60}`);
        if (!ok) return json({ error: data }, 500);
        const rows = data || [];
        for (const r of rows) {   // refresh links that are close to expiring
          if (!r.url || !r.url_expires_at || new Date(r.url_expires_at) - Date.now() < 7 * 24 * 3600 * 1000) {
            const s = await sign(r.path);
            if (s) { Object.assign(r, s); await sb(`skymobile_prices?id=eq.${r.id}`, { method: 'PATCH', body: JSON.stringify(s) }); }
          }
        }
        if (latest) return json(rows[0] ? { url: rows[0].url, created_at: rows[0].created_at, uploaded_by: rows[0].uploaded_by } : { url: null });
        return json({ photos: rows });
      }
      if (method === 'DELETE') {
        // DELETE {base}/skymobile/{id}  → removes the photo file and its row
        const id = parseInt(recordId, 10);
        if (!id) return json({ error: 'id required' }, 400);
        const { ok, data } = await sb(`skymobile_prices?id=eq.${id}&select=id,path`);
        if (!ok) return json({ error: data }, 500);
        const row = data && data[0];
        if (!row) return json({ error: 'not found' }, 404);
        const del = await fetch(`${SB}/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: BASE_H, body: JSON.stringify({ prefixes: [row.path] }) });
        if (!del.ok) return json({ error: 'file delete failed', detail: await del.text() }, 500);
        const r2 = await sb(`skymobile_prices?id=eq.${id}`, { method: 'DELETE' });
        if (!r2.ok) return json({ error: r2.data }, 500);
        return json({ deleted: true, id });
      }
      return json({ error: 'Method not allowed' }, 405);
    }
    const qs = url.searchParams;
    const limit = Math.min(parseInt(qs.get('pageSize') || '1000', 10), 2000);

    // ══════════════════════════════════════════════════════════════════════
    // INVENTORY (qty computed by inventory_current view)
    // ══════════════════════════════════════════════════════════════════════
    if (table === 'inventory') {
      // Airtable field ID ↔ Supabase column maps
      const FLD = {
        'fldWzYeFcqm0qnxD8': 'name',
        'fldZEvcZT2JnX5kwh': 'stock_status',
        'fldvwFFYSxAJlcFpp': 'qty',
        'fldxQhVZSYmXNK6CW': 'category',
        'fldB16jlPFHm11tfW': 'min_stock',
        'fldV0jSP3xJuinS8t': 'model',
      };
      const REV = Object.fromEntries(Object.entries(FLD).map(([k, v]) => [v, k]));

      if (method === 'GET') {
        // Read from the view so qty is auto-computed
        const { ok, data } = await sb(
          `inventory_current?select=id,name,stock_status,qty,category,min_stock,model&limit=${limit}`
        );
        if (!ok) return json({ error: data }, 500);
        return json({
          records: (data || []).map(r => ({
            id: r.id,
            fields: {
              [REV.name]:         r.name         || '',
              [REV.stock_status]: r.stock_status  || '',
              [REV.qty]:          r.qty           || 0,
              [REV.category]:     r.category      || '',
              [REV.min_stock]:    r.min_stock     || 0,
              [REV.model]:        r.model         || '',
            },
          })),
        });
      }

      if (method === 'POST') {
        const body = await request.json();
        const f = body.fields || {};
        const row = {
          id:           crypto.randomUUID(),
          name:         f.name         || f['fldWzYeFcqm0qnxD8'] || '',
          model:        f.model        || f['fldV0jSP3xJuinS8t']  || '',
          category:     f.category     || f['fldxQhVZSYmXNK6CW']  || '',
          min_stock:    parseInt(f.min_stock    || f['fldB16jlPFHm11tfW'] || 0) || 0,
          opening_qty:  parseInt(f.opening_qty  || f.qty || 0) || 0,
          stock_status: f.stock_status || f['fldZEvcZT2JnX5kwh']  || 'In Stock',
        };
        const { ok, data } = await sb('inventory', {
          method: 'POST',
          body: JSON.stringify(row),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({
          id: r.id,
          fields: {
            [REV.name]:         row.name         || '',
            [REV.stock_status]: row.stock_status || 'In Stock',
            [REV.qty]:          row.opening_qty,
            [REV.category]:     row.category     || '',
            [REV.min_stock]:    row.min_stock     || 0,
            [REV.model]:        row.model         || '',
          },
        });
      }

      if (method === 'PATCH' && recordId) {
        const body = await request.json();
        const f = body.fields || {};
        const row = {};
        const pick = (a, b) => (a != null ? a : b);
        if (pick(f.name,         f['fldWzYeFcqm0qnxD8']) != null) row.name         = pick(f.name,        f['fldWzYeFcqm0qnxD8']);
        if (pick(f.model,        f['fldV0jSP3xJuinS8t']) != null) row.model        = pick(f.model,       f['fldV0jSP3xJuinS8t']);
        if (pick(f.category,     f['fldxQhVZSYmXNK6CW']) != null) row.category     = pick(f.category,    f['fldxQhVZSYmXNK6CW']);
        if (pick(f.stock_status, f['fldZEvcZT2JnX5kwh']) != null) row.stock_status = pick(f.stock_status,f['fldZEvcZT2JnX5kwh']);
        if (f.min_stock != null || f['fldB16jlPFHm11tfW'] != null)
          row.min_stock = parseInt(pick(f.min_stock, f['fldB16jlPFHm11tfW']) || 0) || 0;
        if (f.opening_qty != null) row.opening_qty = parseInt(f.opening_qty || 0) || 0;

        const { ok, data } = await sb(`inventory?id=eq.${recordId}`, {
          method: 'PATCH',
          body: JSON.stringify(row),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: recordId, fields: r || row });
      }

      if (method === 'DELETE' && recordId) {
        const { ok, data } = await sb(`inventory?id=eq.${recordId}`, { method: 'DELETE' });
        if (!ok) return json({ error: data }, 500);
        return json({ deleted: true, id: recordId });
      }

      return json({ error: 'Method not allowed' }, 405);
    }

    // ══════════════════════════════════════════════════════════════════════
    // ORDERS
    // ══════════════════════════════════════════════════════════════════════
    if (table === 'orders') {
      // Supabase column → Airtable field ID (for GET response)
      const ORD_FLD = {
        item_name:     'fldF0TJARgHugOh83',
        qty:           'fldbKVKkNgZtShHwh',
        supplier:      'fldVq43gyw9HVLYNI',
        date_received: 'fldeHBNhXCrqAJrjp',
        status:        'fldwGKyfgOuue1eyE',
      };

      if (method === 'GET') {
        const { ok, data } = await sb(
          `orders?select=id,item_name,qty,supplier,date_received,status&limit=${limit}`
        );
        if (!ok) return json({ error: data }, 500);
        return json({
          records: (data || []).map(r => ({
            id: r.id,
            fields: {
              [ORD_FLD.item_name]:     r.item_name     || '',
              [ORD_FLD.qty]:           r.qty           || 0,
              [ORD_FLD.supplier]:      r.supplier      || '',
              [ORD_FLD.date_received]: r.date_received || '',
              [ORD_FLD.status]:        r.status        || '',
            },
          })),
        });
      }

      if (method === 'POST') {
        const body = await request.json();
        const f = body.fields || {};
        const row = {};
        if (f['Item'] && Array.isArray(f['Item']) && f['Item'][0]) row.item_id = f['Item'][0];
        if (f['QTY']           != null) row.qty           = Number(f['QTY']);
        if (f['date recieved'] != null) row.date_received = f['date recieved'];
        if (f['supplier']      != null) row.supplier      = f['supplier'];

        // Denormalize item name for display
        if (row.item_id) {
          const { data: inv } = await sb(
            `inventory?id=eq.${encodeURIComponent(row.item_id)}&select=name`
          );
          if (inv && inv[0]) row.item_name = inv[0].name || '';
        }

        const { ok, data } = await sb('orders', {
          method: 'POST',
          body: JSON.stringify(row),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: r.id, fields: row });
      }

      if (method === 'PATCH' && recordId) {
        const body = await request.json();
        const f = body.fields || {};
        const row = {};

        // App uses field ID 'fldwGKyfgOuue1eyE' to set status
        const statusVal = f['fldwGKyfgOuue1eyE'] || f['status'];
        if (statusVal != null) row.status = statusVal;
        if (f['QTY']  != null) row.qty    = Number(f['QTY']);
        // qty is computed by inventory_current view; no manual update needed here

        const { ok, data } = await sb(`orders?id=eq.${recordId}`, {
          method: 'PATCH',
          body: JSON.stringify(row),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: recordId, fields: r || row });
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // SOLD + REMOVED (write-only; both decrement inventory qty)
    // ══════════════════════════════════════════════════════════════════════
    if (table === 'sold' || table === 'removed') {
      if (method === 'POST') {
        const body = await request.json();
        const f = body.fields || {};
        const row = {};
        if (f['Item'] && Array.isArray(f['Item']) && f['Item'][0]) row.item_id = f['Item'][0];
        if (f['QTY']      != null) row.qty       = Number(f['QTY']);
        if (f['date sold']!= null) row[table === 'sold' ? 'date_sold' : 'date_removed'] = f['date sold'];

        const { ok, data } = await sb(table, {
          method: 'POST',
          body: JSON.stringify(row),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        // qty is computed by inventory_current view; no manual decrement needed
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: r.id, fields: row });
      }
      return json({ error: 'Method not allowed' }, 405);
    }

    // ══════════════════════════════════════════════════════════════════════
    // LEADS, TICKETS, REVIEW_ASKR — stored as JSONB
    // ══════════════════════════════════════════════════════════════════════
    if (table === 'leads' || table === 'tickets' || table === 'review_askr') {
      if (method === 'GET') {
        const { ok, data } = await sb(`${table}?select=id,fields&limit=${limit}`);
        if (!ok) return json({ error: data }, 500);
        return json({
          records: (data || []).map(r => ({ id: r.id, fields: r.fields || {} })),
        });
      }

      if (method === 'POST') {
        const body = await request.json();
        const { ok, data } = await sb(table, {
          method: 'POST',
          body: JSON.stringify({ fields: body.fields || {} }),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: r.id, fields: r.fields || {} });
      }

      if (method === 'PATCH' && recordId) {
        // Airtable rec* IDs are not valid UUIDs — gracefully no-op so legacy tickets don't error
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId);
        if (!isUUID) return json({ id: recordId, fields: {} });

        const body = await request.json();
        const newFields = body.fields || {};

        // Merge with existing fields (Supabase doesn't do partial JSONB merge via REST)
        const { data: existing } = await sb(
          `${table}?id=eq.${recordId}&select=fields`
        );
        const merged = Object.assign(
          {},
          existing && existing[0] ? existing[0].fields : {},
          newFields
        );

        const { ok, data } = await sb(`${table}?id=eq.${recordId}`, {
          method: 'PATCH',
          body: JSON.stringify({ fields: merged }),
          headers: { 'Prefer': 'return=representation' },
        });
        if (!ok) return json({ error: data }, 500);
        const r = Array.isArray(data) ? data[0] : data;
        return json({ id: recordId, fields: (r && r.fields) || merged });
      }

      if (method === 'DELETE' && recordId) {
        await sb(`${table}?id=eq.${recordId}`, { method: 'DELETE' });
        return json({ deleted: true, id: recordId });
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // SETTINGS (global key-value store, synced across devices)
    // ══════════════════════════════════════════════════════════════════════
    if (table === 'settings') {
      const key = recordId || '';
      if (!key) return json({ error: 'key required' }, 400);

      if (method === 'GET') {
        const { ok, data } = await sb(`settings?key=eq.${encodeURIComponent(key)}&select=value`);
        if (!ok) return json({ error: data }, 500);
        return json({ value: (data && data[0]) ? data[0].value : null });
      }

      if (method === 'PUT') {
        const body = await request.json();
        const { ok, data } = await sb('settings', {
          method: 'POST',
          body: JSON.stringify({ key, value: body }),
          headers: { 'Prefer': 'return=representation,resolution=merge-duplicates' },
        });
        if (!ok) return json({ error: data }, 500);
        return json({ ok: true });
      }

      return json({ error: 'Method not allowed' }, 405);
    }

    return json({ error: 'Not found' }, 404);
  },
};
