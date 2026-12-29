window.PRODUCT = {
  name: 'Nadi',
  logo: '<svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#7c3aed"/><path d="M5 17h5l3-8 5 14 3-6h6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  authArt: { title: 'Know your site is down before your customers do.', points: ['Checks every 1 to 5 minutes from Cloudflare', 'Alerts by email, Slack, Discord or any webhook', 'A public status page your customers can trust'] },
  nav: [
    { id: 'overview', label: 'Overview', icon: 'home' },
    { id: 'monitors', label: 'Monitors', icon: 'pulse' },
    { id: 'pages', label: 'Status pages', icon: 'globe' },
    { id: 'alerts', label: 'Alerts', icon: 'bell' },
  ],
  views: {},
};
(() => {
  const V = window.PRODUCT.views;
  const badge = (s, paused) => paused ? '<span class="badge">Paused</span>' : s === 'up' ? '<span class="badge ok"><i class="dot"></i>Up</span>' : s === 'down' ? '<span class="badge bad"><i class="dot"></i>Down</span>' : '<span class="badge warn"><i class="dot"></i>Pending</span>';
  const pct = (x) => (x === null || x === undefined ? '—' : `${x}%`);

  V.overview = async (el, A) => {
    el.innerHTML = `<div class="topbar"><h1>Overview</h1></div>${A.skeleton(4)}`;
    const d = await A.api('/api/overview');
    const steps = [
      { label: 'Add your first monitor', done: d.monitors.length > 0, href: '#/app/monitors/new' },
      { label: 'Set where alerts go', done: d.alerts_set, href: '#/app/alerts' },
      { label: 'Publish a status page', done: d.pages > 0, href: '#/app/pages' },
    ];
    const doneN = steps.filter((s) => s.done).length;
    const down = d.monitors.filter((m) => m.status === 'down' && !m.paused);
    el.innerHTML = `<div class="topbar"><h1>Hi ${A.esc(A.me.name.split(' ')[0])}</h1><div class="spacer"></div><a class="btn btn-primary" href="#/app/monitors/new">+ New monitor</a></div>
      ${doneN < 3 ? `<div class="card" style="margin-bottom:18px"><div class="row"><h3 style="margin:0">Get set up</h3><span class="muted small">${doneN} of 3 done</span></div>
        <div class="progress" style="margin:12px 0"><i style="width:${(doneN / 3) * 100}%"></i></div>
        ${steps.map((s) => `<a class="check ${s.done ? 'done' : ''}" href="${s.href}" style="color:inherit;text-decoration:none"><span class="box">${s.done ? '✓' : ''}</span><span>${s.label}</span></a>`).join('')}</div>` : ''}
      ${down.length ? `<div class="alert" role="alert"><strong>${down.length} monitor${down.length > 1 ? 's are' : ' is'} down:</strong> ${down.map((m) => A.esc(m.name)).join(', ')}</div>` : ''}
      <div class="grid g4" style="margin-bottom:18px">
        <div class="card stat"><div class="k">Monitors</div><div class="v">${d.monitors.length}</div></div>
        <div class="card stat"><div class="k">Up now</div><div class="v" style="color:var(--ok)">${d.monitors.filter((m) => m.status === 'up').length}</div></div>
        <div class="card stat"><div class="k">Uptime 24h</div><div class="v">${pct(d.uptime24)}</div></div>
        <div class="card stat"><div class="k">Avg response</div><div class="v">${d.avg_latency ? d.avg_latency + ' ms' : '—'}</div></div></div>
      <div class="grid g2"><div class="card"><h3>Monitors</h3>${d.monitors.length ? `<table class="t"><tbody>${d.monitors.map((m) => `<tr><td><a href="#/app/monitor/${m.id}"><strong>${A.esc(m.name)}</strong></a><div class="small muted">${A.ago(m.last_checked)}</div></td><td style="text-align:right">${badge(m.status, m.paused)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No monitors yet.</p>'}</div>
      <div class="card"><h3>Recent incidents</h3>${d.incidents.length ? d.incidents.map((i) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><strong>${A.esc(i.name)}</strong> <span class="small muted">${A.fmtDate(i.started_at)}</span><div class="small muted">${A.esc(i.cause || '')} · ${i.resolved_at ? 'Resolved' : '<span style="color:var(--danger)">Ongoing</span>'}</div></div>`).join('') : '<p class="muted">No incidents. All quiet.</p>'}</div></div>`;
  };

  function monitorForm(A, m = {}, limits) {
    return `<div class="field"><label for="mn">Name</label><input id="mn" name="name" required maxlength="80" value="${A.esc(m.name || '')}" placeholder="My website"></div>
      <div class="field"><label for="mu">Website address</label><input id="mu" name="url" type="url" required value="${A.esc(m.url || '')}" placeholder="https://example.com"></div>
      <div class="grid g2"><div class="field"><label for="mi">Check every</label><select id="mi" name="interval_min">${[1, 2, 5, 10, 15, 30, 60].map((i) => `<option value="${i}" ${(m.interval_min || limits.min_interval) === i ? 'selected' : ''} ${i < limits.min_interval ? 'disabled' : ''}>${i} min${i < limits.min_interval ? ' (Pro)' : ''}</option>`).join('')}</select></div>
      <div class="field"><label for="ms">Expected status code</label><input id="ms" name="expected_status" inputmode="numeric" value="${m.expected_status || ''}" placeholder="Any 2xx or 3xx"></div></div>
      <div class="field"><label for="mk">Page must contain (optional)</label><input id="mk" name="keyword" maxlength="100" value="${A.esc(m.keyword || '')}" placeholder="e.g. Add to cart"><div class="hint">Keyword checks are on Pro and Business.</div></div>`;
  }
  async function openMonitorModal(A, existing) {
    const limits = A.me.limits;
    A.modal(`<h3>${existing ? 'Edit monitor' : 'New monitor'}</h3><div id="mm"></div><form id="mf">${monitorForm(A, existing, limits)}
      <div class="row" style="justify-content:flex-end"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">${existing ? 'Save' : 'Start monitoring'}</button></div></form>`, (m, close) => {
      m.querySelector('#mf').onsubmit = async (e) => {
        e.preventDefault();
        const body = A.formData(e.target);
        if (!body.keyword) body.keyword = '';
        await A.submitting(e.submitter, async () => {
          try {
            const r = await A.api(existing ? `/api/monitors/${existing.id}` : '/api/monitors', { method: existing ? 'PATCH' : 'POST', body });
            close();
            if (!existing) { A.toast('Monitor added. Running the first check…'); await A.api(`/api/monitors/${r.monitor.id}/check`, { method: 'POST' }).catch(() => {}); A.go(`#/app/monitor/${r.monitor.id}`); }
            else { A.toast('Saved'); window.dispatchEvent(new HashChangeEvent('hashchange')); }
          } catch (er) { m.querySelector('#mm').innerHTML = A.errorBox(er); }
        });
      };
    });
  }

  V.monitors = async (el, A, param) => {
    el.innerHTML = `<div class="topbar"><h1>Monitors</h1></div>${A.skeleton(4)}`;
    const d = await A.api('/api/monitors');
    el.innerHTML = `<div class="topbar"><h1>Monitors</h1><span class="badge">${d.monitors.length} of ${d.limits.monitors}</span><div class="spacer"></div><button class="btn btn-primary" id="add">+ New monitor</button></div>
      ${d.monitors.length ? `<div class="card" style="padding:0"><div class="table-wrap"><table class="t"><thead><tr><th>Monitor</th><th>Status</th><th>Uptime 24h</th><th>Response</th><th>Every</th></tr></thead><tbody>
        ${d.monitors.map((m) => `<tr><td><a href="#/app/monitor/${m.id}"><strong>${A.esc(m.name)}</strong></a><div class="small muted mono">${A.esc(m.url)}</div></td><td>${badge(m.status, m.paused)}</td><td>${pct(m.uptime24)}</td><td>${m.last_latency ? m.last_latency + ' ms' : '—'}</td><td>${m.interval_min} min</td></tr>`).join('')}
      </tbody></table></div></div>` : `<div class="empty"><h3>No monitors yet</h3><p>Add your website and Nadi starts checking it right away.</p><button class="btn btn-primary" id="add2">Add your first monitor</button></div>`}`;
    el.querySelector('#add').onclick = () => openMonitorModal(A);
    el.querySelector('#add2')?.addEventListener('click', () => openMonitorModal(A));
    if (param === 'new') openMonitorModal(A);
  };

  V.monitor = async (el, A, id) => {
    el.innerHTML = A.skeleton(5);
    const d = await A.api(`/api/monitors/${id}`);
    const m = d.monitor;
    const tot = d.days.reduce((a, x) => a + x.total, 0), ok = d.days.reduce((a, x) => a + x.ok, 0);
    const lat = d.checks.filter((c) => c.latency_ms).slice(0, 40).reverse();
    const maxL = Math.max(100, ...lat.map((c) => c.latency_ms));
    el.innerHTML = `<div class="topbar"><div><a href="#/app/monitors" class="small muted">← Monitors</a><h1>${A.esc(m.name)}</h1><div class="mono muted">${A.esc(m.url)}</div></div><div class="spacer"></div>
        ${badge(m.status, m.paused)}<button class="btn btn-ghost btn-sm" id="chk">Check now</button><button class="btn btn-ghost btn-sm" id="ed">Edit</button>
        <button class="btn btn-ghost btn-sm" id="pz">${m.paused ? 'Resume' : 'Pause'}</button><button class="btn btn-danger btn-sm" id="dl">Delete</button></div>
      <div class="grid g4" style="margin-bottom:18px"><div class="card stat"><div class="k">Uptime 30d</div><div class="v">${tot ? Math.round((ok / tot) * 10000) / 100 + '%' : '—'}</div></div>
        <div class="card stat"><div class="k">Last response</div><div class="v">${m.last_latency ? m.last_latency + ' ms' : '—'}</div></div>
        <div class="card stat"><div class="k">Last checked</div><div class="v" style="font-size:20px">${A.ago(m.last_checked)}</div></div>
        <div class="card stat"><div class="k">Incidents</div><div class="v">${d.incidents.length}</div></div></div>
      ${m.last_error ? `<div class="alert">Last error: ${A.esc(m.last_error)}</div>` : ''}
      <div class="card" style="margin-bottom:18px"><h3>Response time</h3><p class="small muted">Last ${lat.length} checks</p>
        ${lat.length ? `<svg viewBox="0 0 ${lat.length * 12} 120" width="100%" height="140" preserveAspectRatio="none" role="img" aria-label="Response time chart">${lat.map((c, i) => `<rect x="${i * 12 + 2}" y="${120 - (c.latency_ms / maxL) * 110}" width="8" height="${(c.latency_ms / maxL) * 110}" rx="2" fill="${c.ok ? 'var(--brand)' : 'var(--danger)'}"><title>${c.latency_ms} ms</title></rect>`).join('')}</svg>` : '<p class="muted">No checks yet.</p>'}</div>
      <div class="grid g2"><div class="card"><h3>Recent checks</h3><div class="table-wrap"><table class="t"><tbody>${d.checks.slice(0, 15).map((c) => `<tr><td class="small">${A.fmtDate(c.ts)}</td><td>${c.ok ? '<span class="badge ok">OK</span>' : '<span class="badge bad">Fail</span>'}</td><td class="small">${c.status_code || ''} ${c.latency_ms ? c.latency_ms + ' ms' : ''}<div class="muted">${A.esc(c.error || '')}</div></td></tr>`).join('') || '<tr><td class="muted">No checks yet</td></tr>'}</tbody></table></div></div>
      <div class="card"><h3>Incidents</h3>${d.incidents.map((i) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><div class="small">${A.fmtDate(i.started_at)}</div><div class="small muted">${A.esc(i.cause || '')} · ${i.resolved_at ? `lasted ${Math.max(1, Math.round((i.resolved_at - i.started_at) / 60))} min` : 'ongoing'}</div></div>`).join('') || '<p class="muted">None so far.</p>'}</div></div>`;
    el.querySelector('#chk').onclick = (e) => A.submitting(e.currentTarget, async () => { try { const r = await A.api(`/api/monitors/${m.id}/check`, { method: 'POST' }); A.toast(r.result.ok ? `Up · ${r.result.latency_ms} ms` : `Failed: ${r.result.error}`); V.monitor(el, A, id); } catch (er) { A.toast(er.message); } });
    el.querySelector('#ed').onclick = () => openMonitorModal(A, m);
    el.querySelector('#pz').onclick = async () => { await A.api(`/api/monitors/${m.id}`, { method: 'PATCH', body: { paused: !m.paused } }); V.monitor(el, A, id); };
    el.querySelector('#dl').onclick = () => A.modal(`<h3>Delete ${A.esc(m.name)}?</h3><p class="muted">Its check history and incidents are removed too.</p><div class="row" style="justify-content:flex-end"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-danger" id="yes">Delete</button></div>`,
      (md, close) => { md.querySelector('#yes').onclick = async () => { await A.api(`/api/monitors/${m.id}`, { method: 'DELETE' }); close(); A.toast('Deleted'); A.go('#/app/monitors'); }; });
  };

  V.pages = async (el, A) => {
    el.innerHTML = `<div class="topbar"><h1>Status pages</h1></div>${A.skeleton()}`;
    const [d, mons] = await Promise.all([A.api('/api/pages'), A.api('/api/monitors')]);
    const pick = (sel = []) => mons.monitors.length ? mons.monitors.map((m) => `<label class="row" style="font-weight:500"><input type="checkbox" name="mid" value="${m.id}" ${sel.includes(m.id) ? 'checked' : ''} style="width:auto"> ${A.esc(m.name)}</label>`).join('') : '<p class="small muted">Add a monitor first.</p>';
    el.innerHTML = `<div class="topbar"><h1>Status pages</h1><span class="badge">${d.pages.length} of ${d.limits.pages}</span><div class="spacer"></div><button class="btn btn-primary" id="np">+ New status page</button></div>
      ${d.pages.length ? `<div class="grid g2">${d.pages.map((p) => `<div class="card"><h3>${A.esc(p.title)}</h3><a class="mono small" href="/s/${p.slug}" target="_blank" rel="noopener">${location.host}/s/${p.slug}</a>
        <p class="small muted">${JSON.parse(p.monitor_ids).length} monitors shown</p><div class="row small" style="margin-bottom:8px"><img src="/badge/${p.slug}.svg" alt="Status badge" height="20"><button class="btn btn-ghost btn-sm" data-badge="${p.slug}">Copy badge code</button></div><div class="row"><a class="btn btn-ghost btn-sm" href="/s/${p.slug}" target="_blank" rel="noopener">Open</a><button class="btn btn-ghost btn-sm" data-edit="${p.id}">Edit</button><button class="btn btn-danger btn-sm" data-del="${p.id}">Delete</button></div></div>`).join('')}</div>`
        : `<div class="empty"><h3>No status page yet</h3><p>Share one link with customers so they can see your services are running.</p><button class="btn btn-primary" id="np2">Create a status page</button></div>`}`;
    const open = (pg) => A.modal(`<h3>${pg ? 'Edit' : 'New'} status page</h3><div id="pm"></div><form id="pf">
        <div class="field"><label for="pt">Title</label><input id="pt" name="title" required maxlength="80" value="${A.esc(pg?.title || '')}" placeholder="Acme status"></div>
        ${pg ? '' : `<div class="field"><label for="ps">Page address</label><div class="row" style="flex-wrap:nowrap"><span class="mono small muted">/s/</span><input id="ps" name="slug" pattern="[a-z0-9-]{3,40}" placeholder="acme"></div><div class="hint">Lowercase letters, numbers and dashes.</div></div>`}
        <div class="field"><label for="pd">Short description</label><input id="pd" name="description" maxlength="300" value="${A.esc(pg?.description || '')}"></div>
        ${pg ? `<div class="field"><label for="pn">Notice for visitors (optional)</label><textarea id="pn" name="notice" rows="2" maxlength="1000" placeholder="Planned maintenance on Sunday 2 to 3 AM">${A.esc(pg.notice || '')}</textarea></div>` : ''}
        <div class="field"><label>Monitors to show</label>${pick(pg ? JSON.parse(pg.monitor_ids) : mons.monitors.map((m) => m.id))}</div>
        <div class="row" style="justify-content:flex-end"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary">${pg ? 'Save' : 'Publish page'}</button></div></form>`,
      (m, close) => { m.querySelector('#pf').onsubmit = async (e) => {
        e.preventDefault(); const f = A.formData(e.target); f.monitor_ids = [...e.target.querySelectorAll('[name=mid]:checked')].map((x) => Number(x.value)); delete f.mid;
        try { await A.api(pg ? `/api/pages/${pg.id}` : '/api/pages', { method: pg ? 'PATCH' : 'POST', body: f }); close(); A.toast(pg ? 'Saved' : 'Status page published'); V.pages(el, A); } catch (er) { m.querySelector('#pm').innerHTML = A.errorBox(er); }
      }; });
    el.querySelector('#np').onclick = () => open();
    el.querySelectorAll('[data-badge]').forEach((b) => b.onclick = async () => { await navigator.clipboard.writeText(`<a href="${location.origin}/s/${b.dataset.badge}"><img src="${location.origin}/badge/${b.dataset.badge}.svg" alt="Service status"></a>`); A.toast('Badge code copied'); });
    el.querySelector('#np2')?.addEventListener('click', () => open());
    el.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => open(d.pages.find((p) => p.id == b.dataset.edit)));
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { if (!confirm('Delete this status page?')) return; await A.api(`/api/pages/${b.dataset.del}`, { method: 'DELETE' }); A.toast('Deleted'); V.pages(el, A); });
  };

  V.alerts = async (el, A) => {
    el.innerHTML = `<div class="topbar"><h1>Alerts</h1></div>${A.skeleton()}`;
    const d = await A.api('/api/alerts');
    el.innerHTML = `<div class="topbar"><h1>Alerts</h1></div><div class="grid g2"><form class="card" id="af"><h3>Where should alerts go?</h3><p class="small muted">Nadi alerts you when a monitor goes down (after two failed checks in a row) and again when it's back.</p>
      <div class="field"><label for="ae">Email</label><input id="ae" name="email" type="email" value="${A.esc(d.email)}">${d.email_enabled ? '' : '<div class="hint">Email sending is being set up. Use a webhook meanwhile.</div>'}</div>
      <div class="field"><label for="aw">Webhook (Slack, Discord or your own)</label><input id="aw" name="webhook_url" type="url" value="${A.esc(d.webhook_url)}" placeholder="https://hooks.slack.com/services/…"></div>
      <div class="row"><button class="btn btn-primary">Save</button><button type="button" class="btn btn-ghost" id="at">Send a test alert</button></div></form>
      <div class="card"><h3>Webhook format</h3><p class="small muted">Nadi sends a JSON POST. Slack reads <span class="mono">text</span>, Discord reads <span class="mono">content</span>.</p>
      <pre class="code">{ "text": "🔴 My site is DOWN …",
  "content": "🔴 My site is DOWN …",
  "status": "down",
  "monitor": { "id": 1, "name": "My site",
               "url": "https://…" } }</pre></div></div>`;
    el.querySelector('#af').onsubmit = async (e) => { e.preventDefault(); try { await A.api('/api/alerts', { method: 'PUT', body: A.formData(e.target) }); A.toast('Alert settings saved'); } catch (er) { A.toast(er.message); } };
    el.querySelector('#at').onclick = async (e) => A.submitting(e.currentTarget, async () => { try { await A.api('/api/alerts/test', { method: 'POST' }); A.toast('Test alert sent'); } catch (er) { A.toast(er.message); } });
  };
})();
