// Pigeon messenger: email-code login, storage and live sync.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import nodemailer from 'nodemailer';

const DIR = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(DIR, '.env')); } catch { /* no .env file: use the real environment */ }
const env = process.env;
const PORT = +env.PORT || 3000;
const TEST = !env.SMTP_HOST;
const ALLOWED = (env.ALLOWED_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
if (!TEST && (!ALLOWED.length || !env.MAIL_FROM)) {
  console.error('Set MAIL_FROM and ALLOWED_EMAILS in .env first. Use ALLOWED_EMAILS=* to let anyone sign up.');
  process.exit(1);
}
const mailer = TEST ? null : nodemailer.createTransport({
  host: env.SMTP_HOST, port: +env.SMTP_PORT || 587, secure: +env.SMTP_PORT === 465,
  requireTLS: env.SMTP_INSECURE !== '1', auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
});

/* ---------- database ---------- */
const dataDir = env.DATA_DIR || path.join(DIR, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const sql = new DatabaseSync(path.join(dataDir, 'pigeon.db'));
sql.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, made INTEGER);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, col TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, ver INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS docs_col ON docs(col);`);
const q = {
  user: sql.prepare('SELECT id FROM users WHERE email=?'), addUser: sql.prepare('INSERT INTO users VALUES(?,?,?)'),
  addSess: sql.prepare('INSERT INTO sessions VALUES(?,?,?)'), sess: sql.prepare('SELECT s.uid, u.email FROM sessions s JOIN users u ON u.id=s.uid WHERE s.hash=? AND s.exp>?'),
  delSess: sql.prepare('DELETE FROM sessions WHERE hash=?'), oldSess: sql.prepare('DELETE FROM sessions WHERE exp<?'),
  get: sql.prepare('SELECT body, ver FROM docs WHERE path=?'), del: sql.prepare('DELETE FROM docs WHERE path=?'),
  put: sql.prepare('INSERT INTO docs VALUES(?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET body=excluded.body, ver=excluded.ver'),
  list: sql.prepare('SELECT id, body, ver FROM docs WHERE col=?'),
  log: sql.prepare("SELECT id, body, ver FROM docs WHERE col=? AND json_extract(body,'$.cid')=? ORDER BY json_extract(body,'$.u') DESC LIMIT ?"),
  mine: sql.prepare("SELECT id, body, ver FROM docs WHERE col='chats' AND EXISTS(SELECT 1 FROM json_each(body,'$.members') WHERE value=?)"),
};
let ver = Date.now() * 1000;
const read = p => { const r = q.get.get(p); return r ? JSON.parse(r.body) : null; };

/* ---------- email codes ---------- */
const CODE_MIN = 10, RESEND_S = 60, TRIES = 5, PER_HOUR = 5, DAYS = 30;
const sha = s => createHash('sha256').update(s).digest('hex');
const challenges = new Map(); // id -> {email, hash, exp, tries, ok}
const hits = new Map();       // rate-limit key -> [times]
const used = (key, ms) => { const l = (hits.get(key) || []).filter(t => t > Date.now() - ms); l.length ? hits.set(key, l) : hits.delete(key); return l; };
const hit = key => hits.set(key, [...(hits.get(key) || []), Date.now()]);
setInterval(() => { const n = Date.now(); for (const [k, c] of challenges) if (c.exp < n) challenges.delete(k); for (const k of [...hits.keys()]) used(k, 3600e3); q.oldSess.run(n); }, 600e3).unref();
const invited = e => TEST || ALLOWED.includes('*') || ALLOWED.includes(e) || ALLOWED.includes(e.slice(e.lastIndexOf('@')));
const fail = (status, error, extra) => { throw Object.assign(new Error(error), { status, extra }); };

async function start({ email }, ip) {
  email = String(email || '').trim().toLowerCase();
  if (email.length > 200 || !/^[^\s@<>",;:()]+@[^\s@<>",;:()]+\.[a-z0-9-]{2,}$/.test(email)) fail(400, 'Enter a valid email address.');
  const recent = used('e:' + email, 3600e3), last = recent.at(-1) || 0, left = Math.ceil((last + RESEND_S * 1000 - Date.now()) / 1000);
  if (left > 0) fail(429, `Wait ${left} seconds before asking for another code.`, { wait: left });
  if (recent.length >= PER_HOUR || used('i:' + ip, 3600e3).length >= 30) fail(429, 'Too many codes requested. Try again in an hour.');
  hit('e:' + email); hit('i:' + ip);
  const id = randomBytes(24).toString('base64url'), code = String(randomInt(0, 1e6)).padStart(6, '0'), ok = invited(email);
  challenges.set(id, { email, hash: sha(id + code), exp: Date.now() + CODE_MIN * 60e3, tries: 0, ok });
  // Not awaited, and the same answer either way, so nobody can test which emails are invited.
  if (ok && mailer) mailer.sendMail({
    from: env.MAIL_FROM, to: email, subject: `${code} is your Pigeon code`,
    text: `Your Pigeon login code is ${code}\n\nIt works for ${CODE_MIN} minutes. Don't share it with anyone.\nIf you didn't ask for this, you can ignore this email.`,
  }).catch(e => console.error('Email could not be sent:', e.message));
  return { id, wait: RESEND_S, ...(TEST ? { testCode: code } : {}) };
}
function verify({ id, code }) {
  const c = challenges.get(String(id));
  if (!c || c.exp < Date.now()) fail(400, 'That code has expired. Ask for a new one.');
  if (++c.tries > TRIES) { challenges.delete(String(id)); fail(429, 'Too many wrong tries. Ask for a new code.'); }
  const a = Buffer.from(sha(String(id) + String(code || '').replace(/\D/g, ''))), b = Buffer.from(c.hash);
  if (!timingSafeEqual(a, b) || !c.ok) fail(400, 'That code isn’t right. Check the email and try again.');
  challenges.delete(String(id));
  let uid = q.user.get(c.email)?.id;
  if (!uid) { uid = 'u_' + randomBytes(12).toString('hex'); q.addUser.run(uid, c.email, Date.now()); }
  const token = randomBytes(32).toString('base64url');
  q.addSess.run(sha(token), uid, Date.now() + DAYS * 864e5);
  return token;
}
const tokenOf = req => /(?:^|;\s*)pigeon=([\w-]+)/.exec(req.headers.cookie || '')?.[1] || '';
const session = req => { const t = tokenOf(req); return t ? q.sess.get(sha(t), Date.now()) : null; };
const cookie = (v, age) => `pigeon=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${TEST ? '' : '; Secure'}`;
const sameSite = req => { try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; } };

/* ---------- web server ---------- */
const page = fs.readFileSync(path.join(DIR, 'public/index.html'), 'utf8');
const hashes = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
const HEAD = {
  'Content-Security-Policy': `default-src 'none'; script-src ${hashes}; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(TEST ? {} : { 'Strict-Transport-Security': 'max-age=31536000' }),
};
const body = req => new Promise((ok, no) => { let s = ''; req.on('data', d => { s += d; if (s.length > 4000) { no(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); } }); req.on('end', () => { try { const o = JSON.parse(s || '{}'); ok(o && typeof o === 'object' ? o : {}); } catch { no(Object.assign(new Error('Bad request'), { status: 400 })); } }); });
const server = http.createServer(async (req, res) => {
  const json = (s, o, h = {}) => { res.writeHead(s, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...h }); res.end(JSON.stringify(o)); };
  try {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url === '/') { res.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(page); }
    if (req.method === 'GET' && url === '/api/me') { const s = session(req); return json(200, s ? { id: s.uid, email: s.email } : { test: TEST }); }
    if (req.method !== 'POST') return json(404, { error: 'Not found' });
    if (!sameSite(req)) return json(403, { error: 'Open Pigeon directly and try again.' });
    const b = await body(req), ip = env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : req.socket.remoteAddress;
    if (url === '/api/start') return json(200, await start(b, ip));
    if (url === '/api/verify') return json(200, { ok: true }, { 'Set-Cookie': cookie(verify(b), DAYS * 86400) });
    if (url === '/api/logout') { const h = sha(tokenOf(req)); q.delSess.run(h); for (const c of conns) if (c.hash === h) c.ws.close(4401); return json(200, { ok: true }, { 'Set-Cookie': cookie('', 0) }); }
    json(404, { error: 'Not found' });
  } catch (e) { if (!e.status) console.error(e); json(e.status || 500, { error: e.status ? e.message : 'Something went wrong. Try again.', ...e.extra }); }
});

/* ---------- who may read and write what ---------- */
const bad = () => { throw { code: 'invalid_argument' }; };
const isObj = o => o && typeof o === 'object' && !Array.isArray(o);
const clean = (o, d = 0) => { if (d > 12) bad(); if (o && typeof o === 'object') for (const k of Object.keys(o)) { if (k === '__proto__' || k === 'constructor' || k === 'prototype') bad(); clean(o[k], d + 1); } return o; };
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) if (isObj(v) && isObj(a[k])) merge(a[k], v); else a[k] = v; return a; };
const member = (uid, cid) => typeof cid === 'string' && !!read('chats/' + cid)?.members?.includes(uid);
const split = p => { if (typeof p !== 'string' || p.length > 400 || !/^[\w~.-]+(\/[\w~.-]+)*$/.test(p)) bad(); return p.split('/'); };
const canRead = (uid, p, doc) => { const s = split(p);
  if (s[0] === 'people') return s.length === 2;
  if (s[0] === 'data') return s.length === 4 && s[1] === 'users' && s[2] === uid;
  if (s[0] === 'chats') return s.length === 2 && !!doc?.members?.includes(uid);
  if (s[0] === 'logs') return s.length === 4 && !!doc && member(uid, doc.cid);
  return false; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const onlyMine = (uid, a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => k === uid || same(a[k], b[k]));
function checkWrite(uid, p, old, next) { const s = split(p);
  if (s[0] === 'people') return s.length === 2 && s[1] === uid && next;
  if (s[0] === 'data') return s.length === 4 && s[1] === 'users' && s[2] === uid;
  if (s[0] === 'logs') { if (s.length !== 4 || s[1] !== uid || !['c', 'p'].includes(s[2])) return false; if (!next) return s[2] === 'p'; return (!old || old.cid === next.cid) && member(uid, next.cid); }
  if (s[0] === 'chats') {
    if (s.length !== 2 || !next || !Array.isArray(next.members) || next.members.length > 30 || !next.members.every(m => typeof m === 'string' && read('people/' + m))) return false;
    if (!old) return next.members.includes(uid) && next.by === uid && ['dm', 'group'].includes(next.kind);
    if (!old.members.includes(uid)) return false;                                         // members only
    if (old.kind === 'dm' && !same(old.members, next.members)) return false;
    if (!old.members.every(m => m === uid || next.members.includes(m))) return false;     // nobody can remove someone else
    if (!['kind', 'by', 'made'].every(k => same(old[k], next[k]))) return false;
    if (!Object.keys(old.keys).every(k => same(old.keys[k], next.keys?.[k]) || !old.members.includes(k))) return false;
    if (!same(old.last, next.last) && next.last?.by !== uid) return false;
    return onlyMine(uid, old.cnt, next.cnt) && onlyMine(uid, old.rd, next.rd);
  }
  return false; }

/* ---------- live sync ---------- */
const conns = new Set(), leases = new Map();
const wss = new WebSocketServer({ noServer: true, maxPayload: 600e3 });
server.on('upgrade', (req, sock, head) => {
  if (req.url !== '/ws' || !sameSite(req)) return sock.destroy();
  const s = session(req);
  wss.handleUpgrade(req, sock, head, ws => s ? connect(ws, s.uid, sha(tokenOf(req))) : ws.close(4401));
});
const run = (c, s) => { // resend only the documents that changed
  let rows;
  if (s.col === 'people') rows = q.list.all('people');
  else if (s.col === 'chats') rows = q.mine.all(c.uid);
  else rows = member(c.uid, s.cid) ? q.log.all(s.col, s.cid, 30) : [];
  const seen = new Map(rows.map(r => [r.id, r.ver])), up = rows.filter(r => s.seen.get(r.id) !== r.ver);
  if (s.sent && !up.length && seen.size === s.seen.size) return;
  s.seen = seen; s.sent = true;
  c.send({ sub: s.id, order: rows.map(r => r.id), docs: up.map(r => [r.id, JSON.parse(r.body)]) });
};
const changed = (col, cid) => { for (const c of conns) for (const s of c.subs.values()) if (s.col === col && (!s.cid || s.cid === cid)) run(c, s); };
const presence = () => { const all = [...conns]; for (const c of all) c.send({ peers: all.map(x => ({ by: x.uid, isMe: x.uid === c.uid, presence: { typing: x.typing && member(c.uid, x.typing) ? x.typing : null } })) }); };
let pt; const soon = () => { pt ??= setTimeout(() => { pt = null; presence(); }, 100); };

const ops = {
  get(c, { p }) { const d = read(p); return canRead(c.uid, p, d) ? d : null; },
  write(c, { p, d, op }) {
    const old = read(p); let next = null;
    if (op !== 'delete') { if (!isObj(d)) bad(); clean(d); if (op === 'update' && !old) bad(); next = op === 'update' ? merge(structuredClone(old), d) : d; }
    if (p.startsWith('chats/') && old && op === 'set') bad();
    if (!checkWrite(c.uid, p, old, next)) bad();
    const parts = p.split('/'), id = parts.pop(), col = parts.join('/');
    if (next) { const s = JSON.stringify(next); if (s.length > 400e3) bad(); q.put.run(p, col, id, s, ++ver); } else q.del.run(p);
    changed(col, (next || old)?.cid);
    if (col === 'chats' && old && !same(old.members, next.members)) for (const x of conns) for (const s of x.subs.values()) if (s.cid === id) run(x, s);
    return true;
  },
  acquire(c, { p, holder, ttl }) { split(p); const k = p.startsWith('data/') ? c.uid + p : p, l = leases.get(k), n = Date.now(); if (l && l.exp > n && l.holder !== holder) return false; if (leases.size > 5000) for (const [a, b] of leases) if (b.exp < n) leases.delete(a); leases.set(k, { holder, exp: n + Math.min(+ttl || 8000, 10000) }); return true; },
  sub(c, { id, col, cid }) {
    if (c.subs.size > 100) throw { code: 'resource_exhausted' };
    if (!['people', 'chats'].includes(col) && !(/^logs\/[\w-]+\/c$/.test(col) && typeof cid === 'string')) bad();
    const s = { id, col, cid: col.startsWith('logs') ? cid : null, seen: new Map() }; c.subs.set(id, s); run(c, s); return true;
  },
  unsub(c, { id }) { c.subs.delete(id); return true; },
  typing(c, { cid }) { c.typing = typeof cid === 'string' ? cid : null; soon(); return true; },
};
function connect(ws, uid, hash) {
  const c = { ws, uid, hash, subs: new Map(), typing: null, alive: true, n: 0, send: o => ws.readyState === 1 && ws.send(JSON.stringify(o)) };
  conns.add(c); soon();
  ws.on('pong', () => c.alive = true); ws.on('error', () => {}); ws.on('close', () => { conns.delete(c); soon(); });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return ws.close(1003); }
    if (!isObj(m)) return ws.close(1003);
    try {
      if (++c.n > 300) throw { code: 'resource_exhausted' };
      if (!Object.hasOwn(ops, m.do)) bad();
      c.send({ re: m.re, ok: ops[m.do](c, m) });
    } catch (e) { if (!e?.code || e instanceof Error) console.error(e); c.send({ re: m.re, err: e instanceof Error ? 'unavailable' : e.code }); }
  });
}
setInterval(() => { for (const c of conns) c.n = 0; }, 10e3).unref();
setInterval(() => { for (const c of conns) { if (!c.alive || !q.sess.get(c.hash, Date.now())) { c.ws.close(c.alive ? 4401 : 1001); if (!c.alive) c.ws.terminate(); continue; } c.alive = false; c.ws.ping(); } }, 30e3).unref();

// In test mode the code is shown on screen, so only this computer may connect.
server.listen(PORT, TEST ? '127.0.0.1' : '0.0.0.0', () => console.log(TEST
  ? `Pigeon TEST MODE: http://localhost:${PORT}  (codes show on screen, no emails are sent)`
  : `Pigeon is running on port ${PORT}. Codes are sent by email from ${env.MAIL_FROM}.`));
if (mailer) mailer.verify().then(() => console.log('Mail server login works.'), e => console.error('Mail server problem:', e.message));
