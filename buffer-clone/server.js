// Buffer-style social scheduler. Zero dependencies (Node 18+).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ch = require('./channels');

const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'db.json');
const PASS = process.env.APP_PASSWORD; // optional HTTP basic auth (user: any)

// ---------- storage ----------
const defaultSlots = () => [1, 2, 3, 4, 5].flatMap((d) => ['09:00', '13:00', '18:00'].map((time) => ({ day: d, time })));
let db = { posts: [], schedules: Object.fromEntries(ch.ids.map((id) => [id, defaultSlots()])) };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
const save = () => { fs.mkdirSync(path.dirname(DB_FILE), { recursive: true }); fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); };

// ---------- queue slots ----------
function nextSlot(channel) {
  const slots = db.schedules[channel] || [];
  if (!slots.length) throw new Error(`No posting schedule for ${channel}`);
  const taken = new Set(db.posts.flatMap((p) => p.targets).filter((t) => t.channel === channel && t.status === 'scheduled').map((t) => +new Date(t.scheduledAt)));
  const d = new Date(); d.setSeconds(0, 0);
  for (let i = 0; i < 120; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    for (const s of slots.filter((s) => s.day === day.getDay()).sort((a, b) => a.time.localeCompare(b.time))) {
      const [h, m] = s.time.split(':').map(Number);
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
      if (at > new Date() && !taken.has(+at)) return at.toISOString();
    }
  }
  throw new Error('Queue is full');
}

// ---------- publishing ----------
const publishing = new Set();
async function publishTarget(post, t) {
  const key = post.id + t.channel;
  if (publishing.has(key)) return;
  publishing.add(key); t.status = 'publishing'; save();
  try {
    const r = await ch.publish(t.channel, post);
    Object.assign(t, { status: 'published', publishedAt: new Date().toISOString(), remoteId: r.id, url: r.url, error: undefined });
  } catch (e) { Object.assign(t, { status: 'failed', error: e.message }); }
  publishing.delete(key); save();
}
setInterval(() => {
  const now = Date.now();
  for (const p of db.posts) for (const t of p.targets)
    if (t.status === 'scheduled' && +new Date(t.scheduledAt) <= now) publishTarget(p, t);
}, 15000);

// ---------- API ----------
const routes = {
  'GET /api/channels': () => ch.list(),
  'GET /api/posts': () => db.posts,
  'GET /api/schedules': () => db.schedules,
  'PUT /api/schedules': (b) => { for (const id of ch.ids) if (Array.isArray(b[id])) db.schedules[id] = b[id]; save(); return db.schedules; },
  'POST /api/posts': async (b) => {
    const text = (b.text || '').trim();
    if (!text) throw new Error('Text is required');
    const chans = (b.channels || []).filter((c) => ch.ids.includes(c));
    if (!chans.length) throw new Error('Select at least one channel');
    const limits = Object.fromEntries(ch.list().map((c) => [c.id, c.limit]));
    for (const c of chans) if (text.length > limits[c]) throw new Error(`Text too long for ${c}`);
    if (chans.includes('instagram') && !b.imageUrl && b.mode !== 'draft') throw new Error('Instagram needs an image URL');
    const post = { id: crypto.randomUUID(), text, title: b.title || '', imageUrl: b.imageUrl || '', link: b.link || '', createdAt: new Date().toISOString(), targets: [] };
    for (const c of chans) {
      const t = { channel: c };
      if (b.mode === 'draft') t.status = 'draft';
      else if (b.mode === 'now') { t.status = 'scheduled'; t.scheduledAt = new Date().toISOString(); }
      else if (b.mode === 'queue') { t.status = 'scheduled'; t.scheduledAt = nextSlot(c); }
      else if (b.mode === 'schedule') {
        if (!b.scheduledAt || isNaN(new Date(b.scheduledAt))) throw new Error('Invalid date');
        t.status = 'scheduled'; t.scheduledAt = new Date(b.scheduledAt).toISOString();
      } else throw new Error('Invalid mode');
      post.targets.push(t);
    }
    db.posts.push(post); save();
    if (b.mode === 'now') await Promise.all(post.targets.map((t) => publishTarget(post, t)));
    return post;
  },
};
function match(method, url) {
  const m = url.match(/^\/api\/posts\/([\w-]+)(\/retry)?$/);
  if (!m) return null;
  const post = db.posts.find((p) => p.id === m[1]);
  if (!post) throw new Error('Not found');
  if (method === 'DELETE' && !m[2]) return () => { db.posts = db.posts.filter((p) => p !== post); save(); return { ok: true }; };
  if (method === 'POST' && m[2]) return () => { for (const t of post.targets) if (t.status === 'failed') { t.status = 'scheduled'; t.scheduledAt = new Date().toISOString(); } save(); return post; };
  if (method === 'PATCH' && !m[2]) return (b) => {
    for (const t of post.targets) if (b.scheduledAt && ['scheduled', 'draft'].includes(t.status)) { t.status = 'scheduled'; t.scheduledAt = new Date(b.scheduledAt).toISOString(); }
    if (b.text) post.text = b.text;
    save(); return post;
  };
  return null;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
http.createServer(async (req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (PASS) {
    const [, b64] = (req.headers.authorization || '').split(' ');
    const given = Buffer.from(b64 || '', 'base64').toString().split(':').slice(1).join(':');
    const ok = given.length === PASS.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(PASS));
    if (!ok) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Buffer clone"' }); return res.end('Auth required'); }
  }
  const url = req.url.split('?')[0];
  if (url.startsWith('/api/')) {
    try {
      let body = ''; for await (const c of req) body += c;
      const data = body ? JSON.parse(body) : {};
      const h = routes[`${req.method} ${url}`] || match(req.method, url);
      if (!h) return send(404, { error: 'Not found' });
      return send(200, await h(data));
    } catch (e) { return send(400, { error: e.message }); }
  }
  const file = path.join(__dirname, 'public', url === '/' ? 'index.html' : url);
  if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Buffer clone on http://localhost:${PORT}${process.env.DRY_RUN === '1' ? ' (DRY_RUN)' : ''}`));
