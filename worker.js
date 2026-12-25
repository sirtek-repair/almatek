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

    if (!url.pathname.startsWith('/v0/')) {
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

    // Path format: {base}/{tableId}[/{recordId}]
    const parts = pathRest.split('/');
    const tableId = parts[1];
    const recordId = parts[2];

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
