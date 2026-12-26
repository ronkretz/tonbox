// Tonbox-Server: speichert deine Songs und Playlists in Cloudflare KV,
// damit Mac und Handy dieselbe Musik haben. Alles ist mit deinem Passwort geschützt.

const MAX = 25 * 1024 * 1024;              // KV erlaubt max. 25 MB pro Datei
const KINDS = ['audio', 'cover', 'plimg']; // Musik, Song-Cover, Playlist-Bild
const TYPES = ['songs', 'playlists'];
const ID = /^[a-z0-9]{4,40}$/;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function sha(text) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function loadLib(env) {
  return (await env.MUSIK.get('library', { type: 'json' })) || { rev: 0, songs: {}, playlists: {} };
}
async function saveLib(env, lib) {
  lib.rev = (lib.rev || 0) + 1;
  await env.MUSIK.put('library', JSON.stringify(lib));
  return json({ rev: lib.rev });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const [route, a, b] = url.pathname.split('/').filter(Boolean).slice(1);

    // --- Passwort ---
    const authHash = await env.MUSIK.get('auth');
    if (route === 'status') return json({ setup: !!authHash });
    let pw = '';
    try { pw = decodeURIComponent(req.headers.get('x-passwort') || ''); } catch {}
    if (route === 'setup' && req.method === 'POST') {
      if (authHash) return json({ error: 'Passwort ist schon festgelegt' }, 409);
      if (pw.length < 4) return json({ error: 'Passwort zu kurz' }, 400);
      await env.MUSIK.put('auth', await sha('tonbox:' + pw));
      return json({ ok: true });
    }
    if (!authHash || !pw || (await sha('tonbox:' + pw)) !== authHash) return json({ error: 'Falsches Passwort' }, 401);

    try {
      // --- Übersicht aller Songs und Playlists ---
      if (route === 'library' && req.method === 'GET') return json(await loadLib(env));

      // --- Dateien: /api/blob/<art>/<id> ---
      if (route === 'blob' && KINDS.includes(a) && ID.test(b || '')) {
        const key = `${a}:${b}`;
        if (req.method === 'GET') {
          const { value, metadata } = await env.MUSIK.getWithMetadata(key, { type: 'stream' });
          if (!value) return json({ error: 'Nicht gefunden' }, 404);
          return new Response(value, { headers: { 'content-type': metadata?.type || 'application/octet-stream', 'cache-control': 'no-store' } });
        }
        if (req.method === 'PUT') {
          const data = await req.arrayBuffer();
          if (data.byteLength > MAX) return json({ error: 'Datei zu gross (max. 25 MB)' }, 413);
          await env.MUSIK.put(key, data, { metadata: { type: req.headers.get('content-type') || '' } });
          return json({ ok: true });
        }
        if (req.method === 'DELETE') { await env.MUSIK.delete(key); return json({ ok: true }); }
      }

      // --- Einträge: /api/item/<songs|playlists>/<id> ---
      if (route === 'item' && TYPES.includes(a) && ID.test(b || '')) {
        const lib = await loadLib(env);
        if (req.method === 'PUT') {
          lib[a][b] = await req.json();
          return saveLib(env, lib);
        }
        if (req.method === 'DELETE') {
          delete lib[a][b];
          if (a === 'songs') {
            for (const p of Object.values(lib.playlists)) {
              if (p.songIds?.includes(b)) { p.songIds = p.songIds.filter(x => x !== b); p.updated = Date.now(); }
            }
            await Promise.all([env.MUSIK.delete('audio:' + b), env.MUSIK.delete('cover:' + b)]);
          } else {
            await env.MUSIK.delete('plimg:' + b);
          }
          return saveLib(env, lib);
        }
      }
      return json({ error: 'Unbekannt' }, 404);
    } catch (e) {
      return json({ error: String(e?.message || e) }, 500);
    }
  },
};
