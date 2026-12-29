import { makeHandler, json, err, html, esc, now, readJson, v, currentUser, rateLimit, slugify, HttpError, log , emailEnabled, sendEmail } from './core.js';

const PLANS = {
  free: { name: 'Free', price: 0, limits: { monitors: 5, min_interval: 5, pages: 1 }, features: ['5 monitors', 'Checks every 5 minutes', '1 public status page', 'Email and webhook alerts', '7 days of check history', 'Status badge for your site', 'Notices on your status page'] },
  pro: { name: 'Pro', price: 299, popular: true, limits: { monitors: 30, min_interval: 1, pages: 5 }, features: ['30 monitors', 'Checks every minute', '5 status pages', 'Keyword checks', 'Priority support'] },
  business: { name: 'Business', price: 799, limits: { monitors: 100, min_interval: 1, pages: 20 }, features: ['100 monitors', 'Checks every minute', '20 status pages', 'Everything in Pro', 'Uptime reports for clients'] },
};
const lim = (u) => PLANS[u.plan]?.limits || PLANS.free.limits;
const today = (ts = now()) => new Date(ts * 1000).toISOString().slice(0, 10);

async function auth(env, req) {
  const u = await currentUser(env, req);
  if (!u) throw new HttpError(401, 'Please log in');
  return u;
}
async function ownMonitor(env, u, id) {
  const m = await env.DB.prepare('SELECT * FROM monitors WHERE id = ? AND user_id = ?').bind(id, u.id).first();
  if (!m) throw new HttpError(404, 'Monitor not found');
  return m;
}
function monitorInput(b, u, partial = false) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = v.str(b.name, 'Name', 1, 80);
  if (!partial || b.url !== undefined) out.url = v.url(b.url, 'Website address');
  if (!partial || b.interval_min !== undefined) {
    const i = v.int(b.interval_min ?? lim(u).min_interval, 'Check interval', 1, 60);
    if (i < lim(u).min_interval) throw new HttpError(402, `Your plan checks every ${lim(u).min_interval} minutes at most. Upgrade for 1-minute checks.`);
    out.interval_min = i;
  }
  if (b.expected_status !== undefined) out.expected_status = b.expected_status === '' || b.expected_status === null ? null : v.int(b.expected_status, 'Expected status', 100, 599);
  if (b.keyword !== undefined) {
    out.keyword = v.optStr(b.keyword, 100) || null;
    if (out.keyword && u.plan === 'free') throw new HttpError(402, 'Keyword checks are on the Pro plan');
  }
  if (b.paused !== undefined) out.paused = b.paused ? 1 : 0;
  return out;
}

// ---- Checking ----
export async function runCheck(m) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(m.url, { method: 'GET', redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': 'NadiUptimeBot/1.0 (+uptime monitor)' }, cf: { cacheTtl: 0 } });
    const latency = Date.now() - started;
    let ok = m.expected_status ? r.status === m.expected_status : r.status >= 200 && r.status < 400;
    let error = ok ? null : `Got HTTP ${r.status}`;
    if (ok && m.keyword) {
      const body = (await r.text()).slice(0, 500000);
      if (!body.includes(m.keyword)) { ok = false; error = `Keyword "${m.keyword}" not found`; }
    } else { await r.body?.cancel(); }
    return { ok, status_code: r.status, latency_ms: latency, error };
  } catch (e) {
    return { ok: false, status_code: null, latency_ms: Date.now() - started, error: e.name === 'AbortError' ? 'Timed out after 10 seconds' : `Could not connect: ${e.message}`.slice(0, 200) };
  } finally { clearTimeout(timer); }
}

async function recordCheck(env, m, r, ts = now()) {
  const failCount = r.ok ? 0 : m.fail_count + 1;
  const newStatus = r.ok ? 'up' : failCount >= 2 || m.status === 'pending' ? 'down' : m.status;
  const stmts = [
    env.DB.prepare('INSERT INTO checks (monitor_id, ts, ok, status_code, latency_ms, error) VALUES (?, ?, ?, ?, ?, ?)').bind(m.id, ts, r.ok ? 1 : 0, r.status_code, r.latency_ms, r.error),
    env.DB.prepare(`INSERT INTO daily_stats (monitor_id, day, total, ok, latency_sum) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT(monitor_id, day) DO UPDATE SET total = total + 1, ok = ok + excluded.ok, latency_sum = latency_sum + excluded.latency_sum`).bind(m.id, today(ts), r.ok ? 1 : 0, r.latency_ms || 0),
    env.DB.prepare('UPDATE monitors SET status = ?, fail_count = ?, last_checked = ?, last_latency = ?, last_error = ? WHERE id = ?').bind(newStatus, failCount, ts, r.latency_ms, r.error, m.id),
  ];
  let change = null;
  if (newStatus === 'down' && m.status !== 'down') {
    change = 'down';
    stmts.push(env.DB.prepare('INSERT INTO incidents (monitor_id, started_at, cause) VALUES (?, ?, ?)').bind(m.id, ts, r.error));
  } else if (newStatus === 'up' && m.status === 'down') {
    change = 'up';
    stmts.push(env.DB.prepare('UPDATE incidents SET resolved_at = ? WHERE monitor_id = ? AND resolved_at IS NULL').bind(ts, m.id));
  }
  await env.DB.batch(stmts);
  return { status: newStatus, change };
}

async function sendAlert(env, m, change, r) {
  const s = await env.DB.prepare('SELECT * FROM alert_settings WHERE user_id = ?').bind(m.user_id).first();
  const u = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(m.user_id).first();
  const text = change === 'down' ? `🔴 ${m.name} is DOWN (${m.url}): ${r.error || 'check failed'}` : `🟢 ${m.name} is back UP (${m.url}), ${r.latency_ms} ms`;
  const jobs = [];
  if (s?.webhook_url) jobs.push(fetch(s.webhook_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text, monitor: { id: m.id, name: m.name, url: m.url }, status: change }) }));
  const to = s?.email || u?.email;
  if (to && emailEnabled(env)) jobs.push(sendEmail(env, { fromName: 'Nadi', to, subject: text.slice(0, 120), text: `${text}\n\nTime: ${new Date().toUTCString()}\n\nManage alerts in your Nadi dashboard: https://nadi.c2cv.com/app` }));
  const res = await Promise.allSettled(jobs);
  log({ msg: 'alert', monitor: m.id, change, sent: res.filter((x) => x.status === 'fulfilled').length, total: jobs.length });
}

async function scheduled(event, env, ctx) {
  const t = now();
  const due = (await env.DB.prepare(
    `SELECT * FROM monitors WHERE paused = 0 AND (last_checked IS NULL OR last_checked + interval_min * 60 <= ?) ORDER BY last_checked ASC NULLS FIRST LIMIT 40`
  ).bind(t + 15).all()).results;
  const results = await Promise.allSettled(due.map(async (m) => {
    const r = await runCheck(m);
    const { change } = await recordCheck(env, m, r, t);
    if (change) await sendAlert(env, m, change, r);
  }));
  const failed = results.filter((x) => x.status === 'rejected');
  if (failed.length) log({ level: 'error', msg: 'cron check errors', n: failed.length, first: String(failed[0].reason) });
  if (new Date().getUTCMinutes() === 0) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM checks WHERE ts < ?').bind(t - 7 * 86400),
      env.DB.prepare('DELETE FROM daily_stats WHERE day < ?').bind(today(t - 95 * 86400)),
      env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(t - 86400),
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    ]);
  }
  log({ msg: 'cron', checked: due.length, ms: Date.now() - t * 1000 });
}

// ---- Status page ----
async function pageData(env, slug) {
  const pg = await env.DB.prepare('SELECT * FROM status_pages WHERE slug = ?').bind(slug).first();
  if (!pg) return null;
  const ids = JSON.parse(pg.monitor_ids || '[]').map(Number).filter(Boolean).slice(0, 50);
  let monitors = [];
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    monitors = (await env.DB.prepare(`SELECT id, name, status, last_checked FROM monitors WHERE user_id = ? AND id IN (${ph})`).bind(pg.user_id, ...ids).all()).results;
    const stats = (await env.DB.prepare(`SELECT monitor_id, day, total, ok FROM daily_stats WHERE monitor_id IN (${ph}) AND day >= ?`).bind(...ids, today(now() - 89 * 86400)).all()).results;
    const incidents = (await env.DB.prepare(`SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE i.monitor_id IN (${ph}) AND i.started_at > ? ORDER BY i.started_at DESC LIMIT 10`).bind(...ids, now() - 30 * 86400).all()).results;
    monitors = monitors.map((m) => {
      const days = [];
      let tot = 0, okk = 0;
      for (let i = 89; i >= 0; i--) {
        const d = today(now() - i * 86400);
        const s = stats.find((x) => x.monitor_id === m.id && x.day === d);
        if (s) { tot += s.total; okk += s.ok; }
        days.push({ day: d, pct: s ? Math.round((s.ok / s.total) * 10000) / 100 : null });
      }
      return { ...m, days, uptime: tot ? Math.round((okk / tot) * 10000) / 100 : null };
    });
    return { page: pg, monitors, incidents };
  }
  return { page: pg, monitors, incidents: [] };
}
function statusHtml(d) {
  const allUp = d.monitors.every((m) => m.status === 'up');
  const anyDown = d.monitors.some((m) => m.status === 'down');
  const banner = !d.monitors.length ? ['No services added yet', '#64748b'] : anyDown ? ['Some systems are down', '#dc2626'] : allUp ? ['All systems operational', '#059669'] : ['Checking systems…', '#64748b'];
  const color = (p) => p === null ? '#e2e8f0' : p >= 99.5 ? '#10b981' : p >= 95 ? '#f59e0b' : '#ef4444';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.page.title)} status</title>
<meta name="description" content="${esc(d.page.description || 'Live service status')}"><meta http-equiv="refresh" content="60"><link rel="icon" href="/favicon.svg">
<style>body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a}.w{max-width:760px;margin:0 auto;padding:40px 18px}
h1{font-size:28px;margin:0 0 4px;letter-spacing:-.02em}.b{border-radius:14px;padding:18px 20px;color:#fff;font-weight:600;margin:24px 0;background:${banner[1]}}
.c{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:18px 20px;margin-bottom:12px}.r{display:flex;justify-content:space-between;align-items:center;gap:10px}
.bars{display:flex;gap:2px;margin:12px 0 6px;height:30px}.bars i{flex:1;border-radius:3px}.m{color:#64748b;font-size:13px}.s{font-size:13px;font-weight:600}
@media(max-width:600px){.bars i:nth-child(-n+45){display:none}}</style></head><body><div class="w">
<h1>${esc(d.page.title)}</h1><div class="m">${esc(d.page.description || '')}</div>
<div class="b" role="status">${banner[0]}</div>
${d.page.notice ? `<div class="c" style="border-left:4px solid #7c3aed"><strong>Update from the team</strong><div style="white-space:pre-line;margin-top:4px">${esc(d.page.notice)}</div></div>` : ''}
${d.monitors.map((m) => `<div class="c"><div class="r"><strong>${esc(m.name)}</strong><span class="s" style="color:${m.status === 'up' ? '#059669' : m.status === 'down' ? '#dc2626' : '#64748b'}">${m.status === 'up' ? 'Operational' : m.status === 'down' ? 'Down' : 'Pending'}</span></div>
<div class="bars" aria-label="Uptime for the last 90 days">${m.days.map((x) => `<i title="${x.day}: ${x.pct === null ? 'no data' : x.pct + '%'}" style="background:${color(x.pct)}"></i>`).join('')}</div>
<div class="r m"><span>90 days ago</span><span>${m.uptime === null ? 'No data yet' : m.uptime + '% uptime'}</span><span>Today</span></div></div>`).join('')}
<h2 style="font-size:18px;margin-top:32px">Recent incidents</h2>
${d.incidents.length ? d.incidents.map((i) => `<div class="c"><strong>${esc(i.name)}</strong> <span class="m">${new Date(i.started_at * 1000).toUTCString()}</span><div class="m">${esc(i.cause || '')} · ${i.resolved_at ? `Resolved after ${Math.max(1, Math.round((i.resolved_at - i.started_at) / 60))} min` : 'Ongoing'}</div></div>`).join('') : '<p class="m">No incidents in the last 30 days.</p>'}
<p class="m" style="margin-top:40px;text-align:center">Updated every minute · Powered by <a href="/" style="color:#7c3aed">Nadi</a></p></div></body></html>`;
}

// ---- Router ----
async function route(req, env, url) {
  const p = url.pathname, M = req.method;
  let m;
  if ((m = p.match(/^\/s\/([a-z0-9-]+)$/)) && M === 'GET') {
    const d = await pageData(env, m[1]);
    if (!d) return html('<h1 style="font-family:system-ui;text-align:center;margin-top:20vh">Status page not found</h1>', 404);
    return html(statusHtml(d), 200, { 'cache-control': 'no-cache' });
  }
  if ((m = p.match(/^\/badge\/([a-z0-9-]+)\.svg$/)) && M === 'GET') {
    const d = await pageData(env, m[1]);
    if (!d) return new Response('Not found', { status: 404 });
    const down = d.monitors.some((x) => x.status === 'down');
    const ups = d.monitors.map((x) => x.uptime).filter((x) => x !== null);
    const label = down ? 'down' : ups.length ? `${(ups.reduce((a, x) => a + x, 0) / ups.length).toFixed(2)}% up` : 'operational';
    const col = down ? '#dc2626' : '#059669', w = 52 + label.length * 7;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="status: ${label}"><rect width="46" height="20" rx="3" fill="#334155"/><rect x="46" width="${w - 46}" height="20" rx="3" fill="${col}"/><rect x="43" width="6" height="20" fill="${col}"/><g fill="#fff" font-family="Verdana,sans-serif" font-size="11"><text x="7" y="14">status</text><text x="52" y="14">${label}</text></g></svg>`;
    return new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=60', 'access-control-allow-origin': '*' } });
  }
  if ((m = p.match(/^\/api\/public\/status\/([a-z0-9-]+)$/)) && M === 'GET') {
    const d = await pageData(env, m[1]);
    if (!d) return err(404, 'Not found');
    return json({ title: d.page.title, monitors: d.monitors.map(({ name, status, uptime }) => ({ name, status, uptime })) }, 200, { 'access-control-allow-origin': '*' });
  }
  if (!p.startsWith('/api/')) return null;

  if (p === '/api/overview' && M === 'GET') {
    const u = await auth(env, req);
    const mons = (await env.DB.prepare('SELECT id, name, url, status, last_checked, last_latency, paused FROM monitors WHERE user_id = ? ORDER BY id').bind(u.id).all()).results;
    const inc = (await env.DB.prepare('SELECT i.*, m.name FROM incidents i JOIN monitors m ON m.id = i.monitor_id WHERE m.user_id = ? ORDER BY i.started_at DESC LIMIT 5').bind(u.id).all()).results;
    const pages = await env.DB.prepare('SELECT COUNT(*) c FROM status_pages WHERE user_id = ?').bind(u.id).first();
    const al = await env.DB.prepare('SELECT 1 FROM alert_settings WHERE user_id = ? AND (email IS NOT NULL OR webhook_url IS NOT NULL)').bind(u.id).first();
    const up = (await env.DB.prepare(`SELECT SUM(ok) ok, COUNT(*) n, AVG(latency_ms) lat FROM checks c JOIN monitors m ON m.id = c.monitor_id WHERE m.user_id = ? AND c.ts > ?`).bind(u.id, now() - 86400).first());
    return json({ monitors: mons, incidents: inc, pages: pages.c, alerts_set: !!al, uptime24: up.n ? Math.round((up.ok / up.n) * 10000) / 100 : null, avg_latency: up.lat ? Math.round(up.lat) : null });
  }
  if (p === '/api/monitors' && M === 'GET') {
    const u = await auth(env, req);
    const mons = (await env.DB.prepare('SELECT * FROM monitors WHERE user_id = ? ORDER BY id').bind(u.id).all()).results;
    const up = (await env.DB.prepare(`SELECT c.monitor_id, SUM(c.ok) ok, COUNT(*) n FROM checks c JOIN monitors m ON m.id = c.monitor_id WHERE m.user_id = ? AND c.ts > ? GROUP BY c.monitor_id`).bind(u.id, now() - 86400).all()).results;
    return json({ monitors: mons.map((x) => { const s = up.find((y) => y.monitor_id === x.id); return { ...x, uptime24: s ? Math.round((s.ok / s.n) * 10000) / 100 : null }; }), limits: lim(u) });
  }
  if (p === '/api/monitors' && M === 'POST') {
    const u = await auth(env, req);
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM monitors WHERE user_id = ?').bind(u.id).first();
    if (c.c >= lim(u).monitors) return err(402, `Your plan allows ${lim(u).monitors} monitors. Upgrade to add more.`);
    const d = monitorInput(await readJson(req), u);
    const row = await env.DB.prepare('INSERT INTO monitors (user_id, name, url, interval_min, expected_status, keyword, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
      .bind(u.id, d.name, d.url, d.interval_min, d.expected_status ?? null, d.keyword ?? null, now()).first();
    return json({ monitor: row }, 201);
  }
  if ((m = p.match(/^\/api\/monitors\/(\d+)$/))) {
    const u = await auth(env, req);
    const mon = await ownMonitor(env, u, Number(m[1]));
    if (M === 'GET') {
      const checks = (await env.DB.prepare('SELECT ts, ok, status_code, latency_ms, error FROM checks WHERE monitor_id = ? ORDER BY ts DESC LIMIT 60').bind(mon.id).all()).results;
      const days = (await env.DB.prepare('SELECT day, total, ok, latency_sum FROM daily_stats WHERE monitor_id = ? AND day >= ? ORDER BY day').bind(mon.id, today(now() - 29 * 86400)).all()).results;
      const incidents = (await env.DB.prepare('SELECT * FROM incidents WHERE monitor_id = ? ORDER BY started_at DESC LIMIT 20').bind(mon.id).all()).results;
      return json({ monitor: mon, checks, days, incidents });
    }
    if (M === 'PATCH') {
      const d = monitorInput(await readJson(req), u, true);
      const keys = Object.keys(d);
      if (!keys.length) return err(400, 'Nothing to change');
      await env.DB.prepare(`UPDATE monitors SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => d[k]), mon.id).run();
      return json({ monitor: await ownMonitor(env, u, mon.id) });
    }
    if (M === 'DELETE') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM checks WHERE monitor_id = ?').bind(mon.id),
        env.DB.prepare('DELETE FROM daily_stats WHERE monitor_id = ?').bind(mon.id),
        env.DB.prepare('DELETE FROM incidents WHERE monitor_id = ?').bind(mon.id),
        env.DB.prepare('DELETE FROM monitors WHERE id = ?').bind(mon.id),
      ]);
      return json({ ok: true });
    }
  }
  if ((m = p.match(/^\/api\/monitors\/(\d+)\/check$/)) && M === 'POST') {
    const u = await auth(env, req);
    const mon = await ownMonitor(env, u, Number(m[1]));
    if (!(await rateLimit(env, `checknow:${u.id}`, 10, 60))) return err(429, 'Too many manual checks. Wait a minute.');
    const r = await runCheck(mon);
    const { status, change } = await recordCheck(env, mon, r);
    if (change) await sendAlert(env, mon, change, r);
    return json({ result: r, status });
  }
  if (p === '/api/pages' && M === 'GET') {
    const u = await auth(env, req);
    return json({ pages: (await env.DB.prepare('SELECT * FROM status_pages WHERE user_id = ? ORDER BY id').bind(u.id).all()).results, limits: lim(u) });
  }
  if (p === '/api/pages' && M === 'POST') {
    const u = await auth(env, req);
    const c = await env.DB.prepare('SELECT COUNT(*) c FROM status_pages WHERE user_id = ?').bind(u.id).first();
    if (c.c >= lim(u).pages) return err(402, `Your plan allows ${lim(u).pages} status page${lim(u).pages > 1 ? 's' : ''}. Upgrade to add more.`);
    const b = await readJson(req);
    const title = v.str(b.title, 'Title', 1, 80);
    const slug = slugify(b.slug || title);
    if (slug.length < 3) return err(400, 'Page address must be at least 3 letters or numbers');
    if (['app', 'api', 'admin', 'status', 'www'].includes(slug)) return err(400, 'That page address is reserved');
    const ids = await validIds(env, u, b.monitor_ids);
    try {
      const row = await env.DB.prepare('INSERT INTO status_pages (user_id, slug, title, description, monitor_ids, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *')
        .bind(u.id, slug, title, v.optStr(b.description, 300), JSON.stringify(ids), now()).first();
      return json({ page: row }, 201);
    } catch (e) { if (String(e.message).includes('UNIQUE')) return err(409, 'That page address is taken. Try another.'); throw e; }
  }
  if ((m = p.match(/^\/api\/pages\/(\d+)$/))) {
    const u = await auth(env, req);
    const pg = await env.DB.prepare('SELECT * FROM status_pages WHERE id = ? AND user_id = ?').bind(Number(m[1]), u.id).first();
    if (!pg) return err(404, 'Status page not found');
    if (M === 'PATCH') {
      const b = await readJson(req);
      await env.DB.prepare('UPDATE status_pages SET title = ?, description = ?, notice = ?, monitor_ids = ? WHERE id = ?')
        .bind(v.str(b.title ?? pg.title, 'Title', 1, 80), v.optStr(b.description ?? pg.description, 300), b.notice === undefined ? pg.notice : v.optStr(b.notice, 1000) || null, JSON.stringify(b.monitor_ids ? await validIds(env, u, b.monitor_ids) : JSON.parse(pg.monitor_ids)), pg.id).run();
      return json({ ok: true });
    }
    if (M === 'DELETE') { await env.DB.prepare('DELETE FROM status_pages WHERE id = ?').bind(pg.id).run(); return json({ ok: true }); }
  }
  if (p === '/api/alerts' && M === 'GET') {
    const u = await auth(env, req);
    const s = await env.DB.prepare('SELECT email, webhook_url FROM alert_settings WHERE user_id = ?').bind(u.id).first();
    return json({ email: s?.email || u.email, webhook_url: s?.webhook_url || '', email_enabled: emailEnabled(env) });
  }
  if (p === '/api/alerts' && M === 'PUT') {
    const u = await auth(env, req);
    const b = await readJson(req);
    const email = b.email ? v.email(b.email) : null;
    const hook = b.webhook_url ? v.url(b.webhook_url, 'Webhook link') : null;
    if (hook && !hook.startsWith('https://')) return err(400, 'Webhook link must start with https://');
    await env.DB.prepare('INSERT INTO alert_settings (user_id, email, webhook_url) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, webhook_url = excluded.webhook_url').bind(u.id, email, hook).run();
    return json({ ok: true });
  }
  if (p === '/api/alerts/test' && M === 'POST') {
    const u = await auth(env, req);
    if (!(await rateLimit(env, `alerttest:${u.id}`, 5, 600))) return err(429, 'Too many test alerts. Wait 10 minutes.');
    await sendAlert(env, { id: 0, user_id: u.id, name: 'Test monitor', url: 'https://example.com' }, 'down', { error: 'This is a test alert from Nadi' });
    return json({ ok: true });
  }
  return null;
}
async function validIds(env, u, ids) {
  ids = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger).slice(0, 50);
  if (!ids.length) return [];
  const own = (await env.DB.prepare(`SELECT id FROM monitors WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`).bind(u.id, ...ids).all()).results.map((r) => r.id);
  return ids.filter((i) => own.includes(i));
}

export default makeHandler({
  name: 'Nadi',
  PLANS,
  route,
  scheduled,
  async usage(env, u) {
    const c = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM monitors WHERE user_id = ?) m, (SELECT COUNT(*) FROM status_pages WHERE user_id = ?) p').bind(u.id, u.id).first();
    return [{ label: 'Monitors', used: c.m, limit: lim(u).monitors }, { label: 'Status pages', used: c.p, limit: lim(u).pages }];
  },
  async adminStats(env) {
    const c = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM monitors) m, (SELECT COUNT(*) FROM checks WHERE ts > ?) ch, (SELECT COUNT(*) FROM monitors WHERE status = 'down') d`).bind(now() - 86400).first();
    return [{ label: 'Monitors', value: c.m }, { label: 'Checks 24h', value: c.ch }, { label: 'Down now', value: c.d }];
  },
  async deleteUserData(env, uid) {
    const ids = (await env.DB.prepare('SELECT id FROM monitors WHERE user_id = ?').bind(uid).all()).results.map((r) => r.id);
    const st = [env.DB.prepare('DELETE FROM status_pages WHERE user_id = ?').bind(uid), env.DB.prepare('DELETE FROM alert_settings WHERE user_id = ?').bind(uid)];
    for (const id of ids) st.push(env.DB.prepare('DELETE FROM checks WHERE monitor_id = ?').bind(id), env.DB.prepare('DELETE FROM daily_stats WHERE monitor_id = ?').bind(id), env.DB.prepare('DELETE FROM incidents WHERE monitor_id = ?').bind(id));
    st.push(env.DB.prepare('DELETE FROM monitors WHERE user_id = ?').bind(uid));
    await env.DB.batch(st);
  },
});
