'use strict';
/* mySongs(); — audio-only personal player with mood catalogs.
   Songs are files Ahmad uploads himself (his own MP3/Opus/M4A).
   No YouTube downloading, no URL fetching, no video.
   Device recognition: first-party cookie -> per-device state on disk
   (favourites, last catalog/song/position, volume, random). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 10000;
const DATA = process.env.DATA_DIR || '/data';
const AUDIO_DIR = path.join(DATA, 'audio');
const STATE_FILE = path.join(DATA, 'state.json');
const OLD_INDEX = path.join(DATA, 'index.json');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const ADMIN_HASH = ADMIN_TOKEN ? crypto.createHash('sha256').update(ADMIN_TOKEN).digest('hex') : '';
const MAX_BYTES = 50 * 1024 * 1024;
const ALLOWED = new Set(['.mp3', '.opus', '.ogg', '.m4a', '.aac', '.wav', '.flac', '.webm']);
const MIME = { '.opus': 'audio/ogg; codecs=opus', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac' };
const DEFAULT_CATALOGS = ['قديمة', 'جديدة', 'حب', 'قرآن'];

fs.mkdirSync(AUDIO_DIR, { recursive: true });
let state = { songs: [], catalogs: [], devices: {} };
try {
  const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (raw && Array.isArray(raw.songs)) state = { songs: raw.songs, catalogs: raw.catalogs || [], devices: raw.devices || {} };
} catch {
  try { const old = JSON.parse(fs.readFileSync(OLD_INDEX, 'utf8')); if (Array.isArray(old)) state.songs = old; } catch {}
}
if (!state.catalogs.length) {
  state.catalogs = DEFAULT_CATALOGS.map(name => ({ id: crypto.randomBytes(6).toString('hex'), name }));
}
function save() {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE_FILE);
}
save();
const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'));

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function deviceFor(req, res) {
  const jar = cookies(req);
  let id = /^[a-f0-9]{32}$/.test(jar.ms_device || '') ? jar.ms_device : null;
  if (!id) {
    id = crypto.randomBytes(16).toString('hex');
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `ms_device=${id}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`);
  }
  if (!state.devices[id]) {
    state.devices[id] = { favourites: [], lastCatalog: 'all', lastSong: null, position: 0, volume: 1, random: false };
    save();
  }
  return { id, data: state.devices[id] };
}
function authed(req) {
  if (!ADMIN_TOKEN) return false;
  const given = String(req.headers['x-admin-token'] || '');
  if (given) {
    const a = Buffer.from(given), b = Buffer.from(ADMIN_TOKEN);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  const jar = cookies(req);
  return !!jar.ms_admin && jar.ms_admin === ADMIN_HASH;
}
function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
async function jsonBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 65536) throw new Error('too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return {}; }
}
const pubSong = ({ file, ...s }) => s;
const validCatalog = id => id === null || state.catalogs.some(c => c.id === id);

function probeDuration(file) {
  return new Promise(resolve => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
      { timeout: 20000 }, (err, stdout) => resolve(err ? null : Math.round(parseFloat(stdout)) || null));
  });
}
function transcodeToOpus(src, dest) {
  return new Promise(resolve => {
    execFile('ffmpeg', ['-y', '-v', 'error', '-i', src, '-vn', '-c:a', 'libopus', '-b:a', '96k', '-vbr', 'on', dest],
      { timeout: 180000 }, err => resolve(!err && fs.existsSync(dest) && fs.statSync(dest).size > 0));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      deviceFor(req, res);
      return send(res, 200, indexHtml, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, songs: state.songs.length });
    if (req.method === 'GET' && (p === '/api/state' || p === '/api/songs')) {
      const dev = deviceFor(req, res);
      return send(res, 200, {
        songs: state.songs.map(pubSong), catalogs: state.catalogs,
        device: dev.data, admin: authed(req),
      });
    }
    if (req.method === 'POST' && p === '/api/device-state') {
      const dev = deviceFor(req, res);
      const b = await jsonBody(req);
      if (Array.isArray(b.favourites)) dev.data.favourites = b.favourites.filter(x => typeof x === 'string').slice(0, 5000);
      if (typeof b.lastCatalog === 'string') dev.data.lastCatalog = b.lastCatalog.slice(0, 40);
      if (b.lastSong === null || typeof b.lastSong === 'string') dev.data.lastSong = b.lastSong;
      if (Number.isFinite(b.position)) dev.data.position = Math.max(0, b.position);
      if (Number.isFinite(b.volume)) dev.data.volume = Math.min(1, Math.max(0, b.volume));
      if (typeof b.random === 'boolean') dev.data.random = b.random;
      save();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/login') {
      const b = await jsonBody(req);
      const given = String(b.token || '');
      const a = Buffer.from(given), t = Buffer.from(ADMIN_TOKEN);
      if (!ADMIN_TOKEN || a.length !== t.length || !crypto.timingSafeEqual(a, t)) {
        return send(res, 401, { error: 'bad token' });
      }
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `ms_admin=${ADMIN_HASH}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`);
      return send(res, 200, { ok: true, admin: true });
    }
    if (req.method === 'POST' && p === '/api/logout') {
      res.setHeader('Set-Cookie', 'ms_admin=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly');
      return send(res, 200, { ok: true, admin: false });
    }
    if (req.method === 'POST' && p === '/api/catalogs') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const b = await jsonBody(req);
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) return send(res, 400, { error: 'name required' });
      const catalog = { id: crypto.randomBytes(6).toString('hex'), name };
      state.catalogs.push(catalog); save();
      return send(res, 201, { catalog });
    }
    const cat = p.match(/^\/api\/catalogs\/([a-f0-9]{12})$/);
    if (cat && req.method === 'PATCH') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const c = state.catalogs.find(x => x.id === cat[1]);
      if (!c) return send(res, 404, { error: 'not found' });
      const b = await jsonBody(req);
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) return send(res, 400, { error: 'name required' });
      c.name = name; save();
      return send(res, 200, { catalog: c });
    }
    if (cat && req.method === 'DELETE') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const i = state.catalogs.findIndex(x => x.id === cat[1]);
      if (i < 0) return send(res, 404, { error: 'not found' });
      state.catalogs.splice(i, 1);
      for (const s of state.songs) if (s.catalogId === cat[1]) s.catalogId = null;
      save();
      return send(res, 200, { ok: true });
    }
    const move = p.match(/^\/api\/songs\/([a-f0-9]{16})\/catalog$/);
    if (move && req.method === 'POST') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const song = state.songs.find(s => s.id === move[1]);
      if (!song) return send(res, 404, { error: 'not found' });
      const b = await jsonBody(req);
      const catalogId = b.catalogId || null;
      if (!validCatalog(catalogId)) return send(res, 400, { error: 'unknown catalog' });
      song.catalogId = catalogId; save();
      return send(res, 200, { song: pubSong(song) });
    }
    if (req.method === 'POST' && p === '/api/upload') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const rawName = decodeURIComponent(req.headers['x-file-name'] || 'song.mp3');
      const ext = path.extname(rawName).toLowerCase();
      if (!ALLOWED.has(ext)) return send(res, 400, { error: 'audio files only: mp3 opus m4a aac wav flac ogg' });
      const title = (decodeURIComponent(req.headers['x-title'] || '') || path.basename(rawName, ext)).slice(0, 200);
      const catalogId = req.headers['x-catalog-id'] || null;
      if (!validCatalog(catalogId)) return send(res, 400, { error: 'unknown catalog' });
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BYTES) { req.destroy(); return send(res, 413, { error: 'file too large (50MB max)' }); }
        chunks.push(chunk);
      }
      if (!size) return send(res, 400, { error: 'empty file' });
      const id = crypto.randomBytes(8).toString('hex');
      const tmpFile = path.join(AUDIO_DIR, id + '.upload' + ext);
      fs.writeFileSync(tmpFile, Buffer.concat(chunks));
      let finalName = id + '.opus';
      const opusFile = path.join(AUDIO_DIR, finalName);
      const ok = ext === '.opus' ? (fs.renameSync(tmpFile, opusFile), true) : await transcodeToOpus(tmpFile, opusFile);
      if (ok) { try { fs.unlinkSync(tmpFile); } catch {} }
      else { finalName = id + ext; fs.renameSync(tmpFile, path.join(AUDIO_DIR, finalName)); }
      const finalPath = path.join(AUDIO_DIR, finalName);
      const song = {
        id, title, catalogId, file: finalName, bytes: fs.statSync(finalPath).size,
        duration: await probeDuration(finalPath), addedAt: new Date().toISOString(),
      };
      state.songs.push(song); save();
      return send(res, 201, { song: pubSong(song) });
    }
    const del = p.match(/^\/api\/songs\/([a-f0-9]{16})$/);
    if (req.method === 'DELETE' && del) {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const i = state.songs.findIndex(s => s.id === del[1]);
      if (i < 0) return send(res, 404, { error: 'not found' });
      try { fs.unlinkSync(path.join(AUDIO_DIR, state.songs[i].file)); } catch {}
      state.songs.splice(i, 1); save();
      return send(res, 200, { ok: true });
    }
    const aud = p.match(/^\/audio\/([a-f0-9]{16})$/);
    if ((req.method === 'GET' || req.method === 'HEAD') && aud) {
      const song = state.songs.find(s => s.id === aud[1]);
      if (!song) return send(res, 404, { error: 'not found' });
      const file = path.join(AUDIO_DIR, path.basename(song.file));
      if (!fs.existsSync(file)) return send(res, 404, { error: 'file missing' });
      const total = fs.statSync(file).size;
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      const m = range && range.match(/bytes=(\d*)-(\d*)/);
      if (m && (m[1] || m[2])) {
        let start = m[1] ? parseInt(m[1], 10) : total - parseInt(m[2], 10);
        let end = m[1] && m[2] ? parseInt(m[2], 10) : total - 1;
        start = Math.max(0, start); end = Math.min(end, total - 1);
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); return res.end(); }
        res.writeHead(206, {
          'Content-Type': type, 'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': end - start + 1, 'Cache-Control': 'public, max-age=31536000, immutable',
        });
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, {
        'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': total,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file).pipe(res);
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'server error' });
  }
});
server.listen(PORT, () => console.log(`mySongs listening on ${PORT}, data=${DATA}, songs=${state.songs.length}, catalogs=${state.catalogs.length}`));
