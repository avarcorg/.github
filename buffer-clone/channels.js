// Channel adapters: Facebook Page, Instagram Business, Blog (WordPress REST or generic webhook).
// Each adapter: { id, name, configured(), publish({text, imageUrl, link, title}) -> {id, url} }
const env = process.env;
const GRAPH = 'https://graph.facebook.com/v21.0';
const DRY = env.DRY_RUN === '1';

async function j(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.error?.message || body.message || `HTTP ${res.status}`);
  return body;
}
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null));

const channels = {
  facebook: {
    name: 'Facebook Page',
    configured: () => !!(env.FB_PAGE_ID && env.FB_PAGE_TOKEN),
    limit: 63206,
    async publish({ text, imageUrl, link }) {
      const t = env.FB_PAGE_TOKEN, p = env.FB_PAGE_ID;
      const r = imageUrl
        ? await j(await fetch(`${GRAPH}/${p}/photos`, { method: 'POST', body: form({ url: imageUrl, caption: text, access_token: t }) }))
        : await j(await fetch(`${GRAPH}/${p}/feed`, { method: 'POST', body: form({ message: text, link, access_token: t }) }));
      const id = r.post_id || r.id;
      return { id, url: `https://facebook.com/${id}` };
    },
  },
  instagram: {
    name: 'Instagram',
    configured: () => !!(env.IG_USER_ID && (env.IG_TOKEN || env.FB_PAGE_TOKEN)),
    limit: 2200,
    async publish({ text, imageUrl }) {
      if (!imageUrl) throw new Error('Instagram requires a public image URL');
      const t = env.IG_TOKEN || env.FB_PAGE_TOKEN, u = env.IG_USER_ID;
      const c = await j(await fetch(`${GRAPH}/${u}/media`, { method: 'POST', body: form({ image_url: imageUrl, caption: text, access_token: t }) }));
      const m = await j(await fetch(`${GRAPH}/${u}/media_publish`, { method: 'POST', body: form({ creation_id: c.id, access_token: t }) }));
      const info = await j(await fetch(`${GRAPH}/${m.id}?fields=permalink&access_token=${t}`)).catch(() => ({}));
      return { id: m.id, url: info.permalink };
    },
  },
  blog: {
    name: 'Blog',
    configured: () => !!(env.BLOG_WEBHOOK_URL || (env.WP_URL && env.WP_USER && env.WP_APP_PASSWORD)),
    limit: 100000,
    async publish({ text, title, imageUrl, link }) {
      const heading = title || text.split('\n')[0].slice(0, 80);
      if (env.WP_URL) {
        const auth = Buffer.from(`${env.WP_USER}:${env.WP_APP_PASSWORD}`).toString('base64');
        const content = (imageUrl ? `<img src="${imageUrl}" alt="">\n` : '') + text.split('\n\n').map((p) => `<p>${p}</p>`).join('\n');
        const r = await j(await fetch(`${env.WP_URL.replace(/\/$/, '')}/wp-json/wp/v2/posts`, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: heading, content, status: 'publish' }),
        }));
        return { id: String(r.id), url: r.link };
      }
      const r = await j(await fetch(env.BLOG_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(env.BLOG_WEBHOOK_TOKEN && { Authorization: `Bearer ${env.BLOG_WEBHOOK_TOKEN}` }) },
        body: JSON.stringify({ title: heading, content: text, imageUrl, link }),
      }));
      return { id: String(r.id || ''), url: r.url };
    },
  },
};

function list() {
  return Object.entries(channels).map(([id, c]) => ({ id, name: c.name, connected: DRY || c.configured(), limit: c.limit }));
}
async function publish(id, post) {
  const c = channels[id];
  if (!c) throw new Error('Unknown channel');
  if (DRY) return { id: 'dry-' + Date.now(), url: null, dry: true };
  if (!c.configured()) throw new Error(`${c.name} is not connected (missing credentials)`);
  return c.publish(post);
}
module.exports = { list, publish, ids: Object.keys(channels) };
