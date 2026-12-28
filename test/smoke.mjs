// Run: node test/smoke.mjs https://your-deployment   (or http://localhost:8787)
import { client, commonTests } from './lib.mjs';
const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
const t = client(base);
const { email } = await commonTests(t, base);

let r = await t.post('/api/monitors', { name: 'Bad', url: 'not a url' });
t.check('monitor URL is validated', r.status === 400, r.data);
r = await t.post('/api/monitors', { name: 'Fast', url: 'https://example.com', interval_min: 1 });
t.check('free plan cannot use 1-minute checks', r.status === 402, r.data);
r = await t.post('/api/monitors', { name: 'Example', url: 'https://example.com', interval_min: 5 });
t.check('create monitor', r.status === 201 && r.data.monitor.id, r.data);
const id = r.data.monitor?.id;
r = await t.post(`/api/monitors/${id}/check`, {});
t.check('check now runs a real check and marks site up', r.status === 200 && r.data.result.ok === true && r.data.status === 'up', r.data);
r = await t.post('/api/monitors', { name: 'Broken', url: 'https://example.com/this-path-404s-' + Date.now(), interval_min: 5, expected_status: 200 });
const bad = r.data.monitor?.id;
r = await t.post(`/api/monitors/${bad}/check`, {});
t.check('failing site is detected as down', r.status === 200 && r.data.result.ok === false && r.data.status === 'down', r.data);
r = await t.get(`/api/monitors/${bad}`);
t.check('incident opened for down site', r.status === 200 && r.data.incidents.length === 1 && !r.data.incidents[0].resolved_at, r.data);
r = await t.patch(`/api/monitors/${id}`, { name: 'Example renamed', paused: true });
t.check('update monitor', r.status === 200 && r.data.monitor.name === 'Example renamed' && r.data.monitor.paused === 1, r.data);
r = await t.get('/api/monitors');
t.check('list monitors with uptime', r.status === 200 && r.data.monitors.length === 2 && r.data.monitors.find((m) => m.id === id).uptime24 === 100, r.data);
const slug = 'test-' + Date.now().toString(36);
r = await t.post('/api/pages', { title: 'Test status', slug, monitor_ids: [id, bad, 999999] });
t.check('create status page (foreign monitor ids dropped)', r.status === 201 && JSON.parse(r.data.page.monitor_ids).length === 2, r.data);
r = await t.post('/api/pages', { title: 'Second', slug: slug + 'b' });
t.check('free plan limited to 1 status page', r.status === 402, r.data);
r = await t.get(`/s/${slug}`);
t.check('public status page renders and shows the outage', r.status === 200 && String(r.data).includes('Some systems are down') && String(r.data).includes('Example renamed'), r.status);
r = await t.get(`/api/public/status/${slug}`);
t.check('public status JSON', r.status === 200 && r.data.monitors.length === 2, r.data);
r = await t.put('/api/alerts', { email, webhook_url: 'http://insecure.example' });
t.check('webhook must be https', r.status === 400, r.data);
r = await t.put('/api/alerts', { email, webhook_url: '' });
t.check('save alert settings', r.status === 200, r.data);
r = await t.get('/api/overview');
t.check('overview totals', r.status === 200 && r.data.monitors.length === 2 && r.data.alerts_set, r.data);

// Access control: a second user cannot see the first user's monitor
const t2 = client(base);
await t2.post('/api/auth/signup', { name: 'Other', email: `other+${Date.now()}@example.com`, password: 'another pass 1' });
r = await t2.get(`/api/monitors/${id}`);
t.check("other users can't read someone else's monitor", r.status === 404, r.status);
r = await t2.del(`/api/monitors/${id}`);
t.check("other users can't delete someone else's monitor", r.status === 404, r.status);
r = await t2.del('/api/me');
t.check('delete account', r.status === 200, r.data);

r = await t.del(`/api/monitors/${bad}`);
t.check('delete monitor', r.status === 200, r.data);
r = await t.del("/api/me");
t.check("test account removed", r.status === 200, r.status);
t.summary();
