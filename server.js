'use strict';
/* mySongs(); — audio-only personal player.
   Songs are files Ahmad uploads himself (his own MP3/Opus/M4A).
   No YouTube downloading, no URL fetching, no video. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 10000;
const DATA = process.env.DATA_DIR || '/data';
const AUDIO_DIR = path.join(DATA, 'audio');
const INDEX_FILE = path.join(DATA, 'index.json');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const MAX_BYTES = 50 * 1024 * 1024;
const ALLOWED = new Set(['.mp3', '.opus', '.ogg', '.m4a', '.aac', '.wav', '.flac', '.webm']);
const MIME = { '.opus': 'audio/ogg; codecs=opus', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac' };

fs.mkdirSync(AUDIO_DIR, { recursive: true });
let songs = [];
try { songs = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); if (!Array.isArray(songs)) songs = []; } catch { songs = []; }
function saveIndex() {
  const tmp = INDEX_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(songs, null, 1));
  fs.renameSync(tmp, INDEX_FILE);
}
const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'));

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
function authed(req) {
  if (!ADMIN_TOKEN) return false;
  const given = req.headers['x-admin-token'] || '';
  const a = Buffer.from(String(given)), b = Buffer.from(ADMIN_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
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
      return send(res, 200, indexHtml, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, songs: songs.length });
    if (req.method === 'GET' && p === '/api/songs') {
      return send(res, 200, { songs: songs.map(({ file, ...s }) => s) });
    }
    if (req.method === 'POST' && p === '/api/upload') {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const rawName = decodeURIComponent(req.headers['x-file-name'] || 'song.mp3');
      const ext = path.extname(rawName).toLowerCase();
      if (!ALLOWED.has(ext)) return send(res, 400, { error: 'audio files only: mp3 opus m4a aac wav flac ogg' });
      const title = (decodeURIComponent(req.headers['x-title'] || '') || path.basename(rawName, ext)).slice(0, 200);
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
        id, title, file: finalName, bytes: fs.statSync(finalPath).size,
        duration: await probeDuration(finalPath), addedAt: new Date().toISOString(),
      };
      songs.push(song); saveIndex();
      const { file, ...pub } = song;
      return send(res, 201, { song: pub });
    }
    const del = p.match(/^\/api\/songs\/([a-f0-9]{16})$/);
    if (req.method === 'DELETE' && del) {
      if (!authed(req)) return send(res, 401, { error: 'bad token' });
      const i = songs.findIndex(s => s.id === del[1]);
      if (i < 0) return send(res, 404, { error: 'not found' });
      try { fs.unlinkSync(path.join(AUDIO_DIR, songs[i].file)); } catch {}
      songs.splice(i, 1); saveIndex();
      return send(res, 200, { ok: true });
    }
    const aud = p.match(/^\/audio\/([a-f0-9]{16})$/);
    if ((req.method === 'GET' || req.method === 'HEAD') && aud) {
      const song = songs.find(s => s.id === aud[1]);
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
server.listen(PORT, () => console.log(`mySongs listening on ${PORT}, data=${DATA}, songs=${songs.length}`));
