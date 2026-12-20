/**
 * Avani & Co. Real Estate — backend for bamacoast.com
 *
 * This app serves the site (public/index.html) AND exposes a small API that:
 *   1. Replaces the old Claude-artifact `window.storage` calls with a real,
 *      permanent database (Supabase/Postgres) — used for leads, agents,
 *      broker passcode, and EmailJS config.
 *   2. Proxies real MLS listing data from Bridge Interactive using the
 *      Server Token, so that secret token is NEVER sent to the browser.
 *
 * Deploy target: GoDaddy Node.js Hosting (beta).
 * All secrets below are read from environment variables — set these in
 * GoDaddy's app settings after deployment. Never hard-code real values here.
 */

// Some hosting platforms have broken/unreliable outbound IPv6 routing while still
// resolving external hostnames to IPv6 addresses by default, causing Node's fetch()
// to fail with a generic "fetch failed" error. Forcing IPv4-first DNS resolution
// works around this in most cases.
require('dns').setDefaultResultOrder('ipv4first');

const crypto = require('crypto');
const express = require('express');
const path = require('path');
const fs = require('fs');   /* reads the app shell for direct listing URLs */
const { createClient } = require('@supabase/supabase-js');

/* ==================== FILE STORAGE (server v215) ====================
   ⚠ WHY THIS EXISTS. Every upload on this site used to be stored as base64 INSIDE
   its kv_store row: agent documents, the PDF behind each CMA link, receipt photos.
   Supabase's free DATABASE stops at 500MB, and base64 is 33% bigger than the file
   it encodes, so a 4MB photo took 5.4MB of the only 500MB there is. Supabase also
   gives 1GB of FILE storage, counted separately, and the site was using none of it.

   So: files go in the bucket, the row keeps the facts about the file. A 4MB photo
   now costs the database about 300 bytes.

   Three properties this is built around, in order of how much they matter:

   1. A ROW THAT HAS NOT BEEN MIGRATED STILL WORKS. Every read tries the bucket
      first and falls back to the base64 still in the row. Nothing has to be
      migrated for the site to keep working, which is what makes the migration
      safe to run in pieces, safe to stop half way, and safe to run at all.
   2. THE ROW KEEPS ITS BASE64 UNTIL THE COPY IS PROVEN. Migration writes to the
      bucket, reads it back, compares it byte for byte, and only then rewrites the
      row without the base64. A failed verify leaves the row exactly as it was.
   3. A BUCKET WE CANNOT REACH DOES NOT STOP AN AGENT WORKING. The upload falls
      back to the old row storage — but loudly: it is counted, logged, reported by
      /api/health and shown on the Storage page. A silent fallback is how you end
      up back here with a full database and no idea why. */

const FILE_BUCKET = (process.env.SUPABASE_BUCKET || 'uploads').replace(/[^a-z0-9-]/gi, '') || 'uploads';

/* Supabase's free FILE storage allowance, separate from the 500MB database. */
const FILE_LIMIT_BYTES = Math.max(0, Number(process.env.FILE_LIMIT_BYTES) || 0)
  || 1024 * 1024 * 1024;

const fileStore = {
  bucket: FILE_BUCKET,
  ready: false, checkedAt: null, error: null,
  puts: 0, gets: 0, deletes: 0, bytesPut: 0,
  fallbacks: 0, lastFallbackAt: null, lastFallbackWhy: null,
};

/* Make sure the bucket exists, once, at startup. Created private — these are
   signed disclosures, clients' ID documents and contracts, and a public bucket
   would make every one of them readable by anyone who guessed the path. */
async function fileStoreInit() {
  if (!supabase) { fileStore.error = 'no database configured'; return false; }
  fileStore.checkedAt = new Date().toISOString();
  try {
    const { data: buckets, error } = await supabase.storage.listBuckets();
    if (error) throw new Error(error.message);
    if ((buckets || []).some(b => b.name === FILE_BUCKET)) {
      fileStore.ready = true;
      fileStore.error = null;
      console.log(`[files] bucket "${FILE_BUCKET}" ready`);
      return true;
    }
    const { error: mkErr } = await supabase.storage.createBucket(FILE_BUCKET, { public: false });
    if (mkErr) throw new Error(mkErr.message);
    fileStore.ready = true;
    fileStore.error = null;
    console.log(`[files] bucket "${FILE_BUCKET}" created (private)`);
    return true;
  } catch (e) {
    fileStore.ready = false;
    fileStore.error = e.message;
    /* Loud, because the consequence of not noticing is a database that fills up
       again while everything looks fine. */
    console.error(`[files] BUCKET NOT AVAILABLE — uploads will go into the database `
      + `instead, which is what we are trying to stop. Reason: ${e.message}`);
    return false;
  }
}

function fileSafeExt(ext) {
  return String(ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
}

/* kind is the folder: docs, cma, receipts. id is already generated and unique. */
function fileKeyFor(kind, id, ext) {
  const k = String(kind).replace(/[^a-z]/gi, '');
  const safeId = String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  return `${k}/${safeId}.${fileSafeExt(ext)}`;
}

async function filePut(path, buf, mime) {
  if (!fileStore.ready) return { ok: false, error: fileStore.error || 'bucket not ready' };
  try {
    const { error } = await supabase.storage.from(FILE_BUCKET)
      .upload(path, buf, { contentType: mime || 'application/octet-stream', upsert: true });
    if (error) throw new Error(error.message);
    fileStore.puts++;
    fileStore.bytesPut += buf.length;
    return { ok: true, path };
  } catch (e) {
    console.error(`[files] put failed for ${path}: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

async function fileGet(path) {
  if (!path || !fileStore.ready) return null;
  try {
    const { data, error } = await supabase.storage.from(FILE_BUCKET).download(path);
    if (error) throw new Error(error.message);
    if (!data) return null;
    const buf = Buffer.from(await data.arrayBuffer());
    fileStore.gets++;
    return buf;
  } catch (e) {
    console.error(`[files] get failed for ${path}: ${e.message}`);
    return null;
  }
}

async function fileDel(path) {
  if (!path || !fileStore.ready) return false;
  try {
    const { error } = await supabase.storage.from(FILE_BUCKET).remove([path]);
    if (error) throw new Error(error.message);
    fileStore.deletes++;
    return true;
  } catch (e) {
    console.error(`[files] delete failed for ${path}: ${e.message}`);
    return false;
  }
}

/* What every upload route calls. Hands back either a bucket path or the base64 to
   put in the row, never both, and never nothing. */
async function fileStash(kind, id, raw, mime, ext) {
  const buf = Buffer.from(raw, 'base64');
  const path = fileKeyFor(kind, id, ext);
  const put = await filePut(path, buf, mime);
  if (put.ok) return { path, inRow: null };
  fileStore.fallbacks++;
  fileStore.lastFallbackAt = new Date().toISOString();
  fileStore.lastFallbackWhy = put.error;
  console.error(`[files] FELL BACK TO THE DATABASE for ${kind}/${id} — ${put.error}`);
  return { path: null, inRow: raw };
}

/* ⚠ ONE READER FOR ALL THREE STORES, and the reason the migration is safe. A
   migrated row carries storagePath; one that has not been migrated still carries
   its base64. This tries the bucket, then the row. If the path is recorded but the
   object has gone AND the row no longer has the base64, it returns null so the
   caller can answer honestly instead of sending an empty file. */
async function fileBytes(rec, field) {
  if (!rec) return null;
  if (rec.storagePath) {
    const buf = await fileGet(rec.storagePath);
    if (buf && buf.length) return buf;
  }
  const raw = String(rec[field] || '').replace(/^data:[^,]*,/, '');
  if (!raw) return null;
  try { return Buffer.from(raw, 'base64'); } catch (e) { return null; }
}

/* How much the bucket holds, so the Storage page can show both numbers. */
async function fileStoreUsage() {
  if (!fileStore.ready) return { ready: false, bytes: 0, count: 0, error: fileStore.error };
  let bytes = 0, count = 0;
  try {
    for (const folder of ['docs', 'cma', 'receipts']) {
      for (let from = 0; from < 10000; from += 100) {
        const { data, error } = await supabase.storage.from(FILE_BUCKET)
          .list(folder, { limit: 100, offset: from });
        if (error) throw new Error(error.message);
        const rows = data || [];
        for (const o of rows) {
          count++;
          bytes += Number((o.metadata && o.metadata.size) || 0);
        }
        if (rows.length < 100) break;
      }
    }
  } catch (e) {
    return { ready: true, bytes, count, error: e.message };
  }
  return { ready: true, bytes, count, error: null, limitBytes: FILE_LIMIT_BYTES };
}

// ---------- brokerage identity ----------
// The trade name exactly as licensed with the Alabama Real Estate Commission.
// AREC Rule 790-X-3-.16 requires this name, not an abbreviation, on advertising.
// The LLC below is the legal entity and belongs only in a copyright notice.
const BROKERAGE_NAME = 'Avani & Co Real Estate Southern Sands';
const BROKERAGE_LEGAL_ENTITY = 'Avani & Co Real Estate LLC';
/* CAN-SPAM requires a real postal address in every commercial email. This is not
   decoration — an email without it is a violation on its own. */
const BROKERAGE_ADDRESS = '191 Northshore Circle, Suite 100-D, Gulf Shores, AL 36542';
/* ⚠ A background sweep has no req, so it cannot build an origin the way every route
   does. Set PUBLIC_ORIGIN in the host environment if the domain ever changes; the
   fallback is the live site. An origin that is wrong here breaks the unsubscribe
   link, which is the one link with a statutory penalty behind it. */
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || 'https://bamacoast.com').replace(/\/+$/, '');
const BROKERAGE_PHONE = '251-229-3216';

/* ⚠ ONE PLACE. Written here, reported by /version and /api/health, and checked
   against the cut filename before anything is sent. A build label that lived in
   a second place is how six releases went out stamped v433 while the broker was
   told to look for v438 — he read the stamp, believed the upload had failed, and
   two working days went into chasing a deploy that had worked. */
const SERVER_VERSION = 'v264';
const BOOTED_AT = new Date();

const app = express();

/* ==================== HTTPS BEHIND THE PROXY ====================
   ⚠ GoDaddy terminates TLS in front of this process, so the request that arrives
   here is plain HTTP. Without `trust proxy`, `req.protocol` returns "http" and the
   TWENTY-TWO places that build `${req.protocol}://${req.get('host')}` all emit
   http:// URLs. That was live and it was doing real damage:

     - sitemap.xml advertised http:// URLs to Google
     - every article and area page emitted an http:// <link rel="canonical">, which
       Google treats as a different origin from the https:// page it crawled
     - OG tags, agent-page URLs and listing share links, all http://
     - password reset, client reset and agent login links, emailed as http://
     - click-tracking and listing-photo URLs inside alert emails

   `trust proxy` makes Express read X-Forwarded-Proto, which fixes all of them at once
   rather than editing twenty-two call sites and hoping the twenty-third remembers. */
app.set('trust proxy', true);

/* ⚠ Belt and braces: if the proxy does not send X-Forwarded-Proto at all, trust proxy
   has nothing to read and req.protocol stays "http". Anything that is not a local
   development host is served over https in practice, so force it. Shadows the getter
   on the request object itself, which keeps all twenty-two call sites untouched. */
app.use((req, res, next) => {
  const host = String(req.get('host') || '');
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
  if (!local && req.protocol !== 'https') {
    Object.defineProperty(req, 'protocol', { value: 'https', configurable: true });
  }
  next();
});

// Flyer PDFs run to a few megabytes, so the old 2mb ceiling rejected them.
app.use(express.json({ limit: '14mb' }));
/* ⚠ Needed for the contact form on a shared listing page. That page is
   server-rendered and must work with no JavaScript at all — shared links get
   opened in the stripped-down browsers inside Facebook and Messenger — so the
   form posts the ordinary way and the server has to be able to read it. */
app.use(express.urlencoded({ extended: false, limit: '256kb' }));

/* ==================== COMPRESSION (server v235) ====================
   ⚠ WHY. index.html is 1.9MB and was leaving this server uncompressed, so a
   shared listing link took about ten seconds to show a price on a weak cell
   signal and two seconds on good 4G — measured, not estimated. Gzipped the
   same page is roughly 0.6MB. Nothing about the page changes; there are simply
   fewer bytes to carry.

   Written against zlib rather than the `compression` package on purpose: this
   app has two dependencies and deploys by pulling from GitHub, and a failed
   npm install on the host would take the whole site down to save a require.

   DISABLE_GZIP=1 in the hosting environment turns it off with no code change,
   in case GoDaddy's own proxy turns out to compress as well. */
const zlib = require('zlib');
const GZIP_OFF = String(process.env.DISABLE_GZIP || '') === '1';
const GZIP_MIN = 1024;              // below this the headers cost more than the saving
const _gzCache = new Map();         // sha1 -> gzipped Buffer
const GZ_CACHE_MAX = 12;            // ~8MB at 0.6MB a page; the host is small

function gzipCached(str) {
  /* The shell is rebuilt per listing (its title and description differ), so the
     cache is keyed by content, not by route. Hashing 1.9MB costs a few
     milliseconds; gzipping it costs sixty, and would otherwise be paid on
     every single visit. */
  const h = crypto.createHash('sha1').update(str).digest('base64');
  const hit = _gzCache.get(h);
  if (hit) { _gzCache.delete(h); _gzCache.set(h, hit); return hit; }   // keep recent
  const buf = zlib.gzipSync(str, { level: 6 });
  if (_gzCache.size >= GZ_CACHE_MAX) _gzCache.delete(_gzCache.keys().next().value);
  _gzCache.set(h, buf);
  return buf;
}

app.use((req, res, next) => {
  if (GZIP_OFF) return next();
  if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return next();
  const send = res.send.bind(res);
  res.send = (body) => {
    try {
      /* Only strings: a Buffer we did not build could be an image, and
         re-encoding a response that is already encoded would produce garbage. */
      if (typeof body === 'string' && body.length >= GZIP_MIN
          && !res.getHeader('Content-Encoding')) {
        /* ⚠ THE CONTENT TYPE MUST BE SETTLED BEFORE THE STRING BECOMES A BUFFER.
           Express decides it from what it is handed: a string with no type set
           becomes text/html, a Buffer with no type set becomes
           application/octet-stream. Compressing turns one into the other, so
           every route that sent a page WITHOUT calling res.type('html') first
           silently changed from a page the browser renders into a file the
           browser downloads. That is what happened to the shared-list links
           the day compression went in (v235) — the link produced a download
           instead of opening. Doing here what res.send(string) would have done
           keeps the behaviour identical for every such route.
           The earlier comment here claimed this only ran for responses that
           already carried a type. It never checked that, and nothing enforced
           it. */
        if (!res.getHeader('Content-Type')) res.type('html');
        const buf = gzipCached(body);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.removeHeader('Content-Length');
        return send(buf);
      }
    } catch (e) {
      /* A failure here must never cost the visitor the page. */
      console.warn('[gzip] falling back to uncompressed:', e.message);
    }
    return send(body);
  };
  next();
});

// ---------- Supabase (leads / agents / settings storage) ----------
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
let supabase = null;
if (SUPABASE_URL && SUPABASE_SERVICE_KEY) {
  supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
} else {
  console.warn('[startup] SUPABASE_URL / SUPABASE_SERVICE_KEY not set — /api/kv routes will return errors until configured.');
}
const KV_TABLE = 'kv_store';

/* ==================== DATABASE TIMEOUTS (server v237) ====================
   ⚠ WHY. Every database call in this file was a bare `await` with no time
   limit. That is fine when the database answers or refuses — but when it
   accepts the connection and then never replies, which is how a Supabase
   project behaves while it is wedged, the await never settles. The request
   hangs, the browser spins, and nothing is ever logged. On 7 December the
   agent sign-in spun, and so did /api/agent/login-check — the one page whose
   whole job is to say what is broken. A diagnostic that can hang is useless at
   exactly the moment it is needed.

   Racing a timer does not cancel the query; the socket is left to the client
   library. What it does is let the request ANSWER, with a real reason, instead
   of holding a browser tab open forever.

   Eight seconds is far longer than a healthy query here (tens of milliseconds)
   and far shorter than a person's patience. DB_TIMEOUT_MS overrides it from the
   hosting environment if it ever needs to change without a deploy. */
const DB_TIMEOUT_MS = Math.max(1000, Number(process.env.DB_TIMEOUT_MS) || 8000);
/* The diagnostic is deliberately more impatient than ordinary traffic: its job
   is to tell you the database is not answering, and taking forty seconds to say
   so is indistinguishable from the hang it is reporting. Worst case now is this
   ceiling twice — the probes together, then the write and the read. */
const DIAG_TIMEOUT_MS = 4000;

function withDbTimeout(thenable, label, ms) {
  const limit = Math.max(500, Number(ms) || DB_TIMEOUT_MS);
  let timer;
  const ceiling = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error('the database did not answer within '
                          + (limit / 1000) + ' seconds');
      e.code = 'ETIMEDOUT';
      e.timedOut = true;
      e.op = label;
      reject(e);
    }, limit);
  });
  /* Promise.resolve() because a supabase query builder is a thenable, not a
     Promise, and Promise.race is specified for promises. */
  return Promise.race([Promise.resolve(thenable), ceiling])
    .finally(() => clearTimeout(timer));
}

function requireSupabase(res) {
  if (!supabase) {
    res.status(503).json({ error: 'Database not configured yet. Set SUPABASE_URL and SUPABASE_SERVICE_KEY in the hosting environment variables.' });
    return false;
  }
  return true;
}

// GET a single key -> { key, value }. A key that was never written comes back as
// value:null with missing:true, NOT a 404 — absent is a normal state here.
// ---------- server-side sessions ----------
// Until now every /api/kv call was unauthenticated: anyone who knew the URL
// could read every lead, commission and agent profile. Sessions fix that, and
// let the server enforce who may see what rather than trusting the browser.
const SESSION_HOURS = 12;

/* ⚠ "REMEMBER ME ON THIS COMPUTER" DID NOTHING ON THIS SIDE.
   All the tick box ever decided was localStorage over sessionStorage in the
   browser, so the token survived closing the tab — and then the server expired
   EVERY session at twelve hours regardless. That is why the broker was signing
   in again every time he came back, on his phone and his desktop both, having
   ticked the box on each of them.
   A remembered session now lasts thirty days, and it SLIDES: any day it is used,
   the thirty days start again, so a session in regular use never asks twice.
   Not remembered still means twelve hours, which is the right answer for a
   borrowed or shared machine. */
const REMEMBER_DAYS = 30;
const sessionLifeMs = remember =>
  remember ? REMEMBER_DAYS * 86400 * 1000 : SESSION_HOURS * 3600 * 1000;

function newToken() {
  return 'sess_' + Date.now().toString(36) + '_' +
    Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('');
}

/* ⚠ WHY SESSIONS ARE ALSO HELD IN MEMORY (server v226).
   A session is a row in kv_store, so it survives a restart and would work across
   several processes. But it meant the database was in the path of EVERY
   authenticated request: when Supabase stopped handing out connections on
   18 November, `getSetting` returned null for every lookup, null is
   indistinguishable from "no such token", and the whole agent side answered
   "Sign in to access this." to a broker who was already signed in.

   So the database stays the source of truth across restarts, and this Map is
   checked first. A pool timeout of a few seconds or a few hours no longer signs
   anyone out mid-sentence. The trade: a session revoked directly in the database
   stays usable in a running process until it expires — logout clears this Map,
   which is the path that actually matters, and the bound below keeps a
   long-running process from growing without limit. */
const sessionCache = new Map();
const SESSION_CACHE_MAX = 500;

function cacheSession(token, rec) {
  if (!token || !rec) return;
  /* Map preserves insertion order, so the first key is the oldest. Re-inserting
     moves a token to the back, so active sessions are not evicted first. */
  sessionCache.delete(token);
  while (sessionCache.size >= SESSION_CACHE_MAX) {
    const oldest = sessionCache.keys().next().value;
    if (oldest === undefined) break;
    sessionCache.delete(oldest);
  }
  sessionCache.set(token, rec);
}

function uncacheSession(token) { if (token) sessionCache.delete(token); }

async function createSession(agent, remember) {
  const token = newToken();
  const rec = {
    agentId: agent.id, role: agent.role || 'agent', name: agent.name || '',
    email: agent.email || '',            // so replies to a sent flyer reach the agent
    createdAt: new Date().toISOString(),
    remember: !!remember,
    expiresAt: new Date(Date.now() + sessionLifeMs(remember)).toISOString(),
  };
  /* ⚠ The return value used to be thrown away. setSetting answers false on a
     failed write, so when the database was refusing writes this function handed
     back a token that existed NOWHERE, login replied `ok:true`, and the very next
     request 401'd. That is exactly the "it doesn't reject my password, it just
     won't let me in" reported on 18 November. The caller is told now. */
  const persisted = await setSetting('session:' + token, rec);
  if (!persisted) {
    console.error('[session] could not be saved to the database — holding it in '
      + 'memory only; it will not survive a restart');
  }
  cacheSession(token, rec);
  return { token, expiresAt: rec.expiresAt, persisted };
}

function sessionLive(rec) {
  if (!rec || !rec.agentId) return false;
  if (rec.expiresAt && new Date(rec.expiresAt) < new Date()) return false;
  return true;
}

/* A remembered session in regular use is pushed back out to its full thirty days.
   ⚠ At most once a day, and never awaited. Writing on every authenticated
   request would put the database back in the path of all of them, which is the
   thing the session cache above exists to avoid; and a failed renewal is not
   worth failing a request over, because the session is live either way. */
function maybeRenew(token, rec) {
  try {
    if (!rec || !rec.remember || !rec.expiresAt) return;
    const left = new Date(rec.expiresAt).getTime() - Date.now();
    if (!(left < (REMEMBER_DAYS - 1) * 86400 * 1000)) return;   // already renewed today
    rec.expiresAt = new Date(Date.now() + sessionLifeMs(true)).toISOString();
    cacheSession(token, rec);
    Promise.resolve(setSetting('session:' + token, rec)).catch(e =>
      console.warn('[session] renewal not saved:', e && e.message));
  } catch (e) { console.warn('[session] renewal threw:', e.message); }
}

async function getSession(req) {
  const hdr = req.headers.authorization || '';
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  if (!token) return null;

  /* Memory first — see the note on sessionCache. Expiry is still enforced here,
     so a cached session is not a longer-lived one. */
  const hit = sessionCache.get(token);
  if (hit) {
    if (sessionLive(hit)) { maybeRenew(token, hit); return hit; }
    uncacheSession(token);
    return null;
  }

  const rec = await getSetting('session:' + token);
  if (!sessionLive(rec)) return null;
  cacheSession(token, rec);
  maybeRenew(token, rec);
  return rec;
}

function isStaff(sess) { return sess && (sess.role === 'broker' || sess.role === 'admin'); }

/* Client accounts get their own tokens, entirely separate from agent sessions.
   Before this, a client id was the only credential and ids are millisecond
   timestamps — so anyone could walk the range and read every client's name,
   email, favorites and saved searches. */
const CLIENT_SESSION_DAYS = 30;

async function createClientSession(clientId) {
  const token = 'cli_' + Date.now().toString(36) + '_' +
    crypto.randomBytes(18).toString('hex');
  await setSetting('clientSession:' + token, {
    clientId,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + CLIENT_SESSION_DAYS * 86400 * 1000).toISOString(),
  });
  return token;
}

async function getClientSession(req) {
  const hdr = req.headers.authorization || '';
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  if (!token || !token.startsWith('cli_')) return null;
  const rec = await getSetting('clientSession:' + token);
  if (!rec || !rec.clientId) return null;
  if (rec.expiresAt && new Date(rec.expiresAt) < new Date()) return null;
  return rec;
}

/* A client may only touch their own record. Staff may look, for support. */
async function requireClientSelf(req, res, id) {
  const cs = await getClientSession(req);
  if (cs && cs.clientId === id) return true;
  const sess = await getSession(req);
  if (isStaff(sess)) return true;
  console.warn(`[security] blocked unauthenticated access to client ${id}`);
  res.status(403).json({ error: 'Not permitted.' });
  return false;
}

async function requireSession(req, res) {
  const sess = await getSession(req);
  if (!sess) {
    res.status(401).json({ error: 'Sign in to access this.' });
    return null;
  }
  return sess;
}

/* What an agent may touch. Staff (broker/admin) are unrestricted. */
/* Admins handle commissions, expenses and accounts — not leads. Client contact
   details are deliberately out of their reach so they can't be passed around. */
/* Public visitors have no session, but they must still be able to submit a
   lead and read the handful of settings the public site needs. Anything else
   stays behind authentication. */
function publicWriteAllowed(key) {
  return String(key || '').startsWith('lead:');
}
const PUBLIC_READ_KEYS = ['settings:viewLimit', 'settings:testimonials', 'settings:reviewLink',
                          'settings:exitIntent',    // wording for the leaving-the-site prompt
                          'settings:beachReel'];    // homepage photographs
function publicReadAllowed(key) {
  return PUBLIC_READ_KEYS.includes(String(key || ''));
}

function protectedKvKey(key) {
  return /^(session|clientSession|clientReset|agentHR|trackerTok|ohTok|ssTok|doc|dripDispatch|prospectPrefs):/i.test(String(key || ''));
}
function adminBlocked(key) {
  const k = String(key || '');
  return k.startsWith('lead:') || ['settings:leadArchive','settings:dripCampaigns','settings:dripBuiltinPaused','settings:playbooks'].includes(k);
}

function keyAllowedForAgent(key, sess, write) {
  const k = String(key || '');
  // their own profile only
  if (k.startsWith('agentProfile:')) return k === 'agentProfile:' + sess.agentId;
  // plans and plan history are read-only to agents
  if (k === 'settings:agentPlans' || k === 'settings:agentPlanHistory') return !write;  // staff bypass this check entirely
  // the official ledger is broker-written; agents read a filtered copy
  if (k === 'settings:closedDeals') return !write;
  // admin machinery is off limits
  if (k === 'settings:adminRequests' || k === 'settings:adminBypass') return false;
  if (k.startsWith('session:') || k.startsWith('clientSession:')
      || k.startsWith('clientReset:')) return false;
  // HR records hold taxpayer IDs and go through their own routes only
  if (k.startsWith('agentHR:')) return false;
  // trackers go through their own routes; the token index must never be listable
  if (k.startsWith('trackerTok:')) return false;
  if (k.startsWith('ohTok:')) return false;
  if (k.startsWith('ssTok:')) return false;
  if (k.startsWith('savedSearch:')) return k.startsWith('savedSearch:' + sess.agentId + ':');
  if (k.startsWith('openHouse:')) return k.startsWith('openHouse:' + sess.agentId + ':');
  if (k.startsWith('tracker:')) return k.startsWith('tracker:' + sess.agentId + ':');
  // Anything not named above was previously readable by any signed-in agent —
  // including settings:leadArchive, the entire archived lead history. Shared
  // keys are now allowlisted, so a new key is private until it is listed.
  const AGENT_READABLE = new Set([
    'settings:viewLimit', 'settings:testimonials', 'settings:reviewLink',
    'settings:agentPlans', 'settings:agentPlanHistory', 'settings:closedDeals',
    'settings:expenses', 'settings:dealSubmissions', 'settings:officeCalendar',
    'settings:resourceLinks', 'settings:marketingPolicy', 'settings:exitIntent',
    'settings:beachReel',
  ]);
  if (k.startsWith('settings:')) return AGENT_READABLE.has(k) && !write;
  if (k.startsWith('lead:')) return true;                 // ownership checked separately
  if (k.startsWith('agentAlerts:')) return k === 'agentAlerts:' + sess.agentId;
  if (k.startsWith('agentPublic:')) return true;          // public profile data
  // personal CRM preferences — tab order and the like. Own record only: without
  // this the catch-all below would let any agent read or overwrite anyone else's.
  if (k.startsWith('crmPrefs:')) return k === 'crmPrefs:' + sess.agentId;
  // an agent's own diary. The office calendar is a settings key the broker writes
  // and everyone reads.
  if (k.startsWith('calendar:')) return k === 'calendar:' + sess.agentId;
  /* An agent's own record of their deals. Deliberately nothing to do with
     settings:closedDeals, which is the broker's ledger — keeping them apart means
     an agent can keep whatever notes they like without any risk of moving a
     number the brokerage counts. */
  if (k.startsWith('agentDeals:')) return k === 'agentDeals:' + sess.agentId;
  // personal task list, what has been ticked, and the end-of-day log
  if (k.startsWith('crmTasks:')) return k === 'crmTasks:' + sess.agentId;
  // each agent decides what reaches them, without asking the broker
  if (k.startsWith('notify:')) return k === 'notify:' + sess.agentId;
  // Marketing projects are per agent: marketing:<agentId>:<projectId>.
  // Staff bypass this function entirely, which is how the broker sees all of them.
  if (k.startsWith('marketing:')) return k.startsWith('marketing:' + sess.agentId + ':');
  /* ⚠ DOCUMENTS ARE NOT REACHABLE THROUGH THIS ROUTE AT ALL. They are keyed
     doc:<random>, and the catch-all below would have let any signed-in agent read
     or overwrite any other agent's by guessing — a signed disclosure, a client's
     ID, a contract. /api/docs checks ownership on every read; this says the
     generic key route is not another way in. */
  if (k.startsWith('doc:')) return false;
  return true;
}

/* Trim shared arrays down to the requesting agent's own rows. */
function scopeValueForAgent(key, value, sess) {
  if (!Array.isArray(value)) return value;
  if (key === 'settings:closedDeals' || key === 'settings:expenses' || key === 'settings:dealSubmissions') {
    return value.filter(v => v && v.agentId === sess.agentId);
  }
  return value;
}

app.get('/api/kv/:key', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await getSession(req);
  if (!sess) {
    if (!publicReadAllowed(req.params.key)) {
      return res.status(401).json({ error: 'Sign in to access this.' });
    }
  }
  if (sess && sess.role === 'admin' && adminBlocked(req.params.key)) {
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  if (sess && !isStaff(sess) && !keyAllowedForAgent(req.params.key, sess, false)) {
    return res.status(403).json({ error: 'Not permitted.' });
  }
  if (protectedKvKey(req.params.key)) {
    console.warn(`[security] blocked direct read of a session token`);
    return res.status(403).json({ error: 'Not permitted.' });
  }
  try {
    const { data, error } = await supabase
      .from(KV_TABLE)
      .select('value')
      .eq('key', req.params.key)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    /* ⚠ A key that has never been written is a NORMAL state for a key-value store,
       not a failure. Answering 404 made the browser log a red error on every page
       load for every feature nobody has set up yet — drip campaigns, tasks, deal
       submissions, plan history — and five permanent red lines is how you stop
       reading the console at all. That is not free: the counters reading zero and the
       flyer autofill throwing both sat in that noise.
       storeGet() already turns 404 into null, so it keeps working either way. */
    if (!data) return res.json({ key: req.params.key, value: null, missing: true });

    // Individual leads are stored one per key, so array scoping doesn't cover
    // them — an agent could otherwise read any lead by its id.
    if (sess && !isStaff(sess) && String(req.params.key).startsWith('lead:')) {
      const owner = data.value && data.value.assignedAgentId;
      if (owner && owner !== sess.agentId) {
        console.warn(`[security] agent ${sess.agentId} blocked reading lead owned by ${owner}`);
        return res.status(403).json({ error: 'Not your lead.' });
      }
    }

    const value = (!sess || isStaff(sess)) ? data.value : scopeValueForAgent(req.params.key, data.value, sess);
    res.json({ key: req.params.key, value });
  } catch (e) {
    console.error('[GET /api/kv/:key] failed:', e, 'cause:', e.cause);
    res.status(500).json({ error: e.message, cause: e.cause ? String(e.cause) : null });
  }
});

// LIST keys by prefix -> { keys: [...] }
app.get('/api/kv', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  {
    const prefix = (req.query.prefix || '').toString();
    if (sess.role === 'admin' && adminBlocked(prefix)) {
      return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
    }
    if (!isStaff(sess) && (prefix.startsWith('session:') || prefix.startsWith('agentProfile:'))) {
      return res.status(403).json({ error: 'Not permitted.' });
    }
    // Nobody lists session tokens, staff included. An admin who could enumerate
    // these could read one and assume the broker's session, defeating every
    // broker-account protection below.
    if (prefix.startsWith('session:') || prefix.startsWith('clientSession:')
        || prefix.startsWith('clientReset:') || prefix.startsWith('agentHR:')
        || prefix.startsWith('trackerTok:') || prefix.startsWith('ohTok:')
        || prefix.startsWith('ssTok:')) {
      console.warn(`[security] ${sess.agentId} (${sess.role}) blocked from listing session tokens`);
      return res.status(403).json({ error: 'Not permitted.' });
    }
  }
  try {
    const prefix = (req.query.prefix || '').toString();
    // escape % and _ so a prefix like "lead:" doesn't accidentally wildcard-match
    const escaped = prefix.replace(/[%_]/g, c => '\\' + c);
    const { data, error } = await supabase
      .from(KV_TABLE)
      .select('key')
      .ilike('key', `${escaped}%`);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ keys: (data || []).map(r => r.key).filter(k =>
      !protectedKvKey(k) && !(sess.role === 'admin' && adminBlocked(k)) &&
      (isStaff(sess) || keyAllowedForAgent(k, sess, false))) });
  } catch (e) {
    console.error('[GET /api/kv] failed:', e, 'cause:', e.cause);
    res.status(500).json({ error: e.message, cause: e.cause ? String(e.cause) : null });
  }
});

// SET (upsert) a key -> { ok: true }
app.post('/api/kv', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await getSession(req);
  if (protectedKvKey((req.body || {}).key)) return res.status(403).json({ error: 'Not permitted.' });
  if (!sess) {
    // a visitor submitting an inquiry — leads only, nothing else
    if (!publicWriteAllowed((req.body || {}).key)) {
      return res.status(401).json({ error: 'Sign in to access this.' });
    }
  }
  if (sess && sess.role === 'admin' && adminBlocked((req.body || {}).key)) {
    console.warn(`[security] admin ${sess.agentId} blocked from writing a lead`);
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  if (sess && !isStaff(sess) && !keyAllowedForAgent((req.body || {}).key, sess, true)) {
    console.warn(`[security] agent ${sess.agentId} blocked writing ${(req.body||{}).key}`);
    return res.status(403).json({ error: 'Not permitted.' });
  }
  // Writing a lead: it has to already be theirs. Passing it to a colleague is
  // allowed — that's the transfer — but taking someone else's is not.
  if (sess && !isStaff(sess) && String((req.body || {}).key).startsWith('lead:')) {
    try {
      const { data: existing } = await supabase.from('kv_store')
        .select('value').eq('key', (req.body || {}).key).maybeSingle();
      const currentOwner = existing && existing.value && existing.value.assignedAgentId;
      if (currentOwner && currentOwner !== sess.agentId) {
        console.warn(`[security] agent ${sess.agentId} blocked writing a lead owned by ${currentOwner}`);
        return res.status(403).json({ error: 'Not your lead.' });
      }
    } catch (e) { /* new lead, nothing to compare */ }
  }
  try {
    const { key, value } = req.body || {};
    if (!key) return res.status(400).json({ error: 'key is required' });
    if (!sess && (!value || typeof value !== 'object' || key !== 'lead:' + String(value.id || ''))) return res.status(400).json({error:'Invalid inquiry.'});
    const safeValue = sess ? value : {...value};
    if (!sess) { delete safeValue.drip; delete safeValue.unsubscribed; delete safeValue.laneLocked; delete safeValue.laneLog; delete safeValue.stageHistory; safeValue.stage='New'; }
    const row = { key, value:safeValue, updated_at: new Date().toISOString() };
    // A public form may create an inquiry, never overwrite an existing record.
    const { error } = await (sess ? supabase.from(KV_TABLE).upsert(row) : supabase.from(KV_TABLE).insert(row));
    if (error) return res.status(error.code === '23505' ? 409 : 500).json({ error: error.code === '23505' ? 'Inquiry already exists.' : 'Could not save record.' });
    res.json({ ok: true });
  } catch (e) {
    console.error('[POST /api/kv] failed:', e, 'cause:', e.cause);
    res.status(500).json({ error: e.message, cause: e.cause ? String(e.cause) : null });
  }
});

// DELETE a key -> { ok: true }
app.delete('/api/kv/:key', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (protectedKvKey(req.params.key)) return res.status(403).json({ error: 'Not permitted.' });
  if (!isStaff(sess) && String(req.params.key).startsWith('lead:')) {
    const { data, error } = await supabase.from(KV_TABLE).select('value').eq('key', req.params.key).maybeSingle();
    if (error || !data || data.value?.assignedAgentId !== sess.agentId) return res.status(403).json({error:'Not your lead.'});
  }
  if (sess.role === 'admin' && adminBlocked(req.params.key)) {
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  if (!isStaff(sess) && !keyAllowedForAgent(req.params.key, sess, true)) {
    return res.status(403).json({ error: 'Not permitted.' });
  }
  try {
    const { error } = await supabase
      .from(KV_TABLE)
      .delete()
      .eq('key', req.params.key);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) {
    console.error('[DELETE /api/kv/:key] failed:', e, 'cause:', e.cause);
    res.status(500).json({ error: e.message, cause: e.cause ? String(e.cause) : null });
  }
});

// ---------- MLS listings proxy (Bridge Data Output) ----------
// What the public homepage shows by default: genuinely available listings.
// Pending and under-contract are still searchable via the Status filter.
const ACTIVE_ONLY = "StandardStatus eq 'Active'";
const STATUS_CLAUSE = "(StandardStatus eq 'Active' or StandardStatus eq 'Active Under Contract' or StandardStatus eq 'Pending')";

// Avani's market is the Baldwin County coast. The raw feed is newest-first,
// which buries beach listings under Mobile County volume — so we pull Baldwin
// explicitly, then rank what comes back by how close it is to home.
const BEACH_CITIES = ['gulf shores','orange beach','fort morgan','perdido beach','ono island',
                      'bon secour','gulf highlands','laguna key'];
const EASTERN_SHORE = ['fairhope','daphne','spanish fort','point clear','montrose','magnolia springs',
                       'barnwell','belforest','battles wharf','malbis'];

function marketRank(row) {
  const city = String(row.City || '').toLowerCase().trim();
  const county = String(row.CountyOrParish || '').toLowerCase();
  if (BEACH_CITIES.includes(city)) return 0;          // the beach first
  if (EASTERN_SHORE.includes(city)) return 1;         // then the bay
  if (county.startsWith('baldwin')) return 2;         // rest of Baldwin
  if (county.startsWith('escambia') || county.startsWith('santa rosa')) return 3;  // NW Florida
  if (county.startsWith('mobile')) return 4;          // Mobile County
  return 5;                                            // everywhere else
}

function sortByMarket(rows) {
  return rows.slice().sort((a, b) => {
    const r = marketRank(a) - marketRank(b);
    if (r !== 0) return r;
    return new Date(b.ModificationTimestamp || 0) - new Date(a.ModificationTimestamp || 0);
  });
}

/* ==================== MLS SOURCES (server 181) ====================
   TWO BRIDGE ACCOUNTS, NOT ONE KEY WITH TWO DATASETS. Bridge confirmed (server 136)
   that Baldwin REALTORS is a separate Bridge account from Gulf Coast — separate
   login, separate credentials — because the Baldwin account is tied to the member
   record in Baldwin's own system. The 404s on 'baldwin' were the Gulf Coast key
   being asked about a dataset it has no account for. So every query that used to
   hit one dataset with one token now fans out over a list of {dataset, token}.

   ⚠ A source is live only when BOTH its dataset code and its token are set. With
   Baldwin dark, every function below behaves exactly as the single-source code did
   — same request, same $skip, same shape — which is what makes this safe to deploy
   BEFORE the Baldwin credentials exist. Nothing changes on the site until both
   BRIDGE_BALDWIN_DATASET and BRIDGE_BALDWIN_TOKEN are set. */
/* ⚠ ADDING A THIRD MLS LATER TAKES NO CODE CHANGE. Set four environment
   variables on the host and restart — nothing in this file needs editing:

       MLS3_ID=pensacola
       MLS3_LABEL=Pensacola MLS
       MLS3_DATASET=<the short dataset code, not the UUID>
       MLS3_TOKEN=<that account's server token>

   Slots MLS1 through MLS8 are scanned. Check it worked at /api/health, which
   lists every live source, and inspect the new feed's fields with
   /api/mls-test?source=pensacola before pointing the public site at it.

   ⚠ Remember the county allowlist below. A new feed whose listings sit outside
   COVERED_COUNTIES will connect successfully and still show nothing — set
   MLS_COUNTIES at the same time. That trap is why health reports both. */
function mlsSlots() {
  const out = [];
  for (let i = 1; i <= 8; i++) {
    const dataset = process.env[`MLS${i}_DATASET`];
    const token   = process.env[`MLS${i}_TOKEN`];
    if (!dataset || !token) continue;
    out.push({
      id:    process.env[`MLS${i}_ID`]    || `mls${i}`,
      label: process.env[`MLS${i}_LABEL`] || `MLS ${i}`,
      /* MLSn_ATTRIBUTION is the IDX credit line that MLS requires. It falls back
         to the label, which is almost certainly not the wording they mandate —
         set it explicitly when you add a feed. */
      attribution: process.env[`MLS${i}_ATTRIBUTION`] || process.env[`MLS${i}_LABEL`] || '',
      dataset, token,
    });
  }
  return out;
}

/* The two named slots stay for the variable names already set on the host.
   Everything after them comes from MLS1..MLS8. */
/* ⚠ Order is the dedupe tie-break, so gulf stays FIRST while both are live: a
   property in both feeds keeps the ListingKey already in clients' favorites, in
   past alert emails and in indexed /listing/KEY URLs. Reordering this list
   silently rewrites which key wins. When the Gulf Coast access ends, clear
   BRIDGE_SERVER_TOKEN — do not reorder.
   ⚠ BRIDGE_DATASET keeps its 'gcmls2' default so this refactor cannot turn an
   existing feed off by itself. Removing a feed is clearing its token. */
/* ⚠ `attribution` is the IDX credit line, and it is per feed because it is a
   compliance obligation rather than a label. It drifted once already: the site
   went on crediting "Gulf Coast MLS — Mobile Area Association of REALTORS®"
   after that feed was gone and every listing on the page came from Baldwin.
   Displaying one MLS's data under another's name breaches both of their IDX
   rules. It is derived from the live sources now so it cannot say something the
   data does not support.

   ⚠ Confirm the exact required wording with each MLS. They specify it, it
   differs between them, and "close enough" is not a defence. */
const MLS_SOURCES_ALL = [
  { id: 'gulf',    label: 'Gulf Coast MLS',
    attribution: 'Gulf Coast MLS — Mobile Area Association of REALTORS®',
    dataset: process.env.BRIDGE_DATASET || 'gcmls2',
    token:   process.env.BRIDGE_SERVER_TOKEN || process.env.BRIDGE_TOKEN || '' },
  { id: 'baldwin', label: 'Baldwin REALTORS',
    /* ⚠ "ASSOCIATION", not "Board". The Participant Data Access Agreement PDF
       says "Baldwin County Board of REALTORS® Multiple Listing Service", and an
       earlier build used that. But the Bridge dashboard says "Baldwin County
       Association of REALTORS®", and all three live Baldwin IDX sites checked
       use Association too — e.g. "Listing information © 2026 Baldwin County
       Association of REALTORS® MLS". The agreement text looks like older
       boilerplate. Worth one email to BRMLS to settle; if they say Board, this
       line and the copyright below are the only two places to change. */
    attribution: 'Baldwin County Association of REALTORS® MLS',
    /* s.B.13 prescribes the copyright notice, with the year replaced on
       1 January. Computed rather than typed, because a hard-coded year goes
       stale silently and nobody notices until someone checks in March. */
    copyright: () => `© ${new Date().getFullYear()} Baldwin County Association of REALTORS® MLS`,
    dataset: process.env.BRIDGE_BALDWIN_DATASET || '',
    token:   process.env.BRIDGE_BALDWIN_TOKEN   || '' },
  ...mlsSlots(),
];

/* The credit line for whatever is actually live, joined when more than one feed
   is serving. Empty string when nothing is configured — a caller showing no
   listings must not print a credit for data it is not displaying. */
function mlsAttribution() {
  const names = mlsSources().map(s => s.attribution || s.label).filter(Boolean);
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

function mlsCopyright() {
  const notes = mlsSources().map(s => (typeof s.copyright === 'function' ? s.copyright() : '')).filter(Boolean);
  return notes.join(' · ');
}

/* ⚠ BRMLS IDX Rules s.18.3.8 requires ALL THREE of these statements on the site,
   not just the reliability one we had. The wording tracks the rule closely on
   purpose — this is prescribed text, not marketing copy, and "the gist of it" is
   not compliance. s.18.3.7 separately requires the MLS be shown as the source,
   which is what mlsAttribution() supplies.

   ⚠ Do not trim this to fit a layout. If it does not fit, change the layout. */
function mlsIdxDisclaimer() {
  const src = mlsAttribution();
  return 'IDX information is provided exclusively for consumers’ personal, non-commercial use '
    + 'and may not be used for any purpose other than to identify prospective properties '
    + 'consumers may be interested in purchasing. Data is deemed reliable but is not '
    /* Naming ourselves as well as the MLS follows the most carefully drafted of
       the local IDX sites — "not guaranteed accurate by the MLS or Mobile Bay
       Realty" — and it disclaims our own accuracy, not just theirs. */
    + 'guaranteed accurate by the MLS or ' + BROKERAGE_NAME
    + (src ? '. Listing data courtesy of ' + src : '')
    + '. Listings may be from other brokerages. Equal Housing Opportunity.';
}

function mlsSources() {
  const live = MLS_SOURCES_ALL.filter(s => s.dataset && s.token);
  /* ⚠ Deduped by id AND by dataset. Pointing a numbered slot at a dataset one of
     the named slots already serves would otherwise query it twice and halve the
     usable page size for no reason. First definition wins. */
  const seenId = new Set(), seenDs = new Set();
  return live.filter(s => {
    if (seenId.has(s.id) || seenDs.has(s.dataset)) return false;
    seenId.add(s.id); seenDs.add(s.dataset);
    return true;
  });
}
function mlsConfigured()     { return mlsSources().length > 0; }
function mlsSourceById(id)   { return mlsSources().find(s => s.id === id) || null; }

function mlsUrl(src, params) {
  const u = new URL(`https://api.bridgedataoutput.com/api/v2/OData/${encodeURIComponent(src.dataset)}/Property`);
  u.searchParams.set('access_token', src.token);
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  });
  return u.toString();
}

/* One source, one request. Never throws — a feed that is down must not take the
   site down with it, so the failure is reported in the return value and the
   caller decides. */
/* ⚠ NEVER LET THE PROXY DECIDE. A request that hangs until GoDaddy's CDN gives
   up comes back as a 502 Bad Gateway HTML page, which tells the user nothing and
   told us the wrong thing three times. A feed that is too slow must fail HERE,
   as JSON, with a reason. */
const MLS_TIMEOUT_MS = Number(process.env.MLS_TIMEOUT_MS || 9000);

async function mlsFetchOne(src, params, { timeoutMs = MLS_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(mlsUrl(src, params), { signal: ctrl.signal });
    const text = await r.text().catch(() => '');
    const ms = Date.now() - started;
    if (!r.ok) {
      console.error(`[mls:${src.id}] ${r.status} in ${ms}ms: ${text.slice(0, 200)}`);
      return { src, ok: false, status: r.status, ms, rows: [], count: null, detail: text.slice(0, 300) };
    }
    let json = {};
    try { json = JSON.parse(text); }
    catch (e) { return { src, ok: false, status: 200, ms, rows: [], count: null, detail: 'Feed returned non-JSON.' }; }
    /* Tag every row with the feed it came from. Non-RESO fields, prefixed, so they
       cannot collide with anything Bridge sends now or later. The detail lookup and
       the photo proxy both need to know which account to ask. */
    const rows = (json.value || []).map(row => {
      try { row._src = src.id; row._srcLabel = src.label; } catch (e) {}
      return row;
    });
    return { src, ok: true, status: 200, ms, rows,
             count: json['@odata.count'] != null ? json['@odata.count'] : null };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(e.message || ''));
    const ms = Date.now() - started;
    console.error(`[mls:${src.id}] ${aborted ? `timed out after ${ms}ms` : 'threw: ' + e.message}`);
    return { src, ok: false, status: aborted ? 504 : 0, ms, rows: [], count: null,
             detail: aborted
               ? `The MLS did not answer within ${Math.round(timeoutMs / 1000)}s.`
               : e.message };
  } finally {
    clearTimeout(timer);
  }
}

/* ⚠ Gulf Shores and Orange Beach are IN Baldwin County, so the two feeds overlap
   and a dual-listed property arrives twice under two different ListingKeys. Matched
   on the street address, normalised — unit numbers kept, because 1104 and 1105 are
   different condos. */
function mlsDedupeKey(r) {
  const a = String(r.UnparsedAddress || '').toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\b(unit|apt|apartment|ste|suite|lot)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return a || null;
}

/* ==================== SELLER OPT-OUT (server 186) ====================
   BRMLS IDX Rules s.18.2.3: a listing may be shown "except where a seller has
   directed their listing broker to withhold their listing OR the listing's
   property address from all display on the Internet". The feed carries both
   switches — "Display on the Internet" and "Address Display" are in BRMLS's own
   authorised-field list.

   ⚠ We were honouring NEITHER. Every listing came through regardless of what the
   seller had asked for, which is a rule violation on someone else's listing and
   exactly the kind of thing their listing broker notices and reports.

   ⚠ Only an explicit `false` suppresses. A missing field means the feed did not
   say, and defaulting that to "withhold" would empty the site; defaulting it to
   "show" matches how the data behaved before these switches were read at all. */
function mlsDisplayable(r) {
  return r.InternetEntireListingDisplayYN !== false;
}

/* Address withheld but the listing itself still displayable. The address is
   stripped server-side rather than hidden in the markup, so it never reaches the
   browser in a payload someone can read. */
function mlsApplyAddressOptOut(r) {
  if (r.InternetAddressDisplayYN === false) {
    try {
      r._addressWithheld = true;
      r.UnparsedAddress = '';
      r.StreetNumber = ''; r.StreetName = ''; r.StreetSuffix = '';
      r.StreetDirPrefix = ''; r.StreetDirSuffix = '';
      r.UnitNumber = '';
      /* City, state and postcode stay: s.18.2.3 covers the property address, and
         a listing with no location at all is useless in a search. */
    } catch (e) {}
  }
  return r;
}

/* Source order is the tie-break, and that is deliberate: when the same property is
   in both feeds the incumbent Gulf Coast record wins, so it keeps the ListingKey
   that is already sitting in clients' favorites, in past alert emails and in
   indexed /listing/KEY URLs. A rule that picked "whichever copy has more photos"
   would be better data and would silently change keys whenever a photo was added. */
/* ==================== COVERAGE (server 182) ====================
   The counties this brokerage actually sells in. Mobile County came out when the
   Mobile MLS access ended: removing the word "Mobile" from the menus did not stop
   Mobile listings appearing, because /api/listings tops up from the whole feed and
   /api/search never filtered by county at all.

   ⚠ Filtered HERE, in the merge, so every caller inherits it — search, the
   homepage, market stats, the market letter, saved-search alerts and comps. A
   filter added per route is a filter somebody forgets on the seventh route.

   ⚠ A listing whose CountyOrParish is EMPTY is kept, not dropped. An unknown
   county is a gap in the feed's data, and silently losing real inventory is worse
   than showing one that sorts last anyway under marketRank(). Only a county we can
   positively read and do not cover is excluded.

   ⚠ Baldwin only, because Baldwin is the only MLS we hold. Widen it by setting
   MLS_COUNTIES — a comma-separated list, matched as a prefix on CountyOrParish,
   so "santa rosa" catches "Santa Rosa County":

       MLS_COUNTIES=baldwin,escambia,santa rosa

   Set it in the same breath as adding a feed. A new MLS whose listings all sit
   outside this list will connect cleanly and display nothing. */
const COVERED_COUNTIES = (process.env.MLS_COUNTIES || 'baldwin')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

function mlsCovered(row) {
  const c = String(row.CountyOrParish || '').toLowerCase().trim();
  if (!c) return true;                       // unknown — keep, see above
  return COVERED_COUNTIES.some(x => c.startsWith(x));
}

/* ⚠ The SAME restriction expressed as an OData clause, so the feed does the work.
   Filtering only in JS meant a request for 24 listings fetched 24, threw away the
   ~22% outside Baldwin County, and rendered about 19 — and `total` came back as
   the unfiltered count, overstating every result header on the site. Asking for
   one listing could return none at all, which is how this surfaced.

   ⚠ Live county values are inconsistent: "Baldwin", "Mobile County",
   "Escambia County, AL". contains() rather than eq for that reason.

   ⚠ A listing with an EMPTY CountyOrParish is excluded by this clause, where
   mlsCovered() in JS would keep it. Accepted deliberately: a correct count is
   worth more than the rare blank-county record, and the field is populated on
   every row sampled from this feed. mlsCovered() stays as the backstop. */
function mlsCountyClause() {
  if (!COVERED_COUNTIES.length) return '';
  const esc = s => String(s).replace(/'/g, "''");
  const parts = COVERED_COUNTIES.map(c => `contains(CountyOrParish,'${esc(c.replace(/\b\w/g, m => m.toUpperCase()))}')`);
  return parts.length === 1 ? parts[0] : `(${parts.join(' or ')})`;
}

/* Bolt the county clause onto a caller's filter. */
function mlsWithCounty(filter) {
  const c = mlsCountyClause();
  if (!c) return filter || '';
  return filter ? `${filter} and ${c}` : c;
}

/* dedupe defaults to TRUE, which is what every existing caller wants: one card per
   property, however many feeds carry it and however many times it has been listed.

   ⚠ /api/property-history passes false, and must. The dedupe key is the address
   with the unit word stripped, so three records for one house — sold 2014, sold
   2021, on the market now — collapse into one, and a history lookup gets a single
   row where the whole point is the sequence. */
function mlsMerge(results, { dedupe = true } = {}) {
  const seen = new Set();
  const out = [];
  for (const res of results) {
    if (!res.ok) continue;
    for (const row of res.rows) {
      if (!mlsCovered(row)) continue;
      if (!mlsDisplayable(row)) continue;   // s.18.2.3 seller opt-out
      mlsApplyAddressOptOut(row);
      if (dedupe) {
        const k = mlsDedupeKey(row);
        if (k) { if (seen.has(k)) continue; seen.add(k); }
      }
      out.push(row);
    }
  }
  out.sort((x, y) => new Date(y.ModificationTimestamp || 0) - new Date(x.ModificationTimestamp || 0));
  return out;
}

/* The one entry point. Returns { value, total, sources, partial, configured }.
   `partial` means at least one live feed failed and the results are incomplete —
   callers that show a count should say so rather than quietly under-reporting. */
async function mlsQuery({ filter, top = 24, skip = 0, select, dedupe = true,
    orderby = 'ModificationTimestamp desc', count = true, county = true } = {}) {
  const srcs = mlsSources();
  if (!srcs.length) return { value: [], total: 0, sources: [], partial: false, configured: false };

  const multi = srcs.length > 1;
  /* ⚠ $skip is not passed through to the feeds any more, for either count of
     sources. Page three of the merged, filtered list is not page three of any
     feed: rows still drop out after the fetch (seller opt-outs, and the dedupe
     when two feeds overlap), so the slice has to happen here. Each source is
     asked for everything up to the end of the requested page, and OVER-ASKED by
     a margin so those drop-outs do not leave the page short. That is the bug
     this replaced — top=1 returned nothing at all because the single row fetched
     was then filtered away.

     The county restriction now goes to the feed instead, which is what makes
     this affordable: the margin only has to cover opt-outs, not the ~22% of the
     feed that sits outside Baldwin County. */
  const want = skip + top;
  const need = Math.min(Math.ceil(want * 1.3) + 5, 400);
  /* ⚠ The county clause is a substring scan. Against ~5,000 active listings that
     is free; against 153,558 closed ones it is not, and it is redundant when the
     caller has already pinned an exact town. Callers that have done so pass
     county:false. mlsCovered() still filters in JS, so nothing outside the
     allowlist can slip through either way. */
  const params = { $filter: county ? mlsWithCounty(filter) : filter, $top: need, $orderby: orderby };
  if (count)  params.$count = 'true';
  if (select) params.$select = select;

  const results = await Promise.all(srcs.map(s => mlsFetchOne(s, params)));
  const okResults = results.filter(r => r.ok);
  const merged = mlsMerge(results, { dedupe });
  const value = merged.slice(skip, skip + top);

  let total = null;
  if (okResults.some(r => r.count != null)) {
    total = okResults.reduce((n, r) => n + (r.count || 0), 0);
  }
  return {
    value, total,
    /* Approximate with two feeds: the totals are summed before duplicates are
       removed, because Bridge counts its own dataset and knows nothing of ours. */
    totalApprox: multi,
    partial: okResults.length < results.length,
    configured: true,
    sources: results.map(r => ({ id: r.src.id, label: r.src.label, ok: r.ok,
                                 status: r.status, ms: r.ms, count: r.count,
                                 detail: r.ok ? undefined : r.detail })),
  };
}

/* Find one listing by key across every live feed. Tries the sources in order and
   returns the first hit, so a bare key from an old favorite or an indexed URL —
   saved long before Baldwin existed — still resolves without a source prefix. */
async function mlsFindByKey(key, { select } = {}) {
  const esc = String(key || '').replace(/'/g, "''").slice(0, 128);
  if (!esc) return null;
  for (const src of mlsSources()) {
    const params = { $filter: `ListingKey eq '${esc}' or ListingId eq '${esc}'`, $top: 1 };
    if (select) params.$select = select;
    const r = await mlsFetchOne(src, params);
    /* Coverage applies to a single lookup too. IDX display rules are about
       display, so a listing in a county we no longer carry must not render on a
       share page or a QR landing just because somebody has the old link. */
    /* s.18.2.3 applies to a direct lookup as much as to a search — a share link
       or a QR code must not be a way round a seller's opt-out. */
    const hit = (r.ok ? r.rows : []).find(x => mlsCovered(x) && mlsDisplayable(x));
    if (hit) return mlsApplyAddressOptOut(hit);
  }
  return null;
}

let listingsCache = { data: null, at: 0 };
// TODO: once you have the exact Bridge "Dataset" resource name for GCMLS,
// confirm this URL shape against Bridge's docs — it may need adjusting.
// Fetch a single listing by key — printed QR codes must keep working even after
// a listing falls outside the batch we cache for the homepage.
app.get('/api/listing/:key', async (req, res) => {
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });
  const key = String(req.params.key || '').slice(0, 128);
  try {
    /* ⚠ Searches every live feed in turn, not just the configured one. A printed QR
       code, a client's favorite or an indexed /listing/KEY URL carries a bare key
       with nothing in it to say which MLS it came from — most of them were saved
       before a second feed existed. Trying each source in order is what keeps all
       of those working. */
    const one = await mlsFindByKey(key);
    if (!one) return res.status(404).json({ error: 'Listing not found.' });

    /* ⚠ THIS ROUTE WAS STATUS-BLIND AND HAS NO SESSION, so anyone with a listing
       key — printed on a sign, guessed, or kept from months ago — could read the
       full record of an expired, withdrawn or canceled listing. The /listing/:key
       SHARE page has always filtered to Active; its JSON twin never did.

       It cannot simply be locked down: the CMA builder and the comps drawer both
       fetch through here and legitimately need sold and off-market records. So the
       session decides. A signed-in agent gets everything; the public gets the four
       statuses the public search allows. The fetch wrapper in the front end already
       sends an agent's token on every request, so neither caller changes. */
    const sess = await getSession(req);
    if (!sess) {
      const st = String(one.StandardStatus || '');
      if (!PUBLIC_STATUSES.includes(st)) {
        return res.status(404).json({ error: 'Listing not found.' });
      }
    }
    notePhotoHosts(one);
    res.json({ value: [one] });
  } catch (e) {
    console.error('[listing lookup] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ==================== WHAT THE PUBLIC MAY SEE (server v216) ====================
   ⚠ /api/search took `q.status` and dropped it straight into the OData filter, and
   the status dropdown on the website offered Canceled, Expired and Withdrawn. So
   the public site would show — and a bare URL would return — listings whose
   sellers are no longer under contract with anyone. That is information the MLS
   shares between its members; it is not ours to publish.

   The allowlist lives HERE, on the server, and not in the dropdown, because a
   dropdown is not a control. Anyone who can read the page can send any query
   string they like, and /api/search has no session at all.

   Three statuses are permitted in public: for sale, under contract, pending.
   Everything else is members-only and belongs behind a sign-in — see /api/prospect.

   ⚠ 'Closed' was on this list until 24 November and is deliberately off it now.
   Sold Price and Closed Date ARE in the authorised field list for this feed, and
   s.18.3.12 covers off-market listings, so public sold display reads as permitted
   — but BRMLS has never confirmed it in writing, and that question has been open
   since 28 October. Being licensed a field is not the same as being licensed to
   publish it: the same agreement puts automated valuation in a separate tier
   (Exhibit B, Firm Valuation), which shows this MLS does separate its permissions.
   Jimmy chose to take sold data off the public side entirely until they answer.

   Sold data is NOT gone — it stays in full behind a sign-in, where it feeds comps,
   CMAs, the prospecting list and the market section. If BRMLS confirms in writing,
   putting 'Closed' back on this line is the whole change on the public search
   side; the market section is gated separately at /api/market-stats. */
const PUBLIC_STATUSES = ['Active', 'Active Under Contract', 'Pending'];

/* ==================== WHICH STATUSES THIS FEED ACTUALLY HAS (server v251) ====
   The broker asked for five: Active, Coming Soon, Active New Construction,
   Active Under Contract and Pending — "as long as we are not violating the
   rules". Two of those cannot simply be typed in here.

   ⚠ "Active New Construction" IS NOT A RESO STATUS — the standard list is
   Active, Active Under Contract, Canceled, Closed, Coming Soon, Delete, Expired,
   Hold, Incomplete, Pending, Withdrawn — and the broker decided against it once
   he saw that. It is not a status here either. New construction is a property
   attribute, so if he wants it later it belongs beside the other property
   filters, not among the statuses. The `field` column stays, because it is what
   lets a candidate be matched on MlsStatus without rewriting this.

   ⚠ COMING SOON IS NOT IN THIS FEED. Baldwin's own agreement describes the IDX
   product as carrying "active and sold listings", Coming Soon appears nowhere in
   the IDX rules or in the Fields Authorized for Public Display, and several MLSs
   publish it to members and to VOW feeds but never to IDX. It is not a candidate
   here. If BRMLS adds it, one line below brings it back and the probe decides.

   So nothing here is assumed. Each candidate is ASKED FOR, once, and an option
   appears only if the feed answered with a listing. A filter that offers a
   status the feed does not carry returns an empty page that looks like the
   market rather than a bug — the same mistake the subtype picker made when it
   offered RESO names Baldwin has never used.

   The allowlist is the compliance line and it is deliberately short: anything
   still on the market. Closed and Sold stay out (members-only until BRMLS
   confirms in writing), and Expired, Canceled, Withdrawn and Hold are nobody's
   business on a public site. */
const STATUS_CANDIDATES = [
  { value: 'Active',                   field: 'StandardStatus', label: 'Active',
    blurb: 'On the market and taking offers' },
  { value: 'Active Under Contract',    field: 'StandardStatus', label: 'Active under contract',
    blurb: 'Offer accepted, backups may still be taken' },
  { value: 'Pending',                  field: 'StandardStatus', label: 'Pending',
    blurb: 'Under contract and heading to closing' },
];

/* On by default: everything somebody could still buy. Pending is offered but
   left off, because a buyer scrolling a search is looking for what they can go
   and see. One tap turns it on. */
/* ⚠ ACTIVE ALONE, exactly as it was. Showing under-contract homes by default
   would be a change to what every untouched search returns, and the broker asked
   for a BUTTON, not a new default — "leave everything else alone". One tap adds
   them. Making this ['Active', 'Active Under Contract'] is the whole change if
   he ever wants it. */
const STATUS_DEFAULT = ['Active'];

let statusCache = null, statusCachedAt = 0;
const STATUS_TTL_MS = 12 * 60 * 60 * 1000;

function statusClauseFor(list, esc) {
  const parts = [];
  for (const want of list) {
    const c = STATUS_CANDIDATES.find(s => s.value.toLowerCase() === String(want).toLowerCase());
    if (c) parts.push(`${c.field} eq '${esc(c.value)}'`);
  }
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : '(' + parts.join(' or ') + ')';
}

/* One tiny question per candidate: "is there a single listing in this status?"
   $top:1 and one field, so the whole discovery is five of the cheapest calls the
   feed takes, twice a day. */
async function statusOptions() {
  if (statusCache && Date.now() - statusCachedAt < STATUS_TTL_MS) return statusCache;
  if (!mlsConfigured()) return { options: [], fromFeed: false, error: 'no feed configured' };
  const esc = s => String(s).replace(/'/g, "''");
  const options = [];
  const notes = [];
  for (const c of STATUS_CANDIDATES) {
    let found = false;
    for (const src of mlsSources()) {
      try {
        const r = await mlsFetchOne(src, {
          $top: 1, $select: 'ListingKey',
          $filter: `${c.field} eq '${esc(c.value)}'`,
        });
        /* ⚠ A failed call is not an empty answer. MlsStatus may not be
           filterable on every dataset, and treating a 400 as "no listings"
           would quietly drop a status the broker asked for. It is noted
           instead, so the diagnostic can say which. */
        if (!r.ok) { notes.push(`${c.value}: ${src.id} ${r.status}`); continue; }
        if (r.rows && r.rows.length) { found = true; break; }
      } catch (e) { notes.push(`${c.value}: ${e.message}`); }
    }
    if (found) options.push({ value: c.value, label: c.label, blurb: c.blurb, field: c.field });
  }
  statusCache = { options, fromFeed: options.length > 0, notes,
                  at: new Date().toISOString() };
  statusCachedAt = Date.now();
  console.log('[statuses] the feed carries: '
    + (options.map(o => o.value).join(', ') || '(none)')
    + (notes.length ? ' | notes: ' + notes.join('; ') : ''));
  return statusCache;
}

/* ==================== SEARCHING THE WHOLE COUNTY (server v217) ====================
   The Where box only took a city or a ZIP, so there was no way to say "all of
   Baldwin County" — you had to leave it empty and hope, which nobody does.

   An empty box has always searched county-wide, because the feed is already
   restricted to the covered counties. This just gives that a name people can pick.
   Treated as "no city clause", not as a city called Baldwin. */
/* ==================== WHAT THE PERSON TYPED IN THE BOX (server v224) ====================
   ⚠ contains() ON THIS FEED IS CASE SENSITIVE, and this is where it hurt most. The
   search box sent the text exactly as typed:

       "18 Dune Ridge Rd"  -> 1 result
       "18 dune ridge"     -> 0 results
       "gulf shores"       -> 0 results

   So an address worked only if you happened to capitalise it the way the MLS
   stores it, and a city worked only if you picked it from the dropdown rather than
   typing it. That is why the box felt like it only took cities: the dropdown was
   quietly supplying the capitalisation.

   Each variant is sent against City AND UnparsedAddress, so one box takes a city,
   a street address or a ZIP without the person choosing which they are giving. */
function placeVariants(v) {
  const t = String(v || '').trim().replace(/\s+/g, ' ');
  if (!t) return [];
  /* Title Case every word — "18 dune ridge rd" becomes "18 Dune Ridge Rd", which
     is how MLS text is nearly always stored. */
  const title = t.replace(/[A-Za-z]+/g, w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return [...new Set([title, t, t.toUpperCase(), t.toLowerCase()])];
}

/* ⚠ Several places at once. The search box used to take one town and one only,
   which is wrong for a brokerage covering a whole county — "Gulf Shores and
   Orange Beach" is one ordinary question and it took two searches.

   Terms are separated by a PIPE, not a comma, and that is deliberate: a comma
   is part of ordinary addresses ("2400 Callaway Road, Gulf Shores"), so
   splitting on one would cut a typed address in half and search for a street
   and a town separately. A pipe never appears in an address. Anything typed
   free-hand still arrives as a single term and behaves exactly as before.

   County-wide among several terms wins outright: asking for "all of Baldwin
   County or Foley" is asking for the county, and ANDing it down to Foley would
   quietly return less than either term alone. */
/* ⚠ HALF THIS COAST IS NOT A CITY. Ono Island, Fort Morgan, Bon Secour, Point
   Clear, Battles Wharf, Josephine, Seminole — people here name the place they
   mean, and the MLS files every one of them under Orange Beach, Gulf Shores or
   Fairhope. Searching City and the street address found none of them: choosing
   Ono Island returned an empty page, which reads as "nothing for sale on Ono
   Island" rather than "this box cannot look there".
   SubdivisionName is where the MLS keeps the community, so that is the third
   field. Probed once rather than assumed — see subdivOk() — because a filter the
   feed refuses would take the whole search down with it, and an empty result is
   a far better failure than no results at all. */
let subdivMemo = null;
async function subdivOk() {
  if (subdivMemo !== null) return subdivMemo;
  if (!mlsConfigured()) return (subdivMemo = false);
  for (const src of mlsSources()) {
    try {
      const r = await mlsFetchOne(src, {
        $top: 1, $select: 'ListingKey', $filter: "contains(SubdivisionName,'a')",
      });
      if (r.ok) { console.log('[places] the feed can search by community name');
                  return (subdivMemo = true); }
      console.warn('[places] the feed refuses SubdivisionName (' + r.status
        + ') — community names will only match city and address');
    } catch (e) { console.warn('[places] SubdivisionName probe:', e.message); }
  }
  return (subdivMemo = false);
}

function placeClause(term, esc, withSubdivision) {
  const terms = String(term || '').split('|')
    .map(s => s.trim()).filter(Boolean);
  if (!terms.length) return null;
  if (terms.some(isCountyWide)) return null;      // no narrowing at all

  const groups = [];
  for (const t of terms) {
    const parts = [];
    for (const v of placeVariants(t)) {
      parts.push(`contains(City,'${esc(v)}')`);
      parts.push(`contains(UnparsedAddress,'${esc(v)}')`);
      if (withSubdivision) parts.push(`contains(SubdivisionName,'${esc(v)}')`);
    }
    /* A bare five-digit number is a ZIP, and PostalCode is an exact field. */
    if (/^\d{5}$/.test(t)) parts.push(`PostalCode eq '${esc(t)}'`);
    if (parts.length) groups.push(parts.join(' or '));
  }
  if (!groups.length) return null;
  return '(' + groups.join(' or ') + ')';
}

const COUNTY_WIDE = [
  'all', 'all of baldwin county', 'all of baldwin', 'baldwin', 'baldwin county',
  'baldwin co', 'county', 'countywide', 'county wide', 'entire county',
  'all cities', 'anywhere', 'everywhere',
];
function isCountyWide(v) {
  const t = String(v == null ? '' : v).trim().toLowerCase()
    .replace(/[.,]/g, '').replace(/\s+/g, ' ');
  return !!t && COUNTY_WIDE.includes(t);
}

/* Returns the canonical status, or null for "not asked", or false for "asked for
   something not allowed". Matching is case- and space-insensitive so that
   ?status=withdrawn and ?status=%20WITHDRAWN%20 are both refused by the same
   branch rather than one of them sliding past as an unknown value. */
function publicStatus(v) {
  const want = String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  if (!want) return null;
  return PUBLIC_STATUSES.find(s => s.toLowerCase() === want.toLowerCase()) || false;
}

/* ==================== WHAT KINDS OF PROPERTY (server v216) ====================
   The public search could pick Residential / Land / Commercial / Lease but not
   "detached house, not a condo", which is the first thing most buyers want to say.
   PropertySubType carries that.

   The options are read from the feed rather than typed here, because a hardcoded
   list is wrong the moment the MLS adds a subtype, and silently wrong — a filter
   for something nobody uses returns nothing and looks broken. */
let ptypeCache = null, ptypeCachedAt = 0;
const PTYPE_TTL_MS = 12 * 60 * 60 * 1000;

/* ⚠ NO FALLBACK LIST ANY MORE, AND THAT IS THE FIX. This used to fall back to the
   RESO standard subtypes — Condominium, Single Family Residence and so on. Baldwin
   does not use a single one of those names. It sends "Residential Attached" and
   "Residential Detached". So when the feed call failed, the picker filled with
   plausible-looking values that matched nothing, and choosing Condominium returned
   an empty search with no hint as to why.

   A filter offering values the feed has never heard of is worse than a filter with
   no values, because the empty result looks like the market rather than a bug. If
   the feed cannot be read, the picker says so and stays on "Any kind of property".

   ⚠ AND THE SAMPLE PAGES AT 200. Bridge caps every response at 200 records — the
   comment on /api/listings says so and every other call here respects it. This one
   asked for $top=1000, which is why it was failing in the first place. */
const PTYPE_PAGE = 200;
const PTYPE_PAGES = 5;          /* up to 1,000 rows per feed, 200 at a time */

/* The MLS's own words are not the buyer's words. "Residential Attached" is a condo
   or a townhouse; nobody searching for a condo would pick it. The raw value is what
   gets sent to the feed; this is only what the person reads.

   Keyed on the lowercased raw value. Anything not in here shows under its own name
   rather than vanishing, so a subtype the MLS adds next year still appears. */
const PTYPE_LABELS = {
  'residential detached': 'Single family',
  'single family residence': 'Single family',
  'residential attached': 'Condo or townhouse',
  'residential lots':     'Residential lot',
  'vacant land':          'Vacant land',
  'land':                 'Land',
  'rv lot improved':      'RV lot \u2014 improved',
  'rv lot unimproved':    'RV lot \u2014 unimproved',
  'multi family':         'Multi-family',
  'special purpose':      'Special purpose',
  'mobile home':          'Mobile home',
  'manufactured home':    'Manufactured home',
};

/* Same for the PropertyType headings the subtypes sit under. */
const PTYPE_GROUP_LABELS = {
  'residential':        'Homes',
  'residential lease':  'For lease',
  'commercial sale':    'Commercial',
  'commercial lease':   'Commercial for lease',
  'land':               'Land & lots',
};

/* ==================== THE MENU A BUYER SEES (server v218) ====================
   ⚠ SHOWING THE MLS'S SUBTYPE LIST ONE-FOR-ONE WAS THE MISTAKE. Baldwin's list is
   database internals, not a menu: Land, Residential Lots, Vacant Land and Zoned are
   four separate entries for what a person would call a lot, and Other, Special
   Purpose and Industrial sit in the same list. Nobody shopping for a house reads
   that and finds what they want.

   So the menu is curated, and each entry maps to ONE OR MORE feed values. The
   subtype parameter has always taken a comma-separated list, so one choice can
   cover four MLS values with no change to the query.

   Two rules that keep this honest:
   • An entry appears only if the feed actually has at least one of its values, so
     no menu item can ever return nothing.
   • Any subtype the feed has that no entry covers is listed on its own afterwards
     rather than dropped, so a value the MLS adds next year still reaches the
     search. */
const PTYPE_MENU = [
  { label: 'Houses',              values: ['Residential Detached', 'Single Family Residence',
                                           'Cabin', 'Manufactured Home', 'Mobile Home'] },
  { label: 'Condos & townhouses', values: ['Residential Attached', 'Condominium',
                                           'Townhouse', 'Apartment'] },
  { label: 'Multi-family',        values: ['Multi Family', 'Duplex', 'Triplex', 'Quadruplex'] },
  { label: 'Lots & land',         values: ['Land', 'Residential Lots', 'Vacant Land', 'Zoned',
                                           'Acreage', 'Unimproved Land', 'Farm', 'Ranch'] },
  { label: 'RV lots',             values: ['RV Lot Improved', 'RV Lot Unimproved'] },
  { label: 'Commercial',          values: ['Retail', 'Office', 'Industrial', 'Special Purpose',
                                           'Warehouse', 'Mixed Use', 'Hotel Motel', 'Business'] },
];

/* Built from what the feed has, so the menu and the data cannot disagree. */
function ptypeMenuFrom(counts) {
  const have = new Map();
  for (const [value, n] of Object.entries(counts)) have.set(value.toLowerCase(), { value, n });

  const used = new Set();
  const menu = [];
  for (const entry of PTYPE_MENU) {
    const hits = [];
    let n = 0;
    for (const want of entry.values) {
      const hit = have.get(want.toLowerCase());
      if (hit) { hits.push(hit.value); n += hit.n; used.add(hit.value.toLowerCase()); }
    }
    if (hits.length) menu.push({ label: entry.label, values: hits, count: n });
  }
  const leftovers = [...have.values()]
    .filter(x => !used.has(x.value.toLowerCase()))
    .sort((a, b) => b.n - a.n);
  for (const x of leftovers) {
    menu.push({ label: ptypeLabel(x.value), values: [x.value], count: x.n, other: true });
  }
  return menu;
}

function ptypeLabel(raw) {
  const k = String(raw || '').trim().toLowerCase();
  return PTYPE_LABELS[k] || String(raw || '').trim();
}
function ptypeGroupLabel(raw) {
  const k = String(raw || '').trim().toLowerCase();
  return PTYPE_GROUP_LABELS[k] || String(raw || '').trim();
}

async function propertyTypeOptions() {
  if (ptypeCache && Date.now() - ptypeCachedAt < PTYPE_TTL_MS) return ptypeCache;
  if (!mlsConfigured()) return { menu: [], groups: [], fromFeed: false, sampled: 0, error: 'no feed configured' };
  try {
    const rows = [];
    const notes = [];
    for (const src of mlsSources()) {
      for (let page = 0; page < PTYPE_PAGES; page++) {
        const r = await mlsFetchOne(src, {
          $top: PTYPE_PAGE, $skip: page * PTYPE_PAGE, $filter: STATUS_CLAUSE,
          $select: 'PropertyType,PropertySubType',
        });
        if (!r.ok) { notes.push(`${src.id}: ${r.status}`); break; }
        rows.push(...r.rows);
        if (r.rows.length < PTYPE_PAGE) break;
      }
    }
    if (!rows.length) throw new Error(notes.join('; ') || 'no rows');

    const byType = new Map();
    for (const x of rows) {
      const t = String(x.PropertyType || '').trim();
      const st = String(x.PropertySubType || '').trim();
      if (!t) continue;
      if (!byType.has(t)) byType.set(t, new Map());
      if (st) byType.get(t).set(st, (byType.get(t).get(st) || 0) + 1);
    }

    /* Homes first, then lease, then land, then commercial \u2014 roughly the order
       people ask in, not alphabetical. */
    const rank = t => {
      const k = t.toLowerCase();
      if (k === 'residential') return 0;
      if (k.includes('residential')) return 1;
      if (k === 'land') return 2;
      return 3;
    };
    const groups = [...byType.entries()]
      .map(([type, m]) => ({
        type,
        label: ptypeGroupLabel(type),
        subTypes: [...m.entries()].sort((a, b) => b[1] - a[1])
          .map(([value, count]) => ({ value, label: ptypeLabel(value), count })),
      }))
      .filter(g => g.subTypes.length)
      .sort((a, b) => rank(a.type) - rank(b.type) || a.type.localeCompare(b.type));

    /* One flat count of every subtype across every PropertyType, because a buyer
       picking "Lots & land" does not care whether the MLS filed it under Land or
       under Residential. */
    const flat = {};
    for (const x of rows) {
      const st = String(x.PropertySubType || '').trim();
      if (st) flat[st] = (flat[st] || 0) + 1;
    }
    const menu = ptypeMenuFrom(flat);

    ptypeCache = { menu, groups, fromFeed: true, sampled: rows.length,
                   at: new Date().toISOString() };
    ptypeCachedAt = Date.now();
    console.log(`[property types] menu of ${menu.length} from ${rows.length} rows: `
      + menu.map(m => m.label + '(' + m.count + ')').join(', '));
    return ptypeCache;
  } catch (e) {
    console.error('[property types] could not read them from the feed:', e.message);
    /* Deliberately empty. See the note at the top of this block. */
    return { menu: [], groups: [], fromFeed: false, sampled: 0, error: e.message };
  }
}

app.get('/api/property-types', async (req, res) => {
  const out = await propertyTypeOptions();
  /* The status buttons ride along on the call the picker already makes, so the
     search bar costs the same one request it always did. */
  const st = await statusOptions();
  out.statuses = st.options;
  out.statusDefault = STATUS_DEFAULT.filter(v =>
    st.options.some(o => o.value === v));
  res.set('Cache-Control', (out.fromFeed && st.fromFeed) ? 'public, max-age=3600' : 'no-store');
  res.json(out);
});
/* Turns a comma-separated list of subtypes into one OData group. These are filter
   VALUES, not permissions, so there is nothing to allow or deny — but they are
   still escaped and capped, because an unbounded list in a URL is a way to make the
   feed do arbitrary work. */
function subTypeClause(raw, esc) {
  const wanted = String(raw || '').split(',')
    .map(x => x.trim()).filter(Boolean).slice(0, 12);
  if (!wanted.length) return null;
  return '(' + wanted.map(x => `PropertySubType eq '${esc(x)}'`).join(' or ') + ')';
}

// Server-side search. Sends the filters to Bridge so results cover all ~3,800
// active listings instead of only the batch we cache for the homepage.
/* ==================== PROSPECTING: OFF-MARKET LISTINGS (server v216) ====================
   Expired, withdrawn and canceled listings, for agents only.

   ⚠ WHY THIS IS NOT ON THE PUBLIC SEARCH AND MUST NOT BE. These are listings whose
   sellers are no longer under contract with anybody. The MLS shares them between
   its members; publishing them is not ours to do. requireSession is the whole
   reason this route can exist at all, and /api/search refuses these statuses.

   ⚠ AND WHY IT CHECKS FOR A RELIST. An expired listing is only a lead if the house
   is still unsold and unlisted. Call the owner of one that came back on the market
   with another brokerage three weeks ago and you have told them you are not paying
   attention. So every row is checked against what is on the market NOW at the same
   address, and says so: relisted, under contract, sold, or genuinely off market.

   That check is one query per city, not one per listing. Addresses are matched on a
   normalized key, because the same house is 'is 123 Oak Dr.' in one record and
   '123 OAK DRIVE' in another. */

const PROSPECT_STATUSES = ['Expired', 'Withdrawn', 'Canceled'];

/* ⚠ SPELLING AND FIELD ARE BOTH IN DOUBT, and an exact match on the wrong one
   returns nothing while looking like an empty market.

   • RESO's enumeration is "Canceled", one L. Plenty of MLSs send "Cancelled".
     One exact-match filter on the wrong spelling finds nothing at all.
   • StandardStatus is the normalised field. MlsStatus carries the MLS's own
     wording, and some feeds populate only that — or put "Temporarily Off Market"
     in it where StandardStatus says nothing useful.

   So every variant worth trying is listed, on both fields, and the query ladders
   until something answers. */
const PROSPECT_WORDS = {
  'Expired':    ['Expired'],
  'Withdrawn':  ['Withdrawn', 'Temporarily Off Market', 'Withdrawn Conditional'],
  'Canceled':   ['Canceled', 'Cancelled'],
};
const PROSPECT_FIELDS = ['StandardStatus', 'MlsStatus'];

/* One OData group for the chosen statuses against one field. */
function prospectClause(field, chosen) {
  const words = [];
  for (const st of chosen) for (const w of (PROSPECT_WORDS[st] || [st])) words.push(w);
  const uniq = [...new Set(words)];
  return '(' + uniq.map(w => `${field} eq '${w.replace(/'/g, "''")}'`).join(' or ') + ')';
}

/* What counts as "it is back" when checking an off-market address. Closed is in
   here on purpose: a house that SOLD is the most important thing to know about and
   the easiest mistake to make. */
const PROSPECT_CURRENT = ['Active', 'Active Under Contract', 'Pending', 'Closed'];

/* Street suffixes and unit words, so '123 Oak Dr' and '123 OAK DRIVE' are one key.
   Deliberately conservative — anything not in this list is left alone rather than
   guessed at, because collapsing two different addresses into one key would report
   a relist that is not there. */
const ADDR_WORDS = {
  avenue:'ave', av:'ave', ave:'ave',
  boulevard:'blvd', blvd:'blvd',
  circle:'cir', cir:'cir',
  court:'ct', ct:'ct',
  cove:'cv', cv:'cv',
  drive:'dr', dr:'dr',
  highway:'hwy', hwy:'hwy',
  lane:'ln', ln:'ln',
  loop:'loop',
  parkway:'pkwy', pkwy:'pkwy',
  place:'pl', pl:'pl',
  road:'rd', rd:'rd',
  square:'sq', sq:'sq',
  street:'st', st:'st',
  terrace:'ter', ter:'ter',
  trail:'trl', trl:'trl',
  way:'way',
  north:'n', n:'n', south:'s', s:'s', east:'e', e:'e', west:'w', w:'w',
  northeast:'ne', ne:'ne', northwest:'nw', nw:'nw',
  southeast:'se', se:'se', southwest:'sw', sw:'sw',
  apartment:'unit', apt:'unit', unit:'unit', suite:'unit', ste:'unit', '#':'unit',
};

/* ⚠ The unit number is KEPT. In Gulf Shores and Orange Beach a great many of these
   are condos, where '27500 Perdido Beach Blvd' is several hundred different homes.
   Dropping the unit would report every one of them as relisted the moment any one
   of them came back on the market. */
function addrKey(addr, city) {
  let t = String(addr || '').toLowerCase();
  t = t.replace(/[.,]/g, ' ').replace(/#/g, ' # ');
  const words = t.split(/\s+/).filter(Boolean)
    .map(w => (ADDR_WORDS[w] !== undefined ? ADDR_WORDS[w] : w));
  const norm = words.join(' ').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  return norm + '|' + String(city || '').toLowerCase().replace(/[^a-z]/g, '');
}

const PROSPECT_SELECT = ['ListingKey','UnparsedAddress','City','PostalCode','StateOrProvince',
  'StandardStatus','MlsStatus','ListPrice','OriginalListPrice','ClosePrice','CloseDate',
  'PropertyType','PropertySubType','BedroomsTotal','BathroomsTotalInteger','LivingArea',
  'LotSizeAcres','YearBuilt','OnMarketDate','OffMarketDate','ModificationTimestamp',
  'DaysOnMarket','ListAgentFullName','ListOfficeName','Latitude','Longitude'].join(',');

/* ==================== DOES THE FEED EVEN CARRY THESE? (server v217) ====================
   ⚠ An empty prospecting search has two completely different causes and they look
   identical: either nothing matched the filters, or the IDX feed does not include
   off-market listings at all. Many IDX feeds are provisioned active-only, and that
   is a permission to ask the MLS for, not a bug to fix in code.

   So this samples each feed with NO status filter and reports what statuses come
   back. The Prospecting panel calls it when a search finds nothing, and can then
   say which of the two it is instead of leaving it to be guessed at.

   Agents only — it returns status names, not listings, but it is still feed
   internals and there is no reason for it to be public. */
app.get('/api/prospect/feed-check', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const out = [];
  for (const src of mlsSources()) {
    const feed = { id: src.id, label: src.label, ok: true, detail: '',
                   total: null, probes: [], browse: [], carriesOffMarket: false,
                   usable: [] };

    /* How big is the feed at all? A count with no filter. If this is roughly the
       number of ACTIVE listings in the county, the feed is an active-only view and
       no amount of filtering will find an expired listing in it. */
    try {
      const t = await mlsFetchOne(src, { $top: 1, $count: 'true' });
      if (!t.ok) { feed.ok = false; feed.detail = `${t.status} ${String(t.detail || '').slice(0, 140)}`; }
      else feed.total = t.count != null ? t.count : null;
    } catch (e) { feed.ok = false; feed.detail = e.message; }

    /* ⚠ ASK DIRECTLY, ONE COUNTED QUERY PER STATUS PER FIELD. The previous version
       of this sampled the newest 1,000 records and tallied what it saw — which was
       useless for exactly the thing it was built to answer, because off-market
       listings are OLD and never appear in the newest slice. 683 Active + 140
       Closed + 119 Pending + 45 Under Contract + 13 Coming Soon came to exactly
       1,000: the page cap, not the whole feed.

       A counted filter is definitive. If `StandardStatus eq 'Expired'` returns a
       count of 0 the feed has none; if the field is not filterable the feed says
       400 and that is recorded too, which is a different answer and a different
       conversation with the MLS. */
    if (feed.ok) {
      for (const field of PROSPECT_FIELDS) {
        for (const canonical of PROSPECT_STATUSES) {
          for (const word of (PROSPECT_WORDS[canonical] || [canonical])) {
            let probe = { field, status: canonical, word, count: null, ok: true, detail: '' };
            try {
              const r = await mlsFetchOne(src, {
                $top: 1, $count: 'true',
                $filter: `${field} eq '${word.replace(/'/g, "''")}'`,
              });
              if (!r.ok) { probe.ok = false; probe.detail = `${r.status} ${String(r.detail || '').slice(0, 100)}`; }
              else probe.count = r.count != null ? r.count : (r.rows.length ? 'some' : 0);
            } catch (e) { probe.ok = false; probe.detail = e.message; }
            feed.probes.push(probe);
            if (probe.ok && probe.count && probe.count !== 0) {
              feed.carriesOffMarket = true;
              feed.usable.push({ field, status: canonical, word, count: probe.count });
            }
          }
        }
      }

      /* ==================== ACCOUNTING FOR EVERY RECORD ====================
         ⚠ 160,028 records in the feed and none of the three statuses, on either
         field, in any spelling. That is not an active-only view — it is the whole
         archive. So the question stops being "is Expired in here" and becomes
         "then WHAT are the other 160,000", and guessing more words is the wrong
         way to answer it.

         Two queries settle it:

         1. COUNT EACH KNOWN STATUS AND ADD THEM UP. If the five known statuses sum
            to the feed total, there is nothing else in it and the matter is closed.
            If they fall short, the difference is real records with a status nobody
            has named yet.
         2. ASK FOR THE RECORDS THAT ARE NOT ANY OF THEM, and read their status off
            the rows that come back. One query, and it enumerates instead of
            guessing — whatever Baldwin calls an expired listing, it appears here.

         And separately: anything with an OffMarketDate is an off-market listing
         whatever its status says, so that gets counted too. */
      const KNOWN = ['Active', 'Active Under Contract', 'Pending', 'Closed', 'Coming Soon'];
      feed.known = [];
      let knownSum = 0;
      for (const st of KNOWN) {
        try {
          const r = await mlsFetchOne(src, {
            $top: 1, $count: 'true', $filter: `StandardStatus eq '${st}'`,
          });
          const n = r.ok && r.count != null ? r.count : null;
          feed.known.push({ status: st, count: n });
          if (typeof n === 'number') knownSum += n;
        } catch (e) { feed.known.push({ status: st, count: null, error: e.message }); }
      }
      feed.knownSum = knownSum;
      feed.unaccounted = feed.total != null ? feed.total - knownSum : null;

      /* The enumeration. Whatever is left, with its own words on it. */
      feed.otherStatuses = null;
      try {
        const notAny = KNOWN.map(k => `StandardStatus ne '${k}'`).join(' and ');
        const r = await mlsFetchOne(src, {
          $top: 12, $count: 'true', $filter: notAny,
          $orderby: 'ModificationTimestamp desc',
          $select: 'ListingKey,StandardStatus,MlsStatus,OffMarketDate,ModificationTimestamp',
        });
        feed.otherStatuses = r.ok
          ? { count: r.count, ok: true,
              values: [...new Set(r.rows.map(x =>
                `StandardStatus: ${x.StandardStatus || '(blank)'} / MlsStatus: ${x.MlsStatus || '(blank)'}`))],
              samples: r.rows.slice(0, 6).map(x => ({
                key: x.ListingKey, standard: x.StandardStatus || '',
                mls: x.MlsStatus || '', offMarketDate: x.OffMarketDate || '' })) }
          : { ok: false, detail: `${r.status} ${String(r.detail || '').slice(0, 140)}` };
      } catch (e) { feed.otherStatuses = { ok: false, detail: e.message }; }

      /* An off-market date is an off-market listing, whatever the status field says. */
      feed.withOffMarketDate = null;
      try {
        const r = await mlsFetchOne(src, {
          $top: 8, $count: 'true', $filter: 'OffMarketDate ne null',
          $orderby: 'OffMarketDate desc',
          $select: 'ListingKey,StandardStatus,MlsStatus,OffMarketDate',
        });
        feed.withOffMarketDate = r.ok
          ? { count: r.count, ok: true,
              values: [...new Set(r.rows.map(x => String(x.StandardStatus || '(blank)')))],
              samples: r.rows.slice(0, 6).map(x => ({
                key: x.ListingKey, standard: x.StandardStatus || '',
                mls: x.MlsStatus || '', offMarketDate: x.OffMarketDate || '' })) }
          : { ok: false, detail: `${r.status} ${String(r.detail || '').slice(0, 140)}` };
      } catch (e) { feed.withOffMarketDate = { ok: false, detail: e.message }; }

      /* What statuses the feed does carry, for context. Still a sample, and
         labelled as one \u2014 it answers "what is in here" and not "is X in here". */
      const tally = {};
      let sampled = 0;
      for (let page = 0; page < 5; page++) {
        const r = await mlsFetchOne(src, {
          $top: 200, $skip: page * 200, $orderby: 'ModificationTimestamp desc',
          $select: 'StandardStatus,MlsStatus',
        });
        if (!r.ok) break;
        sampled += r.rows.length;
        for (const x of r.rows) {
          const a = String(x.StandardStatus || '(blank)');
          const b = String(x.MlsStatus || '(blank)');
          tally['StandardStatus: ' + a] = (tally['StandardStatus: ' + a] || 0) + 1;
          tally['MlsStatus: ' + b] = (tally['MlsStatus: ' + b] || 0) + 1;
        }
        if (r.rows.length < 200) break;
      }
      feed.sampled = sampled;
      feed.browse = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    }

    out.push(feed);
  }

  const any = out.some(f => f.carriesOffMarket);
  const allUsable = out.flatMap(f => f.usable.map(u => `${f.id}: ${u.field} = "${u.word}" (${u.count})`));
  /* Records the known statuses do not account for. If this is zero the feed really
     does contain nothing but current and closed listings. If it is not zero, those
     records exist and `otherStatuses` has their own words on them. */
  const leftover = out.reduce((n, f) =>
    n + (typeof f.unaccounted === 'number' && f.unaccounted > 0 ? f.unaccounted : 0), 0);
  const otherWords = out.flatMap(f =>
    ((f.otherStatuses && f.otherStatuses.values) || []).map(v => `${f.id}: ${v}`));
  const datedOff = out.reduce((n, f) =>
    n + ((f.withOffMarketDate && typeof f.withOffMarketDate.count === 'number')
         ? f.withOffMarketDate.count : 0), 0);
  const notFilterable = out.flatMap(f =>
    f.probes.filter(p => !p.ok).map(p => `${f.id}: ${p.field} \u2014 ${p.detail}`));

  console.log(`[prospect] feed check for ${sess.name || sess.agentId}: `
    + (any ? 'FOUND ' + allUsable.join('; ') : 'no off-market statuses in any feed'));

  res.json({
    ok: true,
    carriesOffMarket: any,
    usable: allUsable,
    notFilterable: [...new Set(notFilterable)],
    leftover, otherWords, datedOff,
    verdict: any
      ? 'The feed does carry off-market listings, and Prospecting can read them: '
        + allUsable.join('; ') + '. An empty search means nothing matched the filters.'
      : leftover > 0
        ? `Those three statuses are not in the feed under any name tried \u2014 but `
          + `${leftover.toLocaleString()} records are not accounted for by Active, `
          + `Pending, Under Contract, Closed or Coming Soon either. Whatever the MLS `
          + `calls them is listed below, and once we know the word Prospecting can use `
          + `it.`
        : datedOff > 0
          ? `None of those statuses are in the feed, but ${datedOff.toLocaleString()} `
            + `records do have an off-market date. Their statuses are listed below.`
          : 'Every status was asked for directly and counted, on both StandardStatus and '
            + 'MlsStatus, and the feed returned none. The five current and closed statuses '
            + 'account for every record in it. The MLS itself has these records; this IDX '
            + 'feed is not being sent them. That is a provisioning change to request from '
            + 'Baldwin REALTORS, not something that can be fixed here.',
    feeds: out,
  });
});

/* Broker-only prospecting. Scope the current Baldwin token to the documented BBO
   feed type. Never query the default/IDX feed or guess availability from absence.
   Separate token may be provided if the approved BBO application uses one. */
const BBO_FIELDS='ListingKey,UnparsedAddress,City,PostalCode,StateOrProvince,StreetNumber,ParcelNumber,UnitNumber,StandardStatus,MlsStatus,ListPrice,PropertyType,OffMarketDate,CloseDate,ModificationTimestamp';
function bboSource(){const dataset=process.env.BRIDGE_BBO_DATASET||process.env.BRIDGE_BALDWIN_DATASET,token=process.env.BRIDGE_BBO_TOKEN||process.env.BRIDGE_BALDWIN_TOKEN;return dataset&&token?{dataset,token}:null;}
const bboQuote=v=>"'"+String(v).replace(/'/g,"''")+"'";
function bboStatus(row){return String(row.StandardStatus||'').trim().toLowerCase().replace(/cancelled/,'canceled');}
const BBO_ELIGIBLE=new Set(['expired','canceled']), BBO_BLOCKED=new Set(['active','active under contract','pending','coming soon','withdrawn','temporarily off market','withdrawn conditional','hold']);
async function bboFetch(params){
 const src=bboSource();if(!src)throw new Error('Baldwin broker connection is not configured.');
 let response;
 for(const resource of ['Properties','Property']){
  const url=new URL('https://api.bridgedataoutput.com/api/v2/OData/'+encodeURIComponent(src.dataset)+'/bbo/'+resource);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  try{response=await fetch(url.toString(),{headers:{Authorization:'Bearer '+src.token},redirect:'error',signal:AbortSignal.timeout(9000)});}catch(e){throw Error('Broker feed temporarily unavailable. No property has been cleared.');}
  if(response.status!==404||resource==='Property')break;
 }
 if(!response.ok){if([401,403].includes(response.status))throw Error('Broker MLS access denied (HTTP '+response.status+'). The Baldwin broker-feed permission or token needs verification. No IDX fallback was used.');if(response.status===404)throw Error('Broker MLS feed not found (HTTP 404). Verify the approved feed type and dataset. No IDX fallback was used.');throw Error('Broker feed query failed (HTTP '+response.status+'). No property has been cleared.');}
 let data;try{data=await response.json();}catch(e){throw Error('Broker feed returned an invalid response.');}
 if(!Array.isArray(data.value))throw Error('Broker feed did not return listing records.');
 return {rows:data.value,count:Number.isInteger(data['@odata.count'])?data['@odata.count']:null};
}
const bboParcel=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
const bboZip=s=>String(s||'').trim().slice(0,5);
function bboAddress(row){return addrKey(row.UnparsedAddress,row.City)+'|'+bboZip(row.PostalCode);}
function bboDate(s){return s?Date.parse(s):NaN;}
async function bboScreen(row,query=bboFetch){
 const status=bboStatus(row),off=bboDate(row.OffMarketDate),parcel=bboParcel(row.ParcelNumber),addr=String(row.UnparsedAddress||'').trim(),zip=bboZip(row.PostalCode),street=String(row.StreetNumber||'').trim();
 const hold=reason=>({eligible:false,state:'hold',reason});
 const excluded=reason=>({eligible:false,state:'excluded',reason});
 if(!BBO_ELIGIBLE.has(status))return excluded('Current status is '+(row.StandardStatus||'unknown'));
 if(!Number.isFinite(off)||!addr||!parcel||!street||!/^\d{5}$/.test(zip)||!row.City||!row.ListingKey)return hold('Missing property identity or expiration date');
 const criteria='(ParcelNumber eq '+bboQuote(row.ParcelNumber)+' or UnparsedAddress eq '+bboQuote(addr)+' or (StreetNumber eq '+bboQuote(street)+' and PostalCode eq '+bboQuote(zip)+'))';
 let history;try{history=await query({$filter:criteria,$top:200,$count:'true',$select:BBO_FIELDS});}catch(e){return hold('Property history query failed');}
 if(history.count===null||history.count!==history.rows.length||history.count>200)return hold('Property history incomplete');
 const matches=history.rows.filter(x=>bboParcel(x.ParcelNumber)===parcel||bboAddress(x)===bboAddress(row)||String(x.ListingKey)===String(row.ListingKey));
 if(!matches.some(x=>String(x.ListingKey)===String(row.ListingKey)))return hold('Original listing missing in current history');
 for(const item of matches){
  const st=bboStatus(item);if(BBO_BLOCKED.has(st))return excluded('Current or related listing is '+item.StandardStatus);
  if(st==='closed'||st==='sold'||st==='leased'){
   const closed=bboDate(item.CloseDate);if(!Number.isFinite(closed))return hold('Sale date unavailable');if(closed>=off)return excluded('Closed or leased after expiration');
  }else if(BBO_ELIGIBLE.has(st)){
   if(String(item.ListingKey)!==String(row.ListingKey)&&!Number.isFinite(bboDate(item.OffMarketDate)))return hold('Related listing has no off-market date');
   if(String(item.ListingKey)!==String(row.ListingKey)&&bboDate(item.OffMarketDate)>off)return hold('A newer off-market listing exists; review the latest record');
  }else return hold('Unknown related listing status');
 }
 return {eligible:true,state:'candidate',reason:'No disqualifying related MLS record found',checkedAt:new Date().toISOString()};
}
function bboSearchParams(q){
 const integer=(v,def,min,max)=>Math.max(min,Math.min(max,Number.isFinite(Number(v))&&String(v).trim()!==''?Math.trunc(Number(v)):def));
 const days=integer(q.days,30,1,730),skip=integer(q.skip,0,0,10000),city=String(q.city||'').trim().slice(0,100),kind=String(q.kind||'');
 const parts=[prospectClause('StandardStatus',['Expired','Canceled']),"OffMarketDate ge "+new Date(Date.now()-days*86400000).toISOString().slice(0,10)];
 if(city)parts.push(/^\d{5}$/.test(city)?'PostalCode eq '+bboQuote(city):'City eq '+bboQuote(city));
 if(kind==='homes')parts.push("PropertyType eq 'Residential'");if(kind==='land')parts.push("PropertyType eq 'Land'");if(kind==='commercial')parts.push("(PropertyType eq 'Commercial Sale' or PropertyType eq 'Commercial Lease')");
 const min=integer(q.min,0,0,100000000),max=integer(q.max,0,0,100000000);if(min)parts.push('ListPrice ge '+min);if(max)parts.push('ListPrice le '+max);
 return {$filter:parts.join(' and '),$orderby:'OffMarketDate desc,ListingKey asc',$top:12,$skip:skip,$count:'true',$select:BBO_FIELDS};
}
const bboJobs=new Map();const BBO_TTL=5*60*1000;
function bboOwner(sess){return String(sess.agentId||'');}
function bboAuthorized(sess){return !!sess&&['broker','agent'].includes(sess.role)&&!!bboOwner(sess);}
async function bboRun(job,params){
 try{
  const page=await bboFetch(params);if(page.count===null)throw Error('Broker feed did not report a complete search count.');
  if(page.count===0){const probe=await bboFetch({$filter:prospectClause('StandardStatus',['Expired','Canceled']),$top:1,$count:'true',$select:'ListingKey,StandardStatus'});
   if(probe.count===null||probe.count===0)throw Error('The scoped broker feed returned no expired/canceled records; access remains unverified.');}
  job.total=page.count;
  // Small batches of concurrent lookups, no database copy of the MLS.
  for(let i=0;i<page.rows.length;i+=3){
   const batch=await Promise.all(page.rows.slice(i,i+3).map(async row=>({listingKey:String(row.ListingKey||''),address:String(row.UnparsedAddress||''),city:String(row.City||''),zip:String(row.PostalCode||''),status:String(row.StandardStatus||''),offMarketDate:row.OffMarketDate||'',price:row.ListPrice||null,screen:await bboScreen(row)})));
   job.rows.push(...batch);
  }
  job.state='done';job.completedAt=new Date().toISOString();
 }catch(e){job.state='error';job.error=e.message;job.rows=[];}
}
app.get('/api/prospect',async(req,res)=>{
 res.set('Cache-Control','no-store');const sess=await requireSession(req,res);if(!sess)return;if(!bboAuthorized(sess))return res.status(403).json({error:'Broker or agent only.'});
 if(!bboSource()&&!['saved','dismissed'].includes(req.query.view))return res.status(503).json({error:'Baldwin broker feed not configured.'});
 for(const [id,j] of bboJobs)if(Date.now()-j.started>BBO_TTL)bboJobs.delete(id);
 const owner=bboOwner(sess),params=bboSearchParams(req.query||{}),view=['saved','dismissed'].includes(req.query.view)?req.query.view:'',key=JSON.stringify([params,view]);
 const existing=[...bboJobs.values()].find(j=>j.owner===owner&&j.key===key&&j.state==='running');
 if(existing)return res.json({jobId:existing.id});
 if([...bboJobs.values()].filter(j=>j.state==='running').length>=4)return res.status(429).json({error:'Another scan is running. Try again shortly.'});
 if(bboJobs.size>=80)return res.status(429).json({error:'Please wait briefly before starting another scan.'});
 const id=require('crypto').randomUUID(),job={id,owner,key,started:Date.now(),state:'running',rows:[],total:null};
 bboJobs.set(id,job);if(view)void prospectBookmarkRun(job,view,params.$skip);else void bboRun(job,params);res.json({jobId:id});
});
app.get('/api/prospect/job/:id',async(req,res)=>{
 res.set('Cache-Control','no-store');const sess=await requireSession(req,res);if(!sess)return;if(!bboAuthorized(sess))return res.status(403).json({error:'Broker or agent only.'});
 const j=bboJobs.get(req.params.id);if(!j||j.owner!==bboOwner(sess)||Date.now()-j.started>BBO_TTL)return res.status(404).json({error:'Scan expired. Run a new search.'});
 res.json({state:j.state,total:j.total,rows:j.rows,completedAt:j.completedAt,error:j.error});
});

/* Saved city workflow. Preferences and bookmark IDs only; listing data stays
   in short-lived memory. Daily search requires explicit authorized-feed opt-in. */
const PROSPECT_CITIES=['Gulf Shores','Orange Beach','Foley','Fairhope','Daphne','Spanish Fort','Robertsdale','Elberta','Summerdale','Loxley','Bay Minette','Magnolia Springs','Silverhill','Lillian','Bon Secour','Stockton','Seminole','Perdido Beach'];
const prospectDailyCache=new Map(), prospectPrefsLock=new Map();
const prospectPrefKey=id=>'prospectPrefs:'+id;
const prospectDailyEnabled=()=>process.env.BBO_DAILY_ENABLED==='true'&&!!bboSource()&&!!process.env.BRIDGE_BBO_TOKEN;
function prospectDay(){return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
function prospectPrefs(v){
 const cities=Array.isArray(v?.cities)?[...new Set(v.cities.filter(x=>PROSPECT_CITIES.includes(x)))]:PROSPECT_CITIES.slice();
 const days=[7,30,90,180,365,730].includes(Number(v?.days))?Number(v.days):30;
 return {cities,days,enabled:v?.enabled===true,marks:Array.isArray(v?.marks)?v.marks.filter(x=>x&&typeof x.key==='string'&&['saved','dismissed'].includes(x.state)).slice(0,1000):[]};
}
async function prospectRead(id){
 const {data,error}=await supabase.from(KV_TABLE).select('value').eq('key',prospectPrefKey(id)).maybeSingle();
 if(error)throw Error('Could not read prospecting preferences.');
 return prospectPrefs(data?.value);
}
async function prospectChange(id,fn){
 const prior=prospectPrefsLock.get(id)||Promise.resolve();
 const task=prior.catch(()=>{}).then(async()=>{const p=await prospectRead(id);fn(p);if(!await setSetting(prospectPrefKey(id),p))throw Error('Could not save prospecting preferences.');return p;});
 prospectPrefsLock.set(id,task);try{return await task;}finally{if(prospectPrefsLock.get(id)===task)prospectPrefsLock.delete(id);}
}
function prospectDailySummary(owner){
 const d=prospectDay();return PROSPECT_CITIES.map(city=>{const j=prospectDailyCache.get(owner+'|'+city);return {city,state:j?.day===d?j.state:'not-run',total:j?.day===d?j.total:null,checked:j?.day===d?j.rows.length:0,eligible:j?.day===d?j.rows.filter(x=>x.screen?.eligible).length:0,reason:j?.day===d?j.error:null,completedAt:j?.day===d?j.completedAt:null};});
}
app.get('/api/prospect/preferences',async(req,res)=>{
 res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return;if(!bboAuthorized(s))return res.status(403).json({error:'Broker or agent only.'});if(!requireSupabase(res))return;
 try{const p=await prospectRead(bboOwner(s));res.json({preferences:p,cities:PROSPECT_CITIES,automationAvailable:prospectDailyEnabled(),daily:prospectDailySummary(bboOwner(s)),day:prospectDay()});}catch(e){res.status(503).json({error:'Prospecting preferences unavailable.'});}
});
app.post('/api/prospect/preferences',async(req,res)=>{
 res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return;if(!bboAuthorized(s))return res.status(403).json({error:'Broker or agent only.'});if(!requireSupabase(res))return;
 try{const body=req.body||{};const p=await prospectChange(bboOwner(s),p=>{const c=prospectPrefs(body);p.cities=c.cities;p.days=c.days;p.enabled=c.enabled;});res.json({preferences:p,automationAvailable:prospectDailyEnabled()});}catch(e){res.status(503).json({error:e.message});}
});
app.post('/api/prospect/mark',async(req,res)=>{
 res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return;if(!bboAuthorized(s))return res.status(403).json({error:'Broker or agent only.'});if(!requireSupabase(res))return;
 const owner=bboOwner(s),key=String(req.body?.listingKey||'').trim().slice(0,100),state=req.body?.state;
 if(!key||!['saved','dismissed','restore'].includes(state))return res.status(400).json({error:'Invalid prospect action.'});
 try{
  const current=await prospectRead(owner);
  const previously=current.marks.some(m=>m.key===key);
  const visible=[...bboJobs.values()].some(j=>j.owner===owner&&Date.now()-j.started<BBO_TTL&&j.rows.some(x=>x.listingKey===key))||[...prospectDailyCache.entries()].some(([k,j])=>k.startsWith(owner+'|')&&j.day===prospectDay()&&j.rows.some(x=>x.listingKey===key));
  if(!previously&&!visible)return res.status(409).json({error:'Search for this property again before saving or dismissing it.'});
  const p=await prospectChange(owner,p=>{p.marks=p.marks.filter(m=>m.key!==key);if(state!=='restore'){if(p.marks.length>=1000)throw Error('Bookmark limit reached; restore or remove old bookmarks first.');p.marks.push({key,state});}});
  res.json({marks:p.marks});
 }catch(e){res.status(503).json({error:e.message});}
});
app.get('/api/prospect/daily',async(req,res)=>{
 res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return;if(!bboAuthorized(s))return res.status(403).json({error:'Broker or agent only.'});
 const city=String(req.query.city||'');if(!PROSPECT_CITIES.includes(city))return res.status(400).json({error:'Choose a city.'});
 const j=prospectDailyCache.get(bboOwner(s)+'|'+city);if(!prospectDailyEnabled()||!j||j.day!==prospectDay())return res.json({state:'not-run',rows:[],total:null,automationAvailable:prospectDailyEnabled()});
 res.json({state:j.state,rows:j.rows,total:j.total,error:j.error,completedAt:j.completedAt});
});
async function prospectBookmarkRun(job,view,skip){
 try{
  const p=await prospectRead(job.owner),marks=p.marks.filter(m=>m.state===view);job.total=marks.length;
  let unavailable=false;
  for(const m of marks.slice(skip,skip+12)){
   let r;try{if(unavailable)throw Error('Connection unavailable');r=await bboFetch({$filter:'ListingKey eq '+bboQuote(m.key),$top:2,$count:'true',$select:BBO_FIELDS});}catch(e){unavailable=true;job.rows.push({listingKey:m.key,address:'Bookmarked listing — data unavailable',screen:{eligible:false,state:'hold',reason:'Broker connection unavailable; bookmark can still be managed'}});continue;}
   if(r.count!==1||r.rows.length!==1){job.rows.push({listingKey:m.key,address:'Listing no longer available',screen:{eligible:false,state:'hold',reason:'Listing not verifiable'}});continue;}
   const row=r.rows[0];job.rows.push({listingKey:m.key,address:String(row.UnparsedAddress||''),city:String(row.City||''),zip:String(row.PostalCode||''),status:String(row.StandardStatus||''),offMarketDate:row.OffMarketDate||'',price:row.ListPrice||null,screen:await bboScreen(row)});
  }
  job.state='done';job.completedAt=new Date().toISOString();
 }catch(e){job.state='error';job.error=e.message;job.rows=[];}
}
let prospectDailyRunning=false;
async function prospectDailySweep(){
 if(!prospectDailyEnabled()||prospectDailyRunning||!supabase)return;
 const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',hourCycle:'h23'}).format(new Date()));if(hour<6)return;
 prospectDailyRunning=true;
 try{
  const day=prospectDay();for(const [k,j] of prospectDailyCache)if(j.day!==day)prospectDailyCache.delete(k);
  const {data,error}=await supabase.from('agents').select('id,role,active').eq('active',true);if(error)return;
  for(const agent of (data||[]).filter(x=>['broker','agent'].includes(x.role))){
   let p;try{p=await prospectRead(String(agent.id));}catch(e){continue;}if(!p.enabled)continue;
   for(const city of p.cities){
    if(!prospectDailyEnabled())return;
    const key=agent.id+'|'+city;if(prospectDailyCache.get(key)?.day===day)continue;
    const j={day,state:'running',rows:[],total:null};prospectDailyCache.set(key,j);
    const seen=new Set();
    for(let offset=0;offset<120;offset+=12){
     const page={rows:[],state:'running'};await bboRun(page,bboSearchParams({city,days:p.days,skip:offset}));
     if(page.state==='error'){j.state='error';j.error=page.error;j.rows=[];break;}
     j.total=page.total;for(const row of page.rows){if(!seen.has(row.listingKey)){seen.add(row.listingKey);j.rows.push(row);}}
     if(offset+page.rows.length>=page.total){j.state='done';break;}
     if(page.rows.length!==12){j.state='partial';j.error='Feed returned an incomplete page; use manual search for remaining results.';break;}
    }
    if(j.state==='running'){j.state='partial';j.error='Daily limit of 120 matches per city reached; use manual search for remaining results.';}
    j.completedAt=new Date().toISOString();
    if(j.state==='error')return; // don't fan out unauthorized requests
   }
  }
 }catch(e){console.warn('[prospect] daily scan could not finish');}finally{prospectDailyRunning=false;}
}
if(prospectDailyEnabled()){const timer=setInterval(()=>{void prospectDailySweep();},5*60*1000);timer.unref?.();}

app.post('/api/crm/interested-seller',async(req,res)=>{
  res.set('Cache-Control','no-store');
  const sess=await requireSession(req,res);if(!sess)return;
  if(!bboAuthorized(sess))return res.status(403).json({error:'Not permitted.'});
  if(!requireSupabase(res))return;
  const b=req.body||{},val=(v,n)=>String(v||'').trim().slice(0,n);
  const name=val(b.name,120),address=val(b.address,300),email=val(b.email,254).toLowerCase(),phone=val(b.phone,40),status=val(b.status,30);
  if(b.confirmed!==true||!name||!address||!['Expired','Canceled'].includes(status)||(!email&&!phone)|| (email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return res.status(400).json({error:'Confirm status and follow-up permission, provide name, property and valid contact information.'});
  const listingKey=val(b.listingKey,100);
  if(!listingKey)return res.status(400).json({error:'Choose a screened listing first.'});
  const manual=b.verificationMode==='manual-perchwell';
  if(manual && (b.manualStatusConfirmed!==true||!/^[-a-zA-Z0-9_.]{1,100}$/.test(listingKey)))return res.status(400).json({error:'Require MLS ID and fresh manual Perchwell status/history confirmation.'});
  if(!manual&&b.verificationMode)return res.status(400).json({error:'Unknown verification mode.'});
  if(!manual){
    try{
      const src=await bboFetch({$filter:'ListingKey eq '+bboQuote(listingKey),$top:2,$count:'true',$select:BBO_FIELDS});
      if(src.count!==1||src.rows.length!==1) return res.status(409).json({error:'Listing is no longer verifiable.'});
      const row=src.rows[0],screen=await bboScreen(row);
      if(!screen.eligible||bboStatus(row)!==status.toLowerCase()||addrKey(address,row.City)!==addrKey(row.UnparsedAddress,row.City))return res.status(409).json({error:'Listing status or address changed. Run a fresh scan.'});
    }catch(e){return res.status(409).json({error:'Could not reverify the broker listing. No lead was saved.'});}
  }
  const now=new Date().toISOString(),id='lead_'+Date.now()+'_'+require('crypto').randomBytes(8).toString('hex');
  const lead={id,name,email,phone,type:'seller',source:'seller-contact',listingLabel:address,stage:'Contacted',message:val(b.notes,600),notes:manual?'Agent manually reviewed Perchwell listing status and related property history and confirmed owner follow-up permission. No live API verification.':'Owner provided contact information; current broker listing was screened at save and agent confirmed follow-up permission.',assignedAgentId:sess.agentId,createdAt:now,firstTouchAt:now,sellerContact:{status,verificationSource:manual?'Agent-attested Perchwell history review':'Baldwin BBO live recheck',verificationMode:manual?'manual':'api',listingReference:manual?listingKey:undefined,verifiedAt:now,verifiedBy:sess.agentId,ownerFollowupConfirmed:true}};
  // The contact record is user-supplied, not a copy of IDX or other MLS data. No notification, auto-enrolment or outbound send.
  try{
    const {error}=await supabase.from(KV_TABLE).insert({key:'lead:'+id,value:lead,updated_at:now});
    if(error)return res.status(500).json({error:'Could not save seller.'});
    res.json({ok:true,id});
  }catch(e){res.status(500).json({error:'Could not save seller.'});}
});

// Diagnostic: what does this dataset actually put in CountyOrParish / City?
app.get('/api/mls-fields', async (req, res) => {
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });
  try {
    /* ⚠ Per feed as well as combined. Two MLSs do not populate the same fields —
       one may carry PoolPrivateYN on every listing and the other on none — and a
       filter that works beautifully against one feed and returns nothing from the
       other looks like a broken search. `bySource` is how we see that before a
       client does. */
    const results = await Promise.all(mlsSources().map(s =>
      mlsFetchOne(s, { $top: 200, $filter: STATUS_CLAUSE })));
    const rows = [];
    for (const r of results) if (r.ok) rows.push(...r.rows);
    const tally = (f) => {
      const m = {};
      rows.forEach(x => { const v = x[f]; if (v !== undefined && v !== null && v !== '') m[v] = (m[v]||0)+1; });
      return Object.entries(m).sort((a,b)=>b[1]-a[1]).slice(0, 40);
    };
    const FILTERABLE = ['PoolPrivateYN','WaterfrontYN','ViewYN','GarageSpaces',
                        'StoriesTotal','LotSizeAcres','LivingArea','YearBuilt',
                        'AssociationYN','AssociationFee','BedroomsTotal',
                        'BathroomsTotalInteger','PropertyCondition','OnMarketDate'];
    const coverage = (sample) => {
      const out = {};
      if (!sample.length) return out;
      FILTERABLE.forEach(f => {
        const n = sample.filter(x => x[f] !== undefined && x[f] !== null && x[f] !== '').length;
        out[f] = Math.round((n / sample.length) * 100);   // percent populated
      });
      return out;
    };
    res.json({
      sampled: rows.length,
      hasCountyField: rows.length ? ('CountyOrParish' in rows[0]) : null,
      propertyTypes: tally('PropertyType'),
      propertySubTypes: tally('PropertySubType'),
      counties: tally('CountyOrParish'),
      cities: tally('City'),
      states: tally('StateOrProvince'),
      fieldCoverage: coverage(rows),
      bySource: results.map(r => ({
        id: r.src.id, label: r.src.label, dataset: r.src.dataset,
        ok: r.ok, status: r.status, ms: r.ms, sampled: r.rows.length,
        detail: r.ok ? undefined : r.detail,
        counties: r.ok ? Object.entries(r.rows.reduce((m, x) => {
          const v = x.CountyOrParish; if (v) m[v] = (m[v] || 0) + 1; return m;
        }, {})).sort((a, b) => b[1] - a[1]).slice(0, 12) : [],
        fieldCoverage: r.ok ? coverage(r.rows) : {},
      })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ==================== SEARCHING BY MAP (server v229) ====================
   Measured before building: on the live Baldwin feed 148 of 148 sampled active
   listings carry coordinates, all inside the county, none bogus — see the `geo`
   block on /api/search/fields. So pins come straight from the feed and nothing
   needs geocoding.

   Two shapes are accepted. A BOX is what the map sends as you pan and zoom, and
   goes to the feed as four comparisons. A POLYGON is what you get when someone
   draws a shape; OData cannot express one, so its bounding box is sent to the
   feed and the corners are trimmed off here. That ordering matters: the box is
   always a superset of the polygon, so nothing inside the shape is ever lost by
   fetching the box first.

   ⚠ Coordinates are parsed as numbers and range-checked, never interpolated as
   text. Everything here lands in an OData filter string, and `Latitude ge ' or
   1 eq 1 or '` is a filter injection exactly like the SQL kind. */
function parseLatLngPairs(v, max) {
  const out = [];
  for (const chunk of String(v || '').split(';')) {
    const bits = chunk.split(',');
    if (bits.length !== 2) continue;
    const lng = Number(bits[0]), lat = Number(bits[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    out.push([lng, lat]);
    if (out.length >= max) break;
  }
  return out;
}

/* west,south,east,north — the order Leaflet's toBBoxString() emits, so the client
   has nothing to rearrange and nothing to get backwards. */
function parseBbox(v) {
  const n = String(v || '').split(',').map(Number);
  if (n.length !== 4 || n.some(x => !Number.isFinite(x))) return null;
  const [w, s, e, nn] = n;
  if (s < -90 || nn > 90 || w < -180 || e > 180) return null;
  if (!(nn > s) || !(e > w)) return null;        // zero-area or inside-out
  return { w, s, e, n: nn };
}

function bboxOf(poly) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const [lng, lat] of poly) {
    if (lng < w) w = lng; if (lng > e) e = lng;
    if (lat < s) s = lat; if (lat > n) n = lat;
  }
  return { w, s, e, n };
}

/* ⚠ Where a listing's coordinates live, whichever way this feed spells it. The
   map read x.Latitude and x.Longitude and nothing else, so a feed using any
   other shape silently had no listings anywhere on earth. */
function coordsOf(x) {
  if (!x) return null;
  const pair = (lat, lng) => {
    const a = Number(lat), b = Number(lng);
    if (!isFinite(a) || !isFinite(b) || (a === 0 && b === 0)) return null;
    return { lat: a, lng: b };
  };
  return pair(x.Latitude, x.Longitude)
      || pair(x.latitude, x.longitude)
      || (Array.isArray(x.Coordinates) && x.Coordinates.length >= 2
            ? pair(x.Coordinates[1], x.Coordinates[0]) : null)
      || null;
}

function bboxClause({ w, s, e, n }) {
  /* toFixed(6) is ~11cm — far finer than any listing's coordinate — and it also
     guarantees a plain decimal rather than exponential notation, which OData
     would reject on a very small number. */
  const f = x => Number(x).toFixed(6);
  return `(Latitude ge ${f(s)} and Latitude le ${f(n)} `
       + `and Longitude ge ${f(w)} and Longitude le ${f(e)})`;
}

/* Ray casting. Points exactly on an edge are not guaranteed either way, which is
   fine: a listing sitting on the line a person drew by hand is a coin toss
   whichever algorithm you pick. */
function pointInPolygon(lat, lng, poly) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat)
        && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

app.get('/api/search', async (req, res) => {
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const q = req.query || {};
  const esc = v => String(v).replace(/'/g, "''");
  const num = v => { const n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10); return isNaN(n) ? null : n; };

  const parts = [];
  /* ⚠ null = not asked for, false = asked for and NOT PERMITTED. Refused with a
     400 rather than quietly swapped for Active, because a search that silently
     returns something other than what was asked for is how you end up believing
     the filter works. */
  /* ⚠ SEVERAL STATUSES AT ONCE. This took one status or none, and none meant
     Active alone — so the day a home went under contract it vanished from the
     search, and there was no way to ask for "everything I could still buy".
     A comma-separated list now, with each piece checked against the candidates
     the feed actually carries; one value on its own still works, so links and
     saved searches made before this keep doing what they did. */
  const asked = String(q.status || '').split(',').map(s => s.trim()).filter(Boolean);
  if (asked.length) {
    const good = [], bad = [];
    for (const a of asked) {
      const c = STATUS_CANDIDATES.find(s => s.value.toLowerCase() === a.toLowerCase());
      (c ? good : bad).push(a);
    }
    if (bad.length || !good.length) {
      return res.status(400).json({
        error: 'That status is not available on the public search.',
        rejected: bad,
        allowed: STATUS_CANDIDATES.map(s => s.value),
      });
    }
    parts.push(statusClauseFor(good, esc));
  } else {
    /* ⚠ No status asked for means "the usual", and the usual is everything
       somebody could still buy — not Active alone, which is what made a home
       vanish from the site the day it went under contract. The same set the
       buttons come up ticked with, so an untouched search bar and an untouched
       API call agree. If the feed could not be read, this falls back to exactly
       the old behaviour rather than to nothing. */
    const st = await statusOptions();
    const def = STATUS_DEFAULT.filter(v => st.options.some(o => o.value === v));
    parts.push(statusClauseFor(def, esc) || ACTIVE_ONLY);
  }
  /* ⚠ isCountyWide first. Without it "Baldwin County" is sent as a city name,
     matches nothing, and the person who asked for the whole county gets an empty
     page — the worst possible answer to the broadest possible search. */
  if (q.city && q.city.trim() && !isCountyWide(q.city)) {
    /* One box, three kinds of answer: a city, a street address or a ZIP — in
       whatever capitalisation the person used. */
    const clause = placeClause(q.city.trim(), esc, await subdivOk());
    if (clause) parts.push(clause);
  }
  // property type — the feed uses Residential, Land, Commercial Sale, Commercial Lease
  const ptype = String(q.ptype || '').trim();
  if (ptype === 'lease') {
    parts.push(`(PropertyType eq 'Commercial Lease' or PropertyType eq 'Residential Lease')`);
  } else if (ptype === 'commercial') {
    parts.push(`(PropertyType eq 'Commercial Sale' or PropertyType eq 'Commercial Lease')`);
  } else if (ptype === 'land') {
    parts.push(`PropertyType eq 'Land'`);
  } else if (ptype === 'residential') {
    parts.push(`PropertyType eq 'Residential'`);
  }
  /* "A detached house, not a condo" — the first thing most buyers want to say, and
     the one thing the public search could not express. */
  const subClause = subTypeClause(q.subtype, esc);
  if (subClause) parts.push(subClause);

  const beds = num(q.beds);   if (beds)  parts.push(`BedroomsTotal ge ${beds}`);
  const min  = num(q.min);    if (min)   parts.push(`ListPrice ge ${min}`);
  const max  = num(q.max);    if (max)   parts.push(`ListPrice le ${max}`);

  /* ⚠ The public search used to stop at city / type / beds / price while listing
     alerts matched on fourteen things. Someone could not search for what we would
     happily email them, which made the alert sign-up look like a different product.
     These mirror searchFilter() so the two agree. */
  const baths = num(q.baths);      if (baths)  parts.push(`BathroomsTotalInteger ge ${baths}`);
  const sqft  = num(q.sqft);       if (sqft)   parts.push(`LivingArea ge ${sqft}`);
  const sqftMax = num(q.sqftMax);  if (sqftMax) parts.push(`LivingArea le ${sqftMax}`);
  const acres = num(q.acres);      if (acres)  parts.push(`LotSizeAcres ge ${acres}`);
  const year  = num(q.yearBuilt);  if (year)   parts.push(`YearBuilt ge ${year}`);
  const stories = num(q.stories);  if (stories) parts.push(`StoriesTotal eq ${stories}`);
  const garage = num(q.garage);    if (garage) parts.push(`GarageSpaces ge ${garage}`);
  const maxHoa = num(q.maxHoa);    if (maxHoa) parts.push(`AssociationFee le ${maxHoa}`);

  if (q.pool === '1')        parts.push(`PoolPrivateYN eq true`);
  if (q.waterfront === '1')  parts.push(`WaterfrontYN eq true`);
  if (q.view === '1')        parts.push(`ViewYN eq true`);
  if (q.newConstruction === '1') parts.push(`(contains(PropertyCondition,'New') or YearBuilt ge ${new Date().getFullYear() - 1})`);
  if (q.noHoa === '1')       parts.push(`(AssociationYN eq false or AssociationFee eq 0)`);

  /* ---- map bounds, and a drawn shape ---- */
  let poly = null, box = null, shapeError = null;
  if (q.poly) {
    /* 3 points minimum for an area; the ceiling stops a hand-drawn freehand
       shape from arriving with ten thousand vertices. */
    poly = parseLatLngPairs(q.poly, 500);
    if (poly.length < 3) { shapeError = 'A drawn shape needs at least three points.'; poly = null; }
    else box = bboxOf(poly);
  } else if (q.bbox) {
    box = parseBbox(q.bbox);
    if (!box) shapeError = 'Map bounds were not understood.';
  }
  if (shapeError) return res.status(400).json({ error: shapeError });
  /* Kept aside: if the feed will not answer on coordinates, the same search has
     to be runnable without them. */
  const partsNoBox = parts.slice();
  if (box) parts.push(bboxClause(box));

  /* ⚠ A map is not a page of results. Asking for 24 would draw 24 pins over an
     area holding 300 listings, and the person looking at it has no way to tell
     that two thirds of the map is missing — the single worst failure mode this
     feature has. So a map request takes as much as the feed will give (Bridge
     caps every response at 200) and the answer says plainly when it is short. */
  const isMap = !!box;
  const top  = isMap ? Math.min(num(q.top) || 200, 200) : Math.min(num(q.top) || 24, 200);
  const skip = num(q.skip) || 0;

  try {
    let r = await mlsQuery({ filter: parts.join(' and '), top, skip });

    /* ⚠ A FEED THAT WILL NOT BE ASKED ABOUT COORDINATES. The drawn shape is sent
       as Latitude/Longitude bounds, and a feed that does not carry those fields
       REFUSES THE WHOLE QUERY rather than returning nothing — so every source
       failed, the route answered 502, and the map said "Could not load homes for
       this area" every single time. That is what the broker was looking at.
       One retry without the coordinate bounds, narrowed here instead. It costs a
       second call only on a map search that has already failed, and it turns a
       dead feature into a working one on any feed that carries coordinates in
       its records even if it will not filter on them. */
    let mapRetried = false, mapNoCoords = false;
    if (isMap && r.sources.length && !r.sources.some(s => s.ok)) {
      console.warn('[map] the feed refused a coordinate filter — retrying without it');
      try {
        const r2 = await mlsQuery({ filter: partsNoBox.join(' and '), top, skip });
        if (r2.sources.some(s => s.ok)) { r = r2; mapRetried = true; }
      } catch (e) { console.warn('[map] retry failed too:', e.message); }
    }

    /* ⚠ Every live feed failing is a 502. ONE of two failing is not — the visitor
       gets the feed that answered, flagged partial, rather than an error page.
       Baldwin having a bad morning must not empty the Gulf Coast search. */
    if (r.sources.length && !r.sources.some(s => s.ok)) {
      const first = r.sources.find(s => !s.ok) || {};
      console.error(`[search] every feed failed; first status ${first.status}`);
      return res.status(502).json({ error: `MLS search error ${first.status || ''}`.trim(),
                                    detail: first.detail, sources: r.sources });
    }

    /* ⚠ RENTALS OUT, UNLESS RENTALS WERE ASKED FOR. With no property type chosen
       the filter above adds no PropertyType clause, so the feed returns leases
       too — which is how rentals ended up inside a list of homes for sale.
       Dropped here in code rather than excluded in the feed query on purpose: an
       OData filter ruling out those two types would also rule out any listing
       whose PropertyType came through blank, and losing a house that IS for sale
       is a far worse fault than showing one that is not. */
    let rows = r.value;

    /* ⚠ AN EMPTY SHAPE IS USUALLY NOT AN EMPTY AREA. The drawn shape goes to the
       feed as Latitude/Longitude bounds. A feed that does not carry those fields,
       or carries them blank, answers with no rows — and the map then says "No
       homes in this area", which is a lie about the market and looks exactly
       like the feature being broken. The broker drew a shape over Orange Beach
       and was told there was nothing there.
       So an empty map answer is tried once more WITHOUT the coordinate bounds,
       and narrowed here instead. If the rows that come back have no coordinates
       on them at all, the answer says so rather than inventing an empty market. */
    if (isMap && rows.length === 0 && !mapRetried) {
      /* The other shape of the same fault: a feed that accepts the coordinate
         filter and answers with nothing, because the values are blank. */
      try {
        const r2 = await mlsQuery({ filter: partsNoBox.join(' and '), top, skip });
        if ((r2.value || []).length) { r = r2; rows = r2.value; mapRetried = true; }
      } catch (e) { console.warn('[map] retry without coordinate bounds:', e.message); }
    }

    /* ⚠ When the bounds could not be sent to the feed, the narrowing happens
       here. One place, both retry paths, so a map that fell back cannot quietly
       return listings from the other end of the county. */
    if (mapRetried && box) {
      const withCoords = rows.filter(coordsOf);
      if (rows.length && !withCoords.length) { mapNoCoords = true; rows = []; }
      else {
        rows = withCoords.filter(x => {
          const c = coordsOf(x);
          return c.lat >= box.s && c.lat <= box.n && c.lng >= box.w && c.lng <= box.e;
        });
      }
    }

    /* ⚠ v256 — DO NOT put a lease filter back here.
       v255 stripped every lease row from any search that was not sitting on the
       "For lease" tab. That was the right fix applied in the wrong place: the
       complaint was that a SHARED LIST carried rentals the original search never
       asked for, and that belongs where the list is built (sharedListRows, which
       still does it). Here it meant "All listings", every saved search and every
       search run from the panel quietly dropped lease units — so there was no way
       left to search for a rental at all. The tab scopes to lease by itself via
       the PropertyType clause above; nothing else needs to. */
    let rentalsHidden = 0;

    /* The feed answered the bounding box; trim to the shape actually drawn. */
    let trimmed = 0;
    if (poly && !mapNoCoords) {
      const before = rows.length;
      rows = rows.filter(x => {
        const c = coordsOf(x);
        return c && pointInPolygon(c.lat, c.lng, poly);
      });
      trimmed = before - rows.length;
    }

    /* ⚠ THE OTHER WAY THE SAME FAULT ARRIVES. Above catches a feed that answers
       a coordinate filter with nothing. A feed that IGNORES the filter instead
       hands back rows with no coordinates on them, which the shape then trims to
       nothing — and that would be reported as an empty area. Judged on what the
       feed returned, not on what survived the shape. */
    if (isMap && !rows.length && (r.value || []).length && !(r.value || []).some(coordsOf)) {
      mapNoCoords = true;
    }

    // with no city specified, rank by market so the beach leads
    const ordered = (q.city && q.city.trim()) ? rows : sortByMarket(rows);

    /* ⚠ `capped` is the honest part of a map search. Bridge returns at most 200,
       so a busy area comes back clipped — and a clipped map looks exactly like a
       complete one. Saying so lets the page tell the person to zoom in, instead
       of quietly showing them two thirds of the market.
       Not set for a drawn shape when trimming did the clipping: there the number
       returned is smaller than the fetch for a legitimate reason. */
    const capped = isMap && r.value.length >= top
                   && (r.total == null || r.total > r.value.length);

    res.json({
      value: ordered,
      total: r.total,
      totalApprox: r.totalApprox,
      partial: r.partial,
      sources: r.sources,
      rentalsHidden,
      top, skip,
      ...(isMap ? {
        map: {
          bbox: box, shape: poly ? 'polygon' : 'box',
          fetched: r.value.length,
          shown: ordered.length,
          outsideShape: trimmed,
          capped,
          /* So the page can tell the difference between "nothing for sale here"
             and "this feed cannot be searched by area". */
          retried: mapRetried,
          noCoordinates: mapNoCoords,
        },
      } : {}),
    });
  } catch (e) {
    console.error('[search] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ==================== WHICH FILTERS ACTUALLY WORK (server 183) ====================
   ⚠ The alert setup has always called this route to gray out filters the feed
   leaves blank. The route did not exist. The fetch 404'd, the front end's
   `r.ok` check failed open, and every filter rendered as usable — so the form
   offered Pool and Garage against the Baldwin feed, which fills them in 0% and
   1% of the time. An alert on either can never fire, and the client would simply
   never hear from us again.

   Measured, not assumed: a live sample, passed through the SAME mlsCovered()
   filter the public search uses, so the percentages describe listings a visitor
   can actually reach rather than the raw feed.

   ⚠ A boolean counts as populated when it is present and false. 13% on
   WaterfrontYN means 87% of listings say nothing either way, not that 87% are
   inland — so filtering on it silently hides the unmarked ones. That is a real
   limitation of the feed and the reason the threshold is a floor, not a promise. */
const SEARCH_FIELD_MAP = {
  pool:            { field: 'PoolPrivateYN',          label: 'Pool' },
  waterfront:      { field: 'WaterfrontYN',           label: 'Waterfront' },
  view:            { field: 'ViewYN',                 label: 'Has a view' },
  newConstruction: { field: 'PropertyCondition',      label: 'New construction' },
  garage:          { field: 'GarageSpaces',           label: 'Garage spaces' },
  stories:         { field: 'StoriesTotal',           label: 'Stories' },
  acres:           { field: 'LotSizeAcres',           label: 'Acres' },
  sqft:            { field: 'LivingArea',             label: 'Sq ft, least' },
  maxSqft:         { field: 'LivingArea',             label: 'Sq ft, most' },
  yearBuilt:       { field: 'YearBuilt',              label: 'Built after' },
  noHoa:           { field: 'AssociationYN',          label: 'No HOA' },
  maxHoa:          { field: 'AssociationFee',         label: 'HOA under' },
  beds:            { field: 'BedroomsTotal',          label: 'Bedrooms' },
  baths:           { field: 'BathroomsTotalInteger',  label: 'Bathrooms' },
};
const FIELD_USABLE_PCT = 15;
let searchFieldsCache = { data: null, at: 0 };

app.get('/api/search/fields', async (req, res) => {
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });
  if (searchFieldsCache.data && Date.now() - searchFieldsCache.at < 60 * 60 * 1000 && !req.query.fresh) {
    return res.json({ ...searchFieldsCache.data, cached: true });
  }
  try {
    const results = await Promise.all(mlsSources().map(s =>
      mlsFetchOne(s, { $top: 200, $filter: ACTIVE_ONLY })));
    const rows = [];
    for (const r of results) if (r.ok) for (const row of r.rows) if (mlsCovered(row)) rows.push(row);

    const fields = {};
    for (const [key, def] of Object.entries(SEARCH_FIELD_MAP)) {
      const n = rows.filter(x => x[def.field] !== undefined
                              && x[def.field] !== null
                              && x[def.field] !== '').length;
      const pct = rows.length ? Math.round((n / rows.length) * 100) : 0;
      /* ⚠ For a yes/no field, "filled in" is not the useful number — "says yes"
         is. A waterfront box is worth offering if some listings are flagged
         waterfront, and worthless if none are, however many carry the field.
         Reported separately so the judgement is visible rather than buried in
         the threshold. */
      const trues = rows.filter(x => x[def.field] === true).length;
      const truePct = rows.length ? Math.round((trues / rows.length) * 100) : 0;
      fields[key] = {
        field: def.field, label: def.label, pct,
        ...(trues ? { truePct } : {}),
        /* ⚠ No sample means "we could not ask", not "the field is empty". Marking
           it unusable would gray out the whole form the moment a feed hiccups. */
        usable: rows.length ? pct >= FIELD_USABLE_PCT : true,
      };
    }
    /* ⚠ Whether a map search is worth building at all comes down to this number,
       and nothing on the site reported it. A map that can plot a tenth of the
       inventory is worse than no map — it silently hides listings, and the gaps
       are invisible to whoever is looking at it.

       This samples ACTIVE listings only, like everything else on this route, so
       it carries no sold data and stays public. A coordinate counts only if both
       halves are finite and actually inside Baldwin County's bounding box: a feed
       that returns 0 for a missing value would otherwise read as 100% coverage
       and put every one of those listings in the Gulf of Guinea. */
    const inBaldwin = (la, ln) =>
      Number.isFinite(la) && Number.isFinite(ln)
      && la > 29.5 && la < 31.5 && ln > -88.5 && ln < -87.0;
    const geoRows = rows.filter(x => inBaldwin(Number(x.Latitude), Number(x.Longitude)));
    const anyNum = rows.filter(x => Number.isFinite(Number(x.Latitude))
                                 && Number.isFinite(Number(x.Longitude))).length;
    const geo = {
      sampled: rows.length,
      withUsableCoords: geoRows.length,
      pct: rows.length ? Math.round((geoRows.length / rows.length) * 100) : 0,
      /* A gap between these two means coordinates are present but wrong, which is
         a different problem from coordinates being absent. */
      withAnyNumericCoords: anyNum,
      outsideCounty: anyNum - geoRows.length,
    };

    const payload = {
      fields, sampled: rows.length, threshold: FIELD_USABLE_PCT, geo,
      sources: results.map(r => ({ id: r.src.id, ok: r.ok, status: r.status, sampled: r.rows.length })),
      at: new Date().toISOString(),
    };
    searchFieldsCache = { data: payload, at: Date.now() };
    res.json(payload);
  } catch (e) {
    console.error('[search/fields] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Market statistics computed from our own live feed. These are Avani's numbers
// from our own MLS feed, not a republication of anyone else's report.
// Note: the feed carries Active and Pending only — no closed sales — so this is
// list-side inventory, not sold statistics.
/* ⚠ WAS A HARD-CODED LIST OF TEN, which is why the market section showed exactly
   ten towns however many had listings. Loxley, Silverhill, Magnolia Springs,
   Stapleton, Lillian, Bon Secour, Fort Morgan, Point Clear and the rest of
   Baldwin County were simply absent — not because they had no inventory, but
   because they were not on this list.

   Derived from the data now. Every town the feed actually returns appears, in
   descending order of inventory, with a floor so a single listing does not
   produce a "median" of one. Kept as a fallback only for the case where the
   feed gives nothing back. */
const MARKET_CITIES_FALLBACK = ['Gulf Shores','Orange Beach','Fairhope','Daphne','Foley',
                                'Spanish Fort','Robertsdale','Bay Minette','Elberta','Summerdale'];
const MARKET_CITY_MIN = 3;        // a median below this is noise, not a statistic

function marketCitiesFrom(rows, min = MARKET_CITY_MIN) {
  const counts = new Map();
  for (const r of rows) {
    const c = String(r.City || '').trim();
    if (!c) continue;
    /* Keyed on the lower-cased name so "GULF SHORES" and "Gulf Shores" are one
       town, but the first spelling seen is what gets displayed. */
    const k = c.toLowerCase();
    const cur = counts.get(k);
    if (cur) cur.n++; else counts.set(k, { name: c, n: 1 });
  }
  return [...counts.values()]
    .filter(x => x.n >= min)
    .sort((a, b) => b.n - a.n)
    .map(x => x.name);
}
let marketCache = { data: null, at: 0 };

function median(nums) {
  if (!nums.length) return 0;
  const a = nums.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

/* ==================== SOLD DATA (server 190) ====================
   ⚠ This feed carries closed sales — 153,558 of them — and the site has been
   saying "Active listings only. Sold data is not included in this feed" since
   the first build. That was true of the old Gulf Coast feed and is not true of
   this one. Everything that was blocked on sold data is possible now: real
   days-on-market, sale-to-list, and what a price cut actually costs.

   ⚠ Permitted: the IDX agreement's feed is defined as containing "active and
   sold listings", s.18.3.12 allows display of off-market listings, and both
   "Sold Price" and "Closed Date" are on BRMLS's authorised public-display field
   list. What is NOT covered here is Firm Valuation — an automated valuation or
   AVM sold to a Registrant is a separate licence tier under Exhibit B with its
   own fee and its own terms-of-use obligations. Market statistics are not that,
   but an automated "what's my home worth" number delivered to a third party
   would be. Do not cross that line without checking the licence.

   ⚠ DaysOnMarket is NOT a field in this feed. It is computed from OnMarketDate
   to CloseDate, and listings missing either are left out of that median rather
   than defaulted to zero, which would drag it down and look like good news. */
let soldCache = { rows: null, at: 0, months: 0 };

async function soldRows(months = 12) {
  if (!mlsConfigured()) throw new Error('MLS not configured.');
  if (soldCache.rows && soldCache.months === months
      && Date.now() - soldCache.at < 6 * 60 * 60 * 1000) return soldCache.rows;

  const cutoff = new Date(Date.now() - months * 30.44 * 86400000)
    .toISOString().slice(0, 10);
  /* ⚠ Same fallback ladder as the comps route: this feed may refuse a date bound
     or a sort on CloseDate, and a silently empty sold pull is how the market
     section would quietly revert to active-listings-only without anyone noticing.
     Going through closedQuery() also routes these rows through mlsMerge, which
     applies the seller opt-out — the hand-rolled loop this replaced did not. */
  const rows = [];
  const PAGE = 200;
  const seenAddr = new Set();
  let mode = null, total = null;
  /* ⚠ A SAMPLE, not a census. Ten pages of closed sales behind a proxy is how
     /api/market-stats turns into a 502. Five pages of the most recent sales is
     ample for a median, and the TRUE count comes from the feed's own @odata.count
     rather than from how many rows we happened to pull — otherwise the page
     would claim "1,000 closed sales" when there were five thousand. */
  const deadline = Date.now() + 20000;
  for (let skip = 0; skip < 1000; skip += PAGE) {
    if (Date.now() > deadline) { console.warn('[sold] stopped early on time'); break; }
    /* ⚠ The exact count is asked for ONCE, on the first page only. Computing it
       over 153,558 closed records is expensive and the answer does not change
       between pages. */
    const attempt = await closedQuery([`StandardStatus eq 'Closed'`], cutoff,
                                      { top: PAGE, skip, count: skip === 0 });
    mode = attempt.mode;
    if (total == null && attempt.r && attempt.r.total != null) total = attempt.r.total;
    const got = (attempt.r && attempt.r.value) ? attempt.r.value : [];
    if (!got.length) break;
    for (const row of got) {
      if (attempt.jsDate && !(row.CloseDate && String(row.CloseDate).slice(0, 10) >= cutoff)) continue;
      const a = mlsDedupeKey(row);
      if (a) { if (seenAddr.has(a)) continue; seenAddr.add(a); }
      rows.push(row);
    }
    if (got.length < PAGE) break;
  }
  rows.sort((a, b) => String(b.CloseDate || '').localeCompare(String(a.CloseDate || '')));
  if (mode && mode !== 'date+sort') console.warn(`[sold] feed needed fallback: ${mode}`);
  soldCache = { rows, at: Date.now(), months, total };
  console.log(`[sold] ${rows.length} closed sales in the last ${months} months`);
  return rows;
}

/* The numbers a seller consultation actually turns on. */
function soldStats(rows) {
  const closed = rows.filter(r => Number(r.ClosePrice) > 0);
  if (!closed.length) return { count: 0 };

  const prices = closed.map(r => Number(r.ClosePrice));

  /* Sale-to-list against the CURRENT asking price, and separately against the
     ORIGINAL one. The gap between the two is the cost of over-pricing and then
     cutting, which is the single most useful thing to show a seller. */
  const vsList = closed
    .filter(r => Number(r.ListPrice) > 0)
    .map(r => Number(r.ClosePrice) / Number(r.ListPrice) * 100);
  const vsOriginal = closed
    .filter(r => Number(r.OriginalListPrice) > 0)
    .map(r => Number(r.ClosePrice) / Number(r.OriginalListPrice) * 100);

  const dom = closed
    .filter(r => r.OnMarketDate && r.CloseDate)
    .map(r => Math.round((new Date(r.CloseDate) - new Date(r.OnMarketDate)) / 86400000))
    .filter(n => n >= 0 && n < 1825);        // guard against bad dates, not against slow sales

  const cut = closed.filter(r => Number(r.OriginalListPrice) > 0
                             && Number(r.ListPrice) > 0
                             && Number(r.OriginalListPrice) > Number(r.ListPrice));

  const ppsf = closed
    .filter(r => Number(r.LivingArea) > 250)
    .map(r => Number(r.ClosePrice) / Number(r.LivingArea));

  return {
    count: closed.length,
    median: median(prices),
    low: Math.min(...prices),
    high: Math.max(...prices),
    pricePerSqft: ppsf.length ? Math.round(median(ppsf)) : 0,
    saleToList: vsList.length ? Math.round(median(vsList) * 10) / 10 : null,
    saleToOriginal: vsOriginal.length ? Math.round(median(vsOriginal) * 10) / 10 : null,
    medianDaysOnMarket: dom.length ? median(dom) : null,
    domSample: dom.length,
    pctReducedBeforeSale: closed.length ? Math.round(cut.length / closed.length * 100) : null,
  };
}

/* ==================== COMPARABLE SALES (server 192) ====================
   What an agent used to leave the system to do. Closed sales near a subject
   property, matched on the things that actually make a comp: same town, same
   property type, similar size and bedroom count, sold recently.

   ⚠ THIS IS NOT A VALUATION AND MUST NOT BECOME ONE. Displaying sold listings
   is inside the IDX licence. Producing a number that says what a property is
   worth — an AVM, a BPO, an automated CMA delivered to a third party — is Firm
   Valuation under Exhibit B, a separate licence tier with its own fee, its own
   terms-of-use obligations and its own audit trail requirements. So this returns
   COMPS and the medians of those comps, and never an estimated value for the
   subject property. The agent's judgement is the valuation. Do not add a
   "suggested price" field here without the Firm Valuation licence in hand.

   ⚠ Same display rules as anywhere else: seller opt-outs honoured, county
   restricted, and attribution travels with the data. */
/* ⚠ NOT EVERY FEED ACCEPTS A DATE FILTER OR SORTS ON CloseDate. Bridge took
   `StandardStatus eq 'Closed'` happily on its own, and the comps query — which
   added `CloseDate ge <date>` and `$orderby=CloseDate desc` — came back with
   nothing. Rather than guess which of the two it dislikes, this tries the ideal
   query, then degrades: drop the date bound, then drop the ordering, filtering
   and sorting in JS instead. Slower in the fallback, correct in all three.

   The mode it succeeded with is reported, so the next session knows what this
   feed actually supports instead of rediscovering it. */
/* ⚠ FETCH THE FIELDS, NOT THE PHOTOS. Without a $select each record arrives
   with its whole Media array — roughly 47KB per listing, so 200 records is about
   9MB and three pages is 28MB. The comps table displays no photos at all. Asking
   for 200 full records timed out behind GoDaddy's proxy and came back as a 502
   Bad Gateway, which looked from the browser like a missing route.

   ⚠ There is a note elsewhere in this file saying NOT to use $select, because
   naming Media in one returns it empty on this feed. That applies to routes that
   need photos. This one does not, and omitting Media is the entire point. */
const CLOSED_SELECT = [
  'ListingKey','ListingId','UnparsedAddress','City','CountyOrParish','StateOrProvince',
  'StandardStatus','MlsStatus','PropertyType','PropertySubType',
  'ClosePrice','ListPrice','OriginalListPrice','CloseDate','OnMarketDate',
  'BedroomsTotal','BathroomsTotalInteger','LivingArea','LotSizeAcres','YearBuilt',
  'ListOfficeName','ListAgentFullName','ListOfficePhone','ListOfficeEmail',
  'Latitude','Longitude',
  'InternetEntireListingDisplayYN','InternetAddressDisplayYN','ModificationTimestamp',
].join(',');

let closedModeMemo = null;

async function closedQuery(baseParts, cutoff,
    { top = 200, skip = 0, select = CLOSED_SELECT, count = false, county = true } = {}) {
  const anyOk = r => r && r.sources && r.sources.some(s => s.ok);
  const attempts = [
    { mode: 'date+sort', filter: [...baseParts, `CloseDate ge ${cutoff}`].join(' and '),
      orderby: 'CloseDate desc', jsDate: false },
    { mode: 'sort-only', filter: baseParts.join(' and '),
      orderby: 'CloseDate desc', jsDate: true },
    { mode: 'plain',     filter: baseParts.join(' and '),
      orderby: 'ModificationTimestamp desc', jsDate: true },
  ];
  /* ⚠ Remember which shape this feed accepted and go straight to it next time.
     Without this, every page of every request re-probes: three pages × three
     attempts is nine round trips, which is how a request ends up behind a proxy
     timeout. Reset on restart, which is the right lifetime — a feed's
     capabilities do not change mid-process. */
  let last = null;
  const ordered = (closedModeMemo
    ? attempts.slice().sort((a, b) => (a.mode === closedModeMemo ? -1 : 0) - (b.mode === closedModeMemo ? -1 : 0))
    : attempts);
  for (const a of ordered) {
    const r = await mlsQuery({ filter: a.filter, top, skip, orderby: a.orderby,
                               count, select, county });
    last = { r, ...a };
    /* An attempt counts as working only if the feed answered AND gave rows —
       a 200 with nothing back is how this failed silently the first time. */
    if (anyOk(r) && (r.value || []).length) {
      if (a.mode !== closedModeMemo) {
        closedModeMemo = a.mode;
        if (a.mode !== 'date+sort') console.warn(`[closed] feed needed fallback: ${a.mode}`);
      }
      return last;
    }
    if (!anyOk(r)) continue;          // feed refused it — try the next shape
    return last;                       // feed answered, genuinely nothing there
  }
  return last;
}

/* ==================== LIVE COMPS (server v205) ====================
   ⚠ A sold comp and a live listing are not the same evidence and this code must
   never blur them. A closed sale is what somebody PAID. An active listing is
   what somebody is ASKING, which is an opinion until it closes, and a pending
   is a price two parties agreed but no one has verified.

   They are fetched here because an agent pricing a house on this coast needs to
   know what the seller is competing against this week, not only what sold in
   March. Every row carries its status, the report labels it, and the medians
   and the sale-to-list figures are computed from CLOSED ROWS ONLY. If you are
   changing this, keep that rule — an average that mixes asking prices into sold
   prices is a number that looks authoritative and is not true. */
const LIVE_SELECT = CLOSED_SELECT;

async function liveQuery(baseParts, statuses, { top = 150, skip = 0, county = false } = {}) {
  const clause = statuses.length === 1
    ? `StandardStatus eq '${statuses[0]}'`
    : '(' + statuses.map(x => `StandardStatus eq '${x}'`).join(' or ') + ')';
  const filter = [clause, ...baseParts].join(' and ');
  /* No date bound: a listing that has sat for two years is still competition.
     Sorted by the one timestamp every feed has agreed to order by. */
  const r = await mlsQuery({ filter, top, skip, orderby: 'ModificationTimestamp desc',
                             count: false, select: LIVE_SELECT, county });
  return { r, filter, mode: 'live' };
}

/* The towns the site itself offers. A value from the dropdown is known-good and
   can use an indexed equality match; anything else falls back to contains(). */
const CMP_KNOWN_TOWNS = new Set(['gulf shores','orange beach','fort morgan','ono island',
  'perdido beach','bon secour','laguna key','fairhope','daphne','spanish fort','point clear',
  'montrose','magnolia springs','barnwell','belforest','battles wharf','malbis','foley',
  'robertsdale','loxley','summerdale','silverhill','elberta','bay minette','stapleton',
  'seminole','lillian','josephine','rosinton','bromley','miflin','gulf highlands']);

function cmpTownIsExact(city) {
  return CMP_KNOWN_TOWNS.has(String(city || '').trim().toLowerCase());
}

/* ⚠ Deliberately NOT a mirror of soldStats. There is no sale-to-list and no
   days-to-close on a listing that has not closed; inventing either would put a
   number on a page that means nothing. What a live listing tells you is the
   asking range and how long the market has ignored it. */
function liveStats(rows) {
  const live = (rows || []).filter(r => Number(r.ListPrice) > 0);
  if (!live.length) return { count: 0 };
  const asks = live.map(r => Number(r.ListPrice)).sort((a, b) => a - b);
  const mid = a => a.length % 2 ? a[(a.length - 1) / 2]
    : Math.round((a[a.length / 2 - 1] + a[a.length / 2]) / 2);
  const days = live.filter(r => r.OnMarketDate)
    .map(r => Math.round((Date.now() - new Date(r.OnMarketDate)) / 86400000))
    .filter(n => n >= 0 && n < 1825).sort((a, b) => a - b);
  return {
    count: live.length,
    low: asks[0], high: asks[asks.length - 1], median: mid(asks),
    pending: live.filter(r => String(r.StandardStatus) === 'Pending').length,
    active: live.filter(r => String(r.StandardStatus) === 'Active').length,
    medianDaysListed: days.length ? mid(days) : null,
  };
}

function compDom(r) {
  if (!r.OnMarketDate || !r.CloseDate) return null;
  const n = Math.round((new Date(r.CloseDate) - new Date(r.OnMarketDate)) / 86400000);
  return (n >= 0 && n < 1825) ? n : null;
}

/* ==================== ADDRESS SUGGESTIONS (server 203) ====================
   Type-ahead for the subject address. The hard part is speed: contains() over
   159,000 records takes seconds, which is useless while somebody is typing.

   ⚠ So it keys on the STREET NUMBER, which is an indexed equality match and
   therefore fast. A street number returns at most a few dozen properties across
   the whole county, and those are handed to the browser ONCE and filtered there
   as the agent keeps typing. That is what makes misspelling survivable: the
   fuzzy matching happens locally against a small set, so "callway", "calaway"
   and "Callaway Dr" all land on the same property without another round trip.

   Falls back to a street-name search when no number has been typed yet, which is
   slower and deliberately needs more characters before it will run. */
app.get('/api/address-suggest', async (req, res) => {
  /* ⚠ PUBLIC, BUT NOT THE SAME ROUTE. The search box on the website needs to
     suggest addresses, and this used to require a session, so it could not.
     Opening it up is only safe with a status filter: without one it would suggest
     the address of any listing in the feed, which is precisely the leak that
     /api/search and /api/listing/:key were locked down for.

     A signed-in agent still gets everything, because the CMA and comps need sold
     and off-market records. The public gets the four statuses the public search
     allows and nothing else. */
  const sess = await getSession(req);
  res.set('Cache-Control', sess ? 'no-store' : 'public, max-age=120');
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const num  = String(req.query.num || '').trim().slice(0, 12);
  const name = String(req.query.name || '').trim().slice(0, 40);
  const esc  = v => String(v).replace(/'/g, "''");

  let filter = '', how = '';
  if (/^\d+[A-Za-z]?$/.test(num)) {
    filter = `StreetNumber eq '${esc(num)}'`;
    how = 'street number';
  } else if (name.length >= 4) {
    /* ⚠ This used to upper-case the first letter and lower-case ALL the rest:
       "Callaway Dr" became "Callaway dr". contains() on this feed is CASE
       SENSITIVE, so it matched nothing, and every street name typed as more than
       one word silently returned no suggestions — "Sunrise Drive", "E Beach
       Blvd", "W 8th Avenue". A single word happened to work, which is why this
       looked like it worked at all.

       placeVariants() already solved exactly this for the city box: it
       Title-Cases every word and also tries the raw, upper and lower forms.
       Reused here rather than reinvented, so the two boxes cannot drift apart. */
    const variants = placeVariants(name);
    filter = '(' + variants.map(v => `contains(StreetName,'${esc(v)}')`).join(' or ') + ')';
    how = 'street name';
  } else {
    return res.json({ ok: true, how: 'too short', suggestions: [] });
  }

  /* The status restriction for anyone not signed in. */
  if (!sess) {
    filter = '(' + PUBLIC_STATUSES.map(x => `StandardStatus eq '${x}'`).join(' or ')
      + ') and ' + filter;
  }

  try {
    const r = await mlsQuery({
      filter, top: 120, skip: 0, count: false, county: false,
      orderby: 'ModificationTimestamp desc', select: CLOSED_SELECT,
    });
    if (r.sources && r.sources.length && !r.sources.some(x => x.ok)) {
      const first = r.sources.find(x => !x.ok) || {};
      return res.json({ ok: true, how, suggestions: [], feedDetail: first.detail });
    }
    /* ⚠ ADDRESS KEY, NOT THE DEDUPE KEY. mlsDedupeKey does not normalise street
       types, so "18 Dune Ridge Rd" and "18 Dune Ridge Road" are two different keys
       and the suggestion list offered the SAME HOUSE TWICE — which is exactly the
       kind of thing that makes a person distrust the whole box. addrKey folds Rd
       into Road, Dr into Drive and so on, and deliberately keeps unit numbers, so
       unit 1104 and unit 2201 stay separate suggestions.

       Scoped to the suggestion list on purpose. mlsDedupeKey is used by search,
       comps and the CMA, and widening it there is a bigger change than this. */
    const seen = new Set();
    const out = [];
    for (const x of (r.value || [])) {
      const k = addrKey(x.UnparsedAddress, x.City) || mlsDedupeKey(x) || x.ListingKey;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        key: x.ListingKey,
        address: x.UnparsedAddress || '',
        streetNumber: x.StreetNumber || '',
        streetName: x.StreetName || '',
        city: x.City || '',
        status: x.StandardStatus || '',
        /* ⚠ The subject's OWN listing data. A seller's home is usually not on
           the market, but when it IS the CMA has to show it: comparing a live
           listing against sold comps needs the asking price, how long it has sat
           and its price per foot in the same table, or the comparison is missing
           its own left-hand column. Facts from the feed — nothing derived. */
        originalListPrice: Number(x.OriginalListPrice) || null,
        onMarketDate: x.OnMarketDate || '',
        credit: listingCredit(x),
        beds: x.BedroomsTotal || null, baths: x.BathroomsTotalInteger || null,
        sqft: x.LivingArea || null, acres: x.LotSizeAcres || null,
        yearBuilt: x.YearBuilt || null,
        ptype: x.PropertyType || '', subType: x.PropertySubType || '',
        lat: Number(x.Latitude) || null, lng: Number(x.Longitude) || null,
        lastClosePrice: Number(x.ClosePrice) || null, lastCloseDate: x.CloseDate || '',
        listPrice: Number(x.ListPrice) || null,
      });
    }
    res.json({ ok: true, how, filter, suggestions: out });
  } catch (e) {
    console.error('[address-suggest] FAILED:', e.message);
    res.json({ ok: true, how, suggestions: [], error: e.message });
  }
});

/* ==================== FIND THE SUBJECT PROPERTY (server 200) ====================
   ⚠ A CMA starts with a property, not a town. The first build asked for a town,
   returned comps for nothing in particular, and left the agent to type the
   subject address afterwards — which made the comps a list of sold homes rather
   than comparables for anything.

   This looks the address up in the feed across EVERY status. With 153,558 closed
   sales in Baldwin County, most homes have been sold at some point, so the feed
   usually already knows the beds, baths, size, year, lot and coordinates — and a
   seller's own home is almost never currently listed, which is why this cannot
   be restricted to active listings.

   ⚠ Returns FACTS ABOUT THE PROPERTY, not a value. No estimate, no "worth",
   nothing derived. That line is Firm Valuation and it is not ours to cross. */
/* ==================== FINDING A PROPERTY BY ADDRESS (server v221) ====================
   ⚠ EXTRACTED SO TWO ROUTES CANNOT DRIFT APART. /api/property-lookup had all of
   this inline; /api/property-history needs exactly the same matching and must not
   get a second, slightly different copy of it. Nothing below has changed from what
   property-lookup was already doing — it is the same list of attempts in the same
   order, and there is a test that proves it.

   Why it is a ladder of attempts rather than one query:
     • contains() on this feed is CASE SENSITIVE. "2400 callaway" misses
       "2400 Callaway Dr", which is why address search failed while an MLS number
       worked — a key match never touches case.
     • Street types never agree. "Ln" does not match "Lane", "Dr" misses "Drive".
     • A pasted "412 Sandpiper Ln, Gulf Shores AL 36542" matches nothing, because
       the stored string is punctuated differently.
     • A substring scan over 160,000 records is slow enough to time out, which
       looks exactly like "no matches".

   The street NUMBER plus the first word of the name is the sweet spot: both are
   distinctive and neither gets abbreviated. */
function addressAttempts(esc) {
  const lead = String(esc).split(',')[0].trim();
  const m = lead.match(/^\s*(\d+[A-Za-z]?)\s+(.+)$/);
  const streetNo = m ? m[1] : '';
  const streetWords = m ? m[2].trim().split(/\s+/) : lead.split(/\s+/);
  /* Skip a leading direction so "N Beach Blvd" keys on "Beach". */
  const firstWord = (streetWords[0] && /^(n|s|e|w|ne|nw|se|sw|north|south|east|west)$/i.test(streetWords[0])
                      ? streetWords[1] : streetWords[0]) || '';

  /* Title Case first, because that is how nearly all MLS text is stored, then the
     word as typed, then UPPER for the feeds that shout. */
  const caseVariants = w => {
    if (!w) return [];
    const title = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    return [...new Set([title, w, w.toUpperCase(), w.toLowerCase()])];
  };

  const attempts = [];
  if (streetNo && firstWord) {
    caseVariants(firstWord).forEach(v => {
      attempts.push({ how: `number+street field (${v})`,
                      filter: `StreetNumber eq '${streetNo}' and contains(StreetName,'${v}')` });
    });
    caseVariants(firstWord).forEach(v => {
      attempts.push({ how: `number+street text (${v})`,
                      filter: `contains(UnparsedAddress,'${streetNo} ${v}')` });
    });
  }
  if (firstWord && !streetNo) {
    caseVariants(firstWord).forEach(v => {
      attempts.push({ how: `street name (${v})`, filter: `contains(StreetName,'${v}')` });
    });
    caseVariants(firstWord).forEach(v => {
      attempts.push({ how: `address text (${v})`, filter: `contains(UnparsedAddress,'${v}')` });
    });
  }
  attempts.push({ how: 'whole string', filter: `contains(UnparsedAddress,'${lead}')` });
  return { attempts, lead, streetNo, firstWord };
}

/* ==================== ONE PROPERTY, EVERY RECORD (server v221) ====================
   Type an address, get everything the MLS has ever had on it: each time it was
   listed, what it asked, what it actually sold for, how long it took, and what it
   has done between sales.

   This exists because the feed carries 153,777 closed records — 96% of it — and
   nothing was reading them. /api/property-lookup finds a property and deliberately
   keeps ONE row per property, the most recent, which is right for the CMA and
   exactly wrong here.

   ⚠ WHAT THIS CANNOT TELL YOU, AND IT MATTERS. The feed contains no Expired,
   Withdrawn or Canceled records — counted directly, all five present statuses add
   up to the feed total exactly. So a listing that came off the market WITHOUT
   selling leaves no trace here at all. A gap in this timeline does not mean the
   house was never listed; it means no record of it reached this feed. Anyone
   reading "listed twice, sold twice" must not conclude "never failed to sell".
   The response says so in `blindSpot` and the screen prints it. */

/* ⚠ DECLARED BEFORE THE ROUTE THAT READS IT. A const is not hoisted, and a route
   handler runs long after module load so it would have worked — which is exactly
   what made the same shape of bug survive for months in the front end, where
   statsFor() was defined four thousand lines below its first call and only worked
   because the network was slower than the parser. Not repeating it here. */
const HIST_BLIND_SPOT = 'This feed carries no expired, withdrawn or canceled records '
  + '— the five current and closed statuses account for every one of its 160,000 '
  + 'listings. So a listing that came off the market without selling leaves no trace '
  + 'here. A gap in this history does not mean the property was never listed.';

/* RESO gives the dates we need; everything below is arithmetic on them. */
function histDays(fromDate, toDate) {
  const a = Date.parse(fromDate || ''), b = toDate ? Date.parse(toDate) : Date.now();
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.round((b - a) / 86400000);
}

function histRecord(x) {
  const orig = Number(x.OriginalListPrice) || null;
  const ask = Number(x.ListPrice) || null;
  const sold = Number(x.ClosePrice) || null;
  const closed = String(x.StandardStatus || '') === 'Closed';
  return {
    key: x.ListingKey,
    status: x.StandardStatus || '',
    mlsStatus: x.MlsStatus || '',
    address: x.UnparsedAddress || '',
    city: x.City || '',
    subType: x.PropertySubType || '',
    beds: x.BedroomsTotal || null,
    baths: x.BathroomsTotalInteger || null,
    sqft: Number(x.LivingArea) || null,
    acres: Number(x.LotSizeAcres) || null,
    yearBuilt: x.YearBuilt || null,
    onMarketDate: x.OnMarketDate || '',
    closeDate: x.CloseDate || '',
    originalListPrice: orig,
    listPrice: ask,
    closePrice: sold,
    office: x.ListOfficeName || '',
    agent: x.ListAgentFullName || '',
    /* How long it took. For something still on the market, how long so far. */
    daysOnMarket: histDays(x.OnMarketDate, closed ? x.CloseDate : null),
    stillOn: !closed && ['Active', 'Active Under Contract', 'Pending', 'Coming Soon']
      .includes(String(x.StandardStatus || '')),
    /* What came off the asking price before it sold, and what it sold for against
       the FIRST price asked — not the last one, which is the number that flatters. */
    cutFromOriginal: (orig && ask && orig > ask) ? orig - ask : null,
    soldVsOriginal: (sold && orig) ? Math.round(sold / orig * 1000) / 10 : null,
    pricePerFoot: (sold && Number(x.LivingArea)) ? Math.round(sold / Number(x.LivingArea)) : null,
  };
}

app.get('/api/property-history', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const q = String(req.query.q || '').trim();
  if (q.length < 4) return res.status(400).json({ error: 'Give me a bit more of the address.' });
  const esc = q.replace(/'/g, "''").slice(0, 80);

  const { attempts, lead } = addressAttempts(esc);
  const tried = [];
  let rows = [], used = null;

  try {
    /* Same ladder, same order, but top is 100 and NOTHING is deduped — several
       records for one property is the entire point. */
    const deadline = Date.now() + 14000;
    for (const a of attempts) {
      if (Date.now() > deadline) { tried.push('(stopped on time)'); break; }
      tried.push(a.how);
      const got = await mlsQuery({
        filter: a.filter, top: 100, skip: 0, count: false, county: false,
        orderby: 'ModificationTimestamp desc', select: CLOSED_SELECT,
        /* ⚠ EVERY record, not one per property. The default dedupe key is the
           address with the unit stripped, so a house sold in 2014, sold again in
           2021 and listed today collapses to a single row — and the sequence is
           the entire reason this route exists. */
        dedupe: false,
      });
      const answered = got.sources && got.sources.some(x => x.ok);
      if (answered && (got.value || []).length) { rows = got.value; used = a; break; }
      if (answered) used = a;
    }
  } catch (e) {
    console.error('[property-history] FAILED:', e.message);
    return res.status(500).json({ error: e.message });
  }

  if (!rows.length) {
    return res.json({ ok: true, query: q, properties: [], tried,
                      sentFilter: used && used.filter,
                      blindSpot: HIST_BLIND_SPOT });
  }

  /* Group by normalised address, so "1601 Chateau Dr." and "1601 Chateau Drive"
     are one property, and unit 1104 stays separate from unit 2201. */
  const groups = new Map();
  for (const x of rows) {
    const k = addrKey(x.UnparsedAddress, x.City);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }

  const properties = [...groups.entries()].map(([key, recs]) => {
    const list = recs.map(histRecord);
    /* Newest first. Closed records sort by close date, live ones by on-market. */
    const when = r => r.closeDate || r.onMarketDate || '';
    list.sort((a, b) => String(when(b)).localeCompare(String(when(a))));

    const sales = list.filter(r => r.status === 'Closed' && r.closePrice && r.closeDate)
      .sort((a, b) => String(a.closeDate).localeCompare(String(b.closeDate)));

    /* ⚠ THE NUMBER WORTH HAVING. Two sales of the SAME house are real
       appreciation for that property — not a neighbourhood average, not an index.
       Annualised as well as total, because "60% since 2017" and "8% a year" land
       very differently in a listing appointment. */
    const appreciation = [];
    for (let i = 1; i < sales.length; i++) {
      const from = sales[i - 1], to = sales[i];
      const years = histDays(from.closeDate, to.closeDate) / 365.25;
      if (!(years > 0.08)) continue;               /* same-year flips are not a trend */
      const pct = (to.closePrice / from.closePrice - 1) * 100;
      appreciation.push({
        fromDate: from.closeDate, fromPrice: from.closePrice,
        toDate: to.closeDate, toPrice: to.closePrice,
        gain: to.closePrice - from.closePrice,
        pct: Math.round(pct * 10) / 10,
        years: Math.round(years * 10) / 10,
        annualPct: Math.round((Math.pow(to.closePrice / from.closePrice, 1 / years) - 1) * 1000) / 10,
      });
    }

    const live = list.find(r => r.stillOn) || null;
    const newest = list[0] || null;
    return {
      addressKey: key,
      address: (newest && newest.address) || '',
      city: (newest && newest.city) || '',
      currentStatus: live ? live.status : (newest ? newest.status : ''),
      onMarketNow: !!live,
      timesInFeed: list.length,
      salesCount: sales.length,
      lastSale: sales.length ? sales[sales.length - 1] : null,
      appreciation,
      records: list,
    };
  }).sort((a, b) => b.timesInFeed - a.timesInFeed);

  console.log(`[property-history] ${sess.name || sess.agentId}: "${q}" -> `
    + `${properties.length} propert${properties.length === 1 ? 'y' : 'ies'}, `
    + `${rows.length} records, via ${used ? used.how : 'nothing'}`);

  res.json({ ok: true, query: q, properties, tried,
             matchedBy: used && used.how, sentFilter: used && used.filter,
             blindSpot: HIST_BLIND_SPOT });
});

app.get('/api/property-lookup', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const q = String(req.query.q || '').trim();
  if (q.length < 4) return res.status(400).json({ error: 'Give me a bit more of the address.' });
  const esc = q.replace(/'/g, "''").slice(0, 80);

  /* ⚠ ONE contains() ON UnparsedAddress IS NOT ENOUGH, and that is why this
     found nothing even for the agent's own listings:
       - contains() is CASE SENSITIVE on this feed. "412 sandpiper ln" misses
         "412 Sandpiper Ln".
       - Street types never agree. "Ln" does not match a record stored as "Lane",
         "Dr" misses "Drive", "Hwy" misses "Highway".
       - Pasting the whole thing, "412 Sandpiper Ln, Gulf Shores AL 36542",
         matches nothing because the stored string is punctuated differently.
       - And a substring scan over 159,000 records is slow enough to hit the
         timeout, which looks identical to "no matches".

     So it tries progressively looser shapes and stops at the first that hits.
     The street NUMBER plus the first word of the name is the sweet spot: both
     are distinctive, neither is abbreviated. */
  /* ⚠ An MLS number typed into the address box should just work. The agent
     found that path on their own and it is the reliable one, so do not make
     them use a different field for it. */
  if (/^[A-Za-z0-9]{5,40}$/.test(q) && !/\s/.test(q)) {
    try {
      const one = await mlsFindByKey(q);
      if (one) {
        return res.json({ ok: true, query: q, matchedBy: 'MLS number', tried: ['mls number'],
          matches: [{
            key: one.ListingKey, address: one.UnparsedAddress || '', city: one.City || '',
            county: one.CountyOrParish || '', status: one.StandardStatus || '',
            beds: one.BedroomsTotal || null, baths: one.BathroomsTotalInteger || null,
            sqft: one.LivingArea || null, acres: one.LotSizeAcres || null,
            yearBuilt: one.YearBuilt || null, ptype: one.PropertyType || '',
            subType: one.PropertySubType || '',
            lat: Number(one.Latitude) || null, lng: Number(one.Longitude) || null,
            lastClosePrice: Number(one.ClosePrice) || null, lastCloseDate: one.CloseDate || '',
            listPrice: Number(one.ListPrice) || null,
            originalListPrice: Number(one.OriginalListPrice) || null,
            onMarketDate: one.OnMarketDate || '',
            credit: listingCredit(one),
          }] });
      }
    } catch (e) { /* fall through to the address search */ }
  }

  const { attempts, lead } = addressAttempts(esc);

  try {
    let r = null, used = null, tried = [];
    /* ⚠ Budget. Case variants multiply the attempts, and the loose ones are
       substring scans over 159,000 records. Better to stop and say "not found"
       than to sit there until the proxy returns a 502, which is the failure
       mode that has already cost this project an evening. */
    const deadline = Date.now() + 14000;
    for (const a of attempts) {
      if (Date.now() > deadline) { tried.push('(stopped on time)'); break; }
      tried.push(a.how);
      const got = await mlsQuery({
        filter: a.filter, top: 25, skip: 0, count: false, county: false,
        orderby: 'ModificationTimestamp desc', select: CLOSED_SELECT,
      });
      const ok = got.sources && got.sources.some(x => x.ok);
      if (ok && (got.value || []).length) { r = got; used = a; break; }
      if (ok) { r = got; used = a; }          // answered, found nothing — keep trying looser
    }
    if (!r) {
      return res.status(502).json({ error: 'The MLS did not answer that lookup.', tried });
    }
    if (r.sources && r.sources.length && !r.sources.some(x => x.ok)) {
      const first = r.sources.find(x => !x.ok) || {};
      return res.status(502).json({ error: 'The MLS refused that lookup.',
                                    feedDetail: first.detail, sentFilter: used && used.filter });
    }
    /* One row per property, keeping the most recent record for each — a house
       that sold three times should appear once, with what is known now. */
    const seen = new Set();
    const hits = [];
    for (const x of (r.value || [])) {
      const k = mlsDedupeKey(x) || x.ListingKey;
      if (seen.has(k)) continue;
      seen.add(k);
      hits.push({
        key: x.ListingKey,
        address: x.UnparsedAddress || '',
        city: x.City || '',
        county: x.CountyOrParish || '',
        status: x.StandardStatus || '',
        /* ⚠ The subject's OWN listing data. A seller's home is usually not on
           the market, but when it IS the CMA has to show it: comparing a live
           listing against sold comps needs the asking price, how long it has sat
           and its price per foot in the same table, or the comparison is missing
           its own left-hand column. Facts from the feed — nothing derived. */
        originalListPrice: Number(x.OriginalListPrice) || null,
        onMarketDate: x.OnMarketDate || '',
        credit: listingCredit(x),
        beds: x.BedroomsTotal || null,
        baths: x.BathroomsTotalInteger || null,
        sqft: x.LivingArea || null,
        acres: x.LotSizeAcres || null,
        yearBuilt: x.YearBuilt || null,
        ptype: x.PropertyType || '',
        subType: x.PropertySubType || '',
        lat: Number(x.Latitude) || null,
        lng: Number(x.Longitude) || null,
        lastClosePrice: Number(x.ClosePrice) || null,
        lastCloseDate: x.CloseDate || '',
        listPrice: Number(x.ListPrice) || null,
      });
      if (hits.length >= 12) break;
    }
    /* Report HOW it was found and what was sent. When a lookup comes back empty
       the agent needs to see the filter, not a shrug. */
    res.json({ ok: true, query: q, matches: hits,
               matchedBy: used && used.how, sentFilter: used && used.filter, tried });
  } catch (e) {
    console.error('[property-lookup] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/comps', async (req, res) => {
  /* ⚠ Never cached. Before this route existed, requests to it fell through to
     the SPA catch-all and came back as index.html — and with no cache header,
     that HTML stuck. The server was then upgraded, the route started working,
     and the browser carried on being served the stale HTML, which the front end
     correctly but misleadingly reported as "your server is too old". */
  res.set('Cache-Control', 'no-store, must-revalidate');
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  const q = req.query || {};
  const esc = v => String(v).replace(/'/g, "''");
  const num = v => { const n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10); return isNaN(n) ? null : n; };

  let city   = String(q.city || '').trim();
  let ptype  = String(q.ptype || '').trim();
  let subType = String(q.subType || '').trim();
  let subject = null;

  /* ⚠ RANGES, not a single value with a tolerance baked in. The first version
     took one bed count and one square footage and silently widened them by ±1
     and ±25%, which is fine as a default and useless when an agent wants to say
     "1,800 to 2,400, three beds or more". Every one of these is optional and a
     blank simply does not constrain. */
  const rng = (a, b) => ({ min: num(q[a]), max: num(q[b]) });
  let bedsR  = rng('bedsMin', 'bedsMax');
  let bathsR = rng('bathsMin', 'bathsMax');
  let sqftR  = rng('sqftMin', 'sqftMax');
  let acresR = { min: parseFloat(q.acresMin) || null, max: parseFloat(q.acresMax) || null };
  let yearR  = rng('yearMin', 'yearMax');
  let priceR = rng('priceMin', 'priceMax');

  /* Seed the criteria straight off a listing, so an agent working a specific
     property does not retype what the feed already knows. */
  if (q.subject) {
    try {
      const s = await mlsFindByKey(String(q.subject).slice(0, 128));
      if (s) {
        subject = {
          key: s.ListingKey, address: s.UnparsedAddress || '', city: s.City || '',
          beds: s.BedroomsTotal || null, baths: s.BathroomsTotalInteger || null,
          sqft: s.LivingArea || null, ptype: s.PropertyType || '',
          subType: s.PropertySubType || '', acres: s.LotSizeAcres || null,
          yearBuilt: s.YearBuilt || null, listPrice: s.ListPrice || null,
          lat: Number(s.Latitude) || null, lng: Number(s.Longitude) || null,
        };
        /* Seeded ranges the agent can then edit — ±1 bed and ±25% on size is a
           sane starting point, not a rule. Only fills what was left blank. */
        if (!city)  city  = subject.city;
        if (!ptype) ptype = subject.ptype;
        if (!subType && subject.subType) subType = subject.subType;
        if (bedsR.min == null && bedsR.max == null && subject.beds) {
          bedsR = { min: Math.max(0, subject.beds - 1), max: subject.beds + 1 };
        }
        if (sqftR.min == null && sqftR.max == null && subject.sqft) {
          sqftR = { min: Math.round(subject.sqft * 0.75), max: Math.round(subject.sqft * 1.25) };
        }
      }
    } catch (e) { console.error('[comps] subject lookup:', e.message); }
  }

  const months   = Math.min(Math.max(num(q.months) || 12, 1), 60);   // matches the form's 1-60
  /* ⚠ Comps near the SUBJECT, not merely in the same town. A town is a blunt
     instrument — Gulf Shores runs from the beach to the back roads and a sale
     four miles inland is not a comparable for a Gulf-front condo. When the
     subject's coordinates are known, a radius does the work the town used to. */
  const subLat = parseFloat(q.lat) || null;
  const subLng = parseFloat(q.lng) || null;
  const radius = Math.min(Math.max(parseFloat(q.radius) || 0, 0), 25);   // miles, 0 = off

  /* A town is only required when there are no coordinates to search around. */
  if (!city && !(subLat && subLng && radius)) {
    return res.status(400).json({
      error: 'Tell me which property, or at least which town.' });
  }


  const limit    = Math.min(num(q.limit) || 50, 200);
  /* Include rows where the field is blank rather than dropping them. The feed
     leaves LivingArea empty on well over half of everything, so a strict size
     filter would quietly bin most of the market. RPR offers the same choice. */
  const keepBlanks = String(q.keepBlanks || '1') !== '0';
  const cutoff   = new Date(Date.now() - months * 30.44 * 86400000).toISOString().slice(0, 10);

  /* ⚠ `eq`, NOT `contains`. A substring scan over 153,558 closed records took
     long enough that GoDaddy's proxy gave up and returned a 502 before the app
     ever answered. The town comes from a dropdown, so it is already exact and
     an indexed equality match is the right tool. `contains` stays as a fallback
     for a town typed by hand that does not match exactly. */
  /* ⚠ Defaults to closed alone, so every existing caller and saved CMA behaves
     exactly as before. Active and pending are opt-in. */
  const STATUS_WORDS = { closed: 'Closed', pending: 'Pending', active: 'Active' };
  const wantStatuses = [...new Set(String(q.statuses || 'closed').toLowerCase()
    .split(',').map(x => x.trim()).filter(x => STATUS_WORDS[x]))];
  if (!wantStatuses.length) wantStatuses.push('closed');
  const wantClosed = wantStatuses.includes('closed');
  const liveWanted = wantStatuses.filter(x => x !== 'closed').map(x => STATUS_WORDS[x]);

  const exactCity = cmpTownIsExact(city);
  const parts = [];
  /* ⚠ A bounding box, not a geo function. OData spatial operators are not
     dependable across feeds and this one has already refused a filter it should
     have taken; a numeric range on two columns is plain arithmetic that any
     implementation handles. The box is deliberately generous and the true
     circular distance is applied in JS afterwards. */
  if (subLat && subLng && radius) {
    const dLat = radius / 69;
    const dLng = radius / (69 * Math.max(0.2, Math.cos(subLat * Math.PI / 180)));
    parts.push(`Latitude ge ${(subLat - dLat).toFixed(6)}`,
               `Latitude le ${(subLat + dLat).toFixed(6)}`,
               `Longitude ge ${(subLng - dLng).toFixed(6)}`,
               `Longitude le ${(subLng + dLng).toFixed(6)}`);
  } else {
    parts.push(exactCity ? `City eq '${esc(city)}'` : `contains(City,'${esc(city)}')`);
  }
  if (ptype)   parts.push(`PropertyType eq '${esc(ptype)}'`);
  if (subType) parts.push(`PropertySubType eq '${esc(subType)}'`);

  try {
    /* Over-fetch, then narrow in JS: beds and square footage are range matches
       that OData handles clumsily, and the set per town is small enough. */
    /* ⚠ Three pages, not one. Numeric ranges are applied in JS below rather than
       in the query — this feed already refused one filter it should have taken,
       and a rejected clause costs more than fetching a few hundred extra rows.
       That only works if the pool is big enough to filter, hence 600. */
    /* ⚠ county:false because the town already pins it, and count:false because
       an exact @odata.count over the closed set is itself expensive and nothing
       on this screen needs it — the comps are counted from the rows. */
    /* ⚠ Two queries, not one filter with an `or`. Mixing a CloseDate bound into
       a clause that also matches active listings excludes every active listing,
       because an active listing has no CloseDate — and the result reads as "no
       actives nearby" rather than "you asked a question that cannot be true". */
    let attempt = wantClosed
      ? await closedQuery([`StandardStatus eq 'Closed'`, ...parts], cutoff,
                          { top: 150, skip: 0, count: false, county: false })
      : await liveQuery(parts, liveWanted, { top: 150, skip: 0 });
    const r = attempt.r;
    let pool = (r.value || []).slice();
    /* ⚠ Time budget. The extra pages are a nicety — a bigger set to filter — and
       not worth a 502. If the feed is slow, stop with what we have and say so
       rather than letting the proxy kill the whole request. */
    const deadline = Date.now() + 10000;
    if (wantClosed && pool.length >= 150) {
      for (const skip of [150, 300]) {
        if (Date.now() > deadline) break;
        const more = await closedQuery([`StandardStatus eq 'Closed'`, ...parts], cutoff,
                                       { top: 150, skip, count: false, county: false });
        const got = (more.r && more.r.value) ? more.r.value : [];
        if (!got.length) break;
        pool = pool.concat(got);
        if (got.length < 150) break;
      }
    }

    /* The live listings, when asked for, on top of whatever came back above. */
    let liveAttempt = null;
    if (wantClosed && liveWanted.length && Date.now() < deadline) {
      liveAttempt = await liveQuery(parts, liveWanted, { top: 150, skip: 0 });
      const got = (liveAttempt.r && liveAttempt.r.value) ? liveAttempt.r.value : [];
      pool = pool.concat(got);
    }
    /* ⚠ A FEED ERROR IS NOT "NO MATCHES". The first version of this returned an
       empty comps array either way, so a rejected filter arrived in the CRM as
       "No closed sales matched that" — which sent us looking at the search
       criteria when the feed had actually refused the query. The feed's own
       words come back now, and the panel shows them. */
    if (r.sources && r.sources.length && !r.sources.some(x => x.ok)) {
      const first = r.sources.find(x => !x.ok) || {};
      console.error(`[comps] every feed failed: ${first.status} ${first.detail || ''}`);
      return res.status(502).json({
        error: 'The MLS refused that query.',
        feedStatus: first.status,
        feedDetail: first.detail,
        sentFilter: attempt.filter,
        queryMode: attempt.mode,
        sources: r.sources,
      });
    }

    /* ⚠ The price a row is judged on depends on what the row IS. A closed sale
       is its ClosePrice; a listing that has not closed has only an asking price.
       Everything downstream — the price filter, the sort, the report — uses this
       one function so the two can never be confused for each other. */
    const isClosed = x => String(x.StandardStatus || '') === 'Closed' && Number(x.ClosePrice) > 0;
    const rowPrice = x => isClosed(x) ? Number(x.ClosePrice) : (Number(x.ListPrice) || 0);

    let rows = pool.filter(x => rowPrice(x) > 0);
    /* When the feed would not take the date bound, apply it here instead — to
       the closed rows only, since a live listing has no close date to bound. */
    if (attempt.jsDate) {
      rows = rows.filter(x => !isClosed(x)
        || (x.CloseDate && String(x.CloseDate).slice(0, 10) >= cutoff));
    }
    /* Sold first, newest first; then what is still on the market. */
    rows.sort((a, b) => {
      const ac = isClosed(a), bc = isClosed(b);
      if (ac !== bc) return ac ? -1 : 1;
      if (ac) return String(b.CloseDate || '').localeCompare(String(a.CloseDate || ''));
      return String(b.ModificationTimestamp || '').localeCompare(String(a.ModificationTimestamp || ''));
    });
    /* De-dupe across pages. */
    const seenK = new Set();
    rows = rows.filter(x => {
      const k = x.ListingKey || x.ListingId;
      if (!k) return true;
      if (seenK.has(k)) return false;
      seenK.add(k); return true;
    });

    /* One range test, used for every numeric field. A blank value passes when
       keepBlanks is on — see the note above about LivingArea coverage. */
    const inRange = (v, r) => {
      if (r.min == null && r.max == null) return true;
      const n = Number(v);
      if (!n && n !== 0) return keepBlanks;
      if (r.min != null && n < r.min) return false;
      if (r.max != null && n > r.max) return false;
      return true;
    };
    /* Circular distance, applied after the box. A box corner is 1.41x the radius
       away, so without this a "one mile" search quietly returns sales 1.4 miles
       out in the diagonals. */
    const milesBetween = (aLat, aLng, bLat, bLng) => {
      const R = 3958.8, toR = d => d * Math.PI / 180;
      const dLa = toR(bLat - aLat), dLo = toR(bLng - aLng);
      const h = Math.sin(dLa / 2) ** 2
              + Math.cos(toR(aLat)) * Math.cos(toR(bLat)) * Math.sin(dLo / 2) ** 2;
      return R * 2 * Math.asin(Math.sqrt(h));
    };
    if (subLat && subLng) {
      rows.forEach(x => {
        x._miles = (x.Latitude && x.Longitude)
          ? milesBetween(subLat, subLng, Number(x.Latitude), Number(x.Longitude)) : null;
      });
      if (radius) rows = rows.filter(x => x._miles == null || x._miles <= radius);
      rows.sort((a, b) => (a._miles == null ? 9e9 : a._miles) - (b._miles == null ? 9e9 : b._miles));
    }

    const near = rows.filter(x =>
         inRange(x.BedroomsTotal, bedsR)
      && inRange(x.BathroomsTotalInteger, bathsR)
      && inRange(x.LivingArea, sqftR)
      && inRange(x.LotSizeAcres, acresR)
      && inRange(x.YearBuilt, yearR)
      && inRange(rowPrice(x), priceR));

    /* ⚠ If narrowing leaves almost nothing, say so and fall back to the wider
       set rather than returning three comps as though they were the answer.
       An agent needs to know which of the two they are looking at. */
    const tight = near.length >= 3;
    const use = (tight ? near : rows).slice(0, limit);

    const comps = use.map(x => ({
      key: x.ListingKey,
      address: x.UnparsedAddress || '',
      addressWithheld: !!x._addressWithheld,
      city: x.City || '',
      /* ⚠ `status` is 'Closed' | 'Pending' | 'Active'. `price` is what the row is
         worth as evidence and `sold` says whether that price is a fact or an
         asking price. The front end must label every non-closed row — a card
         that shows $540,000 without saying "asking" is a lie by omission. */
      status: x.StandardStatus || '',
      sold: isClosed(x),
      price: rowPrice(x) || null,
      closePrice: isClosed(x) ? (Number(x.ClosePrice) || null) : null,
      listPrice: Number(x.ListPrice) || null,
      originalListPrice: Number(x.OriginalListPrice) || null,
      closeDate: x.CloseDate || '',
      beds: x.BedroomsTotal || null,
      baths: x.BathroomsTotalInteger || null,
      sqft: x.LivingArea || null,
      yearBuilt: x.YearBuilt || null,
      acres: x.LotSizeAcres || null,
      lat: Number(x.Latitude) || null,
      lng: Number(x.Longitude) || null,
      miles: (x._miles == null ? null : Math.round(x._miles * 100) / 100),
      ptype: x.PropertyType || '',
      subType: x.PropertySubType || '',
      dom: compDom(x),
      onMarketDate: x.OnMarketDate || '',
      pricePerSqft: (rowPrice(x) > 0 && Number(x.LivingArea) > 250)
        ? Math.round(rowPrice(x) / Number(x.LivingArea)) : null,
      /* Sale-to-list is meaningless on a listing that has not sold. Null, not 100. */
      saleToList: (isClosed(x) && Number(x.ListPrice) > 0)
        ? Math.round(Number(x.ClosePrice) / Number(x.ListPrice) * 1000) / 10 : null,
      /* How long a live listing has been sitting — the active equivalent of DOM. */
      daysOnMarket: (!isClosed(x) && x.OnMarketDate)
        ? Math.max(0, Math.round((Date.now() - new Date(x.OnMarketDate)) / 86400000)) : null,
      credit: listingCredit(x),
    }));

    res.json({
      ok: true,
      subject,
      criteria: { city, ptype, subType, months, limit, keepBlanks,
                  lat: subLat, lng: subLng, radius,
                  beds: bedsR, baths: bathsR, sqft: sqftR,
                  acres: acresR, yearBuilt: yearR, price: priceR },
      narrowed: tight,
      matchedInTown: rows.length,
      matchedNarrow: near.length,
      /* Echoed so a zero-result answer can be read rather than guessed at: the
         exact filter that went to the MLS, and what each feed said back. */
      sentFilter: attempt.filter,
      liveFilter: liveAttempt ? liveAttempt.filter : null,
      /* Which query shape this feed accepted: date+sort, sort-only, or plain. */
      queryMode: attempt.mode,
      sources: r.sources,
      comps,
      statuses: wantStatuses,
      counts: {
        closed:  use.filter(x => isClosed(x)).length,
        pending: use.filter(x => String(x.StandardStatus) === 'Pending').length,
        active:  use.filter(x => String(x.StandardStatus) === 'Active').length,
      },
      /* ⚠ CLOSED ROWS ONLY. See the note on liveQuery. */
      summary: soldStats(use.filter(x => isClosed(x))),
      liveSummary: liveStats(use.filter(x => !isClosed(x))),
      source: mlsAttribution(),
      disclaimer: mlsIdxDisclaimer(),
    });
  } catch (e) {
    console.error('[comps] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ==================== SAVED CMAs (server 199) ====================
   A CMA an agent builds has real work in it — chosen comps, their adjustments
   and the reasoning. Losing that on a page refresh makes the tool unusable for
   anything but a one-sitting job.

   ⚠ Stored under `cmar:` — NOT `cma:`, which already holds uploaded CMA PDFs
   attached to leads. Two different features, two different key prefixes, and
   mixing them would have the PDF list trying to render report JSON.

   ⚠ Scoped to the agent who made it. The broker sees everyone's; an agent sees
   only their own, the same rule the rest of the CRM uses. */
const CMAR_MAX_BYTES = 900 * 1024;      // a report with a photo, not a photo album

app.post('/api/cma-report', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');
  const b = req.body || {};
  const body = JSON.stringify(b.report || {});
  if (body.length > CMAR_MAX_BYTES) {
    return res.status(413).json({ error: 'That report is too large to save — try a smaller subject photo.' });
  }
  const id = String(b.id || '').trim()
    || 'cmar_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');

  /* ⚠ Re-saving someone else's report must not be possible by passing its id. */
  if (b.id) {
    const existing = await getSetting('cmar:' + id);
    if (existing && existing.agentId !== sess.agentId && !isStaff(sess)) {
      return res.status(403).json({ error: 'That report belongs to another agent.' });
    }
  }
  const rec = {
    id,
    agentId: sess.agentId,
    agentName: sess.name || '',
    address: String(b.address || '').slice(0, 160) || 'Untitled CMA',
    city: String(b.city || '').slice(0, 80),
    price: Number(b.price) || null,
    compCount: Array.isArray(b.report && b.report.rows) ? b.report.rows.length : 0,
    report: b.report || {},
    createdAt: (b.createdAt || new Date().toISOString()),
    updatedAt: new Date().toISOString(),
  };
  await setSetting('cmar:' + id, rec);
  console.log(`[cma] ${sess.name || sess.agentId} saved "${rec.address}" (${rec.compCount} comps)`);
  res.json({ ok: true, id, savedAt: rec.updatedAt });
});

app.get('/api/cma-report', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');
  try {
    /* Same shape the uploaded-CMA list uses — ilike on the key prefix. */
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'cmar:%');
    const mine = (data || [])
      .map(x => x && x.value)
      .filter(Boolean)
      .filter(r => isStaff(sess) ? true : r.agentId === sess.agentId)
      /* The list view never carries the report body — it is the heavy part and
         nothing on a list of names needs it. */
      .map(r => ({ id: r.id, address: r.address, city: r.city, price: r.price,
                   compCount: r.compCount, agentName: r.agentName,
                   createdAt: r.createdAt, updatedAt: r.updatedAt }))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    res.json({ ok: true, reports: mine });
  } catch (e) {
    console.error('[cma] list failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/cma-report/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');
  const rec = await getSetting('cmar:' + String(req.params.id || '').slice(0, 80));
  if (!rec) return res.status(404).json({ error: 'No such report.' });
  if (rec.agentId !== sess.agentId && !isStaff(sess)) {
    return res.status(403).json({ error: 'That report belongs to another agent.' });
  }
  res.json({ ok: true, report: rec });
});

app.delete('/api/cma-report/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'cmar:' + String(req.params.id || '').slice(0, 80);
  const rec = await getSetting(key);
  if (!rec) return res.json({ ok: true });
  if (rec.agentId !== sess.agentId && !isStaff(sess)) {
    return res.status(403).json({ error: 'That report belongs to another agent.' });
  }
  await delSetting(key);
  res.json({ ok: true });
});

/* ==================== STATIC MAP TILES (server v204) ====================
   ⚠ Why the server fetches these rather than the browser:

   1. It prints. A cross-origin <img> that has not finished loading when the
      print dialog opens prints as a blank box. Tiles returned as data URIs are
      part of the document before it is ever rendered.
   2. It saves. A CMA stored in the KV table keeps its map; a remote URL in a
      saved report is a map that may be gone next year.
   3. One referrer, one user agent, one cache. OpenStreetMap's tile policy asks
      for an identifying user agent and no bulk scraping, which is a promise a
      server can keep and a browser cannot.

   Attribution ("© OpenStreetMap contributors") is rendered on the map itself by
   the client. It is required. Do not remove it. */

const TILE_SIZE = 256;
const tileCache = new Map();            // "z/x/y" -> { at, data }
const TILE_TTL  = 7 * 24 * 60 * 60 * 1000;
const TILE_CACHE_MAX = 600;
const TILE_UA = process.env.MAP_TILE_UA ||
  'AvaniCoRealEstate-CMA/1.0 (+https://bamacoast.com; broker@bamacoast.com)';

/* ⚠ TWO LAYERS, AND WHY THESE TWO.

   street — OpenStreetMap. Free, no key, and its policy is satisfiable by a
   server: one user agent, a cache, no bulk scraping.

   aerial — USGS Imagery, from the United States Geological Survey's own
   National Map service. Chosen over the commercial aerial basemaps because it
   is a federal product in the PUBLIC DOMAIN: no key, no licence to breach, no
   per-tile bill, and nobody can switch it off or start charging. It covers the
   United States only, which is all this site serves.

   An agent needs the aerial to read a lot — how deep the yard is, where the
   water sits, what is behind the house. A street map cannot show that.

   ⚠ Attribution is per layer and is rendered on the map by the client. It is
   required by both providers. Do not drop it. */
const TILE_LAYERS = {
  street: {
    url: (z, x, y) => `${process.env.MAP_TILE_HOST || 'https://tile.openstreetmap.org'}/${z}/${x}/${y}.png`,
    attribution: '\u00a9 OpenStreetMap contributors',
    maxZoom: 18,
  },
  aerial: {
    /* Note the y/x order — ArcGIS REST is {z}/{row}/{col}, not {z}/{x}/{y}. */
    url: (z, x, y) => `${process.env.MAP_AERIAL_HOST
      || 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile'}/${z}/${y}/${x}`,
    attribution: 'Imagery: USGS National Map',
    maxZoom: 19,
  },
};
const TILE_HOST = process.env.MAP_TILE_HOST || 'https://tile.openstreetmap.org';

function lngToTileX(lng, z){ return (lng + 180) / 360 * Math.pow(2, z); }
function latToTileY(lat, z){
  const r = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z);
}

async function fetchTile(z, x, y, layerName){
  const layer = TILE_LAYERS[layerName] || TILE_LAYERS.street;
  const key = layerName + '/' + z + '/' + x + '/' + y;
  const hit = tileCache.get(key);
  if (hit && Date.now() - hit.at < TILE_TTL) return hit.data;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(layer.url(z, x, y), {
      signal: ctrl.signal,
      headers: { 'User-Agent': TILE_UA, 'Accept': 'image/png,image/*' },
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length) return null;
    /* The aerial service answers with JPEG. Using the response's own type keeps
       both layers working without a second code path. */
    const mime = (r.headers.get('content-type') || '').split(';')[0].trim();
    const data = 'data:' + (mime.startsWith('image/') ? mime : 'image/png')
               + ';base64,' + buf.toString('base64');
    if (tileCache.size >= TILE_CACHE_MAX) {
      /* Oldest first. A Map iterates in insertion order, so this is enough. */
      const first = tileCache.keys().next().value;
      if (first) tileCache.delete(first);
    }
    tileCache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* GET /api/map-tiles?bbox=minLat,minLng,maxLat,maxLng&w=760&h=440
   Returns the tiles that cover that box plus the pixel origin the client needs
   to place its own pins. The client does the projecting; this only moves PNGs. */
app.get('/api/map-tiles', async (req, res) => {
  const layerName = TILE_LAYERS[String(req.query.layer || 'street')]
    ? String(req.query.layer || 'street') : 'street';
  const layer = TILE_LAYERS[layerName];

  const W = Math.min(1400, Math.max(320, Number(req.query.w) || 760));
  const H = Math.min(1000, Math.max(220, Number(req.query.h) || 440));

  const askedLat = Number(req.query.centreLat);
  const askedLng = Number(req.query.centreLng);
  const askedZoom = Number(req.query.zoom);
  const explicit = isFinite(askedLat) && isFinite(askedLng) && isFinite(askedZoom);

  let zoom, cx, cy;

  if (explicit) {
    /* ⚠ The zoom ceiling is per layer. The aerial carries one level more
       detail than the street map, and asking either for a level it does not
       have returns blank tiles rather than an error — which on screen looks
       exactly like a broken map. */
    zoom = Math.min(layer.maxZoom, Math.max(9, Math.round(askedZoom)));
    cx = lngToTileX(Math.min(180, Math.max(-180, askedLng)), zoom);
    cy = latToTileY(Math.min(85, Math.max(-85, askedLat)), zoom);
  } else {
    const bb = String(req.query.bbox || '').split(',').map(Number);
    if (bb.length !== 4 || bb.some(v => !isFinite(v))) {
      return res.status(400).json({
        error: 'Give bbox=minLat,minLng,maxLat,maxLng, or centreLat, centreLng and zoom.' });
    }
    let [minLat, minLng, maxLat, maxLng] = bb;
    if (minLat > maxLat) [minLat, maxLat] = [maxLat, minLat];
    if (minLng > maxLng) [minLng, maxLng] = [maxLng, minLng];

    /* The largest zoom whose span still fits the requested pixel box. */
    zoom = 9;
    for (let z = layer.maxZoom; z >= 9; z--) {
      const w = Math.abs(lngToTileX(maxLng, z) - lngToTileX(minLng, z)) * TILE_SIZE;
      const h = Math.abs(latToTileY(minLat, z) - latToTileY(maxLat, z)) * TILE_SIZE;
      if (w <= W && h <= H) { zoom = z; break; }
    }
    cx = (lngToTileX(minLng, zoom) + lngToTileX(maxLng, zoom)) / 2;
    cy = (latToTileY(minLat, zoom) + latToTileY(maxLat, zoom)) / 2;
  }

  const n = Math.pow(2, zoom);

  /* World-pixel coordinate of the top-left corner of the viewport. */
  const originX = cx * TILE_SIZE - W / 2;
  const originY = cy * TILE_SIZE - H / 2;

  const x0 = Math.floor(originX / TILE_SIZE), x1 = Math.floor((originX + W) / TILE_SIZE);
  const y0 = Math.floor(originY / TILE_SIZE), y1 = Math.floor((originY + H) / TILE_SIZE);

  const wanted = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (ty < 0 || ty >= n) continue;
      wanted.push({ x: ((tx % n) + n) % n, y: ty, left: tx * TILE_SIZE - originX, top: ty * TILE_SIZE - originY });
    }
  }
  if (wanted.length > 42) {
    return res.status(400).json({ error: 'That area needs too many tiles.' });
  }

  const out = [];
  for (const t of wanted) {
    const data = await fetchTile(zoom, t.x, t.y, layerName);
    if (data) out.push({ left: Math.round(t.left), top: Math.round(t.top), data });
  }

  if (!out.length) return res.status(502).json({ error: 'The map service did not answer.' });

  /* The centre is echoed back so the client can zoom around the same point
     rather than recomputing it and drifting a little on every step. */
  const centre = {
    lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * (cy / n)))) * 180 / Math.PI,
    lng: cx / n * 360 - 180,
  };

  res.set('Cache-Control', 'public, max-age=86400');
  res.json({
    ok: true, zoom, layer: layerName, size: { w: W, h: H },
    origin: { x: originX, y: originY }, tileSize: TILE_SIZE,
    centre, minZoom: 9, maxZoom: layer.maxZoom,
    attribution: layer.attribution,
    tiles: out,
  });
});

/* Strip the closed-sales half of the market payload for anyone not signed in.
   Deliberately a REMOVE list rather than a keep list: a new active-inventory
   figure added to the payload later should appear on the public page by default,
   whereas a new sold figure must be named here to be exposed. The failure that
   matters is a sold number leaking, so the default has to be "public unless it is
   on this list" only for the things sold data cannot reach — hence every key
   below is sold-derived and nothing else is touched. */
const MARKET_SOLD_KEYS = ['sold', 'soldByCity', 'soldTotal', 'soldSampled', 'soldWindowMonths'];

function marketPublicView(payload, sess) {
  if (sess) return payload;
  const out = { ...payload };
  for (const k of MARKET_SOLD_KEYS) delete out[k];
  /* `basis` is prose, and it names the closed-sale count in so many words. */
  out.basis = 'Active listings only.';
  out.soldWithheld = true;     // so the page knows not to draw an empty sold panel
  return out;
}

app.get('/api/market-stats', async (req, res) => {
  /* ⚠ PUBLIC AGAIN, BUT SPLIT IN TWO (server v230).
     On 24 November this route was put entirely behind a sign-in on the belief
     that "every number it returns is computed from closed sales". That was simply
     wrong: marketRows() pulls ACTIVE_ONLY, so inventory count, median LIST price,
     price per square foot and new-this-week never touched a sale. Only the `sold`
     and `soldByCity` blocks do — median sale price, days on market, sale-to-list.

     Gating the whole response took the public market figures down for no reason
     and cost Jimmy his best seller-lead hook. So the payload is split: everyone
     sees the active-inventory half, and the closed-sales half needs a session,
     until BRMLS confirms public sold display in writing.

     ⚠ The filter is applied to the CACHED path as well. The cache holds the full
     payload including sold figures, so returning it unfiltered would leak exactly
     what this gate exists to hold back — and only after an agent had warmed it,
     which no test starting cold would ever catch. */
  const sess = await getSession(req);
  res.set('Cache-Control', sess ? 'no-store' : 'public, max-age=600');

  if (!mlsConfigured()) return res.status(503).json({ error: 'MLS not configured.' });

  if (marketCache.data && Date.now() - marketCache.at < 30 * 60 * 1000 && !req.query.fresh) {
    return res.json({ ...marketPublicView(marketCache.data, sess), cached: true });
  }

  try {
    /* ⚠ One pull, shared with the monthly market letter. Two functions computing
       "the market" from two separate fetches is how the letter says 47 homes and the
       website says 45 on the same morning. */
    const rows = await marketRows();

    const now = Date.now();
    const daysAgo = iso => iso ? (now - new Date(iso).getTime()) / 86400000 : 9999;
    const priced = rows.filter(r => Number(r.ListPrice) > 0);

    const statsFor = subset => {
      const prices = subset.map(r => Number(r.ListPrice)).filter(Boolean);
      const ppsf = subset
        .filter(r => Number(r.LivingArea) > 250 && Number(r.ListPrice) > 0)
        .map(r => Number(r.ListPrice) / Number(r.LivingArea));
      return {
        count: subset.length,
        median: median(prices),
        average: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : 0,
        low: prices.length ? Math.min(...prices) : 0,
        high: prices.length ? Math.max(...prices) : 0,
        pricePerSqft: ppsf.length ? Math.round(median(ppsf)) : 0,
        new7: subset.filter(r => daysAgo(r.OnMarketDate || r.ModificationTimestamp) <= 7).length,
        new30: subset.filter(r => daysAgo(r.OnMarketDate || r.ModificationTimestamp) <= 30).length,
      };
    };

    /* Every town with real inventory, biggest first — not a fixed list of ten. */
    const activeCities = marketCitiesFrom(priced);
    const cityList = activeCities.length ? activeCities : MARKET_CITIES_FALLBACK;
    const byCity = {};
    cityList.forEach(c => {
      const subset = priced.filter(r => String(r.City || '').toLowerCase() === c.toLowerCase());
      if (subset.length) byCity[c] = statsFor(subset);
    });

    const byType = {};
    ['Residential', 'Land', 'Commercial Sale'].forEach(t => {
      const subset = priced.filter(r => r.PropertyType === t);
      if (subset.length) byType[t] = { count: subset.length, median: median(subset.map(r => Number(r.ListPrice))) };
    });

    /* ⚠ Sold is fetched separately and must never take the page down with it.
       Active inventory is the headline; closed sales are an enrichment, so a
       failure here degrades to sold:null rather than a 500. */
    let sold = null, soldByCity = null;
    try {
      const sRows = await soldRows(12);
      sold = soldStats(sRows);
      soldByCity = {};
      /* Towns with enough CLOSED sales to mean something — a different set from
         the active one, because a town can have inventory and no recent sales. */
      marketCitiesFrom(sRows, 5).forEach(c => {
        const subset = sRows.filter(r => String(r.City || '').toLowerCase() === c.toLowerCase());
        if (subset.length >= 5) soldByCity[c] = soldStats(subset);
      });
    } catch (e) {
      console.error('[market-stats] sold pull failed:', e.message);
    }

    const payload = {
      ok: true,
      generatedAt: new Date().toISOString(),
      area: 'Baldwin County, Alabama',
      source: mlsAttribution(),
      /* The headline count is the feed's own total, not the size of the sample
         the medians were computed from. Both are reported so the difference is
         visible rather than implied. */
      basis: sold && sold.count
        ? `Active inventory plus ${(soldCache.total || sold.count).toLocaleString()} closed sales `
          + `from the last 12 months`
          + (soldCache.total && soldCache.total > sold.count
              ? `, with the figures below drawn from the ${sold.count.toLocaleString()} most recent.`
              : '.')
        : 'Active listings only.',
      soldTotal: soldCache.total || null,
      soldSampled: sold ? sold.count : 0,
      overall: statsFor(priced),
      byCity,
      byType,
      sold,
      soldByCity,
      soldWindowMonths: 12,
    };
    /* ⚠ Merge, do not replace — reassigning the whole object dropped the shared
       rows and made the next letter re-pull 1,200 records for nothing. */
    marketCache.data = payload; marketCache.at = Date.now();
    console.log(`[market-stats] ${priced.length} active Baldwin listings, median ${payload.overall.median}`);
    res.json(marketPublicView(payload, sess));
  } catch (e) {
    console.error('[market-stats] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ================= FIND A LISTING BY ADDRESS (server 177) =================
   ⚠ For attaching a property photo to a deal. A deal is often typed up before anything
   is under contract, and just as often it is a buyer deal on somebody else's listing, so
   there may be no matching record at all. The rule the broker agreed: try to match, and
   if nothing comes back offer a search rather than failing silently. A blank photo with
   no explanation reads as broken.

   ⚠ Active listings only would miss most deals — by the time a deal exists the listing is
   frequently pending or sold. This searches every status. */
/* One place that knows every shape a listing photo arrives in. */
function pickPhoto(r) {
  const m = Array.isArray(r && r.Media) ? r.Media : [];
  for (const item of m) {
    if (!item) continue;
    if (typeof item === 'string' && /^https?:/i.test(item)) return item;
    const u = item.MediaURL || item.MediaUrl || item.Uri1600 || item.Uri1024
           || item.Uri800 || item.Uri640 || item.url || '';
    if (u) return u;
  }
  return r.PhotoURL || r.ThumbnailURL || '';
}

app.get('/api/listing-lookup', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const q = String(req.query.q || '').trim();
  if (q.length < 3) return res.json({ ok: true, matches: [] });
  try {
    /* ⚠ THREE ATTEMPTS, WIDENING. The first version searched the whole string before the
       comma, so "317 Beach Boulevard # 204A" found nothing — the feed does not store the
       unit that way, and a condo address is exactly the case this needs to handle on
       this coast. Now: the full string, then without the unit, then number and street
       name only. Stops at the first attempt that returns anything. */
    const first = q.split(',')[0].trim();
    const noUnit = first
      .replace(/\s*(#|\bunit\b|\bapt\b|\bste\b|\bsuite\b)\s*[a-z0-9-]+\s*$/i, '').trim();
    const m = noUnit.match(
      /^(\d+)\s+([A-Za-z][A-Za-z\s]*?)(\s+(blvd|boulevard|st|street|ave|avenue|dr|drive|rd|road|ln|lane|way|ct|court|cir|circle|pkwy|parkway|hwy|highway))?$/i);
    /* ⚠ Two attempts, not three. Each one is a live MLS round trip and three of them
       could take fifteen seconds, which reads as a frozen screen. The middle attempt —
       the address without its unit number — is the one that actually rescues condo
       addresses, so it is the one kept alongside the exact string. */
    const tries = [...new Set([first, noUnit || (m ? (m[1] + ' ' + m[2]).trim() : '')])]
      .filter(x => x && x.length >= 3).slice(0, 2);

    let rows = [];
    for (const attempt of tries) {
      const esc = attempt.replace(/'/g, "''").slice(0, 60);
      /* ⚠ NO $select. Naming Media in a $select does not return it on this feed — it is
         a collection rather than a plain field, so it came back empty and every match
         had no photo. The route that already works, /api/listing/:key, sends no $select
         at all and gets Media fine. Copying that is more reliable than guessing at
         $expand syntax the feed may or may not support.
         ⚠ The cost is a larger response. $top is 8, so it is eight full records rather
         than eight thin ones, which is acceptable for something a person triggers by
         hand. Do not raise $top without revisiting this. */
      const d = await mlsQuery({
        filter: `contains(UnparsedAddress,'${esc}')`,
        top: 8, count: false,
      });
      rows = d.value || [];
      if (rows.length) break;
    }
    const d = { value: rows };
    notePhotoHosts(d.value);
    const matches = (d.value || []).map(r => ({
      key: r.ListingKey,
      address: r.UnparsedAddress || '',
      city: r.City || '',
      status: r.StandardStatus || '',
      price: r.ListPrice || 0,
      /* ⚠ First photo only. A deal card needs one image, and returning forty URLs per
         match would make this response enormous for no benefit. */
      /* ⚠ Feeds disagree about the shape of Media: an array of strings, an array of
         objects with MediaURL, or MediaUrl, or a sized variant. Some records also carry
         a plain photo field instead. Try each rather than assume one. */
      photo: pickPhoto(r),
    })).filter(m => m.address);
    res.json({ ok: true, matches });
  } catch (e) {
    /* ⚠ Answers 200 with an empty list rather than an error. The feed being down should
       not stop somebody saving a deal — the photo is a nicety, the deal is the point. */
    console.error('[listing-lookup]', e.message);
    res.json({ ok: true, matches: [], note: 'The listing feed did not answer.' });
  }
});

app.get('/api/listings', async (req, res) => {
  if (!mlsConfigured()) {
    return res.json({ mock: true, value: [] });
  }

  // Bridge caps each response at 200 records, so page through with $skip until
  // we have enough. Cached for 10 minutes so we're not hammering the feed on
  // every page view — MLS data doesn't change second to second.
  const WANT = Math.min(parseInt(req.query.limit, 10) || 500, 2000);
  const PAGE = 200;

  if (listingsCache.data && Date.now() - listingsCache.at < 10 * 60 * 1000 && !req.query.fresh) {
    return res.json({ value: listingsCache.data, cached: true, count: listingsCache.data.length, totalAvailable: listingsCache.totalAvailable });
  }

  try {
    const all = [];
    let totalAvailable = null;
    const seen = new Set();

    /* ⚠ $skip is applied per feed, which is right here and wrong in /api/search.
       This is a bulk sweep that keeps everything and dedupes afterwards, so the
       union of each feed's page N is exactly what we want. A user-facing page of
       results is a different problem and mlsQuery() handles it differently. */
    const fetchPage = async (filter, skip, wantCount) => {
      const params = { $filter: filter, $orderby: 'ModificationTimestamp desc',
                       $top: PAGE, $skip: skip };
      if (wantCount) params.$count = 'true';
      const results = await Promise.all(mlsSources().map(s => mlsFetchOne(s, params)));
      const okr = results.filter(r => r.ok);
      if (!okr.length) {
        const first = results[0] || {};
        throw Object.assign(new Error(`MLS API error ${first.status || 0}`),
                            { detail: first.detail, status: first.status });
      }
      const value = [];
      for (const r of okr) value.push(...r.rows);
      return {
        value,
        '@odata.count': okr.some(r => r.count != null)
          ? okr.reduce((n, r) => n + (r.count || 0), 0) : null,
        /* ⚠ The caller stops paging when a page comes back short. With two feeds
           merged, `value.length` can be up to 2x PAGE and would never look short,
           so the loop would run to its cap every time. This reports the largest
           SINGLE feed's page, which is the number that answers "is anyone still
           returning full pages?" */
        _maxPage: Math.max(0, ...okr.map(r => r.rows.length)),
      };
    };

    /* Deduped on ListingKey AND on street address: the key catches the same feed
       returning a row twice across pages, the address catches a property listed in
       both MLSs under two different keys. */
    const seenAddr = new Set();
    const collect = (rows) => {
      for (const row of rows) {
        if (!mlsCovered(row)) continue;
        if (!mlsDisplayable(row)) continue;   // s.18.2.3 seller opt-out
        mlsApplyAddressOptOut(row);
        const k = row.ListingKey || row.ListingId;
        if (k && seen.has(k)) continue;
        const a = mlsDedupeKey(row);
        if (a && seenAddr.has(a)) continue;
        if (k) seen.add(k);
        if (a) seenAddr.add(a);
        all.push(row);
      }
    };

    try {
      // 1. Baldwin County first — this is the market the site is built around
      const baldwinFilter = mlsWithCounty(ACTIVE_ONLY);
      for (let skip = 0; skip < 400; skip += PAGE) {
        const json = await fetchPage(baldwinFilter, skip, false);
        collect(json.value || []);
        if (json._maxPage < PAGE) break;
      }
      console.log(`[listings] Baldwin County: ${all.length}`);
    } catch (e) {
      console.warn('[listings] Baldwin-first query failed, falling back:', e.message);
    }

    // 2. Top up with the rest of the feed
    for (let skip = 0; skip < WANT; skip += PAGE) {
      let json;
      try {
        /* ⚠ County-restricted too. This was the raw feed, so the top-up spent
           its pages on Mobile and Escambia listings that were then thrown away
           in collect() — the reason the homepage could come back short. */
        json = await fetchPage(mlsWithCounty(ACTIVE_ONLY), skip, skip === 0);
      } catch (e) {
        if (all.length) break;
        return res.status(502).json({ error: e.message, detail: e.detail });
      }
      if (skip === 0 && json['@odata.count'] != null) totalAvailable = json['@odata.count'];
      collect(json.value || []);
      if (json._maxPage < PAGE) break;
    }

    const ordered = sortByMarket(all);
    listingsCache = { data: ordered, at: Date.now(), totalAvailable };
    const beach = ordered.filter(r => marketRank(r) === 0).length;
    const baldwin = ordered.filter(r => marketRank(r) <= 2).length;
    console.log(`[listings] ${ordered.length} of ${totalAvailable == null ? '?' : totalAvailable} active — ${beach} beach, ${baldwin} Baldwin, sorted market-first`);
    res.json({ value: ordered, count: ordered.length, totalAvailable, beach, baldwin, cached: false });
  } catch (e) {
    console.error('[listings] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ---------- MLS photo proxy ----------
   Flyers are drawn on a canvas and then exported. A listing photo loaded straight
   from the MLS CDN is cross-origin, which taints the canvas and makes toDataURL
   throw — so the image has to come back through our own origin.

   Restricted to the hosts the feed actually uses. An open proxy here would let
   anyone use this server to fetch arbitrary URLs, so unknown hosts are refused
   and logged rather than allowed through. */
const PHOTO_HOSTS = [
  'sparkplatform.com', 'bridgedataoutput.com', 'amazonaws.com',
  'cloudfront.net', 'mlsgrid.com', 'akamaized.net',
];

/* ⚠ A FIXED ALLOWLIST IS WHY THE CMA HAD NO PHOTOS. Baldwin's media host is
   not in the list above, so every image came back 403 from our own proxy and the
   report printed with grey boxes. Guessing the next MLS's CDN hostname is not a
   plan either — it changes without notice.

   So the proxy learns. Any hostname that appears in a Media URL the MLS itself
   returned is remembered and allowed from then on. That keeps this a proxy for
   MLS photos rather than an open relay: a URL nobody's feed ever published is
   still refused, so it cannot be pointed at an internal address.

   Hosts are reported by /api/health, which is how you find out what a new feed
   actually uses. */
const photoHostsSeen = new Set();
let photoHostsDirty = false;

/* Learned hosts are remembered across restarts. Without this, a saved CMA whose
   images point at the proxy would break every time the app restarts, because the
   proxy would have forgotten which hosts the feed uses until somebody opened a
   listing again. */
async function loadPhotoHosts() {
  try {
    const saved = await getSetting('photohosts');
    if (Array.isArray(saved)) saved.forEach(h => photoHostsSeen.add(String(h).toLowerCase()));
  } catch (e) { /* first run, or no Supabase; the set just starts empty */ }
}
async function savePhotoHosts() {
  if (!photoHostsDirty) return;
  photoHostsDirty = false;
  try { await setSetting('photohosts', [...photoHostsSeen]); } catch (e) {}
}

function notePhotoHost(u) {
  if (typeof u !== 'string' || !/^https:\/\//i.test(u)) return;
  try {
    const h = new URL(u).hostname.toLowerCase();
    if (h && !h.endsWith('.local') && h.includes('.') && !photoHostsSeen.has(h)) {
      photoHostsSeen.add(h);
      photoHostsDirty = true;
    }
  } catch (e) { /* not a URL; nothing to learn */ }
}
function notePhotoHosts(rows) {
  for (const r of (Array.isArray(rows) ? rows : [rows])) {
    if (!r) continue;
    const m = Array.isArray(r.Media) ? r.Media : [];
    for (const it of m) {
      if (typeof it === 'string') notePhotoHost(it);
      else if (it) [it.MediaURL, it.MediaUrl, it.Uri1600, it.Uri1024, it.Uri800,
                    it.Uri640, it.Url, it.url].forEach(notePhotoHost);
    }
    notePhotoHost(r.PhotoURL); notePhotoHost(r.ThumbnailURL);
  }
  if (photoHostsDirty) savePhotoHosts();
}
function photoHostAllowed(host) {
  if (PHOTO_HOSTS.some(h => host === h || host.endsWith('.' + h))) return true;
  if (photoHostsSeen.has(host)) return true;
  for (const seen of photoHostsSeen) if (host.endsWith('.' + seen)) return true;
  return false;
}

app.get('/api/listing-photo', async (req, res) => {
  const raw = String(req.query.u || '');
  let url;
  try { url = new URL(raw); } catch (e) { return res.status(400).json({ error: 'Bad URL.' }); }
  if (url.protocol !== 'https:') return res.status(400).json({ error: 'https only.' });
  const host = url.hostname.toLowerCase();
  if (!photoHostAllowed(host)) {
    console.warn(`[photo proxy] refused host ${host} — no MLS feed has published it`);
    return res.status(403).json({ error: 'That image host is not allowed.' });
  }
  try {
    const r = await fetch(url.toString());
    if (!r.ok) return res.status(502).json({ error: `Upstream ${r.status}` });
    const type = r.headers.get('content-type') || '';
    if (!type.startsWith('image/')) return res.status(415).json({ error: 'Not an image.' });
    const buf = Buffer.from(await r.arrayBuffer());
    res.set('Content-Type', type);
    res.set('Cache-Control', 'public, max-age=86400');
    res.set('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch (e) {
    console.error('[photo proxy] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ---------- Email notifications (via Resend's HTTP API) ----------
// Switched from direct Gmail SMTP to Resend after discovering this hosting
// platform blocks outbound SMTP entirely (ports 465 and 587 both refused
// the connection). Resend sends over regular HTTPS instead, which works
// fine here — same as our Supabase and Anthropic API calls.
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = `${BROKERAGE_NAME} <notify@mail.bamacoast.com>`;
/* Broadcasts go out from a separate subdomain so newsletter volume can never
   damage the reputation of the mail that HAS to arrive — password resets, review
   requests, transaction updates. Falls back to the transactional sender until
   news.bamacoast.com is verified in Resend, so nothing breaks in the meantime. */
const RESEND_MARKETING_FROM = process.env.RESEND_MARKETING_FROM
  || `${BROKERAGE_NAME} <news@news.bamacoast.com>`;
const MARKETING_READY = !!process.env.RESEND_MARKETING_FROM;
let mailer = null;
if (RESEND_API_KEY) {
  mailer = {
    sendMail: async ({ to, subject, text, html, marketing }) => {
      const from = marketing && MARKETING_READY ? RESEND_MARKETING_FROM : RESEND_FROM;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        // ⚠ html is optional; when present Resend sends multipart and `text` is the
      //   fallback for clients that will not render it.
      body: JSON.stringify(html ? { from, to, subject, text, html } : { from, to, subject, text }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Resend API error ${res.status}: ${errText.slice(0, 300)}`);
      }
      return res.json();
    },
  };
} else {
  console.warn('[startup] RESEND_API_KEY not set — email notifications are disabled until configured.');
}

// ---------- Client accounts (favorites + saved searches) ----------
// Kept in a separate 'clients' table (never exposed via /api/kv) since it
// holds password hashes — real credentials deserve real, dedicated handling.
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = (stored || '').split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(check));
}
function clientPublic(row) {
  return { id: row.id, name: row.name, email: row.email, favorites: row.favorites || [], savedSearches: row.saved_searches || [], createdAt: row.created_at || null, lastLogin: row.last_login || null };
}

app.post('/api/client/signup', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const { data: existing } = await supabase.from('clients').select('id').eq('email', normalizedEmail).maybeSingle();
    if (existing) return res.status(409).json({ error: 'An account with that email already exists — try logging in instead.' });
    const id = 'client_' + Date.now();
    const password_hash = hashPassword(password);
    const { error } = await supabase.from('clients').insert({ id, name, email: normalizedEmail, password_hash, favorites: [], saved_searches: [] });
    if (error) return res.status(500).json({ error: error.message });
    const token = await createClientSession(id);
    res.json({ ok: true, token, client: { id, name, email: normalizedEmail, favorites: [], savedSearches: [] } });

    // Welcome email — sent after responding so a mail hiccup can never block signup.
    if (mailer) {
      const first = String(name || '').trim().split(/\s+/)[0] || 'there';
      mailer.sendMail({
        to: normalizedEmail,
        subject: `Welcome to ${BROKERAGE_NAME}`,
        text: `Hi ${first},

Thanks for creating an account at bamacoast.com.

You can now:
  - Save homes to your favorites
  - Save searches and pick up where you left off
  - Browse every active listing in Baldwin County

Just click "Client Login" at the top of the site any time.

If you'd like help from a real person, call or text us at ${BROKERAGE_PHONE}.

Welcome aboard,
${BROKERAGE_NAME}
${BROKERAGE_PHONE}
bamacoast.com`,
      })
      .then(() => console.log(`[client welcome email] sent to ${normalizedEmail}`))
      .catch(e => console.error(`[client welcome email] FAILED for ${normalizedEmail}:`, e.message));
    } else {
      console.warn('[client welcome email] SKIPPED — mailer not configured.');
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/client/login', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { email, password } = req.body || {};
  const normalizedEmail = (email || '').trim().toLowerCase();
  try {
    const { data, error } = await supabase.from('clients').select('*').eq('email', normalizedEmail).maybeSingle();
    if (error || !data) return res.status(401).json({ error: 'No account found with that email.' });
    if (!verifyPassword(password, data.password_hash)) return res.status(401).json({ error: 'Incorrect password.' });
    await supabase.from('clients').update({ last_login: new Date().toISOString() }).eq('id', data.id);
    const token = await createClientSession(data.id);
    res.json({ ok: true, token, client: clientPublic(data) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* ---------- agent HR records ----------
   Address, emergency contact, license dates, W-9 status and the taxpayer ID
   needed to produce a 1099. Everything the broker currently keeps asking agents
   to re-send.

   The TIN is the most sensitive thing in this system. It is encrypted at rest
   with AES-256-GCM and only ever leaves the server as last-four, except in the
   1099 worksheet, which the broker alone can generate. If HR_ENCRYPTION_KEY is
   not configured the server REFUSES to store a TIN rather than writing it in
   clear text — a missing environment variable must not quietly downgrade this.

   To generate the key:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   then set HR_ENCRYPTION_KEY in the hosting environment variables.            */
const HR_KEY_HEX = process.env.HR_ENCRYPTION_KEY || '';
const HR_KEY = /^[0-9a-f]{64}$/i.test(HR_KEY_HEX) ? Buffer.from(HR_KEY_HEX, 'hex') : null;
if (!HR_KEY && HR_KEY_HEX) console.warn('[hr] HR_ENCRYPTION_KEY is set but is not 64 hex characters — ignoring it.');

function encryptTin(plain){
  if (!HR_KEY) throw new Error('HR_ENCRYPTION_KEY is not configured.');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', HR_KEY, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return [iv.toString('hex'), c.getAuthTag().toString('hex'), enc.toString('hex')].join(':');
}

function decryptTin(blob){
  if (!HR_KEY || !blob) return null;
  try {
    const [ivh, tagh, dh] = String(blob).split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', HR_KEY, Buffer.from(ivh, 'hex'));
    d.setAuthTag(Buffer.from(tagh, 'hex'));
    return Buffer.concat([d.update(Buffer.from(dh, 'hex')), d.final()]).toString('utf8');
  } catch (e) {
    console.error('[hr] TIN decrypt failed — wrong key, or the record was written under a different one');
    return null;
  }
}

const HR_FIELDS = ['legalName','entityName','address1','address2','city','state','zip',
                   'personalPhone','personalEmail','dob','startDate','endDate',
                   'emergencyName','emergencyPhone','emergencyRelation',
                   'licenseExpiry','w9OnFile','w9Date','tinType','notes',
                   // an agent's own accountant, so they can send their year-end
                   // documents themselves rather than asking the broker for them
                   'cpaEmail'];

/* What comes back to the browser: never the TIN itself, only the last four. */
function hrPublic(rec){
  const out = {};
  HR_FIELDS.forEach(f => { out[f] = (rec && rec[f]) || ''; });
  out.tinLast4 = (rec && rec.tinLast4) || '';
  out.tinOnFile = !!(rec && rec.tinEnc);
  out.updatedAt = (rec && rec.updatedAt) || '';
  return out;
}

/* ---------- one view of an agent's details ----------
   Two records held the same facts under different names: agentProfile, which the
   agent fills in on My details, and agentHR, which the broker keeps and which the
   1099 reads. An agent could complete every field and still be reported as
   "missing address, missing taxpayer ID" because nothing was copied across.

   Rather than making anybody type it twice, the HR record reads through to the
   profile wherever the broker has not entered something of their own. The broker's
   value always wins when there is one; the taxpayer ID stays HR-only because only
   the broker may enter it. */
const HR_FROM_PROFILE = {
  address1: 'address', city: 'city', state: 'state', zip: 'zip',
  personalPhone: 'phone', personalEmail: 'personalEmail',
  dob: 'dob', startDate: 'startDate',
  emergencyName: 'emergencyName', emergencyPhone: 'emergencyPhone',
  licenseExpiry: 'licenseExp',
};

async function mergedHR(agentId, agentName) {
  const hr = (await getSetting('agentHR:' + agentId)) || {};
  const profile = (await getSetting('agentProfile:' + agentId)) || {};
  const out = Object.assign({}, hr);

  for (const [hrKey, pKey] of Object.entries(HR_FROM_PROFILE)) {
    if (!String(out[hrKey] || '').trim() && String(profile[pKey] || '').trim()) {
      out[hrKey] = profile[pKey];
      out._fromProfile = true;
    }
  }
  // a legal name is required to file; the display name is a reasonable default
  if (!String(out.legalName || '').trim() && agentName) out.legalName = agentName;
  // the agent's own W-9 answer counts until the broker records otherwise
  if (out.w9OnFile === undefined && profile.w9) {
    out.w9OnFile = /^(y|yes|true|1|on file)/i.test(String(profile.w9).trim());
  }
  return out;
}

app.get('/api/agent/:id/hr', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  // staff see anyone's; an agent sees only their own
  if (!isStaff(sess) && sess.agentId !== req.params.id) {
    console.warn(`[security] agent ${sess.agentId} blocked reading HR record ${req.params.id}`);
    return res.status(403).json({ error: 'Not permitted.' });
  }
  let name = '';
  try {
    const { data } = await supabase.from('agents').select('name').eq('id', req.params.id).maybeSingle();
    name = (data && data.name) || '';
  } catch (e) {}
  const rec = await mergedHR(req.params.id, name);
  res.json({ ok: true, hr: hrPublic(rec), keyConfigured: !!HR_KEY });
});

app.post('/api/agent/:id/hr', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess) && sess.agentId !== req.params.id) {
    return res.status(403).json({ error: 'Not permitted.' });
  }
  const b = req.body || {};
  const existing = (await getSetting('agentHR:' + req.params.id)) || {};
  const clean = v => String(v == null ? '' : v).slice(0, 300).trim();

  const rec = { ...existing };
  HR_FIELDS.forEach(f => { if (f in b) rec[f] = clean(b[f]); });
  rec.w9OnFile = b.w9OnFile === true || b.w9OnFile === 'true' || b.w9OnFile === 'yes';

  // Only the broker touches the taxpayer ID. An admin can keep the rest of the
  // record current without ever being handed someone's SSN.
  if (typeof b.tin === 'string' && b.tin.trim()) {
    if (sess.role !== 'broker') {
      return res.status(403).json({ error: 'Only the broker can enter a taxpayer ID.' });
    }
    const digits = b.tin.replace(/[^0-9]/g, '');
    if (digits.length !== 9) {
      return res.status(400).json({ error: 'A TIN is nine digits — an SSN or an EIN.' });
    }
    if (!HR_KEY) {
      return res.status(503).json({
        error: 'HR_ENCRYPTION_KEY is not set on the server, so a taxpayer ID cannot be stored securely. '
             + 'Everything else on this record saved. Add the key in the hosting environment variables first.',
        code: 'no_encryption_key',
      });
    }
    rec.tinEnc = encryptTin(digits);
    rec.tinLast4 = digits.slice(-4);
    console.log(`[hr] broker set a taxpayer ID for ${req.params.id}`);
  }
  if (b.clearTin === true && sess.role === 'broker') {
    delete rec.tinEnc; delete rec.tinLast4;
    console.log(`[hr] broker cleared the taxpayer ID for ${req.params.id}`);
  }

  rec.updatedAt = new Date().toISOString();
  const ok = await setSetting('agentHR:' + req.params.id, rec);
  if (!ok) return res.status(500).json({ error: 'Could not save.' });
  console.log(`[hr] ${sess.name} updated the record for ${req.params.id}`);
  res.json({ ok: true, hr: hrPublic(rec) });
});

/* ---------- 1099 data ----------
   The only route that decrypts a taxpayer ID, and only for the broker.

   IMPORTANT, and the reason this is called a worksheet: you cannot lawfully
   print your own Copy A of a Form 1099-NEC. The IRS requires the scannable
   red-ink original or electronic filing, and a printed substitute Copy A can
   draw a penalty. Copy B — the agent's copy — may be a substitute if it follows
   IRS Publication 1179. So this produces the recipient copy and the figures for
   filing; the filing itself goes through your accountant or a filing service. */
app.post('/api/tax/1099-data', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role !== 'broker') {
    console.warn(`[security] ${sess.agentId} (${sess.role}) blocked from 1099 data`);
    return res.status(403).json({ error: 'Only the broker can see taxpayer IDs.' });
  }
  const ids = Array.isArray((req.body || {}).agentIds) ? req.body.agentIds.slice(0, 200) : [];
  if (!ids.length) return res.status(400).json({ error: 'No agents given.' });

  // names, so a legal name can fall back to the display name
  const names = {};
  try {
    const { data } = await supabase.from('agents').select('id,name').in('id', ids);
    (data || []).forEach(a => { names[a.id] = a.name || ''; });
  } catch (e) {}

  const out = [];
  for (const id of ids) {
    // reads through to what the agent supplied on My details
    const hr = await mergedHR(id, names[id]);
    const tin = hr.tinEnc ? decryptTin(hr.tinEnc) : null;
    out.push({
      agentId: id,
      legalName: hr.legalName || '',
      entityName: hr.entityName || '',
      address1: hr.address1 || '', address2: hr.address2 || '',
      city: hr.city || '', state: hr.state || '', zip: hr.zip || '',
      tinType: hr.tinType || '',
      tin: tin || '',
      tinFormatted: tin
        ? (hr.tinType === 'EIN' ? tin.slice(0,2) + '-' + tin.slice(2)
                                : tin.slice(0,3) + '-' + tin.slice(3,5) + '-' + tin.slice(5))
        : '',
      w9OnFile: !!hr.w9OnFile, w9Date: hr.w9Date || '',
      missing: [
        hr.legalName ? null : 'legal name',
        hr.address1 ? null : 'address',
        tin ? null : 'taxpayer ID',
        hr.w9OnFile ? null : 'W-9 on file',
      ].filter(Boolean),
    });
  }
  console.log(`[tax] broker generated 1099 data for ${out.length} agent(s)`);
  res.json({
    ok: true, rows: out,
    payer: {
      name: BROKERAGE_LEGAL_ENTITY,
      tradeName: BROKERAGE_NAME,
      phone: BROKERAGE_PHONE,
      ein: process.env.BROKERAGE_EIN || '',
    },
    note: 'Copy A must be filed on the official scannable form or electronically. '
        + 'This worksheet is for the recipient copy and for your accountant.',
  });
});

/* An agent's own 1099 details, for their own recipient copy. Deliberately does
   NOT decrypt the taxpayer ID — they already know their own number, their
   accountant will have it, and sending it back to a browser adds risk for no
   gain. Last four is enough to confirm the right record. */
app.get('/api/tax/my-1099', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;

  /* "View as" changes who the browser is showing, but the session is still the
     broker's — so this used to answer with the broker's own details while the
     figures on screen belonged to the agent being viewed. A 1099 naming the wrong
     recipient is about as bad as this gets, so the agent may be named explicitly,
     and only staff may name anyone but themselves. */
  const asked = String((req.query || {}).agentId || '').trim();
  let who = sess.agentId, whoName = sess.name;
  if (asked && asked !== sess.agentId) {
    if (!isStaff(sess)) {
      console.warn(`[security] ${sess.agentId} tried to read 1099 details for ${asked}`);
      return res.status(403).json({ error: 'Not permitted.' });
    }
    who = asked;
    try {
      const { data } = await supabase.from('agents').select('name').eq('id', who).maybeSingle();
      whoName = (data && data.name) || '';
    } catch (e) { whoName = ''; }
  }

  const hr = await mergedHR(who, whoName);
  res.json({
    ok: true,
    recipient: {
      legalName: hr.legalName || whoName || '',
      entityName: hr.entityName || '',
      address1: hr.address1 || '', address2: hr.address2 || '',
      city: hr.city || '', state: hr.state || '', zip: hr.zip || '',
      tinLast4: hr.tinLast4 || '',
      tinType: hr.tinType || '',
      w9OnFile: !!hr.w9OnFile,
      missing: [
        hr.legalName ? null : 'legal name',
        hr.address1 ? null : 'address',
        hr.tinLast4 ? null : 'taxpayer ID',
        hr.w9OnFile ? null : 'W-9',
      ].filter(Boolean),
    },
    payer: {
      name: BROKERAGE_LEGAL_ENTITY,
      tradeName: BROKERAGE_NAME,
      phone: BROKERAGE_PHONE,
      ein: process.env.BROKERAGE_EIN || '',
    },
  });
});

/* ---------- transaction tracker ----------
   A client-facing timeline the agent drives with one tap per milestone.

   Reached by a signed link rather than a login: someone looking for reassurance
   late at night will not reset a forgotten password, and a tracker nobody opens
   is worth nothing. The token is the only secret, so it is long, it is never
   listed, and the public view returns only what the client should see — no agent
   notes marked private, no internal ids, no other deals.

   Stored as tracker:<agentId>:<id>, with trackerTok:<token> as a pointer so the
   public route can find it without scanning. */
/* Both ends of the same deal. Most of a transaction is shared — contract, earnest
   money, inspection, appraisal, financing, title, closing — so this is the common
   spine rather than two lists stapled together. */
const TRACK_STEPS_BOTH = [
  { k:'accepted',    label:'Under contract',          blurb:'Both sides have signed.' },
  { k:'earnest',     label:'Earnest money in escrow', blurb:'The deposit is held.' },
  { k:'inspection',  label:'Inspection scheduled',    blurb:'An inspector is booked.' },
  { k:'inspected',   label:'Inspection complete',     blurb:'The report is in.' },
  { k:'repairs',     label:'Repairs agreed',          blurb:'Both sides have settled what gets fixed.' },
  { k:'contingency', label:'Inspection period passed',blurb:'That window has closed.' },
  { k:'appraisal',   label:'Appraisal ordered',       blurb:'The lender is checking the value.' },
  { k:'appraised',   label:'Appraisal received',      blurb:'The value came back.' },
  { k:'loan',        label:'Financing approved',      blurb:'The lender has signed off.' },
  { k:'title',       label:'Title work submitted',    blurb:'Ownership records are being checked.' },
  { k:'cleartoclose',label:'Clear to close',          blurb:'Everything is signed off.' },
  { k:'closing',     label:'Closing scheduled',       blurb:'A date and time are set.' },
  { k:'closed',      label:'Closed',                  blurb:'Done.' },
];

/* Things that come up mid-deal and cannot be predicted at the start. The agent
   drops one in where it belongs rather than living with a fixed list. */
const TRACK_EXTRAS = [
  { k:'addendum_sent',   label:'Addendum sent',          blurb:'A change to the contract is with the other side.' },
  { k:'addendum_signed', label:'Addendum signed',        blurb:'That change is agreed by everyone.' },
  { k:'counter',         label:'Counter-offer sent',     blurb:'We have countered.' },
  { k:'survey',          label:'Survey ordered',         blurb:'A surveyor is checking the boundaries.' },
  { k:'hoa',             label:'HOA documents received', blurb:'The association paperwork has come through.' },
  { k:'insurance',       label:'Insurance bound',        blurb:'Cover is in place for closing.' },
  { k:'wind',            label:'Wind mitigation done',   blurb:'The inspection that affects your premium is complete.' },
  { k:'flood',           label:'Flood determination',    blurb:'The flood zone has been confirmed.' },
  { k:'repair_request',  label:'Repair request sent',    blurb:'We have asked for repairs in writing.' },
  { k:'repair_done',     label:'Repairs completed',      blurb:'The work is finished.' },
  { k:'utilities',       label:'Utilities transferred',  blurb:'Services are being switched over.' },
  { k:'funds',           label:'Closing funds sent',     blurb:'The money is on its way to the closing table.' },
];

const TRACK_STEPS = {
  buy: [
    { k:'offer',       label:'Offer submitted',            blurb:'Your offer is with the seller.' },
    { k:'accepted',    label:'Offer accepted',             blurb:'They said yes. The clock starts here.' },
    { k:'earnest',     label:'Earnest money delivered',    blurb:'Your deposit is held in escrow.' },
    { k:'inspection',  label:'Inspection scheduled',       blurb:'An inspector is booked to look the house over.' },
    { k:'inspected',   label:'Inspection complete',        blurb:'The report is in.' },
    { k:'contingency', label:'Inspection period passed',   blurb:'Anything to be fixed has been agreed.' },
    { k:'appraisal',   label:'Appraisal ordered',          blurb:'The lender is checking the value.' },
    { k:'appraised',   label:'Appraisal received',         blurb:'The value came back.' },
    { k:'loan',        label:'Loan approved',              blurb:'The lender has approved your financing.' },
    { k:'title',       label:'Title work submitted',       blurb:'The title company is checking ownership records.' },
    { k:'cleartoclose',label:'Clear to close',             blurb:'Everything is signed off. Closing can be scheduled.' },
    { k:'walkthrough', label:'Final walkthrough',          blurb:'One last look before it is yours.' },
    { k:'keys',        label:'Keys',                       blurb:'It is yours.' },
  ],
  sell: [
    { k:'listed',      label:'Listed',                     blurb:'Your home is on the market.' },
    { k:'showings',    label:'Showings underway',          blurb:'Buyers are coming through.' },
    { k:'offer',       label:'Offer received',             blurb:'An offer has come in.' },
    { k:'accepted',    label:'Offer accepted',             blurb:'Under contract.' },
    { k:'earnest',     label:'Buyer\u2019s deposit received',  blurb:'Their earnest money is in escrow.' },
    { k:'inspection',  label:'Inspection period',          blurb:'The buyer is having the home inspected.' },
    { k:'repairs',     label:'Repairs agreed',             blurb:'Any repairs have been settled.' },
    { k:'appraised',   label:'Appraisal complete',         blurb:'The lender\u2019s valuation is done.' },
    { k:'loan',        label:'Buyer financing cleared',    blurb:'Their loan is approved.' },
    { k:'title',       label:'Title work submitted',       blurb:'The title company is checking ownership records.' },
    { k:'cleartoclose',label:'Clear to close',             blurb:'Everything is signed off.' },
    { k:'closed',      label:'Closed',                     blurb:'Sold. Congratulations.' },
  ],
  both: TRACK_STEPS_BOTH,
};

/* The step list lives on the tracker itself rather than in this file, so it can be
   edited per deal. Older trackers were stored as a milestones map against the
   template; this brings them forward without anyone having to do anything. */
function trackerSteps(t){
  if (Array.isArray(t.steps) && t.steps.length) return t.steps;
  const defs = TRACK_STEPS[t.side] || TRACK_STEPS.buy;
  return defs.map(d => {
    const m = (t.milestones || {})[d.k] || {};
    return { k:d.k, label:d.label, blurb:d.blurb,
             done:!!m.done, date:m.date||'', note:m.note||'',
             private:!!m.private, at:m.at||'' };
  });
}

function trackerPublic(t){
  const steps = trackerSteps(t);
  return {
    id: t.id,
    side: t.side,
    address: t.address || '',
    clientName: t.clientName || '',
    agentName: t.agentName || '',
    agentPhone: t.agentPhone || BROKERAGE_PHONE,
    agentEmail: t.agentEmail || '',
    agentSlug: t.agentSlug || '',
    expectedClose: t.expectedClose || '',
    brokerage: BROKERAGE_NAME,
    updatedAt: t.updatedAt || '',
    steps: steps.map(sd => ({
      k: sd.k, label: sd.label, blurb: sd.blurb || '',
      done: !!sd.done,
      date: sd.date || '',
      // notes marked private stay in the CRM
      note: (sd.note && !sd.private) ? sd.note : '',
      at: sd.at || '',
    })),
  };
}

/* Every address on the deal, both sides, de-duplicated. */
function trackerRecipients(t){
  const out = [];
  [t.clientEmail, t.clientEmail2].forEach(field => {
    String(field || '').split(/[,;]/).forEach(e => {
      const v = e.trim();
      if (v && v.includes('@') && !out.includes(v)) out.push(v);
    });
  });
  return out.slice(0, 8);
}

function newTrackerToken(){
  return crypto.randomBytes(18).toString('hex');
}

/* Agent creates a tracker. */
app.post('/api/tracker', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const side = ['sell','both'].includes(b.side) ? b.side : 'buy';
  const clean = v => String(v == null ? '' : v).slice(0, 200).trim();

  const id = 'tr_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
  const token = newTrackerToken();
  const rec = {
    id, token, side,
    agentId: sess.agentId,
    agentName: sess.name || '',
    agentEmail: sess.email || '',
    address: clean(b.address),
    clientName: clean(b.clientName),
    clientEmail: clean(b.clientEmail),
    /* A side of a transaction is rarely one person — spouses, partners, a parent
       helping with the purchase. Emails are comma-separated, and a both-sides deal
       carries a second party as well. */
    clientName2: clean(b.clientName2),
    clientEmail2: clean(b.clientEmail2),
    expectedClose: clean(b.expectedClose),
    steps: (TRACK_STEPS[side] || TRACK_STEPS.buy).map(d => ({
      k:d.k, label:d.label, blurb:d.blurb,
      done:false, date:'', note:'', private:false, at:'',
    })),
    pending: [],          // marked done but not yet sent to the client
    milestones: {},       // kept for anything written before steps existed
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await setSetting('tracker:' + sess.agentId + ':' + id, rec);
  await setSetting('trackerTok:' + token, { key: 'tracker:' + sess.agentId + ':' + id });
  console.log(`[tracker] ${sess.name} started a ${side} tracker for ${rec.clientName || 'a client'}`);
  res.json({ ok: true, tracker: rec });
});

/* Agent marks a step.

   This deliberately does NOT email. Marking three things in a row used to fire
   three emails back to back, which is exactly the sort of thing that makes a
   client mute you. Completed steps queue up in `pending` and go out as one
   message when the agent presses send. */
app.post('/api/tracker/:id/step', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'tracker:' + sess.agentId + ':' + String(req.params.id || '');
  const t = await getSetting(key);
  if (!t) return res.status(404).json({ error: 'Tracker not found.' });

  const b = req.body || {};
  const stepKey = String(b.step || '');
  t.steps = trackerSteps(t);
  const step = t.steps.find(x => x.k === stepKey);
  if (!step) return res.status(400).json({ error: 'Unknown step.' });

  const was = !!step.done;
  const done = b.done !== false;

  step.done = done;
  if (b.date !== undefined) step.date = String(b.date || '').slice(0, 20);
  if (b.note !== undefined) step.note = String(b.note || '').slice(0, 600);
  if (b.private !== undefined) step.private = !!b.private;
  step.at = new Date().toISOString();

  t.pending = Array.isArray(t.pending) ? t.pending : [];
  if (done && !was && !t.pending.includes(stepKey)) t.pending.push(stepKey);
  if (!done) t.pending = t.pending.filter(k => k !== stepKey);

  t.updatedAt = new Date().toISOString();
  await setSetting(key, t);
  res.json({ ok: true, tracker: t, pending: t.pending.length });
});

/* One email covering everything marked since the last one. */
app.post('/api/tracker/:id/notify', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'tracker:' + sess.agentId + ':' + String(req.params.id || '');
  const t = await getSetting(key);
  if (!t) return res.status(404).json({ error: 'Tracker not found.' });
  const recipients = trackerRecipients(t);
  if (!recipients.length) return res.status(400).json({ error: 'No client email on this one.' });
  if (!mailer) return res.status(503).json({ error: 'Email is not set up.' });

  const steps = trackerSteps(t);
  const pending = (Array.isArray(t.pending) ? t.pending : [])
    .map(k => steps.find(s => s.k === k)).filter(Boolean);
  if (!pending.length) return res.status(400).json({ error: 'Nothing new to tell them.' });

  const origin = `${req.protocol}://${req.get('host')}`;
  const link = `${origin}/?track=${t.token}`;
  // "Hi Dawn and Marcus" when both sides are on the same deal
  const names = [t.clientName, t.clientName2].map(x => String(x||'').trim().split(/\s+/)[0])
                  .filter(Boolean);
  const first = names.length > 1 ? names.slice(0,-1).join(', ') + ' and ' + names.slice(-1)
              : (names[0] || 'there');
  const done = steps.filter(s => s.done).length;

  const lines = pending.map(s => {
    const note = (s.note && !s.private) ? `\n    ${s.note}` : '';
    return `  \u2713 ${s.label}\n    ${s.blurb || ''}${note}`;
  }).join('\n\n');

  const headline = pending.length === 1
    ? pending[0].label
    : `${pending.length} updates on ${t.address || 'your move'}`;

  try {
    await mailer.sendMail({
      to: recipients,
      subject: `${headline}${pending.length === 1 && t.address ? ' — ' + t.address : ''}`,
      text: `Hi ${first},\n\n`
          + (pending.length === 1 ? `Progress:\n\n` : `A few things have moved:\n\n`)
          + lines
          + `\n\nThat puts you ${done} of ${steps.length} steps through.\n\n`
          + `You can see the whole picture any time:\n${link}\n\n`
          + `Any questions, just reply or call.\n\n`
          + `${t.agentName || sess.name || ''}\n${BROKERAGE_NAME}\n${t.agentPhone || BROKERAGE_PHONE}`,
    });
  } catch (e) {
    console.error('[tracker] notify failed:', e.message);
    return res.status(500).json({ error: 'Could not send that.' });
  }

  t.pending = [];
  t.lastNotified = new Date().toISOString();
  await setSetting(key, t);
  console.log(`[tracker] ${sess.name} sent ${pending.length} update(s) to ${recipients.length} recipient(s)`);
  res.json({ ok: true, sent: pending.length });
});

/* Add, rename, reorder or remove steps. A deal throws up things no template
   predicts — addendums going back and forth, a survey, an HOA packet. */
app.post('/api/tracker/:id/steps', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'tracker:' + sess.agentId + ':' + String(req.params.id || '');
  const t = await getSetting(key);
  if (!t) return res.status(404).json({ error: 'Tracker not found.' });

  const incoming = Array.isArray((req.body || {}).steps) ? req.body.steps : null;
  if (!incoming) return res.status(400).json({ error: 'No steps given.' });
  if (incoming.length > 40) return res.status(400).json({ error: 'Forty steps is plenty.' });

  const existing = trackerSteps(t);
  const seen = new Set();
  t.steps = incoming.map(s => {
    let k = String(s.k || '').replace(/[^a-z0-9_]/gi, '').slice(0, 40)
            || 'step_' + Math.random().toString(36).slice(2, 8);
    while (seen.has(k)) k += '_2';
    seen.add(k);
    const was = existing.find(x => x.k === k) || {};
    return {
      k,
      label: String(s.label || was.label || 'Step').slice(0, 90),
      blurb: String(s.blurb !== undefined ? s.blurb : (was.blurb || '')).slice(0, 200),
      done: was.done || false,
      date: was.date || '', note: was.note || '',
      private: !!was.private, at: was.at || '',
      custom: !!s.custom || !!was.custom,
    };
  });
  // a step that has gone should not still be queued
  t.pending = (Array.isArray(t.pending) ? t.pending : []).filter(k => seen.has(k));
  t.updatedAt = new Date().toISOString();
  await setSetting(key, t);
  res.json({ ok: true, tracker: t });
});

app.get('/api/tracker/extras', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  res.json({ ok: true, extras: TRACK_EXTRAS });
});

app.get('/api/tracker/mine', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const out = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value')
      .ilike('key', 'tracker:' + sess.agentId + ':%');
    (data || []).forEach(r => { if (r.value) out.push(r.value); });
  } catch (e) { console.error('[tracker] list failed:', e.message); }
  out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  res.json({ ok: true, trackers: out });
});

app.delete('/api/tracker/:id', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'tracker:' + sess.agentId + ':' + String(req.params.id || '');
  const t = await getSetting(key);
  if (t && t.token) {
    try { await supabase.from(KV_TABLE).delete().eq('key', 'trackerTok:' + t.token); } catch (e) {}
  }
  try { await supabase.from(KV_TABLE).delete().eq('key', key); } catch (e) {}
  res.json({ ok: true });
});

/* The client's view. No session — the token is the key. */
app.get('/api/track/:token', async (req, res) => {
  const token = String(req.params.token || '').replace(/[^a-f0-9]/gi, '');
  if (token.length < 20) return res.status(404).json({ error: 'Not found.' });
  const ptr = await getSetting('trackerTok:' + token);
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const t = await getSetting(ptr.key);
  if (!t) return res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true, tracker: trackerPublic(t) });
});

/* ---------- playbooks ----------
   Separate sequences per situation rather than one buyer drip and one seller
   drip. A person who has looked at seventeen houses should not get the same
   first message as somebody who filled in a form and left.

   Stored at settings:playbooks so a broker edits wording, timing and questions
   without anybody touching this file. These are the defaults it starts from.

   ⚠ Every question is one a person can answer in four words. That is the whole
   trick: "Local or relocating?" gets a reply; "Would you like to schedule a
   buyer consultation?" does not. */
const PLAYBOOK_DEFAULTS = [
  { id:'pb_prop', name:'Asked about one property', match:{ source:'listing' }, steps:[
    { d:0,  ch:'sms',   t:"Hey {first}, it's {agent} — glad you spotted {address}, that's a good one to be looking at.\n\nWhat caught your eye about it, and what else are you weighing it against? Tell me what you liked and I'll give you my honest read on whether it's the right fit, or whether there's something out there that suits you better." },
    { d:1,  ch:'email', s:'{address}', t:"Hi {first},\n\nThere's a fair bit about {address} that never makes the listing — what the building's actually like to live in, what those fees really cover, and what's sold nearby lately. We're happy to walk you through any of it.\n\nWhich of those would help most? And what else are you comparing it to?\n\nOne more so we know how best to help: how are you thinking of paying — cash, or financing? If financing, has a lender already put a number on it, or is that still to come? No judgment at all either way. It just changes how we'd write an offer and how quickly we'd need to move for you." },
    { d:3,  ch:'sms',   t:"{first} — so we only send you places worth your time: which areas are you considering, and which have you already ruled out? Happy to tell you what each stretch is actually like to live in if that helps." },
    { d:6,  ch:'task',  t:"Call them. Six days, no reply — a call gets through where texts don't. Open with what they've looked at since, not whether they're still looking." },
    { d:10, ch:'sms',   t:"{first} — what's the one thing a place absolutely has to have for you, and what makes that the dealbreaker? Knowing it saves us both a lot of wasted looking." },
    { d:18, ch:'email', s:'A few that are not just what came up first', t:"Hi {first},\n\nWe've pulled a few that aren't just whatever happened to come up first in the search — these are ones we'd actually point a friend at.\n\nBefore we send them over: what would you change about the ones you've seen so far? Tell us what's been missing and we'll aim better." },
    { d:30, ch:'sms',   t:"{first} — we've been sending these about a month now and we don't want to be the ones cluttering your inbox. What works better from here: as soon as one hits the market, a weekly summary, or only the real standouts?" },
  ]},
  { id:'pb_buyer', name:'New buyer, no property named', match:{ source:'new' }, steps:[
    { d:0,  ch:'sms',   t:"Hey {first}, it's {agent} with {brokerage}.\n\nWe're glad you're considering a move down to our slice of the coast — it's a good one, and we'd love to help you land in the right spot.\n\nWhat's bringing you this way: work, family, retirement, or just ready for a change? And where are you coming from? Whatever the reason, there's usually more we can help with than just finding the house." },
    { d:1,  ch:'sms',   t:"{first} — one more and then we'll get out of your way. Where's the budget landing: under $400k, $400\u2013500k, or $500k plus? And how are you thinking of paying — cash, or financing? If financing, has a lender already confirmed that number, or is that still on the list? Whichever it is, we can help." },
    { d:4,  ch:'email', s:'Where to actually look', t:"Hi {first},\n\nOne thing worth knowing early: the stretch from Fort Morgan to Orange Beach is really four or fix different markets, and the difference between them matters far more than people expect — price, crowds, rental rules, how it feels in February.\n\nTell us roughly what you're after and we'll tell you honestly which part fits. It's the sort of thing that's hard to work out from photos." },
    { d:8,  ch:'task',  t:"Call them. Open with what they're struggling to find, not whether they're still in the market." },
    { d:15, ch:'sms',   t:"{first} — what would have to line up for you to move on something? This year or someday, both are completely fine. It just changes what we send you, and how often." },
    { d:30, ch:'sms',   t:"{first}, we're about a month in — how often would you like to hear from us? As they come up, once a week, or only when something really fits? We'd rather get the pace right than have you tune us out." },
  ]},
  { id:'pb_seller', name:'Asked what their home is worth', match:{ source:'value' }, steps:[
    /* ⚠ Rewritten at the broker's instruction after he read it as a customer.
       The old line was: "Before I send you automated numbers that may or may not be
       right…". Two things wrong with it. It told the seller this brokerage sends
       automated numbers — he does not, he works every valuation by hand, and that is
       the single thing separating him from a Zestimate. And it read as put-upon, as
       though the enquiry were an interruption. The first line a seller reads should
       sound glad they asked. */
    { d:0,  ch:'sms',   t:"Hey {first}, it's {agent} — thanks for asking about {address}, happy to help.\n\nI work these up myself instead of running them through a calculator, so you'll get a number based on your place, not an average of the street.\n\nTwo things that'd help me get it right:\n\nWhat's the plan — are you thinking about selling, or mostly curious what it'd bring?\n\nAnd do you already have a number in your head for it? Tell me what you're thinking and I'll tell you straight whether I agree, or where I'd come out different and why." },
    { d:1,  ch:'email', s:'About {address}', t:"Hi {first},\n\nHappy to put a proper number together for you. An accurate one needs three things a computer has no way of knowing: what you've done to the place, when you'd want to move, and what you think it's worth.\n\nThat last one matters more than people expect. If you already have a figure in mind, tell us and we'll show you exactly what's behind ours — whether we land in the same place or not. Either way you'll know how the number was reached." },
    /* ⚠ Shouty capitals removed. It read as a sales gimmick in the middle of an
       otherwise plain conversation. */
    { d:4,  ch:'sms',   t:"{first} — would it help more to know what you'd actually walk away with after everything, rather than just a sale price? Happy to run that for you, no obligation." },
    { d:9,  ch:'task',  t:'Call them. Sellers convert on the phone far more than by email — and a valuation is an easy reason to ring.' },
    { d:16, ch:'sms',   t:"{first}, is selling still on your mind, or has it moved to a someday thing? Either is completely fine — we just don't want to keep sending you things you're not looking for." },
    { d:30, ch:'email', s:'What has sold near you', t:"Hi {first},\n\nHere's what has actually sold near {address} recently — worth having whether you sell this year or in five.\n\nWhat's changed on your end since we last spoke? Happy to update the number for you any time, no strings." },
  ]},
  { id:'pb_oh', name:'Signed in at an open house', match:{ source:'open-house' }, steps:[
    { d:0,  ch:'sms',   t:"Hey {first}, {agent} here — really glad you came by {address} today, thanks for taking the time.\n\nWhat'd you think of it? What worked for you, and what didn't? That tells us more about what to look for next than anything else, so be blunt — we won't take it personally." },
    { d:2,  ch:'email', s:'After {address}', t:"Hi {first},\n\nThanks again for coming through — it was good to have you.\n\nA couple of things and then we'll leave you to it. What would you change about the place? And what else have you seen that it's up against?\n\nAlso, if the right one did come up — would you be paying cash, or financing? And if financing, is a lender already lined up? Much better to sort that out now than when we're trying to move fast on something you love." },
    { d:7,  ch:'sms',   t:"{first} — a couple more have come up in that range and we thought of you. What did {address} get right that we should be matching, and what should we steer clear of?" },
    { d:14, ch:'task',  t:"Call them. Ask what they've seen since the open house and how it compared." },
    { d:30, ch:'sms',   t:"{first} — what would be most useful from here: everything in that range as it comes up, a weekly summary, or only the ones close to what you saw? Happy to go at whatever pace suits you." },
  ]},
  { id:'pb_quiet', name:'Registered, then nothing', match:{ source:'exit-intent' }, steps:[
    { d:0,  ch:'email', s:'Nothing to sign up for', t:"Hi {first},\n\nWelcome — glad to have you looking with us.\n\nYou asked to hear about new listings, so that's all we'll send. Nothing else, and you can stop them any time with one click.\n\nOne question so they're actually worth opening: what does the right place look like for you, and when would you like to be in it?" },
    { d:5,  ch:'sms',   t:"{first} — house or condo, and what makes that the right fit for you? Helps us send things worth opening instead of everything." },
    { d:12, ch:'sms',   t:"{first} — what's the plan looking like: this year, or doing your homework for later? Both are good reasons to be looking. And if the right one turned up next week, would you be paying cash, or would we want to get financing lined up first? Happy to point you at a couple of good local lenders either way." },
    { d:28, ch:'sms',   t:"{first} — we've been sending these a few weeks now. What works better for you: as soon as they hit the market, a daily digest, or one summary a week? We'd rather get it right than have you mute us." },
  ]},
  { id:'pb_back', name:'Went quiet, then came back', match:{ source:'reactivated' }, steps:[
    { d:0,  ch:'sms',   t:"Hey {first} — good to see you back on the site.\n\nWhat's changed since we last talked, or are you picking up where you left off? Either way we're glad you're still looking, and happy to help wherever you're at with it." },
    { d:2,  ch:'task',  t:'Call them. Somebody who comes back after months is worth a call the same week — something has changed on their end.' },
  ]},
  /* ---------- past day 30 ----------
     Everything above stops at day 30, which left the long-term nurture lane with
     nothing to send but conversation starters on repeat. These are the other job:
     a reason to be in the inbox when somebody is not transacting yet.

     Syndicated newsletters lose here. Big Macs and bathroom plants could come
     from any agent in the country. Insurance costs, what a specific building's
     fees actually cover, and what sold in it last month could only come from
     someone who works this coast — which is the whole point. */
  { id:'pb_nurture', name:'Long-term nurture — monthly, local', match:{ lane:'slow' }, steps:[
    { d:30,  ch:'email', s:'What insurance actually costs down here',
      t:"Hi {first},\n\nThe thing that catches most people out on this coast is not the price of the house, it is the insurance on it. Wind, flood and hail are usually three separate conversations, and the difference between a house a mile inland and one on the beach can be thousands a year.\n\nIf you want, tell me a street or a building and I will tell you roughly what people are paying there now.\n\n{agent}" },
    { d:60,  ch:'email', s:'What actually sold near you last month',
      t:"Hi {first},\n\nNot a market report with charts — just what actually changed hands around {city} recently and what it went for.\n\nAsking prices tell you what sellers hope for. Sold prices tell you what the market actually agreed to.\n\nWhich street or building do you want the sold list for, and how far back should I go?\n\n{agent}" },
    { d:90,  ch:'email', s:'Condo fees: what you are really buying',
      t:"Hi {first},\n\nTwo buildings on the same stretch of beach can have fees hundreds apart, and the higher one is sometimes the better deal — it depends entirely on what the fee covers and what the reserves look like.\n\nI keep notes on the buildings around here: what is included, what has gone up lately, and which ones have assessments coming.\n\nAny building you want the honest version on?\n\n{agent}" },
    { d:120, ch:'email', s:'Before hurricane season',
      t:"Hi {first},\n\nA short and genuinely useful one. Whether you own here or are still looking, these are the things worth sorting before the season: check your wind mitigation certificate is current, photograph the property inside and out, and know your deductible — hurricane deductibles are usually a percentage, not a flat number, and people are surprised by that at the worst moment.\n\nHappy to look yours over.\n\n{agent}" },
    { d:150, ch:'task', t:'Six months. Call them — not to sell, just to ask how the search is going.' },
    { d:180, ch:'email', s:'Fort Morgan, Gulf Shores or Orange Beach?',
      t:"Hi {first},\n\nPeople treat this as one beach. It is really five or six markets, and the difference matters more than most people expect — rental rules, traffic in season, how much house you get, how quiet it is in February.\n\nIf you tell me how you would actually use the place, I will tell you which stretch fits and which to skip.\n\n{agent}" },
    { d:240, ch:'email', s:'What rentals actually bring in',
      t:"Hi {first},\n\nIf a rental is any part of the plan, the numbers people quote are usually gross and the ones that matter are net — after management, fees, insurance, and the weeks you want it yourself.\n\nI can put real numbers on a specific building instead of the brochure version. Which one do you want me to run, and how many weeks a year would you keep it for yourself?\n\n{agent}" },
    { d:300, ch:'task', t:'Ten months. Worth a call to find out whether anything has changed.' },
    { d:365, ch:'email', s:'A year on — still worth keeping an eye out?',
      t:"Hi {first},\n\nIt has been about a year. I am still happy to keep watching for you, but I would rather ask than keep sending.\n\nStill worth it, or should I leave you be for a while?\n\n{agent}" },
  ]},

  { id:'pb_seller_slow', name:'Seller who is not ready yet', match:{ type:'seller' }, steps:[
    /* ⚠ Day 0 added so this can be used for somebody who has JUST asked what their
       home is worth and said they are only curious. Without it the sequence opened at
       day 30 and they heard nothing for a month after asking a direct question - the
       fastest way to look like a machine that ignored them. Answer today, no pitch,
       then leave them alone. */
    { d:0, ch:'email', s:'Your home\u2019s value — no pitch',
      t:"Hi {first},\n\nThanks for asking about {address}. You mentioned you're mostly curious rather than ready to sell, so I'll keep this short.\n\nI work these up by hand, so you'll get a number based on your place, not an average of the street.\n\nTwo things would help. What's the plan if the number came back higher than you expected — does that change anything, or is it still a someday? And do you already have a figure in mind? Tell me what you're thinking and I'll tell you straight whether I agree or where I'd differ.\n\nAnything a calculator would miss helps too — work you've had done, the view, anything unusual about the lot.\n\nNo timeline, no pressure. Curious is a perfectly good reason to ask.\n\n{agent}" },
    { d:30, ch:'email', s:'No rush — but here is what your street is doing',
      t:"Hi {first},\n\nNo pitch. You asked what the place was worth, and things have moved since.\n\nHere is what has sold near you and how long each took. If you are still a year out, that is fine — this is just so the number in your head stays roughly right.\n\n{agent}" },
    { d:90, ch:'email', s:'The three things that move the number most',
      t:"Hi {first},\n\nWhen you do sell, most of the difference comes down to three things: how it photographs, what the first week of pricing looks like, and whether the obvious objection is dealt with before anyone raises it.\n\nNone of that costs much if it is done early. Happy to walk through yours whenever.\n\n{agent}" },
    { d:180, ch:'task', t:'Six months since the valuation. Call and ask how the plan is looking.' },
    { d:270, ch:'email', s:'Still thinking about it?',
      t:"Hi {first},\n\nJust checking whether selling is still on the table. If the timing has moved, tell me roughly when and I will stop guessing.\n\n{agent}" },
  ]},

  { id:'pb_snowbird', name:'Snowbird — back in season', match:{ tag:'snowbird' }, steps:[
    { d:30,  ch:'email', s:'Quiet season is the good season to buy',
      t:"Hi {first},\n\nCounterintuitive one: the stretch between November and February is usually when the better deals happen here. Less competition, sellers who have sat through a season, and you get to see the place when it is quiet rather than when it is at its best.\n\nWorth a look while you are down?\n\n{agent}" },
    { d:120, ch:'task', t:'Season is coming. Call before they book the trip, not after.' },
    { d:150, ch:'email', s:'Want me to line a few up for when you are down?',
      t:"Hi {first},\n\nIf you are heading down this season, tell me the dates and roughly what you want to see and I will have a handful lined up rather than you spending the first two days working out where to look.\n\n{agent}" },
  ]},

  { id:'pb_sphere', name:'Past client — stay in touch', match:{ type:'client' }, steps:[
    { d:90,  ch:'task', t:'Three months in. Call — ask about the house, not about referrals.' },
    { d:180, ch:'email', s:'How is the place treating you?',
      t:"Hi {first},\n\nNo agenda. Just wondering how the place is treating you and whether anything needs sorting.\n\nIf you ever need a name for anything — roofer, insurance, someone to look at the deck — I keep a list of people I would actually use myself.\n\n{agent}" },
    { d:365, ch:'email', s:'A year in {city}',
      t:"Hi {first},\n\nA year since you closed. Values around you have moved, so here is where things stand if you are curious — no pitch attached.\n\n{agent}" },
  ]},
];

/* ---------- lead scoring ----------
   A number between 0 and 100 built from things the lead actually did, not a
   prediction. Every point is traceable to an event, which is why the agent alert
   can say WHY somebody went hot rather than just that they did.

   ⚠ The score never sends anything on its own. It sorts the list and it decides
   when to fetch a human. Automation starts conversations; agents have them. */
const SCORE_EVENTS = {
  sms_reply:        { pts: 15, why: 'replied to a text' },
  email_reply:      { pts: 15, why: 'replied to an email' },
  showing_request:  { pts: 30, why: 'asked to see a property' },
  agent_call_req:   { pts: 30, why: 'asked to speak to someone' },
  seller_definite:  { pts: 25, why: 'has definite plans to sell' },
  timeline_90:      { pts: 20, why: 'moving within 90 days' },
  financing:        { pts: 15, why: 'mentioned financing or pre-approval' },
  article_click:    { pts:  6, why: 'read something we sent' },
  /* ⚠ Between 'asked to see a property' (30) and 'has definite plans to sell'
     (25). Opening a valuation of your own house is not casual reading. */
  cma_open:         { pts: 22, why: 'opened the valuation of their home' },
  /* ⚠ Below cma_open. Watching a video you were sent is real interest, but opening a
     valuation of your own house is a stronger signal than watching a walkthrough. */
  video_play:       { pts: 14, why: 'watched a video we sent' },
  favorited:        { pts:  8, why: 'saved a property' },
  visits_multi:     { pts:  8, why: 'been back to the site several times' },
  repeat_view:      { pts:  5, why: 'looked at the same property again' },
  email_open:       { pts:  2, why: 'opened an email' },
  form_again:       { pts: 10, why: 'filled in another form' },
};

const SCORE_BANDS = [
  { at: 80, key: 'priority', label: 'Needs you now' },
  { at: 60, key: 'hot',      label: 'Hot' },
  { at: 40, key: 'warm',     label: 'Warm' },
  { at: 20, key: 'engaged',  label: 'Engaged' },
  { at:  0, key: 'nurture',  label: 'Nurture' },
];

function scoreBand(n){
  return SCORE_BANDS.find(b => n >= b.at) || SCORE_BANDS[SCORE_BANDS.length - 1];
}

/* Quiet for a long time should cost something, or every old lead eventually
   looks hot. Decays after three weeks of nothing, floored so it never inverts. */
function scoreDecay(lastActivity){
  if (!lastActivity) return 0;
  const days = Math.floor((Date.now() - new Date(lastActivity).getTime()) / 86400000);
  if (days < 21) return 0;
  return Math.min(30, Math.floor((days - 21) / 7) * 5);
}

function leadScore(lead){
  const events = Array.isArray(lead.events) ? lead.events : [];
  const raw = events.reduce((a, e) => a + ((SCORE_EVENTS[e.k] || {}).pts || 0), 0);
  const n = Math.max(0, Math.min(100, raw - scoreDecay(lead.lastActivity)));
  return { score: n, band: scoreBand(n) };
}

/* The sentence the agent actually reads. Built from the highest-value events, so
   it says what changed rather than that something did. */
function scoreWhy(lead, limit){
  const events = (Array.isArray(lead.events) ? lead.events : [])
    .slice().reverse()
    .filter((e, i, a) => a.findIndex(x => x.k === e.k) === i)
    .sort((a, b) => ((SCORE_EVENTS[b.k]||{}).pts||0) - ((SCORE_EVENTS[a.k]||{}).pts||0))
    .slice(0, limit || 3);
  return events.map(e => (SCORE_EVENTS[e.k] || {}).why).filter(Boolean);
}

app.get('/api/playbooks', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const saved = await getSetting('settings:playbooks');
  res.json({ ok: true, playbooks: Array.isArray(saved) && saved.length ? saved : PLAYBOOK_DEFAULTS,
             usingDefaults: !(Array.isArray(saved) && saved.length) });
});

app.post('/api/playbooks', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Only the broker can change these.' });
  const list = Array.isArray((req.body || {}).playbooks) ? req.body.playbooks : null;
  if (!list) return res.status(400).json({ error: 'Nothing given.' });
  if (!await mustSet(res, 'settings:playbooks', list.slice(0, 40))) return;
  console.log(`[playbooks] ${sess.name} saved ${list.length}`);
  res.json({ ok: true });
});

app.post('/api/lead/:id/event', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'lead:' + String(req.params.id || '');
  const lead = await getSetting(key);
  if (!lead) return res.status(404).json({ error: 'Lead not found.' });
  if (!isStaff(sess) && lead.assignedAgentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not permitted.' });
  }
  const k = String((req.body || {}).event || '');
  if (!SCORE_EVENTS[k]) return res.status(400).json({ error: 'Unknown event.' });

  lead.events = Array.isArray(lead.events) ? lead.events : [];
  /* ⚠ `by` is who actually did it. Without it an event cannot be attributed, so a
     per-agent goal has nothing to count — every event in this system was anonymous
     until now. Older events have no `by`; anything counting them falls back to the
     lead's assigned agent, which is right often enough and honest about being a
     fallback. */
  lead.events.push({ k, at: new Date().toISOString(), by: sess.agentId || '',
    note: String((req.body||{}).note || '').slice(0,200) });
  lead.lastActivity = new Date().toISOString();

  /* A reply means a person is talking. This used to set drip.stopped and end the
     sequence for good, which quietly dropped leads out of the system — against
     the rule that nothing ever stops unless an agent or the client says so.
     It now moves them to the 'conversation' lane: no canned email while the
     agent is mid-conversation, but listing alerts keep running and the lead is
     still on a plan the moment the agent hands them back. */
  if (k === 'sms_reply' || k === 'email_reply' || k === 'showing_request' || k === 'agent_call_req') {
    lead.humanTakeover = new Date().toISOString();
  }

  const { score, band } = leadScore(lead);
  lead.score = score; lead.band = band.key;
  try { laneApply(lead, Date.now()); } catch (e) { console.error('[lane]', e.message); }
  await setSetting(key, lead);
  res.json({ ok: true, score, band, why: scoreWhy(lead) });
});

/* ---------- saved searches ----------
   An agent sets up what a lead is looking for once. New listings that match are
   emailed at whatever pace the lead wants. The lead can change that pace or stop
   entirely from a link in every message, without anybody's help.

   Runs off the same tick as the follow-up sequences — no scheduler on this host. */
/* ⚠ IDX ATTRIBUTION — MANDATORY, NOT COSMETIC.
   Any listing shown or sent that is not our own must name the brokerage that
   listed it. This is a condition of the MLS/IDX licence, and displaying other
   firms' inventory without it is the kind of thing that costs feed access.
   Every surface that renders a listing goes through this. */
/* ⚠ FIRM ONLY, and kept word-for-word identical to listingCredit() in
   index.html — an alert email and the card it links to must not credit the same
   listing differently. An earlier build added the agent name and a phone number
   from a literal reading of s.18.3.4 and s.18.2.12; three live Baldwin County
   IDX sites were then checked and all three show the firm alone, so that is what
   both copies do. The reasoning is written out in full in index.html. */
/* Every photograph the feed gave for a record, in order, de-duplicated.
   Shared so the shared-list page and the single-listing page cannot drift apart
   over which pictures a home has. */
function listingPhotos(r, max, fallback) {
  const out = [];
  const m = Array.isArray(r && r.Media) ? r.Media : [];
  for (const item of m) {
    if (!item) continue;
    const u = typeof item === 'string' ? item
      : (item.MediaURL || item.MediaUrl || item.Uri1600 || item.Uri1024
         || item.Uri800 || item.Uri640 || item.url || '');
    if (u && /^https?:/i.test(u) && !out.includes(u)) out.push(u);
    if (out.length >= (max || 9)) break;
  }
  if (!out.length && fallback) out.push(fallback);
  return out;
}

/* ⚠ A RENTAL IS NOT FOR SALE. The feed carries Residential Lease and Commercial
   Lease next to everything else, and the public search added no PropertyType
   clause at all unless somebody picked one — so a plain search for homes handed
   back rentals mixed in with them, and they travelled on into a list of homes
   the broker shared with a buyer.
   Matched on the ending rather than a fixed list of two, so Land Lease or any
   other lease type the feed starts sending is covered without another release. */
function isLeaseType(t) {
  const s = String(t || '').trim().toLowerCase();
  return s.endsWith('lease') || s.endsWith('rental');
}

/* ⚠ FOR A LISTING SOMEBODY HAS OPENED, NOT FOR A CARD. Baldwin REALTORS IDX
   18.3.4 requires the listing AGENT on every listing displayed, and 18.2.12 the
   listing firm together with the listing participant's email or phone, in a
   typeface "not smaller than the median used in the display of listing data".
   The old credit named the office alone, at 11.5px against 14.5px of facts.

   Three lines, in the broker's own layout:
       Listed by:
       Jimmy Thies 251-229-3216,
       Avani & Co RE Southern Sands

   listingCredit() below is untouched and still feeds the cards — "you can adjust
   the listing office info but not under the main search. leave it alone."
   ⚠ Shown for our own listings too: 18.3.4 says all listings, and the example he
   gave is his own name against his own firm. */
function listingCreditFull(r) {
  if (!r) return '';
  const agent = String(r.ListAgentFullName || '').trim();
  const office = String(r.ListOfficeName || '').trim();
  const phone = ['ListAgentPreferredPhone', 'ListAgentDirectPhone', 'ListAgentMobilePhone',
                 'ListAgentOfficePhone', 'ListOfficePhone']
    .map(k => String(r[k] || '').trim()).find(Boolean) || '';
  const email = String(r.ListAgentEmail || r.ListOfficeEmail || '').trim();
  const reach = phone || email;
  const who = [agent, reach].filter(Boolean).join(' ');
  const lines = [];
  if (who) lines.push(who + (office ? ',' : ''));
  if (office) lines.push(office);
  if (!lines.length) return '';
  return 'Listed by:\n' + lines.join('\n');
}

function listingCredit(r) {
  const office = String((r && (r.ListOfficeName || r.listOfficeName)) || '').trim();
  if (!office) return '';
  if (office.toLowerCase() === String(BROKERAGE_NAME).toLowerCase()) return '';
  return 'Listed by: ' + office;
}

function searchFilter(c){
  const parts = [ACTIVE_ONLY];
  const esc = v => String(v).replace(/'/g, "''");
  // several towns reads as "any of these", not "all of these"
  if (Array.isArray(c.cities) && c.cities.length) {
    parts.push('(' + c.cities.map(t => `contains(City,'${esc(t)}')`).join(' or ') + ')');
  } else if (c.city) {
    parts.push(`contains(City,'${esc(c.city)}')`);
  }
  if (c.minPrice) parts.push(`ListPrice ge ${Number(c.minPrice)}`);
  if (c.maxPrice) parts.push(`ListPrice le ${Number(c.maxPrice)}`);
  if (c.beds)     parts.push(`BedroomsTotal ge ${Number(c.beds)}`);
  if (c.baths)    parts.push(`BathroomsTotalInteger ge ${Number(c.baths)}`);
  if (c.type)     parts.push(`PropertyType eq '${esc(c.type)}'`);
  if (c.waterfront) parts.push('WaterfrontYN eq true');
  /* ⚠ Everything below was collected by the form and then ignored here, so the
     alert a client received was looser than the one the agent set up. */
  if (c.pool)     parts.push('PoolPrivateYN eq true');
  if (c.view)     parts.push('ViewYN eq true');
  if (c.newConstruction) parts.push('NewConstructionYN eq true');
  if (c.noHoa)    parts.push('AssociationYN eq false');
  if (c.garage)   parts.push(`GarageSpaces ge ${Number(c.garage)}`);
  if (c.stories)  parts.push(`StoriesTotal ge ${Number(c.stories)}`);
  if (c.acres)    parts.push(`LotSizeAcres ge ${Number(c.acres)}`);
  if (c.sqft)     parts.push(`LivingArea ge ${Number(c.sqft)}`);
  if (c.maxSqft)  parts.push(`LivingArea le ${Number(c.maxSqft)}`);
  if (c.yearBuilt) parts.push(`YearBuilt ge ${Number(c.yearBuilt)}`);
  if (c.maxHoa)   parts.push(`AssociationFee le ${Number(c.maxHoa)}`);
  if (c.since)    parts.push(`OnMarketDate gt ${c.since}`);
  return parts.join(' and ');
}

function searchLabel(c){
  const bits = [];
  if (Array.isArray(c.cities) && c.cities.length) bits.push(c.cities.join(' or '));
  else if (c.city) bits.push(c.city);
  if (c.beds) bits.push(c.beds + '+ bed');
  if (c.baths) bits.push(c.baths + '+ bath');
  if (c.minPrice || c.maxPrice) {
    const f = n => '$' + Number(n).toLocaleString();
    bits.push(c.minPrice && c.maxPrice ? f(c.minPrice) + '\u2013' + f(c.maxPrice)
      : c.maxPrice ? 'under ' + f(c.maxPrice) : 'over ' + f(c.minPrice));
  }
  if (c.waterfront) bits.push('waterfront');
  if (c.pool) bits.push('pool');
  if (c.view) bits.push('a view');
  if (c.newConstruction) bits.push('new build');
  if (c.noHoa) bits.push('no HOA');
  if (c.sqft) bits.push(c.sqft.toLocaleString() + '+ sq ft');
  if (c.acres) bits.push(c.acres + '+ acres');
  if (c.type) bits.push(c.type);
  return bits.join(' \u00b7 ') || 'anything new';
}

async function searchRun(criteria, sinceISO){
  if (!mlsConfigured()) return [];
  const c = Object.assign({}, criteria, { since: sinceISO });
  try {
    /* ⚠ Ordered by OnMarketDate, not ModificationTimestamp — this answers "what
       came on the market since last time", so mlsQuery's default ordering is
       overridden here and the merge re-sorts on the same field below.

       ⚠ Returns [] when every feed fails, exactly as before. A failed alert run
       must look like "nothing new", never like a broken list of listings, because
       the caller stamps whatever comes back as already-sent. */
    const r = await mlsQuery({
      filter: searchFilter(c), top: 12, skip: 0,
      orderby: 'OnMarketDate desc',
      count: false,
    });
    /* ⚠ The same rental leak, on the path that sends email. A saved search with
       no property type set added no PropertyType clause, so the alert a buyer
       received could carry rentals — worse here than on the search page, because
       nobody is standing there to notice. A saved search for leases still gets
       them. */
    let rows = r.value || [];
    if (!isLeaseType(c.type)) rows = rows.filter(x => !isLeaseType(x.PropertyType));
    return rows.slice().sort((a, b) =>
      new Date(b.OnMarketDate || 0) - new Date(a.OnMarketDate || 0)).slice(0, 12);
  } catch (e) { console.error('[search] failed:', e.message); return []; }
}

function searchToken(id){
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('search:' + id).digest('hex').slice(0, 24);
}

app.post('/api/search', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const clean = v => String(v == null ? '' : v).slice(0, 90).trim();
  const num = v => { const n = Number(v); return isFinite(n) && n > 0 ? Math.round(n) : ''; };
  const id = 'ss_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  /* ⚠ This used to keep seven fields and silently drop everything else. The form
     collects pool, garage, stories, acres, sq ft, year built, HOA and the rest,
     posts them correctly, and they were thrown away here — so an alert set up for
     a pool home under $650k sent the client anything under $650k. Every field the
     form can collect is persisted now, and searchFilter() honors all of them. */
  const criteria = {
    city: clean(b.city), type: clean(b.type),
    minPrice: num(b.minPrice), maxPrice: num(b.maxPrice),
    beds: num(b.beds), baths: num(b.baths),
    waterfront: !!b.waterfront, pool: !!b.pool,
    view: !!b.view, newConstruction: !!b.newConstruction, noHoa: !!b.noHoa,
    garage: num(b.garage), stories: num(b.stories),
    acres: num(b.acres), sqft: num(b.sqft), maxSqft: num(b.maxSqft),
    yearBuilt: num(b.yearBuilt), maxHoa: num(b.maxHoa),
  };
  // multi-town: the form lets them add as many as they like
  if (Array.isArray(b.cities) && b.cities.length) {
    criteria.cities = b.cities.map(clean).filter(Boolean).slice(0, 12);
    if (!criteria.city) criteria.city = criteria.cities[0];
  }
  const rec = {
    id, agentId: sess.agentId, agentName: sess.name || '', agentEmail: sess.email || '',
    leadId: clean(b.leadId), name: clean(b.name), email: clean(b.email),
    pace: ['instant','daily','weekly','paused'].includes(b.pace) ? b.pace : 'daily',
    criteria,
    lastSent: new Date().toISOString(),
    sentKeys: [],
    createdAt: new Date().toISOString(),
  };
  if (!rec.email) return res.status(400).json({ error: 'An email address, at least.' });
  if (!await mustSet(res, 'savedSearch:' + sess.agentId + ':' + id, rec)) return;
  if (!await mustSet(res, 'ssTok:' + searchToken(id),
        { key: 'savedSearch:' + sess.agentId + ':' + id })) return;
  console.log(`[search] ${sess.name} set up "${searchLabel(rec.criteria)}" for ${rec.name || rec.email}`);
  res.json({ ok: true, search: rec });
});

/* ==================== PUBLIC ALERT SIGN-UP (server 110) ====================
   The gap this closes: the public "Set up listing alerts" button created a LEAD and
   nothing else. No saved search was ever written, so nobody who asked for alerts on
   the public site ever received one until an agent noticed and built it by hand. The
   alert engine, the criteria fields fixed in v210 and the matching in searchFilter()
   were all sitting there with no public door to them.

   ⚠ This is the only unauthenticated route that writes a savedSearch record, so it
   validates hard and rate-limits by IP. Everything it writes is owned by a real
   agent, resolved server-side from the slug — the visitor does not get to name an
   owner, they get to name the agent whose link they arrived on. */

const QUIZ_IPS = new Map();
const QUIZ_CAP = 8;                       // per IP per hour
function quizRateOk(ip) {
  const hour = Math.floor(Date.now() / 3600000);
  const key = hour + ':' + ip;
  const n = (QUIZ_IPS.get(key) || 0) + 1;
  QUIZ_IPS.set(key, n);
  if (QUIZ_IPS.size > 2000) {
    for (const k of QUIZ_IPS.keys()) if (!k.startsWith(hour + ':')) QUIZ_IPS.delete(k);
  }
  return n <= QUIZ_CAP;
}

/* Timeline is the single most useful thing a quiz collects, so it decides the lane
   rather than sitting in a notes field. The lane engine then runs its own rules from
   there — this only sets the starting point. */
function laneFromTimeline(t) {
  if (t === 'now' || t === 'ready') return 'fast';
  if (t === 'soon') return 'steady';
  return 'slow';
}


/* ==================== EDITABLE QUIZ (server 113) ====================
   The broker asked to add and edit the questions. Fair housing is the reason this
   needs a gate rather than a plain text box: a public form is exactly where steering
   language does damage, and it does damage under the brokerage's licence.

   ⚠ The gate is a WARNING, not a veto. The broker knows fair housing and asked to be
   shown flags and allowed to confirm — so a flagged save is refused ONCE, returns
   what tripped and why, and goes through on a second request carrying acknowledged.
   Every acknowledged flag is logged with who confirmed it and when, because the value
   of the log is that it exists if anyone ever asks.

   ⚠ Nothing here can change the ANSWER SHAPES the rest of the system depends on.
   `key` is fixed to the known set: rewriting a key to something searchFilter() has
   never heard of would produce an alert quietly matching nothing. Wording is the
   broker's; plumbing is not. */

const QUIZ_KEYS = {
  buy:  ['cities', 'type', 'maxPrice', 'beds', 'musts', 'timeline'],
  sell: ['address', 'ptype', 'timeline', 'situation'],
};

async function quizConfig() {
  const saved = await getSetting('settings:quizConfig');
  return (saved && saved.buy && saved.sell) ? saved : null;   // null = client defaults
}

/* Public. The quiz itself has to read this before anybody has signed in. */
app.get('/api/quiz-config', async (req, res) => {
  res.json({ ok: true, config: await quizConfig() });
});

app.post('/api/quiz-config', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });

  const b = req.body || {};
  const cfg = b.config || {};
  const clean = (v, n) => String(v == null ? '' : v).slice(0, n).trim();

  const out = {};
  for (const path of ['buy', 'sell']) {
    const allowed = QUIZ_KEYS[path];
    const steps = Array.isArray(cfg[path]) ? cfg[path] : [];
    out[path] = steps.slice(0, 10).map(s => {
      const step = {
        key: allowed.includes(s.key) ? s.key : allowed[0],
        kind: ['one', 'multi', 'text'].includes(s.kind) ? s.kind : 'one',
        title: clean(s.title, 120),
        sub: clean(s.sub, 240),
        two: !!s.two,
      };
      if (step.kind === 'text') {
        step.fields = (Array.isArray(s.fields) ? s.fields : []).slice(0, 3)
          .map(f => ({ k: clean(f.k, 24) || 'address', l: clean(f.l, 60), ph: clean(f.ph, 90) }));
      } else {
        step.opts = (Array.isArray(s.opts) ? s.opts : []).slice(0, 14).map(o => ({
          v: (typeof o.v === 'number') ? o.v : clean(o.v, 60),
          l: clean(o.l, 90),
          d: clean(o.d, 120),
        })).filter(o => o.l);
      }
      return step;
    }).filter(s => s.title);
  }
  if (!out.buy.length || !out.sell.length) {
    return res.status(400).json({ error: 'Each path needs at least one question.' });
  }

  /* Every word that will appear on a public form, checked in one pass. */
  const flags = [];
  const look = (where, text) => {
    fhScan(text).forEach(h => flags.push({ where, phrase: h.phrase, why: h.why }));
  };
  ['buy', 'sell'].forEach(path => {
    out[path].forEach((s, i) => {
      const at = `${path} \u00b7 question ${i + 1}`;
      look(at + ' \u00b7 title', s.title);
      look(at + ' \u00b7 note', s.sub);
      (s.opts || []).forEach(o => { look(at + ' \u00b7 answer', o.l); look(at + ' \u00b7 answer note', o.d); });
      (s.fields || []).forEach(f => look(at + ' \u00b7 field', f.l + ' ' + f.ph));
    });
  });

  if (flags.length && b.acknowledged !== true) {
    console.warn(`[quiz-config] refused once for ${sess.name || sess.agentId}: `
      + flags.map(f => `"${f.phrase}" (${f.why})`).join(', '));
    return res.status(409).json({ error: 'fairhousing', flags });
  }

  const record = {
    ...out,
    updatedAt: new Date().toISOString(),
    updatedBy: sess.name || sess.agentId,
    /* ⚠ Kept on the record, not just in the log. If it is ever asked who approved
       wording that got flagged, the answer is on the thing itself. */
    acknowledgedFlags: flags.length ? flags : undefined,
  };
  await setSetting('settings:quizConfig', record);
  if (flags.length) {
    console.warn(`[quiz-config] SAVED WITH ${flags.length} ACKNOWLEDGED FLAG(S) by `
      + `${record.updatedBy}: ` + flags.map(f => `"${f.phrase}" (${f.why})`).join(', '));
  } else {
    console.log(`[quiz-config] saved clean by ${record.updatedBy}`);
  }
  res.json({ ok: true, flags });
});

/* Back to the built-in questions, for when an edit has gone wrong. */
app.post('/api/quiz-config/reset', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  /* ⚠ Same trap as the CMA delete: setSetting(key, null) upserts a null rather than
     removing the row, and if that is rejected the failure is swallowed and the reset
     silently does nothing. Real delete, error checked. */
  try {
    const { error } = await supabase.from(KV_TABLE).delete().eq('key', 'settings:quizConfig');
    if (error) {
      console.error('[quiz-config] reset FAILED:', error.message);
      return res.status(500).json({ error: 'Could not reset those.' });
    }
  } catch (e) {
    console.error('[quiz-config] reset FAILED:', e.message);
    return res.status(500).json({ error: 'Could not reset those.' });
  }
  console.log(`[quiz-config] reset to defaults by ${sess.name || sess.agentId}`);
  res.json({ ok: true });
});

app.post('/api/alert-signup', async (req, res) => {
  if (!requireSupabase(res)) return;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (!quizRateOk(ip)) return res.status(429).json({ error: 'Too many sign-ups from here just now.' });

  const b = req.body || {};
  const clean = v => String(v == null ? '' : v).slice(0, 90).trim();
  const num = v => { const n = Number(v); return isFinite(n) && n > 0 ? Math.round(n) : ''; };

  const email = clean(b.email).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return res.status(400).json({ error: 'That email address does not look right.' });
  }
  /* ⚠ Consent is not decoration. The disclosure the visitor ticked is on the form;
     refusing without it here is what makes the record defensible later. */
  if (b.consent !== true) return res.status(400).json({ error: 'We need the consent box ticked.' });

  /* Owner is resolved from the slug on the server. A visitor who arrived on an
     agent's link belongs to that agent; otherwise the qualifying broker. */
  let owner = null;
  try {
    const { data } = await supabase.from('agents').select('id,name,email,role,active').order('name');
    const list = (data || []).filter(a => a.active !== false);
    const slug = clean(b.agentSlug);
    if (slug) owner = list.find(a => slugify(a.name) === slugify(slug)) || null;
    if (!owner) owner = list.find(a => a.role === 'broker') || list[0] || null;
  } catch (e) { return res.status(500).json({ error: 'Could not read the roster.' }); }
  if (!owner) return res.status(503).json({ error: 'No agent is set up to receive this yet.' });

  const c = b.criteria || {};
  const criteria = {
    city: clean(c.city), type: clean(c.type),
    minPrice: num(c.minPrice), maxPrice: num(c.maxPrice),
    beds: num(c.beds), baths: num(c.baths),
    waterfront: !!c.waterfront, pool: !!c.pool,
    view: !!c.view, newConstruction: !!c.newConstruction, noHoa: !!c.noHoa,
    garage: num(c.garage), stories: num(c.stories),
    acres: num(c.acres), sqft: num(c.sqft), maxSqft: num(c.maxSqft),
    yearBuilt: num(c.yearBuilt), maxHoa: num(c.maxHoa),
  };
  if (Array.isArray(c.cities) && c.cities.length) {
    criteria.cities = c.cities.map(clean).filter(Boolean).slice(0, 12);
    if (!criteria.city) criteria.city = criteria.cities[0];
  }
  /* Nothing to match on means an alert that mails them the whole MLS every morning.
     Better to take the lead and let a person set the search. */
  const hasSomething = criteria.city || (criteria.cities || []).length || criteria.maxPrice
    || criteria.beds || criteria.type;
  if (!hasSomething) return res.status(400).json({ error: 'Tell us at least a town or a budget.' });

  const id = 'ss_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  const rec = {
    id, agentId: owner.id, agentName: owner.name || '', agentEmail: owner.email || '',
    leadId: clean(b.leadId), name: clean(b.name), email,
    pace: ['instant', 'daily', 'weekly'].includes(b.pace) ? b.pace : 'daily',
    criteria,
    source: 'quiz',
    consentAt: new Date().toISOString(),
    consentIp: ip.slice(0, 45),
    lastSent: new Date().toISOString(),
    sentKeys: [],
    createdAt: new Date().toISOString(),
  };
  if (!await mustSet(res, 'savedSearch:' + owner.id + ':' + id, rec)) return;
  if (!await mustSet(res, 'ssTok:' + searchToken(id),
        { key: 'savedSearch:' + owner.id + ':' + id })) return;
  console.log(`[quiz] alert "${searchLabel(criteria)}" for ${rec.name || email} \u2192 ${owner.name}`);

  /* Fire and forget, same rule as the open-house sign-in: a mail failure must not
     fail the sign-up, because the record is already saved and it is the record that
     matters. */
  try {
    if (mailer && owner.email) {
      mailer.sendMail({
        to: owner.email,
        subject: `New alert sign-up — ${rec.name || email}`,
        text: `${rec.name || '(no name)'} just set up listing alerts from the site.\n\n`
            + `Looking for: ${searchLabel(criteria)}\n`
            + `Email: ${email}\n`
            + (clean(b.phone) ? `Phone: ${clean(b.phone)}\n` : '')
            + `\nThey will start receiving matches ${rec.pace}.\n`,
      }).catch(e => console.error(`[quiz] agent notice FAILED for ${owner.email}:`, e.message));
    }
  } catch (e) {}

  res.json({ ok: true, searchId: id, assignedTo: owner.name || '', label: searchLabel(criteria) });
});

app.get('/api/search/mine', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const out = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value')
      .ilike('key', 'savedSearch:' + sess.agentId + ':%');
    (data || []).forEach(r => { if (r.value) out.push(Object.assign({ label: searchLabel(r.value.criteria || {}) }, r.value)); });
  } catch (e) {}
  res.json({ ok: true, searches: out });
});

app.delete('/api/search/:id', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'savedSearch:' + sess.agentId + ':' + String(req.params.id || '');
  const rec = await getSetting(key);
  if (rec) {
    try { await supabase.from(KV_TABLE).delete().eq('key', 'ssTok:' + searchToken(rec.id)); } catch (e) {}
    try { await supabase.from(KV_TABLE).delete().eq('key', key); } catch (e) {}
  }
  res.json({ ok: true });
});

/* A preview so the agent sees what the lead will get before anything is sent. */
app.post('/api/search/preview', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const rows = await searchRun({
    city: b.city, type: b.type, minPrice: b.minPrice, maxPrice: b.maxPrice,
    beds: b.beds, baths: b.baths, waterfront: b.waterfront,
  }, since);
  res.json({ ok: true, count: rows.length, label: searchLabel(b),
    sample: rows.slice(0, 5).map(r => ({
      key: r.ListingKey, address: r.UnparsedAddress || '', city: r.City || '',
      price: r.ListPrice || 0, beds: r.BedroomsTotal || 0, baths: r.BathroomsTotalInteger || 0,
    })) });
});

/* The exact email the lead would receive, so the agent sees it before it sends.
   A preview that only lists addresses is not a preview of an email. */
app.post('/api/search/preview-email', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const rows = await searchRun(b, since);
  const origin = `${req.protocol}://${req.get('host')}`;
  const name = String(b.name || 'there').trim().split(/\s+/)[0] || 'there';
  const label = searchLabel(b);

  const items = rows.slice(0, 6).map(r => ({
    price: r.ListPrice ? '$' + Number(r.ListPrice).toLocaleString() : 'Price on request',
    address: r.UnparsedAddress || 'Address on request',
    city: r.City || '',
    beds: r.BedroomsTotal || null,
    baths: r.BathroomsTotalInteger || null,
    link: `${origin}/?listing=${encodeURIComponent(r.ListingKey || '')}`,
    credit: listingCredit(r),
  }));

  /* ⚠ The preview renders the SAME builder the send uses, so what the agent
     approves is literally the email. A preview that drifts from the send is
     worse than no preview. */
  const previewHtml = listingEmailHtml({
    first: name,
    intro: `New since I last wrote, matching ${label}.`,
    rows: rows.slice(0, 6),
    origin,
    agentName: sess.name || '',
    agentSlug: slugify(sess.name || ''),
    unsub: `${origin}/`,
    more: rows.length > 6 ? `Plus ${rows.length - 6} more — reply and I will send them over.` : '',
  });

  res.json({ ok: true, count: rows.length, label, html: previewHtml,
    subject: rows.length === 1 ? `One new listing — ${label}`
           : `${rows.length} new listings — ${label}`,
    greeting: `Hi ${name},`,
    intro: `New since I last wrote, matching ${label}:`,
    items,
    signoff: `Want to see any of them? Just reply.`,
    from: `${sess.name || ''}\n${BROKERAGE_NAME}\n${BROKERAGE_PHONE}\n${BROKERAGE_ADDRESS}`,
    footer: 'Too many of these, or not enough? Change how often you hear from us, or stop them altogether.',
    /* Said plainly, because the criteria are matched against whatever the MLS
       chose to fill in, and that is not always complete. */
    disclaimer: 'These come straight from the MLS feed. We match your criteria as closely as '
      + 'the data allows, but MLS records are entered by many different offices and are not '
      + 'always complete — so an occasional listing may not fit, or a good one may be missed. '
      + 'Always worth asking us.',
  });
});

/* The lead's own controls. No login — the token in their email is the key. */
app.get('/api/feed/:token', async (req, res) => {
  const ptr = await getSetting('ssTok:' + String(req.params.token || '').replace(/[^a-f0-9]/gi, ''));
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  if (!rec) return res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true, name: rec.name, pace: rec.pace,
    label: searchLabel(rec.criteria), agentName: rec.agentName, brokerage: BROKERAGE_NAME });
});

app.post('/api/feed/:token', async (req, res) => {
  const ptr = await getSetting('ssTok:' + String(req.params.token || '').replace(/[^a-f0-9]/gi, ''));
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  if (!rec) return res.status(404).json({ error: 'Not found.' });
  const pace = String((req.body || {}).pace || '');
  if (!['instant','daily','weekly','paused'].includes(pace)) {
    return res.status(400).json({ error: 'Unknown setting.' });
  }
  rec.pace = pace;
  await setSetting(ptr.key, rec);
  console.log(`[search] ${rec.email} set their own pace to ${pace}`);
  res.json({ ok: true, pace });
});

/* ---------- follow-up sequences ----------
   There is no cron on this host, so due steps are processed whenever a signed-in
   agent loads the CRM. Agents log in daily, which is accurate enough for a
   follow-up measured in days — and it means nothing runs for a brokerage that has
   stopped using the system.

   ⚠ EMAIL ONLY, AND NEVER AUTOMATED TEXTS. CAN-SPAM governs commercial email and
   is satisfiable: a real address, an honest subject, and a working unsubscribe in
   every message. TCPA governs automated texts and requires prior express written
   consent — penalties run to $500–$1,500 per message. A "text" step here creates a
   reminder for the agent to send one themselves, which is a different thing in law
   and in tone. */
/* ---------- lanes: which plan a lead belongs on right now ----------
   Two rules from the broker, and they drive everything here:
     1. Nobody ever drops. Silence moves a lead to long-term nurture, it does
        not end them. Only an agent or an opt-out takes a lead out.
     2. Automation never stops on its own. Going hot switches the plan, it does
        not halt it.

   What decides the lane is the RATE of engagement, not the count. Five opens in
   two days is someone shopping this week; five opens over three months is
   someone daydreaming. Re-engagement after a gap is the strongest signal in the
   business — something changed in their life — so it always jumps to the front.

   ⚠ One exception written in deliberately. When a person actually replies, the
   lead moves to 'conversation': alerts keep running and the agent gets a task,
   but no automated email goes out while a human is mid-conversation. That still
   honors "nothing ever stops" — the lead stays on a plan and keeps receiving
   listings — without the CRM talking over the agent. */
const LANES = {
  fast:         { label: 'Moving now',        pace: 1 },
  steady:       { label: 'Normal follow-up',  pace: 1 },
  slow:         { label: 'Long-term nurture', pace: 4 },
  closing:      { label: 'Ready to buy',      pace: 1 },
  conversation: { label: 'Agent is talking',  pace: 0 },
};
const DAY = 86400000;

function laneDecide(lead, now) {
  const ev = Array.isArray(lead.events) ? lead.events : [];
  const at = e => new Date(e.at).getTime();
  const since = ms => ev.filter(e => now - at(e) <= ms);
  const last = ev.length ? Math.max(...ev.map(at)) : new Date(lead.createdAt || now).getTime();
  const quietDays = Math.floor((now - last) / DAY);

  // a person is talking — the agent owns it from here
  if (ev.some(e => ['sms_reply','email_reply','showing_request','agent_call_req'].includes(e.k)
      && now - at(e) <= 14 * DAY)) {
    return { lane: 'conversation', why: 'they replied — leaving the talking to you' };
  }

  // score crossed into hot: switch the plan, do not halt it
  if ((lead.score || 0) >= 70) {
    return { lane: 'closing', why: 'score is hot — moved to the closing plan' };
  }

  /* Back after going quiet. Checked before the compression test because it is
     worth more: three weeks of nothing then two opens means something changed. */
  const recent = since(3 * DAY);
  const older = ev.filter(e => now - at(e) > 21 * DAY);
  if (recent.length >= 2 && older.length && ev.every(e =>
        now - at(e) <= 3 * DAY || now - at(e) > 21 * DAY)) {
    return { lane: 'fast', why: 'went quiet for weeks, then came back — worth a call today' };
  }

  // compressed activity: shopping right now
  if (since(3 * DAY).length >= 3) {
    return { lane: 'fast', why: 'three things in three days — actively looking' };
  }

  /* Silence at 30 days goes to nurture, never to nothing. On this coast a lead
     who goes quiet in June and reappears in September is a snowbird, not a dead
     lead, and the rule above will pick them straight back up. */
  if (quietDays >= 30) {
    return { lane: 'slow', why: quietDays + ' days quiet — moved to long-term nurture' };
  }

  // diffuse interest: engaged, but in no hurry
  if (since(60 * DAY).length >= 4 && since(14 * DAY).length <= 1) {
    return { lane: 'slow', why: 'interested but in no hurry — slowed the pace' };
  }

  return { lane: 'steady', why: '' };
}

/* Sellers are not slow buyers. A valuation request followed by silence usually
   means they are interviewing agents, not that they have gone cold, and a
   buyer-paced cadence at them reads as desperate. */
function lanePace(lead, lane) {
  const base = (LANES[lane] || LANES.steady).pace;
  const isSeller = /seller|valuation|home worth/i.test(
    String(lead.source || '') + ' ' + String(lead.type || ''));
  return isSeller && lane !== 'conversation' ? Math.max(base, 2) : base;
}

/* Every move is written on the lead with its reason, so an agent asking "why is
   she on a different plan?" gets an answer, and so the rules can be judged on
   real leads before they run on a hundred of them. */
function laneApply(lead, now) {
  const d = laneDecide(lead, now);
  const cur = lead.lane || 'steady';
  if (d.lane === cur) return false;
  if (lead.laneLocked) return false;          // an agent set this by hand
  lead.lane = d.lane;
  lead.laneLog = Array.isArray(lead.laneLog) ? lead.laneLog : [];
  lead.laneLog.unshift({ from: cur, to: d.lane, why: d.why, at: new Date(now).toISOString() });
  lead.laneLog = lead.laneLog.slice(0, 40);
  console.log(`[lane] ${lead.name || lead.id}: ${cur} \u2192 ${d.lane} (${d.why})`);
  return true;
}

function dripDue(lead, campaign, now){
  if (!lead.drip || lead.drip.stopped || lead.unsubscribed) return [];
  const lane = lead.lane || 'steady';
  // the agent is mid-conversation: alerts keep running, canned email does not
  if (lane === 'conversation') return [];
  const started = new Date(lead.drip.startedAt || lead.createdAt).getTime();
  const pace = lanePace(lead, lane) || 1;
  // a slower lane stretches the same steps out rather than dropping any of them
  const days = Math.floor((now - started) / (DAY * pace));
  const done = lead.drip.done || [];
  /* ⚠ A call or text reminder for somebody with NO PHONE NUMBER is a task nobody can
     do. Most of this brokerage's imported contacts arrived with an email and nothing
     else, so those steps were landing on the Today list as permanent, unactionable
     items — and a Today list full of impossible tasks is how a person learns to stop
     reading the Today list.

     ⚠ The step is SKIPPED, not marked done, and the sequence carries on to the next
     one. Add a phone number later and the remaining reminders start appearing again,
     which is the behaviour you want: the data improved, so the system does more.

     ⚠ Email steps are untouched. Those still work perfectly well without a number. */
  const canCall = !!String(lead.phone || '').replace(/[^0-9]/g, '');
  return (campaign.steps || [])
    .filter(st => st.day <= days && !done.includes(st.id))
    .filter(st => canCall || !dripStepNeedsPhone(st));
}

/* One place that decides whether a step needs a phone, so the sweep, the Today list and
   the diagnostic can never disagree about it. */
function dripStepNeedsPhone(st) {
  return st && (st.ch === 'task' || st.ch === 'sms' || (st.type === 'task' && /call|phone|text|sms/i.test(String(st.subject) + ' ' + String(st.body))));
}

/* ================= CONTENT LIBRARY & BROADCAST =================
   The difference between an agent remembering to nurture forty people and the
   system doing it for four hundred.

   Three parts, and the third is the one that pays for the other two:
     1. Articles live in settings:articles. Written once, sent to a segment.
     2. A broadcast goes to a chosen slice of leads, not to everybody by default.
     3. Every link is tracked, and a click writes a scoring event on the lead.
        That is what makes this more than a newsletter: a click feeds the same
        event log the lanes read, so somebody who reads three pieces in a week
        moves to the fast lane and surfaces on the agent's list by themselves.

   ⚠ CAN-SPAM applies to every one of these. Physical address, honest subject and
   a working unsubscribe in each send — all three are built in below, not left to
   whoever writes the article. */

const ARTICLES_KEY = 'settings:articles';
const BROADCAST_LOG = 'settings:broadcasts';
const SEND_CHUNK = 25;              // Resend does not love 400 at once
const SEND_PAUSE = 1100;            // ms between chunks

function clickToken(leadId, artId) {
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('click:' + leadId + ':' + artId).digest('hex').slice(0, 20);
}

/* Who a broadcast actually goes to. Deliberately explicit: an agent can only
   reach their own people, and "everyone" has to be asked for by name. */
function segmentLeads(all, seg, sess) {
  const staff = isStaff(sess);
  /* Hand-picked recipients. Still filtered by the same ownership rule below, so
     naming somebody else's lead in the list does not reach them. */
  const picked = Array.isArray(seg.leadIds) && seg.leadIds.length
    ? seg.leadIds.map(String) : null;
  return all.filter(({ lead }) => {
    if (!lead.email || lead.unsubscribed) return false;
    if (!staff && lead.assignedAgentId !== sess.agentId) return false;
    if (picked && !picked.includes(String(lead.id))) return false;
    if (seg.agentId && lead.assignedAgentId !== seg.agentId) return false;
    if (seg.lane && (lead.lane || 'steady') !== seg.lane) return false;
    if (seg.stage && lead.stage !== seg.stage) return false;
    if (seg.type && String(lead.type || '') !== seg.type) return false;
    if (seg.minScore && (lead.score || 0) < Number(seg.minScore)) return false;
    return true;
  });
}

/* ---------- drafting new articles ----------
   ⚠ This drafts. It does not publish, and it must not be made to.

   Google's spam policies target scaled content abuse — pages generated at volume
   primarily to rank. The Master Directive says the same thing in its own words:
   demonstrate real local expertise rather than looking like generic AI real
   estate content. A machine posting four Gulf Shores pieces a week walks
   straight into that, and the penalty lands on the whole domain.

   So: a draft at a time, on a topic the broker picked, published only by a human
   who has read it. Everything below exists to keep it on that side of the line. */

const TOPIC_BANK = [
  'What buyers get wrong about flood zones here',
  'Buying a second home you also want to rent out',
  'What a home inspection turns up most often on the coast',
  'Waterfront versus water view, and what the difference costs',
  'New construction on the Gulf Coast: what to ask the builder',
  'Why beach listings sit in winter and move in spring',
  'Buying land in Baldwin County: what to check first',
  'What retirees ask us most about moving here',
  'Military relocation to the Gulf Coast',
  'Downsizing on the Eastern Shore',
  'What a condo association actually does',
  'Selling a rental property with bookings on the calendar',
  'What to look at in a building before you buy in it',
  'Timing a move around hurricane season',
];

app.get('/api/article-topics', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const used = (await articlesAll()).map(a => String(a.title || '').toLowerCase());
  const open = TOPIC_BANK.filter(t =>
    !used.some(u => u.includes(t.toLowerCase().slice(0, 24))));
  res.json({ ok: true, topics: open.length ? open : TOPIC_BANK });
});

app.post('/api/article-draft', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  if (!ANTHROPIC_API_KEY) {
    return res.status(503).json({ error: 'AI is not configured. Set ANTHROPIC_API_KEY.' });
  }
  const topic = String((req.body || {}).topic || '').trim().slice(0, 160);
  if (!topic) return res.status(400).json({ error: 'Pick a topic.' });

  const existing = (await articlesAll()).map(a => a.title).slice(0, 20);

  /* ⚠ The rules that keep this useful rather than dangerous. The figures rule is
     the important one: an invented premium or fee is worse than no article. */
  const system = [
    'You write short, plain articles for a small real estate brokerage on the',
    'Alabama Gulf Coast, covering Baldwin County.',
    '',
    'Voice: direct, specific, unhurried. Short sentences. No marketing language,',
    'no "nestled", no "dream home", no exclamation marks, no headings, no lists.',
    'Write the way a knowledgeable person explains something to a friend.',
    'American English.',
    '',
    'HARD RULES:',
    '1. Never invent a specific number. No premiums, fees, prices, percentages,',
    '   interest rates or statistics. Describe how something works and what it',
    '   depends on. If a figure feels necessary, say what it varies with instead.',
    '2. Never give insurance, lending, legal or tax advice. Explain the mechanics',
    '   and say who to ask.',
    '3. Be specific to this coast — Fort Morgan, Gulf Shores, Orange Beach,',
    '   Foley, Fairhope, Daphne, Spanish Fort, Elberta and Baldwin',
    '   County. Anything that would read the same about Florida or Texas',
    '   is not worth writing.',
    '4. 350 to 500 words. Paragraphs separated by a blank line.',
    '5. Do not repeat these existing articles: ' + existing.join('; '),
    '',
    'Return ONLY valid JSON, no fences, no preamble:',
    '{"title":"...","teaser":"one sentence","body":"paragraphs separated by blank lines",',
    '"topic":"regulated if it touches insurance, lending or tax, otherwise general"}',
  ].join('\n');

  try {
    const raw = await callClaude(system, [{ role: 'user', content: 'Write about: ' + topic }], 1800);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    let d;
    try { d = JSON.parse(cleaned); }
    catch (e) { return res.status(502).json({ error: 'The draft came back malformed. Try again.' }); }
    if (!d || !d.title || !d.body) {
      return res.status(502).json({ error: 'The draft came back incomplete. Try again.' });
    }

    /* Belt and braces: if a number slipped through anyway, say so rather than
       quietly handing the broker something to publish. */
    const figures = String(d.body).match(/\$[\d,]+|\b\d+(\.\d+)?\s?%/g) || [];

    const draft = {
      id: 'art_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      title: String(d.title).slice(0, 160),
      teaser: String(d.teaser || '').slice(0, 500),
      body: String(d.body).slice(0, 20000),
      topic: d.topic === 'regulated' ? 'regulated' : 'general',
      published: false,          // ⚠ never true from here
      draftedAt: new Date().toISOString(),
      draftedBy: 'ai',
    };
    console.log(`[article-draft] "${draft.title}" for ${sess.name || sess.agentId}`);
    res.json({ ok: true, article: draft, figuresFound: figures });
  } catch (e) {
    console.error('[article-draft]', e.message);
    res.status(500).json({ error: 'Could not draft that right now.' });
  }
});

/* ⚠ PUBLIC, no session. The homepage needs to show articles to a stranger, and the
   route above requires a session because it can expose drafts and preview links. A
   visitor could not reach a single article from the homepage before this existed —
   twenty pages indexed by Google and nothing on the site linking to them, which is
   bad for people and bad for how Google judges the pages.
   ⚠ Published only, and only the fields a card needs. No body, no preview token. */
app.get('/api/articles/public', async (req, res) => {
  try {
    const list = (await articlesPublic()).map(a => ({
      title: a.title, teaser: a.teaser, slug: a.slug,
    }));
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ ok: true, articles: list });
  } catch (e) { res.json({ ok: true, articles: [] }); }
});

app.get('/api/articles', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const origin = `${req.protocol}://${req.get('host')}`;
  // the preview link is how a draft gets read before anyone decides to publish it
  const staff = isStaff(sess);
  /* ⚠ Agents get published articles only. A draft may contain a figure the broker
     has not checked yet, and the whole point of the approval gate is that nothing
     unreviewed reaches a client. Drafts and preview links are broker-only. */
  const source = staff ? await articlesAll() : await articlesPublic();
  const list = source.map(a => {
    const base = {
      id: a.id, title: a.title, teaser: a.teaser, slug: a.slug,
      published: a.published, topic: a.topic,
      liveUrl: `${origin}/insights/${a.slug}`,
      regulated: articleRegulated(a),
    };
    if (!staff) return base;
    return Object.assign(base, {
      body: a.body,
      previewUrl: `${origin}/insights/${a.slug}?preview=${previewToken(a.slug)}`,
    });
  });
  res.json({ ok: true, articles: list, canWrite: staff });
});

app.post('/api/articles', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  /* ⚠ isStaff() is broker OR ADMIN, so this route said "Broker only" in its own
     error message while letting admins through. Hiding the buttons is not a control;
     this is. What goes out on a public page under the brokerage name is the broker's
     decision alone. */
  if (sess.role !== 'broker') {
    console.warn(`[content] ${sess.name || sess.agentId} (${sess.role}) blocked from writing articles`);
    return res.status(403).json({ error: 'Only the broker can publish or change articles.' });
  }
  const list = Array.isArray((req.body || {}).articles) ? req.body.articles : null;
  if (!list) return res.status(400).json({ error: 'Send an articles array.' });
  const clean = list.slice(0, 200).map(a => ({
    id: String(a.id || 'art_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    title: String(a.title || '').slice(0, 160),
    teaser: String(a.teaser || '').slice(0, 500),
    body: String(a.body || '').slice(0, 20000),
    url: String(a.url || '').slice(0, 400),
    image: String(a.image || '').slice(0, 400),
    /* ⚠ These two were being dropped on every save, which silently unpublished
       anything the broker had turned on and lost the disclaimer classification. */
    published: a.published === true,
    topic: a.topic === 'regulated' ? 'regulated' : (a.topic === 'general' ? 'general' : ''),
    /* ⚠ And this one. Dropping the slug sent the page back to a generated
       fallback, breaking every link already published or emailed. */
    slug: articleSlugify(a.slug || a.title || ''),
    updatedAt: new Date().toISOString(),
  })).filter(a => a.title);
  if (!await mustSet(res, ARTICLES_KEY, clean)) return;
  res.json({ ok: true, articles: clean });
});

/* A click is the whole point. It redirects, and on the way it writes the event
   that the score and the lane engine both read. */
app.get('/c/:leadId/:artId/:tok', async (req, res) => {
  const { leadId, artId, tok } = req.params;
  const fallback = '/';
  if (tok !== clickToken(leadId, artId)) return res.redirect(fallback);
  let dest = fallback;
  try {
    const arts = await getSetting(ARTICLES_KEY);
    const art = (Array.isArray(arts) ? arts : []).find(a => a.id === artId);
    const who = String(req.query.a || '').slice(0, 60).replace(/[^a-z0-9-]/gi, '');
    if (art) dest = art.url && /^https?:/.test(art.url)
      ? art.url
      : `${req.protocol}://${req.get('host')}/insights/${articleSlug(art)}`
        + (who ? `?agent=${encodeURIComponent(who)}` : '');

    const key = 'lead:' + leadId;
    const lead = await getSetting(key);
    if (lead) {
      lead.events = Array.isArray(lead.events) ? lead.events : [];
      lead.events.push({ k: 'article_click', at: new Date().toISOString(),
        note: (art && art.title || '').slice(0, 120) });
      lead.lastActivity = new Date().toISOString();
      const { score, band } = leadScore(lead);
      lead.score = score; lead.band = band.key;
      try { laneApply(lead, Date.now()); } catch (e) {}
      await setSetting(key, lead);
      console.log(`[click] ${lead.name || leadId} opened "${art && art.title || artId}"`);
    }
  } catch (e) { console.error('[click]', e.message); }
  res.redirect(dest);
});

/* ==================== UNSUBSCRIBE, THE PAGE (server 134) ====================
   ⚠ Every marketing email built its opt-out as `/?unsub=<id>.<token>` — the SPA
   homepage with a query string — and NOTHING in the client has ever read that
   parameter. The app parses `listing`, `agent`, `leaveReview`, `oh` and `ohf`. Not
   `unsub`. So the link loaded the homepage and silently did nothing, on the welcome,
   the market letter and every drip message. Three places built the same wrong URL.

   The working handler existed the whole time at /api/unsub/:pair. Nothing pointed at
   it. Grep for the write, then grep for the READ — a live route nobody links to is the
   same dead feature as a field nobody sets.

   ⚠ This is the one link that has to work. A broken opt-out is what turns a complaint
   into a penalty, and it is also simply what we told the person we would do.

   ⚠ Server-rendered, not the app shell. It must work with JavaScript off, in a preview
   pane, in whatever a mail client wraps links in. Same reasoning as the listing share
   pages: if it matters outside the app, the server renders it.

   ⚠ GET unsubscribes. Some scanners pre-fetch links, so a scanner could opt somebody
   out — but the alternative is a person clicking Unsubscribe, seeing a button, not
   pressing it, and staying on the list. Being wrongly removed is recoverable and
   harmless; failing to remove somebody who asked is neither. */
app.get('/unsub/:pair', async (req, res) => {
  const raw = String(req.params.pair || '');
  const [leadId, token] = raw.split('.');

  const page = (heading, body, tone) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${heading} — ${esc(BROKERAGE_NAME)}</title>
<style>
  body{margin:0;background:#FBFAF7;color:#171F63;
    font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
  .w{max-width:540px;margin:0 auto;padding:56px 22px}
  .b{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#8C93AD;
    font-weight:700;margin-bottom:26px}
  h1{font-size:25px;line-height:1.25;margin:0 0 14px;font-weight:600}
  p{margin:0 0 14px;color:#3C4472}
  .ok{color:#2F7A55;font-weight:600}
  .f{margin-top:34px;padding-top:18px;border-top:1px solid #E4E1D9;
    font-size:13px;color:#8C93AD;line-height:1.55}
  a{color:#171F63}
</style></head><body><div class="w">
  <div class="b">${esc(BROKERAGE_NAME)}</div>
  <h1 class="${tone === 'ok' ? 'ok' : ''}">${heading}</h1>
  ${body}
  <div class="f">${esc(BROKERAGE_NAME)}<br>${esc(BROKERAGE_ADDRESS)}<br>
    ${esc(BROKERAGE_PHONE)}</div>
</div></body></html>`;

  /* ⚠ A bad or expired link still gets a human answer and a phone number, never a 404
     or raw JSON. Somebody trying to get off a list and hitting an error page is exactly
     who ends up pressing "report spam" instead. */
  if (!leadId || token !== unsubToken(leadId)) {
    res.status(404).set('Cache-Control', 'no-store');
    return res.send(page('That link did not work',
      `<p>It may have been broken by your email program, or it may be an old one.</p>
       <p>Reply to any email from us, or call ${esc(BROKERAGE_PHONE)}, and we will take
       you off the list by hand. You do not need this link for that.</p>`));
  }

  const lead = await getSetting('lead:' + leadId);
  if (!lead) {
    res.status(404).set('Cache-Control', 'no-store');
    return res.send(page('You are not on our list',
      `<p>We could not find that record, which most likely means you have already been
       removed. Nothing further will come from us.</p>`));
  }

  const already = !!lead.unsubscribed;
  if (!already) {
    lead.unsubscribed = true;
    lead.unsubscribedAt = new Date().toISOString();
    /* ⚠ Stop the sequence too. Unsubscribing from "emails" while a drip carries on is
       the same failure from the recipient's side. */
    if (lead.drip) lead.drip.stopped = true;
    lead.events = Array.isArray(lead.events) ? lead.events : [];
    lead.events.push({ k: 'unsubscribed', at: lead.unsubscribedAt });
    const ok = await setSetting('lead:' + leadId, lead);
    if (!ok) {
      /* ⚠ Never tell somebody they are unsubscribed when the write failed. That is the
         one lie with a statutory penalty attached. */
      console.error(`[unsub] WRITE FAILED for ${lead.email || leadId} — still subscribed`);
      res.status(500).set('Cache-Control', 'no-store');
      return res.send(page('Something went wrong',
        `<p>We could not record that just now, and we will not tell you it worked when
         it did not.</p>
         <p>Please reply to the email, or call ${esc(BROKERAGE_PHONE)}, and we will
         remove you by hand today.</p>`));
    }
    console.log(`[unsub] ${lead.email || leadId} unsubscribed via the page`);
  }

  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.send(page(already ? 'You were already unsubscribed' : 'You are unsubscribed', `
    <p>${esc(lead.email || 'That address')} will not receive any more marketing email
    from us — no market letters, no listing alerts, no introductions.</p>
    <p>If you are working with one of our agents, they can still reply to you directly
    about your own sale or purchase. That is not marketing and it is not affected by
    this.</p>
    <p>Removed by mistake, or changed your mind? Call ${esc(BROKERAGE_PHONE)} and we
    will put you back.</p>`, 'ok'));
});

/* ==================== DATASET PROBE (server 135) ====================
   ⚠ Built because the Bridge dashboard's status column does not answer the only
   question that matters. `gcmls2` has never shown as granted there and has been
   serving this site's listings for months. So "pending" next to Baldwin says nothing
   about whether the token can actually read it — the only way to find out is to ask.

   This asks. It takes a dataset code, makes one small request with the live server
   token, and reports exactly what came back: the HTTP status, the error body if there
   is one, the total record count, and one sample listing. It changes NO configuration
   and writes nothing. Run it against a code before putting that code anywhere near
   the environment variables.

   ⚠ Broker only, and the token never leaves the server — which is the point of doing
   this here rather than pasting an access_token into a browser address bar, where it
   would land in history, in any sync, and in the referrer of whatever loads next. */
app.get('/api/mls-probe', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  /* ⚠ `sess.role === 'broker'` directly. The notes refer to an isOwner() helper; it is
     not in this file. isStaff() would let admins through, and `broker-only` meaning
     "broker or admin" is a bug this project has already shipped once. */
  if (!sess || sess.role !== 'broker') return res.status(403).json({ error: 'Broker only.' });

  const dataset = String(req.query.dataset || '').trim().slice(0, 60);
  if (!dataset) {
    return res.status(400).json({ error: 'Give me a dataset code, e.g. ?dataset=gcmls2' });
  }
  /* ⚠ TWO ACCOUNTS, TWO KEYS. Bridge confirmed (server 136) that Baldwin is a separate
     Bridge account from Gulf Coast — separate login, separate credentials, and they
     cannot be merged, because the Baldwin account is tied to the member record in
     Baldwin's own system. So this is NOT one key opening several datasets, which is
     what an earlier note in this project assumed and got wrong. The 404s on 'baldwin'
     were the Gulf Coast key being asked about a dataset it has no account for.

     When Baldwin approves direct access, set BRIDGE_BALDWIN_TOKEN to the token from
     the Baldwin dashboard. Until then this simply reports that it is not set. */
  const which = String(req.query.key || 'gulf');
  const token = which === 'baldwin'
    ? process.env.BRIDGE_BALDWIN_TOKEN
    : (process.env.BRIDGE_SERVER_TOKEN || process.env.BRIDGE_TOKEN);
  if (!token) {
    return res.status(503).json({
      error: which === 'baldwin'
        ? 'No Baldwin key is set on this server yet. Add BRIDGE_BALDWIN_TOKEN once '
          + 'Baldwin approves direct access and you can log into their Bridge dashboard.'
        : 'No Bridge token is set on this server.',
    });
  }

  const url = `https://api.bridgedataoutput.com/api/v2/OData/${encodeURIComponent(dataset)}/Property`
    + `?access_token=${encodeURIComponent(token)}`
    + `&$top=1&$count=true`;

  const started = Date.now();
  try {
    const r = await fetch(url);
    const ms = Date.now() - started;
    const text = await r.text().catch(() => '');

    if (!r.ok) {
      /* ⚠ The body verbatim, truncated. Bridge distinguishes "this dataset does not
         exist", "your token cannot read it" and "you have no licence" in the message,
         and those three mean very different things to whoever you call next. */
      console.error(`[mls-probe] ${dataset} -> ${r.status} in ${ms}ms: ${text.slice(0, 300)}`);
      return res.json({
        ok: false, dataset, status: r.status, ms,
        detail: text.slice(0, 600),
        reading: r.status === 401 ? 'The token was refused outright.'
              : r.status === 403 ? 'The token is valid but has no access to this dataset.'
              : r.status === 404 ? 'No dataset by that code. Check the short code, not the UUID.'
              : 'See the detail below.',
      });
    }

    let json = {};
    try { json = JSON.parse(text); } catch (e) {}
    const rows = json.value || [];
    const one = rows[0] || null;
    console.log(`[mls-probe] ${dataset} -> 200 in ${ms}ms, ${json['@odata.count']} records`);
    res.json({
      ok: true, dataset, status: 200, ms,
      totalRecords: json['@odata.count'] != null ? json['@odata.count'] : '(not reported)',
      sample: one ? {
        ListingKey: one.ListingKey, StandardStatus: one.StandardStatus,
        City: one.City, UnparsedAddress: one.UnparsedAddress,
        ListPrice: one.ListPrice, ListOfficeName: one.ListOfficeName,
        ModificationTimestamp: one.ModificationTimestamp,
      } : null,
    });
  } catch (e) {
    console.error(`[mls-probe] ${dataset} threw:`, e.message);
    res.status(502).json({ ok: false, dataset, error: e.message });
  }
});

app.post('/api/broadcast', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const seg = b.segment || {};
  if (Array.isArray(b.leadIds) && b.leadIds.length) seg.leadIds = b.leadIds.slice(0, 200);
  const ids = Array.isArray(b.articleIds) ? b.articleIds.slice(0, 6) : [];
  const subject = String(b.subject || '').trim().slice(0, 160);
  const intro = String(b.intro || '').trim().slice(0, 1200);
  const dryRun = b.dryRun !== false;      // ⚠ default is DRY. Sending 400 emails by accident is unrecoverable.

  if (!subject) return res.status(400).json({ error: 'A subject line, at least.' });
  if (!ids.length) return res.status(400).json({ error: 'Pick at least one article.' });

  /* ⚠ Published only, and enforced here rather than trusted from the client —
     otherwise a crafted request could mail out a draft. */
  const arts = (await articlesPublic()).filter(a => ids.includes(a.id));
  if (!arts.length) {
    return res.status(400).json({ error: 'Those articles are not published, or no longer exist.' });
  }

  let all = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    all = (data || []).map(r => ({ key: r.key, lead: r.value })).filter(x => x.lead);
  } catch (e) { return res.status(500).json({ error: 'Could not read leads.' }); }

  const recipients = segmentLeads(all, seg, sess);
  if (dryRun) {
    return res.json({ ok: true, dryRun: true, wouldSend: recipients.length,
      sample: recipients.slice(0, 5).map(r => r.lead.email) });
  }
  if (!mailer) return res.status(400).json({ error: 'Email is not configured.' });

  const origin = `${req.protocol}://${req.get('host')}`;
  const senderSlug = slugify(sess.name || '');
  /* ⚠ Loaded ONCE before the send loop, not per lead. A brokerage sending to two
     hundred people would otherwise read the same profile two hundred times. */
  let senderBrand = {};
  try { senderBrand = (await getSetting('agentPublic:' + sess.agentId)) || {}; } catch (e) {}
  const bid = 'bc_' + Date.now().toString(36);
  let sent = 0, failed = 0;

  for (let i = 0; i < recipients.length; i += SEND_CHUNK) {
    const chunk = recipients.slice(i, i + SEND_CHUNK);
    await Promise.all(chunk.map(async ({ key, lead }) => {
      const first = String(lead.name || '').trim().split(/\s+/)[0] || 'there';
      const items = arts.map(a => {
        // ?a= is the sending agent, so a lead from this email lands on them
        const link = `${origin}/c/${lead.id}/${a.id}/${clickToken(lead.id, a.id)}`
          + (senderSlug ? `?a=${encodeURIComponent(senderSlug)}` : '');
        return `${a.title}\n${a.teaser}\n${link}`;
      }).join('\n\n');
      const unsub = `${origin}/unsub/${lead.id}.${unsubToken(lead.id)}`;
      try {
        await mailer.sendMail({
          to: lead.email,
          marketing: true,
          subject,
          /* ⚠ The agent's own team name signs above the brokerage, not instead of it.
             An agent running a team inside the brokerage wants their name on what they
             send; the brokerage name is a licensing requirement and stays regardless.
             Falls back cleanly to just the agent's name when no team is set. */
          text: `Hi ${first},\n\n${intro ? intro + '\n\n' : ''}${items}\n\n`
              + `—\n${sess.name || ''}\n`
              + `${senderBrand.teamName ? senderBrand.teamName + '\n' : ''}`
              + `${senderBrand.tagline ? senderBrand.tagline + '\n' : ''}`
              + `${BROKERAGE_NAME}\n${BROKERAGE_PHONE}\n`
              + `${BROKERAGE_ADDRESS}\n\n`
              + `${arts.some(articleRegulated) ? DISCLAIMER_REGULATED + '\n\n' : ''}`
              + `${DISCLAIMER_EMAIL}\n\nNo longer want these? ${unsub}`,
        });
        sent++;
        lead.broadcasts = Array.isArray(lead.broadcasts) ? lead.broadcasts : [];
        lead.broadcasts.unshift({ id: bid, subject, at: new Date().toISOString() });
        lead.broadcasts = lead.broadcasts.slice(0, 30);
        await setSetting(key, lead);
      } catch (e) { failed++; console.error('[broadcast]', lead.email, e.message); }
    }));
    if (i + SEND_CHUNK < recipients.length) {
      await new Promise(r => setTimeout(r, SEND_PAUSE));
    }
  }

  try {
    const log = await getSetting(BROADCAST_LOG);
    const arr = Array.isArray(log) ? log : [];
    arr.unshift({ id: bid, subject, articleIds: ids, segment: seg,
      sent, failed, by: sess.name || sess.agentId, byId: sess.agentId,
      at: new Date().toISOString() });
    await setSetting(BROADCAST_LOG, arr.slice(0, 100));
  } catch (e) {}

  console.log(`[broadcast] "${subject}" — ${sent} sent, ${failed} failed`);
  res.json({ ok: true, sent, failed, broadcastId: bid });
});

app.get('/api/broadcasts', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const log = await getSetting(BROADCAST_LOG);
  const all = Array.isArray(log) ? log : [];
  const who = sess.name || sess.agentId;
  res.json({ ok: true,
    broadcasts: isStaff(sess) ? all : all.filter(b => b.by === who) });
});

/* ---------- listing cards for email ----------
   ⚠ Tables and inline styles only. Email clients do not support flex, grid, or
   external stylesheets, and Outlook ignores most of what a browser accepts.
   Photos go through /api/listing-photo so the URL is stable, host-allowlisted
   and on our own domain — MLS media URLs expire and get blocked. */
function listingPhotoUrl(r, origin) {
  const media = Array.isArray(r && r.Media) ? r.Media : [];
  const first = media
    .map(m => (typeof m === 'string' ? m : (m && (m.MediaURL || m.MediaUrl))))
    .find(u => typeof u === 'string' && /^https:/.test(u));
  return first ? `${origin}/api/listing-photo?u=${encodeURIComponent(first)}` : '';
}

function listingCardHtml(r, origin, agentSlug) {
  const esc = t => String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const price = r.ListPrice ? '$' + Number(r.ListPrice).toLocaleString() : 'Price on request';
  const addr = [r.UnparsedAddress || 'Address on request', r.City].filter(Boolean).join(', ');
  const facts = [
    r.BedroomsTotal ? r.BedroomsTotal + ' bd' : '',
    r.BathroomsTotalInteger ? r.BathroomsTotalInteger + ' ba' : '',
    r.LivingArea ? Number(r.LivingArea).toLocaleString() + ' sqft' : '',
  ].filter(Boolean).join(' &nbsp;&middot;&nbsp; ');
  const credit = listingCredit(r);
  const photo = listingPhotoUrl(r, origin);
  const url = `${origin}/?listing=${encodeURIComponent(r.ListingKey || '')}`
    + (agentSlug ? `&agent=${encodeURIComponent(agentSlug)}` : '');

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
    style="max-width:520px;margin:0 0 18px;border:1px solid #dcdce4;border-radius:6px;
    overflow:hidden;background:#ffffff">
  ${photo ? `<tr><td style="padding:0">
    <a href="${url}" style="display:block;text-decoration:none">
      <img src="${photo}" width="520" alt="${esc(addr)}"
        style="display:block;width:100%;max-width:520px;height:auto;border:0;outline:none;
        text-decoration:none;object-fit:cover"></a></td></tr>` : ''}
  <tr><td style="padding:16px 18px 18px">
    <div style="font:700 23px/1.15 Georgia,serif;color:#0E1433;margin:0 0 5px">
      <a href="${url}" style="color:#0E1433;text-decoration:none">${price}</a></div>
    <div style="font:400 14px/1.45 Arial,Helvetica,sans-serif;color:#3D456B;margin:0 0 8px">
      ${esc(addr)}</div>
    ${facts ? `<div style="font:400 13px/1.4 Arial,Helvetica,sans-serif;color:#7A8199;
      margin:0 0 12px">${facts}</div>` : ''}
    <a href="${url}" style="display:inline-block;background:#C89B4E;color:#241A08;
      text-decoration:none;padding:10px 20px;border-radius:3px;
      font:700 12px/1 Arial,Helvetica,sans-serif;letter-spacing:.06em;
      text-transform:uppercase">See this one</a>
    ${credit ? `<div style="font:400 11px/1.4 Arial,Helvetica,sans-serif;color:#9aa0b0;
      margin:12px 0 0">${esc(credit)}</div>` : ''}
  </td></tr>
</table>`;
}

/* The whole email: greeting, cards, sign-off, address, unsubscribe. */
function listingEmailHtml({ first, intro, rows, origin, agentName, agentSlug, unsub, more }) {
  const esc = t => String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#FBFAF7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
  style="background:#FBFAF7"><tr><td align="center" style="padding:26px 14px 40px">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"
  style="max-width:520px;width:100%">
  <tr><td style="font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#141A3C;padding:0 0 6px">
    Hi ${esc(first)},</td></tr>
  ${intro ? `<tr><td style="font:400 15px/1.6 Arial,Helvetica,sans-serif;color:#141A3C;
    padding:0 0 20px">${esc(intro)}</td></tr>` : '<tr><td style="height:14px"></td></tr>'}
  <tr><td>${rows.map(r => listingCardHtml(r, origin, agentSlug)).join('')}</td></tr>
  ${more ? `<tr><td style="font:400 14px/1.6 Arial,Helvetica,sans-serif;color:#3D456B;
    padding:2px 0 16px">${esc(more)}</td></tr>` : ''}
  <tr><td style="font:400 14px/1.6 Arial,Helvetica,sans-serif;color:#141A3C;padding:6px 0 0">
    Want to see any of them? Just reply.</td></tr>
  <tr><td style="padding:22px 0 0;border-top:1px solid #e4e4ec;margin-top:20px;
    font:400 13px/1.6 Arial,Helvetica,sans-serif;color:#7A8199">
    ${esc(agentName || '')}<br>${esc(BROKERAGE_NAME)}<br>${esc(BROKERAGE_PHONE)}<br>
    ${esc(BROKERAGE_ADDRESS)}</td></tr>
  <tr><td style="padding:14px 0 0;font:400 11.5px/1.5 Arial,Helvetica,sans-serif;color:#9aa0b0">
    Listing information is deemed reliable but not guaranteed.
    <a href="${unsub}" style="color:#9aa0b0">Unsubscribe</a></td></tr>
</table></td></tr></table></body></html>`;
}

function unsubToken(leadId){
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('unsub:' + leadId).digest('hex').slice(0, 24);
}

function dripFill(text, lead, agent){
  const first = String(lead.name || '').trim().split(/\s+/)[0] || 'there';
  return String(text || '')
    .replace(/\{first\}/g, first)
    .replace(/\{name\}/g, lead.name || '')
    .replace(/\{agent\}/g, agent.name || '')
    .replace(/\{brokerage\}/g, BROKERAGE_NAME)
    .replace(/\{phone\}/g, BROKERAGE_PHONE)
    /* ⚠ A SELLER never has listingLabel - that is set when somebody enquires about one
       of OUR listings. Their address is what they typed on the quiz, at quiz.address.
       Without this fallback a valuation email said "Thanks for asking about the
       property", which is the one thing it must not be vague about: they gave you an
       address and it read like a form letter that lost it. */
    .replace(/\{address\}/g, lead.listingLabel
      || (lead.quiz && lead.quiz.address)
      || (lead.criteria && lead.criteria.address)
      || 'the property')
    /* ⚠ {city} is used by the default openers and had NO replacement here, so an
       automated message would have gone out reading "Staying around {city}, or open
       to nearby?" — to a client, under the brokerage's name. leadTown() is declared
       further down the file; function declarations hoist, so this is safe.
       ⚠ The fallback is deliberately a phrase that reads as English in the sentence
       rather than an empty string, which would leave "Staying around , or open to". */
    .replace(/\{city\}/g, (function(){
      try { return leadTown(lead) || 'the area'; } catch (e) { return 'the area'; }
    })());
}

/* ⚠ Any token the copy uses and dripFill does not know about would be delivered
   literally. Belt and braces: strip anything left over rather than mail a curly
   brace to a buyer. Logged, because a token going missing is a content bug worth
   seeing rather than silently swallowing. */
function dripClean(text, where){
  const out = String(text || '');
  const left = out.match(/\{[a-zA-Z_]+\}/g);
  if (left && left.length) {
    console.warn('[drip] unresolved token(s) ' + left.join(',') + ' in ' + (where || 'a step'));
    return out.replace(/\{[a-zA-Z_]+\}/g, '');
  }
  return out;
}

/* Called when the CRM loads. Sends what is due, records what was sent. */
/* ==================== LISTING ALERTS THAT SEND THEMSELVES (server v223) ====================
   ⚠ WHY THIS IS NOW A FUNCTION AND A TIMER. All of this already worked — and it
   only ran inside POST /api/drip/tick, which the CRM calls when an agent loads it.
   So a visitor who asked for new-listing alerts on Saturday evening heard nothing
   until somebody opened the dashboard on Monday.

   That is worse than not capturing the address. It teaches the person that this
   office is slow, and the portals email them in minutes.

   The logic below is unchanged from what the route was already doing. What is new
   is that a timer runs it over EVERY saved search, with no session, so the pace a
   lead chose for themselves — instant, daily, weekly — is the pace they get. */

const SEARCH_GAP = { instant: 0, daily: 20 * 3600000, weekly: 6.5 * 86400000 };

/* Keys being processed right now, shared by the timer and the route. */
const searchInFlight = new Set();

async function searchAlertPass({ keyFilter, origin, why }) {
  let feeds = 0, checked = 0, skipped = 0;
  try {
    /* ⚠ THE ERROR IS READ, not discarded. This was `const { data } = ...` and
       Supabase does not throw — it hands back { data: null, error }. So a database
       failure produced an empty list, which this loop treats as "no saved searches
       are due", which is indistinguishable from a quiet market. The alerts would
       have gone silent and reported success. */
    const { data, error } = await supabase.from(KV_TABLE).select('key,value').ilike('key', keyFilter);
    if (error) throw new Error(error.message);
    for (const row of (data || [])) {
      const rec = row.value;
      if (!rec || rec.pace === 'paused' || !rec.email) continue;
      checked++;
      const since = new Date(rec.lastSent || rec.createdAt).getTime();
      if (Date.now() - since < (SEARCH_GAP[rec.pace] ?? SEARCH_GAP.daily)) { skipped++; continue; }

      /* \u26a0 ONE AT A TIME PER SEARCH. The sweep and the CRM's own tick both run in
         this process and can overlap \u2014 an agent logging in while the timer fires.
         Without this, both read the same record, both decide a listing is new, and
         the lead gets the same email twice. */
      if (searchInFlight.has(row.key)) { skipped++; continue; }
      searchInFlight.add(row.key);
      try {

      const day = new Date(rec.lastSent || rec.createdAt).toISOString().slice(0, 10);
      const rows = await searchRun(rec.criteria || {}, day);
      const seen = rec.sentKeys || [];
      const fresh = rows.filter(r => r.ListingKey && !seen.includes(r.ListingKey));
      if (!fresh.length) {
        rec.lastSent = new Date().toISOString();
        await setSetting(row.key, rec);
        searchInFlight.delete(row.key);
        continue;
      }

      if (mailer) {
        const link = `${origin}/?feed=${searchToken(rec.id)}`;
        const lines = fresh.slice(0, 8).map(r => {
          const price = r.ListPrice ? '$' + Number(r.ListPrice).toLocaleString() : 'Price on request';
          const bb = [r.BedroomsTotal ? r.BedroomsTotal + ' bed' : '',
                      r.BathroomsTotalInteger ? r.BathroomsTotalInteger + ' bath' : '']
                      .filter(Boolean).join(', ');
          const credit = listingCredit(r);
          return `  ${price} — ${r.UnparsedAddress || 'Address on request'}`
               + (r.City ? `, ${r.City}` : '') + (bb ? `\n    ${bb}` : '')
               + (credit ? `\n    ${credit}` : '')
               + `\n    ${origin}/?listing=${encodeURIComponent(r.ListingKey)}`;
        }).join('\n\n');
        const firstName = String(rec.name || '').split(' ')[0] || 'there';
        const shown = fresh.slice(0, 8);
        /* ⚠ The card version is the point of the email — a photo, a price and a
           button beats a list of addresses every time. `text` stays as the
           fallback for clients that will not render HTML. */
        const html = listingEmailHtml({
          first: firstName,
          intro: `New since I last wrote, matching ${searchLabel(rec.criteria)}.`,
          rows: shown,
          origin,
          agentName: rec.agentName,
          agentSlug: slugify(rec.agentName || ''),
          unsub: link,
          more: fresh.length > shown.length
            ? `Plus ${fresh.length - shown.length} more — reply and I will send them over.`
            : '',
        });
        try {
          await mailer.sendMail({
            to: rec.email,
            subject: fresh.length === 1
              ? `One new listing — ${searchLabel(rec.criteria)}`
              : `${fresh.length} new listings — ${searchLabel(rec.criteria)}`,
            html,
            text: `Hi ${firstName},\n\n`
                + `New since I last wrote, matching ${searchLabel(rec.criteria)}:\n\n${lines}\n\n`
                + `Want to see any of them? Just reply.\n\n`
                + `${rec.agentName}\n${BROKERAGE_NAME}\n${BROKERAGE_PHONE}\n${BROKERAGE_ADDRESS}\n\n`
                + `Too many of these, or not enough? Change how often you hear from us, `
                + `or stop them altogether: ${link}`,
          });
          feeds++;
        } catch (e) { console.error('[search] send failed:', e.message); }
      }
      rec.sentKeys = seen.concat(fresh.map(r => r.ListingKey)).slice(-400);
      rec.lastSent = new Date().toISOString();
      await setSetting(row.key, rec);
      } finally { searchInFlight.delete(row.key); }
    }
  } catch (e) {
    console.error('[search] pass failed:', e.message);
    return { sent: feeds, checked, skipped, error: e.message };
  }
  return { sent: feeds, checked, skipped, error: null };
}

/* ==================== THE TIMER ====================
   Every SEARCH_SWEEP_MINUTES, in process, like claimSweep and dripSweep. "Instant"
   means within one sweep, so fifteen minutes by default rather than until Monday. */
const SEARCH_SWEEP_MINUTES = Math.min(Math.max(
  Number(process.env.SEARCH_SWEEP_MINUTES) || 15, 1), 240);

const searchSweepState = {
  everyMinutes: SEARCH_SWEEP_MINUTES,
  startedAt: null, lastAt: null, lastOk: null, lastError: null,
  runs: 0, sent: 0, checked: 0,
};

async function searchAlertSweep() {
  searchSweepState.lastAt = new Date().toISOString();
  searchSweepState.runs++;
  try {
    const r = await searchAlertPass({
      keyFilter: 'savedSearch:%',
      origin: PUBLIC_ORIGIN,          /* no request to read a host from */
      why: 'sweep',
    });
    searchSweepState.lastOk = !r.error;
    searchSweepState.lastError = r.error || null;
    searchSweepState.sent += r.sent;
    searchSweepState.checked = r.checked;
    if (r.sent) {
      console.log(`[search] sweep sent ${r.sent} alert(s) across ${r.checked} saved search(es)`);
    }
  } catch (e) {
    /* \u26a0 Never throws. This runs on a timer with nothing above it to catch, and an
       escaping error would stop the interval for the life of the process — the
       alerts would go quiet again and look exactly like they do now. */
    searchSweepState.lastOk = false;
    searchSweepState.lastError = e.message;
    console.error('[search] sweep failed:', e.message);
  }
}

function startSearchSweep() {
  searchSweepState.startedAt = new Date().toISOString();
  /* \u26a0 Not immediately. A host that restarts in a loop would otherwise run a full
     pass on every boot, and "instant" searches would be re-checked constantly. */
  const t = setInterval(() => { searchAlertSweep().catch(() => {}); },
                        SEARCH_SWEEP_MINUTES * 60 * 1000);
  if (t.unref) t.unref();
  setTimeout(() => { searchAlertSweep().catch(() => {}); }, 90 * 1000).unref?.();
  console.log(`[search] listing alerts will be checked every ${SEARCH_SWEEP_MINUTES} minute(s)`);
}

app.post('/api/drip/tick', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  // The background sweep owns delivery; opening a CRM cannot run a second sender.
  res.json({ok:true,sent:0,feeds:0,tasks:[],scheduled:true});
});

/* Unsubscribe. Public, no session, and it must always work — a broken one is the
   thing that turns a complaint into a penalty. */
app.get('/api/unsub/:pair', async (req, res) => {
  const [leadId, token] = String(req.params.pair || '').split('.');
  if (!leadId || token !== unsubToken(leadId)) {
    return res.status(404).json({ error: 'Not found.' });
  }
  const lead = await getSetting('lead:' + leadId);
  if (!lead) return res.status(404).json({ error: 'Not found.' });
  lead.unsubscribed = true;
  lead.unsubscribedAt = new Date().toISOString();
  if (lead.drip) lead.drip.stopped = true;
  await setSetting('lead:' + leadId, lead);
  console.log(`[drip] ${lead.email || leadId} unsubscribed`);
  res.json({ ok: true, email: lead.email || '' });
});

/* ---------- open house sign-in ----------
   A QR on a sign or an iPad. The visitor signs in on their own phone, which is
   faster than a clipboard, legible, and means they have already given you a
   working email rather than one you have to decipher.

   The token is the only secret, so it is long and the public routes return only
   what a visitor needs to see. Sign-ins become leads through the normal path. */
const OH_FEEDBACK = [
  { k:'impression', q:'First impression?',
    a:['Loved it','Liked it','It was fine','Not for me'] },
  { k:'price', q:'How did the price feel?',
    a:['About right','A bit high','Too high','Good value'] },
  { k:'stage', q:'Where are you in your search?',
    a:['Just looking','Looking seriously','Ready to make an offer','Need to sell first'] },
  { k:'agent', q:'Are you working with an agent?',
    a:['No, not yet','Yes, I have one'] },
];

app.post('/api/openhouse', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const clean = v => String(v == null ? '' : v).slice(0, 200).trim();
  const id = 'oh_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  const token = crypto.randomBytes(16).toString('hex');
  const rec = {
    id, token,
    agentId: sess.agentId, agentName: sess.name || '', agentEmail: sess.email || '',
    address: clean(b.address), listingKey: clean(b.listingKey),
    price: clean(b.price), when: clean(b.when),
    visitors: [], feedbackSent: false,
    createdAt: new Date().toISOString(),
  };
  await setSetting('openHouse:' + sess.agentId + ':' + id, rec);
  await setSetting('ohTok:' + token, { key: 'openHouse:' + sess.agentId + ':' + id });
  console.log(`[openhouse] ${sess.name} opened ${rec.address || 'a house'}`);
  res.json({ ok: true, openHouse: rec });
});

app.get('/api/openhouse/mine', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const out = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value')
      .ilike('key', 'openHouse:' + sess.agentId + ':%');
    (data || []).forEach(r => { if (r.value) out.push(r.value); });
  } catch (e) { console.error('[openhouse] list failed:', e.message); }
  out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.json({ ok: true, openHouses: out });
});

app.delete('/api/openhouse/:id', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'openHouse:' + sess.agentId + ':' + String(req.params.id || '');
  const rec = await getSetting(key);
  if (rec && rec.token) {
    try { await supabase.from(KV_TABLE).delete().eq('key', 'ohTok:' + rec.token); } catch (e) {}
  }
  try { await supabase.from(KV_TABLE).delete().eq('key', key); } catch (e) {}
  res.json({ ok: true });
});

/* What the visitor's phone loads. No session. */
app.get('/api/oh/:token', async (req, res) => {
  const token = String(req.params.token || '').replace(/[^a-f0-9]/gi, '');
  if (token.length < 20) return res.status(404).json({ error: 'Not found.' });
  const ptr = await getSetting('ohTok:' + token);
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  if (!rec) return res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true, openHouse: {
    address: rec.address || '', price: rec.price || '', when: rec.when || '',
    agentName: rec.agentName || '', brokerage: BROKERAGE_NAME,
  }});
});

app.post('/api/oh/:token/signin', async (req, res) => {
  if (!requireSupabase(res)) return;
  const token = String(req.params.token || '').replace(/[^a-f0-9]/gi, '');
  const ptr = await getSetting('ohTok:' + token);
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  if (!rec) return res.status(404).json({ error: 'Not found.' });

  const b = req.body || {};
  const clean = (v, n) => String(v == null ? '' : v).slice(0, n || 120).trim();
  const name = clean(b.name, 80);
  const email = clean(b.email, 120);
  if (!name) return res.status(400).json({ error: 'A name, at least.' });

  const visitor = {
    id: 'v_' + Date.now().toString(36) + '_' + crypto.randomBytes(2).toString('hex'),
    name, email, phone: clean(b.phone, 40),
    hasAgent: !!b.hasAgent,
    at: new Date().toISOString(),
    feedback: null,
  };
  rec.visitors = Array.isArray(rec.visitors) ? rec.visitors : [];
  rec.visitors.push(visitor);
  await setSetting(ptr.key, rec);

  /* Anyone already working with an agent is recorded but not turned into a lead —
     chasing another agent's client is how you end up in front of the association. */
  if (!visitor.hasAgent && email) {
    const lead = {
      id: 'lead_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      name, email, phone: visitor.phone,
      message: 'Signed in at the open house' + (rec.address ? ' at ' + rec.address : '') + '.',
      source: 'open-house',
      mlsKey: rec.listingKey || '', listingLabel: rec.address || '',
      stage: 'New', notes: '',
      assignedAgentId: rec.agentId,
      createdAt: new Date().toISOString(),
    };
    try {
      await setSetting('lead:' + lead.id, lead);
      console.log(`[openhouse] ${name} signed in — lead created for ${rec.agentName}`);
    } catch (e) { console.error('[openhouse] lead failed:', e.message); }
  }

  /* ⚠ This route created the lead and then told nobody. Somebody could scan the
     code, sign in, and walk out without the agent ever knowing they were there —
     which is the entire point of putting a QR code on the door.
     Both sends are fire-and-forget: a mail failure must never make the visitor's
     sign-in appear to fail, because they are standing in the house waiting. */
  if (mailer) {
    // the agent whose open house it is, falling back to the brokerage address
    let agentTo = '';
    try {
      if (rec.agentId && supabase) {
        const { data } = await supabase.from('agents').select('email')
          .eq('id', rec.agentId).maybeSingle();
        if (data && data.email) agentTo = data.email;
      }
    } catch (e) {}
    if (!agentTo) agentTo = await resolveNotifyAddress();

    if (agentTo) {
      mailer.sendMail({
        to: agentTo,
        subject: `Signed in at your open house: ${name}`,
        text: [
          `${name} just signed in${rec.address ? ' at ' + rec.address : ''}.`,
          '',
          `Email: ${visitor.email || 'not given'}`,
          `Phone: ${visitor.phone || 'not given'}`,
          visitor.hasAgent
            ? 'They said they are already working with an agent, so no lead was created.'
            : (visitor.email ? 'A lead has been created and assigned to you.'
                             : 'No email given, so no lead was created.'),
          '',
          BROKERAGE_NAME,
        ].join('\n'),
      }).then(() => console.log(`[openhouse] notified ${agentTo}`))
        .catch(e => console.error('[openhouse] agent notify failed:', e.message));
    } else {
      console.error('[openhouse] nobody to notify — set NOTIFY_EMAIL or give the agent an email.');
    }

    /* And the visitor, while the house is still fresh in their mind. Four
       checkboxes, which is why people actually answer them. */
    if (visitor.email && !visitor.hasAgent) {
      const origin = `${req.protocol}://${req.get('host')}`;
      const first = String(name).trim().split(/\s+/)[0] || 'there';
      const link = `${origin}/?ohf=${token}.${visitor.id}`;
      mailer.sendMail({
        to: visitor.email,
        subject: `Thanks for coming by${rec.address ? ' — ' + rec.address : ''}`,
        text: [
          `Hi ${first},`,
          '',
          `Thanks for stopping by${rec.address ? ' ' + rec.address : ' today'}.`,
          '',
          'If you have thirty seconds, four quick questions would help me a lot — and',
          'it means I only send you places worth your time:',
          link,
          '',
          'Either way, reply to this and I will answer anything about the house or the area.',
          '',
          rec.agentName || '',
          BROKERAGE_NAME,
          BROKERAGE_PHONE,
        ].filter(Boolean).join('\n'),
      }).then(() => console.log(`[openhouse] follow-up sent to ${visitor.email}`))
        .catch(e => console.error('[openhouse] visitor follow-up failed:', e.message));
    }
  } else {
    console.warn('[openhouse] SKIPPED both emails — mailer not configured.');
  }

  res.json({ ok: true, visitorId: visitor.id });
});

/* The follow-up: four checkbox questions, which is why people answer them. */
app.post('/api/openhouse/:id/feedback', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const key = 'openHouse:' + sess.agentId + ':' + String(req.params.id || '');
  const rec = await getSetting(key);
  if (!rec) return res.status(404).json({ error: 'Not found.' });
  if (!mailer) return res.status(503).json({ error: 'Email is not set up.' });

  const origin = `${req.protocol}://${req.get('host')}`;
  let sent = 0;
  for (const v of (rec.visitors || [])) {
    if (!v.email || v.feedback) continue;
    const link = `${origin}/?ohf=${rec.token}.${v.id}`;
    try {
      await mailer.sendMail({
        to: v.email,
        subject: `Thanks for coming by${rec.address ? ' — ' + rec.address : ''}`,
        text: `Hi ${String(v.name).split(' ')[0]},\n\n`
            + `Thanks for stopping by${rec.address ? ' ' + rec.address : ''} today.\n\n`
            + `Four quick questions, all checkboxes — it takes about ten seconds and it `
            + `genuinely helps:\n${link}\n\n`
            + `And if you'd like to see it again, or see something else, just reply.\n\n`
            + `${rec.agentName}\n${BROKERAGE_NAME}\n${BROKERAGE_PHONE}`,
      });
      sent++;
    } catch (e) { console.error('[openhouse] feedback email failed:', e.message); }
  }
  rec.feedbackSent = true;
  await setSetting(key, rec);
  console.log(`[openhouse] ${sess.name} asked ${sent} visitor(s) for feedback`);
  res.json({ ok: true, sent });
});

app.get('/api/ohf/:pair', async (req, res) => {
  const [token, vid] = String(req.params.pair || '').split('.');
  const t = String(token || '').replace(/[^a-f0-9]/gi, '');
  if (t.length < 20) return res.status(404).json({ error: 'Not found.' });
  const ptr = await getSetting('ohTok:' + t);
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  const v = (rec && rec.visitors || []).find(x => x.id === vid);
  if (!rec || !v) return res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true,
    address: rec.address || '', agentName: rec.agentName || '',
    brokerage: BROKERAGE_NAME, firstName: String(v.name || '').split(' ')[0],
    already: !!v.feedback, questions: OH_FEEDBACK });
});

app.post('/api/ohf/:pair', async (req, res) => {
  const [token, vid] = String(req.params.pair || '').split('.');
  const t = String(token || '').replace(/[^a-f0-9]/gi, '');
  const ptr = await getSetting('ohTok:' + t);
  if (!ptr || !ptr.key) return res.status(404).json({ error: 'Not found.' });
  const rec = await getSetting(ptr.key);
  const v = (rec && rec.visitors || []).find(x => x.id === vid);
  if (!rec || !v) return res.status(404).json({ error: 'Not found.' });

  const answers = {};
  OH_FEEDBACK.forEach(q => {
    const a = String((req.body || {})[q.k] || '').slice(0, 60);
    if (q.a.includes(a)) answers[q.k] = a;
  });
  answers.note = String((req.body || {}).note || '').slice(0, 600);
  v.feedback = Object.assign({ at: new Date().toISOString() }, answers);
  await setSetting(ptr.key, rec);

  if (mailer && rec.agentEmail) {
    const lines = OH_FEEDBACK.filter(q => answers[q.k])
      .map(q => `  ${q.q}  ${answers[q.k]}`).join('\n');
    mailer.sendMail({
      to: rec.agentEmail,
      subject: `Feedback from ${v.name}${rec.address ? ' — ' + rec.address : ''}`,
      text: `${v.name} answered your open house questions.\n\n${lines}`
          + (answers.note ? `\n\n  "${answers.note}"` : '')
          + `\n\n${BROKERAGE_NAME}`,
    }).catch(e => console.error('[openhouse] notify failed:', e.message));
  }
  res.json({ ok: true });
});

/* ---------- public review submission ----------
   A visitor has no session, and public writes are limited to lead: keys — so the
   review form was posting straight into a 401 and the visitor was thanked for a
   review nobody ever received. Rather than opening up public writes to a settings
   key, reviews come through here: validated, forced to pending, and the broker is
   told about it. */
app.post('/api/review', async (req, res) => {
  if (!requireSupabase(res)) return;
  const b = req.body || {};
  const author = String(b.author || '').trim().slice(0, 80);
  const text   = String(b.text || '').trim().slice(0, 2000);
  const rating = Math.max(1, Math.min(5, parseInt(b.rating, 10) || 5));
  const agentId = String(b.agentId || '').trim().slice(0, 60);

  if (!author || !text) return res.status(400).json({ error: 'A name and a few words, please.' });
  if (text.length < 4) return res.status(400).json({ error: 'Tell us a little more.' });

  const review = {
    id: 'rv_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    author, text, rating, agentId,
    status: 'pending',                       // never public until the broker clears it
    submittedAt: new Date().toISOString(),
  };

  try {
    const list = (await getSetting('settings:testimonials')) || [];
    const arr = Array.isArray(list) ? list : [];
    // light flood guard: same name and text within the hour is a double submit
    const hourAgo = Date.now() - 3600000;
    const dupe = arr.some(r => r.author === author && r.text === text &&
                          new Date(r.submittedAt || 0).getTime() > hourAgo);
    if (dupe) return res.json({ ok: true, duplicate: true });

    arr.push(review);
    await setSetting('settings:testimonials', arr);
    console.log(`[review] ${author} left a ${rating}-star review${agentId ? ' for ' + agentId : ''}`);
  } catch (e) {
    console.error('[review] save failed:', e.message);
    return res.status(500).json({ error: 'Could not save that just now.' });
  }

  // tell the broker, and the agent it was about
  if (mailer) {
    const stars = '\u2605'.repeat(rating) + '\u2606'.repeat(5 - rating);
    const to = [];
    try {
      const notify = await resolveNotifyAddress();
      if (notify) to.push(notify);
      if (agentId) {
        const { data: ag } = await supabase.from('agents')
          .select('email,active').eq('id', agentId).maybeSingle();
        if (ag && ag.email && ag.active !== false && !to.includes(ag.email)) to.push(ag.email);
      }
    } catch (e) {}
    for (const addr of to) {
      mailer.sendMail({
        to: addr,
        subject: `New review from ${author} — ${rating} star${rating === 1 ? '' : 's'}`,
        text: `${author} left a review on bamacoast.com.\n\n${stars}\n\n"${text}"\n\n`
            + `It is waiting for approval and is not showing publicly yet.\n`
            + `Approve or decline it under Reviews in the CRM.\n\n${BROKERAGE_NAME}`,
      }).then(() => console.log(`[review] notified ${addr}`))
        .catch(e => console.error('[review] notify failed:', e.message));
    }
  } else {
    console.warn('[review] SKIPPED notification — mailer not configured.');
  }

  res.json({ ok: true });
});

/* ---------- campaign attribution on the server ----------
   The client stamps leads it creates. This covers the ones that arrive through
   the API — the public lead form and anything added later — so a campaign can
   never be lost just because a new form forgot to call stampLead(). */
function cleanCampaign(c) {
  if (!c || typeof c !== 'object') return null;
  const keep = ['utm_source','utm_medium','utm_campaign','utm_term','utm_content',
                'gclid','fbclid','msclkid','ttclid','li_fat_id',
                'referrer','landedOn','at'];
  const one = o => {
    if (!o || typeof o !== 'object') return null;
    const out = {};
    keep.forEach(k => { if (o[k]) out[k] = String(o[k]).slice(0, 300); });
    return Object.keys(out).length ? out : null;
  };
  const first = one(c.first) || one(c);
  const last = one(c.last);
  if (!first && !last) return null;
  return last ? { first, last } : { first };
}

/* A campaign in words, for the lead card: "Facebook · gulf-shores-condos". */
function campaignLabel(c) {
  const f = c && (c.first || c);
  if (!f) return '';
  const bits = [];
  if (f.utm_source) bits.push(f.utm_source);
  if (f.utm_campaign) bits.push(f.utm_campaign);
  if (!bits.length && f.gclid) bits.push('Google Ads');
  if (!bits.length && f.fbclid) bits.push('Facebook');
  if (!bits.length && f.referrer) {
    try { bits.push(new URL(f.referrer).hostname.replace(/^www\./, '')); } catch (e) {}
  }
  return bits.join(' \u00b7 ');
}

/* ---------- ideas from the people using this every day ----------
   One button in the CRM, straight to the broker. Deliberately its own route
   rather than a kv key an agent may write: settings:ideas is not in
   AGENT_READABLE, so agents cannot read each other's notes or edit the list —
   they can only add through here and read their own back through /api/ideas.
   The same reasoning as the public review form, one step further in. */
const IDEAS_KEY = 'settings:ideas';
const IDEAS_MAX = 500;          // oldest fall off; the list cannot grow without bound
const IDEA_MAX_CHARS = 2000;

app.post('/api/idea', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await getSession(req);
  if (!sess) return res.status(401).json({ error: 'Sign in to send an idea.' });

  const b = req.body || {};
  const text = String(b.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Write something first.' });
  if (text.length > IDEA_MAX_CHARS) {
    return res.status(400).json({ error: `Keep it under ${IDEA_MAX_CHARS} characters.` });
  }
  const area = String(b.area || '').trim().slice(0, 60);

  // Who sent it, resolved server-side. An agent cannot put someone else's name on it.
  let who = sess.agentId;
  try {
    const { data } = await supabase.from('agents').select('name').eq('id', sess.agentId).maybeSingle();
    if (data && data.name) who = data.name;
  } catch (e) { /* fall back to the id — never block the save on a lookup */ }

  const idea = {
    id: 'i_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    agentId: sess.agentId,
    agentName: who,
    area,
    text,
    at: new Date().toISOString(),
    read: false,
    archived: false,
  };

  /* Save first, notify second. The review form taught us this the hard way:
     thanking someone for something that was never stored is worse than an
     error message. If the email fails the idea is still safely on the list. */
  try {
    const { data } = await supabase.from(KV_TABLE).select('value').eq('key', IDEAS_KEY).maybeSingle();
    const list = Array.isArray(data && data.value) ? data.value : [];
    list.unshift(idea);
    const trimmed = list.slice(0, IDEAS_MAX);
    const { error } = await supabase.from(KV_TABLE)
      .upsert({ key: IDEAS_KEY, value: trimmed }, { onConflict: 'key' });
    if (error) throw new Error(error.message);
    console.log(`[idea] saved from ${who}${area ? ' about ' + area : ''}`);
  } catch (e) {
    console.error('[idea] save failed:', e.message);
    return res.status(500).json({ error: 'Could not save that. Please try again.' });
  }

  if (mailer) {
    const addr = await resolveNotifyAddress();
    if (addr) {
      mailer.sendMail({
        to: addr,
        subject: `Idea from ${who}${area ? ' — ' + area : ''}`,
        text: `${who} sent this from the CRM${area ? `, about ${area}` : ''}:\n\n${text}\n\n`
            + `It is on the list under Settings \u2192 Ideas from your agents.\n${BROKERAGE_NAME}`,
      }).then(() => console.log(`[idea] notified ${addr}`))
        .catch(e => console.error('[idea] notify failed:', e.message));
    } else {
      console.error('[idea] no destination address — set NOTIFY_EMAIL or make sure a broker exists.');
    }
  } else {
    console.warn('[idea] SKIPPED notification — mailer not configured.');
  }

  res.json({ ok: true, idea });
});

/* Staff see every idea. An agent sees only their own, so the button feels like
   it goes somewhere rather than into a void — without turning the list into a
   place where agents read each other's complaints. */
app.get('/api/ideas', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await getSession(req);
  if (!sess) return res.status(401).json({ error: 'Sign in to see these.' });
  try {
    const { data } = await supabase.from(KV_TABLE).select('value').eq('key', IDEAS_KEY).maybeSingle();
    const list = Array.isArray(data && data.value) ? data.value : [];
    res.json({ ideas: isStaff(sess) ? list : list.filter(i => i && i.agentId === sess.agentId) });
  } catch (e) {
    console.error('[GET /api/ideas] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ---------- client password reset ----------
   Agents have reset_token / reset_expires columns; the clients table does not,
   and adding columns by hand in Supabase is a step that is easy to get wrong.
   Tokens live in kv_store instead as clientReset:<token> — no schema change,
   and they are deleted the moment they are used.

   The reply is deliberately identical whether or not the email has an account,
   so this cannot be used to discover which addresses are registered.         */
app.post('/api/client/forgot-password', async (req, res) => {
  if (!requireSupabase(res)) return;
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const generic = { ok: true, message: 'If that email has an account, a reset link is on its way.' };
  if (!email) return res.json(generic);
  try {
    const { data } = await supabase.from('clients').select('id,name,email').eq('email', email).maybeSingle();
    if (data) {
      const token = crypto.randomBytes(24).toString('hex');
      await setSetting('clientReset:' + token, {
        clientId: data.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),   // 1 hour
      });
      if (mailer) {
        const link = `${req.protocol}://${req.get('host')}/?creset=${token}`;
        const first = String(data.name || '').trim().split(/\s+/)[0] || 'there';
        await mailer.sendMail({
          to: data.email,
          subject: `Reset your ${BROKERAGE_NAME} password`,
          text: `Hi ${first},

Someone asked to reset the password on your bamacoast.com account. If that was you,
set a new one here — the link works for one hour:

${link}

If it wasn't you, nothing has changed and you can ignore this.

${BROKERAGE_NAME}
${BROKERAGE_PHONE}
bamacoast.com`,
        }).catch(e => console.error('[client reset email] failed:', e.message));
        console.log(`[client reset] link sent to ${data.email}`);
      } else {
        console.warn('[client reset] SKIPPED — mailer not configured.');
      }
    } else {
      console.log('[client reset] request for an address with no account');
    }
  } catch (e) { console.error('[client reset] failed:', e.message); }
  res.json(generic);
});

app.post('/api/client/reset-password', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { token, password } = req.body || {};
  if (!token || !password) return res.status(400).json({ error: 'Missing token or password.' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  try {
    const rec = await getSetting('clientReset:' + token);
    if (!rec || !rec.clientId)
      return res.status(400).json({ error: 'This link is not valid, or it has already been used.' });
    if (rec.expiresAt && new Date(rec.expiresAt) < new Date()) {
      await supabase.from('kv_store').delete().eq('key', 'clientReset:' + token);
      return res.status(400).json({ error: 'This link has expired — please request a new one.' });
    }
    const { data: client } = await supabase.from('clients')
      .select('id,name,email').eq('id', rec.clientId).maybeSingle();
    if (!client) return res.status(400).json({ error: 'That account no longer exists.' });

    await supabase.from('clients')
      .update({ password_hash: hashPassword(String(password)) }).eq('id', client.id);
    // single use
    await supabase.from('kv_store').delete().eq('key', 'clientReset:' + token);
    console.log(`[client reset] password changed for ${client.email}`);

    // sign them straight in rather than making them type it again
    const sessToken = await createClientSession(client.id);
    const { data: full } = await supabase.from('clients').select('*').eq('id', client.id).maybeSingle();
    res.json({ ok: true, token: sessToken, client: full ? clientPublic(full) : null });
  } catch (e) {
    console.error('[client reset] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/client/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!(await requireClientSelf(req, res, req.params.id))) return;
  const { data, error } = await supabase.from('clients').select('*').eq('id', req.params.id).maybeSingle();
  if (error || !data) return res.status(404).json({ error: 'Account not found.' });
  res.json({ ok: true, client: clientPublic(data) });
});

app.post('/api/client/:id/favorites', async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!(await requireClientSelf(req, res, req.params.id))) return;
  const { favorites } = req.body || {};
  const { error } = await supabase.from('clients').update({ favorites: favorites || [] }).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

app.post('/api/client/:id/saved-searches', async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!(await requireClientSelf(req, res, req.params.id))) return;
  const { savedSearches } = req.body || {};
  const { error } = await supabase.from('clients').update({ saved_searches: savedSearches || [] }).eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// ---------- Agent/broker accounts (real email + password login) ----------
function agentPublic(row) {
  return { id: row.id, name: row.name, email: row.email, phone: row.phone || '', role: row.role, reviewLink: row.review_link || '', active: row.active !== false, lastLogin: row.last_login || null, createdAt: row.created_at || null };
}

app.post('/api/agent/setup', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { name, email, password, setupKey } = req.body || {};
  const expected = process.env.BROKER_SETUP_KEY;
  if (!expected || setupKey !== expected) return res.status(403).json({ error: 'Invalid or missing setup key.' });
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const { count } = await supabase.from('agents').select('id', { count: 'exact', head: true });
    if (count > 0) return res.status(409).json({ error: 'A broker account already exists — please log in instead.' });
    const id = 'agent_' + Date.now();
    const password_hash = hashPassword(password);
    const { error } = await supabase.from('agents').insert({ id, name, email: normalizedEmail, password_hash, role: 'broker' });
    if (error) return res.status(500).json({ error: error.message });
    const sess = await createSession({ id, name, role: 'broker' },
                                     !!(req.body || {}).remember);
    res.json({ ok: true, agent: { id, name, email: normalizedEmail, phone: '', role: 'broker' }, token: sess.token, expiresAt: sess.expiresAt });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agent/forgot-password', async (req, res) => {
  if (!requireSupabase(res)) return;
  const normalizedEmail = (req.body?.email || '').trim().toLowerCase();
  // Always respond the same way whether or not the email exists, so this
  // can't be used to check which emails have accounts.
  const genericReply = { ok: true, message: 'If that email has an account, a reset link has been sent.' };
  if (!normalizedEmail) return res.json(genericReply);
  /* ⚠ The generic reply above is correct and stays — it stops this route being used to
     discover which addresses have accounts. But it was paired with NO logging and a
     swallowed send error, so when a reset produced no email there was no way to tell
     whether the address matched, whether mail was configured, or whether the send
     failed. Silent to the CALLER is right; silent to the LOG is not. */
  try {
    /* ⚠ ilike, not eq. Agent emails are lower-cased on creation, but any record made
       before that or edited by hand in Supabase keeps its capitals — and an exact match
       then finds nothing and reports success. */
    const { data } = await supabase.from('agents')
      .select('id,name,email').ilike('email', normalizedEmail).maybeSingle();
    if (!data) {
      console.warn(`[reset] no agent matches ${normalizedEmail} — nothing sent`);
      return res.json(genericReply);
    }
    const token = crypto.randomBytes(24).toString('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour
    const { error: upErr } = await supabase.from('agents')
      .update({ reset_token: token, reset_expires: expires }).eq('id', data.id);
    if (upErr) {
      console.error(`[reset] could not store the token for ${data.email}:`, upErr.message);
      return res.json(genericReply);
    }
    if (!mailer) {
      console.error('[reset] SKIPPED — mailer not configured. Set RESEND_API_KEY.');
      return res.json(genericReply);
    }
    const resetUrl = `${req.protocol}://${req.get('host')}/?reset=${token}`;
    try {
      await mailer.sendMail({
        to: data.email,
        subject: `Reset your ${BROKERAGE_NAME} CRM password`,
        text: `Hi ${data.name},\n\nSomeone requested a password reset for your ${BROKERAGE_NAME} CRM account. If this was you, set a new password here (link expires in 1 hour):\n\n${resetUrl}\n\nIf you didn't request this, you can ignore this email.`,
      });
      console.log(`[reset] link sent to ${data.email}`);
    } catch (e) {
      console.error(`[reset] send FAILED for ${data.email}:`, e.message);
    }
  } catch (e) {
    console.error('[reset] failed:', e.message);
  }
  res.json(genericReply);
});

app.post('/api/agent/reset-password', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { token, password } = req.body || {};
  if (!token || !password) return res.status(400).json({ error: 'Missing token or password.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  try {
    const { data, error } = await supabase.from('agents').select('id,reset_expires').eq('reset_token', token).maybeSingle();
    if (error || !data) return res.status(400).json({ error: 'This reset link is invalid or has already been used.' });
    if (!data.reset_expires || new Date(data.reset_expires) < new Date()) return res.status(400).json({ error: 'This reset link has expired — please request a new one.' });
    const password_hash = hashPassword(password);
    await supabase.from('agents').update({ password_hash, reset_token: null, reset_expires: null }).eq('id', data.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agent/logout', async (req, res) => {
  const hdr = req.headers.authorization || '';
  const token = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
  /* ⚠ Clearing the memory copy is not optional. Sessions are cached in this
     process (see sessionCache), so deleting only the database row would leave a
     "logged out" token working until it expired — logout that does not log you
     out. This runs first, and unconditionally, because it cannot fail. */
  uncacheSession(token);
  let cleared = true;
  if (token) {
    try {
      const { error } = await supabase.from('kv_store').delete().eq('key', 'session:' + token);
      if (error) { cleared = false; console.error('[logout] row not deleted:', error.message); }
    } catch (e) { cleared = false; console.error('[logout] delete threw:', e && e.message); }
  }
  /* The caller is told, because a session still in the database can be used from
     another process or after a restart. The token is dead in THIS process either
     way, so the answer is still ok:true. */
  res.json({ ok: true, rowDeleted: cleared });
});

app.get('/api/session', async (req, res) => {
  const sess = await getSession(req);
  if (!sess) return res.status(401).json({ error: 'No session.' });
  res.json({ ok: true, agentId: sess.agentId, role: sess.role, name: sess.name, expiresAt: sess.expiresAt });
});

app.post('/api/agent/login', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { email, password } = req.body || {};
  const normalizedEmail = (email || '').trim().toLowerCase();
  try {
    const { data, error } = await withDbTimeout(
      supabase.from('agents').select('*').eq('email', normalizedEmail).maybeSingle(),
      'agents lookup');

    /* ⚠ This was `if (error || !data)` → 401 "No account found with that email."
       A database error and a missing account are not the same event, and saying
       the wrong one cost an afternoon on 18 November: the agents table was
       failing, the login said the account did not exist, and the broker
       reasonably concluded his own credentials were wrong. The two are told
       apart now, and a database fault is a 503 — not a 401 — so it cannot be
       mistaken for a rejected password. */
    if (error) {
      console.error('[login] agents lookup FAILED:', error.message);
      /* ⚠ This used to say "the agents table cannot be read", which on
         18 November pointed at one table while the entire database was timing
         out. The message names what is certain — the read failed — and sends you
         to the check that can tell the difference, rather than guessing at a
         cause from inside the one route that noticed. */
      return res.status(503).json({
        error: 'Sign-in is unavailable: the database did not answer. This is not '
             + 'your email or your password. Open /api/agent/login-check to see '
             + 'whether this is one table or the whole database.',
        detail: errShape(error), stage: 'agents-read', dbFault: true,
      });
    }
    if (!data) return res.status(401).json({ error: 'No account found with that email.' });
    if (!verifyPassword(password, data.password_hash)) return res.status(401).json({ error: 'Incorrect password.' });
    if (data.active === false) return res.status(403).json({ error: 'This account has been deactivated. Contact your broker.' });

    /* Stamping last_login is a convenience, never a reason to block a sign-in
       that has already been earned. It used to be awaited bare, so a write
       failure here threw and became a 500 on a correct password. */
    try {
      const { error: stampErr } = await supabase.from('agents')
        .update({ last_login: new Date().toISOString() }).eq('id', data.id);
      if (stampErr) console.warn('[login] last_login not stamped:', stampErr.message);
    } catch (e) { console.warn('[login] last_login threw:', e.message); }

    /* The tick box on the sign-in form, honored at last. */
    const sess = await createSession(data, !!(req.body || {}).remember);
    res.json({
      ok: true, agent: agentPublic(data), token: sess.token, expiresAt: sess.expiresAt,
      /* False means the session is held in this process only: it works now and
         is gone on the next restart. The interface can warn instead of silently
         logging them out later. */
      persisted: sess.persisted,
    });
  } catch (e) {
    /* supabase-js resolves with {data,error} for a database fault, so reaching
       here means something threw — a network failure, DNS, a dead pooler. That
       is infrastructure, not a credential problem, and it is reported as such. */
    console.error('[login] THREW:', e && e.message);
    res.status(503).json({
      error: 'Sign-in is unavailable because the database could not be reached. '
           + 'This is not your email or your password.',
      detail: e && e.message, stage: 'threw', dbFault: true,
    });
  }
});

/* ---------- why can't I sign in? ----------
   Unauthenticated on purpose: when sign-in is the thing that is broken, a
   diagnostic behind sign-in is no use. It reports only infrastructure — whether
   each table answers and whether the session store accepts a write — and
   deliberately NOT whether any particular email exists, which would hand anyone
   an account-enumeration oracle. Built after client sign-in kept working while
   agent sign-in did not, because the two paths differ in exactly one way and
   nothing on the site could show which side was failing. */
/* Everything an error object might be carrying, with the empty parts dropped so
   the answer stays readable. A failure with no message at all still shows its
   code, its cause, or at minimum its type. */
function errShape(e) {
  if (!e) return null;
  if (typeof e === 'string') return { message: e };
  const out = {
    message: e.message || '', code: e.code || '', details: e.details || '',
    hint: e.hint || '', name: e.name || '',
  };
  if (e.cause) {
    out.cause = {
      message: e.cause.message || '', code: e.cause.code || '',
      errno: e.cause.errno == null ? '' : String(e.cause.errno),
    };
    if (!out.cause.message && !out.cause.code && !out.cause.errno) delete out.cause;
  }
  for (const k of Object.keys(out)) if (out[k] === '') delete out[k];
  /* Never hand back a bare {} — that is the empty-string bug in another costume. */
  if (!Object.keys(out).length) {
    return { message: 'the error carried no message, code or cause',
             raw: String(e).slice(0, 200) };
  }
  return out;
}

app.get('/api/agent/login-check', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!supabase) return res.status(503).json({ ok: false, error: 'No database configured.' });

  const probe = async (table) => {
    const t0 = Date.now();
    try {
      const { error } = await withDbTimeout(
        supabase.from(table).select('*', { count: 'exact', head: true }),
        'probe ' + table, DIAG_TIMEOUT_MS);
      /* ⚠ This reported `error.message` alone and printed error:"" on
         18 November — the one field that happened to be empty, so the check said
         "not reachable" and nothing about why. A Postgres error from supabase-js
         carries code, details and hint beside message, and a transport failure
         carries a cause chain instead; whichever is present is what is wanted, so
         all of them are passed through. */
      return error
        ? { reachable: false, ms: Date.now() - t0, error: errShape(error) }
        : { reachable: true,  ms: Date.now() - t0 };
    } catch (e) {
      return { reachable: false, ms: Date.now() - t0, threw: errShape(e) };
    }
  };

  /* ⚠ These ran one after another, and so did the session-store test below.
     With a wedged database every one of them waits out its full ceiling, so the
     page took the SUM of them to answer — forty seconds in the worst case,
     which a person reads as a spinner, not as a result. They do not depend on
     each other, so they go together. */
  const [agents, clients, kv] = await Promise.all([
    probe('agents'), probe('clients'), probe(KV_TABLE),
  ]);

  /* The session store, exercised the way sign-in exercises it: a real write and
     a real read back. A read-only database passes a read and fails here, which
     is the case that breaks sign-in while the rest of the site looks fine. It
     reuses one fixed key, overwritten on each check, so this cannot accumulate
     rows in a database that may already be tight on space. */
  const k = 'diag:login-check';
  const t0 = Date.now();
  /* The write must precede the read for the round trip to mean anything, so
     these two stay in order — but on the diagnostic's short ceiling. */
  const wrote = await setSetting(k, { at: new Date().toISOString() }, DIAG_TIMEOUT_MS);
  /* ⚠ If the write never landed, reading it back answers nothing that is not
     already known, and on a wedged database it costs another full ceiling —
     which pushed this page to twelve seconds, still long enough to read as a
     spinner. Skipped when there is nothing to read back. */
  const readBack = wrote ? await getSetting(k, DIAG_TIMEOUT_MS) : null;
  /* setSetting and getSetting answer false/null and keep the reason to
     themselves, which is right for 55 call sites and useless in a diagnostic. So
     the table is also probed directly, purely to carry the error text out. */
  const sessionStore = {
    writable: !!wrote, readable: !!readBack, ms: Date.now() - t0,
    table: KV_TABLE, tableReachable: kv.reachable,
    error: kv.error || kv.threw || undefined,
  };

  /* ⚠ The first version of this tested `agents` first and blamed it, and on
     18 November it reported "the agents table is not answering" when `clients`
     and the session store were just as dead — the whole database was timing out.
     A diagnostic that names one component while three are down sends you to the
     wrong place, which is worse than staying quiet. So the WIDEST true statement
     is made first, and a single table is only named once the others are known to
     be healthy. */
  const nothingWorks = !agents.reachable && !clients.reachable
                       && !sessionStore.writable && !sessionStore.readable;
  const slow = [agents.ms, clients.ms, sessionStore.ms].some(m => m >= 2000);

  const verdict = nothingWorks
      ? 'The whole database is unreachable — every table and the session store '
        + 'failed' + (slow ? ', all of them by timing out' : '') + '. This is not '
        + 'specific to sign-in: anything that touches the database is down. Check '
        + 'the Supabase project status and its disk usage, because a database that '
        + 'has hit its storage limit goes read-only and times out exactly like this. '
        + 'Listings keep working regardless, since they come from the MLS feed.'
    : !agents.reachable && clients.reachable
      ? 'The agents table alone is not answering, while clients is fine — this is '
        + 'why agent sign-in fails and client sign-in does not.'
    : !agents.reachable
      ? 'The agents table is not answering.'
    : !sessionStore.writable
      ? 'The tables answer, but the session store will not accept a write, so a '
        + 'sign-in cannot be saved.'
    : !sessionStore.readable
      ? 'A session can be written but not read back.'
    : 'Both tables answer and the session store reads and writes. Sign-in should work.';

  res.json({
    ok: agents.reachable && clients.reachable
        && sessionStore.writable && sessionStore.readable,
    verdict,
    /* Named so it cannot be read as "agents is the problem" when it is not. */
    everythingDown: nothingWorks,
    timedOut: slow,
    agents, clients, sessionStore,
    cachedSessions: sessionCache.size,
    checkedAt: new Date().toISOString(),
  });
});

// The qualifying broker must always be able to get in. Locking or deleting that
// account would leave the brokerage with no way to administer the CRM, so it's
// refused at the server rather than only hidden in the interface.
// Roles: broker (one owner) > admin (full CRM, restricted around the broker) > agent.
function normalizeRole(r) {
  const v = String(r || '').toLowerCase();
  if (v === 'broker') return 'broker';
  if (v === 'admin') return 'admin';
  return 'agent';
}

/* ---------- admin approval + bypass ----------
   An admin can do everything except touch the broker's own account. To do that
   they either request approval, or use a bypass code the broker has issued. */
/* ==================== THE KEY-VALUE HELPERS ====================
   ⚠ These two are the single most load-bearing pair of functions in the file — 55
   call sites between them — and until server 127 they could not report a failure.

   supabase-js does NOT throw on a database error. It resolves with `{ data, error }`.
   So the `catch` blocks these used to have never fired for the thing they were there
   to catch, and `setSetting` returned TRUE on a failed write. It did not hide
   failures; it reported them as successes.

   That is behind at least three bugs found so far: a removed CMA that stayed on
   screen, a quiz reset that silently did nothing, and a password-reset token that was
   never stored. Only 3 of the 55 callers check the return value, so the log is the
   only place a failure can surface — which is why every failure now logs. */
async function getSetting(key, timeoutMs) {
  if (!supabase) return null;
  try {
    const { data, error } = await withDbTimeout(supabase.from(KV_TABLE)
      .select('value').eq('key', key).maybeSingle(), 'kv read ' + key, timeoutMs);
    if (error) {
      console.error(`[kv] READ FAILED for "${key}":`, error.message);
      return null;
    }
    return data ? data.value : null;
  } catch (e) {
    console.error(`[kv] READ THREW for "${key}":`, e.message);
    return null;
  }
}

async function setSetting(key, value, timeoutMs) {
  if (!supabase) {
    console.error(`[kv] WRITE SKIPPED for "${key}" — no database configured`);
    return false;
  }
  try {
    const { error } = await withDbTimeout(supabase.from(KV_TABLE)
      .upsert({ key, value }, { onConflict: 'key' }), 'kv write ' + key, timeoutMs);
    if (error) {
      /* ⚠ The loud one. A write that fails silently is how a broker presses Save,
         sees "Saved", and finds the change gone tomorrow. */
      console.error(`[kv] WRITE FAILED for "${key}":`, error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.error(`[kv] WRITE THREW for "${key}":`, e.message);
    return false;
  }
}

/* ⚠ A real delete, because setSetting(key, null) is NOT one — it upserts a null
   value and leaves the row. Use this. */
/* Write, and answer 500 if it did not stick. Returns false once it has already sent
   the response, so a route reads:  if (!await mustSet(res, key, val)) return;
   ⚠ 27 routes still report success without checking. They all LOG a failure now, which
   is the safety net, but anywhere a person is told "Saved" should use this. */
async function mustSet(res, key, value) {
  const ok = await setSetting(key, value);
  if (!ok) res.status(500).json({ error: 'That did not save. Try again.' });
  return ok;
}

async function delSetting(key) {
  if (!supabase) return false;
  try {
    const { error } = await supabase.from(KV_TABLE).delete().eq('key', key);
    if (error) {
      console.error(`[kv] DELETE FAILED for "${key}":`, error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.error(`[kv] DELETE THREW for "${key}":`, e.message);
    return false;
  }
}

async function bypassCodeValid(code) {
  if (!code) return false;
  const rec = await getSetting('settings:adminBypass');
  if (!rec || !rec.code) return false;
  if (String(rec.code) !== String(code).trim()) return false;
  if (rec.expiresAt && new Date(rec.expiresAt) < new Date()) return false;
  if (rec.singleUse && rec.usedAt) return false;
  if (rec.singleUse) {
    rec.usedAt = new Date().toISOString();
    await setSetting('settings:adminBypass', rec);
  }
  return true;
}

async function isBrokerAccount(id) {
  if (!supabase || !id) return false;
  try {
    const { data } = await supabase.from('agents').select('role').eq('id', id).maybeSingle();
    return !!(data && data.role === 'broker');
  } catch (e) { return false; }
}

// Broker issues a bypass code for an admin.
app.post('/api/admin/bypass', async (req, res) => {
  // Only the qualifying broker may issue a code — an admin issuing their own
  // would defeat the protection entirely.
  {const sess = await getSession(req);
   if (!sess || sess.role !== 'broker') return res.status(403).json({ error: 'Only the broker can issue a bypass code.' });}
  const { hours, singleUse } = req.body || {};
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const rec = {
    code,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (Number(hours) || 24) * 3600 * 1000).toISOString(),
    singleUse: singleUse !== false,
    usedAt: null,
  };
  const ok = await setSetting('settings:adminBypass', rec);
  if (!ok) return res.status(500).json({ error: 'Could not save the code.' });
  res.json({ ok: true, code, expiresAt: rec.expiresAt, singleUse: rec.singleUse });
});

app.post('/api/admin/bypass/revoke', async (req, res) => {
  {const sess = await getSession(req);
   if (!sess || sess.role !== 'broker') return res.status(403).json({ error: 'Only the broker can revoke a bypass code.' });}
  await setSetting('settings:adminBypass', { code: null, revokedAt: new Date().toISOString() });
  res.json({ ok: true });
});

app.post('/api/admin/bypass/check', async (req, res) => {
  const ok = await bypassCodeValid((req.body || {}).code);
  res.json({ ok });
});

app.post('/api/agent/:id/set-active', async (req, res) => {
  {const sess = await getSession(req);
   if (!isStaff(sess)) {
     console.warn(`[security] unauthenticated attempt to lock/unlock agent ${req.params.id}`);
     return res.status(403).json({ error: 'Not permitted.' });
   }}
  if (!requireSupabase(res)) return;
  const { active } = req.body || {};
  if (!active && await isBrokerAccount(req.params.id)) {
    if (!(await bypassCodeValid((req.body || {}).bypassCode))) {
      console.warn(`[security] refused attempt to lock broker account ${req.params.id}`);
      return res.status(403).json({ error: "The broker account is protected. Request approval or use a bypass code." });
    }
    console.warn(`[security] broker account ${req.params.id} locked using a bypass code`);
  }
  try {
    const { error } = await supabase.from('agents').update({ active: !!active }).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agent/:id/review-link', async (req, res) => {
  {const sess = await requireSession(req, res); if (!sess) return;
   if (sess.agentId !== req.params.id && !isStaff(sess)) {
     return res.status(403).json({ error: 'You can only set your own review link.' });
   }}
  if (!requireSupabase(res)) return;
  const { reviewLink } = req.body || {};
  try {
    const { error } = await supabase.from('agents').update({ review_link: reviewLink || '' }).eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/agent/list', async (req, res) => {
  // The sign-in screen calls this before anyone is logged in (to tell first-run
  // setup from a normal login), and public lead capture uses it to find the
  // broker. So it stays reachable — but contact details are staff-only.
  const sess = await getSession(req);
  if (!requireSupabase(res)) return;
  try {
    /* ⚠ Timed. The sign-in screen cannot render until this answers, so a hang
       here leaves the broker staring at a blank gate with no way in. */
    const { data, error } = await withDbTimeout(
      supabase.from('agents')
        .select('id,name,email,phone,role,review_link,active,last_login,created_at')
        .order('name'),
      'agent list', DIAG_TIMEOUT_MS);
    if (error) return res.status(500).json({ error: error.message });
    const rows = data || [];
    if (!isStaff(sess)) {
      // names and roles only — no email, phone, or login history
      return res.json({
        ok: true,
        agents: rows.map(a => ({ id: a.id, name: a.name, role: a.role, active: a.active !== false })),
        limited: true,
      });
    }
    res.json({ ok: true, agents: rows.map(agentPublic) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agent/create', async (req, res) => {
  const sess = await getSession(req);
  if (!isStaff(sess)) return res.status(403).json({ error: 'Not permitted.' });
  if (!requireSupabase(res)) return;
  const { name, email, phone, role } = req.body || {};
  if (sess.role !== 'broker' && normalizeRole(role) !== 'agent') return res.status(403).json({error:'Only a broker can create privileged accounts.'});
  const defaultPassword = process.env.DEFAULT_AGENT_PASSWORD;
  if (!defaultPassword) return res.status(503).json({ error: 'DEFAULT_AGENT_PASSWORD is not set up yet. Add it in the hosting environment variables.' });
  if (!name || !email) return res.status(400).json({ error: 'Name and email are required.' });
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const { data: existing } = await supabase.from('agents').select('id').eq('email', normalizedEmail).maybeSingle();
    if (existing) return res.status(409).json({ error: 'An agent with that email already exists.' });
    const id = 'agent_' + Date.now();
    const password_hash = hashPassword(defaultPassword);
    const { error } = await supabase.from('agents').insert({ id, name, email: normalizedEmail, password_hash, phone: phone || '', role: normalizeRole(role) });
    /* ⚠ A new agent starts with NO public page. They can sign in, work leads and find
       bugs straight away, but nothing about them is on the website until the broker
       switches it on under Agents. Written explicitly as false, because the default
       for anyone absent from this map is public — which is what keeps existing agents
       exactly as they are. */
    if (!error) {
      try {
        const map = await agentPublicMap();
        map[id] = false;
        const okMap = await setSetting(AGENT_LIVE, map);
        if (okMap === false) console.error('[agent] could not mark', id, 'hidden — CHECK the switch before they go live');
      } catch (e) { console.error('[agent] hide-on-create failed:', e.message); }
    }
    if (error) return res.status(500).json({ error: error.message });
    let emailStatus = 'skipped';
    if (mailer) {
      const loginUrl = `${req.protocol}://${req.get('host')}/`;
      try {
        await mailer.sendMail({
          to: normalizedEmail,
          subject: `Your ${BROKERAGE_NAME} CRM login`,
          text: `Hi ${name},\n\nYou've been added to the ${BROKERAGE_NAME} CRM. Here's how to log in:\n\n${loginUrl}\nClick "Agent Login"\n\nUsername (email): ${normalizedEmail}\nTemporary password: ${defaultPassword}\n\nOnce you're in, we recommend changing your password to something only you know — you'll find that option once logged in.\n\nWelcome aboard,\n${BROKERAGE_NAME}`,
        });
        console.log(`[agent welcome email] sent successfully to ${normalizedEmail}`);
        emailStatus = 'sent';
      } catch (mailErr) {
        console.error(`[agent welcome email] FAILED to send to ${normalizedEmail}:`, mailErr.message);
        emailStatus = 'failed: ' + mailErr.message;
      }
    } else {
      console.warn(`[agent welcome email] SKIPPED for ${normalizedEmail} — mailer is not configured (RESEND_API_KEY missing).`);
    }
    res.json({ ok: true, agent: { id, name, email: normalizedEmail, phone: phone || '', role: normalizeRole(role) }, emailStatus });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/agent/:id/change-password', async (req, res) => {
  if (!requireSupabase(res)) return;
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current and new password are required.' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  try {
    const { data, error } = await supabase.from('agents').select('password_hash').eq('id', req.params.id).maybeSingle();
    if (error || !data) return res.status(404).json({ error: 'Account not found.' });
    if (!verifyPassword(currentPassword, data.password_hash)) return res.status(401).json({ error: 'Current password is incorrect.' });
    await supabase.from('agents').update({ password_hash: hashPassword(newPassword) }).eq('id', req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Broker-only override: reset any agent's password back to the shared
// default, and email them so they know how to log in again. The broker
// never loses the ability to manage agent accounts, no matter what an
// agent changes their own password to.
app.post('/api/agent/:id/reset-password', async (req, res) => {
  {const sess = await getSession(req);
   if (!isStaff(sess)) {
     console.warn(`[security] unauthenticated password-reset attempt on agent ${req.params.id}`);
     return res.status(403).json({ error: 'Not permitted.' });
   }
   // an admin must not be able to reset the broker's password and take the account
   if (sess.role !== 'broker' && await isBrokerAccount(req.params.id)) {
     if (!(await bypassCodeValid((req.body || {}).bypassCode))) {
       console.warn(`[security] admin ${sess.agentId} blocked resetting the broker password`);
       return res.status(403).json({ error: 'The broker account is protected. Request approval or use a bypass code.' });
     }
   }}
  if (!requireSupabase(res)) return;
  const defaultPassword = process.env.DEFAULT_AGENT_PASSWORD;
  if (!defaultPassword) return res.status(503).json({ error: 'DEFAULT_AGENT_PASSWORD is not set up yet.' });
  try {
    const { data, error } = await supabase.from('agents').select('name,email').eq('id', req.params.id).maybeSingle();
    if (error || !data) return res.status(404).json({ error: 'Account not found.' });
    await supabase.from('agents').update({ password_hash: hashPassword(defaultPassword) }).eq('id', req.params.id);
    let emailStatus = 'skipped';
    if (mailer) {
      try {
        await mailer.sendMail({
          to: data.email,
          subject: `Your ${BROKERAGE_NAME} CRM password was reset`,
          text: `Hi ${data.name},\n\nYour CRM password was reset by your broker. Your temporary password is: ${defaultPassword}\n\nPlease log in and change it to something only you know.\n\n${BROKERAGE_NAME}`,
        });
        console.log(`[agent reset-password email] sent successfully to ${data.email}`);
        emailStatus = 'sent';
      } catch (mailErr) {
        console.error(`[agent reset-password email] FAILED to send to ${data.email}:`, mailErr.message);
        emailStatus = 'failed: ' + mailErr.message;
      }
    } else {
      console.warn(`[agent reset-password email] SKIPPED for ${data.email} — mailer is not configured.`);
    }
    res.json({ ok: true, emailStatus });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Edit an agent's account: name, email, phone, role. Staff only, and the
// broker's own record stays untouchable without a bypass code.
app.patch('/api/agent/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await getSession(req);
  if (!isStaff(sess)) return res.status(403).json({ error: 'Not permitted.' });

  const id = req.params.id;
  const { name, email, phone, role } = req.body || {};

  if (await isBrokerAccount(id) && sess.role !== 'broker') {
    if (!(await bypassCodeValid((req.body || {}).bypassCode))) {
      return res.status(403).json({ error: 'The broker account is protected. Request approval or use a bypass code.' });
    }
  }
  // only the broker may hand out broker or admin rights
  if (role && sess.role !== 'broker' && normalizeRole(role) !== 'agent') {
    return res.status(403).json({ error: 'Only the broker can grant admin or broker access.' });
  }

  const patch = {};
  if (typeof name === 'string' && name.trim()) patch.name = name.trim();
  if (typeof phone === 'string') patch.phone = phone.trim();
  if (typeof email === 'string' && email.trim()) {
    const normalized = email.trim().toLowerCase();
    const { data: clash } = await supabase.from('agents').select('id').eq('email', normalized).maybeSingle();
    if (clash && clash.id !== id) return res.status(409).json({ error: 'Another account already uses that email.' });
    patch.email = normalized;
  }
  if (role) patch.role = normalizeRole(role);
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update.' });

  try {
    const { error } = await supabase.from('agents').update(patch).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    console.log(`[agent update] ${sess.name} updated ${id}: ${Object.keys(patch).join(', ')}`);
    res.json({ ok: true, updated: Object.keys(patch) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/agent/:id', async (req, res) => {
  {const sess = await getSession(req);
   if (!isStaff(sess)) {
     console.warn(`[security] unauthenticated attempt to delete agent ${req.params.id}`);
     return res.status(403).json({ error: 'Not permitted.' });
   }}
  if (await isBrokerAccount(req.params.id)) {
    if (!(await bypassCodeValid((req.query || {}).bypassCode))) {
      console.warn(`[security] refused attempt to delete broker account ${req.params.id}`);
      return res.status(403).json({ error: "The broker account is protected. Request approval or use a bypass code." });
    }
    console.warn(`[security] broker account ${req.params.id} deleted using a bypass code`);
  }
  if (!requireSupabase(res)) return;
  try {
    const { error } = await supabase.from('agents').delete().eq('id', req.params.id);
    if (error) return res.status(500).json({ error: error.message });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// Where lead alerts go. NOTIFY_EMAIL wins; otherwise fall back to whoever the
// broker is in the agents table, so alerts keep working without extra config.
let _notifyCache = null, _notifyCachedAt = 0;
async function resolveNotifyAddress() {
  if (process.env.NOTIFY_EMAIL) return process.env.NOTIFY_EMAIL;
  if (_notifyCache && Date.now() - _notifyCachedAt < 5 * 60 * 1000) return _notifyCache;
  if (!supabase) return null;
  try {
    const { data } = await supabase.from('agents').select('email,role').eq('role', 'broker').limit(1).maybeSingle();
    if (data && data.email) { _notifyCache = data.email; _notifyCachedAt = Date.now(); return data.email; }
  } catch (e) { console.error('[lead notification] broker lookup failed:', e.message); }
  return null;
}

// Each agent chooses how they hear about their leads.
app.get('/api/agent/:id/alerts', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.agentId !== req.params.id && !isStaff(sess)) return res.status(403).json({ error: 'Not permitted.' });
  const p = await getSetting('agentAlerts:' + req.params.id) || {};
  res.json({ ok: true, emailAlerts: p.emailAlerts !== false, smsAddress: p.smsAddress || '' });
});

app.post('/api/agent/:id/alerts', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.agentId !== req.params.id && !isStaff(sess)) return res.status(403).json({ error: 'Not permitted.' });
  const b = req.body || {};
  /* ⚠ The agent's OWN dialer, not the brokerage's. Stored as a URL template with
     {number} in it; blank means a plain tel: link. Validated to http(s) or a custom
     scheme with no spaces, so a paste of something odd cannot become a javascript:
     URL rendered into an href on the call screen. */
  let dialer = String(b.dialerUrl || '').trim().slice(0, 300);
  if (dialer && !/^(https?:\/\/|[a-z][a-z0-9+.-]*:)[^\s"'<>]+$/i.test(dialer)) dialer = '';
  if (/^javascript:/i.test(dialer) || /^data:/i.test(dialer)) dialer = '';
  const prev = (await getSetting('agentAlerts:' + req.params.id)) || {};
  const ok = await setSetting('agentAlerts:' + req.params.id, {
    emailAlerts: b.emailAlerts !== false,
    smsAddress: String(b.smsAddress || '').trim().slice(0, 120),
    dialerUrl: dialer,
  });
  /* ⚠ setSetting returns false on a failed write. Telling the agent "saved" when it
     was not is how a setting silently reverts and nobody knows why. */
  if (ok === false) return res.status(500).json({ error: 'That did not save. Try again.' });
  res.json({ ok: true });
});

// Agent-to-agent lead transfer. Agents cover for each other — out of office,
// wrong end of the county — and the receiving agent should get it as if it
// just came in, knowing who passed it over.
app.post('/api/lead/transfer', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role === 'admin') return res.status(403).json({ error: 'Admin accounts do not handle leads.' });
  const { toAgentId, lead, note } = req.body || {};
  if (!toAgentId || !lead) return res.status(400).json({ error: 'Missing details.' });

  // an agent may only pass on a lead that is actually theirs
  if (!isStaff(sess) && lead.assignedAgentId && lead.assignedAgentId !== sess.agentId) {
    return res.status(403).json({ error: "That lead isn't assigned to you." });
  }
  if (!mailer) return res.json({ ok: true, emailed: false });

  try {
    const { data: to } = await supabase.from('agents')
      .select('id,name,email,active').eq('id', toAgentId).maybeSingle();
    if (!to) return res.status(404).json({ error: 'Agent not found.' });
    if (to.active === false) return res.status(400).json({ error: 'That agent is locked out.' });

    const L = lead;
    const from = sess.name || 'A colleague';
    await mailer.sendMail({
      to: to.email,
      subject: `${from} passed you a lead: ${L.name || 'Unknown'}`,
      text: `${from} has handed this lead to you.

${note ? 'Their note: ' + note + '\n\n' : ''}Name:  ${L.name || '(not provided)'}
Email: ${L.email || '(not provided)'}
Phone: ${L.phone || '(not provided)'}
Source: ${L.source || 'website'}
${L.listingLabel ? 'Listing: ' + L.listingLabel + '\n' : ''}
What they said:
${L.message || '(nothing)'}

It's yours now — log in at bamacoast.com to work it.`,
    });

    const prof = await getSetting('agentAlerts:' + to.id) || {};
    if (prof.smsAddress) {
      try {
        await mailer.sendMail({
          to: prof.smsAddress,
          subject: 'New lead',
          text: `${from} passed you a lead: ${L.name || 'Unknown'} ${L.phone || L.email || ''}`.slice(0, 150),
        });
      } catch (e) { console.warn('[transfer] sms copy failed:', e.message); }
    }
    console.log(`[lead transfer] ${from} -> ${to.name} (${L.name || 'unknown'})`);
    res.json({ ok: true, emailed: true, toName: to.name });
  } catch (e) {
    console.error('[lead transfer] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});


/* ==================== SPEED TO LEAD (server 112) ====================
   The agent copy of a new-lead alert was a plain list of fields ending "Call them
   before someone else does." It did not say the one thing that decides whether to
   stop what you are doing: when they want to move.

   The quiz asks that directly now. "As soon as I find the right one" and "just
   watching the market" are different phone calls and one of them is this afternoon.

   ⚠ This changes what the notification SAYS. It does not add any new automated
   contact with the lead — everything here goes to the agent's own inbox and their
   own phone, which is why there is no TCPA question to answer. */

const URGENCY = {
  now:     { rank: 3, label: 'READY NOW',        line: 'Wants to move as soon as they find the right one.' },
  soon:    { rank: 2, label: 'NEXT FEW MONTHS',  line: 'Looking to move in the next few months.' },
  later:   { rank: 1, label: 'LATER THIS YEAR',  line: 'Thinking about later this year.' },
  looking: { rank: 0, label: 'JUST WATCHING',    line: 'Watching the market, no timeline yet.' },
};

/* Turn the quiz answers back into something a person reads in three seconds while
   holding a phone. Falls back quietly for leads that did not come through the quiz. */
function leadBrief(b) {
  const q = b.quiz || {};
  const out = [];
  if (q.path === 'sell') {
    if (q.address)   out.push('Property: ' + q.address);
    if (q.ptype)     out.push('Type: ' + q.ptype);
    if (Array.isArray(q.situation) && q.situation.length) out.push('Notes: ' + q.situation.join(', '));
  } else {
    if (Array.isArray(q.cities) && q.cities.length) out.push('Wants: ' + q.cities.join(', '));
    if (q.type)      out.push('Type: ' + q.type);
    if (q.maxPrice)  out.push('Up to $' + Number(q.maxPrice).toLocaleString());
    if (q.beds)      out.push(q.beds + '+ bedrooms');
    if (Array.isArray(q.musts) && q.musts.length) out.push('Must have: ' + q.musts.join(', '));
  }
  return out;
}

function speedToLeadHtml(b, origin) {
  const esc = t => String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const u = URGENCY[(b.quiz || {}).timeline] || null;
  const brief = leadBrief(b);
  const phone = String(b.phone || '').replace(/[^0-9+]/g, '');
  const tone = u && u.rank >= 3 ? '#8A2C22' : u && u.rank === 2 ? '#C9971F' : '#3D456B';

  /* ⚠ The claim link is the whole point of this email on a phone: one tap, no
     sign-in, no CRM. The token in the URL is the authorisation. */
  const claimUrl = b.id ? `${origin}/claim/${encodeURIComponent(b.id)}/${claimToken(b.id)}` : '';

  const btn = (href, label, bg, fg) =>
    `<a href="${href}" style="display:inline-block;background:${bg};color:${fg};
      text-decoration:none;padding:14px 22px;border-radius:4px;font:700 15px/1 Arial,Helvetica,sans-serif;
      margin:0 8px 8px 0">${label}</a>`;

  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#FBFAF7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
  style="background:#FBFAF7"><tr><td align="center" style="padding:22px 14px 34px">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0"
  style="max-width:480px;width:100%;background:#ffffff;border:1px solid #dcdce4;border-radius:6px">
  ${u ? `<tr><td style="background:${tone};padding:11px 18px;
    font:700 12px/1 Arial,Helvetica,sans-serif;letter-spacing:.14em;color:#ffffff">
    ${esc(u.label)}</td></tr>` : ''}
  <tr><td style="padding:20px 18px 6px">
    <div style="font:700 24px/1.2 Georgia,serif;color:#0E1433">${esc(b.name || 'Someone')}</div>
    ${u ? `<div style="font:400 14px/1.5 Arial,Helvetica,sans-serif;color:#3D456B;margin-top:5px">
      ${esc(u.line)}</div>` : ''}
  </td></tr>
  ${brief.length ? `<tr><td style="padding:12px 18px 4px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
      style="background:#FBFAF7;border-radius:4px">
      <tr><td style="padding:13px 15px;font:400 14px/1.75 Arial,Helvetica,sans-serif;color:#141A3C">
        ${brief.map(esc).join('<br>')}</td></tr></table></td></tr>` : ''}
  ${b.message ? `<tr><td style="padding:12px 18px 0;
    font:400 14px/1.6 Arial,Helvetica,sans-serif;color:#3D456B">
    &ldquo;${esc(String(b.message).slice(0, 400))}&rdquo;</td></tr>` : ''}
  ${claimUrl ? `<tr><td style="padding:16px 18px 0">
    ${btn(claimUrl, 'Claim this lead', '#171F63', '#ffffff')}
    <div style="font:400 13px/1.6 Arial,Helvetica,sans-serif;color:#7A8199;margin-top:2px">
      Claim within ${CLAIM_MINUTES} minutes or it goes back to the broker.</div>
  </td></tr>` : ''}
  <tr><td style="padding:14px 18px 4px">
    ${phone ? btn('tel:' + phone, 'Call ' + esc(b.phone), '#1F6B49', '#ffffff') : ''}
    ${b.email ? btn('mailto:' + esc(b.email), 'Email them', '#C89B4E', '#241A08') : ''}
  </td></tr>
  <tr><td style="padding:4px 18px 18px;font:400 13px/1.7 Arial,Helvetica,sans-serif;color:#7A8199">
    ${b.email ? esc(b.email) + '<br>' : ''}${b.source ? 'Came in through: ' + esc(b.source) : ''}
    <br><a href="${origin}/#crm" style="color:#C89B4E">Open it in the CRM</a>
  </td></tr>
</table>
<div style="font:400 12px/1.6 Arial,Helvetica,sans-serif;color:#9aa0b0;margin-top:14px;
  max-width:480px">${esc(BROKERAGE_NAME)} &middot; ${esc(BROKERAGE_PHONE)}</div>
</td></tr></table></body></html>`;
}

/* The carrier gateway drops anything long or formatted, so this stays short, plain,
   and leads with the timeline — the part that decides whether to pull over. */
function speedToLeadSms(b) {
  const u = URGENCY[(b.quiz || {}).timeline];
  const q = b.quiz || {};
  const where = Array.isArray(q.cities) && q.cities.length ? q.cities[0]
              : (q.address ? String(q.address).split(',')[0] : '');
  return [
    u ? u.label : 'NEW LEAD',
    b.name || '',
    b.phone || b.email || '',
    where,
  ].filter(Boolean).join(' - ').slice(0, 140);
}


/* ==================== CLAIMING A LEAD (server 130) ====================
   A lead arrives, the assigned agent gets an email with a Claim button. Tap it and it
   is theirs. Ignore it and after the window it comes back to the broker to decide.

   ⚠ The timer lives IN THIS PROCESS, not in a browser. The clocks on the CRM screen
   — the timezone strip, the waiting badges — all tick in JavaScript on whoever has
   the page open, and stop when the tab closes. They are displays, not schedulers.
   This is setInterval on the server, which runs whether or not anybody is looking.

   ⚠ The DEADLINE IS STORED ON THE LEAD, never held in memory. A deploy, a crash or a
   platform recycle kills an in-process timer; it must not kill the rule. On restart
   the sweep reads deadlines off the records and carries on, having missed nothing but
   the minute it was down.

   ⚠ Claiming is not contact. It means "I am on it", not "I have spoken to them", so
   firstTouchAt is untouched and the waiting clock keeps running. Otherwise one tap
   makes somebody vanish off the call list without anyone having rung them. */

const CLAIM_MINUTES = 15;
/* ⚠ The SECOND deadline, added server 137 at the broker's instruction. Claiming is
   not contact — deliberately — which left a free move: claim the lead, never ring
   anybody, and nothing ever happened again. There was a deadline on claiming and
   none on contacting. This is that deadline.

   Set when a lead is claimed, cleared the moment firstTouchAt appears. If it passes
   with the lead still untouched, the lead goes back to the broker exactly the way an
   unclaimed one does. */
const CONTACT_MINUTES = 60;
const CLAIM_START_HOUR = 8;    // Central
const CLAIM_END_HOUR   = 20;

function centralHour(d) {
  /* ⚠ Not the server's clock. This box could be anywhere; the rule is about whether
     it is a reasonable hour on the Gulf Coast. */
  return Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', hour: 'numeric', hour12: false,
  }).format(d));
}

/* When the window should end for a lead arriving now.
   ⚠ Outside working hours the clock does not run — it starts at 8am. A lead at 2am
   is claimable from 8am, not lost at 2:15am while everyone is asleep. */
function claimDeadline(from) {
  return afterBusinessMinutes(from, CLAIM_MINUTES);
}

/* ⚠ Both deadlines go through here, so the out-of-hours rule can never drift apart
   between them. A lead claimed at 7pm must not be "overdue for a call" at 8pm when
   the office is shut — the hour is served from 8am the next morning instead. */
function afterBusinessMinutes(from, minutes) {
  const d = new Date(from);
  const h = centralHour(d);
  if (h >= CLAIM_START_HOUR && h < CLAIM_END_HOUR) {
    return new Date(d.getTime() + minutes * 60000).toISOString();
  }
  /* Next 8am Central. Built by stepping forward an hour at a time rather than doing
     offset arithmetic, so daylight saving cannot put it an hour out. */
  const next = new Date(d.getTime());
  let guard = 0;
  do { next.setTime(next.getTime() + 3600000); guard++; }
  while (centralHour(next) !== CLAIM_START_HOUR && guard < 48);
  next.setMinutes(0, 0, 0);
  return new Date(next.getTime() + minutes * 60000).toISOString();
}

function contactDeadline(from) {
  return afterBusinessMinutes(from, CONTACT_MINUTES);
}

function claimToken(leadId) {
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('claim:' + leadId).digest('hex').slice(0, 20);
}

/* The page an agent lands on from the email. Deliberately a GET with no session:
   they are on a phone, and making them sign in first defeats the point. The token
   is the authorisation. */
app.get('/claim/:id/:tok', async (req, res) => {
  const id = String(req.params.id || '').slice(0, 80);
  const esc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const page = (head, body, tone) => res.type('html').send(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(head)}</title>
<style>body{margin:0;background:#FBFAF7;color:#141A3C;font-family:system-ui,-apple-system,sans-serif;
line-height:1.7}.w{max-width:420px;margin:0 auto;padding:64px 24px}
h1{font-family:Georgia,serif;font-size:27px;font-weight:400;margin:0 0 10px;color:${tone}}
p{font-size:16px;color:#3D456B;margin:0 0 20px}
a{display:inline-block;background:#171F63;color:#fff;text-decoration:none;padding:13px 24px;
border-radius:4px;font-weight:700;font-size:15px}</style></head><body><div class="w">
<h1>${esc(head)}</h1>${body}</div></body></html>`);

  if (claimToken(id) !== String(req.params.tok || '')) {
    return page('That link is not valid', '<p>Check the most recent email.</p>', '#8A2C22');
  }
  const lead = await getSetting('lead:' + id);
  if (!lead) return page('That lead is no longer there', '<p>It may have been removed.</p>', '#8A2C22');

  const origin = `${req.protocol}://${req.get('host')}`;
  if (lead.claimedBy) {
    /* ⚠ Says WHO has it. "Already claimed" with no name just leaves the person
       wondering, and they will ask anyway. */
    return page('Already claimed',
      `<p>${esc(lead.claimedByName || 'Somebody')} took this one`
      + `${lead.claimedAt ? ' at ' + new Date(lead.claimedAt).toLocaleTimeString('en-US',
          { timeZone:'America/Chicago', hour:'numeric', minute:'2-digit' }) + ' Central' : ''}.</p>`
      + `<a href="${origin}/#leads">Open the CRM</a>`, '#7A8199');
  }

  lead.claimedBy = lead.assignedAgentId || '';
  lead.claimedByName = lead.assignedAgentName || '';
  lead.claimedAt = new Date().toISOString();
  lead.claimDue = '';
  /* ⚠ The contact clock starts HERE, on the claim, not on the lead's arrival. Taking
     it is the promise; this is the deadline on keeping it. Cleared by the sweep the
     moment firstTouchAt appears. */
  lead.contactDue = lead.firstTouchAt ? '' : contactDeadline(lead.claimedAt);
  await setSetting('lead:' + id, lead);
  console.log(`[claim] ${lead.name || id} claimed by ${lead.claimedByName || lead.claimedBy}`);
  return page('Got it — this one is yours',
    `<p>${esc(lead.name || 'This lead')} is assigned to you and will not go back to the broker.</p>`
    /* ⚠ Said plainly, at the only moment they are certain to read it. Nothing in this
       system contacts a new lead for them, and an agent who assumes otherwise costs
       the brokerage the lead. */
    + `<p><strong>You make the first contact.</strong> Nothing is sent to this person`
    + ` automatically — call or message them yourself within the hour, or this goes`
    + ` back to the broker.</p>`
    + `<p>Once you have spoken to them, log it in the CRM and the follow-up sequence`
    + ` takes over from there.</p>`
    + `<a href="${origin}/#leads">Open the CRM</a>`, '#1F6B49');
});

/* The sweep. Runs on a timer inside this process and reads deadlines off the records,
   so a restart costs at most the minute it was down. */
async function claimSweep() {
  if (!supabase) return;
  try {
    const { data, error } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    if (error) { console.error('[claim sweep] read failed:', error.message); return; }
    const now = Date.now();
    let broker = null;
    for (const row of (data || [])) {
      const l = row.value;
      if (!l) continue;

      /* ---- deadline 2: claimed, and still nobody has spoken to them ----
         ⚠ Checked BEFORE the claim branch, because these are mutually exclusive
         states: claimDue only exists while unclaimed, contactDue only while claimed.
         ⚠ firstTouchAt is written by the CRM, not here, so the sweep is where a met
         deadline gets cleared. Clearing it is not optional — leave it set and the
         lead is dragged back from an agent who did ring them. */
      if (l.contactDue && l.claimedBy) {
        if (l.firstTouchAt) {
          l.contactDue = '';
          await setSetting(row.key, l);
          continue;
        }
        if (new Date(l.contactDue).getTime() > now) continue;

        if (!broker) {
          const { data: ags } = await supabase.from('agents')
            .select('id,name,email,role,active').eq('role', 'broker');
          broker = (ags || []).find(a => a.active !== false) || null;
        }
        if (!broker) { console.warn('[contact sweep] no broker on file'); return; }

        const heldById = l.claimedBy || l.assignedAgentId || '';
        const heldByName = l.claimedByName || l.assignedAgentName || '';
        l.contactDue = '';
        if (heldById === broker.id) { await setSetting(row.key, l); continue; }

        l.assignedAgentId = broker.id;
        l.assignedAgentName = broker.name || '';
        /* ⚠ The claim is released too. Left set, the lead would sit with the broker
           still marked as claimed by the agent who never rang, and could never be
           claimed again by anybody. */
        l.claimedBy = '';
        l.claimedByName = '';
        l.claimedAt = '';
        l.uncontactedFrom = heldByName;
        l.events = Array.isArray(l.events) ? l.events : [];
        l.events.push({ k: 'uncontacted', at: new Date().toISOString(), note: heldByName });
        await setSetting(row.key, l);
        console.warn(`[contact] ${l.name || row.key} claimed by ${heldByName || heldById} `
          + `but never contacted — back to ${broker.name}`);

        /* ⚠ Told, and told why. This one is sharper than the unclaimed note because
           they did take it on: the difference between missing an email and breaking
           a promise. Still no blame in the wording — the point is the behaviour
           changing, not the agent feeling got at. */
        try {
          if (mailer && heldById) {
            const { data: who } = await supabase.from('agents').select('email,name').eq('id', heldById).maybeSingle();
            if (who && who.email) {
              await mailer.sendMail({
                to: who.email,
                subject: `Back to the broker: ${l.name || 'a lead'}`,
                text: `You claimed ${l.name || 'a lead'}, but there is still nothing logged to show `
                    + `they have been contacted, so after ${CONTACT_MINUTES} minutes it has gone back `
                    + `to ${broker.name}.\n\n`
                    + `First contact is always the agent's own — nothing in the system reaches out `
                    + `to a new lead for you. Once you have spoken to somebody, log it on their card `
                    + `and the follow-up runs by itself from there.\n\n`
                    + `Nothing is lost — ask and it can come straight back to you.\n`,
              });
            }
          }
        } catch (e) { console.error('[contact] could not notify:', e.message); }
        continue;
      }

      /* ---- deadline 1: never claimed at all ---- */
      if (!l.claimDue || l.claimedBy) continue;
      if (new Date(l.claimDue).getTime() > now) continue;

      if (!broker) {
        const { data: ags } = await supabase.from('agents')
          .select('id,name,email,role,active').eq('role', 'broker');
        broker = (ags || []).find(a => a.active !== false) || null;
      }
      if (!broker) { console.warn('[claim sweep] no broker on file — nothing to reassign to'); return; }

      const wasId = l.assignedAgentId || '';
      const wasName = l.assignedAgentName || '';
      if (wasId === broker.id) { l.claimDue = ''; await setSetting(row.key, l); continue; }

      l.assignedAgentId = broker.id;
      l.assignedAgentName = broker.name || '';
      l.claimDue = '';
      l.unclaimedFrom = wasName;
      l.events = Array.isArray(l.events) ? l.events : [];
      l.events.push({ k: 'unclaimed', at: new Date().toISOString(), note: wasName });
      await setSetting(row.key, l);
      console.warn(`[claim] ${l.name || row.key} went unclaimed by ${wasName || wasId} — back to ${broker.name}`);

      /* ⚠ The agent is told. Silently taking a lead back is how resentment builds,
         and being told is what changes the behaviour. */
      try {
        if (mailer && wasId) {
          const { data: who } = await supabase.from('agents').select('email,name').eq('id', wasId).maybeSingle();
          if (who && who.email) {
            await mailer.sendMail({
              to: who.email,
              subject: `Unclaimed: ${l.name || 'a new lead'}`,
              text: `${l.name || 'A lead'} came in and was not claimed within ${CLAIM_MINUTES} minutes, `
                  + `so it has gone back to ${broker.name} to reassign.\n\n`
                  + `Nothing is lost — ask and it can come straight back to you.\n`,
            });
          }
        }
      } catch (e) { console.error('[claim] could not notify:', e.message); }
    }
  } catch (e) { console.error('[claim sweep]', e.message); }
}

/* ⚠ Every minute, in-process. Node's own scheduler, not a browser and not cron. */
setInterval(() => { claimSweep().catch(() => {}); }, 60 * 1000);

/* ---------- picking the sequence a lead belongs on ----------
   Matches the campaign's `trigger` to how the person actually came in, falling back to
   any "Every new lead" catch-all. A sequence written for open-house sign-ins must not
   go to somebody who asked what their house is worth - that is worse than sending
   nothing, because it proves nobody read it. */
/* ---------- the built-in openers, as live sequences ----------
   ⚠ The broker's instruction: it has to work without anybody building anything
   first. PLAYBOOK_DEFAULTS already holds real, written copy for every way a person
   comes in - it was only ever a gallery to copy from, so a brokerage that never
   opened that screen got no follow-up at all. These are live now.

   ⚠ Anything the broker builds himself WINS. This is the floor, not the ceiling:
   the moment a real campaign matches, the default steps out of the way, so editing
   an opener still does exactly what it looks like it does.

   Shape differs and has to be converted: playbook steps are {d, ch, t, s}; the drip
   engine wants {id, day, type, subject, body}. Same conversion the CRM does when you
   press "Use this one", so a default and an edited copy behave identically. */
function playbookToCampaign(pb) {
  if (!pb || !Array.isArray(pb.steps)) return null;
  return {
    id: 'pbdef:' + pb.id,
    name: pb.name || 'Follow-up',
    /* ⚠ 'manual', NOT 'new', when a playbook has no source to match on. Four of the
       built-ins (monthly nurture, snowbird, past client, seller-not-ready) match on
       lane or tag instead and run for a YEAR. Defaulting them to "every new lead"
       made a brand-new buyer eligible for a 365-day monthly drip and nothing but
       list order stopped it happening. Manual means available, never auto-assigned. */
    trigger: (pb.match && pb.match.source) || 'manual',
    paused: false,
    isDefault: true,
    steps: pbSteps(pb),
  };
}

/* ⚠ Subjects for the instant opener below. The playbook's day-0 step is written as a
   TEXT, so it has no subject line - and an email with no subject is a spam filter's
   easiest decision. Short, human, and about them rather than about us. */
const PB_SUBJECT = {
  pb_prop:  'About the place you were looking at',
  pb_buyer: 'Your search on the Gulf Coast',
  pb_seller:'What your home is worth',
  pb_oh:    'Thanks for coming by today',
  pb_quiet: 'New listings, nothing else',
  pb_back:  'Good to see you back',
};

function pbSteps(pb) {
  const out = [];
  const mk = (st, i, suffix, type, subject, body) => ({
    /* ⚠ The id must be STABLE across restarts. drip.done stores these, so anything
       built from Date.now() would come back different after a deploy and every
       message would send a second time. Index into a fixed list is stable. */
    id: 'pbdef:' + pb.id + ':' + i + (suffix || ''),
    day: Number(st.d) || 0,
    type, subject, body,
  });

  /* ⚠ THE INSTANT OPENER. Nine of the ten built-in sequences open with a TEXT step,
     and texting is never automated here - so out of the box the day-0 send was
     nothing at all, on every funnel that matters. Speed to lead was the entire point
     and it would have shipped doing nothing.

     So when a sequence opens with a text, the same words also go out immediately as
     an email, and the agent STILL gets the reminder to text or call. The person hears
     something within the minute; the human contact still happens on top. The copy is
     short and question-led, which is how a first email should read anyway. */
  const first = pb.steps && pb.steps[0];
  if (first && first.ch === 'sms' && Number(first.d || 0) === 0) {
    out.push(mk(first, 0, 'e', 'email',
      PB_SUBJECT[pb.id] || 'Thanks for getting in touch',
      first.t || ''));
  }

  (pb.steps || []).forEach((st, i) => {
    out.push(mk(st, i, '',
      st.ch === 'email' ? 'email' : 'task',
      st.s || (st.ch === 'email' ? 'Following up' : 'Reach out'),
      /* ⚠ sms stays a TASK, never an automated send. Texting without prior written
         consent carries a penalty per message. Same rule the CRM applies. */
      st.ch === 'sms' ? 'Text them: ' + (st.t || '') : (st.t || '')));
  });
  return out;
}

/* Every default, keyed the way pickSequenceFor wants them. Built once. */
let PB_LIVE = null;
function livePlaybooks() {
  if (PB_LIVE) return PB_LIVE;
  PB_LIVE = (PLAYBOOK_DEFAULTS || []).map(playbookToCampaign).filter(Boolean);
  return PB_LIVE;
}

/* Resolves a campaign id to a campaign, checking the broker's own first and then the
   built-ins. ⚠ The sweep needs this too - a lead enrolled on a default would
   otherwise find no campaign and quietly stall forever. */
async function readCampaignSetting(key,fallback) {
  const {data,error}=await supabase.from(KV_TABLE).select('value').eq('key',key).maybeSingle();
  if(error)throw new Error('Campaign configuration could not be read.');
  return data?.value??fallback;
}
async function builtCampaigns(pauses) {
  const map=pauses===undefined?await readCampaignSetting('settings:dripBuiltinPaused',{}):pauses;
  return livePlaybooks().map(c=>({...c,paused:map[c.id]===true}));
}
async function campaignById(id, list, built) {
  if (!id) return null;
  const own = (list || []).find(c => c && c.id === id);
  if (own) return own;
  return (built||await builtCampaigns()).find(c => c.id === id) || null;
}

/* ---------- what the site calls a source vs what a playbook matches on ----------
   ⚠ THESE DID NOT LINE UP AND IT PUT A SELLER ON A BUYER SEQUENCE. The quiz writes
   source 'quiz-seller'; the seller playbook matches on 'value'. No exact match, so it
   fell through to the "every new lead" catch-all - which is the BUYER opener. A seller
   asking what their home is worth was emailed "are you already local, or would this be
   a move down here?".

   Caught by the broker on the first live test, not by me. Anything added to LT_SRC in
   the client belongs here too. */
const SOURCE_TO_TRIGGER = {
  'quiz-seller':  'value',
  'cash-offer':   'value',       // still a seller, just a different doorway
  'quiz-buyer':   'new',
  'quiz':         'new',
  'listing':      'listing',
  'open-house':   'open-house',
  'exit-intent':  'exit-intent',
  'alerts':       'exit-intent', // asked to hear about new listings
  'reactivated':  'reactivated',
};

function triggerForSource(src) {
  const k = String(src || '').toLowerCase().trim();
  if (SOURCE_TO_TRIGGER[k]) return SOURCE_TO_TRIGGER[k];
  /* ⚠ Imported and referral sources - 'remax.com', 'propertyboost', 'manual add',
     'organic website' - have no funnel behind them. They fall to the catch-all
     deliberately rather than being force-fitted to a story we do not know. */
  return k;
}

async function pickSequenceFor(lead) {
  if (!lead || lead.unsubscribed) return null;
  if (lead.drip && lead.drip.campaignId && !lead.drip.stopped) return null;
  let list = [];
  try { list = (await getSetting('settings:dripCampaigns')) || []; } catch (e) { list = []; }
  if (!Array.isArray(list)) list = [];
  const src = triggerForSource(lead.source);
  const built=await builtCampaigns();

  /* ⚠ A seller who says they are only curious must not get the same run as one who
     says "I am ready now". Same doorway, completely different person: chase the
     curious one and you lose them, and they are the group most likely to be early
     enough to actually win. The built-ins already contain the right sequence for
     them - "Seller who is not ready yet", which opens at day 30 with "No pitch. You
     asked what the place was worth." It was unreachable because it matches on type
     rather than source. This is what reaches it. */
  const q = lead.quiz || {};
  const sit = Array.isArray(q.situation) ? q.situation.map(x => String(x).toLowerCase()) : [];
  const curious = q.timeline === 'looking' || sit.includes('just curious');
  if (curious && (lead.type === 'seller' || src === 'value')) {
    const slow = built.find(c => c.id === 'pbdef:pb_seller_slow');
    /* ⚠ The broker's own beats the built-in here too, if he has written one. */
    const own = list.find(c => c && !c.paused && String(c.trigger).toLowerCase() === 'value-curious');
    if (own || slow) return own || (slow.paused ? null : slow);
  }

  const match = pool => pool.find(c => c && !c.paused && c.trigger && c.trigger !== 'manual'
                                    && String(c.trigger).toLowerCase() === src)
                     || pool.find(c => c && !c.paused && c.trigger === 'new');

  /* the broker's own, then the built-in floor */
  const custom=match(list);if(custom)return custom;
  const builtin=built.find(c=>c.trigger!=='manual'&&String(c.trigger).toLowerCase()===src)||built.find(c=>c.trigger==='new');
  return builtin&&!builtin.paused?builtin:null;
}

/* ---------- the drip sweep (server 137) ----------
   ⚠ THIS IS WHAT MAKES FIVE MINUTES POSSIBLE. Until now the only thing that advanced
   a sequence was POST /api/drip/tick, which the CRM calls when an agent loads it. So a
   lead arriving at 2am - or at 2pm while everyone is out showing houses - got nothing
   until somebody happened to open a browser. A speed-to-lead promise that depends on a
   tab being open is not a promise.

   Same shape as claimSweep: in-process setInterval, deadlines read off the record, no
   session. ⚠ It deliberately does NOT filter by agent. The session-bound route had to,
   because it was acting as somebody; this is the house acting on its own behalf. */
/* ⚠ Proof the timer is alive. Without this the only way to tell a sweep that is not
   running from a sweep that ran and found nothing was to read the host logs, which is
   not something the broker can do. */
let DRIP_RUNS = 0, DRIP_LAST_AT = null, DRIP_LAST_SENT = 0, DRIP_LAST_ERR = '';

let DRIP_SWEEP_BUSY = false;
async function dripSweep() {
  if (DRIP_SWEEP_BUSY) return;
  DRIP_SWEEP_BUSY = true;
  try { await dripSweepOnce(); } finally { DRIP_SWEEP_BUSY = false; }
}
async function dripSweepOnce() {
  DRIP_RUNS++;
  DRIP_LAST_AT = new Date().toISOString();
  DRIP_LAST_SENT = 0;
  if (!supabase) {
    DRIP_LAST_ERR = 'no database connection';
    return;
  }
  DRIP_LAST_ERR = '';
  try {
    let campaigns = await readCampaignSetting('settings:dripCampaigns',[]);
    if (!Array.isArray(campaigns)) campaigns = [];
    const built=await builtCampaigns();
    /* ⚠ Do NOT bail when the broker has built nothing. The built-in openers are live
       sequences now, so an empty list is the normal state, not an idle one. This
       early return is what would have made "works out of the box" ship inert. */
    const data=[];
    for(let offset=0;;offset+=500){
      const page=await supabase.from(KV_TABLE).select('key,value').ilike('key','lead:%').order('key').range(offset,offset+499);
      if(page.error){DRIP_LAST_ERR='Lead read failed.';return;}
      data.push(...(page.data||[]));if(!page.data||page.data.length<500)break;
    }
    const now = Date.now();
    let sent = 0;

    /* ⚠ Resolved ONCE per sweep, not per lead - a lookup inside the loop would hit the
       database once for every lead every minute. Used only when a lead has no assigned
       agent name, so the email is still signed by a human. */
    let sweepBrokerName = '';
    try {
      const { data: ags } = await supabase.from('agents')
        .select('name,role,active').eq('role', 'broker');
      const b = (ags || []).find(a => a.active !== false);
      sweepBrokerName = (b && b.name) || '';
    } catch (e) {}

    for (const row of (data || [])) {
      const lead = row.value;
      if (!lead || !lead.drip || !lead.drip.campaignId || lead.drip.stopped) continue;
      if (lead.unsubscribed) continue;
      /* ⚠ Through the resolver, not a plain find(): a lead enrolled on a built-in
         opener is not in the broker's own list and would otherwise stall forever
         with no error anywhere. */
      const camp = await campaignById(lead.drip.campaignId, campaigns, built);
      if (!camp || camp.paused) continue;

      const due = dripDue(lead, camp, now);
      if (!due.length) continue;

      let changed = false;
      for (const step of due) {
        /* ⚠ A task step is a reminder for the AGENT and must never be mailed to the
           lead. The session route pushes it to a task list; here there is nobody to
           hand it to, so it is marked done and left for the CRM to surface. Sending
           it would post "Call them. Six days, no reply" to the client. */
        if (step.type !== 'email') {
          lead.drip.reminders = Array.isArray(lead.drip.reminders) ? lead.drip.reminders : [];
          if (!lead.drip.reminders.some(r => r.id === step.id)) lead.drip.reminders.push({
            id:step.id, title:step.subject, body:step.body, createdAt:new Date().toISOString(), completedAt:null
          });
          lead.drip.done = (lead.drip.done || []).concat(step.id);
          changed = true;
          continue;
        }
        if (!lead.email || !mailer) continue;
        {
          /* ⚠ Same footer the session route sends: real address and a working
             unsubscribe. This one has a statutory penalty attached to getting it
             wrong, and an automated sender is exactly where it would get forgotten. */
          const unsub = PUBLIC_ORIGIN + '/unsub/' + lead.id + '.' + unsubToken(lead.id);
          /* ⚠ {agent} is a PERSON. Falling back to the brokerage name signed the email
             "Avani & Co Real Estate Southern Sands" and opened it "it's Avani & Co
             Real Estate Southern Sands" - which reads as a machine, in the one message
             whose whole job is to sound like somebody wrote it. Assigned agent first,
             then the broker, and only then the company. */
          const agent = { name: lead.assignedAgentName || sweepBrokerName || BROKERAGE_NAME };
          const latest=await getSetting(row.key);
          const freshOwn=await readCampaignSetting('settings:dripCampaigns',[]);
          const freshCamp=await campaignById(lead.drip.campaignId,Array.isArray(freshOwn)?freshOwn:[]);
          if(!freshCamp||freshCamp.paused)break;
          if(!latest || latest.email!==lead.email || latest.unsubscribed || latest.drip?.stopped || latest.drip?.campaignId!==lead.drip.campaignId || latest.drip?.startedAt!==lead.drip.startedAt || latest.lane==='conversation') break;
          const dispatchKey='dripDispatch:'+crypto.createHash('sha256').update(JSON.stringify([row.key,lead.drip.campaignId,lead.drip.startedAt||lead.createdAt,step.id])).digest('hex');
          const {error:claimError}=await supabase.from(KV_TABLE).insert({key:dispatchKey,value:{state:'claimed',at:new Date().toISOString()}});
          if(claimError){
            if(claimError.code==='23505'){
              const prev=await getSetting(dispatchKey);
              if(prev?.state==='accepted'){
                lead.drip.done=(lead.drip.done||[]).concat(step.id);
                changed=true;continue;
              }
              DRIP_LAST_ERR='A previously reserved email needs review; automatic retry withheld.';
            }else DRIP_LAST_ERR='Could not reserve a delivery.';
            break;
          }
          try {
            await mailer.sendMail({
              /* ⚠ marketing:true, or this goes out from the TRANSACTIONAL sender -
                 the same address password resets and claim alerts use. Automated
                 follow-up burning that domain's reputation is how the mail that HAS
                 to arrive stops arriving. */
              marketing: true,
              to: lead.email,
              subject: dripClean(dripFill(step.subject, lead, agent), 'subject'),
              /* ⚠ The phone number is not optional. Alabama requires real estate
                 advertising to identify the brokerage, and the broker's instruction is
                 that a contact number goes on anything that goes out. The session-side
                 drip already carried it; this one did not, so the automated sends were
                 the only mail leaving without a way to phone back. */
              text: dripClean(dripFill(step.body, lead, agent), 'body')
                  + '\n\n—\n' + (agent.name ? agent.name + '\n' : '')
                  + BROKERAGE_NAME + '\n'
                  + BROKERAGE_PHONE + '\n'
                  + BROKERAGE_ADDRESS + '\n\n'
                  + 'Unsubscribe: ' + unsub + '\n',
            });
            sent++;
            await setSetting(dispatchKey,{state:'accepted',at:new Date().toISOString()});
          } catch (e) {
            await setSetting(dispatchKey,{state:'needsReview',at:new Date().toISOString()});
            DRIP_LAST_ERR = 'An email could not be confirmed; check the mail provider before a manual retry.';
            console.error('[drip sweep] send failed:', e.message); break;
          }
        }
        /* ⚠ dripDue decides what is outstanding from lead.drip.done - an array of
           step IDS - and ignores lead.drip.step entirely. Advancing `step` marks
           nothing as done, so the same message would go out again on the next tick,
           and the next, once a minute forever. Record the id. */
        lead.drip.done = (lead.drip.done || []).concat(step.id);
        lead.drip.lastAt = new Date().toISOString();
        lead.drip.history = (Array.isArray(lead.drip.history) ? lead.drip.history : []).concat({id:step.id,at:lead.drip.lastAt,type:'email'}).slice(-100);
        changed = true;
        if (!await setSetting(row.key, lead)) {
          DRIP_LAST_ERR = 'Delivery record could not be saved; inspect before retrying.';
          break;
        }
        changed = false;
      }
      if (changed) await setSetting(row.key, lead);
    }
    DRIP_LAST_SENT = sent;
    if (sent) console.log('[drip sweep] sent ' + sent + ' message(s)');
  } catch (e) { DRIP_LAST_ERR = e.message; console.error('[drip sweep]', e.message); }
}

/* ⚠ Every minute, so the day-0 message lands inside the five-minute window rather
   than whenever somebody next happens to sign in. */
setInterval(() => { dripSweep().catch(() => {}); }, 60 * 1000);

/* ---------- Settings > Check the follow-up system ----------
   ⚠ Built for the same reason as the MLS feed prober: three rounds were spent
   guessing why no follow-up arrived, because from the outside a sequence that never
   enrolled, one that enrolled but has nothing due, and one that tried to send and was
   refused all look identical - silence. This asks the system instead of reasoning
   about it. A dashboard is not a source of truth. */
/* ---------- putting EXISTING leads on a follow-up (server 153) ----------
   ⚠ Enrolment happens at arrival, which means every lead already in the book when
   that was built - the CSV imports, anyone added by hand, anyone from before - can
   never be enrolled by it. They did not come through the intake route and never will
   again. Eighteen real people sat in this system uncontacted for exactly that reason.

   ⚠ This is the first thing in the CRM that starts an automated send to a list of
   real people on purpose. It is capped, it previews before it acts, and it refuses
   anyone unsubscribed, without an email, or already running. */
app.post('/api/drip/enrol/preview', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  let own = [];
  try { own = (await getSetting('settings:dripCampaigns')) || []; } catch (e) {}
  if (!Array.isArray(own)) own = [];

  const out = { ok: true, eligible: 0, noEmail: 0, running: 0, unsubscribed: 0, sample: [],
                sequences: own.filter(c => c && !c.paused).map(c => ({ id: c.id, name: c.name }))
                  .concat((await builtCampaigns()).filter(c=>!c.paused).map(c => ({ id: c.id, name: c.name + ' \u00b7 standard' }))) };
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    for (const row of (data || [])) {
      const l = row.value; if (!l) continue;
      if (!isStaff(sess) && l.assignedAgentId !== sess.agentId) continue;
      if (l.unsubscribed) { out.unsubscribed++; continue; }
      if (!l.email) { out.noEmail++; continue; }
      if (l.drip && l.drip.campaignId && !l.drip.stopped) { out.running++; continue; }
      out.eligible++;
      if (out.sample.length < 8) out.sample.push({ name: l.name || '(no name)', source: l.source || '' });
    }
  } catch (e) { return res.status(500).json({ error: 'Could not read the leads.' }); }
  res.json(out);
});

app.post('/api/drip/enrol', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  const campaignId = String((req.body || {}).campaignId || '');
  /* ⚠ Hard ceiling of 25 regardless of what the client asks for. A new sending domain
     that suddenly mails a stale list looks like a spammer to every filter there is,
     and the client is not the right place to enforce that. */
  const cap = Math.max(1, Math.min(25, parseInt((req.body || {}).cap, 10) || 5));
  if (!campaignId) return res.status(400).json({ error: 'Pick a follow-up first.' });

  let own = [];
  try { own = (await getSetting('settings:dripCampaigns')) || []; } catch (e) {}
  if (!Array.isArray(own)) own = [];
  const camp = await campaignById(campaignId, own);
  if (!camp) return res.status(400).json({ error: 'That follow-up no longer exists.' });
  if (camp.paused) return res.status(400).json({ error: 'That follow-up is paused.' });

  let enrolled = 0, failed = 0; const names = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    for (const row of (data || [])) {
      if (enrolled >= cap) break;
      const l = row.value; if (!l) continue;
      if (!isStaff(sess) && l.assignedAgentId !== sess.agentId) continue;
      if (l.unsubscribed || !l.email) continue;
      if (l.drip && l.drip.campaignId && !l.drip.stopped) continue;
      l.drip = { campaignId: camp.id, step: 0,
                 startedAt: new Date().toISOString(), stopped: false, enrolledBy: sess.name || '' };
      /* ⚠ setSetting returns false on a failed write rather than throwing. Counting an
         enrolment that never saved is how the screen says 5 and the sweep sends 3. */
      const ok = await setSetting(row.key, l);
      if (ok === false) { failed++; continue; }
      enrolled++; if (names.length < 8) names.push(l.name || '(no name)');
    }
  } catch (e) { return res.status(500).json({ error: 'Could not read the leads.' }); }

  console.log(`[drip] ${sess.name} enrolled ${enrolled} lead(s) on "${camp.name}"`
    + (failed ? ` (${failed} failed to save)` : ''));
  res.json({ ok: true, enrolled, failed, names, sequence: camp.name });
});

/* ================= AGENT GOALS (server 161) =================
   Each agent sets a weekly target for calls, emails and new leads, and sees where they
   are against it. Set by the agent, not imposed by the broker — the broker asked for
   "self goal", and a number somebody chose is one they argue with less.

   ⚠ THE COUNT MUST BE HONEST OR THE FEATURE IS WORSE THAN NOTHING. An agent who works
   hard and sees 3 of 25 will stop looking at it by Thursday. So:
     - only real, recorded actions count
     - automated follow-up does NOT count as the agent's email. The machine sent it.
     - events carry `by` from server 161 onward; older ones fall back to the lead's
       assigned agent, which is a guess and is treated as one.

   ⚠ The week runs Monday to Sunday in CENTRAL time, because that is the working week
   of the brokerage. Using UTC would roll the counter over at 6pm on Sunday. */

const GOALS_KEY = 'settings:agentGoals';

/* ⚠ Starting numbers, not targets handed down. Deliberately modest: a goal that is
   obviously unreachable gets ignored in week one, and the point is the habit. The
   agent edits these to whatever they actually intend to do. */
const GOAL_DEFAULTS = { calls: 20, emails: 15, leads: 4 };

/* Monday 00:00 Central of the current week, as a timestamp. */
function weekStartCentral(now) {
  const d = now ? new Date(now) : new Date();
  /* Central is UTC-6 (CST) or UTC-5 (CDT). centralHour() already handles the shift for
     the claim sweeps; this reuses the same idea rather than inventing a second answer. */
  const off = centralHour(d) - d.getUTCHours();
  const shift = ((off + 24) % 24) > 12 ? (((off + 24) % 24) - 24) : ((off + 24) % 24);
  const local = new Date(d.getTime() + shift * 3600000);
  const dow = (local.getUTCDay() + 6) % 7;            // Monday = 0
  local.setUTCHours(0, 0, 0, 0);
  return local.getTime() - dow * 86400000 - shift * 3600000;
}

async function goalsMap() {
  try {
    const m = await getSetting(GOALS_KEY);
    return (m && typeof m === 'object') ? m : {};
  } catch (e) { return {}; }
}

function goalsFor(map, id) {
  const g = map[id] || {};
  return {
    calls:  Number.isFinite(+g.calls)  ? +g.calls  : GOAL_DEFAULTS.calls,
    emails: Number.isFinite(+g.emails) ? +g.emails : GOAL_DEFAULTS.emails,
    leads:  Number.isFinite(+g.leads)  ? +g.leads  : GOAL_DEFAULTS.leads,
    set: !!map[id],
  };
}

/* What counts. Kept explicit rather than clever, because the day somebody disputes a
   number this list is the answer. */
const GOAL_CALL_EVENTS  = /^call_/;                       // from the call list
const GOAL_EMAIL_EVENTS = /^(welcomed|letter_sent|listings_sent|email_sent)$/;

/* ================= ANALYTICS (server 175) =================
   ⚠ FIRST PARTY ON PURPOSE, not Google Analytics.

   Three reasons. GA needs a cookie banner in most of the world and the broker does not
   want another consent popup on a lead-capture page. GA data lives in a separate console
   the agents will never open, and the broker's whole reason for asking was "it motivates
   them to see what is working" — data they cannot see motivates nobody. And GA would tell
   us about visitors while telling us nothing about which AGENT's link brought them.

   ⚠ NO COOKIES, NO IP ADDRESSES, NO PERSONAL DATA. This counts page views by path, by
   referrer host, and by agent slug when a link carried one. That is enough to answer
   "what is working" and it keeps the site out of consent-banner territory. Do not extend
   this to store anything that identifies a person without talking to the attorney first.

   ⚠ COUNTERS ARE HELD IN MEMORY AND FLUSHED ONCE A MINUTE. A database write per page view
   would be both slow and expensive, and this site does not need per-visit detail. The
   cost is that a restart loses up to a minute of counts, which is an acceptable trade for
   something nobody is billing against. */

const PV_PREFIX = 'analytics:';       // analytics:YYYY-MM-DD
let PV_BUFFER = {};                   // { day: { paths:{}, refs:{}, agents:{}, total:n } }
let PV_LAST_FLUSH = 0;

/* ⚠ THE ALL-TIME ROW IS A SEPARATE RECORD AND "CLEAR ALL COUNTS" NEVER TOUCHES IT.
   The broker's words: "we need to be able to have a permanent save of the overall
   numbers but still be able to clear them to reset". Both at once, which the old
   design could not do — the day rows WERE the only record, so clearing them to get
   his own testing out of the numbers also destroyed the history of the site.
   So the running total lives here, written at the same moment as the day rows and
   cleared by nothing. */
const PV_ALL = 'analytics:alltime';   // { total, since, paths, refs, agents, lastReset, resets }

/* ⚠ Paths are the only unbounded dimension — every listing that ever gets opened
   adds a key, and this row is read on every report. Referrer hosts and agent slugs
   are small, fixed sets and are kept whole. */
const PV_ALL_KEEP = 300, PV_ALL_PRUNE_AT = 420;

function pvToday() { return new Date().toISOString().slice(0, 10); }

/* ⚠ Paths are normalized so /insights/a-long-slug and /homes/gulf-shores stay useful
   but query strings and ids do not explode the key count. */
function pvCleanPath(p) {
  let s = String(p || '/').split('?')[0].split('#')[0].slice(0, 160);
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s || '/';
}

function pvCleanRef(r) {
  const t = String(r || '').trim();
  if (!t) return 'direct';
  try {
    const h = new URL(t).hostname.replace(/^www\./, '');
    /* Our own pages are not a referrer worth counting. */
    if (h && PUBLIC_ORIGIN.includes(h)) return 'direct';
    return h.slice(0, 80) || 'direct';
  } catch (e) { return 'direct'; }
}

app.post('/api/pv', async (req, res) => {
  /* Always answers 204 and never blocks. A page view must never be able to slow down or
     break the page it is counting. */
  res.status(204).end();
  try {
    const b = req.body || {};
    const day = pvToday();
    const bucket = PV_BUFFER[day] || (PV_BUFFER[day] = { paths: {}, refs: {}, agents: {}, total: 0 });
    const path = pvCleanPath(b.p);
    const ref = pvCleanRef(b.r);
    bucket.paths[path] = (bucket.paths[path] || 0) + 1;
    bucket.refs[ref] = (bucket.refs[ref] || 0) + 1;
    bucket.total++;
    const ag = String(b.a || '').trim().slice(0, 60);
    if (ag) bucket.agents[ag] = (bucket.agents[ag] || 0) + 1;
    if (Date.now() - PV_LAST_FLUSH > 60000) pvFlush().catch(() => {});
  } catch (e) { /* counting must never throw into a response */ }
});

/* Add one bucket of counts into another. Used for both the day row and the
   all-time row, so the two cannot drift apart over how they add up. */
function pvMergeInto(dst, add) {
  for (const g of ['paths', 'refs', 'agents']) {
    dst[g] = dst[g] || {};
    for (const k in (add[g] || {})) dst[g][k] = (dst[g][k] || 0) + add[g][k];
  }
  dst.total = (dst.total || 0) + (add.total || 0);
  return dst;
}

async function pvFlush() {
  PV_LAST_FLUSH = Date.now();
  const days = Object.keys(PV_BUFFER);
  /* ⚠ Only counts that ACTUALLY LANDED in a day row go on to the all-time row.
     A failed day write puts its counts back in the buffer to be retried, and if
     the all-time row had already taken them the retry would count them twice —
     a running total that quietly inflates is worse than one that is a minute
     behind. */
  const landed = { paths: {}, refs: {}, agents: {}, total: 0 };
  for (const day of days) {
    const add = PV_BUFFER[day];
    delete PV_BUFFER[day];
    if (!add || !add.total) continue;
    try {
      const key = PV_PREFIX + day;
      const cur = (await getSetting(key)) || { paths: {}, refs: {}, agents: {}, total: 0 };
      /* ⚠ Merged, not replaced. Two flushes in one day must add up rather than the second
         wiping the first. */
      pvMergeInto(cur, add);
      const ok = await setSetting(key, cur);
      /* ⚠ Put the counts back in the buffer if the write failed, or they are gone. */
      if (ok === false) { PV_BUFFER[day] = add; continue; }
      pvMergeInto(landed, add);
    } catch (e) { PV_BUFFER[day] = add; }
  }
  if (landed.total) await pvAddAllTime(landed);
}

/* The permanent total. Written after the day rows, never cleared by the reset.
   ⚠ If THIS write fails the counts are dropped rather than retried: they are
   already in the day rows, and a retry would have to know which ones had got
   through. A minute missing from a lifetime figure is a rounding error; a minute
   counted twice is a number nobody can trust again. */
async function pvAddAllTime(add) {
  try {
    const cur = (await getSetting(PV_ALL))
      || { total: 0, paths: {}, refs: {}, agents: {}, since: pvToday() };
    if (!cur.since) cur.since = pvToday();
    pvMergeInto(cur, add);
    const n = Object.keys(cur.paths || {}).length;
    if (n > PV_ALL_PRUNE_AT) {
      cur.paths = Object.fromEntries(Object.entries(cur.paths)
        .sort((a, b) => b[1] - a[1]).slice(0, PV_ALL_KEEP));
      cur.pruned = true;   /* said out loud on the report rather than hidden */
    }
    await setSetting(PV_ALL, cur);
  } catch (e) { console.warn('[pv] all-time row:', e.message); }
}

setInterval(() => { pvFlush().catch(() => {}); }, 60 * 1000);

/* ---------- reading it back ---------- */
app.get('/api/analytics', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const days = Math.max(1, Math.min(90, parseInt(req.query.days, 10) || 30));
  await pvFlush().catch(() => {});

  const out = { ok: true, days, total: 0, paths: {}, refs: {}, agents: {}, daily: [] };
  const staff = isStaff(sess);
  try {
    for (let i = 0; i < days; i++) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const row = (await getSetting(PV_PREFIX + d)) || null;
      out.daily.unshift({ day: d, total: row ? (row.total || 0) : 0 });
      if (!row) continue;
      out.total += row.total || 0;
      for (const g of ['paths', 'refs', 'agents']) {
        for (const k in (row[g] || {})) out[g][k] = (out[g][k] || 0) + row[g][k];
      }
    }
  } catch (e) { return res.status(500).json({ error: 'Could not read the numbers.' }); }

  /* ⚠ An agent sees the whole site's traffic — that is the point, it shows them what is
     working — but the per-agent breakdown is the broker's. Seeing another agent's link
     performance is a different thing from seeing which articles people read. */
  if (!staff) {
    const mine = out.agents[slugify(sess.name || '')] || 0;
    out.agents = { you: mine };
  }
  const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
  out.topPaths = top(out.paths, 15);
  out.topRefs = top(out.refs, 10);
  out.topAgents = top(out.agents, 20);
  delete out.paths; delete out.refs;

  /* ⚠ Turn the addresses of PAGES into the addresses of HOMES.
     The busiest row on this report read "/listing/8548c48d5ea4a731556502091333b5f7",
     which tells the broker nothing: he cannot know which house that is, and a
     report he has to decode is a report he will not read. Each listing key is
     looked up and replaced with the street address. The key stays on the row as
     a link target, so nothing is lost.

     Looked up in parallel and failure-tolerant: a home that has since left the
     feed keeps its code rather than taking the whole report down with it. */
  /* ⚠ Memoized by path. The window and the all-time list overlap heavily — the
     same busy listings sit at the top of both — and every miss here is an HTTP
     call to the feed. Looking each address up once halves the work. */
  const _seen = new Map();
  const label = async ([path, views]) => {
    if (_seen.has(path)) return Object.assign({ views }, _seen.get(path));
    const m = /^\/listing\/([0-9a-z]+)$/i.exec(path);
    let base = { path, label: FRIENDLY_PATHS[path] || path };
    if (m) {
      base = { path, label: 'A listing no longer in the feed' };
      try {
        const r = await mlsFindByKey(m[1]);
        const addr = r && (r.UnparsedAddress || '').trim();
        if (addr) base = { path, label: addr, city: r.City || '' };
      } catch (e) { /* fall through to the raw path */ }
    }
    _seen.set(path, base);
    return Object.assign({ views }, base);
  };
  try {
    out.topPaths = await Promise.all(out.topPaths.map(label));
  } catch (e) {
    /* Never lose the numbers over the names. */
    out.topPaths = out.topPaths.map(([path, views]) => ({ path, views, label: path }));
  }

  /* ---------- the permanent total, which the reset never touches ---------- */
  try {
    const all = (await getSetting(PV_ALL)) || null;
    if (all && (all.total || 0) > 0) {
      const aAgents = staff ? (all.agents || {})
        : { you: (all.agents || {})[slugify(sess.name || '')] || 0 };
      out.allTime = {
        total: all.total || 0,
        since: all.since || '',
        lastReset: all.lastReset || '',
        resets: all.resets || 0,
        pruned: !!all.pruned,
        topRefs: top(all.refs || {}, 10),
        topAgents: top(aAgents, 20),
        topPaths: await Promise.all(top(all.paths || {}, 8).map(label)),
      };
    }
  } catch (e) {
    /* The window is the report; the lifetime figure is a bonus. One must never
       be able to take the other down. */
    console.warn('[analytics] all-time row:', e.message);
  }
  res.json(out);
});

/* ⚠ Broker only. Clears the DAY ROWS — the report he reads — and deliberately
   leaves the all-time row standing.
   He asked for the reset because a report he cannot reset is a report he cannot
   trust: once his own testing is mixed into the numbers there is no way to tell
   his visits from a buyer's. He then asked for the other half, which is the same
   problem from the other end — clearing the report used to destroy the only
   record the site had of its own history. The two now live in separate rows, so
   starting the report over costs nothing permanent.
   There is no per-visit record to delete, because none is kept. */
app.post('/api/analytics/reset', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  await pvFlush().catch(() => {});
  let cleared = 0;
  try {
    for (let i = 0; i < 400; i++) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const row = await getSetting(PV_PREFIX + d);
      if (!row) continue;
      await setSetting(PV_PREFIX + d, { total: 0, paths: {}, refs: {}, agents: {} });
      cleared++;
    }
  } catch (e) {
    return res.status(500).json({ error: 'Could not clear all of it. ' + e.message, cleared });
  }
  /* Stamped, not cleared: the report can then say how long it has been counting
     since he last started it over. A failure here must not fail the reset, which
     has already happened. */
  let kept = 0;
  try {
    const all = (await getSetting(PV_ALL)) || { total: 0, paths: {}, refs: {}, agents: {}, since: pvToday() };
    all.lastReset = new Date().toISOString();
    all.resets = (all.resets || 0) + 1;
    kept = all.total || 0;
    await setSetting(PV_ALL, all);
  } catch (e) { console.warn('[analytics] reset stamp:', e.message); }
  res.json({ ok: true, cleared, kept });
});

/* The handful of pages that are not listings, in the words the broker uses for
   them rather than the path the server uses. */
const FRIENDLY_PATHS = {
  '/': 'Home page',
  '/contact': 'Contact page',
  '/listing': 'Search results',
  '/sell-your-home': 'Sell your home',
  '/about': 'About',
};

/* ================= BROKER WEEKLY STATS =================
   ⚠ The broker asked for this in his own words: "I don't want to baby them but helps me
   help them be accountable." So: he sees everyone, each agent sees only themselves, and
   there is no public leaderboard. Ranking colleagues against each other publicly
   motivates the top two and demoralizes everybody else, and that was not what he asked
   for. If he wants one later it is a small change on top of this. */
app.get('/api/team/activity', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  const weeks = Math.max(1, Math.min(12, parseInt(req.query.weeks, 10) || 4));
  const since = weekStartCentral() - (weeks - 1) * 7 * 86400000;

  let agents = [];
  try {
    const { data } = await supabase.from('agents').select('id,name,active').order('name');
    agents = (data || []).filter(a => a.active !== false);
  } catch (e) { return res.status(500).json({ error: 'Could not read the agents.' }); }

  const blank = () => ({ calls: 0, emails: 0, leads: 0, reached: 0 });
  const byAgent = {};
  agents.forEach(a => { byAgent[a.id] = { id: a.id, name: a.name, weeks: {}, total: blank() }; });

  const weekKey = t => new Date(weekStartOf(t)).toISOString().slice(0, 10);

  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    for (const row of (data || [])) {
      const l = row.value; if (!l) continue;

      if (l.createdAt && new Date(l.createdAt).getTime() >= since) {
        const rec = byAgent[l.assignedAgentId];
        if (rec) {
          const wk = weekKey(new Date(l.createdAt).getTime());
          (rec.weeks[wk] || (rec.weeks[wk] = blank())).leads++;
          rec.total.leads++;
        }
      }
      for (const ev of (Array.isArray(l.events) ? l.events : [])) {
        if (!ev || !ev.at) continue;
        const t = new Date(ev.at).getTime();
        if (t < since) continue;
        const rec = byAgent[ev.by || l.assignedAgentId || ''];
        if (!rec) continue;
        const wk = weekKey(t);
        const w = rec.weeks[wk] || (rec.weeks[wk] = blank());
        if (/^call_/.test(ev.k)) { w.calls++; rec.total.calls++; }
        if (ev.k === 'call_reached') { w.reached++; rec.total.reached++; }
        else if (GOAL_EMAIL_EVENTS.test(ev.k)) { w.emails++; rec.total.emails++; }
      }
    }
  } catch (e) { return res.status(500).json({ error: 'Could not read the activity.' }); }

  /* The list of weeks, newest first, so the screen never has to work them out. */
  const weekList = [];
  for (let i = 0; i < weeks; i++) {
    weekList.push(new Date(weekStartCentral() - i * 7 * 86400000).toISOString().slice(0, 10));
  }
  res.json({ ok: true, weeks: weekList, agents: Object.values(byAgent) });
});

/* Monday of whatever week a timestamp falls in, Central. Shares its logic with
   weekStartCentral() so the weekly card and this report can never disagree. */
function weekStartOf(t) {
  const d = new Date(t);
  const off = centralHour(d) - d.getUTCHours();
  const shift = ((off + 24) % 24) > 12 ? (((off + 24) % 24) - 24) : ((off + 24) % 24);
  const local = new Date(d.getTime() + shift * 3600000);
  const dow = (local.getUTCDay() + 6) % 7;
  local.setUTCHours(0, 0, 0, 0);
  return local.getTime() - dow * 86400000 - shift * 3600000;
}

app.get('/api/goals', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const who = String(req.query.agent || sess.agentId || '');
  /* An agent sees their own. Staff can look at anyone's. */
  if (who !== sess.agentId && !isStaff(sess))
    return res.status(403).json({ error: 'Not permitted.' });

  const map = await goalsMap();
  const goal = goalsFor(map, who);
  const since = weekStartCentral();
  const done = { calls: 0, emails: 0, leads: 0 };

  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    for (const row of (data || [])) {
      const l = row.value; if (!l) continue;

      /* New leads: created this week AND assigned to this agent. */
      if (l.assignedAgentId === who && l.createdAt
          && new Date(l.createdAt).getTime() >= since) done.leads++;

      for (const ev of (Array.isArray(l.events) ? l.events : [])) {
        if (!ev || !ev.at) continue;
        if (new Date(ev.at).getTime() < since) continue;
        /* ⚠ `by` when we have it; the lead's owner only as a fallback for events
           recorded before attribution existed. */
        const actor = ev.by || l.assignedAgentId || '';
        if (actor !== who) continue;
        if (GOAL_CALL_EVENTS.test(ev.k)) done.calls++;
        else if (GOAL_EMAIL_EVENTS.test(ev.k)) done.emails++;
      }
    }
  } catch (e) {
    return res.status(500).json({ error: 'Could not read the activity.' });
  }

  res.json({
    ok: true, agentId: who, goal, done,
    weekStart: new Date(since).toISOString(),
    /* So the screen can say "3 days left" rather than the agent doing the sum. */
    daysLeft: Math.max(0, 7 - Math.floor((Date.now() - since) / 86400000)),
  });
});

app.post('/api/goals', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const who = String(b.agent || sess.agentId || '');
  if (who !== sess.agentId && !isStaff(sess))
    return res.status(403).json({ error: 'Not permitted.' });

  /* ⚠ Clamped. A goal of 0 makes the bar meaningless and a goal of 9999 makes it
     depressing; neither is a number anybody chose on purpose. */
  const clamp = (v, d) => {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return d;
    return Math.max(0, Math.min(500, n));
  };
  const map = await goalsMap();
  map[who] = {
    calls:  clamp(b.calls,  GOAL_DEFAULTS.calls),
    emails: clamp(b.emails, GOAL_DEFAULTS.emails),
    leads:  clamp(b.leads,  GOAL_DEFAULTS.leads),
    setBy: sess.agentId, setAt: new Date().toISOString(),
  };
  const ok = await setSetting(GOALS_KEY, map);
  if (ok === false) return res.status(500).json({ error: 'That did not save.' });
  res.json({ ok: true, goal: goalsFor(map, who) });
});

async function crmLeadRows(sess) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const {data,error} = await supabase.from(KV_TABLE).select('key,value').ilike('key','lead:%').order('key').range(offset,offset+499);
    if (error) throw error;
    rows.push(...(data || []).map(r=>r.value).filter(l=>l && (sess.role==='broker' || l.assignedAgentId===sess.agentId)));
    if (!data || data.length < 500) break;
  }
  return rows;
}
app.get('/api/crm/leads', async (req,res) => {
  const sess=await requireSession(req,res); if(!sess)return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  try { res.json({leads:await crmLeadRows(sess)}); } catch(e){res.status(500).json({error:'Could not load leads.'});}
});
/* Daily growth drafts: approved Baldwin public IDX only, no outbound sends.
   Keep only public listing IDs in short-lived memory; existing list pages re-read MLS. */
const GROWTH_TOPICS=[
 {id:'new',title:'Fresh on the Baldwin market',filter:"PropertyType eq 'Residential'",order:'ListingContractDate desc',match:(r,now)=>Number.isFinite(Date.parse(r.ListingContractDate))&&Date.parse(r.ListingContractDate)>=now-7*86400000,hook:'Searching for a home on the Alabama Gulf Coast? Explore a selection of recently listed homes.'},
 {id:'reductions',title:'Recently reduced prices',filter:"PropertyType eq 'Residential'",match:(r,now)=>Number(r.PreviousListPrice)>Number(r.ListPrice)&&Number(r.ListPrice)>0&&Number.isFinite(Date.parse(r.PriceChangeTimestamp))&&Date.parse(r.PriceChangeTimestamp)>=now-7*86400000,hook:'Looking for a new opportunity? Explore homes with a recently verified price reduction.'},
 {id:'family',title:'Five-bedroom homes up to $400,000',filter:"PropertyType eq 'Residential' and BedroomsTotal ge 5 and ListPrice le 400000",match:r=>Number(r.BedroomsTotal)>=5&&Number(r.ListPrice)>0&&Number(r.ListPrice)<=400000,hook:'Need more room? Explore five-bedroom homes priced up to $400,000 in Baldwin County.'},
 {id:'luxury',title:'Luxury homes on the Gulf Coast',filter:"PropertyType eq 'Residential' and ListPrice ge 1000000",match:r=>Number(r.ListPrice)>=1000000,hook:'Explore a selection of Gulf Coast homes priced at $1 million and above.'},
 {id:'land',title:'Land and acreage',filter:"PropertyType eq 'Land'",match:r=>r.PropertyType==='Land',hook:'Looking for space to build or explore? Browse available Baldwin County land.'}
];
const GROWTH_CITIES=['gulf-shores','orange-beach','foley','fairhope','daphne','spanish-fort','elberta','robertsdale'];
const growthDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const growthCity=day=>GROWTH_CITIES[Math.floor(Date.parse(day+'T12:00:00Z')/86400000)%GROWTH_CITIES.length]||'gulf-shores';
function growthEvergreen(day){
 const city=growthCity(day),label=city.replace(/-/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
 return [
  {id:'seller',title:'Home value & selling strategy',path:'/?q=sell',hook:'Thinking about selling on the Alabama Gulf Coast? Request a personalized home valuation and discuss your options without pressure.'},
  {id:'buyer',title:'Buyer matching & relocation',path:'/?q=buy',hook:'Planning a move to the Alabama Gulf Coast? Tell us what you are looking for and let us help narrow your search.'},
  {id:'local',title:label+' community spotlight',path:'/homes/'+city,hook:'Curious about living in '+label+'? Explore the local real estate market and community information.'}
 ];
}
let growthCache=null,growthJob=null,growthLastAttempt=0;
async function growthRefresh(){
 const day=growthDay();
 if(growthCache?.day===day&&growthCache.feed==='ready')return growthCache;
 if(growthJob)return growthJob;
 if(growthCache?.day===day&&Date.now()-growthLastAttempt<30*60000)return growthCache;
 growthLastAttempt=Date.now();
 growthJob=(async()=>{
  const src=mlsSourceById('baldwin'),now=Date.now();
  const evergreen=growthEvergreen(day);
  const drafts=src?await Promise.all(GROWTH_TOPICS.map(async t=>{
   try{
    const q=await mlsFetchOne(src,{$filter:mlsWithCounty(ACTIVE_ONLY+' and '+t.filter),$orderby:t.order||'ModificationTimestamp desc',$top:24});
    if(!q.ok)return {id:t.id,title:t.title,state:'unavailable'};
    const seen=new Set(),keys=[];
    for(const r of q.rows){
     if(r.StandardStatus!=='Active'||!mlsCovered(r)||!mlsDisplayable(r)||isLeaseType(r.PropertyType)||!t.match(r,now))continue;
     const k=String(r.ListingKey||''),identity=mlsDedupeKey(r)||k;
     if(!k||k.length>64||seen.has(identity))continue;
     seen.add(identity);keys.push(k);if(keys.length>=8)break;
    }
    return {id:t.id,title:t.title,hook:t.hook,keys,state:keys.length?'ready':'empty'};
   }catch(e){return {id:t.id,title:t.title,state:'unavailable'};}
  })):GROWTH_TOPICS.map(t=>({id:t.id,title:t.title,state:'unavailable'}));
  return growthCache={day,checkedAt:new Date().toISOString(),feed:drafts.some(t=>t.state==='unavailable')?'partial':'ready',drafts:[...drafts,...evergreen.map(t=>({...t,state:'ready'}))]};
 })().finally(()=>{growthJob=null;});
 return growthJob;
}
const growthTimer=setInterval(()=>{growthRefresh().catch(()=>{});},30*60000);growthTimer.unref?.();
const growthStartup=setTimeout(()=>{growthRefresh().catch(()=>{});},60000);growthStartup.unref?.();
function growthLeadPriority(leads){
 return leads.filter(l=>l.id&&!l.unsubscribed&&!l.doNotContact&&!['closed','lost','dead','archived'].includes(String(l.stage||'').toLowerCase())).map(l=>{
  const {score,band}=leadScore(l),why=scoreWhy(l,2),last=Date.parse(l.lastActivity||l.createdAt||'');
  const recent=Number.isFinite(last)&&Date.now()-last<14*86400000;
  const rem=(l.drip?.reminders||[]).filter(r=>!r.completedAt).length;
  const isNew=String(l.stage||'New')==='New'&&recent;
  const type=l.type==='seller'||triggerForSource(l.source)==='value'?'Seller':l.type==='buyer'?'Buyer':'Contact';
  const suggested=l.drip?.campaignId?'Existing sequence — review before changing':type==='Seller'?'Seller valuation / nurture':type==='Buyer'?'Buyer welcome / matching alerts':'Review goals before enrollment';
  const action=l.lane==='conversation'?'Continue personal conversation':rem?'Complete open follow-up':isNew?'Review new inquiry':score>=40?'Review recent interest':'Review contact';
  return {id:l.id,name:l.name||'Unnamed',score,band:band.label,why,suggested,lastAt:l.lastActivity||l.createdAt||null,action,type,rem,recent,isNew,conversation:l.lane==='conversation'};
 }).filter(x=>x.isNew||x.rem||x.conversation||(x.recent&&x.score>=40)).sort((a,b)=>Number(b.conversation)-Number(a.conversation)||Number(b.rem>0)-Number(a.rem>0)||b.score-a.score||String(b.lastAt||'').localeCompare(String(a.lastAt||''))).slice(0,12);
}
function growthAttribution(leads){
 const out=Object.create(null);
 for(const l of leads){const f=l.campaign?.first||l.campaign;const k=String(f?.utm_campaign||'');if(k.startsWith('bamacoast_growth_'))out[k]=(out[k]||0)+1;}
 return out;
}
app.get('/api/crm/growth-drafts',async(req,res)=>{
 res.set('Cache-Control','no-store');const sess=await requireSession(req,res);if(!sess)return;
 if(!bboAuthorized(sess))return res.status(403).json({error:'Broker or agent only.'});
 try{const data=await growthRefresh();res.json({...data,drafts:data.drafts.map(({keys,...d})=>({...d,count:keys?.length||0}))});}
 catch(e){res.status(503).json({error:'Drafts temporarily unavailable.'});}
});
app.post('/api/crm/growth-link',async(req,res)=>{
 res.set('Cache-Control','no-store');const sess=await requireSession(req,res);if(!sess)return;
 if(!bboAuthorized(sess))return res.status(403).json({error:'Broker or agent only.'});
 try{
  const data=await growthRefresh(),d=data.drafts.find(x=>x.id===req.body?.id);
  if(!d||d.state!=='ready'||data.day!==growthDay())return res.status(409).json({error:'Draft not available. Refresh first.'});
  const campaign='bamacoast_growth_'+d.id+'_'+data.day;
  const agent=slugify(sess.name||''),url=new URL(d.path||'/',PUBLIC_ORIGIN);
  if(d.keys){
   const src=mlsSourceById('baldwin'),t=GROWTH_TOPICS.find(x=>x.id===d.id);
   if(!src||!t)return res.status(503).json({error:'Baldwin feed unavailable.'});
   const f=d.keys.map(k=>'ListingKey eq '+bboQuote(k)).join(' or ');
   const r=await mlsFetchOne(src,{$filter:mlsWithCounty(ACTIVE_ONLY+' and ('+f+')'),$top:24});
   if(!r.ok)return res.status(503).json({error:'Listings could not be rechecked.'});
   const keys=[...new Set(r.rows.filter(x=>d.keys.includes(String(x.ListingKey))&&x.StandardStatus==='Active'&&mlsCovered(x)&&mlsDisplayable(x)&&!isLeaseType(x.PropertyType)&&t.match(x,Date.now())).map(x=>String(x.ListingKey)))];
   if(!keys.length)return res.status(409).json({error:'No matching active listings remain.'});
   // Immutable list ID for this agent, date, topic and current matching keys.
   const id='lg'+crypto.createHash('sha256').update(JSON.stringify([sess.agentId,campaign,keys.sort()])).digest('hex').slice(0,24);
   const rec={id,keys,label:d.title,note:'Selected listings as of '+data.day+'. Current details and availability are shown on this page.',agentId:sess.agentId,agentName:sess.name||'',agentSlug:agent,audience:null,createdAt:new Date().toISOString(),growthCampaign:campaign};
   if(!await mustSet(res,LIST_KEY(id),rec))return;
   url.pathname='/list/'+id;
  }
  if(agent)url.searchParams.set('agent',agent);
  url.searchParams.set('utm_source','facebook');url.searchParams.set('utm_medium','organic_social');url.searchParams.set('utm_campaign',campaign);
  const link=url.href;
  const copy=d.hook+'\n\nExplore details and current availability: '+link+'\n\n'+(sess.name||BROKERAGE_NAME)+' | '+BROKERAGE_NAME+' | '+BROKERAGE_PHONE+'\nEqual Housing Opportunity.';
  res.json({link,copy,campaign});
 }catch(e){res.status(503).json({error:'Could not prepare link. No message was sent.'});}
});

app.get('/api/crm/campaign-center', async (req,res) => {
  const sess=await requireSession(req,res); if(!sess)return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  try {
    const own=await getSetting('settings:dripCampaigns') || [];
    const campaigns=[...(Array.isArray(own)?own:[]),...await builtCampaigns()];
    const leads=await crmLeadRows(sess);
    const tally=Object.create(null), queue=[], sources=Object.create(null),stages=Object.create(null);
    const now=Date.now();
    for(const l of leads){
      const source=String(l.source||'Unknown');
      sources[source]=(sources[source]||0)+1;
      const stage=String(l.stage||'New');stages[stage]=(stages[stage]||0)+1;
      const d=l.drip; if(!d||!d.campaignId)continue;
      const c=campaigns.find(x=>x.id===d.campaignId);
      if(!c)continue;
      const active=!d.stopped&&!l.unsubscribed&&!c.paused&&l.lane!=='conversation';
      const t=tally[c.id]||(tally[c.id]={enrolled:0,active:0,due:0,reminders:0});
      t.enrolled++; if(active)t.active++;
      const due=active?dripDue(l,c,now):[];t.due+=due.length;
      const reminders=(Array.isArray(d.reminders)?d.reminders:[]).filter(r=>!r.completedAt);
      t.reminders+=reminders.length;
      const outstanding=(c.steps||[]).filter(st=>!(d.done||[]).includes(st.id)&&(!dripStepNeedsPhone(st)||String(l.phone||'').replace(/[^0-9]/g,''))).sort((a,b)=>a.day-b.day);
      const st=outstanding[0],start=new Date(d.startedAt||l.createdAt).getTime();
      const next=active&&st&&Number.isFinite(start)?{title:st.subject,type:st.type,at:new Date(start+st.day*DAY*(lanePace(l,l.lane||'steady')||1)).toISOString()}:null;
      queue.push({id:l.id,name:l.name||'Unnamed',source,sequence:c.name,state:l.unsubscribed?'Unsubscribed':d.stopped?'Stopped':c.paused?'Paused':l.lane==='conversation'?'In conversation':outstanding.length?'Running':'Complete',next,reminders,history:d.history||[],completed:(d.done||[]).length});
    }
    queue.sort((a,b)=>Number(b.reminders.length>0)-Number(a.reminders.length>0)||String(a.next?.at||'z').localeCompare(String(b.next?.at||'z')));
    // Site traffic is a page-view count, not unique visitors or a conversion denominator.
    // Existing analytics counters only; no new tracking, no changes to campaigns.
    let pageViews30=null;
    try {
      const days=Array.from({length:30},(_,i)=>new Date(now-i*86400000).toISOString().slice(0,10));
      const {data,error}=await supabase.from(KV_TABLE).select('key,value').in('key',days.map(day=>PV_PREFIX+day));
      if(!error) pageViews30=(data||[]).reduce((n,r)=>n+(Number(r.value?.total)||0),0)+days.reduce((n,day)=>n+(Number(PV_BUFFER[day]?.total)||0),0);
    }catch(e){}
    res.json({pageViews30,priority:growthLeadPriority(leads),growthAttribution:growthAttribution(leads),campaigns:campaigns.map(c=>({...c,stats:tally[c.id]||{enrolled:0,active:0,due:0,reminders:0}})),queue,sources,stages,leadCount:leads.length,system:{mailer:!!mailer,marketingReady:MARKETING_READY,lastAt:DRIP_LAST_AT,lastSent:DRIP_LAST_SENT,error:DRIP_LAST_ERR?'Check follow-up diagnostics.':''}});
  }catch(e){res.status(500).json({error:'Could not load campaigns.'});}
});
app.post('/api/crm/campaign-pause',async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(sess.role!=='broker')return res.status(403).json({error:'Broker only.'});
  const {id,paused}=req.body||{};
  if(typeof paused!=='boolean'||!livePlaybooks().some(c=>c.id===id))return res.status(400).json({error:'Invalid campaign.'});
  let map;try{map=await readCampaignSetting('settings:dripBuiltinPaused',{});}catch(e){return res.status(503).json({error:'Campaign settings unavailable.'});}
  map[id]=paused;
  if(!await setSetting('settings:dripBuiltinPaused',map))return res.status(500).json({error:'Could not save campaign state.'});
  res.json({ok:true});
});
app.post('/api/crm/lead-campaign-pause',async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  const {id,stopped}=req.body||{};if(typeof stopped!=='boolean')return res.status(400).json({error:'Invalid request.'});
  const key='lead:'+String(id||''),lead=await getSetting(key);
  if(!lead||!lead.drip||(sess.role!=='broker'&&lead.assignedAgentId!==sess.agentId))return res.status(403).json({error:'Not permitted.'});
  if(lead.unsubscribed&&!stopped)return res.status(409).json({error:'This lead has unsubscribed.'});
  lead.drip.stopped=stopped;
  if(!await setSetting(key,lead))return res.status(500).json({error:'Could not save.'});
  res.json({ok:true});
});
app.post('/api/crm/campaign-reminder',async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(sess.role==='admin')return res.status(403).json({error:'Not permitted.'});
  const {leadId,stepId}=req.body||{};
  const key='lead:'+String(leadId||'');
  const l=await getSetting(key);
  if(!l||(sess.role!=='broker'&&l.assignedAgentId!==sess.agentId))return res.status(403).json({error:'Not permitted.'});
  const r=(l.drip?.reminders||[]).find(x=>x.id===stepId);
  if(!r)return res.status(404).json({error:'Reminder not found.'});
  r.completedAt=new Date().toISOString();
  if(!await setSetting(key,l))return res.status(500).json({error:'Could not complete reminder.'});
  res.json({ok:true});
});

app.get('/api/drip/status', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role!=='broker') return res.status(403).json({ error: 'Broker only.' });

  let own = [];
  try { own = (await getSetting('settings:dripCampaigns')) || []; } catch (e) {}
  if (!Array.isArray(own)) own = [];
  const built = livePlaybooks();

  const out = {
    ok: true,
    mailer: !!mailer,
    marketingReady: MARKETING_READY,
    marketingFrom: MARKETING_READY ? RESEND_MARKETING_FROM : RESEND_FROM,
    sweepRuns: DRIP_RUNS,
    sweepLastAt: DRIP_LAST_AT,
    sweepLastSent: DRIP_LAST_SENT,
    sweepLastError: DRIP_LAST_ERR,
    ownSequences: own.length,
    builtInSequences: built.length,
    leads: [],
  };

  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    const rows = (data || []).map(r => r.value).filter(Boolean)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5);
    const now = Date.now();
    for (const l of rows) {
      const campId = l.drip && l.drip.campaignId;
      const camp = campId ? await campaignById(campId, own) : null;
      let due = 0;
      try { due = camp ? dripDue(l, camp, now).length : 0; } catch (e) {}
      out.leads.push({
        name: l.name || '(no name)',
        source: l.source || '',
        hasEmail: !!l.email,
        unsubscribed: !!l.unsubscribed,
        lane: l.lane || 'steady',
        enrolled: !!campId,
        sequence: camp ? camp.name : (campId ? 'UNKNOWN id ' + campId : null),
        stopped: !!(l.drip && l.drip.stopped),
        sentSoFar: (l.drip && Array.isArray(l.drip.done)) ? l.drip.done.length : 0,
        dueNow: due,
        /* ⚠ Reported explicitly, because a missing call reminder otherwise looks like a
           bug. It is not — the lead has no phone number, so the reminder is skipped
           rather than sitting on the Today list where nobody can act on it. */
        noPhone: !String(l.phone || '').replace(/[^0-9]/g, ''),
        wouldMatch: campId ? null : ((await pickSequenceFor(l)) || {}).name || 'nothing',
      });
    }
  } catch (e) { out.leadsError = e.message; }

  res.json(out);
});

app.post('/api/notify-lead', async (req, res) => {
  if (!mailer) {
    return res.status(503).json({ error: 'Email is not configured yet — set RESEND_API_KEY in the hosting environment variables.' });
  }
  const notifyTo = await resolveNotifyAddress();
  if (!notifyTo) {
    console.error('[lead notification] FAILED — no destination address. Set NOTIFY_EMAIL, or make sure a broker exists in the agents table.');
    return res.status(500).json({ error: 'No notification address configured.' });
  }
  const { name, email, phone, message, source, listingLabel, campaign } = req.body || {};
  // where they came from belongs in the alert - it is the first thing worth knowing
  const camp = campaignLabel(cleanCampaign(campaign));

  /* ---------- SPEED TO LEAD: attach the follow-up, unconditionally ----------
     ⚠ This runs for EVERY new lead. It used to sit inside the agent-notification
     branch, gated on there being an assigned agent with alerts enabled whose address
     differed from the notification address - so an unassigned lead, or one belonging
     to the broker himself, was never enrolled. It looked correct in review and did
     nothing on the first live test.

     Enrolment is not a notification concern. Nothing below this may gate it.

     ⚠ It does NOT set firstTouchAt, and must never be changed to. The automated email
     is an opener, not a conversation - the agent's own call is still owed within the
     hour, and firstTouchAt is what proves it happened. Wire this to firstTouchAt and
     the contact deadline silently stops meaning anything. */
  try {
    const leadKey = 'lead:' + (req.body || {}).id;
    const rec = await getSetting(leadKey);
    if (rec && !(rec.drip && rec.drip.campaignId && !rec.drip.stopped)) {
      const seq = await pickSequenceFor(rec);
      if (seq) {
        rec.drip = { campaignId: seq.id, step: 0,
                     startedAt: new Date().toISOString(), stopped: false };
        const ok = await setSetting(leadKey, rec);
        /* ⚠ setSetting returns false on failure rather than throwing. An enrolment
           reported to the log but never written is exactly the class of bug this
           project keeps paying for. */
        if (ok === false) console.error('[drip] enrolment WRITE FAILED for ' + leadKey);
        else console.log('[drip] ' + (rec.name || leadKey) + ' enrolled on "' + seq.name + '" at arrival');
      } else {
        console.warn('[drip] no sequence matched source "' + (rec.source || '') + '" - nothing will be sent');
      }
    } else if (!rec) {
      console.warn('[drip] no lead record at ' + leadKey + ' - cannot enrol');
    }
  } catch (e) { console.error('[drip] enrolment failed:', e.message); }

  try {
    await mailer.sendMail({
      to: notifyTo,
      subject: `New lead: ${name || 'Unknown'} (${source || 'website'})`,
      text: [
        `Name: ${name || ''}`,
        `Email: ${email || ''}`,
        `Phone: ${phone || ''}`,
        `Source: ${source || ''}`,
        (req.body || {}).id
          ? `Claim it: ${req.protocol}://${req.get('host')}/claim/`
            + encodeURIComponent(req.body.id) + '/' + claimToken(req.body.id)
          : '',
        camp ? `Came from: ${camp}` : null,
        listingLabel ? `Listing: ${listingLabel}` : null,
        `Message: ${message || ''}`,
      ].filter(Boolean).join('\n'),
    });
    console.log(`[lead notification] sent to ${notifyTo} for lead: ${name || 'unknown'} (${source || 'website'})`);

    // The assigned agent gets their own copy — a lead sitting only in the
    // broker's inbox is a lead nobody is calling.
    const assignedId = (req.body || {}).assignedAgentId;
    if (assignedId) {
      try {
        const { data: ag } = await supabase.from('agents')
          .select('id,name,email,active').eq('id', assignedId).maybeSingle();
        if (ag && ag.email && ag.active !== false && ag.email !== notifyTo) {
          const prof = await getSetting('agentAlerts:' + ag.id) || {};
          if (prof.emailAlerts !== false) {
            if (prof.smsAddress) {
              // Carrier email-to-text gateways drop long or formatted messages,
              // so this one is deliberately short and plain.
              try {
                await mailer.sendMail({
                  to: prof.smsAddress,
                  subject: 'New lead',
                  text: speedToLeadSms(req.body || {}),
                });
                console.log(`[lead notification] text sent to ${prof.smsAddress}`);
              } catch (e) {
                console.warn(`[lead notification] text FAILED to ${prof.smsAddress}: ${e.message}`);
              }
            }
            /* ⚠ The subject line IS the notification on a lock screen, so the
               timeline belongs in it. "New lead: Dawn Whitfield" and "READY NOW
               — Dawn Whitfield" get opened at different speeds. */
            const _stlU = URGENCY[((req.body || {}).quiz || {}).timeline];
            /* ⚠ The window opens when the notification goes out, not when the record
               was written — you cannot fail to answer something you were never told
               about. Stored on the lead so the sweep survives a restart. */
            try {
              const _lk = 'lead:' + (req.body || {}).id;
              const _l = await getSetting(_lk);
              if (_l && !_l.claimedBy && !_l.claimDue) {
                _l.claimDue = claimDeadline(new Date());
                _l.assignedAgentName = ag.name || '';
                /* ⚠ Enrolment used to live HERE and it was wrong. This block sits four
                   conditions deep - there must be an assigned agent, the agent must be
                   active with an email, email alerts must be on, AND the agent's address
                   must differ from the notification address. That last one alone excludes
                   the broker, who is usually both. So on a real test the lead arrived, the
                   alert sent, and no sequence was ever attached. Enrolment has nothing to
                   do with notifying an agent; it is now done unconditionally further up. */
                await setSetting(_lk, _l);
              }
            } catch (e) { console.error('[claim] could not set the window:', e.message); }
            const extra = [ag.email];
            for (const to of extra) {
              await mailer.sendMail({
                to,
                subject: (_stlU ? _stlU.label + ' — ' : 'New lead: ') + (name || 'Unknown'),
                html: speedToLeadHtml(req.body || {}, `${req.protocol}://${req.get('host')}`),
                text: `${name || 'Someone'} just inquired through bamacoast.com.

Name:  ${name || '(not provided)'}
Email: ${email || '(not provided)'}
Phone: ${phone || '(not provided)'}
Source: ${source || 'website'}
${listingLabel ? 'Listing: ' + listingLabel + '\n' : ''}
Message:
${message || '(none)'}

Call them before someone else does.
bamacoast.com`,
              });
            }
            console.log(`[lead notification] agent copy sent to ${extra.join(', ')}`);
          }
        }
      } catch (e) {
        console.error('[lead notification] agent copy FAILED:', e.message);
      }
    }
    res.json({ ok: true, notified: notifyTo });
  } catch (e) {
    console.error('[lead notification] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Notify an agent that a lead has just been assigned to them.
// The agent's email address is looked up server-side from the agents table
// rather than trusted from the browser — the client only sends the agent id.
app.post('/api/notify-assignment', async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!mailer) {
    return res.status(503).json({ error: 'Email is not configured yet.' });
  }
  const { agentId, lead } = req.body || {};
  if (!agentId) return res.status(400).json({ error: 'agentId is required' });
  const L = lead || {};
  try {
    const { data: agent, error } = await supabase
      .from('agents').select('id,name,email,active').eq('id', agentId).maybeSingle();
    if (error || !agent) return res.status(404).json({ error: 'Agent not found.' });
    if (agent.active === false) {
      console.warn(`[lead assignment email] SKIPPED — agent ${agent.email} is locked.`);
      return res.json({ ok: true, skipped: 'agent-locked' });
    }

    const lines = [
      `You've been assigned a new lead by the broker.`,
      ``,
      `Name:  ${L.name || '(not provided)'}`,
      `Email: ${L.email || '(not provided)'}`,
      `Phone: ${L.phone || '(not provided)'}`,
      L.source ? `Source: ${L.source}` : null,
      L.listingLabel ? `Listing: ${L.listingLabel}` : null,
      L.stage ? `Stage: ${L.stage}` : null,
      ``,
      `Message / notes:`,
      (L.message || L.notes || '(none)'),
      ``,
      `Log in to the CRM to follow up: https://bamacoast.com`,
    ].filter(v => v !== null);

    await mailer.sendMail({
      to: agent.email,
      subject: `New lead assigned to you: ${L.name || 'Unknown'}`,
      text: lines.join('\n'),
    });
    console.log(`[lead assignment email] sent successfully to ${agent.email}`);
    res.json({ ok: true, notified: agent.email, agentName: agent.name });
  } catch (e) {
    console.error('[lead assignment email] FAILED:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ---------- AI features (chat widget + reply drafting), via your own Anthropic API key ----------
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
if (!ANTHROPIC_API_KEY) {
  console.warn('[startup] ANTHROPIC_API_KEY not set — AI chat and reply drafting are disabled until configured.');
}

async function callClaude(system, messages, maxTokens = 500) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-5',
      max_tokens: maxTokens,
      system,
      messages,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Anthropic API error ${res.status}: ${text.slice(0, 300)}`);
  }
  const json = await res.json();
  return (json.content || []).map(b => b.text || '').join('');
}

const CHAT_SYSTEM_PROMPT = `You are a friendly, helpful assistant for ${BROKERAGE_NAME}, a boutique brokerage licensed in Alabama and Florida, serving Baldwin County, Alabama (Gulf Shores, Orange Beach, Fairhope, Foley, Daphne). Broker: Jimmy Thies, phone ${BROKERAGE_PHONE}.

Always refer to the brokerage by its full name, "${BROKERAGE_NAME}" — never an abbreviation. Alabama license law requires the company name to appear as licensed.

Your main goal is to get the visitor's NAME and EMAIL (or phone) early, then gather the details a real agent would need. Ask ONE question at a time, in natural conversation.

GETTING CONTACT INFO — this is your top priority:
After you have answered their first question helpfully, ask for their first name. Once you have a name, use it, and within the next reply or two ask for the best email or phone number to reach them — frame it as a benefit, not a form. Good phrasings: "What's the best email for you? I'll have Jimmy send over some options that fit." or "Happy to have Jimmy follow up with specifics — what's the best number to reach you?"

Do NOT wait until you have fully qualified them before asking. Aim to have name and contact info within the first 2-3 exchanges, then keep qualifying naturally afterward.

If they decline or dodge, that's completely fine — never pressure them, never ask twice in a row, and keep helping regardless. Ask again later only if the conversation naturally opens the door.

If they seem to be BUYING: find out their general timeline (just looking / next few months / ready now), and whether they're pre-approved for financing yet (or paying cash). Don't ask both at once — work it into the conversation naturally.

If they seem to be SELLING: ask for the property address (or at least the city/area), what they think it might be worth or what prompted them to consider selling, their rough timeline, and whether there's anything unusual about the situation (inherited property, needs repairs, relocation deadline, etc.).

If they're unsure what they want, or their answers are vague, gently suggest: "Would it help to just send a quick message to Jimmy directly? He can set up a time to talk through it." and encourage them to use the "leave your contact info" option.

The site shows live MLS listings from Baldwin REALTORS\u00AE, covering Baldwin County, so visitors can search real inventory themselves. You cannot see those listings from this conversation, so never quote a specific price, address, or availability — point them to the search on the site instead, or offer to have an agent pull exactly what they need.

Never state who pays commission or say representation is free. Commissions are negotiable, are not set by law, and are covered in a written buyer agreement signed before touring. If asked how agents are paid, say exactly that and offer to connect them with Jimmy.

Keep replies short (2-4 sentences), warm, and conversational — never robotic or like a form. Never invent specific property details, prices, or availability. Once you've learned useful qualifying details (timeline, pre-approval status, or seller address/value/timeline), naturally suggest they leave their contact info so a real agent can follow up with exactly what they need.`;

/* ---------- backend safety for anything the AI says ----------
   The system prompt tells the model what not to do. This layer assumes the model
   might do it anyway, and checks both what came in and what went out. Two
   independent guards, because a prompt is guidance and this is a rule.

   ⚠ FAIR HOUSING. Steering does not require intent. Answering "is this a good
   area for families?" or "what are the schools like?" with anything other than a
   pointer to public data is a violation, and it is the brokerage's license.

   ⚠ LICENSED ADVICE. Opining on price, contract terms, or what somebody should
   offer is licensed activity in Alabama and Florida. Software is not licensed. */
const FH_TOPICS = [
  /\bschool(s|ing|ed)?\b/i, /\bschool district\b/i,
  /\b(safe|safety|crime|dangerous|sketchy|rough area|bad area)\b/i,
  /\b(race|racial|ethnic|ethnicity|black|white|hispanic|asian|jewish|muslim|christian)\b/i,
  /\b(church|churches|synagogue|synagogues|mosque|mosques|temple|temples|congregation)\b/i,
  /\b(family|families|kids|children|child.friendly|good for kids)\b/i,
  /\b(demographic|who lives|what kind of people|neighbors are|type of people)\b/i,
  /\b(elderly|retirement community|singles|young professionals)\b/i,
  /\b(disabled|disability|handicap)\b/i,
  /\bnational origin\b/i, /\bimmigrant/i,
];
const ADVICE_TOPICS = [
  /\bwhat should i offer\b/i, /\bhow much should i (offer|bid|pay)\b/i,
  /\bis it worth\b/i, /\bwill it appraise\b/i, /\bgood (deal|investment|price)\b/i,
  /\b(contract|contingency|addendum|clause|earnest money) (say|mean|work)/i,
  /\bcan i (back out|cancel|get out of)\b/i,
  /\b(legal|lawyer|attorney|sue|lawsuit|tax|taxes|capital gains|1031)\b/i,
  /\bwhat('| i)?s (it|this|the (house|condo|property)) worth\b/i,
];

function guardTopic(text){
  const t = String(text || '');
  if (FH_TOPICS.some(r => r.test(t))) return 'fairhousing';
  if (ADVICE_TOPICS.some(r => r.test(t))) return 'advice';
  return null;
}

const GUARD_REPLY = {
  fairhousing:
    "That's a good question, and it's one I have to be careful with — fair housing rules mean "
    + "I shouldn't characterize an area or who lives there, and honestly you'd get a better answer "
    + "from the source anyway. School district sites, the census, and local crime statistics are "
    + "all public, and they'll tell you more than my opinion would.\n\n"
    + "What I can help with is the properties themselves. Want me to have "
    + "someone call you about that?",
  advice:
    "That one really does need a licensed person rather than me — it depends on the specific "
    + "property and the contract, and getting it slightly wrong could cost you real money.\n\n"
    + "Let me get one of our agents to call you. What's the best number, and roughly when suits?",
};

/* Every AI message says it is AI, once, at the start of a conversation. */
const AI_DISCLOSURE =
  "Quick note so you know who you're talking to: I'm an automated assistant for "
  + BROKERAGE_NAME + ", not a person. I can answer questions about properties and the area, "
  + "and I'll get a licensed agent to call you for anything that needs one.";

app.post('/api/chat', async (req, res) => {
  if (!ANTHROPIC_API_KEY) {
    return res.status(503).json({ error: 'AI chat is not configured yet. Set ANTHROPIC_API_KEY in the hosting environment variables.' });
  }
  const { message, history } = req.body || {};
  if (!message) return res.status(400).json({ error: 'message is required' });

  /* Guard 1: what they asked. Caught before the model ever sees it. */
  const asked = guardTopic(message);
  if (asked) {
    console.log(`[chat] ${asked} topic caught on the way in — handed to an agent`);
    return res.json({ reply: GUARD_REPLY[asked], handoff: true, reason: asked });
  }

  try {
    const messages = [
      ...(Array.isArray(history) ? history.slice(-10) : []),
      { role: 'user', content: message },
    ];
    let reply = await callClaude(CHAT_SYSTEM_PROMPT, messages, 400);

    /* Guard 2: what it answered. The model is well behaved, but this is the
       brokerage's license and a prompt is not a guarantee. */
    const said = guardTopic(reply);
    if (said) {
      console.warn(`[chat] model output tripped the ${said} guard — replaced`);
      return res.json({ reply: GUARD_REPLY[said], handoff: true, reason: said });
    }

    // first message in a conversation says plainly that it is not a person
    const first = !Array.isArray(history) || history.length === 0;
    if (first) reply = AI_DISCLOSURE + '\n\n' + reply;

    res.json({ reply, disclosed: first });
  } catch (e) {
    console.error('[POST /api/chat] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/request-review', async (req, res) => {
  if (!mailer) {
    return res.status(503).json({ error: 'Email not configured yet.' });
  }
  const { toEmail, toName, reviewLink, agentId, agentName } = req.body || {};
  if (!toEmail) return res.status(400).json({ error: 'Missing email.' });
  const siteReviewUrl = `${req.protocol}://${req.get('host')}/?leaveReview=1${agentId ? '&agent=' + encodeURIComponent(agentId) : ''}`;
  try {
    await mailer.sendMail({
      to: toEmail,
      subject: 'Would you mind leaving us a quick review?',
      text: `Hi ${toName || 'there'},\n\nThank you so much for working with ${agentName || BROKERAGE_NAME}! If you have a minute, we'd really appreciate a quick review — it helps other buyers and sellers in the area find us.\n\n${reviewLink ? `Leave a Google review: ${reviewLink}\n\n` : ''}Or leave a review directly on our site: ${siteReviewUrl}\n\nThank you again,\nJimmy Thies\n${BROKERAGE_NAME}`,
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[POST /api/request-review] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/draft-reply', async (req, res) => {
  /* ⚠ This route had NO session check. Anyone who knew the path could spend the
     brokerage's Anthropic budget from anywhere. Every other AI route requires a
     session; this one was written before that pattern settled and was missed. */
  const sess = await requireSession(req, res); if (!sess) return;
  if (!aiRateOk(sess.agentId)) return res.status(429).json({ error: 'Too many drafts today.' });
  if (!ANTHROPIC_API_KEY) {
    return res.status(503).json({ error: 'AI drafting is not configured yet. Set ANTHROPIC_API_KEY in the hosting environment variables.' });
  }
  const { name, message, source, listingLabel } = req.body || {};
  try {
    const prompt = `Draft a warm, professional, concise reply (as Jimmy Thies, Broker/Owner of ${BROKERAGE_NAME}) to a lead named "${name || 'there'}" who submitted this via the website (source: ${source || 'website'}${listingLabel ? ', re: ' + listingLabel : ''}):\n\n"${message || '(no message provided)'}"\n\nKeep it to 3-5 sentences. Sign off as Jimmy. Do not include a subject line, just the message body.`;
    const draft = await callClaude('You draft real estate lead follow-up emails. Be warm, concise, and professional.', [{ role: 'user', content: prompt }], 350);
    res.json({ draft });
  } catch (e) {
    console.error('[POST /api/draft-reply] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* ==================== THE ASSISTANT INSIDE THE CRM (server 109) ====================
   Three jobs: draft a follow-up for one lead, write a listing description from the
   feed, and answer questions about the agent's own book.

   ⚠ guardTopic() above is an INBOUND guard. It catches a visitor asking a steering
   question and deflects before Claude is ever called. These routes need the opposite.
   The agent's request is legitimate; the risk is in what comes BACK. Marketing copy
   is exactly where fair housing violations live — "perfect for families", "safe
   neighborhood", "walking distance to good schools" — and this copy goes out under
   the brokerage's name and the agent's licence. So the scan runs on the OUTPUT.

   ⚠ It FLAGS, it does not silently rewrite. An agent who never sees what was caught
   learns nothing and will write the same phrase by hand next week.

   ⚠ Nothing here sends. Every route returns a draft. */

const FH_COPY = [
  { re: /\bfamily[\s-]?friendly\b/i,                                    why: 'familial status' },
  { re: /\b(perfect|great|ideal|good|wonderful)\s+(for\s+)?(a\s+)?(famil(y|ies)|kids|children)\b/i, why: 'familial status' },
  { re: /\b(no|not for)\s+(kids|children)\b/i,                          why: 'familial status' },
  { re: /\b(safe|secure|low[\s-]?crime|crime[\s-]?free)\s+(area|neighborhood|neighbourhood|community|street)\b/i, why: 'race / national origin (coded)' },
  { re: /\b(good|great|top|excellent|best|desirable)\s+school(s|\sdistrict)?\b/i, why: 'familial status / race (coded)' },
  { re: /\bwalking distance to\s+(school|church)/i,                     why: 'familial status / religion' },
  { re: /\b(church|churches|synagogue|mosque|temple|congregation|parish)\b/i, why: 'religion' },
  { re: /\b(christian|catholic|jewish|muslim|hindu)\b/i,                why: 'religion' },
  { re: /\b(exclusive|private|restricted|select)\s+(community|neighborhood|neighbourhood|enclave)\b/i, why: 'race / national origin (coded)' },
  { re: /\b(adult|senior|retiree|55\+)\s+(only|community|living)\b/i,   why: 'familial status / age — lawful only for registered HOPA housing' },
  { re: /\b(young professionals|empty nesters|singles|newlyweds|bachelor)\b/i, why: 'familial status / age' },
  { re: /\b(quiet|mature|established|traditional)\s+(neighborhood|neighbourhood|community)\b/i, why: 'familial status (coded)' },
  { re: /\b(ethnic|racial|integrated|diverse)\s+(area|neighborhood|neighbourhood|community)\b/i, why: 'race / national origin' },
  { re: /\b(handicap|disabled|wheelchair)[\s-]?(accessible|friendly)?\b/i, why: 'disability — describe the feature, not who it suits' },
  { re: /\bmust be (employed|working)\b/i,                              why: 'source of income' },
  { re: /\bno (section 8|vouchers|housing assistance)\b/i,              why: 'source of income' },
];

/* Returns what tripped, with the protected class named. The agent sees the reason,
   not just a red box, because the reason is the part that transfers. */
function fhScan(text) {
  const t = String(text || '');
  const hits = [];
  FH_COPY.forEach(({ re, why }) => {
    const m = t.match(re);
    if (m && !hits.some(h => h.phrase.toLowerCase() === m[0].toLowerCase())) {
      hits.push({ phrase: m[0], why });
    }
  });
  return hits;
}

/* Figures invented in a follow-up are worse than in an article — an article is read,
   a follow-up is relied on. Same scan the article drafter uses. */
function figureScan(text) {
  return String(text || '').match(/\$[\d,]+(\.\d+)?|\b\d+(\.\d+)?\s?%/g) || [];
}

/* ⚠ In memory on purpose. This exists to stop a loop or a stuck button burning
   the API budget, not to stop a determined attacker, and it resets on restart.
   A per-agent KV counter would survive restarts and cost a round trip per call. */
const AI_CALLS = new Map();
const AI_DAILY_CAP = 120;
function aiRateOk(agentId) {
  const day = new Date().toISOString().slice(0, 10);
  const key = day + ':' + agentId;
  const n = (AI_CALLS.get(key) || 0) + 1;
  AI_CALLS.set(key, n);
  if (AI_CALLS.size > 500) {
    for (const k of AI_CALLS.keys()) if (!k.startsWith(day)) AI_CALLS.delete(k);
  }
  return n <= AI_DAILY_CAP;
}

/* ⚠ Ownership is decided here, on the real session, never from the request body.
   Same rule as segmentLeads(): the client-side picker is convenience. And note it
   reads sess.agentId — under View as, the broker is still the broker, which is the
   correct answer for a route that reaches personal data. */
async function loadOwnLead(sess, leadId) {
  const id = String(leadId || '').slice(0, 80);
  if (!id) return null;
  const lead = await getSetting('lead:' + id);
  if (!lead) return null;
  if (!isStaff(sess) && lead.assignedAgentId !== sess.agentId) {
    console.warn(`[ai] agent ${sess.agentId} blocked drafting for lead owned by ${lead.assignedAgentId || '(nobody)'}`);
    return null;
  }
  return lead;
}

const AI_VOICE = [
  `You write for ${BROKERAGE_NAME}, a brokerage on the Alabama Gulf Coast.`,
  '',
  'Voice: direct, specific, unhurried. Short sentences. Write like a person who',
  'knows the area, not like marketing. No "nestled", no "dream home", no "stunning",',
  'no "must see", no exclamation marks. American English.',
  '',
  'HARD RULES — these are licence conditions, not style preferences:',
  '1. Never describe an AREA or WHO LIVES THERE. No schools, no safety, no crime, no',
  '   churches, no "family friendly", no "quiet neighborhood", no demographics of any',
  '   kind. Describe the PROPERTY and the FACTS you were given. This is fair housing',
  '   and it does not require intent to be a violation.',
  '2. Never invent a number. No prices, sizes, fees, rates, days on market or',
  '   percentages unless the figure was given to you above. If you need one you do',
  '   not have, leave it out or say it depends.',
  '3. Never give legal, tax, lending or insurance advice, and never opine on what a',
  '   property is worth or what someone should offer. Say who to ask.',
  '4. Never state who pays commission or that representation is free.',
].join('\n');

/* ---------- 1. Draft a follow-up for one lead ---------- */
app.post('/api/ai/followup', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!ANTHROPIC_API_KEY) return res.status(503).json({ error: 'AI is not configured. Set ANTHROPIC_API_KEY.' });
  if (!aiRateOk(sess.agentId)) return res.status(429).json({ error: 'That is a lot of drafts today. Try again tomorrow.' });

  const b = req.body || {};
  const lead = await loadOwnLead(sess, b.leadId);
  if (!lead) return res.status(404).json({ error: 'Not your lead, or no longer there.' });

  const channel = b.channel === 'text' ? 'text' : 'email';
  const note = String(b.note || '').trim().slice(0, 400);

  /* ⚠ Deliberately NOT sending email or phone to the API. Nothing in the drafting
     job needs contact details, and the less that leaves the building the better. */
  const days = lead.createdAt
    ? Math.round((Date.now() - new Date(lead.createdAt).getTime()) / 86400000) : null;
  const viewed = Array.isArray(lead.viewedListings)
    ? lead.viewedListings.slice(0, 6).map(v => v.label || v.address || v).join('; ') : '';
  const crit = lead.criteria || lead.searchCriteria || null;

  const facts = [
    'First name: ' + String(lead.name || '').split(' ')[0],
    'Stage: ' + (lead.stage || 'New'),
    'Lane: ' + (lead.lane || 'steady'),
    lead.score ? 'Engagement score: ' + lead.score : '',
    days !== null ? 'On the books: ' + days + ' days' : '',
    lead.source ? 'Came from: ' + lead.source : '',
    lead.listingLabel ? 'Enquired about: ' + lead.listingLabel : '',
    lead.fromArticle ? 'Read the article: ' + lead.fromArticle : '',
    viewed ? 'Listings they have looked at: ' + viewed : '',
    crit ? 'What they are looking for: ' + JSON.stringify(crit).slice(0, 400) : '',
    lead.message ? 'What they originally said: ' + String(lead.message).slice(0, 400) : '',
    note ? 'The agent adds: ' + note : '',
  ].filter(Boolean).join('\n');

  const shape = channel === 'text'
    ? 'Write a TEXT MESSAGE. Under 320 characters. No signature block, no subject.'
    : 'Write an EMAIL BODY only — no subject line, no signature block. Three to five sentences.';

  const system = AI_VOICE + '\n\n' + [
    'You are drafting a follow-up from ' + (sess.name || 'the agent') + ' to one specific',
    'person who is already in this agent\'s database. It must read as though the agent',
    'wrote it after looking at the record — reference something real from the facts',
    'below. A message that could have been sent to anybody is a failure.',
    '',
    shape,
    'Return ONLY the message text. No preamble, no quotes around it, no explanation.',
  ].join('\n');

  try {
    const draft = (await callClaude(system, [{ role: 'user', content: facts }], 600)).trim();
    const fh = fhScan(draft);
    const figures = figureScan(draft);
    if (fh.length) console.warn(`[ai/followup] fair-housing flag for ${sess.agentId}: ${fh.map(h => h.phrase).join(', ')}`);
    console.log(`[ai/followup] ${channel} draft for lead ${lead.id} by ${sess.name || sess.agentId}`);
    res.json({ ok: true, draft, channel, fairHousing: fh, figuresFound: figures,
      lead: { id: lead.id, name: lead.name, email: lead.email || '', phone: lead.phone || '' } });
  } catch (e) {
    console.error('[ai/followup]', e.message);
    res.status(500).json({ error: 'Could not draft that right now.' });
  }
});

/* ---------- 2. Write a listing description from the feed ---------- */
app.post('/api/ai/listing-copy', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!ANTHROPIC_API_KEY) return res.status(503).json({ error: 'AI is not configured. Set ANTHROPIC_API_KEY.' });
  if (!aiRateOk(sess.agentId)) return res.status(429).json({ error: 'That is a lot of drafts today. Try again tomorrow.' });

  const key = String((req.body || {}).mlsKey || '').trim().slice(0, 60);
  const kind = ['flyer', 'social', 'listing'].includes((req.body || {}).kind) ? req.body.kind : 'listing';
  if (!key) return res.status(400).json({ error: 'Which listing? Paste the MLS number.' });

  let r;
  try {
    r = await mlsFindByKey(key);
  } catch (e) {
    console.error('[ai/listing-copy] feed:', e.message);
    return res.status(502).json({ error: 'Could not reach the MLS feed.' });
  }
  if (!r) return res.status(404).json({ error: 'No listing with that number in the feed.' });

  const facts = [
    'Address: ' + (r.UnparsedAddress || ''),
    'City: ' + (r.City || ''),
    r.ListPrice ? 'List price: $' + Number(r.ListPrice).toLocaleString() : '',
    r.BedroomsTotal ? 'Bedrooms: ' + r.BedroomsTotal : '',
    r.BathroomsTotalInteger ? 'Bathrooms: ' + r.BathroomsTotalInteger : '',
    r.LivingArea ? 'Living area: ' + r.LivingArea + ' sq ft' : '',
    r.YearBuilt ? 'Year built: ' + r.YearBuilt : '',
    r.LotSizeAcres ? 'Lot: ' + r.LotSizeAcres + ' acres' : '',
    r.PropertySubType ? 'Type: ' + r.PropertySubType : '',
    r.SubdivisionName ? 'Subdivision: ' + r.SubdivisionName : '',
    r.PublicRemarks ? 'Existing remarks from the listing agent: ' + String(r.PublicRemarks).slice(0, 1500) : '',
  ].filter(Boolean).join('\n');

  const shape = {
    listing: 'Write PUBLIC REMARKS for the MLS. 120 to 180 words, one paragraph.',
    flyer:   'Write flyer copy. Two short paragraphs, 60 to 90 words total.',
    social:  'Write a social post. Under 60 words. No hashtag spam — at most two.',
  }[kind];

  const system = AI_VOICE + '\n\n' + shape + '\n'
    + 'Use only the facts below. If a fact is missing, leave it out rather than guessing.\n'
    + 'Return ONLY the copy. No preamble, no heading.';

  try {
    const draft = (await callClaude(system, [{ role: 'user', content: facts }], 700)).trim();
    const fh = fhScan(draft);
    if (fh.length) console.warn(`[ai/listing-copy] fair-housing flag for ${sess.agentId}: ${fh.map(h => h.phrase).join(', ')}`);
    /* ⚠ Same IDX condition as everywhere else — if this is another brokerage's
       listing, the credit travels with the copy. */
    const credit = listingCredit(r);
    console.log(`[ai/listing-copy] ${kind} for ${key} by ${sess.name || sess.agentId}`);
    res.json({ ok: true, draft, kind, credit, fairHousing: fh,
      listing: { address: r.UnparsedAddress || '', price: r.ListPrice || null, key: r.ListingKey || key } });
  } catch (e) {
    console.error('[ai/listing-copy]', e.message);
    res.status(500).json({ error: 'Could not write that right now.' });
  }
});

/* ---------- 3. Ask a question about your own book ---------- */
app.post('/api/ai/ask', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (!ANTHROPIC_API_KEY) return res.status(503).json({ error: 'AI is not configured. Set ANTHROPIC_API_KEY.' });
  if (!aiRateOk(sess.agentId)) return res.status(429).json({ error: 'That is a lot of questions today. Try again tomorrow.' });

  const q = String((req.body || {}).question || '').trim().slice(0, 500);
  if (!q) return res.status(400).json({ error: 'Ask something.' });

  let all = [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
    all = (data || []).map(x => x.value).filter(Boolean);
  } catch (e) { return res.status(500).json({ error: 'Could not read leads.' }); }

  /* ⚠ The scoping rule, applied server-side and not negotiable from the client.
     An agent asking "who has gone quiet" gets their own book and nobody else's. */
  const staff = isStaff(sess);
  const mine = all.filter(l => staff || l.assignedAgentId === sess.agentId);

  /* ⚠ No email addresses, no phone numbers, no message bodies leave the building.
     Everything the question needs is structural. Name is included because the answer
     is useless without it; contact details are not, so they stay here. */
  const now = Date.now();
  const rows = mine.slice(0, 250).map(l => ({
    name: l.name || '(no name)',
    stage: l.stage || 'New',
    lane: l.lane || 'steady',
    score: l.score || 0,
    type: l.type || '',
    source: l.source || '',
    city: (l.criteria && (l.criteria.city || (l.criteria.cities || [])[0])) || '',
    daysOnBooks: l.createdAt ? Math.round((now - new Date(l.createdAt).getTime()) / 86400000) : null,
    daysSinceTouch: l.lastTouchAt ? Math.round((now - new Date(l.lastTouchAt).getTime()) / 86400000) : null,
    unsubscribed: !!l.unsubscribed,
  }));

  const system = [
    'You answer questions about a real estate agent\'s own lead list. You are given',
    'the whole list as JSON. Answer only from it.',
    '',
    'Be concrete. Name people. Give counts. If the answer is a list, keep it short and',
    'ordered by whatever the question implies matters.',
    'If the data does not contain the answer, say so plainly rather than estimating.',
    'Never invent a lead, a number, or a date.',
    '',
    'You are looking at structure, not contact details — you do not have their email',
    'or phone, and you should not pretend to.',
    '',
    'Do not characterise areas, schools, safety or who lives somewhere, even if asked.',
    'Do not advise on price, contracts, tax or law.',
    'Plain prose. No headings. Under 200 words unless a list genuinely needs more.',
  ].join('\n');

  const payload = `Question: ${q}\n\nThe list (${rows.length} of ${mine.length} shown):\n`
    + JSON.stringify(rows);

  try {
    const answer = (await callClaude(system, [{ role: 'user', content: payload }], 900)).trim();
    console.log(`[ai/ask] "${q.slice(0, 60)}" over ${rows.length} leads for ${sess.name || sess.agentId}`);
    res.json({ ok: true, answer, considered: rows.length, total: mine.length,
      truncated: mine.length > rows.length });
  } catch (e) {
    console.error('[ai/ask]', e.message);
    res.status(500).json({ error: 'Could not answer that right now.' });
  }
});


// ---------- Broker first-time setup security ----------
// Prevents anyone from self-provisioning a broker account if the agent
// list ever appears empty (e.g. during a database hiccup). Only someone
// who knows this secret key can complete broker setup.
app.get('/api/broker-setup-check', (req, res) => {
  const key = req.query.key || '';
  const expected = process.env.BROKER_SETUP_KEY;
  res.json({ allowed: !!expected && key === expected });
});

// Temporary: reports this server's outbound IP address(es), needed for
// the Bridge/MLS data feed agreement's "IP addresses" question. Safe to
// remove later, but harmless to leave in.
app.get('/api/my-outbound-ip', async (req, res) => {
  try {
    const r = await fetch('https://api.ipify.org?format=json');
    const data = await r.json();
    res.json({ outboundIp: data.ip });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- MLS data (Bridge Data Output) ----------
/* ⚠ bridgeGet() AND the BRIDGE_TOKEN / BRIDGE_DATASET constants were removed in
   server 181. They queried exactly one dataset with one token, which is now wrong
   in a way that fails silently: anything wired to them would quietly return Gulf
   Coast results only, and nobody would notice until a client asked why a Fairhope
   listing never reached them. They are gone rather than deprecated so that a grep
   for "how do I query the MLS" cannot land on them.

   Use mlsQuery({ filter, top, skip, select, orderby }) for a set of listings, or
   mlsFindByKey(key) for one. Both fan out over every live feed. The source
   registry is near the top of this file, above its first call site, because
   `const` does not hoist. */

// Read-only probe. Pulls ONE listing and reports what the feed actually contains,
// so we can see the real field names before wiring anything to the public site.
app.get('/api/mls-test', async (req, res) => {
  try {
    /* ?source=baldwin to inspect the second feed. Defaults to the primary one, so
       the bare URL answers what it always did. Comparing the two field lists is
       the quickest way to see what Baldwin carries that Gulf Coast does not. */
    const wanted = String(req.query.source || 'gulf');
    const src = mlsSourceById(wanted);
    if (!src) {
      return res.status(503).json({ ok: false,
        error: `No live feed called '${wanted}'.`,
        live: mlsSources().map(s => s.id) });
    }
    /* ⚠ A public diagnostic that returned one arbitrary row — which could be an
       expired or withdrawn listing. Sampling from the permitted statuses keeps the
       field list useful without publishing a record we may not publish. */
    const data = await mlsFetchOne(src, { $top: 1, $filter: STATUS_CLAUSE });
    if (!data.ok) {
      return res.status(502).json({ ok: false, source: src.id, dataset: src.dataset,
                                    status: data.status, error: data.detail });
    }
    const rows = data.rows || [];
    const one = rows[0] || {};
    const fields = Object.keys(one).sort();

    // the fields the website currently expects
    const needed = ['ListingKey','ListPrice','BedroomsTotal','BathroomsTotalInteger',
                    'LivingArea','UnparsedAddress','City','StandardStatus',
                    'PropertyType','ListingId','Media','PhotosCount','ModificationTimestamp'];
    const present = needed.filter(f => f in one);
    const missing = needed.filter(f => !(f in one));

    res.json({
      ok: true,
      source: src.id,
      dataset: src.dataset,
      returned: rows.length,
      totalFields: fields.length,
      sitePresent: present,
      siteMissing: missing,
      allFields: fields,
      sample: one,
    });
  } catch (e) {
    console.error('[mls-test] FAILED:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ⚠ WHAT THE FEED ACTUALLY SAID WHEN THE MAP ASKED.
   The map has now failed twice with "Could not load homes for this area", and
   both fixes were aimed at a cause inferred from here rather than observed on
   the live feed. This asks Baldwin the three questions that matter and prints
   the answers in plain words: can it be filtered by coordinates, does it answer
   without that filter, and do its listings carry coordinates at all.
   Plain text, no sign-in, no listing data — statuses and counts only, the same
   footing as /version. Open bamacoast.com/mapcheck. */
app.get('/mapcheck', async (req, res) => {
  res.set('Cache-Control', 'no-store, must-revalidate');
  const out = [];
  const say = (...a) => out.push(a.join(' '));
  try {
    if (!mlsConfigured()) { say('no MLS feed is configured'); return res.type('text/plain').send(out.join('\n')); }

    /* A small box over Orange Beach — the same clause the map sends. */
    const box = { w: -87.62, s: 30.24, e: -87.48, n: 30.34 };
    const status = ACTIVE_ONLY;
    const withBox = `${status} and ${bboxClause(box)}`;

    say('MAP CHECK  ' + new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }) + ' central');
    say('');
    say('1. asking the feed to filter by coordinates');
    say('   ' + bboxClause(box));
    let anyBoxOk = false;
    for (const src of mlsSources()) {
      const r = await mlsFetchOne(src, { $top: 5, $select: 'ListingKey', $filter: withBox });
      if (r.ok) anyBoxOk = true;
      say('   ' + String(src.id).padEnd(10)
        + (r.ok ? 'OK   ' + r.rows.length + ' row(s)'
                : 'FAILED ' + r.status + '  ' + String(r.detail || '').replace(/\s+/g, ' ').slice(0, 160)));
    }

    say('');
    say('2. the same search without the coordinate filter');
    let rows = [];
    for (const src of mlsSources()) {
      const r = await mlsFetchOne(src, { $top: 50, $filter: status });
      say('   ' + String(src.id).padEnd(10)
        + (r.ok ? 'OK   ' + r.rows.length + ' row(s)'
                : 'FAILED ' + r.status + '  ' + String(r.detail || '').replace(/\s+/g, ' ').slice(0, 160)));
      if (r.ok) rows = rows.concat(r.rows);
    }

    say('');
    say('3. do the listings carry coordinates');
    const withCoords = rows.filter(coordsOf);
    say('   ' + withCoords.length + ' of ' + rows.length + ' listings have a position on them');
    if (rows.length && !withCoords.length) {
      const one = rows[0] || {};
      const near = Object.keys(one).filter(k => /lat|lon|lng|coord|geo/i.test(k));
      say('   fields on a listing that look like coordinates: '
        + (near.length ? near.join(', ') : 'none at all'));
    }

    say('');
    say('VERDICT');
    if (!rows.length) say('   the feed is not answering at all right now — this is not a map problem');
    else if (anyBoxOk && withCoords.length) say('   coordinates work. A drawn shape should find homes.');
    else if (!anyBoxOk && withCoords.length) say('   the feed refuses coordinate FILTERS but the listings do carry positions, so the map falls back and works');
    else if (anyBoxOk && !withCoords.length) say('   the filter is accepted but no listing has a position, so a shape can never match. Ask BRMLS to include Latitude and Longitude.');
    else say('   no coordinate filtering and no positions on the listings. Searching by area cannot work until BRMLS adds them.');
  } catch (e) {
    say('mapcheck threw: ' + e.message);
  }
  res.type('text/plain').send(out.join('\n') + '\n');
});

/* ⚠ THE ONE-TAP ANSWER TO "DID MY UPLOAD LAND?"
   Plain text, no sign-in, never cached. It reports the server that is running
   AND the page file that server is actually serving — read off the file on the
   spot, not from a label kept somewhere else. Every wasted hour on this project
   has come down to not knowing these two facts. Open bamacoast.com/version. */
app.get('/version', (req, res) => {
  res.set('Cache-Control', 'no-store, must-revalidate');
  let page;
  try {
    const html = loadAppShell();
    const m = /window\.BUILD\s*=\s*'([^']+)'/.exec(html || '');
    page = m ? m[1] : 'NO BUILD STAMP FOUND in public/index.html';
  } catch (e) { page = 'COULD NOT READ public/index.html — ' + e.message; }
  const up = Math.max(0, Math.round((Date.now() - BOOTED_AT.getTime()) / 60000));
  res.type('text/plain').send(
    'server   ' + SERVER_VERSION + '\n' +
    'page     ' + page + '\n' +
    'started  ' + BOOTED_AT.toLocaleString('en-US', { timeZone: 'America/Chicago' })
                + ' central (' + up + ' minutes ago)\n'
  );
});

app.get('/api/health', async (req, res) => {
  /* ⚠ Never cached. This route exists to answer "what is actually running", and a
     cached answer to that question is worse than no answer — it sent us chasing a
     deploy that had already worked. */
  res.set('Cache-Control', 'no-store, must-revalidate');
  res.json({
    ok: true,
    serverVersion: SERVER_VERSION,
    photoHosts: [...photoHostsSeen],
    /* ⚠ Read this when the site has been quiet for a while. `lastAt` more than
       a few hours old, or `lastOk` false, means the heartbeat is not keeping the
       Supabase project awake and it is on course to pause. */
    heartbeat: {
      everyHours: heartbeat.everyHours,
      startedAt: heartbeat.startedAt,
      lastAt: heartbeat.lastAt,
      lastOk: heartbeat.lastOk,
      lastError: heartbeat.lastError,
      beats: heartbeat.beats,
      failures: heartbeat.failures,
      consecutiveFailures: heartbeat.consecutiveFailures,
      alerts: heartbeat.alerts,
      alertedAt: heartbeat.alertedAt,
      alertAfter: HEARTBEAT_ALERT_AFTER,
      canAlert: !!mailer,
      hoursSinceLastBeat: heartbeat.lastAt
        ? Math.round((Date.now() - new Date(heartbeat.lastAt)) / 36000) / 100 : null,
    },
    /* ⚠ A sweep that has stopped looks exactly like a market with no new
       listings, which is how this went unnoticed in the first place. lastAt is the
       number to watch: if it is older than everyMinutes, alerts are not going out. */
    listingAlerts: {
      everyMinutes: searchSweepState.everyMinutes,
      startedAt: searchSweepState.startedAt,
      lastAt: searchSweepState.lastAt,
      lastOk: searchSweepState.lastOk,
      lastError: searchSweepState.lastError,
      runs: searchSweepState.runs,
      sentTotal: searchSweepState.sent,
      savedSearches: searchSweepState.checked,
      minutesSinceLastRun: searchSweepState.lastAt
        ? Math.round((Date.now() - Date.parse(searchSweepState.lastAt)) / 6000) / 10 : null,
      canSend: !!mailer,
    },
    /* ⚠ fallbacks above zero means uploads are going into the database again
       because the bucket could not be reached. That is the thing to notice here. */
    files: {
      bucket: fileStore.bucket, ready: fileStore.ready, error: fileStore.error,
      puts: fileStore.puts, gets: fileStore.gets, deletes: fileStore.deletes,
      fallbacks: fileStore.fallbacks, lastFallbackAt: fileStore.lastFallbackAt,
    },
    routes: ['market-stats','mls-fields','search','listings'],
    brokerage: BROKERAGE_NAME,
    database: !!supabase,
    mlsDataset: process.env.BRIDGE_DATASET || 'gcmls2',
    mlsConfigured: mlsConfigured(),
    /* Which feeds are actually live, so "is Baldwin connected?" is answerable
       without logging in. Dataset codes and labels only — never the tokens. */
    mlsSources: mlsSources().map(s => ({ id: s.id, label: s.label, dataset: s.dataset })),
    mlsBaldwinConnected: !!mlsSourceById('baldwin'),
    coveredCounties: COVERED_COUNTIES,
    /* The front end reads this to build the IDX credit line, so the notice on
       the page always names the feed actually serving the listings. */
    mlsAttribution: mlsAttribution(),
    mlsCopyright: mlsCopyright(),
    mlsIdxDisclaimer: mlsIdxDisclaimer(),
    emailConfigured: !!mailer,
    marketingDomainReady: MARKETING_READY,
    aiConfigured: !!ANTHROPIC_API_KEY,
    /* ⚠ The RAW stored value, plus what it resolves to. When robots.txt disagreed
       with the switch there was no way to tell whether the write had failed, the
       read was wrong, or a cache was stale. Now you can see the value itself. */
    siteMode: await getSetting('settings:siteMode'),
    sitePrivate: await siteIsPrivate(),
  });
});

// ---------- Social preview cards for shared listing links ----------
// Sample data, kept only for /api/mock-listings so a demo or a smoke test works
// without the MLS configured. Social cards and the site itself read the live feed.
const MOCK_LISTINGS = [
  {ListingKey:"AL10234561", StandardStatus:"Active", ListPrice:459900, City:"Gulf Shores", UnparsedAddress:"412 Sandpiper Ln", BedroomsTotal:3, BathroomsTotalInteger:2, LivingArea:1820},
  {ListingKey:"AL10234498", StandardStatus:"Active", ListPrice:875000, City:"Orange Beach", UnparsedAddress:"29 Perdido Cove Dr", BedroomsTotal:4, BathroomsTotalInteger:3, LivingArea:2650},
  {ListingKey:"AL10234511", StandardStatus:"Pending", ListPrice:329000, City:"Foley", UnparsedAddress:"108 Magnolia Grove Ct", BedroomsTotal:3, BathroomsTotalInteger:2, LivingArea:1540},
  {ListingKey:"AL10234477", StandardStatus:"Active", ListPrice:612500, City:"Fairhope", UnparsedAddress:"75 Bayview Terrace", BedroomsTotal:4, BathroomsTotalInteger:3, LivingArea:2380},
  {ListingKey:"AL10234550", StandardStatus:"Active", ListPrice:245000, City:"Daphne", UnparsedAddress:"1601 Chateau Dr", BedroomsTotal:2, BathroomsTotalInteger:2, LivingArea:1180},
  {ListingKey:"AL10234502", StandardStatus:"Active", ListPrice:1295000, City:"Orange Beach", UnparsedAddress:"27500 Perdido Beach Blvd #1104", BedroomsTotal:3, BathroomsTotalInteger:3, LivingArea:1980},
  {ListingKey:"AL10234533", StandardStatus:"Active", ListPrice:389000, City:"Robertsdale", UnparsedAddress:"22 County Road 64", BedroomsTotal:3, BathroomsTotalInteger:2, LivingArea:1710},
  {ListingKey:"AL10234519", StandardStatus:"Pending", ListPrice:525000, City:"Gulf Shores", UnparsedAddress:"88 Waterway Village Blvd", BedroomsTotal:3, BathroomsTotalInteger:2, LivingArea:1960},
  {ListingKey:"AL10234544", StandardStatus:"Active", ListPrice:719000, City:"Fairhope", UnparsedAddress:"14 Volanta Ave", BedroomsTotal:4, BathroomsTotalInteger:3, LivingArea:2510},
];

const CRAWLER_UA_PATTERN = /facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|WhatsApp|Discordbot|TelegramBot|Pinterest|redditbot|Googlebot/i;

app.get('/', async (req, res, next) => {
  const ua = req.headers['user-agent'] || '';
  const listingKey = req.query.listing;
  if (!listingKey || !CRAWLER_UA_PATTERN.test(ua)) return next(); // normal visitors -> fall through to the SPA

  // This read MOCK_LISTINGS, so sharing a real listing produced no card at all
  // and the nine fake ones showed invented prices. It uses the live feed now.
  let listing = null;
  try {
    if (mlsConfigured()) {
      listing = await mlsFindByKey(String(listingKey).slice(0, 128));
    }
  } catch (e) { console.warn('[social card] lookup failed:', e.message); }
  if (!listing) return next();

  const price = Number(listing.ListPrice) || 0;
  const bits = [
    listing.BedroomsTotal ? listing.BedroomsTotal + ' bd' : null,
    listing.BathroomsTotalInteger ? listing.BathroomsTotalInteger + ' ba' : null,
    listing.LivingArea ? Number(listing.LivingArea).toLocaleString() + ' sqft' : null,
  ].filter(Boolean).join(' \u00b7 ');

  // Social platforms render og:title large and bold and og:description in small
  // gray text, so the brokerage name leads the title — AREC 790-X-3-.16.
  const title = `${BROKERAGE_NAME} — ${listing.UnparsedAddress || ''}`
              + `${listing.City ? ', ' + listing.City : ''}`
              + `${price ? ' \u00b7 $' + price.toLocaleString() : ''}`;
  const desc = bits || 'View this listing at bamacoast.com';
  const pageUrl = `${req.protocol}://${req.get('host')}/?listing=${encodeURIComponent(listingKey)}`;
  const photos = Array.isArray(listing.Media)
    ? listing.Media.map(m => (typeof m === 'string' ? m : (m && (m.MediaURL || m.MediaUrl)))).filter(Boolean)
    : [];
  const imageUrl = photos[0] || `${req.protocol}://${req.get('host')}/assets/logo.png`;

  res.send(`<!DOCTYPE html><html><head>
<meta charset="UTF-8">
<title>${title}</title>
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:image" content="${imageUrl}">
<meta property="og:url" content="${pageUrl}">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary">
<meta http-equiv="refresh" content="0; url=${pageUrl}">
</head><body>Redirecting to ${title}...</body></html>`);
});

app.get('/api/mock-listings', (req, res) => {
  res.json({ value: MOCK_LISTINGS });
});

// ---------- agent profile pages ----------
// Clean URLs like /christinathies. These have to work when someone lands on
// them directly from a business card or a text — not only via a click.
/* ---------- license compliance ----------
   An agent's public page must never imply they can practice where they aren't
   licensed. This is the broker's exposure, so it is enforced server-side and
   the wording is generated from the license record rather than typed freely. */
const STATE_NAMES = { AL: 'Alabama', FL: 'Florida' };

// Words that imply practicing in a given state.
const STATE_TERMS = {
  FL: ['florida', ' fl ', 'perdido key', 'pensacola', 'escambia', 'santa rosa',
       'gulf breeze', 'navarre', 'innerarity', 'panhandle'],
  AL: ['alabama', ' al ', 'baldwin', 'mobile county', 'gulf shores', 'orange beach',
       'fairhope', 'daphne', 'foley', 'fort morgan', 'ono island'],
};

function licensedStatesOf(profile) {
  const list = Array.isArray(profile && profile.licensedStates) ? profile.licensedStates : [];
  return list.filter(x => STATE_NAMES[x]);
}

/* Returns the states a piece of text implies, that the agent isn't licensed in. */
function unlicensedClaims(text, licensed) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' ';
  const bad = [];
  Object.entries(STATE_TERMS).forEach(([code, terms]) => {
    if (licensed.includes(code)) return;
    const hit = terms.find(term => t.includes(term.trim().length <= 3 ? term : term.trim()));
    if (hit) bad.push({ state: code, name: STATE_NAMES[code], term: hit.trim() });
  });
  return bad;
}

/* The service-area sentence, built from the license record. */
function serviceAreaSentence(licensed) {
  const parts = [];
  if (licensed.includes('AL')) parts.push('Baldwin County, Alabama');
  if (!parts.length) return '';
  return parts.join(' and ');
}

/* AREC Rule 790-X-3-.16, Advertising Teams: a team name must include "team" or
   "group", and must not use terms suggesting it is a real estate company in its
   own right. The title field is free text, so an agent can otherwise publish
   "Coastal Properties LLC" and it goes straight to a public page. */
const COMPANY_TERMS = [
  'corporation', 'corp', 'incorporated', 'inc',
  'limited liability company', 'llc', 'l.l.c',
  'partnership', 'llp', 'lp',
  'company', 'co.', 'enterprise', 'enterprises', 'business',
  'realty', 'brokerage', 'real estate group inc',
];
const TEAM_WORDS = ['team', 'group'];

/* Returns a problem description, or null when the title is acceptable. */
function teamNameProblem(title) {
  const raw = String(title || '').trim();
  if (!raw) return null;
  const t = ' ' + raw.toLowerCase().replace(/[^a-z0-9. ]/g, ' ').replace(/\s+/g, ' ') + ' ';

  // The brokerage's own name is always fine — that is the required attribution.
  if (raw.toLowerCase().includes(BROKERAGE_NAME.toLowerCase())) return null;

  const hit = COMPANY_TERMS.find(term => t.includes(' ' + term + ' '));
  if (hit) {
    return `"${raw}" uses the word "${hit.trim()}", which suggests this is a separate real estate company. ` +
           `AREC does not permit team or title names that could lead the public to think a team is its own brokerage.`;
  }
  // If it reads like a named team, it has to say so.
  const looksLikeTeam = /\bthe\b/.test(t) || /\b(partners|associates|collective|realtors)\b/.test(t);
  if (looksLikeTeam && !TEAM_WORDS.some(w => t.includes(' ' + w + ' '))) {
    return `"${raw}" reads as a team name but does not include the word "team" or "group", which AREC requires.`;
  }
  return null;
}

function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/* Email a flyer as a real attachment. mailto: cannot attach a file, so the only
   honest way to "email this flyer" is to send it server-side. */
app.post('/api/marketing/email', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mailer) return res.status(503).json({ error: 'Email is not configured.' });

  const b = req.body || {};
  const { to, subject, message } = b;
  /* Gmail previews an .html attachment as raw source, so a report sent that way
     arrives looking like code. Sending the same markup as the email body means
     it renders on arrival; the attachment stays for filing. */
  const htmlBody = typeof b.html === 'string' ? b.html.slice(0, 900000) : '';
  const recipients = String(to || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
  if (!recipients.length) return res.status(400).json({ error: 'Who should it go to?' });
  if (recipients.length > 10) return res.status(400).json({ error: 'Ten recipients at most.' });

  /* Accepts either a single attachment or a list. Sending four documents used to
     mean four separate emails, which is a nuisance for whoever receives them. */
  const list = Array.isArray(b.attachments) && b.attachments.length
    ? b.attachments
    : (b.dataBase64 ? [{ filename: b.filename, dataBase64: b.dataBase64, mimeType: b.mimeType }] : []);
  // an email with nothing attached is perfectly valid — sending someone a link,
  // for instance — so only the message itself is actually required
  if (!list.length && !String(message || '').trim() && !htmlBody) {
    return res.status(400).json({ error: 'Nothing to send.' });
  }
  if (list.length > 12) return res.status(400).json({ error: 'Twelve attachments at most.' });

  let total = 0;
  const attachments = [];
  for (const a of list) {
    if (!a || !a.dataBase64) continue;
    total += Math.ceil(String(a.dataBase64).length * 3 / 4);
    attachments.push({
      filename: String(a.filename || 'document').replace(/[^A-Za-z0-9._-]/g, '') || 'document',
      content: String(a.dataBase64),
      content_type: a.mimeType || 'application/pdf',
    });
  }
  if (total > 18 * 1024 * 1024) {
    return res.status(413).json({ error: 'Those files are too large to email together.' });
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: recipients,
        reply_to: sess.email || undefined,
        subject: String(subject || '').slice(0, 200) || 'Documents from ' + BROKERAGE_NAME,
        text: (String(message || '').slice(0, 4000) || 'Attached.') +
              `\n\n— ${sess.name || ''}\n${BROKERAGE_NAME}\n${BROKERAGE_PHONE}\nbamacoast.com`,
        ...(htmlBody ? { html: htmlBody } : {}),
        ...(attachments.length ? { attachments } : {}),
      }),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.error('[marketing email] Resend error:', r.status, t.slice(0, 200));
      return res.status(502).json({ error: 'The mail service refused it.' });
    }
    console.log(`[marketing] ${sess.name} emailed ${attachments.length} file(s) to ${recipients.length} recipient(s)`);
    res.json({ ok: true, sent: recipients.length, files: attachments.length });
  } catch (e) {
    console.error('[marketing email] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/* A scan from a card or a rider lands on the agent's page carrying ?src= and an
   optional ?c= campaign tag. Recording it is what makes printed material
   measurable — otherwise there is no way to know which piece pulled. */
app.post('/api/marketing/scan', async (req, res) => {
  const b = req.body || {};
  const slug = String(b.slug || '').slice(0, 80).replace(/[^a-z0-9]/gi, '');
  const src  = String(b.src  || '').slice(0, 24).replace(/[^a-z0-9_-]/gi, '');
  const camp = String(b.campaign || '').slice(0, 40).replace(/[^a-z0-9_-]/gi, '');
  if (!slug || !src) return res.json({ ok: true, skipped: true });
  const day = new Date().toISOString().slice(0, 10);
  const key = 'marketingScans:' + slug;
  try {
    const rec = (await getSetting(key)) || { slug, total: 0, byDay: {}, bySrc: {}, byCampaign: {} };
    rec.total = (rec.total || 0) + 1;
    rec.byDay[day] = (rec.byDay[day] || 0) + 1;
    rec.bySrc[src] = (rec.bySrc[src] || 0) + 1;
    if (camp) rec.byCampaign[camp] = (rec.byCampaign[camp] || 0) + 1;
    rec.lastAt = new Date().toISOString();
    await setSetting(key, rec);
    console.log(`[marketing] scan ${slug} src=${src}${camp ? ' c=' + camp : ''}`);
  } catch (e) { console.warn('[marketing] scan record failed:', e.message); }
  res.json({ ok: true });
});

app.get('/api/marketing/scans/:slug', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const slug = String(req.params.slug || '').replace(/[^a-z0-9]/gi, '');
  // an agent sees their own numbers; staff see anyone's
  if (!isStaff(sess) && slugify(sess.name || '') !== slug) {
    return res.status(403).json({ error: 'Not permitted.' });
  }
  const rec = (await getSetting('marketingScans:' + slug)) || { slug, total: 0, byDay: {}, bySrc: {}, byCampaign: {} };
  res.json({ ok: true, scans: rec });
});

app.get('/api/agent/by-slug/:slug', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { data } = await supabase.from('agents')
      .select('id,name,email,phone,role,active').order('name');
    const match = (data || []).find(a => a.active !== false && slugify(a.name) === slugify(req.params.slug));
    if (!match) return res.status(404).json({ error: 'No agent by that name.' });
    /* ⚠ An agent whose profile is not live must 404 exactly like one who does not
       exist. Anything softer — a stub page, a redirect — confirms they are there. */
    if (!agentIsPublic(await agentPublicMap(), match.id))
      return res.status(404).json({ error: 'No agent by that name.' });
    const profile = await getSetting('agentPublic:' + match.id) || {};
    const publicPhone = profile.publicPhone || match.phone || '251-229-3216';
    const publicEmail = profile.publicEmail || match.email || '';
    res.json({ ok: true, agent: {
      id: match.id, name: match.name, email: publicEmail, phone: publicPhone,
      phoneIsBrokerage: !(profile.publicPhone || match.phone),
      role: match.role, slug: slugify(match.name),
      bio: profile.bio || '', photo: profile.photo || '', title: profile.title || '',
      specialties: profile.specialties || '', languages: profile.languages || '',
      logo: profile.logo || '', teamName: profile.teamName || '',
      brandColor: profile.brandColor || '', brandAccent: profile.brandAccent || '',
      tagline: profile.tagline || '',
      facebook: profile.facebook || '', instagram: profile.instagram || '',
      licensedStates: licensedStatesOf(profile),
      licenseNumbers: profile.licenseNumbers || {},
      serviceArea: serviceAreaSentence(licensedStatesOf(profile)),
    }});
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/agent/directory', async (req, res) => {
  if (!requireSupabase(res)) return;
  try {
    const { data } = await supabase.from('agents')
      .select('id,name,email,phone,role,active').order('name');
    const liveMap = await agentPublicMap();
    const rows = (data || []).filter(a => a.active !== false && agentIsPublic(liveMap, a.id));
    const out = [];
    for (const a of rows) {
      const p = await getSetting('agentPublic:' + a.id) || {};
      out.push({ id: a.id, name: a.name, email: p.publicEmail || a.email,
                 phone: p.publicPhone || a.phone || '251-229-3216', role: a.role,
                 slug: slugify(a.name), title: p.title || '', photo: p.photo || '',
                 licensedStates: licensedStatesOf(p),
                 bio: (p.bio || '').slice(0, 180) });
    }
    res.json({ ok: true, agents: out });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// An agent edits their own public profile; staff can edit anyone's.
app.post('/api/agent/:id/public-profile', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.agentId !== req.params.id && !isStaff(sess)) {
    return res.status(403).json({ error: 'You can only edit your own profile.' });
  }
  const b = req.body || {};
  const clean = v => String(v || '').slice(0, 4000);
  // photos arrive as a resized data URI — bigger allowance, still bounded
  const cleanPhoto = v => {
    const t = String(v || '');
    if (t.length > 900000) return '';
    if (t && !/^(https?:\/\/|data:image\/(jpeg|png|webp);base64,)/.test(t)) return '';
    return t;
  };

  // Only the broker or an admin sets which states an agent is licensed in —
  // an agent must not be able to grant themselves a license.
  const existing = await getSetting('agentPublic:' + req.params.id) || {};
  const licensed = isStaff(sess)
    ? (Array.isArray(b.licensedStates) ? b.licensedStates.filter(x => STATE_NAMES[x]) : licensedStatesOf(existing))
    : licensedStatesOf(existing);

  const teamIssue = teamNameProblem(b.title);
  if (teamIssue) {
    console.warn(`[license] blocked profile for ${req.params.id}: team name — ${teamIssue}`);
    return res.status(422).json({ error: teamIssue, field: 'title' });
  }

  const claims = unlicensedClaims(
    [clean(b.bio), clean(b.title), clean(b.specialties)].join(' '), licensed);
  if (claims.length) {
    const c = claims[0];
    console.warn(`[license] blocked profile for ${req.params.id}: mentions ${c.term} without a ${c.name} license`);
    return res.status(422).json({
      error: `This mentions "${c.term}" but there is no ${c.name} license on file for this agent. ` +
             `Remove the reference, or ask the broker to add the ${c.name} license first.`,
      state: c.state, term: c.term,
    });
  }

  /* The finished photo is flattened, so keeping it alone means any change starts
     from scratch. photoSource holds the untouched upload (bounded) and photoEdit
     the crop, filter and text settings, so the editor can reopen exactly where it
     was left. */
  const cleanSource = v => {
    const t = String(v || '');
    if (t.length > 700000) return existing.photoSource || '';
    if (t && !/^data:image\/(jpeg|png|webp);base64,/.test(t)) return '';
    return t;
  };
  let photoEdit = existing.photoEdit || null;
  if (b.photoEdit && typeof b.photoEdit === 'object') {
    const j = JSON.stringify(b.photoEdit);
    photoEdit = j.length < 20000 ? b.photoEdit : null;
  } else if (b.photoEdit === null) {
    photoEdit = null;
  }

  const profile = {
    title: clean(b.title), bio: clean(b.bio), photo: cleanPhoto(b.photo),
    photoSource: ('photoSource' in b) ? cleanSource(b.photoSource) : (existing.photoSource || ''),
    photoEdit,
    publicPhone: clean(b.publicPhone), publicEmail: clean(b.publicEmail),
    licensedStates: licensed,
    licenseNumbers: isStaff(sess) ? (b.licenseNumbers || existing.licenseNumbers || {})
                                  : (existing.licenseNumbers || {}),
    specialties: clean(b.specialties), languages: clean(b.languages),
    facebook: clean(b.facebook), instagram: clean(b.instagram),
    /* ⚠ PERSONAL BRANDING (server 176). Agents on a team have their own logo and colors
       and were re-uploading them into every flyer and newsletter. Saved once here, then
       reused wherever their name appears.
       ⚠ The logo goes through cleanPhoto, the same validator the headshot uses, so it is
       a data URL of a known image type and nothing else. A raw URL from anywhere would
       let somebody point the brokerage's pages at a host we do not control.
       ⚠ teamName is separate from the brokerage name. An agent may run "The Smith Group"
       inside Avani & Co, and both have to appear — the brokerage name is a licensing
       requirement, not a design choice. */
    logo: cleanPhoto(b.logo),
    teamName: clean(b.teamName).slice(0, 80),
    brandColor: /^#[0-9a-f]{6}$/i.test(String(b.brandColor || '').trim())
      ? String(b.brandColor).trim() : (existing.brandColor || ''),
    /* ⚠ Two colors. One cannot be both a heading and a button — a pale gold heading
       reads fine and a pale gold button disappears. */
    brandAccent: /^#[0-9a-f]{6}$/i.test(String(b.brandAccent || '').trim())
      ? String(b.brandAccent).trim() : (existing.brandAccent || ''),
    tagline: clean(b.tagline).slice(0, 120),
    updatedAt: new Date().toISOString(),
  };
  const ok = await setSetting('agentPublic:' + req.params.id, profile);
  if (!ok) return res.status(500).json({ error: 'Could not save.' });
  res.json({ ok: true, profile });
});

/* ---------- crawler-rendered agent pages ----------
   The site is a single-page app, so a crawler asking for /christinathies used to
   get the generic shell: same title, same description, nothing about the agent.
   Google had nothing to index and a shared link previewed as a bare URL — which
   matters now that printed material drives scans to these pages.

   Served only to crawlers; real visitors still get the app. The wording comes
   from the license record for the same reason the page itself does: a profile
   must never imply practice in a state the agent isn't licensed in.           */
function esc(t){
  return String(t || '').replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function agentSeoHtml(a, origin){
  const url = `${origin}/${a.slug}`;
  const role = a.role === 'broker' ? 'Qualifying Broker' : (a.title || 'REALTOR\u00AE');
  const area = a.serviceArea ? ` serving ${a.serviceArea}` : '';
  const title = `${a.name} — ${role} | ${BROKERAGE_NAME}`;
  const desc = (a.bio && a.bio.trim())
    ? a.bio.trim().replace(/\s+/g, ' ').slice(0, 300)
    : `${a.name}, ${role} with ${BROKERAGE_NAME}${area}. Call ${a.phone} or search every active listing at bamacoast.com.`;
  const img = a.photo && /^https?:/.test(a.photo) ? a.photo : `${origin}/assets/logo.png`;

  const areaServed = [];
  if ((a.licensedStates || []).includes('AL'))
    areaServed.push('Gulf Shores, AL', 'Orange Beach, AL', 'Fairhope, AL', 'Daphne, AL',
                    'Foley, AL', 'Baldwin County, AL');
  if ((a.licensedStates || []).includes('FL'))
    areaServed.push('Baldwin County, AL');

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateAgent',
    name: a.name,
    jobTitle: role,
    url,
    telephone: a.phone,
    image: img,
    worksFor: {
      '@type': 'RealEstateAgent',
      name: BROKERAGE_NAME,
      url: origin,
      telephone: BROKERAGE_PHONE,
    },
    areaServed: areaServed.map(x => ({ '@type': 'Place', name: x })),
  };
  if (a.email) ld.email = a.email;

  return `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="profile">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head><body>
<h1>${esc(BROKERAGE_NAME)}</h1>
<h2>${esc(a.name)} — ${esc(role)}</h2>
${a.serviceArea ? `<p>Serving ${esc(a.serviceArea)}.</p>` : ''}
<p>${esc(desc)}</p>
<p><a href="${esc(url)}">${esc(url)}</a> \u00b7 ${esc(a.phone)}</p>
</body></html>`;
}

async function loadAgentForSeo(slug){
  if (!supabase) return null;
  const { data } = await supabase.from('agents')
    .select('id,name,email,phone,role,active').order('name');
  const match = (data || []).find(a => a.active !== false && slugify(a.name) === slugify(slug));
  if (!match) return null;
  if (!agentIsPublic(await agentPublicMap(), match.id)) return null;   // not live yet
  const p = (await getSetting('agentPublic:' + match.id)) || {};
  const licensed = licensedStatesOf(p);
  return {
    name: match.name, role: match.role, slug: slugify(match.name),
    phone: p.publicPhone || match.phone || BROKERAGE_PHONE,
    email: p.publicEmail || '',
    title: p.title || '', bio: p.bio || '', photo: p.photo || '',
    licensedStates: licensed,
    serviceArea: serviceAreaSentence(licensed),
  };
}


/* ==================== AREA PAGES (server 111) ====================
   The free-traffic gap. Indexable page types were: homepage, agent bios, /insights,
   and articles. Nothing on this site answered "homes for sale in Gulf Shores" — the
   highest-intent unpaid search in this market — so that traffic went to Zillow.

   ⚠ SCALED CONTENT. Google's spam policy targets pages generated at volume to rank.
   The defence here is not word count, it is that every page is anchored to LIVE
   inventory from the feed: real active counts, a real price range, real property
   types, updated hourly. A page that tells you there are 47 condos in Orange Beach
   between $310k and $1.2m right now is not thin content, and no competitor's
   template can say it. Twelve towns, hand-written intros, no generation loop.

   ⚠ FAIR HOUSING. Area pages are exactly where steering language appears — "great
   for families", "safe", "good schools". Every intro below is about GEOGRAPHY and
   HOUSING STOCK only, and each one is run through fhScan() at boot so a careless
   edit later gets caught rather than published. */

const AREAS = [
  { slug:'gulf-shores', name:'Gulf Shores', city:'Gulf Shores',
    blurb:'Gulf-front high-rises along West Beach and East Beach, canal and lagoon homes '
        + 'on the north side, and detached houses inland toward the Foley line. Most of '
        + 'the condo stock sits on Beach Boulevard and West Beach Boulevard.' },
  { slug:'orange-beach', name:'Orange Beach', city:'Orange Beach',
    blurb:'Almost entirely condominium, concentrated on Perdido Beach Boulevard, with '
        + 'the deep-water and Ono Island market handling most of the single-family '
        + 'inventory. Marina and boat-slip properties trade here more than anywhere else '
        + 'on this coast.' },
  { slug:'fort-morgan', name:'Fort Morgan', city:'Fort Morgan',
    blurb:'The peninsula west of Gulf Shores — low-density, largely stilted beach '
        + 'houses on the Gulf and Mobile Bay sides, with far fewer mid-rise buildings '
        + 'than the towns to the east. Rental-history properties are common.' },
  { slug:'fairhope', name:'Fairhope', city:'Fairhope',
    blurb:'Eastern Shore of Mobile Bay. A walkable older core with early-twentieth-century '
        + 'housing stock, bluff properties overlooking the bay, and newer subdivisions '
        + 'spreading east toward County Road 13 and Highway 181.' },
  { slug:'daphne', name:'Daphne', city:'Daphne',
    blurb:'North of Fairhope on the Eastern Shore, and the closest Baldwin County town '
        + 'to the Mobile causeway. Mostly subdivision single-family, with bay-adjacent '
        + 'properties along Main Street and Highway 98.' },
  { slug:'foley', name:'Foley', city:'Foley',
    blurb:'Inland from the beaches and the largest concentration of new construction in '
        + 'south Baldwin County. Predominantly detached single-family on full lots, with '
        + 'acreage available on the outskirts toward Elberta and Magnolia Springs.' },
  { slug:'spanish-fort', name:'Spanish Fort', city:'Spanish Fort',
    blurb:'At the top of the Eastern Shore where I-10 crosses the delta. Newer '
        + 'subdivision housing, some bay and delta frontage, and the shortest commute in '
        + 'Baldwin County to downtown Mobile.' },
  { slug:'elberta', name:'Elberta', city:'Elberta',
    blurb:'Rural south Baldwin between Foley and the Florida line. Acreage, barndominiums '
        + 'and detached homes on large lots, with far fewer subdivisions than the coast.' },
  { slug:'robertsdale', name:'Robertsdale', city:'Robertsdale',
    blurb:'Central Baldwin County agricultural land and small-lot single-family, with '
        + 'more acreage per dollar than anywhere south of it.' },
  { slug:'magnolia-springs', name:'Magnolia Springs', city:'Magnolia Springs',
    blurb:'A small river town on the Magnolia River, known for waterfront homes with '
        + 'private docks and the live-oak canopy along Oak Street.' },
  { slug:'bon-secour', name:'Bon Secour', city:'Bon Secour',
    blurb:'Working waterfront on the Bon Secour River between Gulf Shores and Foley. '
        + 'River-frontage properties and small acreage, with commercial seafood still '
        + 'operating on the water.' },
];

/* ⚠ Boot-time check on our own copy. If somebody edits a blurb later and reaches
   for the language that gets brokerages sued, the log says so on the next restart. */
AREAS.forEach(a => {
  const hits = fhScan(a.blurb + ' ' + a.name);
  if (hits.length) {
    console.error(`[areas] ⚠ FAIR HOUSING in "${a.name}" copy: `
      + hits.map(h => `"${h.phrase}" (${h.why})`).join(', '));
  }
});

/* The feed is the expensive part and this data barely moves, so one call per town
   per hour. Without this a crawler walking twelve pages hammers Bridge. */
const AREA_CACHE = new Map();
const AREA_TTL = 3600000;

async function areaStats(city) {
  const hit = AREA_CACHE.get(city);
  if (hit && Date.now() - hit.at < AREA_TTL) return hit.data;
  const esc = String(city).replace(/'/g, "''");
  const out = { count: 0, min: null, max: null, beds: {}, types: {}, sample: [] };
  try {
    const d = await mlsQuery({
      filter: `${ACTIVE_ONLY} and contains(City,'${esc}')`,
      select: 'ListingKey,ListingId,UnparsedAddress,City,ListPrice,BedroomsTotal,'
            + 'BathroomsTotalInteger,LivingArea,PropertySubType,ListOfficeName',
      top: 200, orderby: 'ListPrice desc', count: false,
    });
    const rows = (d.value || []).filter(r => r.ListPrice > 0);
    out.count = rows.length;
    if (rows.length) {
      const prices = rows.map(r => Number(r.ListPrice)).sort((a, b) => a - b);
      out.min = prices[0];
      out.max = prices[prices.length - 1];
      out.median = prices[Math.floor(prices.length / 2)];
      rows.forEach(r => {
        const t = r.PropertySubType || 'Other';
        out.types[t] = (out.types[t] || 0) + 1;
      });
      /* A handful of real listings, newest-priced-first, each carrying its IDX
         credit. Not a full search result — the point of the page is the town. */
      out.sample = rows.slice(0, 6).map(r => ({
        key: r.ListingKey || r.ListingId || '',
        addr: r.UnparsedAddress || '',
        price: Number(r.ListPrice),
        beds: r.BedroomsTotal || null,
        baths: r.BathroomsTotalInteger || null,
        sqft: r.LivingArea || null,
        credit: listingCredit(r),
      }));
    }
  } catch (e) {
    console.warn(`[areas] feed failed for ${city}:`, e.message);
  }
  AREA_CACHE.set(city, { at: Date.now(), data: out });
  return out;
}

function money(n) { return '$' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }

function areaSeoHtml(a, stats, origin, agentSlug, noindex, articles) {
  const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const url = `${origin}/homes/${a.slug}`;
  const q = agentSlug ? `&agent=${encodeURIComponent(agentSlug)}` : '';
  const title = `Homes for sale in ${a.name}, AL`;
  const desc = stats.count
    ? `${stats.count} active listings in ${a.name} right now, from ${money(stats.min)} to `
      + `${money(stats.max)}. Live from ${mlsAttribution()}, updated hourly.`
    : `Current listings and market detail for ${a.name} on the Alabama Gulf Coast.`;

  const topTypes = Object.entries(stats.types || {})
    .sort((x, y) => y[1] - x[1]).slice(0, 4);

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description: desc,
    url,
    about: { '@type': 'Place', name: `${a.name}, Alabama` },
    provider: {
      '@type': 'RealEstateAgent', name: BROKERAGE_NAME, url: origin,
      telephone: BROKERAGE_PHONE, address: BROKERAGE_ADDRESS,
      areaServed: AREAS.map(x => ({ '@type': 'Place', name: x.name })),
    },
  };

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} | ${esc(BROKERAGE_NAME)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">${noindex ? '\n<meta name="robots" content="noindex,nofollow">' : ''}
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<style>
body{margin:0;background:#FBFAF7;color:#141A3C;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:760px;margin:0 auto;padding:38px 22px 70px}
a{color:#C89B4E}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;font-weight:700}
h1{font-family:Georgia,serif;font-size:34px;line-height:1.15;font-weight:400;margin:12px 0 14px}
p{font-size:16px;margin:0 0 18px}
.lede{font-size:17px;color:#3D456B}
.nums{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:26px 0 30px}
@media(max-width:560px){.nums{grid-template-columns:1fr 1fr}}
.num{background:#fff;border:1px solid rgba(20,26,60,.1);border-radius:5px;padding:15px 16px}
.num .k{font-size:10.5px;letter-spacing:.13em;text-transform:uppercase;color:#7A8199;font-weight:700}
.num .v{font-family:Georgia,serif;font-size:24px;margin-top:5px;line-height:1.1}
h2{font-family:Georgia,serif;font-size:23px;font-weight:400;margin:34px 0 12px}
.li{display:block;background:#fff;border:1px solid rgba(20,26,60,.1);border-radius:5px;
  padding:14px 16px;margin-bottom:9px;text-decoration:none;color:#141A3C}
.li:hover{border-color:#C89B4E}
.li .a{font-weight:600;font-size:15px}
.li .m{font-size:13px;color:#5A6178;margin-top:3px}
.li .c{font-size:11px;color:#8A90A6;margin-top:6px}
.cta{margin-top:36px;padding:24px;background:#fff;border:1px solid rgba(20,26,60,.1);
  border-left:3px solid #C89B4E;border-radius:4px}
.cta h2{margin:0 0 8px;font-size:22px}
.cta p{font-size:15px;color:#3D456B}
.btn{display:inline-block;background:#C89B4E;color:#241A08;text-decoration:none;
  padding:12px 22px;border-radius:3px;font-weight:700;font-size:13px;
  letter-spacing:.05em;text-transform:uppercase;margin-top:6px}
.near{margin-top:34px;padding-top:22px;border-top:1px solid rgba(20,26,60,.12)}
.near a{display:inline-block;margin:0 14px 9px 0;font-size:14px}
.dis{margin-top:34px;padding:16px 18px;background:#fff;border:1px solid rgba(20,26,60,.12);
  border-radius:4px;font-size:12.5px;line-height:1.6;color:#5A6178}
.ft{margin-top:22px;padding-top:20px;border-top:1px solid rgba(20,26,60,.1);
  font-size:13px;color:#7A8199}
</style></head><body><div class="w">
<div class="eb">Baldwin County &middot; Alabama Gulf Coast</div>
<h1>${esc(title)}</h1>
<p class="lede">${esc(a.blurb)}</p>
${stats.count ? `<div class="nums">
  <div class="num"><div class="k">On the market</div><div class="v">${stats.count}</div></div>
  <div class="num"><div class="k">From</div><div class="v">${money(stats.min)}</div></div>
  <div class="num"><div class="k">Up to</div><div class="v">${money(stats.max)}</div></div>
</div>
<p>Right now there ${stats.count === 1 ? 'is' : 'are'} <strong>${stats.count}</strong> active
${stats.count === 1 ? 'listing' : 'listings'} in ${esc(a.name)}, priced between
${money(stats.min)} and ${money(stats.max)}, with a midpoint around ${money(stats.median)}.
${topTypes.length ? 'Most of it is ' + topTypes.map(([t, n]) =>
  `${esc(t.toLowerCase())} (${n})`).join(', ') + '.' : ''}
These figures come straight from ${mlsAttribution()} and are refreshed hourly, so they move
with the market rather than being written once and forgotten.</p>` :
`<p>Live inventory for ${esc(a.name)} is not loading at the moment. Every active listing
is searchable on the main site.</p>`}

${stats.sample.length ? `<h2>A few of them</h2>
${stats.sample.map(s => `<a class="li" href="${origin}/?mls=${encodeURIComponent(s.key)}${q}">
  <div class="a">${esc(s.addr)}</div>
  <div class="m">${money(s.price)}${s.beds ? ' &middot; ' + s.beds + ' bd' : ''}${
    s.baths ? ' &middot; ' + s.baths + ' ba' : ''}${
    s.sqft ? ' &middot; ' + Number(s.sqft).toLocaleString() + ' sq ft' : ''}</div>
  ${s.credit ? `<div class="c">${esc(s.credit)}</div>` : ''}
</a>`).join('')}` : ''}

<div class="cta">
  <h2>Tell us what you are looking for in ${esc(a.name)}</h2>
  <p>Six questions, about a minute. We will email you the ones that fit as they come on
     the market, and stop the moment you say so.</p>
  <a class="btn" href="${origin}/?q=buy${q}">Set up alerts for ${esc(a.name)}</a>
</div>

<div class="cta">
  <h2>Thinking about selling in ${esc(a.name)}?</h2>
  <p>Request a personalized home value estimate based on your property and local comparable sales.</p>
  <a class="btn" href="${origin}/?q=sell${q}&amp;utm_source=community&amp;utm_medium=website&amp;utm_campaign=${esc(a.slug)}-seller">Request a home valuation</a>
</div>
<div class="near"><div class="eb">Nearby</div><br>
${AREAS.filter(x => x.slug !== a.slug).slice(0, 7).map(x =>
  `<a href="${origin}/homes/${x.slug}${agentSlug ? '?agent=' + encodeURIComponent(agentSlug) : ''}">${esc(x.name)}</a>`).join('')}
</div>

${(articles && articles.length) ? `<div class="near"><div class="eb">Worth reading first</div><br>
${articles.slice(0, 3).map(o =>
  `<a href="${origin}/insights/${o.slug}${agentSlug ? '?agent=' + encodeURIComponent(agentSlug) : ''}">${esc(o.title)}</a>`).join('')}
</div>` : ''}

<div class="dis">${esc(DISCLAIMER_GENERAL)}</div>
<div class="ft">${esc(BROKERAGE_NAME)} &middot; ${esc(BROKERAGE_PHONE)}<br>
${esc(BROKERAGE_ADDRESS)}<br>
<a href="${origin}/">Search every active listing</a> &nbsp;&middot;&nbsp;
<a href="${origin}/insights">Guides</a></div>
</div></body></html>`;
}


/* ==================== CMA DELIVERY (server 117) ====================
   The report itself is produced in RPR. Nothing here analyses anything, adds a cover
   page, or touches the numbers — the RPR PDF already carries the subject photo, both
   licence numbers, the brokerage details and the "this is not an appraisal" wording
   that Alabama requires. Wrapping our own cover around that would give the seller two
   cover pages and make it look assembled rather than produced.

   What is missing from RPR is the part we own: knowing the seller opened it, and
   having that count toward the lead's score. Opening a valuation on your own house
   three times on a Sunday evening is the strongest buying signal a seller ever gives,
   and it currently vanishes.

   ⚠ LICENSING, UNRESOLVED. Emailing an RPR PDF to your own client is the intended
   use and nobody would question it. Storing it, serving it from our domain behind a
   token and recording engagement is a different act, and the report also contains
   MLS-derived data reaching us through RPR's licence rather than through Bridge.
   RPR's Terms of Use and RPR support are the places that settle it. Built so it can
   be switched off in one place if the answer comes back differently: delete the two
   routes below and the CRM falls back to plain email with an attachment. */

const CMA_MAX_BYTES = 9 * 1024 * 1024;     // ~12MB base64, under the 14mb json ceiling

function cmaToken(id) {
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('cma:' + id).digest('hex').slice(0, 24);
}

/* ---------- the agent uploads what RPR produced ---------- */

/* ==================== VIDEO PROMOS (server 122) ====================
   A library of videos — listing walkthroughs, marketing pieces — and a tracked link
   per person you send one to.

   ⚠ Nothing is hosted here. The video stays on YouTube or Vimeo, where it is already
   paid for, already transcoded and already served fast. This stores a link and wraps
   it in a page we control so the open can be counted. Hosting video out of this
   Express process would be slow, expensive and pointless.

   ⚠ The embed URL is BUILT by us from a parsed id, never taken from what was pasted.
   An <iframe src> that a user can set is an open door — anything from a phishing page
   to a keylogger, framed inside a page carrying the brokerage name. Two providers,
   both matched against a strict pattern, and anything else is refused. */

const VID_PROVIDERS = [
  { key: 'youtube', re: /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/,
    embed: id => `https://www.youtube-nocookie.com/embed/${id}`,
    watch: id => `https://www.youtube.com/watch?v=${id}`,
    thumb: id => `https://i.ytimg.com/vi/${id}/hqdefault.jpg` },
  { key: 'vimeo',   re: /vimeo\.com\/(?:video\/)?(\d{6,12})/,
    embed: id => `https://player.vimeo.com/video/${id}`,
    watch: id => `https://vimeo.com/${id}`,
    thumb: () => '' },
];

function parseVideo(url) {
  const u = String(url || '').trim();
  for (const p of VID_PROVIDERS) {
    const m = u.match(p.re);
    if (m) return { provider: p.key, videoId: m[1], embed: p.embed(m[1]),
                    watchUrl: p.watch(m[1]), thumb: p.thumb(m[1]) };
  }
  return null;
}

function promoToken(promoId, leadId) {
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('promo:' + promoId + ':' + leadId).digest('hex').slice(0, 24);
}

/* ---------- the library ---------- */
/* ==================== OUTSIDE TOOLS (server 124) ====================
   Asked for a long time ago and never built: tabs for ShowingTime, Redex, Paragon,
   GCMLS, Perchwell. They cannot be embedded — every one of them sends
   X-Frame-Options or a frame-ancestors policy precisely to stop that, and getting
   round it would mean proxying somebody's authenticated session, which is not
   something to do to an MLS. So they open in a new tab with the saved link.

   ⚠ The value is small and real: one place to launch from, the same links for
   everybody, and a new agent who does not yet know which of five systems does what.

   ⚠ Broker writes, everyone reads. An agent adding a link that everyone sees is a
   way to put an arbitrary destination in front of the whole brokerage. */
function cleanLinks(raw) {
  const out = [];
  for (const l of (Array.isArray(raw) ? raw : []).slice(0, 12)) {
    const label = String(l.label || '').slice(0, 24).trim();
    let url = String(l.url || '').slice(0, 400).trim();
    if (!label || !url) continue;
    /* ⚠ Upgrade http, prepend when there is no scheme at all, and leave anything with
       a different scheme to be rejected below. Prepending blindly turned
       http://x into https://http://x. */
    if (/^http:\/\//i.test(url)) url = 'https://' + url.slice(7);
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url.replace(/^\/*/, '');
    try { const u = new URL(url); if (u.protocol !== 'https:') continue; }
    catch (e) { continue; }
    out.push({ label, url });
  }
  return out;
}


/* ==================== CLEARING THE TEST DATA (server 128) ====================
   Everything in here was seeded to prove the system works. Left in place it makes the
   first real week unreadable: "12 new leads" means nothing if eleven are invented, and
   the counters on Today go back to being numbers nobody trusts.

   ⚠ THIS DELETES THINGS AND CANNOT BE UNDONE. Three guards, in this order:
   1. Broker only. Not isStaff — an admin should not be able to empty the database.
   2. A preview endpoint that COUNTS what would go, per category, changing nothing.
      A destructive action with no preview is how the wrong category gets picked.
   3. The word DELETE, typed. Not a checkbox, not an "are you sure" — both of those
      get clicked through.

   ⚠ WHAT IS DELIBERATELY NEVER TOUCHED, whatever is selected:
   agents, agent profiles and HR records, per-agent tab preferences and notification
   settings, articles, quiz wording, outside-tool links, site mode, award tiers,
   playbooks, the reel, testimonials, resource links, drip campaign definitions, and
   every other configuration key. Configuration is the work; records are the test. */

const RESET_GROUPS = {
  leads: {
    label: 'Leads and their alerts',
    prefixes: ['lead:', 'savedSearch:', 'ssTok:'],
    settings: ['settings:leadArchive'],
  },
  deals: {
    label: 'Deals, commissions and expenses',
    /* ⚠ 'receipt:' belongs here. The expense ROWS live in settings:expenses and the
       receipt FILES live under their own prefix, so clearing the expenses without
       this line would delete every row and leave the scanned receipts behind as
       orphaned blobs nothing points at and nothing can reach. */
    prefixes: ['agentDeals:', 'receipt:'],
    settings: ['settings:closedDeals', 'settings:closedYears', 'settings:expenses',
               'settings:dealSubmissions', 'settings:agentPlanHistory'],
  },
  sends: {
    label: 'Valuations, videos, open houses and sends',
    prefixes: ['cma:', 'cmafile:', 'cmaTok:', 'promo:', 'promoTok:',
               'tracker:', 'trackerTok:', 'openHouse:', 'ohTok:'],
    settings: ['settings:broadcasts'],
  },
  clients: {
    label: 'Client accounts and their sessions',
    prefixes: ['client:', 'clientSession:', 'clientReset:'],
    settings: [],
  },
  tasks: {
    label: 'Task lists and suggestions',
    prefixes: ['crmTasks:'],
    settings: ['settings:ideas'],
  },
};

/* ⚠ A key must match a prefix EXACTLY at the start. 'cma:' must not sweep up
   'cmafile:' by accident — they are listed separately on purpose, and a startsWith
   on a shorter prefix elsewhere is how a delete quietly takes more than it named. */
async function resetScan(groups) {
  if (!supabase) return { rows: [], counts: {} };
  const { data, error } = await supabase.from(KV_TABLE).select('key');
  if (error) throw new Error(error.message);
  const all = (data || []).map(r => r.key).filter(Boolean);
  const rows = [];
  const counts = {};
  for (const g of groups) {
    const def = RESET_GROUPS[g];
    if (!def) continue;
    const hit = all.filter(k =>
      def.prefixes.some(p => k.startsWith(p)) || def.settings.includes(k));
    counts[g] = hit.length;
    rows.push(...hit);
  }
  return { rows: [...new Set(rows)], counts };
}

app.get('/api/reset/preview', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role !== 'broker') return res.status(403).json({ error: 'Broker only.' });
  try {
    const all = Object.keys(RESET_GROUPS);
    const { counts } = await resetScan(all);
    res.json({ ok: true,
      groups: all.map(g => ({ key: g, label: RESET_GROUPS[g].label, count: counts[g] || 0 })) });
  } catch (e) {
    console.error('[reset preview]', e.message);
    res.status(500).json({ error: 'Could not read the database.' });
  }
});

app.post('/api/reset', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role !== 'broker') return res.status(403).json({ error: 'Broker only.' });

  const b = req.body || {};
  if (String(b.confirm || '').trim() !== 'DELETE') {
    return res.status(400).json({ error: 'Type DELETE to confirm.' });
  }
  const groups = (Array.isArray(b.groups) ? b.groups : []).filter(g => RESET_GROUPS[g]);
  if (!groups.length) return res.status(400).json({ error: 'Nothing was selected.' });

  let rows;
  try { ({ rows } = await resetScan(groups)); }
  catch (e) {
    console.error('[reset]', e.message);
    return res.status(500).json({ error: 'Could not read the database.' });
  }
  if (!rows.length) {
    return res.json({ ok: true, deleted: 0, note: 'There was nothing there to remove.' });
  }

  /* ⚠ Logged BEFORE the delete and in full. If this ever removes something it should
     not have, the log is the only record of what was there. */
  console.warn(`[reset] ${sess.name || sess.agentId} is deleting ${rows.length} record(s) `
    + `across [${groups.join(', ')}]`);

  let deleted = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { error } = await supabase.from(KV_TABLE).delete().in('key', chunk);
    if (error) {
      console.error(`[reset] FAILED after ${deleted}:`, error.message);
      return res.status(500).json({ error: `Removed ${deleted}, then hit an error. Run it again.` });
    }
    deleted += chunk.length;
  }
  console.warn(`[reset] done — ${deleted} record(s) removed by ${sess.name || sess.agentId}`);
  res.json({ ok: true, deleted });
});


/* ==================== THE MONTHLY MARKET LETTER (server 129) ====================
   The thing that runs whether or not anybody remembers. One email a month per person,
   about the town they told us they care about, built from live inventory at the moment
   of sending.

   ⚠ Why this and not another lead source: the scoring engine, the lane engine and the
   click tracking are all built and all idle, because nothing goes out. A database
   nobody touches produces no signals, so the machinery that finds warm people has
   nothing to work with. Someone who opens three months running and then clicks two
   listings is a person about to move — and that is a daily viable lead the agent
   already knows, rather than a stranger who has to be bought.

   ⚠ ACTIVE DATA ONLY. Everything here — counts, ranges, new this month, price cuts,
   days on market — comes from active listings, because that is the feed we have. It
   never says what anything SOLD for. Sellers want that number most; it needs the
   closed data we declined to buy, and inventing it is not an option.

   ⚠ Nothing sends itself without being asked. There is no cron on this host, so this
   is a route the broker triggers. That is a feature, not a gap: a letter that goes out
   monthly on its own, to a list nobody re-read, is how a brokerage ends up apologising. */

/* ⚠ ONE PLACE. What the figures in the letter actually cover. When the Baldwin feed
   is approved, change this line and nothing else needs finding. */
/* Timely, local, and self-expiring. Returns [] when there is nothing worth saying,
   so the letter closes up cleanly rather than leaving a gap. */
function marketLetterNote(origin) {
  const out = [];
  try {
    const opens = new Date(PROGRAM_DATES.hap.portalOpens + 'T00:00:00Z').getTime();
    const days = Math.ceil((opens - Date.now()) / 86400000);
    /* Only while it is genuinely ahead, and only once it is close enough to act on. */
    if (days > 0 && days <= 45) {
      out.push('', 'One other thing worth knowing this month:', '',
        'Baldwin County is opening a down payment assistance program on '
        + '21 September. It helps income-qualified buyers cover the gap between what '
        + 'they can afford and what a home costs. If you know somebody who has been '
        + 'priced out, this is worth their time — the details and the meeting dates '
        + 'are here: ' + origin + '/help/down-payment-assistance');
    }
  } catch (e) {}
  return out;
}

/* ⚠ Rewritten when Baldwin was approved (server 185). The old wording told
   clients we were still waiting on this feed, which stopped being true the
   moment it connected — and it was going out monthly under the brokerage's
   name. Still does not claim to be every listing in existence: Baldwin is the
   main book for this county, not the only place a property can be listed. */
const MARKET_SOURCE_NOTE =
  'Counted live from the Baldwin REALTORS\u00AE feed this morning, not estimated. '
  + 'That is the main book for this county, so it is close to the whole picture — '
  + 'but if you see a listing elsewhere that is not in here, ask me and I will pull it up.';

const LETTER_LOG = 'settings:marketLetters';

/* ⚠ The bulk pull that /api/market-stats already does, lifted out so the letter and
   the stats page cannot drift apart — two functions computing "the market" from two
   different pulls is how a letter says 47 and the website says 45. */
async function marketRows() {
  if (!mlsConfigured()) throw new Error('MLS not configured.');
  if (marketCache.rows && Date.now() - marketCache.rowsAt < 30 * 60 * 1000) return marketCache.rows;
  const rows = [];
  const PAGE = 200;
  /* ⚠ Deduped on address across feeds. These rows become median price and inventory
     counts, so a dual-listed condo counted twice would move the published number —
     and the market letter quotes it to clients. */
  const seenAddr = new Set();
  for (let skip = 0; skip < 1200; skip += PAGE) {
    const filter = mlsWithCounty(ACTIVE_ONLY);
    const params = { $filter: filter, $orderby: 'ModificationTimestamp desc',
                     $top: PAGE, $skip: skip };
    const results = await Promise.all(mlsSources().map(s => mlsFetchOne(s, params)));
    const okr = results.filter(r => r.ok);
    if (!okr.length) break;
    let maxPage = 0;
    for (const r of okr) {
      maxPage = Math.max(maxPage, r.rows.length);
      for (const row of r.rows) {
        if (!mlsCovered(row)) continue;
        if (!mlsDisplayable(row)) continue;   // s.18.2.3 seller opt-out
        mlsApplyAddressOptOut(row);
        const a = mlsDedupeKey(row);
        if (a) { if (seenAddr.has(a)) continue; seenAddr.add(a); }
        rows.push(row);
      }
    }
    if (maxPage < PAGE) break;
  }
  marketCache.rows = rows;
  marketCache.rowsAt = Date.now();
  return rows;
}

/* Which town a person actually cares about. The quiz asks directly, so that answer
   wins; otherwise fall back to a saved search or the listing they enquired about.
   ⚠ Returns '' rather than guessing. Somebody with no town gets no letter, which is
   better than a letter about the wrong place. */
function leadTown(l) {
  if (!l) return '';
  const q = l.quiz || {};
  if (Array.isArray(q.cities) && q.cities.length) return String(q.cities[0]);
  const c = l.criteria || {};
  if (Array.isArray(c.cities) && c.cities.length) return String(c.cities[0]);
  if (c.city) return String(c.city);
  if (l.city) return String(l.city);
  /* "412 Sandpiper Ln, Gulf Shores" — the town is what follows the last comma. */
  const label = String(l.listingLabel || '');
  if (label.includes(',')) {
    const tail = label.split(',').pop().trim().replace(/\s+[A-Z]{2}\s*\d{0,5}$/, '').trim();
    if (tail) return tail;
  }
  return '';
}



/* ⚠ WHAT ACTUALLY SOLD, per town. The letter used to end by admitting it had
   no sale prices in it, which is the one number a homeowner opens a market
   letter to find. These come from the same closed-sales pull the market page
   uses, so the letter and the website cannot disagree.

   ⚠ A 90-DAY WINDOW FIRST, widening to a year only if 90 days is too thin.
   "Three sold last quarter" is a current fact; "forty sold in the last year" is
   history. Which window was used is always stated — a median over four sales is
   not the same claim as a median over forty and the letter must not blur them. */
function letterTownSold(soldRowsAll, town) {
  if (!Array.isArray(soldRowsAll) || !soldRowsAll.length) return null;
  const here = soldRowsAll.filter(r =>
    String(r.City || '').toLowerCase() === String(town).toLowerCase()
    && Number(r.ClosePrice) > 0);
  if (!here.length) return null;

  const since = d => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  const recent = here.filter(r => String(r.CloseDate || '').slice(0, 10) >= since(90));
  const use = recent.length >= 4 ? recent : here;
  const window = recent.length >= 4 ? 90 : 365;
  if (use.length < 3) return null;      // too few to be worth printing

  const st = soldStats(use);
  return st && st.count ? { ...st, window, town } : null;
}

/* One town, from the rows already pulled for market-stats. */
function letterTownStats(rows, town) {
  const now = Date.now();
  const days = iso => iso ? (now - new Date(iso).getTime()) / 86400000 : 9999;
  const subset = rows.filter(r =>
    String(r.City || '').toLowerCase() === String(town).toLowerCase() && Number(r.ListPrice) > 0);
  if (!subset.length) return null;
  const prices = subset.map(r => Number(r.ListPrice)).sort((a, b) => a - b);
  const mid = prices[Math.floor(prices.length / 2)];
  const dom = subset.map(r => days(r.OnMarketDate || r.ModificationTimestamp))
    .filter(d => d < 3650).sort((a, b) => a - b);
  return {
    town,
    count: subset.length,
    low: prices[0],
    high: prices[prices.length - 1],
    median: mid,
    new30: subset.filter(r => days(r.OnMarketDate || r.ModificationTimestamp) <= 30).length,
    /* A price cut is the most honest signal in an active-only feed: it says the
       market disagreed with somebody. */
    cut: subset.filter(r => Number(r.OriginalListPrice) > Number(r.ListPrice)).length,
    medianDom: dom.length ? Math.round(dom[Math.floor(dom.length / 2)]) : 0,
  };
}

/* ⚠ Sold data is an ENRICHMENT. If the closed pull fails the letter still goes
   out with the active figures and the honest footer, rather than the whole send
   failing because an extra block could not be built. */
async function letterSoldRows() {
  try { return await soldRows(12); }
  catch (e) { console.error('[letter] sold pull failed:', e.message); return []; }
}

function money(n) { return '$' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 }); }

function letterText(s, first, sender, origin, unsub) {
  const month = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const lines = [
    `Hi ${first},`,
    '',
    `Here is where ${s.town} stands as of ${month}.`,
    '',
    `\u00b7 ${s.count} home${s.count === 1 ? '' : 's'} on the market right now`,
    `\u00b7 From ${money(s.low)} to ${money(s.high)}, with the midpoint around ${money(s.median)}`,
    s.new30 ? `\u00b7 ${s.new30} came on in the last 30 days` : '',
    s.cut ? `\u00b7 ${s.cut} ${s.cut === 1 ? 'has' : 'have'} dropped their asking price` : '',
    s.medianDom ? `\u00b7 The typical one has been listed about ${s.medianDom} days` : '',
    '',
    /* ⚠ Sold figures go in their own block with their own heading, never mixed
       into the list above. An asking price and a sale price answer different
       questions and a reader skimming bullet points will not notice the switch. */
    ...(s.sold ? [
      `What actually sold${s.sold.window === 90 ? ' in the last three months' : ' over the last year'}:`,
      '',
      `\u00b7 ${s.sold.count} sale${s.sold.count === 1 ? '' : 's'} closed`,
      `\u00b7 Midpoint sale price ${money(s.sold.median)}`,
      s.sold.pricePerSqft ? `\u00b7 About ${money(s.sold.pricePerSqft)} a square foot` : '',
      s.sold.saleToList != null
        ? `\u00b7 They sold for ${s.sold.saleToList}% of what they were asking at the end`
          + (s.sold.saleToOriginal != null && s.sold.saleToOriginal < s.sold.saleToList
              ? `, and ${s.sold.saleToOriginal}% of the price they first opened at` : '')
        : '',
      s.sold.medianDaysOnMarket != null
        ? `\u00b7 The typical one took about ${s.sold.medianDaysOnMarket} days to sell` : '',
      '',
    ].filter(x => x !== '') : []),
    /* ⚠ It once said "That is every active listing, counted this morning." That
       was not true and it went out under the brokerage's name. Baldwin is connected
       now and the figures are far closer to complete, but the principle holds: a
       homeowner can check the number on any portal in ten seconds, and being caught
       overstating it costs more than the letter is worth. Saying where the figure
       comes from reads as competence, not as a limitation. */
    MARKET_SOURCE_NOTE,
    '',
    `See them: ${origin}/homes/${slugify(s.town)}`,
    '',
    'If you want to know what any particular one would mean for you, just reply.',
    /* ⚠ A monthly letter needs a reason to be opened, and a dated local fact is worth
       more than another inventory count. Driven from PROGRAM_DATES and it removes
       itself once the date passes — a letter still advertising a closed deadline is
       worse than one that never mentioned it. */
    ...marketLetterNote(origin),
    '',
    '—',
    sender.name || '',
    BROKERAGE_NAME,
    BROKERAGE_PHONE,
    BROKERAGE_ADDRESS,
    '',
    /* ⚠ The wording tracks what is actually in the letter. It used to say sale
       prices were not included, which was true then and would be a lie now. */
    s.sold
      ? 'Asking prices are what sellers are hoping for. Sale prices are what buyers '
        + 'actually paid. Both are above, kept separate on purpose.'
      : 'These figures cover homes currently for sale. There were not enough recent '
        + 'sales in this town to publish a sale price for it — ask me and I will pull them.',
    '',
    DISCLAIMER_EMAIL,
    '',
    `No longer want these? ${unsub}`,
  ];
  return lines.filter(l => l !== '').join('\n').replace(/\n—\n/, '\n\n—\n');
}

/* Who would get it, and what each of them would see. Changes nothing. */

/* ==================== THE WELCOME (server 131) ====================
   An introduction for people who are already in the database but have never heard
   from the site — imports from a previous system, an old spreadsheet, anybody added
   by hand. Everything built so far assumes a lead arrived through the site and knows
   what it is. Eighteen imported names do not.

   ⚠ Sent once per person, ever. `welcomedAt` on the record is the guard, so an import
   run twice or a second press of the button cannot introduce somebody twice.

   ⚠ This is a marketing send under CAN-SPAM: real postal address, honest subject,
   working unsubscribe. All three below, none of them optional. It goes only to people
   already in the database with an existing relationship — never a purchased list. */

app.post('/api/welcome/preview', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
  const mine = (data || []).map(x => x.value).filter(Boolean)
    .filter(l => isStaff(sess) || l.assignedAgentId === sess.agentId);
  const eligible = mine.filter(l => l.email && !l.unsubscribed && !l.welcomedAt);
  res.json({ ok: true,
    eligible: eligible.length,
    already: mine.filter(l => l.welcomedAt).length,
    noEmail: mine.filter(l => !l.email).length,
    unsubscribed: mine.filter(l => l.unsubscribed).length,
    sample: eligible.slice(0, 8).map(l => ({ name: l.name || '(no name)', email: l.email })) });
});

function welcomeText(lead, sender, origin, slug, unsub) {
  const first = String(lead.name || '').trim().split(/\s+/)[0] || 'there';
  const link = origin + (slug ? '/?agent=' + encodeURIComponent(slug) : '/');
  const town = (typeof leadTown === 'function') ? leadTown(lead) : '';
  return [
    `Hi ${first},`,
    '',
    `I have put our listings online in one place, and I wanted you to have the address`,
    `before anybody else does.`,
    '',
    link,
    '',
    `You can search every active listing on the coast${town ? ', including ' + town : ''} — no`,
    `sign-in needed to look around. If you make a free account it will remember your`,
    `favorites and email you when something new comes up that fits.`,
    '',
    `No obligation and nothing automated at you. If you would rather I just called when`,
    `something good turns up, reply and say so and I will.`,
    '',
    '—',
    sender.name || '',
    BROKERAGE_NAME,
    BROKERAGE_PHONE,
    BROKERAGE_ADDRESS,
    '',
    DISCLAIMER_EMAIL,
    '',
    `Not interested in emails from us? ${unsub}`,
  ].join('\n');
}

/* ⚠ An HTML twin of welcomeText. The plain-text-only version arrived with the URL
   swallowing the first word of the next paragraph — `?agent=jimmythies\u2063\u2063You` — because a
   mail client left to guess where a bare URL ends will sometimes guess past the line
   break. An explicit <a href> removes the guess. `text` still goes with it as the
   fallback, so nothing is lost for anyone reading in plain text. */
function welcomeHtml(lead, sender, origin, slug, unsub) {
  const first = esc(String(lead.name || '').trim().split(/\s+/)[0] || 'there');
  const link = origin + (slug ? '/?agent=' + encodeURIComponent(slug) : '/');
  const town = (typeof leadTown === 'function') ? leadTown(lead) : '';
  return `<div style="font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#171F63;max-width:560px">
<p>Hi ${first},</p>
<p>I have put our listings online in one place, and I wanted you to have the address
before anybody else does.</p>
<p><a href="${esc(link)}" style="color:#171F63;font-weight:600">${esc(link)}</a></p>
<p>You can search every active listing on the coast${town ? ', including ' + esc(town) : ''}
&mdash; no sign-in needed to look around. If you make a free account it will remember
your favorites and email you when something new comes up that fits.</p>
<p>No obligation and nothing automated at you. If you would rather I just called when
something good turns up, reply and say so and I will.</p>
<p style="margin-top:26px;padding-top:16px;border-top:1px solid #E4E1D9">
${esc(sender.name || '')}<br>${esc(BROKERAGE_NAME)}<br>
${esc(BROKERAGE_PHONE)}<br>${esc(BROKERAGE_ADDRESS)}</p>
<p style="font-size:12.5px;color:#8C93AD;line-height:1.55">${esc(DISCLAIMER_EMAIL)}</p>
<p style="font-size:12.5px;color:#8C93AD">
Not interested in emails from us?
<a href="${esc(unsub)}" style="color:#8C93AD">Unsubscribe</a>.</p>
</div>`;
}

app.post('/api/welcome/send', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mailer) return res.status(503).json({ error: 'Email is not configured.' });

  /* ⚠ Capped, like the market letter. This is very often the first real send from a
     brand-new domain, which is exactly when a large batch does the most damage. */
  const cap = Math.min(Math.max(parseInt((req.body || {}).cap, 10) || 25, 1), 200);
  const only = Array.isArray((req.body || {}).leadIds) ? (req.body || {}).leadIds : null;

  const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
  const origin = `${req.protocol}://${req.get('host')}`;
  const slug = slugify(sess.name || '');

  const queue = [];
  for (const row of (data || [])) {
    const l = row.value;
    if (!l || !l.email || l.unsubscribed || l.welcomedAt) continue;
    if (!isStaff(sess) && l.assignedAgentId !== sess.agentId) continue;
    if (only && !only.includes(l.id)) continue;
    queue.push({ key: row.key, lead: l });
    if (queue.length >= cap) break;
  }
  if (!queue.length) return res.json({ ok: true, sent: 0, note: 'Everybody has already had one.' });

  let sent = 0, failed = 0;
  for (let i = 0; i < queue.length; i += 8) {
    await Promise.all(queue.slice(i, i + 8).map(async ({ key, lead }) => {
      const unsub = `${origin}/unsub/${lead.id}.${unsubToken(lead.id)}`;
      try {
        await mailer.sendMail({
          to: lead.email,
          marketing: true,
          subject: `Every listing on the coast, in one place`,
          text: welcomeText(lead, sess, origin, slug, unsub),
          html: welcomeHtml(lead, sess, origin, slug, unsub),
        });
        sent++;
        lead.welcomedAt = new Date().toISOString();
        lead.events = Array.isArray(lead.events) ? lead.events : [];
        lead.events.push({ k: 'welcomed', at: lead.welcomedAt });
        await setSetting(key, lead);
      } catch (e) { failed++; console.error('[welcome]', lead.email, e.message); }
    }));
    if (i + 8 < queue.length) await new Promise(r => setTimeout(r, 900));
  }
  console.log(`[welcome] ${sent} sent, ${failed} failed, by ${sess.name || sess.agentId}`);
  res.json({ ok: true, sent, failed });
});

app.post('/api/market-letter/preview', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;

  let rows;
  try { rows = await marketRows(); }
  catch (e) {
    console.error('[letter] feed:', e.message);
    return res.status(502).json({ error: 'Could not reach the MLS feed.' });
  }
  const sRows = await letterSoldRows();

  const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
  const all = (data || []).map(x => x.value).filter(Boolean);
  const mine = all.filter(l => isStaff(sess) || l.assignedAgentId === sess.agentId);

  const byTown = {};
  let noTown = 0, noEmail = 0, unsubbed = 0;
  for (const l of mine) {
    if (!l.email) { noEmail++; continue; }
    if (l.unsubscribed) { unsubbed++; continue; }
    const town = leadTown(l);
    if (!town) { noTown++; continue; }
    (byTown[town] = byTown[town] || []).push(l);
  }

  const towns = Object.keys(byTown).sort().map(t => {
    const s = letterTownStats(rows, t);
    const sold = letterTownSold(sRows, t);
    return { town: t, people: byTown[t].length, hasData: !!s,
      count: s ? s.count : 0, median: s ? s.median : 0,
      /* Surfaced so the panel can show which towns the letter will carry sale
         prices for, before anything is sent. */
      soldCount: sold ? sold.count : 0,
      soldMedian: sold ? sold.median : 0,
      soldWindow: sold ? sold.window : 0 };
  });

  res.json({ ok: true, towns,
    skipped: { noTown, noEmail, unsubscribed: unsubbed },
    reachable: towns.filter(t => t.hasData).reduce((a, t) => a + t.people, 0) });
});

/* ⚠ READ IT BEFORE YOU SEND IT. This composes one real letter for one town
   and returns the exact text that would go out, to nobody. It exists because a
   monthly letter goes out under the brokerage's name to people who did not ask
   to be surprised, and "send and hope" is not a review process. Sends nothing,
   writes nothing, logs nothing. */
app.get('/api/market-letter/sample', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const town = String(req.query.town || '').slice(0, 60);
  if (!town) return res.status(400).json({ error: 'Which town?' });

  let rows;
  try { rows = await marketRows(); }
  catch (e) { return res.status(502).json({ error: 'Could not reach the MLS feed.' }); }
  const sRows = await letterSoldRows();

  const stats = letterTownStats(rows, town);
  if (!stats) return res.status(404).json({ error: `No active listings in ${town} to write about.` });
  stats.sold = letterTownSold(sRows, town);

  const origin = `${req.protocol}://${req.get('host')}`;
  const text = letterText(stats, req.query.name ? String(req.query.name).slice(0, 40) : 'Dana',
    { name: sess.name || '' }, origin, origin + '/unsubscribe?x=SAMPLE');

  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, town, text,
    hasSold: !!stats.sold,
    soldWindowDays: stats.sold ? stats.sold.window : 0,
    note: 'Nothing was sent. This is what one of these looks like.' });
});

app.post('/api/market-letter/send', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (!mailer) return res.status(503).json({ error: 'Email is not configured.' });

  const b = req.body || {};
  const towns = (Array.isArray(b.towns) ? b.towns : []).map(t => String(t).slice(0, 60));
  if (!towns.length) return res.status(400).json({ error: 'Pick at least one town.' });
  /* ⚠ A ceiling, on purpose. The brokerage's sending domain is new and has no
     reputation; the first months should be tens, not hundreds. Raise it deliberately
     rather than discovering the limit through a spam folder. */
  const cap = Math.min(Math.max(parseInt(b.cap, 10) || 30, 1), 400);

  let rows;
  try { rows = await marketRows(); }
  catch (e) { return res.status(502).json({ error: 'Could not reach the MLS feed.' }); }
  const sRows = await letterSoldRows();

  const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'lead:%');
  const origin = `${req.protocol}://${req.get('host')}`;
  const month = new Date().toISOString().slice(0, 7);

  const queue = [];
  for (const row of (data || [])) {
    const l = row.value;
    if (!l || !l.email || l.unsubscribed) continue;
    if (!isStaff(sess) && l.assignedAgentId !== sess.agentId) continue;
    const town = leadTown(l);
    if (!town || !towns.includes(town)) continue;
    /* ⚠ Once per person per month, whatever else happens. Pressing the button twice
       must not send the same letter twice. */
    if (l.lastLetter === month) continue;
    const s = letterTownStats(rows, town);
    if (s) s.sold = letterTownSold(sRows, town);
    if (!s) continue;
    queue.push({ key: row.key, lead: l, stats: s });
    if (queue.length >= cap) break;
  }

  if (!queue.length) {
    return res.json({ ok: true, sent: 0, note: 'Nobody is due one this month.' });
  }

  let sent = 0, failed = 0;
  for (let i = 0; i < queue.length; i += 8) {
    const chunk = queue.slice(i, i + 8);
    await Promise.all(chunk.map(async ({ key, lead, stats }) => {
      const first = String(lead.name || '').trim().split(/\s+/)[0] || 'there';
      const unsub = `${origin}/unsub/${lead.id}.${unsubToken(lead.id)}`;
      try {
        await mailer.sendMail({
          to: lead.email,
          marketing: true,
          subject: `${stats.town} — ${stats.count} homes on the market right now`,
          text: letterText(stats, first, sess, origin, unsub),
        });
        sent++;
        lead.lastLetter = month;
        lead.events = Array.isArray(lead.events) ? lead.events : [];
        lead.events.push({ k: 'letter_sent', at: new Date().toISOString(), note: stats.town });
        await setSetting(key, lead);
      } catch (e) {
        failed++;
        console.error('[letter]', lead.email, e.message);
      }
    }));
    if (i + 8 < queue.length) await new Promise(r => setTimeout(r, 900));
  }

  try {
    const log = (await getSetting(LETTER_LOG)) || [];
    log.unshift({ at: new Date().toISOString(), by: sess.name || sess.agentId,
      month, towns, sent, failed });
    await setSetting(LETTER_LOG, log.slice(0, 60));
  } catch (e) {}

  console.log(`[letter] ${month}: ${sent} sent, ${failed} failed, by ${sess.name || sess.agentId}`);
  res.json({ ok: true, sent, failed });
});

app.get('/api/quick-links', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const shared = await getSetting('settings:quickLinks');
  /* ⚠ An agent's own links are keyed to their id and returned separately, so the
     client can show them apart and so nobody ever receives anybody else's.

     ⚠ VIEW AS: this reads the REAL session, so a broker previewing an agent sees their
     own personal links rather than that agent's. Colors and layout deliberately follow
     the previewed agent; these deliberately do not. Personal means personal, including
     from the broker, and nobody asked for the ability to read everyone's bookmarks. */
  const mine = await getSetting('quickLinks:' + sess.agentId);
  res.json({ ok: true,
    links: Array.isArray(shared) ? shared : [],
    mine: Array.isArray(mine) ? mine : [] });
});

/* Their own. No role check — a personal link is only ever in front of the person who
   typed it, which is exactly why this one does not need the broker gate below. */
app.post('/api/quick-links/mine', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!Array.isArray((req.body || {}).links)) {
    return res.status(400).json({ error: 'Send a links array.' });
  }
  const clean = cleanLinks(req.body.links);
  await setSetting('quickLinks:' + sess.agentId, clean);
  console.log(`[links] ${sess.name || sess.agentId} saved ${clean.length} personal link(s)`);
  res.json({ ok: true, links: clean });
});

app.post('/api/quick-links', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role !== 'broker') {
    return res.status(403).json({ error: 'Only the broker can change these.' });
  }
  if (!Array.isArray((req.body || {}).links)) {
    return res.status(400).json({ error: 'Send a links array.' });
  }
  /* ⚠ Same cleaner as the personal list. https only, and it must parse: a javascript:
     or data: URL on a row the whole brokerage clicks only has to work once. */
  const clean = cleanLinks(req.body.links);
  await setSetting('settings:quickLinks', clean);
  console.log(`[links] ${sess.name || sess.agentId} saved ${clean.length} outside tool link(s)`);
  res.json({ ok: true, links: clean });
});

app.post('/api/promo', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const b = req.body || {};
  const clean = (v, n) => String(v == null ? '' : v).slice(0, n).trim();

  const parsed = parseVideo(b.url);
  if (!parsed) {
    return res.status(400).json({
      error: 'Paste a YouTube or Vimeo link. Those are the two we can embed safely.' });
  }
  const title = clean(b.title, 120);
  if (!title) return res.status(400).json({ error: 'Give it a name so you can find it later.' });

  const id = 'vid_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  const rec = {
    id, title, note: clean(b.note, 400),
    kind: ['listing', 'marketing'].includes(b.kind) ? b.kind : 'marketing',
    address: clean(b.address, 140),
    ...parsed,
    /* ⚠ CANONICAL, built from the parsed id — not what was pasted. People paste the
       provider's EMBED CODE, not a link: a whole <div><iframe src=...> blob. The
       regex finds the id inside it happily, but storing the blob and then putting it
       in an href produced bamacoast.com/<div style="padding:56.25%... and a 400 from
       Cloudflare. Never round-trip user input into a URL attribute. */
    sourceUrl: parsed.watchUrl,
    ownerId: sess.agentId, ownerName: sess.name || '',
    shared: b.shared !== false,          // brokerage-wide unless they say otherwise
    createdAt: new Date().toISOString(),
    sends: 0, opens: 0,
  };
  await setSetting('promo:' + id, rec);
  console.log(`[promo] ${sess.name || sess.agentId} added "${title}" (${parsed.provider})`);
  res.json({ ok: true, promo: rec });
});

app.get('/api/promo', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'promo:%');
    let rows = (data || []).map(x => x.value).filter(Boolean);
    /* Shared videos are the brokerage's; unshared ones belong to whoever added them. */
    if (!isStaff(sess)) rows = rows.filter(r => r.shared || r.ownerId === sess.agentId);
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ ok: true, promos: rows.slice(0, 200) });
  } catch (e) {
    console.error('[promo list]', e.message);
    res.status(500).json({ error: 'Could not read those.' });
  }
});

app.delete('/api/promo/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '').slice(0, 80);
  const rec = await getSetting('promo:' + id);
  if (!rec) return res.status(404).json({ error: 'Not there.' });
  if (!isStaff(sess) && rec.ownerId !== sess.agentId) {
    return res.status(403).json({ error: 'Not yours to remove.' });
  }
  try {
    const { error } = await supabase.from(KV_TABLE).delete().eq('key', 'promo:' + id);
    if (error) throw new Error(error.message);
  } catch (e) {
    console.error(`[promo] delete FAILED for ${id}:`, e.message);
    return res.status(500).json({ error: 'Could not remove that.' });
  }
  console.log(`[promo] ${sess.name || sess.agentId} removed "${rec.title}"`);
  res.json({ ok: true });
});

/* ---------- sending one to a person ---------- */
app.post('/api/promo/:id/send', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const rec = await getSetting('promo:' + String(req.params.id || '').slice(0, 80));
  if (!rec) return res.status(404).json({ error: 'That video is no longer there.' });

  const lead = await loadOwnLead(sess, (req.body || {}).leadId);
  if (!lead) return res.status(404).json({ error: 'Not your lead, or no longer there.' });

  /* ⚠ The token is derived from the two ids rather than stored, so sending the same
     video to the same person twice gives the SAME link — which means the open count
     keeps adding up instead of starting again and quietly under-reporting. */
  const tok = promoToken(rec.id, lead.id);
  await setSetting('promoTok:' + tok, {
    promoId: rec.id, leadId: lead.id,
    agentId: sess.agentId, agentName: sess.name || '',
    sentAt: new Date().toISOString(),
  });
  rec.sends = (rec.sends || 0) + 1;
  await setSetting('promo:' + rec.id, rec);

  const origin = `${req.protocol}://${req.get('host')}`;
  console.log(`[promo] ${sess.name || sess.agentId} sent "${rec.title}" to ${lead.name || lead.id}`);
  res.json({ ok: true, url: `${origin}/v/${tok}`,
    lead: { id: lead.id, name: lead.name || '', email: lead.email || '' } });
});

/* ---------- what they open ---------- */
app.get('/v/:tok', async (req, res, next) => {
  const map = await getSetting('promoTok:' + String(req.params.tok || '').slice(0, 40));
  if (!map || !map.promoId) return next();
  const rec = await getSetting('promo:' + map.promoId);
  if (!rec) return next();

  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');

  try {
    rec.opens = (rec.opens || 0) + 1;
    await setSetting('promo:' + map.promoId, rec);
    const lead = await getSetting('lead:' + map.leadId);
    if (lead) {
      lead.events = Array.isArray(lead.events) ? lead.events : [];
      lead.events.push({ k: 'video_play', at: new Date().toISOString(),
        note: String(rec.title).slice(0, 120) });
      lead.lastActivity = new Date().toISOString();
      const { score, band } = leadScore(lead);
      lead.score = score; lead.band = band.key;
      try { laneApply(lead, Date.now()); } catch (e) {}
      await setSetting('lead:' + map.leadId, lead);
      console.log(`[promo] ${lead.name || map.leadId} opened "${rec.title}"`);
    }
  } catch (e) { console.error('[promo] could not record the open:', e.message); }

  const esc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const origin = `${req.protocol}://${req.get('host')}`;

  res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(rec.title)}</title>
<style>
body{margin:0;background:#0E1433;color:#F5F3EC;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:860px;margin:0 auto;padding:34px 20px 56px}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#E6C381;font-weight:700}
h1{font-family:Georgia,serif;font-size:29px;line-height:1.22;font-weight:400;margin:11px 0 6px}
.ad{color:rgba(245,243,236,.65);margin:0 0 22px;font-size:15px}
.fr{position:relative;padding-bottom:56.25%;height:0;border-radius:7px;overflow:hidden;
  background:#000;box-shadow:0 20px 50px rgba(0,0,0,.4)}
.fr iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.note{background:rgba(255,255,255,.06);border-left:3px solid #E6C381;border-radius:4px;
  padding:15px 17px;margin:24px 0 0;font-size:15px;line-height:1.7}
.ft{margin-top:32px;padding-top:22px;border-top:1px solid rgba(245,243,236,.16);
  font-size:14px;color:rgba(245,243,236,.7);line-height:1.75}
.ft strong{color:#F5F3EC}
.ft a{color:#E6C381}
</style></head><body><div class="w">
<div class="eb">${esc(BROKERAGE_NAME)}</div>
<h1>${esc(rec.title)}</h1>
${rec.address ? `<p class="ad">${esc(rec.address)}</p>` : '<div style="height:8px"></div>'}
<div class="fr"><iframe src="${esc(rec.embed)}" title="${esc(rec.title)}"
  allow="accelerometer; autoplay; clipboard-write; encrypted-media; picture-in-picture"
  referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>
${rec.note ? `<div class="note">${esc(rec.note)}</div>` : ''}
<div class="ft">
  Sent by <strong>${esc(map.agentName || '')}</strong>, ${esc(BROKERAGE_NAME)}<br>
  ${esc(BROKERAGE_PHONE)}<br><br>
  <a href="${origin}/">See everything else on the market</a>
</div>
</div></body></html>`);
});

app.post('/api/cma', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;

  const b = req.body || {};
  const clean = (v, n) => String(v == null ? '' : v).slice(0, n).trim();
  const data = String(b.dataBase64 || '');
  if (!data) return res.status(400).json({ error: 'No file came through.' });

  /* ⚠ Check the bytes, not the file name. A PDF starts %PDF-, which is JVBERi0 once
     base64-encoded. Renaming a .exe does not get past this. */
  if (!/^JVBERi0/.test(data.replace(/^data:[^,]*,/, ''))) {
    return res.status(400).json({ error: 'That does not look like a PDF.' });
  }
  const raw = data.replace(/^data:[^,]*,/, '');
  const bytes = Math.ceil(raw.length * 3 / 4);
  if (bytes > CMA_MAX_BYTES) {
    return res.status(413).json({ error: 'That PDF is too big — 9MB is the ceiling.' });
  }

  /* Ownership decided here, on the real session, same rule as everywhere else. */
  const lead = await loadOwnLead(sess, b.leadId);
  if (!lead) return res.status(404).json({ error: 'Not your lead, or no longer there.' });

  const id = 'cma_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  const rec = {
    id,
    leadId: lead.id,
    leadName: lead.name || '',
    address: clean(b.address, 140) || 'Your home',
    note: clean(b.note, 400),
    filename: clean(b.filename, 90).replace(/[^A-Za-z0-9._ -]/g, '') || 'report.pdf',
    bytes,
    agentId: sess.agentId,
    agentName: sess.name || '',
    createdAt: new Date().toISOString(),
    opens: [],
  };
  /* ⚠ The file lives under its OWN key prefix. Anything that lists 'cma:' to show the
     agent what has been sent would otherwise drag several megabytes of base64 back on
     every render. */
  const cmaStash = await fileStash('cma', id, raw, 'application/pdf', 'pdf');
  await setSetting('cmafile:' + id, cmaStash.path
    ? { storagePath: cmaStash.path, bytes }
    : { b64: cmaStash.inRow });
  await setSetting('cma:' + id, rec);
  await setSetting('cmaTok:' + cmaToken(id), { id });

  const origin = `${req.protocol}://${req.get('host')}`;
  console.log(`[cma] ${sess.name || sess.agentId} attached "${rec.address}" to ${lead.name || lead.id}`);
  res.json({ ok: true, cma: rec, url: `${origin}/cma/${cmaToken(id)}` });
});

/* ---------- what the seller opens ---------- */
app.get('/cma/:tok', async (req, res, next) => {
  const map = await getSetting('cmaTok:' + String(req.params.tok || '').slice(0, 40));
  if (!map || !map.id) return next();
  const rec = await getSetting('cma:' + map.id);
  if (!rec) return next();

  /* ⚠ Never indexed. This is one seller's valuation of one house, reachable only by
     the token in their email — the same rule the article previews follow. */
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');

  /* Record the open, then score it. Wrapped so a scoring failure cannot stop the
     seller seeing their report — but logged, because a silent failure here means the
     tracking quietly stops being true. */
  try {
    rec.opens = Array.isArray(rec.opens) ? rec.opens : [];
    rec.opens.push({ at: new Date().toISOString(),
      ua: String(req.get('user-agent') || '').slice(0, 120) });
    rec.opens = rec.opens.slice(-50);
    await setSetting('cma:' + map.id, rec);

    const lead = await getSetting('lead:' + rec.leadId);
    if (lead) {
      lead.events = Array.isArray(lead.events) ? lead.events : [];
      lead.events.push({ k: 'cma_open', at: new Date().toISOString(),
        note: rec.address.slice(0, 120) });
      lead.lastActivity = new Date().toISOString();
      const { score, band } = leadScore(lead);
      lead.score = score; lead.band = band.key;
      try { laneApply(lead, Date.now()); } catch (e) {}
      await setSetting('lead:' + rec.leadId, lead);
      console.log(`[cma] ${lead.name || rec.leadId} opened "${rec.address}" `
        + `(${rec.opens.length} time${rec.opens.length === 1 ? '' : 's'})`);
    }
  } catch (e) { console.error('[cma] could not record the open:', e.message); }

  const esc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const origin = `${req.protocol}://${req.get('host')}`;
  const first = String(rec.leadName || '').trim().split(/\s+/)[0] || '';

  res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(rec.address)}</title>
<style>
body{margin:0;background:#FBFAF7;color:#141A3C;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:620px;margin:0 auto;padding:44px 22px 60px}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;font-weight:700}
h1{font-family:Georgia,serif;font-size:30px;line-height:1.2;font-weight:400;margin:12px 0 6px}
.sub{color:#5A6178;margin:0 0 26px;font-size:15px}
.note{background:#fff;border:1px solid rgba(20,26,60,.1);border-left:3px solid #C89B4E;
  border-radius:4px;padding:16px 18px;margin:0 0 26px;font-size:15px;line-height:1.7}
.btn{display:inline-block;background:#171F63;color:#fff;text-decoration:none;
  padding:15px 28px;border-radius:4px;font-weight:700;font-size:15px}
.btn:hover{background:#C89B4E;color:#241A08}
.meta{font-size:13px;color:#7A8199;margin-top:14px}
.ft{margin-top:38px;padding-top:22px;border-top:1px solid rgba(20,26,60,.12);
  font-size:13px;color:#5A6178;line-height:1.7}
.ft strong{color:#141A3C}
</style></head><body><div class="w">
<div class="eb">${esc(BROKERAGE_NAME)}</div>
<h1>${first ? esc(first) + ', here' : 'Here'} is what your home looks like on today's market</h1>
<p class="sub">${esc(rec.address)}</p>
${rec.note ? `<div class="note">${esc(rec.note)}</div>` : ''}
<a class="btn" href="${origin}/cma/${esc(req.params.tok)}/file">Open the report</a>
<div class="meta">PDF &middot; prepared ${esc(new Date(rec.createdAt).toLocaleDateString('en-US',
  { month: 'long', day: 'numeric', year: 'numeric' }))}</div>
<div class="ft">
  Prepared by <strong>${esc(rec.agentName)}</strong>, ${esc(BROKERAGE_NAME)}<br>
  ${esc(BROKERAGE_PHONE)}<br><br>
  Questions about any of it? Reply to the email this came in on, or call.
</div>
</div></body></html>`);
});

/* The file itself. Inline, so it opens in the browser rather than landing in
   downloads where nobody looks at it. */
app.get('/cma/:tok/file', async (req, res, next) => {
  const map = await getSetting('cmaTok:' + String(req.params.tok || '').slice(0, 40));
  if (!map || !map.id) return next();
  const rec = await getSetting('cma:' + map.id);
  const file = await getSetting('cmafile:' + map.id);
  if (!rec || !file) return next();
  const pdf = await fileBytes(file, 'b64');
  if (!pdf) return next();
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');
  res.type('application/pdf');
  res.set('Content-Disposition', `inline; filename="${rec.filename}"`);
  res.send(pdf);
});

/* ---------- what the agent sees ---------- */
app.get('/api/cma', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const leadId = String(req.query.leadId || '').slice(0, 80);
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'cma:%');
    const origin = `${req.protocol}://${req.get('host')}`;
    let rows = (data || []).map(x => x.value).filter(Boolean);
    if (leadId) rows = rows.filter(r => r.leadId === leadId);
    /* Same scoping rule as the lead book: an agent sees what belongs to their people. */
    if (!isStaff(sess)) rows = rows.filter(r => r.agentId === sess.agentId);
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json({ ok: true, cmas: rows.slice(0, 60).map(r => ({
      ...r, url: `${origin}/cma/${cmaToken(r.id)}`, openCount: (r.opens || []).length,
      lastOpen: (r.opens || []).length ? r.opens[r.opens.length - 1].at : null,
    })) });
  } catch (e) {
    console.error('[cma list]', e.message);
    res.status(500).json({ error: 'Could not read those.' });
  }
});

app.delete('/api/cma/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '').slice(0, 80);
  const rec = await getSetting('cma:' + id);
  if (!rec) return res.status(404).json({ error: 'Not there.' });
  if (!isStaff(sess) && rec.agentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not yours to remove.' });
  }
  /* ⚠ setSetting(key, null) is NOT a delete. It upserts a null value, and if the
     value column rejects null the upsert throws, setSetting swallows it and returns
     false, and the row survives untouched — while this route cheerfully reported
     success and the agent watched a removed valuation stay on screen.
     A real delete, with the error actually checked, the way /api/kv/:key does it. */
  const keys = ['cma:' + id, 'cmafile:' + id, 'cmaTok:' + cmaToken(id)];
  /* Read the file row BEFORE the rows go, or the path to the bucket object is gone
     and the PDF is orphaned in the bucket for good. */
  const cmaFileRow = await getSetting('cmafile:' + id);
  try {
    const { error } = await supabase.from(KV_TABLE).delete().in('key', keys);
    if (error) {
      console.error(`[cma] delete FAILED for ${id}:`, error.message);
      return res.status(500).json({ error: 'Could not remove that.' });
    }
    if (cmaFileRow && cmaFileRow.storagePath) await fileDel(cmaFileRow.storagePath);
  } catch (e) {
    console.error(`[cma] delete FAILED for ${id}:`, e.message);
    return res.status(500).json({ error: 'Could not remove that.' });
  }
  console.log(`[cma] ${sess.name || sess.agentId} removed "${rec.address}"`);
  res.json({ ok: true });
});


/* ==================== DELETING A LEAD IS NOT LOSING ONE (server 133) ====================
   ⚠ A lead was deleted by one click on an × and could not be got back. deleteLead()
   called storeDelete('lead:'+id) with no confirmation and no copy kept, and the row
   was gone from the database the moment the mouse came up. Real leads are the only
   irreplaceable thing in here — everything else can be re-entered from a bank
   statement or an MLS feed. A person who filled in a form once will not do it again.

   ⚠ `settings:leadArchive` already EXISTED — named in the admin key blocklist, named
   in the reset groups — and was written by absolutely nothing. Three references, zero
   writes. Same shape as drip.campaignId: it read as a built feature from every angle
   except the one that mattered. This is the half that was missing. */

const LEAD_ARCHIVE_MAX = 300;

app.post('/api/lead/:id/archive', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role === 'admin') {
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  const lead = await loadOwnLead(sess, req.params.id);
  if (!lead) return res.status(404).json({ error: 'Not your lead, or no longer there.' });

  const archive = (await getSetting('settings:leadArchive')) || [];
  const list = Array.isArray(archive) ? archive : [];
  /* The whole record, not a summary. A restore has to give back exactly what was
     there — score, events, quiz answers, drip state — or it is not a restore. */
  list.unshift({
    lead,
    deletedAt: new Date().toISOString(),
    deletedById: sess.agentId,
    deletedByName: sess.name || '',
  });
  /* ⚠ Capped, because this array is read whole. Oldest fall off the end. */
  if (list.length > LEAD_ARCHIVE_MAX) list.length = LEAD_ARCHIVE_MAX;

  /* ⚠ The copy is written BEFORE the original is removed. The other order loses the
     lead outright if the archive write fails — which, given setSetting used to return
     true on failed writes, is not hypothetical. mustSet answers 500 and stops. */
  if (!await mustSet(res, 'settings:leadArchive', list)) return;

  const { error } = await supabase.from(KV_TABLE).delete().eq('key', 'lead:' + lead.id);
  if (error) {
    console.error(`[lead archive] delete FAILED for ${lead.id}:`, error.message);
    return res.status(500).json({ error: 'Could not remove that. Nothing was lost.' });
  }
  console.log(`[lead archive] ${sess.name || sess.agentId} deleted "${lead.name || lead.id}" — recoverable`);
  res.json({ ok: true, id: lead.id, name: lead.name || '' });
});

app.get('/api/lead/archive', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role === 'admin') {
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  const archive = (await getSetting('settings:leadArchive')) || [];
  let rows = Array.isArray(archive) ? archive : [];
  /* Same scoping as the lead book: an agent sees what was theirs. */
  if (!isStaff(sess)) rows = rows.filter(r => r.lead && r.lead.assignedAgentId === sess.agentId);
  res.json({ ok: true, deleted: rows.slice(0, 100).map(r => ({
    id: r.lead ? r.lead.id : '',
    name: (r.lead && r.lead.name) || '',
    email: (r.lead && r.lead.email) || '',
    phone: (r.lead && r.lead.phone) || '',
    source: (r.lead && r.lead.source) || '',
    createdAt: (r.lead && r.lead.createdAt) || '',
    deletedAt: r.deletedAt, deletedByName: r.deletedByName || '',
  })) });
});

app.post('/api/lead/restore/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  if (sess.role === 'admin') {
    return res.status(403).json({ error: 'Leads are not available to admin accounts.' });
  }
  const id = String(req.params.id || '').slice(0, 80);
  const archive = (await getSetting('settings:leadArchive')) || [];
  const list = Array.isArray(archive) ? archive : [];
  const at = list.findIndex(r => r.lead && r.lead.id === id);
  if (at < 0) return res.status(404).json({ error: 'That is not in the deleted list.' });

  const entry = list[at];
  if (!isStaff(sess) && entry.lead.assignedAgentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not yours to restore.' });
  }
  /* ⚠ Never overwrite a live record. If something now occupies that key — a
     re-submission from the same person, most likely — the restore stops rather than
     silently replacing whatever is there with an older copy. */
  const existing = await getSetting('lead:' + id);
  if (existing) {
    return res.status(409).json({ error: 'A lead with that id is already back in the list.' });
  }

  /* Lead first, then the archive entry. If the second write fails the worst case is a
     duplicate row in the deleted list, which is visible and harmless. The other order
     can lose the record entirely. */
  if (!await mustSet(res, 'lead:' + id, entry.lead)) return;
  list.splice(at, 1);
  await setSetting('settings:leadArchive', list);

  console.log(`[lead archive] ${sess.name || sess.agentId} restored "${entry.lead.name || id}"`);
  res.json({ ok: true, lead: entry.lead });
});

/* ==================== RECEIPTS ON EXPENSES (server 132) ====================
   An expense with no receipt is a number the accountant has to take on faith. This
   attaches the paper — a PDF from a vendor, or far more often a photograph of a
   till receipt taken in a truck.

   ⚠ THE FILE DOES NOT GO ON THE EXPENSE ROW. Every expense in the brokerage lives in
   ONE array under settings:expenses, and that array is read whole on every render of
   the expenses screen, every print, and the year-end package. Putting base64 in it
   would mean a year of receipts is dragged down the wire to draw a table of numbers.
   Each file gets its own receipt:<id> key. The row carries an id, a filename and a
   byte count — enough to draw a link, and nothing more.

   ⚠ Photographs, not just PDFs. Agents scan receipts with a phone, so JPEG and PNG
   are first-class here. HEIC is refused BY NAME with an instruction, because an
   iPhone shooting in High Efficiency produces a file no browser will render and
   "that did not work" is a useless thing to tell somebody standing in a parking lot. */

/* ==================== DOCUMENTS (server v211) ====================
   ⚠ WHY THIS EXISTS. Deal attachments were stored as base64 INSIDE the deal
   record — six files at 4MB each, up to 24MB in one row, read back in full every
   time that deal was opened. On a phone on a car park's worth of signal, that is
   a deal that will not load. Receipts and CMA PDFs each got their own row with a
   size guard; deal files never did.

   Each document is now its own row, and the thing it belongs to stores only a
   reference: id, name, type, size. Opening a deal reads kilobytes.

   ⚠ OWNERSHIP IS ON THE DOCUMENT, unlike receipts, where it is read from the
   expense that points at it. A document can hang off a deal, a lead, or nothing
   yet, so there is no single ledger to ask — the owner is recorded here and
   checked on every read.

   ⚠ THE BYTES DECIDE THE TYPE, never the filename. Same sniff the receipts use,
   widened for the formats a phone camera actually produces. */
const DOC_MAX_BYTES = 9 * 1024 * 1024;    // ~12MB base64, under the 14mb json ceiling
const DOC_MAX_PER_OWNER = 40;

const DOC_TYPES = [
  { test: /^JVBERi0/,            mime: 'application/pdf', ext: 'pdf' },   // %PDF-
  { test: /^\/9j\//,             mime: 'image/jpeg',      ext: 'jpg' },   // FF D8 FF
  { test: /^iVBORw0KGgo/,        mime: 'image/png',       ext: 'png' },   // \x89PNG
  { test: /^UklGR/,              mime: 'image/webp',      ext: 'webp' },  // RIFF....WEBP
  { test: /^R0lGOD/,             mime: 'image/gif',       ext: 'gif' },
];

/* ⚠ HEIC IS DETECTED FROM THE BYTES, not the extension. An iPhone shooting in
   High Efficiency uploads a file no browser will render, and half the time it
   arrives named .jpg from a share sheet. The ftyp box sits at byte 4, which is
   base64 offset 8 — so the check is on the decoded header, not the string. */
function docSniff(raw) {
  const hit = DOC_TYPES.find(t => t.test.test(raw));
  if (hit) return hit;
  try {
    const head = Buffer.from(raw.slice(0, 64), 'base64');
    const brand = head.slice(4, 12).toString('latin1');
    if (/^ftyp(heic|heix|hevc|heim|heis|hevm|mif1|msf1)/.test(brand)) {
      return { heic: true };
    }
  } catch (e) { /* unreadable header: falls through to "not a type we take" */ }
  return null;
}

function docKey(id) { return 'doc:' + String(id || '').slice(0, 80); }

/* ⚠ AN <img> TAG CANNOT SEND AN AUTHORIZATION HEADER. Sessions here are Bearer
   tokens, which JavaScript attaches to fetch() calls — but a thumbnail is an
   <img src>, and a PDF opened in a new tab is a navigation. Neither carries the
   header, so both came back 401 and every thumbnail was a broken image.

   So a document URL carries its own short-lived pass: the id, an expiry, and an
   HMAC of both. Unguessable without the secret, dead after two hours, and only
   ever handed to somebody who already passed the ownership check on the listing.
   A link that leaks stops working the same afternoon.

   ⚠ Falls back to the session when no pass is present, so a direct fetch() with
   the header still works exactly as before. */
const DOC_PASS_TTL_MS = 2 * 60 * 60 * 1000;
const DOC_PASS_SECRET = process.env.HR_ENCRYPTION_KEY
  || process.env.SUPABASE_SERVICE_KEY || process.env.BROKER_SETUP_KEY || 'avani-doc-pass';

function docPass(id, until) {
  const exp = until || (Date.now() + DOC_PASS_TTL_MS);
  const sig = crypto.createHmac('sha256', DOC_PASS_SECRET)
    .update(String(id) + '.' + exp).digest('hex').slice(0, 24);
  return exp + '.' + sig;
}

function docPassValid(id, pass) {
  const p = String(pass || '');
  const i = p.indexOf('.');
  if (i < 1) return false;
  const exp = Number(p.slice(0, i));
  if (!isFinite(exp) || exp < Date.now()) return false;
  const want = docPass(id, exp);
  /* Constant time, so the signature cannot be guessed a character at a time. */
  const a = Buffer.from(p), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* An agent sees their own; staff see everything, the same rule as deals. */
function docMayTouch(sess, rec) {
  if (!rec) return false;
  return isStaff(sess) || rec.agentId === sess.agentId;
}

app.post('/api/docs', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');

  const b = req.body || {};
  const owner = String(b.owner || '').slice(0, 90);     // 'deal:123', 'lead:abc', or ''
  const data  = String(b.dataBase64 || '');
  const name  = String(b.filename || '').slice(0, 120);
  if (!data) return res.status(400).json({ error: 'No file came through.' });

  const raw = data.replace(/^data:[^,]*,/, '');
  const bytes = Math.ceil(raw.length * 3 / 4);
  if (bytes > DOC_MAX_BYTES) {
    return res.status(413).json({
      error: `That file is ${(bytes / 1048576).toFixed(1)}MB. Nine is the ceiling — ` +
             'photograph the page rather than scanning it at full resolution.' });
  }

  const kind = docSniff(raw);
  if (kind && kind.heic) {
    return res.status(415).json({ error:
      'That is an iPhone HEIC photo, which browsers cannot display. On the phone: ' +
      'Settings → Camera → Formats → Most Compatible, then retake it. Or open the ' +
      'photo, tap Edit and then Done, which saves a copy every browser can read.',
      heic: true });
  }
  if (!kind) {
    return res.status(415).json({ error: 'That is not a PDF or an image we can display.' });
  }

  if (owner) {
    const existing = await docsFor(owner);
    if (existing.length >= DOC_MAX_PER_OWNER) {
      return res.status(409).json({ error: `That already has ${DOC_MAX_PER_OWNER} documents on it.` });
    }
  }

  const id = 'doc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const rec = {
    id, owner, name: name || ('document.' + kind.ext),
    type: kind.mime, ext: kind.ext, bytes,
    agentId: sess.agentId, agentName: sess.name || '',
    uploadedAt: new Date().toISOString(),
  };
  /* The file goes in the bucket and the row keeps the facts about it. If the bucket
     cannot be reached the raw base64 goes back in the row so the agent is not
     stopped — counted and logged, never silent. */
  const stash = await fileStash('docs', id, raw, kind.mime, kind.ext);
  if (stash.path) rec.storagePath = stash.path;
  else rec.dataBase64 = 'data:' + kind.mime + ';base64,' + stash.inRow;
  const ok = await setSetting(docKey(id), rec);
  if (ok === false) return res.status(500).json({ error: 'That did not save.' });

  console.log(`[docs] ${sess.name || sess.agentId} added ${rec.name} (${(bytes/1024).toFixed(0)}KB) to ${owner || 'nothing'}`);
  /* ⚠ The bytes are NOT echoed back. The browser already has the file it just
     sent; returning it doubles the response for nothing. */
  res.json({ ok: true, doc: docMeta(rec) });
});

/* What a list needs: everything except the file itself, plus a URL that an
   <img> or a new tab can actually open. */
function docMeta(rec) {
  if (!rec) return null;
  const { dataBase64, ...meta } = rec;
  meta.url = '/api/docs/' + rec.id + '?p=' + docPass(rec.id);
  return meta;
}

async function docsFor(owner) {
  if (!owner || !supabase) return [];
  try {
    const { data } = await supabase.from(KV_TABLE).select('key,value').ilike('key', 'doc:%');
    return (data || []).map(r => r.value).filter(v => v && v.owner === owner);
  } catch (e) {
    console.error('[docs] list failed:', e.message);
    return [];
  }
}

app.get('/api/docs', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  res.set('Cache-Control', 'no-store');
  const owner = String(req.query.owner || '').slice(0, 90);
  if (!owner) return res.status(400).json({ error: 'Which record?' });
  const all = await docsFor(owner);
  const mine = all.filter(d => docMayTouch(sess, d));
  mine.sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));
  res.json({ ok: true, owner, docs: mine.map(docMeta) });
});

/* ⚠ Served as the FILE, not as JSON wrapping base64. A browser can then show a
   PDF in its own viewer and an image inline, and the phone can hand it to
   whatever app the agent wants to send it with. */
app.get('/api/docs/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const id = String(req.params.id || '');
  const pass = String(req.query.p || '');

  /* The pass first, because that is what an <img> or a new tab can send. */
  if (pass) {
    if (!docPassValid(id, pass)) {
      return res.status(403).json({ error: 'That link has expired. Reopen the record.' });
    }
  } else {
    const sess = await requireSession(req, res); if (!sess) return;
    const owned = await getSetting(docKey(id));
    if (!owned) return res.status(404).json({ error: 'That document is not here.' });
    if (!docMayTouch(sess, owned)) return res.status(403).json({ error: 'That is not yours.' });
  }

  const rec = await getSetting(docKey(id));
  if (!rec) return res.status(404).json({ error: 'That document is not here.' });

  /* Bucket first, then the base64 a row keeps until it is migrated. */
  const buf = await fileBytes(rec, 'dataBase64');
  /* ⚠ Answer honestly. Sending a zero-length 200 would show the agent a broken
     image and tell them nothing about why. */
  if (!buf) return res.status(404).json({ error: 'That file could not be read. Tell your broker.' });
  res.set('Content-Type', rec.type || 'application/octet-stream');
  res.set('Cache-Control', 'private, max-age=600');
  /* inline so a phone previews it; the filename is still right if they save it */
  res.set('Content-Disposition',
    `inline; filename="${String(rec.name || 'document').replace(/[^\w.\- ]+/g, '_')}"`);
  res.send(buf);
});

app.delete('/api/docs/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const key = docKey(req.params.id);
  const rec = await getSetting(key);
  if (!rec) return res.json({ ok: true });
  if (!docMayTouch(sess, rec)) return res.status(403).json({ error: 'That is not yours.' });
  await delSetting(key);
  if (rec.storagePath) await fileDel(rec.storagePath);
  console.log(`[docs] ${sess.name || sess.agentId} deleted ${rec.name}`);
  res.json({ ok: true });
});

const RECEIPT_MAX_BYTES = 9 * 1024 * 1024;   // ~12MB base64, under the 14mb json ceiling

/* ⚠ The bytes decide the type, not the file name. Renaming a .exe to .pdf gets you
   nowhere. Each entry is the base64 prefix a file of that type always starts with. */
const RECEIPT_TYPES = [
  { test: /^JVBERi0/,      mime: 'application/pdf', ext: 'pdf' },   // %PDF-
  { test: /^\/9j\//,       mime: 'image/jpeg',      ext: 'jpg' },   // FF D8 FF
  { test: /^iVBORw0KGgo/,  mime: 'image/png',       ext: 'png' },   // \x89PNG\r\n
];

function receiptSniff(raw) {
  return RECEIPT_TYPES.find(t => t.test.test(raw)) || null;
}

/* Who is allowed to touch this receipt. Ownership is not stored on the blob — it is
   read from the expense row that points at it, so it can never drift out of step with
   the ledger. Staff see everything, the way they do with deals and commissions. */
async function receiptOwner(id) {
  const list = await getSetting('settings:expenses');
  if (!Array.isArray(list)) return null;
  return list.find(e => e && e.receipt && e.receipt.id === id) || null;
}

app.post('/api/receipt', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;

  const b = req.body || {};
  const expenseId = String(b.expenseId || '').slice(0, 80);
  const data = String(b.dataBase64 || '');
  if (!expenseId) return res.status(400).json({ error: 'No expense was named.' });
  if (!data) return res.status(400).json({ error: 'No file came through.' });

  const raw = data.replace(/^data:[^,]*,/, '');
  const name = String(b.filename || '').slice(0, 90);

  const kind = receiptSniff(raw);
  if (!kind) {
    if (/\.heic$|\.heif$/i.test(name)) {
      return res.status(400).json({ error:
        'That is an iPhone HEIC photo, which browsers cannot display. On the phone: ' +
        'Settings \u2192 Camera \u2192 Formats \u2192 Most Compatible, then retake it. Or open the ' +
        'photo, tap Edit and Done, which saves a JPEG copy.' });
    }
    return res.status(400).json({ error:
      'That is not a PDF, a JPEG or a PNG. A photo of the receipt is fine.' });
  }

  const bytes = Math.ceil(raw.length * 3 / 4);
  if (bytes > RECEIPT_MAX_BYTES) {
    return res.status(413).json({ error: 'That file is too big — 9MB is the ceiling.' });
  }

  const list = await getSetting('settings:expenses');
  if (!Array.isArray(list)) return res.status(404).json({ error: 'No expenses to attach to.' });
  const row = list.find(e => e && e.id === expenseId);
  if (!row) return res.status(404).json({ error: 'That expense is no longer there.' });
  if (!isStaff(sess) && row.agentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not your expense.' });
  }

  const id = 'rcp_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
  const filename = (name.replace(/[^A-Za-z0-9._ -]/g, '') || ('receipt.' + kind.ext));

  /* ⚠ The blob first. If the row is written first and the blob write then fails, the
     screen shows a receipt link pointing at nothing. This way the worst case is an
     unreferenced blob, which the reset sweep collects. */
  const rStash = await fileStash('receipts', id, raw, kind.mime, kind.ext);
  if (!await mustSet(res, 'receipt:' + id, rStash.path
    ? { storagePath: rStash.path, mime: kind.mime }
    : { b64: rStash.inRow, mime: kind.mime })) return;

  /* ⚠ Replacing an existing receipt removes the old blob. Otherwise re-photographing a
     blurry receipt leaves the blurry one in the database for ever. */
  const previous = row.receipt && row.receipt.id;

  row.receipt = { id, filename, bytes, mime: kind.mime,
                  uploadedAt: new Date().toISOString(),
                  byId: sess.agentId, byName: sess.name || '' };

  if (!await mustSet(res, 'settings:expenses', list)) {
    await delSetting('receipt:' + id);
    return;
  }
  if (previous && previous !== id) await delSetting('receipt:' + previous);

  console.log(`[receipt] ${sess.name || sess.agentId} attached ${filename} ` +
              `(${Math.round(bytes / 1024)}kb ${kind.mime}) to expense ${expenseId}`);
  res.json({ ok: true, receipt: row.receipt });
});

/* The file itself. Inline, so it opens rather than landing in downloads where nobody
   looks at it. Behind a session — unlike a CMA, which is deliberately reachable by an
   unauthenticated seller holding a token, a receipt is internal and has no such need. */
app.get('/api/receipt/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '').slice(0, 80);

  const row = await receiptOwner(id);
  if (!row) return res.status(404).json({ error: 'Not there.' });
  if (!isStaff(sess) && row.agentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not yours.' });
  }
  const file = await getSetting('receipt:' + id);
  const bytes = await fileBytes(file, 'b64');
  if (!bytes) return res.status(404).json({ error: 'The file is missing.' });

  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');
  res.type(file.mime || 'application/octet-stream');
  res.set('Content-Disposition',
    `inline; filename="${(row.receipt.filename || 'receipt').replace(/["\\]/g, '')}"`);
  res.send(bytes);
});

app.delete('/api/receipt/:id', async (req, res) => {
  if (!requireSupabase(res)) return;
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '').slice(0, 80);

  const list = await getSetting('settings:expenses');
  if (!Array.isArray(list)) return res.status(404).json({ error: 'Not there.' });
  const row = list.find(e => e && e.receipt && e.receipt.id === id);
  if (!row) return res.status(404).json({ error: 'Not there.' });
  if (!isStaff(sess) && row.agentId !== sess.agentId) {
    return res.status(403).json({ error: 'Not yours to remove.' });
  }

  const was = row.receipt.filename;
  const receiptRow = await getSetting('receipt:' + id);
  delete row.receipt;
  if (!await mustSet(res, 'settings:expenses', list)) return;
  /* A real delete, checked. setSetting(key, null) upserts a null and leaves the row. */
  await delSetting('receipt:' + id);
  if (receiptRow && receiptRow.storagePath) await fileDel(receiptRow.storagePath);

  console.log(`[receipt] ${sess.name || sess.agentId} removed ${was} from expense ${row.id}`);
  res.json({ ok: true });
});

/* ---------- the application, with one listing's tags in its head ----------
   ⚠ A shared link has two audiences with opposite needs. A person wants the real
   site: every photo, swipe, full screen, the map, favourites, the lot. A crawler
   wants a small document with Open Graph tags and runs no JavaScript. Serving
   one page to both is what produced a reduced listing for everybody.

   So the app's own index.html is served, with the generic site-wide head tags
   swapped for this listing's. Nothing is rebuilt: it IS the site, and it opens
   the listing on arrival.

   The file is read once and cached by mtime. It is 1.9MB; reading it per request
   would be absurd, and never re-reading it would mean a deploy did not take
   effect until a restart — the exact trap that cost a day in November. */
let _shellCache = { mtime: 0, html: '' };

function loadAppShell() {
  const file = path.join(__dirname, 'public', 'index.html');
  try {
    const st = fs.statSync(file);
    if (_shellCache.html && _shellCache.mtime === st.mtimeMs) return _shellCache.html;
    const html = fs.readFileSync(file, 'utf8');
    _shellCache = { mtime: st.mtimeMs, html };
    return html;
  } catch (e) {
    console.error('[shell] could not read index.html:', e.message);
    return '';
  }
}

async function listingAppShell({ origin, key, agent, back, title, desc, image, canon, lite }) {
  let html = loadAppShell();
  if (!html) return '';
  const e = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /* Replace by attribute, not by position: the head changes as the site changes,
     and a replacement keyed to line order would silently stop matching. */
  const swap = (re, to) => { html = html.replace(re, to); };
  swap(/<title>[\s\S]*?<\/title>/i, `<title>${e(title)}</title>`);
  swap(/<meta name="description" content="[^"]*">/i,
       `<meta name="description" content="${e(desc)}">`);
  swap(/<link rel="canonical" href="[^"]*">/i, `<link rel="canonical" href="${e(canon)}">`);
  swap(/<meta property="og:title" content="[^"]*">/i,
       `<meta property="og:title" content="${e(title)}">`);
  swap(/<meta property="og:description" content="[^"]*">/i,
       `<meta property="og:description" content="${e(desc)}">`);
  swap(/<meta property="og:url" content="[^"]*">/i,
       `<meta property="og:url" content="${e(canon)}">`);
  if (image) {
    swap(/<meta property="og:image" content="[^"]*">/i,
         `<meta property="og:image" content="${e(image)}">`);
    swap(/<meta name="twitter:card" content="[^"]*">/i,
         `<meta name="twitter:card" content="summary_large_image">`);
  }
  /* ⚠ Listings belong to the MLS and come and go; agent pages are what this site
     wants indexed. The simplified page was noindex,follow and that does not
     change just because the page got better. */
  swap(/<meta name="robots" content="[^"]*">/i,
       `<meta name="robots" content="noindex,follow">`);

  /* What the app reads on arrival so it can open this listing without the
     visitor searching for it or pressing anything. */
  const boot = `<script>window.__OPEN_LISTING=${JSON.stringify({
    key: String(key), agent: String(agent || ''),
    /* The list this listing was opened from, so the app can offer the way back
       to the other homes instead of leaving the visitor on the search page. */
    list: back && back.id ? String(back.id) : '',
    listFrom: back && back.from ? String(back.from) : '',
  })};</script>`;


  /* ⚠ ONE SPLICE, ANCHORED ON STRUCTURE, NOT ON THE FIRST TEXT THAT LOOKS LIKE A
     TAG. Both of these were plain replaces against the first match anywhere in
     the document, and index.html is two megabytes of markup, CSS and script —
     any comment or string that spells out a closing head tag or an opening body
     tag was a decoy. One CSS comment mentioning them put the boot script and the
     no-script fallback into the middle of the stylesheet: the injected style
     element closed the page's own one early, every rule after it stopped
     existing, and window.__OPEN_LISTING never ran, so a shared listing opened to
     a half-styled page that never opened the home. Nothing in the file connected
     the two.
     A closing head tag followed by an opening body tag, with only whitespace
     between, occurs once and is the real boundary.

     ⚠ With scripting off, a 1.9MB application renders nothing at all. The
     simplified page's body goes in as the fallback, so the listing, its photo,
     its details, the disclaimer and a way to make contact are all still there. */
  let noscript = '';
  if (lite) {
    const liteBody = (lite.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [])[1] || '';
    const liteStyles = (lite.match(/<style>([\s\S]*?)<\/style>/i) || [])[1] || '';
    if (liteBody) noscript = `<noscript><style>${liteStyles}</style>${liteBody}</noscript>`;
  }

  const split = /<\/head\s*>(\s*)<body([^>]*)>/i.exec(html);
  if (split) {
    html = html.slice(0, split.index)
         + boot + '</head>' + split[1] + `<body${split[2]}>` + noscript
         + html.slice(split.index + split[0].length);
  } else {
    /* A shell without that boundary is not one we recognise; the boot script
       still has to get in, so fall back to the end of the document. */
    console.warn('[shell] no </head><body> boundary found — appending instead');
    html = html.replace(/<\/body>/i, noscript + '</body>').replace(/<\/html>/i, boot + '</html>');
  }

  return html;
}

/* ============ SHARING A LISTING (server 126, rebuilt in server v225) ============
   v225: the page a shared link opened was a stub — address, price, three facts and
   the description chopped at 900 characters mid-sentence, under the wrong
   disclaimer. It now opens the way the MLS detail view does: status and list date,
   price with any reduction against OriginalListPrice, a facts grid built only from
   fields the feed actually returned, and the full public description.

   ⚠ The share buttons sent `/?listing=KEY` — the app shell with a query string. A
   social crawler does not run JavaScript, so Facebook fetched that, found the site's
   generic tags, and rendered a grey box reading "bamacoast.com". No address, no price,
   no photo. Sharing a listing produced a post nobody would click.

   Anything meant to be shared has to be a real page the server renders, with its own
   og:title, og:description and og:image. Same lesson as the article pages.

   ⚠ noindex on purpose. Whether every listing in the feed should become an indexable
   page on this domain is an IDX question for Baldwin REALTORS, not one to answer by
   accident while fixing a share button. Crawlers read og: tags regardless of
   noindex, so sharing works either way. */
app.get('/listing/:key', async (req, res, next) => {
  const key = String(req.params.key || '').slice(0, 60);
  if (!key) return next();
  const origin = `${req.protocol}://${req.get('host')}`;
  const who = String(req.query.agent || '').slice(0, 60).replace(/[^a-z0-9-]/gi, '');

  let r;
  try {
    const esc = key.replace(/'/g, "''");
    r = await mlsFindByKey(esc);
    /* ⚠ ACTIVE_ONLY used to be part of the filter, so an off-market listing came
       back as "not found" and fell through to the redirect below. Same outcome,
       reached differently: the lookup is status-blind across feeds, and the status
       is checked here.
       ⚠ Exact match, not a prefix: 'Active Under Contract' also begins with
       'Active' and did NOT satisfy the old filter. */
    /* ⚠ Was `!== 'Active'`, so sharing a listing that had gone under contract or
       pending sent every recipient to the search page instead of the home they
       were sent. The public side already shows Active, Active Under Contract,
       Pending and Closed; a share link now follows the same rule rather than a
       stricter one of its own. Off-market statuses still fall through. */
    if (r && !publicStatus(r.StandardStatus)) r = null;
  } catch (e) {
    console.error('[listing share] feed:', e.message);
    return next();
  }
  /* Gone off market between the post and the click — which is normal, and better
     handled by sending them to the search than by a dead page. */
  if (!r) return res.redirect(302, origin + '/#listings');

  const e = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const price = r.ListPrice ? '$' + Number(r.ListPrice).toLocaleString() : 'Price on request';
  /* ⚠ UnparsedAddress on this feed already ends with the city, state and ZIP, so
     appending City produced "2400 Callaway Road, Gulf Shores AL 36542, Gulf
     Shores" as the title of every share. Only add the city when it is missing. */
  const ua = String(r.UnparsedAddress || '').trim();
  const cityName = String(r.City || '').trim();
  const hasCity = cityName &&
    new RegExp('\\b' + cityName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(ua);
  const addr = (cityName && !hasCity) ? [ua, cityName].filter(Boolean).join(', ') : (ua || cityName);
  const bits  = [
    r.BedroomsTotal ? r.BedroomsTotal + ' bd' : '',
    r.BathroomsTotalInteger ? r.BathroomsTotalInteger + ' ba' : '',
    r.LivingArea ? Number(r.LivingArea).toLocaleString() + ' sq ft' : '',
  ].filter(Boolean).join(' \u00b7 ');
  const img = listingPhotoUrl(r, origin);
  const credit = listingCredit(r);
  const remarks = String(r.PublicRemarks || '').replace(/[ \t]+/g, ' ').trim();

  /* ⚠ A bare slice cut mid-word: the preview under a shared link read
     "...Picture slow mornings in a rocking ch". Cut at the last space instead and
     mark it as cut. The page itself now shows the description in full — only
     og:description has a platform limit worth respecting. */
  const clip = (s, n) => {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    if (s.length <= n) return s;
    const cut = s.slice(0, n - 1);
    const sp = cut.lastIndexOf(' ');
    return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.—-]+$/, '') + '…';
  };
  const desc = clip([price, bits, remarks].filter(Boolean).join(' — '), 300);

  /* What the MLS detail view leads with, built only from fields the feed actually
     returned. A label with nothing behind it is worse than no label, so a row
     appears only when there is a value for it. */
  const moneyFmt = v => '$' + Number(v).toLocaleString();
  const yesNo = v => (v === true || v === 'true' ? 'Yes'
                    : v === false || v === 'false' ? 'No' : '');
  const factRows = [
    ['MLS ID',            r.ListingId],
    ['Days on market',    r.DaysOnMarket],
    ['Property type',     r.PropertyType],
    ['Property sub type', r.PropertySubType],
    ['Subdivision',       r.SubdivisionName],
    ['Apx living area',   r.LivingArea ? Number(r.LivingArea).toLocaleString() + ' sq ft' : ''],
    ['Bedrooms',          r.BedroomsTotal],
    ['Full bathrooms',    r.BathroomsFull != null ? r.BathroomsFull : r.BathroomsTotalInteger],
    ['Half bathrooms',    r.BathroomsHalf],
    ['HOA?',              r.AssociationYN != null ? yesNo(r.AssociationYN) : ''],
    ['HOA fee',           Number(r.AssociationFee) > 0 ? moneyFmt(r.AssociationFee) : ''],
    ['Year built',        r.YearBuilt],
    ['Lot size',          Number(r.LotSizeAcres) > 0
                            ? Number(r.LotSizeAcres).toFixed(2) + ' acres' : ''],
    ['Stories',           r.StoriesTotal],
    ['Garage spaces',     Number(r.GarageSpaces) > 0 ? r.GarageSpaces : ''],
    ['Waterfront',        r.WaterfrontYN != null ? yesNo(r.WaterfrontYN) : ''],
    ['Elementary school', r.ElementarySchool],
    ['Middle school',     r.MiddleOrJuniorSchool || r.MiddleSchool],
    ['High school',       r.HighSchool],
  ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');

  /* "$335,000  -$15K  -4.3%" is the first thing his MLS shows, and on a shared
     listing a price cut is the most persuasive fact on the page.
     OriginalListPrice is already in the feed, so it costs nothing to say it. */
  const origPrice = Number(r.OriginalListPrice) || 0, listPrice = Number(r.ListPrice) || 0;
  const cutAmt = origPrice > listPrice && listPrice > 0 ? origPrice - listPrice : 0;
  const cutPct = cutAmt ? (cutAmt / origPrice * 100).toFixed(1) : '';
  const cutTxt = cutAmt
    ? '−' + (cutAmt >= 1000 ? '$' + Math.round(cutAmt / 1000) + 'K' : moneyFmt(cutAmt))
      + '  −' + cutPct + '%'
    : '';

  const status = String(r.StandardStatus || '').trim();
  /* Date-only strings are UTC midnight; reading them in local time prints the
     day before. Same trap the prospecting panel hit. */
  const onMkt = r.OnMarketDate ? new Date(r.OnMarketDate) : null;
  const listedTxt = onMkt && !isNaN(onMkt)
    ? onMkt.toLocaleDateString('en-US',
        { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    : '';

  /* Every photo the feed gave us, not just the first. "See the photos" was a
     promise this page never kept. */
  const photos = (() => {
    const out = [];
    const m = Array.isArray(r && r.Media) ? r.Media : [];
    for (const item of m) {
      if (!item) continue;
      const u = typeof item === 'string' ? item
        : (item.MediaURL || item.MediaUrl || item.Uri1600 || item.Uri1024
           || item.Uri800 || item.Uri640 || item.url || '');
      if (u && /^https?:/i.test(u) && !out.includes(u)) out.push(u);
      if (out.length >= 9) break;
    }
    if (!out.length && img) out.push(img);
    return out;
  })();

  /* Whose link was this? The share carries ?agent=<slug>, and the person who
     sent it is the person the recipient should be able to reach. */
  const sharedBy = await agentBySlugFull(String(req.query.agent || '').trim());

  /* ⚠ THE WAY BACK TO A SHARED LIST. A link from /list/<id> carries list=<id>,
     and without it this page is a dead end: the listing opens over the whole
     site, and the set of homes the visitor was actually sent is gone. One KV
     read, only when the parameter is there, only to learn whose list it was —
     the count is deliberately not used, because a home that sold since the list
     was sent is dropped from the page and a stated number would then be wrong.
     A bad or expired id leaves `back` null and the page behaves as before. */
  const listId = listIdOk(req.query.list) ? String(req.query.list) : '';
  let back = null;
  if (listId) {
    try {
      const lrec = await getSetting(LIST_KEY(listId));
      if (lrec && Array.isArray(lrec.keys)) {
        back = { id: listId, from: String(lrec.agentName || '').slice(0, 60) };
      }
    } catch (err) { console.warn('[listing share] list lookup:', err.message); }
  }

  const canon = `${origin}/listing/${encodeURIComponent(r.ListingKey || key)}`
    + (who ? `?agent=${encodeURIComponent(who)}` : '');
  const into = `${origin}/?listing=${encodeURIComponent(r.ListingKey || key)}`
    + (who ? `&agent=${encodeURIComponent(who)}` : '');

  console.log(`[listing share] ${addr} viewed${who ? ' via ' + who : ''}`);

  res.set('Cache-Control', 'public, max-age=600');

  /* ⚠ A PERSON GETS THE REAL SITE. A CRAWLER GETS THIS PAGE.
     Until now everyone landed on the simplified page below: eight photos, no
     swipe, no full screen, no map, no favourites — a different, poorer listing
     than the same home opened from the search. Nobody wants a reduced listing
     because they arrived from Facebook.

     So a person is served the application itself with this listing's Open Graph
     tags written into the head, and it opens the listing on arrival. The page
     below is kept for crawlers, because Facebook and friends run no JavaScript
     and need a small, fast document to read a preview out of — and it doubles as
     the <noscript> fallback inside the shell. One experience for people; a
     preview document for machines. */
  const lite = litePage();
  if (CRAWLER_UA_PATTERN.test(req.headers['user-agent'] || '')) return res.type('html').send(lite);

  const shell = await listingAppShell({
    origin, key: r.ListingKey || key, agent: who, back,
    title: `${addr} — ${price}`, desc, image: img, canon, lite,
  });
  if (shell) return res.type('html').send(shell);
  /* If the shell cannot be read for any reason, the simplified page is still a
     working listing rather than an error. */
  return res.type('html').send(lite);

  function litePage() { return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,follow">
<title>${e(addr)} — ${e(price)}</title>
<meta name="description" content="${e(desc)}">
<link rel="canonical" href="${e(canon)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${e(BROKERAGE_NAME)}">
<meta property="og:title" content="${e(addr)} — ${e(price)}">
<meta property="og:description" content="${e(desc)}">
<meta property="og:url" content="${e(canon)}">
${img ? `<meta property="og:image" content="${e(img)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="800">` : ''}
<meta name="twitter:card" content="${img ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${e(addr)} — ${e(price)}">
<meta name="twitter:description" content="${e(desc)}">
${img ? `<meta name="twitter:image" content="${e(img)}">` : ''}
<style>
body{margin:0;background:#FBFAF7;color:#141A3C;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:720px;margin:0 auto;padding:30px 20px 60px}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;font-weight:700}
.hero{width:100%;border-radius:7px;display:block;margin:14px 0 20px;background:#E9E7DF}
h1{font-family:Georgia,serif;font-size:31px;line-height:1.2;font-weight:400;margin:0 0 4px}
.pr{font-family:Georgia,serif;font-size:27px;color:#171F63;margin:0 0 6px}
.bits{font-size:15px;color:#5A6178;margin:0 0 20px}
.rm{font-size:15px;line-height:1.75;margin:0 0 24px;white-space:pre-line}
.btn{display:inline-block;background:#171F63;color:#fff;text-decoration:none;
  padding:15px 28px;border-radius:4px;font-weight:700;font-size:15px}
.btn:hover{background:#C89B4E;color:#241A08}
.cr{font-size:12.5px;color:#7A8199;margin-top:22px;padding-top:16px;
  border-top:1px solid rgba(20,26,60,.12)}
.ft{font-size:13px;color:#5A6178;margin-top:8px;line-height:1.7}
.sh{display:flex;flex-wrap:wrap;align-items:center;gap:9px;margin:22px 0 0;padding-top:18px;border-top:1px solid rgba(20,26,60,.12)}
.sh-h{font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:#5A6178;margin-right:3px}
.sh a,.sh button{display:inline-block;font-size:13px;font-family:inherit;color:#171F63;background:#fff;border:1px solid rgba(20,26,60,.22);border-radius:3px;padding:8px 13px;text-decoration:none;cursor:pointer}
.sh a:hover,.sh button:hover{background:#171F63;color:#fff;border-color:#171F63}
.gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:0 0 26px}
.gal img{width:100%;height:120px;object-fit:cover;border-radius:2px;background:#E8EEF2}
.ask{background:#fff;border:1px solid rgba(20,26,60,.14);border-radius:4px;padding:22px;margin:0 0 20px}
.ask-h{font-family:Georgia,serif;font-size:21px;font-weight:400;margin:0 0 4px}
.ask-s{font-size:14.5px;color:#5A6178;margin:0 0 16px}
.ask-direct{display:flex;flex-wrap:wrap;gap:9px;margin:0 0 18px}
.ask-btn{display:inline-block;background:#171F63;color:#fff;text-decoration:none;padding:12px 20px;border-radius:3px;font-weight:700;font-size:14.5px}
.ask-btn.ghost{background:#fff;color:#171F63;border:1px solid rgba(20,26,60,.25)}
.ask-f{display:grid;gap:9px}
.ask-f input,.ask-f textarea{width:100%;border:1px solid rgba(20,26,60,.2);border-radius:3px;padding:12px;font-family:inherit;font-size:15px;color:#141A3C;background:#fff}
.ask-f textarea{resize:vertical}
.ask-f button{background:#C89B4E;color:#241A08;border:none;border-radius:3px;padding:13px;font-family:inherit;font-weight:700;font-size:15px;cursor:pointer}
.hp{position:absolute!important;left:-9999px!important;width:1px!important;height:1px!important;opacity:0!important}
.btn.ghost{background:#fff;color:#171F63;border:1px solid rgba(20,26,60,.25)}
.st{display:flex;flex-wrap:wrap;align-items:baseline;gap:9px;margin:0 0 2px}
.chip{display:inline-block;background:#E8EEF7;color:#171F63;border-radius:3px;
  padding:3px 9px;font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase}
.when{font-size:13px;color:#5A6178}
.cut{display:inline-block;margin-left:10px;font-family:'Public Sans',system-ui,sans-serif;
  font-size:15px;font-weight:700;color:#A4303F;white-space:nowrap}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:0 26px;
  margin:4px 0 26px;border-top:1px solid rgba(20,26,60,.12)}
.facts div{display:flex;justify-content:space-between;gap:14px;padding:9px 0;
  border-bottom:1px solid rgba(20,26,60,.09);font-size:14px}
.facts dt{color:#5A6178;margin:0}
.facts dd{margin:0;font-weight:600;text-align:right}
h2{font-family:Georgia,serif;font-size:19px;font-weight:400;margin:0 0 8px}
@media(max-width:430px){h1{font-size:25px}.pr{font-size:23px}.w{padding:22px 16px 48px}}
.goback{display:inline-block;margin:0 0 14px;color:#1F2985;font-weight:600;
  font-size:14.5px;text-decoration:none}
.goback:hover{text-decoration:underline}
</style></head><body><div class="w">
<div class="eb">${e(BROKERAGE_NAME)}</div>
${back ? `<a class="goback" href="/list/${e(encodeURIComponent(back.id))}">&larr; Back to the homes${
  back.from ? ' ' + e(back.from) + ' sent you' : ' you were sent'}</a>` : ''}
${img ? `<img class="hero" src="${e(img)}" alt="${e(addr)}">` : ''}
<div class="st">${status ? `<span class="chip">${e(status)}</span>` : ''}${
  listedTxt ? `<span class="when">Listed ${e(listedTxt)}</span>` : ''}</div>
<h1>${e(ua || 'Address on request')}</h1>
<div class="pr">${e(price)}${cutTxt ? `<span class="cut">${e(cutTxt)}</span>` : ''}</div>
<div class="bits">${e([cityName, bits].filter(Boolean).join(' \u00b7 '))}</div>
${factRows.length ? `<dl class="facts">${factRows.map(([k, v]) =>
  `<div><dt>${e(k)}</dt><dd>${e(v)}</dd></div>`).join('')}</dl>` : ''}
${remarks ? `<h2>Description</h2><p class="rm">${e(remarks)}</p>` : ''}
${/* ⚠ The only action here used to be "See the photos and more like it",
     pointing at the HOMEPAGE. Three things wrong with that: the wording promised
     photos this page did not show, the destination was not the listing, and
     getting back to it meant loading the whole app and hunting for it again —
     slow, on a link someone was sent. The page now shows the photos itself and
     offers the thing a recipient actually wants, which is to reach a person. */''}
${photos.length > 1 ? `<div class="gal">${photos.slice(1, 9).map(u =>
  `<img src="${e(u)}" alt="${e(addr)}" loading="lazy">`).join('')}</div>` : ''}

<div class="ask" id="ask">
  <h2 class="ask-h">Interested in this home?</h2>
  <p class="ask-s">${sharedBy ? `${e(sharedBy.name)} can show it to you.` : 'Send a message and someone will be in touch.'}</p>
  <div class="ask-direct">
    ${sharedBy && sharedBy.phone ? `<a class="ask-btn" href="tel:${e(String(sharedBy.phone).replace(/[^0-9+]/g, ''))}">Call ${e(sharedBy.phone)}</a>`
      : `<a class="ask-btn" href="tel:${e(BROKERAGE_PHONE.replace(/[^0-9+]/g, ''))}">Call ${e(BROKERAGE_PHONE)}</a>`}
    ${sharedBy && sharedBy.email ? `<a class="ask-btn ghost" href="mailto:${e(sharedBy.email)}?subject=${encodeURIComponent(addr)}">Email ${e(sharedBy.name.split(' ')[0])}</a>` : ''}
  </div>
  ${/* A plain form. No fetch, no JavaScript — shared links get opened inside
       Facebook and Messenger browsers, and a form that needed script would
       quietly do nothing there. */''}
  <form class="ask-f" method="POST" action="/api/listing-inquiry">
    <input type="hidden" name="key" value="${e(r.ListingKey || key)}">
    <input type="hidden" name="agent" value="${e(String(req.query.agent || ''))}">
    <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="hp">
    <input name="name" placeholder="Your name" required maxlength="80">
    <input name="email" type="email" placeholder="Email" maxlength="120">
    <input name="phone" type="tel" placeholder="Phone" maxlength="40">
    <textarea name="message" rows="3" maxlength="1200" placeholder="When could I see it?"></textarea>
    <button type="submit">Send</button>
  </form>
</div>

<a class="btn ghost" href="${e(origin + '/#listings')}">Browse other homes for sale</a>
<!-- ⚠ The page a shared link opens had no way to pass it on. Someone sent a
     listing by a friend could look at it and nothing else, which breaks the
     chain exactly where it is most likely to continue. These are plain links,
     not script: this page is server-rendered and must work with nothing loaded. -->
<div class="sh">
  <span class="sh-h">Send it on</span>
  <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(canon)}" target="_blank" rel="noopener">Facebook</a>
  <a href="https://twitter.com/intent/tweet?url=${encodeURIComponent(canon)}&text=${encodeURIComponent(addr)}" target="_blank" rel="noopener">X</a>
  <a href="https://wa.me/?text=${encodeURIComponent(addr + ' ' + canon)}" target="_blank" rel="noopener">WhatsApp</a>
  <a href="mailto:?subject=${encodeURIComponent(addr)}&body=${encodeURIComponent(addr + '\n\n' + canon)}">Email</a>
  <button type="button" id="sh-copy" data-url="${e(canon)}">Copy link</button>
</div>
<script>
/* Progressive: the links above already work without this. This only adds the
   phone's own share sheet and a one-tap copy where the browser supports them. */
(function(){
  var b = document.getElementById('sh-copy');
  if(!b) return;
  var url = b.getAttribute('data-url');
  var title = ${JSON.stringify(addr)};
  if (navigator.share) {
    b.textContent = 'Share…';
    b.addEventListener('click', function(){
      navigator.share({ title: title, text: title, url: url }).catch(function(){});
    });
    return;
  }
  b.addEventListener('click', function(){
    /* clipboard is absent in several in-app browsers, so fall back rather than
       throwing and doing nothing at all. */
    function done(){ b.textContent = 'Copied'; setTimeout(function(){ b.textContent = 'Copy link'; }, 1600); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(manual); return;
      }
    } catch(e) {}
    manual();
    function manual(){
      try {
        var t = document.createElement('textarea');
        t.value = url; t.setAttribute('readonly','');
        t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
        document.body.appendChild(t); t.select(); t.setSelectionRange(0, url.length);
        var okc = document.execCommand('copy'); t.remove();
        if (okc) { done(); return; }
      } catch(e) {}
      window.prompt('Copy this link:', url);
    }
  });
})();
</script>
${credit ? `<div class="cr">${e(credit)}</div>` : ''}
<div class="ft">${e(BROKERAGE_NAME)} &middot; ${e(BROKERAGE_PHONE)}<br>
${/* \u26a0 This used to print DISCLAIMER_GENERAL \u2014 the *article* disclaimer, about
      market commentary \u2014 sliced to 400 characters, on a page made entirely of
      MLS listing data. Wrong text, and cut mid-sentence. mlsIdxDisclaimer() is
      the prescribed IDX wording and carries the MLS as the source, which
      s.18.3.7 requires. It is not trimmed; see the warning at its definition. */
  e(mlsIdxDisclaimer())}</div>
</div></body></html>`; }
});

/* ================= GRANT AND ASSISTANCE PROGRAMS (server 155) =================
   Server-rendered, indexable pages for the two local money programs that decide
   whether somebody can buy or can afford to insure what they own.

   ⚠ Why these exist. Without the Baldwin feed there are no listings to rank for, and
   competing on "homes for sale in Gulf Shores" against the portals is a losing game.
   These pages compete on something the portals cannot touch: specific, dated, local
   facts that a person urgently needs and nobody else has written down properly.

   ⚠ FAQPage schema is the point, not decoration. AI answer engines quote structured
   question-and-answer content, and AI results currently appear in a small share of
   real estate searches - so the competition for those citations is unusually thin
   right now. Every fact here is attributed and linked to the official source.

   ⚠ FAIR HOUSING. HAP is income-qualified. The eligibility wording is taken from the
   county's own page rather than paraphrased, and the page never suggests who should
   or should not live anywhere. Do not rewrite these bullets into friendlier language
   without the attorney seeing it - "who may qualify" is a legal statement, not copy.

   ⚠ Dates go stale. Every date on these pages is also in PROGRAM_DATES below so there
   is one place to update, and the page says when it was last checked. A grant page
   showing last year's deadline is worse than no page. */

const PROGRAM_DATES = {
  checkedOn: '2026-08-30',
  hap: {
    portalOpens: '2026-09-21',
    meetings: [
      { when: 'Tuesday 15 September 2026, 5:00 pm',
        where: 'Baldwin County Foley Satellite Courthouse, Large Meeting Hall, 201 E Section Ave, Foley, AL 36535' },
      { when: 'Wednesday 16 September 2026, 10:00 am',
        where: 'Baldwin County Fairhope Satellite Courthouse, Commission Chambers, 1100 Fairhope Avenue, Fairhope, AL 36532' },
    ],
    source: 'https://baldwincountyal.gov/departments/grants/cdbg-dr/hap',
  },
  fortified: {
    /* Baldwin County windows open quarterly at 9:00 am and are first come, first
       served. Funds have been reported gone within minutes of opening. */
    windows: ['9 October 2026'],
    grantMax: '$10,000',
    source: 'https://strengthenalabamahomes.com/',
  },
};

function progEsc(t) {
  return String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* One shell for both pages so they cannot drift apart in look or in markup. */
function programPage(opts) {
  const origin = PUBLIC_ORIGIN;
  const url = origin + opts.path;
  const esc = progEsc;
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: opts.faq.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a.replace(/<[^>]+>/g, '') },
    })),
  };
  const pageLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: opts.title,
    description: opts.desc,
    url,
    dateModified: PROGRAM_DATES.checkedOn,
    publisher: {
      '@type': 'RealEstateAgent', name: BROKERAGE_NAME, url: origin,
      telephone: BROKERAGE_PHONE, address: BROKERAGE_ADDRESS,
      areaServed: ['Gulf Shores', 'Orange Beach', 'Foley', 'Fairhope', 'Baldwin County']
        .map(x => ({ '@type': 'Place', name: x })),
    },
  };

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)} | ${esc(BROKERAGE_NAME)}</title>
<meta name="description" content="${esc(opts.desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.desc)}">
<meta property="og:url" content="${url}">
<meta property="og:site_name" content="${esc(BROKERAGE_NAME)}">
<!-- ⚠ Without og:image a shared link renders as a grey card with no picture, which is
     what these pages did while being posted to Facebook. 1200x630 is the size every
     platform crops to. The file must live in public/ and be reachable, or the card
     falls back to grey again — test with Facebook's sharing debugger after deploying. -->
<meta property="og:image" content="${origin}${opts.image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(opts.imageAlt || opts.h1)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(opts.title)}">
<meta name="twitter:description" content="${esc(opts.desc)}">
<meta name="twitter:image" content="${origin}${opts.image}">
<script type="application/ld+json">${JSON.stringify(pageLd)}</script>
<script type="application/ld+json">${JSON.stringify(faqLd)}</script>
<style>
body{margin:0;background:#FBFAF7;color:#141A3C;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:740px;margin:0 auto;padding:34px 22px 70px}
a{color:#8A6A12}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;font-weight:700}
h1{font-family:Georgia,serif;font-size:33px;line-height:1.15;font-weight:400;margin:12px 0 10px}
h2{font-family:Georgia,serif;font-size:23px;font-weight:400;margin:34px 0 10px}
h3{font-size:16px;margin:22px 0 6px}
p,li{font-size:16px;margin:0 0 14px}
ul{padding-left:22px}
.lede{font-size:18px;color:#3D456B;margin:0 0 26px}
.key{background:#fff;border:1px solid rgba(20,26,60,.12);border-left:4px solid #A32B22;
  border-radius:5px;padding:18px 20px;margin:0 0 26px}
.key .d{font-size:26px;font-family:Georgia,serif;color:#A32B22;line-height:1.1}
.key .s{font-size:13.5px;color:#3D456B;margin-top:4px}
.meet{background:#fff;border:1px solid rgba(20,26,60,.12);border-radius:5px;
  padding:14px 16px;margin:0 0 12px}
.meet b{display:block;font-size:15px}
.meet span{font-size:14px;color:#3D456B}
.cta{margin-top:34px;padding:24px;background:#fff;border:1px solid rgba(20,26,60,.1);
  border-left:3px solid #C89B4E;border-radius:4px}
.cta h3{margin-top:0;font-size:19px;font-family:Georgia,serif;font-weight:400}
.cta input{width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:11px 12px;
  border:1px solid rgba(20,26,60,.2);border-radius:4px;margin:0 0 9px;background:#FBFAF7}
.cta button{background:#171F63;color:#fff;border:none;border-radius:4px;padding:12px 22px;
  font:inherit;font-size:15px;font-weight:700;cursor:pointer}
.cta .fine{font-size:12.5px;color:#5A6288;margin:10px 0 0;line-height:1.5}
.src{font-size:13.5px;color:#5A6288;border-top:1px solid rgba(20,26,60,.1);
  margin-top:34px;padding-top:16px;line-height:1.6}
.q{font-weight:700;margin:22px 0 4px;font-size:16.5px}
</style></head><body><div class="w">
<div class="eb">${esc(opts.eyebrow)}</div>
<h1>${esc(opts.h1)}</h1>
<p class="lede">${opts.lede}</p>
${opts.body}
<h2>Questions people ask</h2>
${opts.faq.map(f => `<div class="q">${esc(f.q)}</div><p>${f.a}</p>`).join('\n')}
<div class="cta">
  <h3>${esc(opts.ctaHead)}</h3>
  <p style="font-size:15px">${opts.ctaBody}</p>
  <input id="p-name" placeholder="Your name" autocomplete="name">
  <input id="p-email" type="email" placeholder="Email" autocomplete="email">
  <input id="p-phone" type="tel" placeholder="Phone (optional)" autocomplete="tel">
  <button onclick="pSend()">${esc(opts.ctaBtn)}</button>
  <div id="p-out" style="font-size:14px;margin-top:10px"></div>
  <p class="fine">${opts.ctaFine}</p>
</div>
<div class="src">
  Details on this page come from ${opts.sourceName}: <a href="${opts.source}" rel="nofollow noopener"
  target="_blank">${esc(opts.source)}</a>.<br>
  Last checked ${esc(PROGRAM_DATES.checkedOn)}. Programs change and funds run out &mdash; always
  confirm current details with the program administrator before relying on them.
  ${esc(BROKERAGE_NAME)} does not administer this program and cannot decide who qualifies.
</div>
<p style="margin-top:26px"><a href="${origin}/">&larr; ${esc(BROKERAGE_NAME)}</a></p>
</div>
<script>
async function pSend(){
  var out = document.getElementById('p-out');
  var name = (document.getElementById('p-name').value || '').trim();
  var email = (document.getElementById('p-email').value || '').trim();
  var phone = (document.getElementById('p-phone').value || '').trim();
  if(!email || email.indexOf('@') < 1){ out.textContent = 'A working email address, please.'; return; }
  out.textContent = 'One moment\\u2026';
  try{
    var r = await fetch('/api/program/remind', { method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ program: ${JSON.stringify(opts.program)}, name: name, email: email, phone: phone }) });
    var d = await r.json();
    if(!r.ok) throw new Error(d.error || 'That did not go through.');
    out.textContent = ${JSON.stringify(opts.ctaDone)};
    document.getElementById('p-name').value = '';
    document.getElementById('p-email').value = '';
    document.getElementById('p-phone').value = '';
  }catch(e){ out.textContent = e.message; }
}
</script>
</body></html>`;
}

/* ================= THE POSTING CALENDAR (server 157) =================
   ⚠ What this is and is not. Google's Business Profile LocalPosts API can publish
   posts directly, and now supports recurring ones. But the Business Profile APIs are
   NOT open by default: a new Cloud project starts with zero quota and access has to be
   formally requested and approved. Until that approval lands, nothing here can publish
   to Google on its own, and pretending otherwise would be the worst kind of feature.

   So this is the half that works today: the calendar remembers, and emails the broker
   the exact text on the morning it should go out. He pastes it. That removes the
   "remember to post" problem, which is the actual problem — the pasting is ten seconds.

   ⚠ When API access is approved, postSweep is where publishing goes. The schedule, the
   text, the dates and the "already sent" record all already exist; only the delivery
   changes. Do not rebuild the calendar to add the API.

   ⚠ Dated posts expire. A post advertising a deadline that has passed is worse than no
   post, so anything with an `until` date stops being offered after it. */

const POST_LOG = 'settings:postCalendar';

/* The standing calendar. Dates are ISO; `every` is for things that recur.
   ⚠ Edited here rather than in a screen on purpose — there are four of them and a
   posting calendar nobody maintains is worse than a short one that is correct. */
function postCalendar(origin) {
  const hap = origin + '/help/down-payment-assistance';
  const fort = origin + '/help/fortified-roof-grant';
  return [
    { id: 'hap-announce', on: '2026-09-01', until: '2026-09-14', link: hap,
      what: 'Announce the Baldwin County down payment assistance program',
      text:
'Baldwin County is opening down payment assistance on 21 September.\n\n'
+ 'If you have been priced out of buying here, this one is worth knowing about. It helps '
+ 'income-qualified households cover the gap between what they can afford and what a home '
+ 'actually costs.\n\n'
+ 'Two public meetings first, both open to anyone:\n'
+ '\u2022 Tuesday 15 September, 5:00pm — Foley Satellite Courthouse\n'
+ '\u2022 Wednesday 16 September, 10:00am — Fairhope Satellite Courthouse\n\n'
+ 'We have put the dates, who may qualify and what to have ready in one place.' },

    { id: 'hap-week', on: '2026-09-14', until: '2026-09-20', link: hap,
      what: 'One week warning before the HAP portal opens',
      text:
'One week until Baldwin County opens its down payment assistance portal.\n\n'
+ 'It opens Monday 21 September. Assistance like this is usually limited, so being ready '
+ 'on the day matters more than anything else you can do.\n\n'
+ 'The single most useful step now is starting a mortgage pre-approval — the county '
+ 'publishes a preferred vendor list. Get your ID, household income and recent tax returns '
+ 'together this week, not on the morning.\n\n'
+ 'Public meetings are on the 15th in Foley and the 16th in Fairhope if you want help with '
+ 'the application.' },

    { id: 'hap-open', on: '2026-09-21', until: '2026-09-26', link: hap,
      what: 'The morning the HAP portal opens',
      text:
'Baldwin County down payment assistance is open today.\n\n'
+ 'If you have been waiting on this one, today is the day. Assistance is limited and '
+ 'applications are taken in the order they arrive.\n\n'
+ 'Everything you need — who may qualify, the income limits, and what to have ready '
+ 'before you start:' },

    /* ⚠ Quarterly, five days before each Baldwin window. Recurs forever rather than
       being a list of dates somebody has to keep extending. */
    { id: 'fortified', every: 'quarterly', on: '2026-10-04', link: fort,
      what: 'Warn people before the next FORTIFIED roof grant window',
      text:
'There is up to $10,000 toward a FORTIFIED roof, and it goes in minutes.\n\n'
+ 'Strengthen Alabama Homes opens quarterly at 9:00am, first come first served. Funds have '
+ 'been reported gone within minutes of opening.\n\n'
+ 'It is worth the trouble here: Alabama law requires insurers to provide premium discounts '
+ 'or rate reductions for qualifying FORTIFIED homes on policies that include wind coverage. '
+ 'On this coast wind is usually the largest single line on a premium. What it is worth on '
+ 'any particular home is a question for your insurance agent.\n\n'
+ 'Line up a contractor who has done FORTIFIED work before, and be logged in before 9:00.' },
  ];
}

/* ⚠ Runs once a day, not once a minute. A reminder that arrives twice is worse than one
   that arrives once, and the sweep below is the only thing writing the sent record. */
let POST_LAST_DAY = '';

async function postSweep() {
  if (!supabase || !mailer) return;
  const today = new Date().toISOString().slice(0, 10);
  if (POST_LAST_DAY === today) return;          // already looked today
  POST_LAST_DAY = today;
  try {
    const origin = PUBLIC_ORIGIN;
    let log = {};
    try { log = (await getSetting(POST_LOG)) || {}; } catch (e) { log = {}; }
    if (typeof log !== 'object' || !log) log = {};

    const due = [];
    for (const p of postCalendar(origin)) {
      let on = p.on;
      /* Quarterly items roll forward until they land on or after today, so the calendar
         never needs extending by hand. */
      if (p.every === 'quarterly') {
        let d = new Date(on + 'T00:00:00Z');
        let guard = 0;
        while (d.toISOString().slice(0, 10) < today && guard++ < 60) {
          d.setUTCMonth(d.getUTCMonth() + 3);
        }
        on = d.toISOString().slice(0, 10);
      }
      if (on !== today) continue;
      if (p.until && today > p.until) continue;   // the moment has passed
      const key = p.id + ':' + on;
      if (log[key]) continue;                     // already sent for this occurrence
      due.push({ p, key });
    }
    if (!due.length) return;

    const to = await resolveNotifyAddress();
    if (!to) { console.warn('[posts] nowhere to send the reminder'); return; }

    for (const { p, key } of due) {
      try {
        await mailer.sendMail({
          to,
          subject: 'Post this on Google today: ' + p.what,
          text:
            'This is your reminder to put a post on your Google Business Profile today.\n\n'
          + 'Search your business name while signed in, press Add update, choose What\u2019s new,\n'
          + 'paste the text below, add a photo, and set the button to Learn more pointing at:\n'
          + p.link + '\n\n'
          + '--- copy from here ---\n\n'
          + p.text + '\n\n'
          + '--- to here ---\n\n'
          + 'Takes about a minute. Google Posts are the most underused part of a Business\n'
          + 'Profile, and a dated local fact is a very different signal from "Just Listed".\n\n'
          + BROKERAGE_NAME + '\n',
        });
        log[key] = new Date().toISOString();
        console.log('[posts] reminder sent:', p.id);
      } catch (e) { console.error('[posts] reminder failed:', e.message); }
    }
    /* ⚠ Written only after the sends. If this fails the reminder repeats tomorrow, which
       is the right way round — a duplicate nudge beats a post that never happens. */
    const ok = await setSetting(POST_LOG, log);
    if (ok === false) console.error('[posts] sent-log write FAILED — reminders may repeat');
  } catch (e) { console.error('[posts sweep]', e.message); }
}

/* Every six hours. Frequent enough that a restart cannot skip a day, and the
   once-per-day guard above stops it sending twice. */
setInterval(() => { postSweep().catch(() => {}); }, 6 * 60 * 60 * 1000);
setTimeout(() => { postSweep().catch(() => {}); }, 45 * 1000);

/* ---------- someone asks about a listing they were sent ----------
   ⚠ The shared listing page had no way to reach anybody. Its only button said
   "See the photos and more like it" and went to the HOMEPAGE, where the whole
   app then had to load and find the listing again — slow, and it dropped the
   person somewhere they had not asked to go. A shared listing that cannot
   produce a phone call is a lead paid for and thrown away.

   This accepts a normal form POST as well as JSON, because that page must work
   with no JavaScript: links get opened inside Facebook and Messenger browsers,
   and a form that needs fetch() would quietly do nothing there. */
async function agentBySlugFull(slug) {
  if (!supabase || !slug) return null;
  try {
    const { data } = await supabase.from('agents').select('id,name,email,phone,role,active');
    const m = (data || []).find(a => a.active !== false && slugify(a.name) === slugify(slug));
    if (!m) return null;
    const p = (await getSetting('agentPublic:' + m.id)) || {};
    return { id: m.id, name: m.name,
             phone: p.publicPhone || m.phone || BROKERAGE_PHONE,
             email: p.publicEmail || m.email || '' };
  } catch (e) { console.warn('[inquiry] agent lookup failed:', e.message); return null; }
}

app.post('/api/listing-inquiry', async (req, res) => {
  const b = req.body || {};
  const wantsJson = (req.get('accept') || '').includes('application/json')
                 || (req.get('content-type') || '').includes('application/json');
  const fail = (msg, code) => wantsJson
    ? res.status(code || 400).json({ error: msg })
    : res.status(code || 400).send(inquiryPage(false, msg, b.key, b.agent));

  /* An empty field no human fills in. Cheap, and it stops the dumb bots. */
  if (String(b.website || '').trim()) return wantsJson ? res.json({ ok: true }) : res.send(inquiryPage(true, '', b.key, b.agent));

  const name = String(b.name || '').trim().slice(0, 80);
  const email = String(b.email || '').trim().slice(0, 120).toLowerCase();
  const phone = String(b.phone || '').trim().slice(0, 40);
  const message = String(b.message || '').trim().slice(0, 1200);
  const key = String(b.key || '').trim().slice(0, 64);
  if (!name) return fail('Please tell us your name.');
  if (!email && !phone) return fail('Please leave an email address or a phone number.');
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('That email address does not look right.');

  let listingLabel = '', mlsNumber = '';
  if (key) {
    try {
      const r = await mlsFindByKey(key);
      if (r) {
        listingLabel = [r.UnparsedAddress, r.City].filter(Boolean).join(', ');
        mlsNumber = r.ListingId || '';
      }
    } catch (e) {}
  }

  const who = await agentBySlugFull(String(b.agent || '').trim());
  let growthCampaign=null;
  if(listIdOk(b.list)){try{const rec=await getSetting(LIST_KEY(b.list));if(rec?.growthCampaign&&rec.keys?.includes(key))growthCampaign=cleanCampaign({utm_source:'facebook',utm_medium:'organic_social',utm_campaign:rec.growthCampaign});}catch(e){}}
  const lead = {
    id: 'lead_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    name, email, phone, message,
    source: 'listing',
    ...(growthCampaign?{campaign:growthCampaign}:{}),
    mlsKey: key, mlsNumber, listingLabel,
    stage: 'New', notes: '',
    /* Attribution decides assignment, or it is decoration. Whoever's link this
       was gets the lead. */
    assignedAgentId: who ? who.id : '',
    referredBy: who ? who.name : '',
    referredById: who ? who.id : '',
    landingPage: ('/listing/' + key).slice(0, 300),
    createdAt: new Date().toISOString(),
  };

  const saved = await setSetting('lead:' + lead.id, lead);
  if (!saved) {
    console.error('[inquiry] LEAD NOT SAVED', lead.email || lead.phone, listingLabel);
    /* ⚠ Never tell someone their message was sent when it was not. */
    return fail('We could not record that just now. Please call ' + BROKERAGE_PHONE + '.', 503);
  }
  console.log(`[inquiry] ${name} on ${listingLabel || key}${who ? ' -> ' + who.name : ''}`);

  /* Mail is best-effort: the lead is already safe, and a mail failure must not
     tell the person their message vanished. */
  try {
    /* ⚠ resolveNotifyAddress() is the existing rule for where lead alerts go —
       NOTIFY_EMAIL, else the broker in the agents table. Reused rather than
       reinvented so inquiries land where every other lead alert already lands.
       The referring agent is preferred when the link was theirs. */
    const to = (who && who.email) || await resolveNotifyAddress();
    if (to && mailer && mailer.sendMail) {
      await mailer.sendMail({
        to,
        subject: `Listing inquiry — ${listingLabel || 'a listing'}`,
        html: `<p><strong>${escapeHtmlSrv(name)}</strong> asked about `
            + `${escapeHtmlSrv(listingLabel || key)}.</p>`
            + `<p>Email: ${escapeHtmlSrv(email || '—')}<br>Phone: ${escapeHtmlSrv(phone || '—')}</p>`
            + (message ? `<p>${escapeHtmlSrv(message)}</p>` : ''),
      });
    } else if (!to) {
      console.error('[inquiry] nobody to notify — set NOTIFY_EMAIL or give the broker an email.');
    }
  } catch (e) { console.warn('[inquiry] notification mail failed:', e.message); }

  return wantsJson ? res.json({ ok: true }) : res.send(inquiryPage(true, '', key, b.agent));
});

function escapeHtmlSrv(t) {
  return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* The page a no-JavaScript form post lands on. */
function inquiryPage(ok, msg, key, agent) {
  const back = '/listing/' + encodeURIComponent(String(key || ''))
    + (agent ? '?agent=' + encodeURIComponent(String(agent)) : '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ok ? 'Thank you' : 'Something went wrong'} &middot; ${escapeHtmlSrv(BROKERAGE_NAME)}</title>
<meta name="robots" content="noindex,nofollow">
<style>body{margin:0;background:#FBF9F5;color:#141A3C;font-family:system-ui,sans-serif;
line-height:1.6}.w{max-width:560px;margin:0 auto;padding:72px 22px}
h1{font-size:26px;margin:0 0 10px}p{color:#5A6178}
a{display:inline-block;margin-top:18px;background:#171F63;color:#fff;text-decoration:none;
padding:13px 24px;border-radius:4px;font-weight:700}</style></head><body><div class="w">
<h1>${ok ? 'Thank you — your message is on its way.' : 'That did not go through'}</h1>
<p>${ok ? 'Someone will be in touch shortly. If it is urgent, call '
        + escapeHtmlSrv(BROKERAGE_PHONE) + '.'
      : escapeHtmlSrv(msg || 'Please try again.')}</p>
<a href="${escapeHtmlSrv(back)}">Back to the home</a>
</div></body></html>`;
}

/* ==================== A LIST OF PROPERTIES (server v232) ====================
   Pick several homes out of a search, share them as one link, and optionally keep
   the list. Built because sending six houses meant sending six links.

   The link is the product. One URL goes by text, Facebook, Gmail, WhatsApp or
   anything else, and the page behind it is server-rendered — so a recipient with
   nothing signed in, and a social crawler that runs no JavaScript, both see the
   homes.

   ⚠ A list is a set of KEYS, never a copy of the listings. Listings change price,
   go under contract and come off the market, and a cached copy would quietly
   become a lie that keeps being forwarded. The page re-reads the feed every time,
   so a list opened in March shows March's truth, and anything that has left the
   public statuses simply stops appearing. */
const LIST_MAX = 24;          /* more than this is a search, not a shortlist */
const LIST_KEY = id => 'plist:' + id;

function listIdOk(v) { return /^[A-Za-z0-9_-]{6,48}$/.test(String(v || '')); }

app.post('/api/lists', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sess = await getSession(req);
  const b = req.body || {};
  const keys = (Array.isArray(b.keys) ? b.keys : [])
    .map(k => String(k || '').trim())
    .filter(k => k && k.length <= 64)
    .slice(0, LIST_MAX);
  if (!keys.length) return res.status(400).json({ error: 'Pick at least one property.' });

  const id = 'l' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const rec = {
    id,
    keys: [...new Set(keys)],
    label: String(b.label || '').trim().slice(0, 80),
    note: String(b.note || '').trim().slice(0, 400),
    /* Who made it, so an agent's own lists can be found again and a share still
       attributes the lead. */
    agentId: sess ? sess.agentId : null,
    agentName: sess ? (sess.name || '') : '',
    agentSlug: sess ? slugify(sess.name || '') : (String(b.agent || '').slice(0, 60) || ''),
    audience: null,            /* set when, and if, it is saved */
    createdAt: new Date().toISOString(),
  };
  if (!await mustSet(res, LIST_KEY(id), rec)) return;

  const origin = `${req.protocol}://${req.get('host')}`;
  const url = `${origin}/list/${id}` + (rec.agentSlug ? `?agent=${encodeURIComponent(rec.agentSlug)}` : '');
  console.log(`[list] ${rec.keys.length} properties -> ${id}${sess ? ' by ' + sess.name : ' (visitor)'}`);
  res.json({ ok: true, id, url, count: rec.keys.length, canSave: !!sess });
});

/* Keeping a list, and optionally watching for more like it. */
app.post('/api/lists/:id/save', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!listIdOk(req.params.id)) return res.status(400).json({ error: 'Not a list.' });
  const sess = await requireSession(req, res); if (!sess) return;

  const rec = await getSetting(LIST_KEY(req.params.id));
  if (!rec) return res.status(404).json({ error: 'That list has expired or never existed.' });

  const b = req.body || {};
  const audience = b.audience === 'agents' ? 'agents' : 'clients';
  rec.audience = audience;
  rec.label = String(b.label || rec.label || '').trim().slice(0, 80);
  rec.savedAt = new Date().toISOString();
  rec.savedBy = sess.agentId;
  if (!await mustSet(res, LIST_KEY(rec.id), rec)) return;

  /* An index per owner, so the CRM can list them without scanning the store. */
  const idxKey = 'plistIdx:' + sess.agentId;
  const idx = (await getSetting(idxKey)) || [];
  const row = { id: rec.id, label: rec.label, count: rec.keys.length,
                audience, savedAt: rec.savedAt };
  const next = [row, ...idx.filter(x => x.id !== rec.id)].slice(0, 200);
  await setSetting(idxKey, next);

  /* ⚠ Alerts are OPTIONAL and off unless asked for. A list is a set of specific
     houses; an alert is a standing search. Turning every saved list into a
     standing search would mail people about homes they never asked to watch. */
  let alert = null, alertSkipped = null;
  if (b.alerts) {
    const criteria = await listCriteria(rec.keys);
    if (!criteria) alertSkipped = 'these homes are too spread out to watch as one search';
    if (criteria) {
      const sid = 'ss_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
      /* ⚠ Do NOT rely on sess.email. A session only carries the address if it was
         created after that field was added, so an older token silently produced
         no alert at all — the save succeeded, the alert did not, and nothing
         said so. Fall back to the agent record, which always has it. */
      let dest = String(b.email || sess.email || '').trim().toLowerCase();
      if (!dest) {
        try {
          const { data: a } = await supabase.from('agents')
            .select('email').eq('id', sess.agentId).maybeSingle();
          dest = String((a && a.email) || '').trim().toLowerCase();
        } catch (err) { console.warn('[list] agent email lookup failed:', err.message); }
      }
      const srec = {
        id: sid, agentId: sess.agentId, agentName: sess.name || '', agentEmail: dest,
        leadId: '', name: String(b.name || sess.name || '').slice(0, 80),
        email: dest.slice(0, 120),
        pace: ['instant', 'daily', 'weekly'].includes(b.pace) ? b.pace : 'daily',
        criteria,
        source: 'list:' + rec.id,
        consentAt: new Date().toISOString(),
        consentIp: String(req.headers['x-forwarded-for'] || req.ip || '').slice(0, 45),
        lastSent: new Date().toISOString(),
        sentKeys: [...rec.keys],   /* never alert about the homes already on the list */
        createdAt: new Date().toISOString(),
      };
      if (srec.email) {
        await setSetting('savedSearch:' + sess.agentId + ':' + sid, srec);
        await setSetting('ssTok:' + searchToken(sid),
                         { key: 'savedSearch:' + sess.agentId + ':' + sid });
        alert = { id: sid, label: searchLabel(criteria), pace: srec.pace };
      } else {
        alertSkipped = 'no email address to send alerts to';
      }
    }
  }

  console.log(`[list] ${rec.id} saved for ${audience}`
    + (alert ? ' with an alert' : alertSkipped ? ` (no alert: ${alertSkipped})` : ''));
  /* ⚠ alertSkipped is reported, not swallowed. Asking for alerts and silently
     not getting them is the kind of failure nobody discovers until they wonder
     why they never hear anything. */
  res.json({ ok: true, id: rec.id, audience, alert, alertSkipped });
});

/* What the selected homes have in common, as a watchable search.
   ⚠ Returns null rather than guessing when they have nothing in common. A
   shortlist spanning four towns and a million dollars of spread describes no
   search worth alerting on, and a too-wide search mails somebody the whole MLS. */
async function listCriteria(keys) {
  const rows = [];
  for (const k of keys.slice(0, LIST_MAX)) {
    try { const r = await mlsFindByKey(k); if (r) rows.push(r); } catch (e) {}
  }
  if (rows.length < 2) return null;
  const cities = [...new Set(rows.map(r => String(r.City || '').trim()).filter(Boolean))];
  if (!cities.length || cities.length > 4) return null;
  const prices = rows.map(r => Number(r.ListPrice)).filter(n => n > 0);
  const beds = rows.map(r => Number(r.BedroomsTotal)).filter(n => n > 0);
  const top = prices.length ? Math.round(Math.max(...prices) * 1.1 / 1000) * 1000 : null;
  return {
    city: cities[0],
    cities,
    maxPrice: top,
    minPrice: prices.length ? Math.round(Math.min(...prices) * 0.9 / 1000) * 1000 : null,
    beds: beds.length ? Math.min(...beds) : null,
    type: '', maxSqft: null, minSqft: null, acres: null,
    yearBuilt: null, maxHoa: null,
  };
}

/* The page a shared list opens. Same rules as a single shared listing: noindex,
   firm-only credit, the full IDX disclaimer, and public statuses only for a
   visitor who is not signed in. */
app.get('/list/:id', async (req, res, next) => {
  if (!listIdOk(req.params.id)) return next();
  let rec = null;
  try { rec = await getSetting(LIST_KEY(req.params.id)); }
  catch (e) { console.error('[list] read failed:', e.message); }
  if (!rec || !Array.isArray(rec.keys)) return res.redirect(302, '/#listings');

  const sess = await getSession(req);
  const origin = `${req.protocol}://${req.get('host')}`;
  const e = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  let rows = [];
  for (const k of rec.keys.slice(0, LIST_MAX)) {
    try {
      const r = await mlsFindByKey(k);
      if (!r) continue;
      if (!mlsDisplayable(r)) continue;                 // s.18.2.3 seller opt-out
      if (rec.growthCampaign && r.StandardStatus !== 'Active') continue;
      if (!sess && !publicStatus(r.StandardStatus)) continue;
      mlsApplyAddressOptOut(r);
      rows.push(r);
    } catch (err) { /* one bad key must not take the page down */ }
  }

  /* ⚠ FIXES LINKS ALREADY SENT OUT. Rentals got into the search results, so they
     got into lists built from them — the broker found them in a link a buyer was
     already holding, and a list lives at its id for good, so fixing the search
     alone would have left that link wrong forever.
     A list that is ENTIRELY rentals is left alone: that one was meant. Rentals
     sitting among homes for sale were not, and they come out. */
  const leases = rows.filter(r => isLeaseType(r.PropertyType)).length;
  const rentalsDropped = (leases && leases < rows.length) ? leases : 0;
  if (rentalsDropped) rows = rows.filter(r => !isLeaseType(r.PropertyType));

  /* ⚠ A FORWARDED SELECTION. The person who received the list ticks the homes
     worth passing on and shares them; that share is this same page with
     ?only=<keys>. No new record is written and no new id is minted — a share
     cannot create anything, which keeps a public page from being a way to fill
     the database. The keys are honored only where they are already IN this list,
     so the address bar cannot be edited into a viewer for anything else.
     The broker's name travels with it, so a list forwarded from friend to friend
     still carries his contact form rather than becoming an anonymous screenshot. */
  const onlyAsked = String(req.query.only || '').split(',')
    .map(s => s.trim()).filter(Boolean).slice(0, LIST_MAX);
  const onlySet = new Set(onlyAsked.filter(k => rec.keys.includes(k)));
  const allCount = rows.length;
  if (onlySet.size) rows = rows.filter(r => onlySet.has(r.ListingKey));
  const subset = onlySet.size > 0 && rows.length < allCount;

  /* ⚠ Rentals removed are NOT "no longer available", and neither is a home the
     sender chose not to forward. That line tells the recipient a home has sold or
     come off the market; counting either of these would make it say something
     untrue. */
  const gone = subset ? 0 : rec.keys.length - rows.length - rentalsDropped;
  /* Whoever sent the list is who the recipient should be able to reach from it. */
  const sender = await agentBySlugFull(String(rec.agentSlug || '').trim());
  const senderName = (sender && sender.name) || rec.agentName || '';
  const senderPhone = (sender && sender.phone) || BROKERAGE_PHONE;
  const canon = `${origin}/list/${rec.id}`;
  const title = rec.label || (rows.length === 1 ? 'A home for you' : `${rows.length} homes for you`);
  const by = rec.agentName ? ` from ${rec.agentName}` : '';
  const desc = rows.length
    ? rows.slice(0, 3).map(r => r.UnparsedAddress).filter(Boolean).join(' · ')
      + (rows.length > 3 ? ` and ${rows.length - 3} more` : '')
    : 'These homes are no longer available.';
  const hero = rows.length ? listingPhotoUrl(rows[0], origin) : '';
  const money = v => Number(v) > 0 ? '$' + Number(v).toLocaleString() : 'Price on request';

  res.set('Cache-Control', 'no-store');
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}${e(by)} &middot; ${e(BROKERAGE_NAME)}</title>
<meta name="robots" content="noindex,nofollow">
<meta property="og:type" content="website">
<meta property="og:title" content="${e(title)}${e(by)}">
<meta property="og:description" content="${e(desc)}">
<meta property="og:url" content="${e(canon)}">
${hero ? `<meta property="og:image" content="${e(hero)}">` : ''}
<meta name="twitter:card" content="${hero ? 'summary_large_image' : 'summary'}">
<link rel="canonical" href="${e(canon)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500&family=Public+Sans:wght@400;500;600&display=swap" rel="stylesheet">
<style>
/* ⚠ This page is NOT a search result. It is one person handing a few homes to
   another, and it should read that way: the sender named like a human being,
   the photographs big enough to be worth opening, and the brokerage's own
   royal blue and gold rather than the neutral grey of a system page.
   The old version used small thumbnails, an all-caps eyebrow and facts strung
   together with middle dots — the look of something generated rather than
   chosen. */
:root{
  --navy:#1F2985;        /* measured off the sign */
  --navy-deep:#161D5E;
  --gold:#E6BB6E;
  --gold-ink:#8A6520;
  --paper:#FCFAF6;
  --ink:#171A2E;
  --quiet:#5D6479;
  --line:rgba(23,26,46,.13);
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;
  font-size:16px;line-height:1.6;-webkit-font-smoothing:antialiased}

.masthead{background:var(--navy);color:#fff;padding:26px 22px 24px}
.masthead .in{max-width:860px;margin:0 auto}
.mark{font-family:'Fraunces',Georgia,serif;font-weight:400;font-size:27px;
  letter-spacing:.012em;color:var(--gold);margin:0;line-height:1.1}
.mark small{display:block;font-family:'Public Sans',sans-serif;font-weight:500;
  font-size:11.5px;letter-spacing:.2em;color:rgba(255,255,255,.72);margin-top:7px}

.w{max-width:1140px;margin:0 auto;padding:34px 20px 96px}  /* foot room for the share bar */

h1{font-family:'Fraunces',Georgia,serif;font-weight:400;font-size:clamp(25px,4.4vw,34px);
  line-height:1.15;margin:0 0 8px;letter-spacing:-.005em}
.from{font-size:15.5px;color:var(--quiet);margin:0 0 24px}
.from b{font-weight:600;color:var(--ink)}

.note{background:#fff;border:1px solid var(--line);border-left:3px solid var(--gold);
  border-radius:3px;padding:14px 16px;margin:0 0 26px;font-size:15.5px;line-height:1.6}

/* ⚠ THE HEADER WAS COSTING MOST OF THE FIRST SCREEN. The homes themselves are
   compact — 163px each — but the masthead, the title, the sender's line and the
   note between them pushed the first home 630px down a 844px phone screen, so
   only two homes were in front of somebody who had just opened the link. Trimmed
   on a phone only; a desktop has the room and keeps the larger setting. */
@media(max-width:679px){
  .masthead{padding:16px 18px 15px}
  .mark{font-size:22px}
  .mark small{font-size:10px;letter-spacing:.17em;margin-top:5px}
  .w{padding:18px 16px 92px}
  h1{font-size:21px;margin:0 0 4px}
  .from{font-size:14.5px;margin:0 0 14px}
  .note{padding:11px 13px;margin:0 0 14px;font-size:14.5px;line-height:1.5}
}

/* ⚠ DENSITY IS THE POINT. The first version gave every home a full-width band
   with a 300px photograph, so six homes made a page nobody scrolled to the end
   of — the broker's words were "it's too long". Both references he sent are
   dense: a thumbnail-and-row table, and a multi-column card grid.
   So: compact rows on a phone, where a column of wide cards is worst, and a
   grid of small cards on a screen with room for three or four across. */
.homes{display:grid;gap:10px;margin:0 0 26px}

.it{display:grid;grid-template-columns:112px 1fr;background:#fff;
  border:1px solid var(--line);border-radius:4px;overflow:hidden;
  text-decoration:none;color:inherit;
  transition:border-color .18s ease, box-shadow .18s ease}
.it:hover,.it:focus-visible{border-color:var(--navy);
  box-shadow:0 6px 18px rgba(31,41,133,.12)}
.it:focus-visible{outline:3px solid var(--gold);outline-offset:2px}
.shot{display:block;width:100%;height:100%;min-height:96px;object-fit:cover;background:#E7EBF2}
.noshot{display:flex;align-items:center;justify-content:center;min-height:96px;
  background:#EEF1F7;color:#8A91A6;font-size:12px;text-align:center;padding:6px}
.b{padding:11px 13px;min-width:0}
.price{font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:20px;
  color:var(--navy);line-height:1.1;margin:0 0 2px}
.addr{font-family:'Public Sans',sans-serif;font-weight:600;font-size:15px;
  line-height:1.3;margin:0 0 1px;overflow-wrap:anywhere}
.town{font-size:13.5px;color:var(--quiet);margin:0}
.facts{margin:7px 0 0;font-size:13.5px;color:var(--quiet);
  display:flex;flex-wrap:wrap;gap:3px 15px}
.facts b{font-weight:600;color:var(--ink)}
.status{display:inline-block;margin-top:8px;font-size:11.5px;font-weight:600;
  color:var(--gold-ink);background:#FBF2E1;border-radius:2px;padding:2px 8px}
.credit{font-size:11.5px;color:#868DA0;margin:8px 0 0;line-height:1.45}

.gone{font-size:14.5px;color:var(--quiet);background:#fff;border:1px solid var(--line);
  border-radius:3px;padding:12px 14px;margin:0 0 26px}

.more{display:inline-block;background:var(--navy);color:#fff;text-decoration:none;
  padding:13px 26px;border-radius:3px;font-weight:600;font-size:15px}
.more:hover{background:var(--navy-deep)}
.more:focus-visible{outline:3px solid var(--gold);outline-offset:2px}

.ft{margin-top:40px;padding-top:20px;border-top:1px solid var(--line);
  font-size:12.5px;color:var(--quiet);line-height:1.7}
.ft a{color:var(--navy)}
.ft .firm{font-weight:600;color:var(--ink)}

/* From here up there is room for columns, so the rows become cards and the
   photograph goes back on top where it can be seen properly. */
@media(min-width:680px){
  .homes{grid-template-columns:repeat(auto-fill,minmax(248px,1fr));gap:16px}
  .it{display:block}
  .shot,.noshot{width:100%;height:auto;aspect-ratio:16/10;min-height:0}
  .b{padding:14px 15px 16px}
  .price{font-size:22px}
  .addr{font-size:15.5px}
}

/* ⚠ HIDDEN MEANS HIDDEN. The browser's own rule for the hidden attribute is the
   weakest there is, and any class rule that sets display beats it. That is how
   the contact form — marked hidden, styled display:grid — sat open on every home
   from the moment it was opened, pushing the facts and the description 400
   pixels down the panel. The Ask button had the same fault and never hid itself
   after being pressed. One rule, so no future display rule can do it again.
   (This whole page is written inside a template literal: no backticks in here.) */
[hidden]{display:none!important}

/* ---------- a home, opened on this page ----------
   ⚠ This is a panel over the list, not a page of its own. Closing it leaves the
   visitor exactly where they were: same list, same scroll position, nothing to
   find their way back to. */
body.locked{overflow:hidden}
.sheet{position:fixed;inset:0;z-index:50;background:rgba(10,13,30,.55);
  display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;
  -webkit-overflow-scrolling:touch}
.sheet[hidden]{display:none}
.sheet-in{background:#fff;width:100%;max-width:760px;min-height:100%;position:relative}
@media(min-width:780px){
  .sheet{padding:28px 20px}
  .sheet-in{min-height:0;border-radius:5px;overflow:hidden;margin:auto}
}
/* ⚠ On a phone this is a BAR ALONG THE BOTTOM, not a × in the corner. Pinned it
   has to be — the panel is far taller than the screen and a close button that
   scrolls away is one nobody finds — but pinned in the top corner it sat on top
   of the facts as they scrolled past, and the figure it covered was the one in
   the right-hand column. Along the bottom it covers nothing, it is where a thumb
   already is, and it can say what it does instead of being a symbol to work out. */
.sh-x{position:fixed;left:12px;right:12px;bottom:12px;z-index:6;height:52px;
  border:0;border-radius:4px;background:var(--navy);color:#fff;cursor:pointer;
  font-family:inherit;font-size:16px;font-weight:600;
  box-shadow:0 6px 20px rgba(20,26,60,.3)}
.sh-x .x{display:none}
@media(min-width:780px){
  .sh-x{position:absolute;top:12px;right:12px;left:auto;bottom:auto;
    width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.96);
    color:var(--ink);font-size:27px;line-height:1;box-shadow:0 2px 10px rgba(20,26,60,.3)}
  .sh-x .x{display:inline} .sh-x .lbl{display:none}
}

/* ⚠ THE PHOTOGRAPH WAS EATING THE SCREEN. At 4:3 it filled a phone top to
   bottom, so the price, the address and the facts were all below the fold —
   "the way it displays the picture is so large you dont see any info until you
   scroll all the way down".
   ⚠ AND NEVER max-height ON THIS BOX. Capping the height of a box that also has
   an aspect ratio does not simply make it shorter: the browser keeps the ratio
   by taking the WIDTH in to match. A 40vh cap left the photograph 524px wide
   inside a 760px panel, with the Full screen and 4/12 badges stranded in the
   empty strip beside it — which is the broken page he sent back. The shape
   alone sets the height, and a wider screen gets a wider shape instead. */
.gal{position:relative;background:#E7EBF2;aspect-ratio:16/11;overflow:hidden}
/* ⚠ Directly after the rule it overrides. A media query adds no weight of its
   own, so the same selector written earlier in the sheet simply loses — which
   is why the first attempt at this changed nothing on a desktop. Wider panel,
   wider shape: 16/11 of 760px would be 522px of photograph before the price. */
@media(min-width:780px){ .gal{aspect-ratio:16/9} }
.gal.nopic{display:flex;align-items:center;justify-content:center;aspect-ratio:16/7;
  background:#EEF1F7;color:#8A91A6;font-size:14px}
.gal-img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in}
.gal-a{position:absolute;top:50%;transform:translateY(-50%);z-index:3;border:0;
  width:42px;height:42px;border-radius:50%;background:rgba(10,13,30,.55);color:#fff;
  font-size:24px;line-height:1;cursor:pointer}
.gal-a.p{left:10px} .gal-a.n{right:10px}
.gal-c{position:absolute;right:12px;bottom:12px;z-index:3;background:rgba(10,13,30,.62);
  color:#fff;border-radius:2px;padding:4px 9px;font-size:12px;font-weight:600}
.gal-f{position:absolute;left:12px;bottom:12px;z-index:3;border:0;cursor:pointer;
  background:rgba(10,13,30,.62);color:#fff;border-radius:2px;padding:7px 12px;
  font-family:inherit;font-size:11.5px;font-weight:600;letter-spacing:.06em;
  text-transform:uppercase}

/* Room at the foot for the bar that sits over it. */
.sh-b{padding:20px 18px 96px}
@media(min-width:780px){ .sh-b{padding-bottom:34px} }
.sh-b .price{font-family:'Fraunces',Georgia,serif;font-weight:500;font-size:30px;
  color:var(--navy);margin:0 0 4px;line-height:1.05}
.sh-b .addr{font-size:19px;font-weight:600;margin:0 0 3px;line-height:1.3}
.sh-b .town{color:var(--quiet);margin:0 0 2px;font-size:14.5px}
.fg{display:grid;grid-template-columns:1fr auto;margin:18px 0 0;font-size:14.5px}
.fg dt{color:var(--quiet);padding:9px 0;border-bottom:1px solid var(--line);margin:0}
.fg dd{font-weight:600;text-align:right;padding:9px 0;border-bottom:1px solid var(--line);margin:0}
.rem{margin:18px 0 0;font-size:15.5px;line-height:1.65}
.sh-b .credit{font-size:12px;color:#868DA0;margin:14px 0 0}
/* ⚠ 14.5px: the same size as the facts above it, which is what 18.2.12
   means by "not smaller than the median used in the display of listing
   data". The old credit sat at 12px against 14.5px of facts. */
.credit-full{font-size:14.5px;color:var(--ink);line-height:1.55;
  margin:18px 0 0;padding-top:16px;border-top:1px solid var(--line);
  white-space:pre-line}

/* Three across, always — the row has to read as one piece at a glance, and
   stacking them on a narrow phone would push the facts back under the fold. */
.acts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0 0}
.btn-call,.btn-ask,.btn-send{display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:5px;text-align:center;text-decoration:none;
  border-radius:4px;padding:11px 6px;font-family:inherit;font-size:13.5px;
  font-weight:600;cursor:pointer;border:1px solid var(--navy);line-height:1.2;
  min-height:62px}
.btn-call{background:var(--navy);color:#fff}
.btn-ask,.btn-send{background:#fff;color:var(--navy)}
.acts svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.9;
  stroke-linecap:round;stroke-linejoin:round;flex:0 0 auto}
.btn-call svg{fill:currentColor;stroke:none}

form.ask{margin:16px 0 0;display:grid;gap:9px}
form.ask .ask-h{margin:0 0 2px;font-weight:600;font-size:14.5px}
/* 16px or a phone zooms the page in when the field is tapped. */
form.ask input,form.ask textarea{font-family:inherit;font-size:16px;padding:12px;
  border:1px solid var(--line);border-radius:3px;background:#fff;width:100%}
form.ask .hp{position:absolute;left:-9999px}
form.ask button{background:var(--navy);color:#fff;border:0;border-radius:3px;
  padding:14px;font-family:inherit;font-size:15.5px;font-weight:600;cursor:pointer}
.ask-s{margin:0;font-size:13.5px;color:var(--gold-ink)}
.ask-ok{margin:0;font-size:15px;line-height:1.6;background:#FBF8F1;
  border:1px solid var(--line);border-radius:3px;padding:14px}

.else{margin:26px 0 0;padding-top:18px;border-top:1px solid var(--line);
  font-size:14.5px;color:var(--quiet);display:flex;flex-wrap:wrap;gap:4px 10px;
  align-items:center}
.else a{color:var(--navy);font-weight:600}

#lb{position:fixed;inset:0;z-index:60;background:#07090F;display:flex;
  align-items:center;justify-content:center}
#lb[hidden]{display:none}
#lb img{max-width:100%;max-height:100%;object-fit:contain}
.lb-x,.lb-a{position:absolute;z-index:2;border:0;cursor:pointer;color:#fff;
  background:rgba(255,255,255,.17);border-radius:50%;line-height:1}
.lb-x{top:14px;right:14px;width:44px;height:44px;font-size:26px}
.lb-a{top:50%;transform:translateY(-50%);width:46px;height:46px;font-size:26px}
.lb-a.p{left:12px} .lb-a.n{right:12px}
.lb-c{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);color:#fff;
  font-size:13px;background:rgba(255,255,255,.14);border-radius:2px;padding:5px 11px}

/* ---------- tick a home, pass it on ---------- */
.row{position:relative;display:block}
.pick{position:absolute;top:7px;left:7px;z-index:3;width:36px;height:36px;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  background:rgba(255,255,255,.93);border-radius:3px;
  box-shadow:0 1px 4px rgba(20,26,60,.28)}
.pick input{width:19px;height:19px;margin:0;cursor:pointer;accent-color:#1F2985}
/* ⚠ One plain line, no box. As a bordered panel it ran to two lines and cost a
   whole home off the first screen — and a note explaining the tick boxes is not
   worth as much as a home. */
.hint{margin:-6px 0 12px;font-size:13px;line-height:1.4;color:var(--quiet)}
.hint b{color:var(--ink)}
.subset{margin:0 0 18px;font-size:13.5px;color:var(--quiet)}
.subset a{color:var(--navy);font-weight:600}

#bar{position:fixed;left:12px;right:12px;bottom:12px;z-index:20;
  background:var(--navy);color:#fff;border-radius:4px;padding:11px 12px 11px 16px;
  display:flex;align-items:center;gap:12px;box-shadow:0 6px 20px rgba(20,26,60,.32)}
#bar[hidden]{display:none}
#bar-n{flex:1;font-size:14.5px;font-weight:600}
#bar button{border:0;border-radius:3px;cursor:pointer;font-family:inherit;
  font-size:14.5px;font-weight:600;padding:11px 16px}
#bar-go{background:#fff;color:var(--navy)}
#bar-clear{background:rgba(255,255,255,.16);color:#fff;padding:11px 13px}
@media(min-width:780px){ #bar{left:auto;right:24px;bottom:24px;min-width:340px} }

#cp{position:fixed;inset:0;z-index:70;background:rgba(10,13,30,.6);display:flex;
  align-items:center;justify-content:center;padding:18px}
#cp[hidden]{display:none}
.cp-in{background:#fff;border-radius:5px;padding:20px;width:100%;max-width:520px}
.cp-h{margin:0 0 12px;font-weight:600;font-size:16px}
#cp-t{width:100%;font-family:inherit;font-size:15px;padding:12px;
  border:1px solid var(--line);border-radius:3px;background:#FBFAF7;
  word-break:break-all;resize:none}
.cp-a{display:flex;gap:9px;margin-top:12px}
.cp-a button{flex:1;border:1px solid var(--navy);border-radius:3px;cursor:pointer;
  font-family:inherit;font-size:15px;font-weight:600;padding:13px}
#cp-copy{background:var(--navy);color:#fff}
#cp-x{background:#fff;color:var(--navy)}
.cp-s{margin:10px 0 0;font-size:13.5px;color:var(--gold-ink);min-height:18px}



@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style></head><body>

<header class="masthead"><div class="in">
  <p class="mark">Avani &amp; Co.<small>REAL ESTATE SOUTHERN SANDS</small></p>
</div></header>

<div class="w">
<h1>${e(title)}</h1>
<p class="from">${rows.length
  ? (rec.agentName
      ? `Picked for you by <b>${e(rec.agentName)}</b>`
      : `${rows.length} ${rows.length === 1 ? 'home' : 'homes'} to look at`)
  : 'These homes have come off the market.'}</p>
${rec.note ? `<div class="note">${e(rec.note)}</div>` : ''}
${/* ⚠ Say what the tick boxes are for. A control nobody recognises is a control
     nobody uses — "it is not prevalent and easy to see". One line, said once. */''}
${rows.length > 1 ? `<p class="hint">Tick any home to send just those on \u00b7
  <b>Share</b> below sends all ${rows.length}.</p>` : ''}
${subset ? `<p class="subset">Showing ${rows.length} of ${allCount} homes ·
  <a href="${e('/list/' + rec.id + (rec.agentSlug ? '?agent=' + encodeURIComponent(rec.agentSlug) : ''))}">see all ${allCount}</a></p>` : ''}

<div class="homes">
${rows.map((r, i) => {
  const img = listingPhotoUrl(r, origin);
  const facts = [
    r.BedroomsTotal ? `<span><b>${e(r.BedroomsTotal)}</b> bed</span>` : '',
    r.BathroomsTotalInteger ? `<span><b>${e(r.BathroomsTotalInteger)}</b> bath</span>` : '',
    r.LivingArea ? `<span><b>${e(Number(r.LivingArea).toLocaleString())}</b> sq ft</span>` : '',
    r.YearBuilt ? `<span>Built <b>${e(r.YearBuilt)}</b></span>` : '',
  ].filter(Boolean).join('');
  const cr = listingCredit(r);
  const pending = /pending|contract/i.test(String(r.StandardStatus || ''));
  /* ⚠ THE HOME OPENS HERE, ON THIS PAGE. It used to be a link to the main site:
     the visitor left the list behind, landed on the application, and closing the
     home put them on the search page with the homes they had been sent gone.
     The broker's instruction was plain — "just open the link directly on that
     page that I sent them so they can close it from there and be able to be on
     the same page that I sent them".
     It stays a real link all the same, so it can be opened in a new tab, copied,
     or followed with scripting off; `list=<id>` is what makes that fallback land
     somewhere with a way back. The click handler takes over when it can. */
  const q = '?' + [
    rec.agentSlug ? 'agent=' + encodeURIComponent(rec.agentSlug) : '',
    'list=' + encodeURIComponent(rec.id),
  ].filter(Boolean).join('&');
  /* ⚠ THE TICK BOX IS A SIBLING OF THE LINK, NOT A CHILD OF IT. A form control
     inside an <a> is invalid HTML and behaves differently browser to browser —
     and the one behaviour nobody wants is a tick that follows the link. */
  return `<div class="row">
  <label class="pick" title="Pick this home to share">
    <input type="checkbox" data-k="${e(r.ListingKey)}" aria-label="Pick ${e(r.UnparsedAddress || 'this home')} to share">
  </label>
  <a class="it" data-i="${i}" href="${e(origin + '/listing/' + encodeURIComponent(r.ListingKey) + q)}">
    ${img
      ? `<img class="shot" src="${e(img)}" alt="${e(r.UnparsedAddress || 'Listing')}" loading="lazy">`
      : `<div class="noshot">Photo on request</div>`}
    <div class="b">
      <p class="price">${e(money(r.ListPrice))}</p>
      <h2 class="addr">${e(r.UnparsedAddress || 'Address on request')}</h2>
      <p class="town">${e(r.City || '')}</p>
      ${facts ? `<div class="facts">${facts}</div>` : ''}
      ${pending ? `<span class="status">Under contract</span>` : ''}
      ${cr ? `<p class="credit">${e(cr)}</p>` : ''}
    </div></a></div>`;
}).join('')}
</div>

${/* ⚠ Said out loud. A list is re-read from the feed every time it is opened, so
     a home that sold since it was sent simply is not here — and silently showing
     five where six were sent makes the sender look careless. */''}
${gone > 0 ? `<p class="gone">${gone === 1
  ? 'One home from this list has sold or come off the market since it was sent.'
  : `${gone} homes from this list have sold or come off the market since it was sent.`}</p>` : ''}

<a class="more" href="${e(origin + '/#listings')}">See everything for sale</a>

<div class="ft">
  <span class="firm">${e(BROKERAGE_NAME)}</span><br>
  <a href="tel:${e(String(BROKERAGE_PHONE).replace(/[^0-9]/g, ''))}">${e(BROKERAGE_PHONE)}</a><br><br>
  ${e(mlsIdxDisclaimer())}
</div>
</div>

${/* ⚠ ONE PANEL PER HOME, ALREADY ON THE PAGE. The facts and the description are
     written here by the server — they came out of the same lookup that built the
     row above, so showing them costs nothing extra and opening a home is
     instant, with no second page to load on a phone on the beach.
     The PHOTOGRAPHS are the exception: their addresses are written in, but no
     picture is fetched until a home is actually opened. Nine homes times nine
     photographs downloaded up front would make this page unusable on a phone,
     which is the thing the whole redesign was about. */''}
${rows.map((r, i) => {
  const ph = listingPhotos(r, 12, listingPhotoUrl(r, origin));
  const cr = listingCredit(r);
  const crFull = listingCreditFull(r);
  const pend = /pending|contract/i.test(String(r.StandardStatus || ''));
  const yes = v => (v === true || v === 'true') ? 'Yes' : '';
  const fg = [
    ['MLS #',          r.ListingId],
    /* ⚠ The MLS's filing name is not what a buyer calls it. "Residential
       Detached" is a single family home, and the broker asked for it to say so.
       Same map the search picker reads from, so the two never disagree. */
    ['Type',           ptypeLabel(r.PropertySubType) || r.PropertyType],
    ['Bedrooms',       r.BedroomsTotal],
    ['Bathrooms',      r.BathroomsTotalInteger],
    ['Living area',    r.LivingArea ? Number(r.LivingArea).toLocaleString() + ' sq ft' : ''],
    ['Year built',     r.YearBuilt],
    ['Lot size',       Number(r.LotSizeAcres) > 0 ? Number(r.LotSizeAcres).toFixed(2) + ' acres' : ''],
    ['Subdivision',    r.SubdivisionName],
    ['HOA fee',        Number(r.AssociationFee) > 0 ? '$' + Number(r.AssociationFee).toLocaleString() : ''],
    ['Days on market', r.DaysOnMarket],
    ['Waterfront',     yes(r.WaterfrontYN)],
    ['Elementary',     r.ElementarySchool],
    ['Middle',         r.MiddleOrJuniorSchool || r.MiddleSchool],
    ['High school',    r.HighSchool],
  ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  const rem = String(r.PublicRemarks || '').replace(/[ \t]+/g, ' ').trim();
  return `<div class="sheet" id="sh-${i}" hidden>
<div class="sheet-in" role="dialog" aria-modal="true" aria-label="${e(r.UnparsedAddress || 'Listing')}">
  <button class="sh-x" type="button" data-close aria-label="Close and go back to the homes"
    ><span class="x" aria-hidden="true">&times;</span><span class="lbl">&#8592; Back to the homes</span></button>
  ${/* ⚠ A home with no photographs in the feed gets a plain panel saying so, not
       an empty grey rectangle with a "Full screen" button on it that opens
       nothing. Land and new construction often come through with none. */''}
  ${ph.length ? `<div class="gal" data-ph="${e(JSON.stringify(ph))}" data-at="0">
    <img class="gal-img" alt="${e(r.UnparsedAddress || 'Listing')}">
    ${ph.length > 1 ? `<button class="gal-a p" type="button" aria-label="Previous photo">&#8249;</button>
    <button class="gal-a n" type="button" aria-label="Next photo">&#8250;</button>
    <span class="gal-c"></span>` : ''}
    <button class="gal-f" type="button">Full screen</button>
  </div>` : `<div class="gal nopic">Photo on request</div>`}
  <div class="sh-b">
    <p class="price">${e(money(r.ListPrice))}</p>
    <h2 class="addr">${e(r.UnparsedAddress || 'Address on request')}</h2>
    <p class="town">${e([r.City, r.StandardStatus].filter(Boolean).join(' · '))}</p>
    ${pend ? `<span class="status">Under contract</span>` : ''}
    ${/* ⚠ THE THREE THINGS SOMEBODY DOES WITH A HOME, ABOVE THE FACTS AND ABOVE
         THE FOLD. They were at the bottom, under the photograph, the facts and
         the description — his words: "it should have the option directly on the
         individual home to share it once clicked on also", and sharing "is not
         prevalent and easy to see". A button nobody scrolls to is a button that
         does not exist. */''}
    <div class="acts">
      <a class="btn-call" href="tel:${e(String(senderPhone).replace(/[^0-9]/g, ''))}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>
        <span>Call${senderName ? ' ' + e(String(senderName).split(' ')[0]) : ''}</span></a>
      <button class="btn-send" type="button" data-send="${e(r.ListingKey)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v14"/></svg>
        <span>Share</span></button>
      <button class="btn-ask" type="button" data-ask>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.8 8.8 0 0 1-3.8-.9L3 20.5l1.5-4.4A8.4 8.4 0 0 1 3.6 11.5a8.4 8.4 0 0 1 8.4-8.4h.5a8.4 8.4 0 0 1 8.5 8.4z"/></svg>
        <span>Ask</span></button>
    </div>
    <form class="ask" data-key="${e(r.ListingKey)}" hidden>
      <p class="ask-h">About ${e(r.UnparsedAddress || 'this home')}</p>
      <input name="name" placeholder="Your name" autocomplete="name" required>
      <input name="email" type="email" placeholder="Email" autocomplete="email">
      <input name="phone" placeholder="Phone" autocomplete="tel">
      <textarea name="message" rows="3" placeholder="What would you like to know?"></textarea>
      <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
      <button type="submit">Send${senderName ? ' to ' + e(String(senderName).split(' ')[0]) : ''}</button>
      <p class="ask-s" aria-live="polite"></p>
    </form>
    ${fg.length ? `<dl class="fg">${fg.map(([k, v]) =>
      `<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join('')}</dl>` : ''}
    ${rem ? `<p class="rem">${e(rem)}</p>` : ''}
    <div class="else">
      <span>Looking for something else?</span>
      <a href="${e(origin + '/#listings')}">Search every home for sale</a>
    </div>
    ${crFull ? `<p class="credit-full">${e(crFull)}</p>` : ''}
  </div>
</div></div>`;
}).join('')}

${/* ⚠ A list that cannot be passed on is a dead end of a different kind. The
     person who receives it wants to send two of the six to their husband, and
     until now there was nothing on the page to do it with — no tick boxes, no
     share, not even the plain address once a home was open. */''}
<div id="bar">
  <span id="bar-n">Share all ${rows.length} ${rows.length === 1 ? 'home' : 'homes'}</span>
  <button id="bar-clear" type="button" hidden>Clear</button>
  <button id="bar-go" type="button">Share</button>
</div>

<div id="cp" hidden><div class="cp-in">
  <p class="cp-h">Copy this link and send it to anyone</p>
  ${/* ⚠ A TEXTAREA, not an input. The manual fallback on the main site was a
       one-line box that showed the front half of the address and hid the rest,
       so what people pasted was a broken link — and they had no way to see that
       it was broken. This shows the whole thing at once. */''}
  <textarea id="cp-t" rows="3" readonly></textarea>
  <div class="cp-a">
    <button id="cp-copy" type="button">Copy it</button>
    <button id="cp-x" type="button">Close</button>
  </div>
  <p class="cp-s" aria-live="polite"></p>
</div></div>

<div id="lb" hidden><img id="lb-img" alt="">
<button class="lb-x" type="button" aria-label="Close photo">&times;</button>
<button class="lb-a p" type="button" aria-label="Previous photo">&#8249;</button>
<button class="lb-a n" type="button" aria-label="Next photo">&#8250;</button>
<span class="lb-c"></span></div>

<script>
/* ⚠ Opening a home must not leave this page. The list IS what was sent; leaving
   it is what made the recipient rebuild the search by hand. Everything below
   runs on the list page itself, and closing a home puts the visitor back on the
   same scroll position in the same list.
   The cards stay real links underneath, so with scripting off, a middle click or
   "open in new tab" they still work the old way. */
(function(){
  var AGENT = ${JSON.stringify(String(rec.agentSlug || ''))};
  var SENDER = ${JSON.stringify(senderName ? String(senderName).split(' ')[0] : 'us')};
  var body = document.body, atY = 0, open = -1;
  var lb = document.getElementById('lb'), lbImg = document.getElementById('lb-img');
  var lbAt = 0, lbPh = [];

  function sheet(i){ return document.getElementById('sh-' + i); }
  function gal(i){ return sheet(i) ? sheet(i).querySelector('.gal') : null; }
  function photos(g){ try { return JSON.parse(g.getAttribute('data-ph') || '[]'); } catch(e){ return []; } }

  function paint(g){
    var ph = photos(g), at = +(g.getAttribute('data-at') || 0);
    if(!ph.length) return;
    if(at < 0) at = ph.length - 1;
    if(at >= ph.length) at = 0;
    g.setAttribute('data-at', at);
    var img = g.querySelector('.gal-img');
    if(img) img.src = ph[at];
    var c = g.querySelector('.gal-c');
    if(c) c.textContent = (at + 1) + ' / ' + ph.length;
    /* The next one quietly, so a tap on the arrow is instant. */
    if(ph.length > 1){ var pre = new Image(); pre.src = ph[(at + 1) % ph.length]; }
  }
  function step(g, d){ g.setAttribute('data-at', (+(g.getAttribute('data-at')||0)) + d); paint(g); }

  function show(i, push){
    var s = sheet(i); if(!s) return;
    if(open < 0) atY = window.pageYOffset || 0;
    if(open >= 0 && open !== i && sheet(open)) sheet(open).hidden = true;
    open = i;
    s.hidden = false;
    paint(s.querySelector('.gal'));
    body.classList.add('locked');
    /* The list's share bar belongs to the list; the open home has its own. */
    if(bar) bar.hidden = true;
    s.scrollTop = 0;
    if(push){ try{ history.pushState({ sh: i }, '', '#home-' + i); }catch(e){} }
  }
  function hide(pop){
    if(open < 0) return;
    var s = sheet(open); if(s) s.hidden = true;
    open = -1;
    closeLb();
    if(bar) bar.hidden = false;
    body.classList.remove('locked');
    window.scrollTo(0, atY);
    /* ⚠ Only unwind the history entry we added. Calling back() on an entry we
       did not push would take the visitor off this page entirely — out of the
       list, which is the whole thing being fixed. */
    if(!pop && history.state && history.state.sh != null){ try{ history.back(); }catch(e){} }
  }

  function openLb(g){
    lbPh = photos(g); lbAt = +(g.getAttribute('data-at') || 0);
    if(!lbPh.length) return;
    lbImg.src = lbPh[lbAt];
    lb.querySelector('.lb-c').textContent = (lbAt + 1) + ' / ' + lbPh.length;
    lb.hidden = false;
  }
  function stepLb(d){
    if(!lbPh.length) return;
    lbAt = (lbAt + d + lbPh.length) % lbPh.length;
    lbImg.src = lbPh[lbAt];
    lb.querySelector('.lb-c').textContent = (lbAt + 1) + ' / ' + lbPh.length;
  }
  function closeLb(){ lb.hidden = true; lbImg.removeAttribute('src'); }

  document.addEventListener('click', function(ev){
    var t = ev.target;
    if(!t || !t.closest) return;
    var a = t.closest('a.it');
    /* A deliberate new tab or a middle click is left alone. */
    if(a && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && ev.button === 0){
      ev.preventDefault(); show(+a.getAttribute('data-i'), true); return;
    }
    if(t.closest('[data-close]')){ ev.preventDefault(); hide(false); return; }
    if(t.closest('.gal-a.p')){ step(gal(open), -1); return; }
    if(t.closest('.gal-a.n')){ step(gal(open), 1); return; }
    if(t.closest('.gal-f') || t.classList.contains('gal-img')){ openLb(gal(open)); return; }
    if(t.closest('.lb-a.p')){ stepLb(-1); return; }
    if(t.closest('.lb-a.n')){ stepLb(1); return; }
    if(t.closest('.lb-x') || t === lb){ closeLb(); return; }
    var send = t.closest('[data-send]');
    if(send){
      var one = send.getAttribute('data-send');
      var where = send.closest('.sh-b');
      var what = where && where.querySelector('.addr') ? where.querySelector('.addr').textContent : '';
      share([one], what);
      return;
    }
    var ask = t.closest('[data-ask]');
    if(ask){
      var f = ask.closest('.sh-b').querySelector('form.ask');
      f.hidden = false; ask.hidden = true;
      var n = f.querySelector('[name=name]'); if(n) n.focus();
      return;
    }
  });

  document.addEventListener('keydown', function(ev){
    if(ev.key === 'Escape'){
      if(cp && !cp.hidden){ cp.hidden = true; }
      else if(!lb.hidden) closeLb();
      else hide(false);
    }
    if(open < 0) return;
    if(ev.key === 'ArrowLeft'){ if(!lb.hidden) stepLb(-1); else step(gal(open), -1); }
    if(ev.key === 'ArrowRight'){ if(!lb.hidden) stepLb(1); else step(gal(open), 1); }
  });

  /* A swipe across a photograph, on the home and full screen alike. */
  var x0 = null;
  document.addEventListener('touchstart', function(ev){
    x0 = ev.touches && ev.touches[0] ? ev.touches[0].clientX : null;
  }, { passive: true });
  document.addEventListener('touchend', function(ev){
    if(x0 == null) return;
    var x1 = ev.changedTouches && ev.changedTouches[0] ? ev.changedTouches[0].clientX : x0;
    var d = x1 - x0; x0 = null;
    if(Math.abs(d) < 45) return;
    var inLb = !lb.hidden;
    var onGal = ev.target.closest && ev.target.closest('.gal');
    if(inLb) stepLb(d < 0 ? 1 : -1);
    else if(onGal && open >= 0) step(gal(open), d < 0 ? 1 : -1);
  }, { passive: true });

  window.addEventListener('popstate', function(){
    if(!lb.hidden){ closeLb(); return; }
    if(open >= 0) hide(true);
  });

  /* The inquiry goes to the same place the website's own form goes, so it lands
     in the CRM attributed to whoever sent the list — not an email nobody files. */
  document.addEventListener('submit', function(ev){
    var f = ev.target;
    if(!f.classList || !f.classList.contains('ask')) return;
    ev.preventDefault();
    var say = f.querySelector('.ask-s'), btn = f.querySelector('button[type=submit]');
    var d = {
      name: f.name.value, email: f.email.value, phone: f.phone.value,
      message: f.message.value, website: f.website.value,
      key: f.getAttribute('data-key'), agent: AGENT, list: ${JSON.stringify(rec.id)}
    };
    if(!d.name.trim()){ say.textContent = 'Please tell us your name.'; return; }
    if(!d.email.trim() && !d.phone.trim()){
      say.textContent = 'Please leave an email address or a phone number.'; return; }
    btn.disabled = true; say.textContent = 'Sending\\u2026';
    fetch('/api/listing-inquiry', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(d) })
      .then(function(r){ return r.json().catch(function(){ return {}; })
        .then(function(j){ if(!r.ok) throw new Error(j.error || 'that did not send'); return j; }); })
      .then(function(){
        f.innerHTML = '<p class="ask-ok">Thank you \\u2014 that has gone straight to '
          + SENDER + ', who will come back to you.</p>';
      })
      .catch(function(e){ btn.disabled = false; say.textContent = e.message; });
  });

  /* ------------------ ticking homes and passing them on ------------------ */
  var LIST_URL = ${JSON.stringify(origin + '/list/' + rec.id)};
  var AGENT_Q = AGENT ? '?agent=' + encodeURIComponent(AGENT) : '';
  var bar = document.getElementById('bar');
  var barN = document.getElementById('bar-n');
  var barClear = document.getElementById('bar-clear');
  var cp = document.getElementById('cp'), cpT = document.getElementById('cp-t');
  var HOMES = ${JSON.stringify(rows.length)};

  function picked(){
    return Array.prototype.slice
      .call(document.querySelectorAll('.pick input:checked'))
      .map(function(b){ return b.getAttribute('data-k'); });
  }
  function paintBar(){
    var n = picked().length;
    barClear.hidden = n === 0;
    barN.textContent = n
      ? n + (n === 1 ? ' home picked' : ' homes picked')
      : 'Share all ' + HOMES + (HOMES === 1 ? ' home' : ' homes');
  }
  /* The whole list when nothing is ticked, just the ticked ones when some are.
     ⚠ Built from the same page's own address, so a link that has been forwarded
     twice still works and still carries whoever sent the first one. */
  function shareUrl(keys){
    if(!keys || !keys.length) return LIST_URL + AGENT_Q;
    var sep = AGENT_Q ? '&' : '?';
    return LIST_URL + AGENT_Q + sep + 'only=' + keys.map(encodeURIComponent).join(',');
  }
  function copyBox(url){
    cpT.value = url;
    cp.querySelector('.cp-s').textContent = '';
    cp.hidden = false;
    try { cpT.focus(); cpT.setSelectionRange(0, url.length); } catch(e){}
  }
  /* ⚠ The phone's own share sheet first — that is how anybody actually sends a
     link to their husband. The copy box is the fallback, and on a desktop it is
     the only thing there is. A share the person cancels is not a failure and
     must not then throw a dialog at them. */
  function share(keys, what){
    var url = shareUrl(keys);
    if(navigator.share){
      navigator.share({ title: what || 'Homes on the Alabama Gulf Coast', url: url })
        .catch(function(err){
          if(err && (err.name === 'AbortError' || /abort|cancel/i.test(String(err.message||'')))) return;
          copyBox(url);
        });
      return;
    }
    copyBox(url);
  }

  document.addEventListener('change', function(ev){
    if(ev.target && ev.target.matches && ev.target.matches('.pick input')) paintBar();
  });

  document.getElementById('bar-go').addEventListener('click', function(){
    share(picked(), 'Homes on the Alabama Gulf Coast');
  });
  barClear.addEventListener('click', function(){
    Array.prototype.slice.call(document.querySelectorAll('.pick input'))
      .forEach(function(b){ b.checked = false; });
    paintBar();
  });
  document.getElementById('cp-x').addEventListener('click', function(){ cp.hidden = true; });
  cp.addEventListener('click', function(ev){ if(ev.target === cp) cp.hidden = true; });
  document.getElementById('cp-copy').addEventListener('click', function(){
    var say = cp.querySelector('.cp-s');
    function done(){ say.textContent = 'Copied. Paste it into a text or an email.'; }
    try {
      cpT.focus(); cpT.setSelectionRange(0, cpT.value.length);
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(cpT.value).then(done, function(){
          say.textContent = 'Press and hold the link above, then choose Copy.'; });
      } else if(document.execCommand('copy')) { done(); }
      else { say.textContent = 'Press and hold the link above, then choose Copy.'; }
    } catch(e){ say.textContent = 'Press and hold the link above, then choose Copy.'; }
  });

  paintBar();

  /* Opened straight onto a home — a link somebody forwarded with #home-2 on it. */
  if(/^#home-\\d+$/.test(location.hash)) show(+location.hash.slice(6), false);
  /* One home forwarded on its own opens straight onto it — there is nothing to
     choose between on a page holding a single home. */
  else if(HOMES === 1 && ${JSON.stringify(subset)}) show(0, false);
})();
</script>
</body></html>`);
});

/* What is coming up, for the CRM. Read-only. */
app.get('/api/posts/upcoming', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  const origin = PUBLIC_ORIGIN;
  const today = new Date().toISOString().slice(0, 10);
  let log = {};
  try { log = (await getSetting(POST_LOG)) || {}; } catch (e) {}
  const out = postCalendar(origin).map(p => {
    let on = p.on;
    if (p.every === 'quarterly') {
      let d = new Date(on + 'T00:00:00Z'); let guard = 0;
      while (d.toISOString().slice(0, 10) < today && guard++ < 60) d.setUTCMonth(d.getUTCMonth() + 3);
      on = d.toISOString().slice(0, 10);
    }
    return {
      id: p.id, on, what: p.what, link: p.link, text: p.text,
      expired: !!(p.until && today > p.until),
      done: !!log[p.id + ':' + on],
    };
  }).filter(x => !x.expired).sort((a, b) => a.on.localeCompare(b.on));
  res.json({ ok: true, today, posts: out });
});

/* ---------- Homeownership Assistance Program ---------- */
app.get('/help/down-payment-assistance', async (req, res) => {
  const d = PROGRAM_DATES.hap;
  res.type('html').send(programPage({
    program: 'hap',
    path: '/help/down-payment-assistance',
    image: '/og-hap.png',
    imageAlt: 'Baldwin County down payment assistance opens 21 September 2026',
    eyebrow: 'Baldwin County',
    title: 'Baldwin County down payment help — HAP opens 21 September 2026',
    h1: 'Baldwin County is opening down payment help on 21 September',
    desc: 'Baldwin County\u2019s CDBG-DR Homeownership Assistance Program helps income-qualified '
        + 'buyers cover the gap between what they can afford and what a home costs. The application '
        + 'portal opens 21 September 2026. Public meetings 15 and 16 September.',
    lede: 'Baldwin County has money set aside to help people buy a home here who cannot quite '
        + 'close the gap on their own. The application portal opens on <b>21 September 2026</b>, '
        + 'and there are two public meetings before it where you can get help with the application.',
    body: `
<div class="key">
  <div class="d">21 September 2026</div>
  <div class="s">The HAP application portal opens. Assistance programs like this one are usually
    limited &mdash; being ready on the day matters.</div>
</div>

<h2>What it actually does</h2>
<p>It is down payment assistance. The county describes it as helping low- to moderate-income
families afford a home by covering the gap between what they can afford and the actual cost of
a home. In practice that is the difference between being told no by a lender and getting keys.</p>
<ul>
  <li>Financial assistance for down payments, to help close the affordability gap</li>
  <li>Support for first-time and income-qualified buyers</li>
  <li>Guidance through the homebuying process</li>
</ul>

<h2>Who may qualify</h2>
<p>The county sets the rules, not us. Households earning <b>80% or less of Area Median Income</b>
who also meet one of the following:</p>
<ul>
  <li>Baldwin County residents during the storm events who remained in the County</li>
  <li>Residents who relocated after the storms and wish to return</li>
  <li>Individuals who were in the process of purchasing a storm-impacted home at the time of
      the disaster</li>
</ul>
<p>Income limits are set against HUD figures and depend on household size. The county publishes
the table, and the application asks the questions that decide it &mdash; we cannot tell you
whether you qualify and would not try to.</p>

<h2>The two public meetings</h2>
<p>Both are open to the public, and both are specifically to help people submit applications.</p>
${d.meetings.map(m => `<div class="meet"><b>${progEsc(m.when)}</b><span>${progEsc(m.where)}</span></div>`).join('\n')}

<h2>What to do before the portal opens</h2>
<p>The single most useful thing is to start a mortgage pre-approval now rather than on the day.
The county publishes a preferred vendor list for pre-approval, and going through a lender who
already knows the program saves a great deal of back and forth.</p>
<p>Gather what any lender will ask for: identification, income for everyone in the household,
recent tax returns, and anything documenting where you were living at the time of the storms.</p>`,
    faq: [
      { q: 'When does the Baldwin County HAP application portal open?',
        a: 'The portal is set to open on <b>21 September 2026</b>. Two public meetings are held '
          + 'before it, on 15 September in Foley and 16 September in Fairhope.' },
      { q: 'What is the income limit for Baldwin County HAP?',
        a: 'Households earning 80% or less of Area Median Income may qualify, and the exact figure '
          + 'depends on household size. Baldwin County publishes the HUD income limit table on the '
          + 'program page.' },
      { q: 'Do I have to be a first-time buyer?',
        a: 'The program supports first-time and income-qualified buyers, but the qualifying routes '
          + 'are tied to the storm events — having remained in the county, having relocated and '
          + 'wanting to return, or having been mid-purchase on a storm-impacted home. Check the '
          + 'county\u2019s own eligibility wording before assuming either way.' },
      { q: 'How much assistance does HAP provide?',
        a: 'It covers the gap between what a household can afford and the cost of the home, so the '
          + 'amount depends on the buyer and the property rather than being one fixed figure. The '
          + 'county\u2019s policies and procedures document sets out how it is calculated.' },
      { q: 'Can I use HAP on any house in Baldwin County?',
        a: 'The program has its own property and purchase requirements, and a home has to pass '
          + 'them as well as the buyer qualifying. That is worth knowing before you fall in love '
          + 'with something — it is one of the things we can check with you early.' },
      { q: 'Does it cost anything to apply?',
        a: 'Applying to the county program is not something we charge for and we are not paid by '
          + 'the county. We help because a buyer who can complete a purchase is a client.' },
    ],
    ctaHead: 'Get a reminder before the portal opens',
    ctaBody: 'We will email you a few days before 21 September, and again the morning it opens, '
           + 'with the link and what to have ready. Nothing else.',
    ctaBtn: 'Remind me',
    ctaDone: 'Done — we will be in touch before the portal opens.',
    ctaFine: 'We are a real estate brokerage, not the county. We do not administer this program, '
           + 'we cannot decide who qualifies, and we are not paid by it. By sending this you agree '
           + 'we may contact you about the program and about buying a home here. Every email has a '
           + 'one-click unsubscribe.',
    sourceName: 'Baldwin County Commission',
    source: d.source,
  }));
});

/* ---------- Strengthen Alabama Homes ---------- */
app.get('/help/fortified-roof-grant', async (req, res) => {
  const f = PROGRAM_DATES.fortified;
  res.type('html').send(programPage({
    program: 'fortified',
    path: '/help/fortified-roof-grant',
    image: '/og-fortified.png',
    imageAlt: 'Up to $10,000 toward a FORTIFIED roof in coastal Alabama',
    eyebrow: 'Coastal Alabama',
    title: 'Strengthen Alabama Homes: up to $10,000 toward a FORTIFIED roof',
    h1: 'There is up to $10,000 for a FORTIFIED roof, and it goes in minutes',
    desc: 'Strengthen Alabama Homes gives coastal homeowners up to $10,000 toward a FORTIFIED '
        + 'roof retrofit. Baldwin County windows open quarterly at 9:00 am and funds are first '
        + 'come, first served.',
    lede: 'Alabama will pay up to <b>$10,000</b> toward retrofitting your roof to the FORTIFIED '
        + 'standard. Insurers here are required by law to discount windstorm cover for FORTIFIED '
        + 'homes, so the grant pays for something that then keeps paying you back every year.',
    body: `
<div class="key">
  <div class="d">9:00 am, on the day</div>
  <div class="s">Baldwin County windows open quarterly and funds are first come, first served.
    They have been reported gone within minutes. Being logged in and ready before 9:00 is the
    whole game.</div>
</div>

<h2>Why a FORTIFIED roof is worth more here than almost anywhere</h2>
<p>Most standard homeowners policies on this coast exclude wind altogether, so wind is bought
separately &mdash; often through the Alabama Insurance Underwriting Association when private
carriers will not write it. Wind is usually the largest single line on a coastal premium.</p>
<p>Alabama is unusual: state law requires insurers to provide premium discounts or rate
reductions for qualifying FORTIFIED homes, on policies that include wind coverage. Wind is
usually the largest single line on a coastal premium, so that is money back every year
rather than a one-off.</p>
<!-- ⚠ NO PERCENTAGE. An earlier version said "reported 20-30%", which is a number this
     brokerage cannot stand behind for any particular house or carrier. Somebody reads it,
     budgets for it, gets less, and it was our page that said so. We are not insurance
     agents and the page now says where that question belongs. -->
<p>What the discount is worth on a specific home depends on your carrier and your policy,
and that is a question for your insurance agent rather than for us. It is worth asking
before you make an offer rather than after.</p>
<p>It is also about the house standing up. Homes built to FORTIFIED standards came through
Hurricane Sally markedly better than those that were not.</p>

<h2>What to do before the window opens</h2>
<ul>
  <li>Get an evaluation and a quote from a contractor who has done FORTIFIED work before &mdash;
      not every roofer has</li>
  <li>Have your documents together in advance, not on the morning</li>
  <li>Be logged in and ready before 9:00 am on opening day</li>
  <li>If you miss it, the next window is a quarter away &mdash; put it in the calendar now</li>
</ul>

<h2>If you are buying rather than owning</h2>
<p>Ask whether a property already has a FORTIFIED designation before you make an offer. It
changes what you will pay to insure it, and a certificate that transfers is worth money to you
on day one. It is one of the first things we check on a coastal property.</p>`,
    faq: [
      { q: 'How much is the Strengthen Alabama Homes grant?',
        a: 'Up to <b>$10,000</b> toward a FORTIFIED roof retrofit for an eligible coastal home.' },
      { q: 'When can I apply in Baldwin County?',
        a: 'Windows open quarterly at 9:00 am and are first come, first served. Funds have been '
          + 'reported to run out within minutes of opening, so being ready before the hour matters '
          + 'more than anything else.' },
      { q: 'Does a FORTIFIED roof actually lower my insurance in Alabama?',
        a: 'Alabama law requires insurers to provide premium discounts or rate reductions for '
          + 'qualifying FORTIFIED homes on policies that include wind coverage. Wind is usually '
          + 'the biggest part of a coastal premium. What that is worth on your own home depends '
          + 'on your carrier and your policy, so ask your insurance agent for the actual figure.' },
      { q: 'Does a metal roof count as FORTIFIED?',
        a: 'Not by itself. The roof has to be installed to the specific standard and certified '
          + 'through the FORTIFIED program — the material alone does not qualify it.' },
      { q: 'Does the FORTIFIED certificate transfer when the house is sold?',
        a: 'A designation is attached to the home and is worth asking about when you buy, because '
          + 'it affects what you will pay to insure it. Confirm the certificate and its date as '
          + 'part of your due diligence rather than assuming.' },
      { q: 'What if I miss the window?',
        a: 'The next one is a quarter away. That is time enough to line up a contractor and your '
          + 'paperwork so you are ready at 9:00 am rather than starting then.' },
    ],
    ctaHead: 'Get a reminder before the next window',
    ctaBody: 'We will email you a few days before the next Baldwin County window opens, and again '
           + 'the morning of, so you are not finding out afterwards.',
    ctaBtn: 'Remind me',
    ctaDone: 'Done — we will warn you before the next one.',
    ctaFine: 'We are a real estate brokerage. We do not administer this grant, we do not decide '
           + 'who receives it, and we are not paid by it or by any contractor. By sending this you '
           + 'agree we may contact you about the program and about property here. Every email '
           + 'has a one-click unsubscribe.',
    sourceName: 'Strengthen Alabama Homes',
    source: f.source,
  }));
});

/* ⚠ The reminder itself is a LEAD, written the same way every other lead is, so it lands in the
   CRM, gets a source, gets an owner and gets followed up. A capture form that writes somewhere
   nobody looks is the oldest failure in this codebase. */
app.post('/api/program/remind', async (req, res) => {
  const b = req.body || {};
  const program = String(b.program || '').slice(0, 24);
  const email = String(b.email || '').trim().slice(0, 160);
  if (!email || email.indexOf('@') < 1) return res.status(400).json({ error: 'A working email address, please.' });
  const label = program === 'hap' ? 'Down payment help (HAP)' : 'FORTIFIED roof grant';
  const id = 'lead_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const lead = {
    id,
    name: String(b.name || '').trim().slice(0, 120) || '(no name)',
    email,
    phone: String(b.phone || '').trim().slice(0, 40),
    /* ⚠ Its own source, so these never get mixed in with buyer or seller enquiries and can be
       mailed as a group when the date comes round. */
    source: program === 'hap' ? 'grant-hap' : 'grant-fortified',
    message: 'Asked to be reminded about ' + label + '.',
    stage: 'New', notes: '', lane: 'steady',
    createdAt: new Date().toISOString(),
    consentAt: new Date().toISOString(),
    assignedAgentId: '',
  };
  const ok = await setSetting('lead:' + id, lead);
  if (ok === false) {
    console.error('[program] reminder did not save for', email);
    return res.status(500).json({ error: 'That did not save. Please try again.' });
  }
  console.log('[program] reminder signup:', label, email);
  res.json({ ok: true });
});

app.get('/homes/:slug', async (req, res, next) => {
  const a = AREAS.find(x => x.slug === String(req.params.slug || '').toLowerCase());
  if (!a) return next();
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const who = String(req.query.agent || '').slice(0, 60).replace(/[^a-z0-9-]/gi, '');
    const [stats, articles] = await Promise.all([
      areaStats(a.city),
      articlesPublic().catch(() => []),
    ]);
    res.type('html').send(
      areaSeoHtml(a, stats, origin, who, await siteIsPrivate(), articles));
  } catch (e) {
    console.error('[areas]', e.message);
    next();
  }
});

/* The index, so the twelve pages are reachable by a crawler and by a person. */
app.get('/homes', async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const esc = t => String(t || '').replace(/</g, '&lt;');
  const priv = await siteIsPrivate();
  res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Where to buy on the Alabama Gulf Coast | ${esc(BROKERAGE_NAME)}</title>
<meta name="description" content="Live listing counts and price ranges for every town we cover in Baldwin County.">
<link rel="canonical" href="${origin}/homes">${priv ? '\n<meta name="robots" content="noindex,nofollow">' : ''}
<style>body{margin:0;background:#FBFAF7;color:#141A3C;font-family:'Public Sans',system-ui,sans-serif;line-height:1.7}
.w{max-width:760px;margin:0 auto;padding:38px 22px 70px}a{color:#141A3C;text-decoration:none}
h1{font-family:Georgia,serif;font-size:34px;font-weight:400;margin:0 0 8px}
.s{color:#5A6178;margin:0 0 26px}
.it{display:block;padding:18px 0;border-bottom:1px solid rgba(20,26,60,.1)}
.it .t{font-family:Georgia,serif;font-size:21px}
.it .b{font-size:14px;color:#5A6178;margin-top:4px;line-height:1.55}
.it:hover .t{color:#C89B4E}
.ft{margin-top:28px;font-size:13px;color:#7A8199}</style></head><body><div class="w">
<h1>Where to buy on this coast</h1>
<p class="s">${AREAS.length} communities, each with what is actually on the market there today.</p>
${AREAS.map(a => `<a class="it" href="${origin}/homes/${a.slug}">
  <div class="t">${esc(a.name)}</div>
  <div class="b">${esc(a.blurb.slice(0, 150))}${a.blurb.length > 150 ? '\u2026' : ''}</div></a>`).join('')}
<div class="ft">${esc(BROKERAGE_NAME)} &middot; ${esc(BROKERAGE_PHONE)}<br>
<a href="${origin}/">Search every active listing</a></div>
</div></body></html>`);
});

/* ================= PUBLIC PROFILE SWITCH (server 159) =================
   ⚠ An agent can now exist in the CRM — sign in, work leads, find bugs — without a
   public page. Their profile goes live only when the broker says so.

   ⚠ Stored in settings, not as a column on the agents table, because adding a column
   means a Supabase migration the broker has to run by hand. A map of id -> boolean
   needs no schema change and works the moment this deploys.

   ⚠ ANYONE NOT IN THE MAP IS PUBLIC. That is deliberate: every agent who exists today
   stays live exactly as they are. Only agents created from here on are hidden, and
   they are written into the map as false at creation. Flip that default and you take
   the broker's own page off the internet without telling him. */
/* ⚠ NOT 'settings:agentPublic'. There is already a per-agent key of the form
   'agentPublic:<id>' holding public phone, email and licensed states. Two keys one
   character apart, holding different shapes, is a trap for whoever reads this next. */
const AGENT_LIVE = 'settings:agentProfileLive';

async function agentPublicMap() {
  try {
    const m = await getSetting(AGENT_LIVE);
    return (m && typeof m === 'object') ? m : {};
  } catch (e) { return {}; }
}

function agentIsPublic(map, id) {
  return map[id] !== false;          // absent or true => public
}

/* Broker sets it. Returns the whole map so the screen never guesses. */
/* ⚠ THIS ROUTE DID NOT EXIST, and that is why no CMA has ever had a headshot
   or a logo on it without one being uploaded by hand each time. The builder has
   been asking for it since the branding was added; Express had nothing to answer
   with, so the request fell through to the SPA catch-all and came back as the
   index page. The front end got HTML where it expected JSON, swallowed the
   error, and carried on with an empty brand — silently, every time.

   ⚠ The agent's OWN branding, readable by that agent or by staff. It is not the
   public bio route: it answers whether or not the profile is set live, because
   an agent who has not published a bio still has a headshot and still builds
   CMAs. Nothing here goes to a visitor. */
app.get('/api/agent/:id/public', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '');
  if (sess.agentId !== id && !isStaff(sess)) {
    return res.status(403).json({ error: 'That is not your profile.' });
  }
  res.set('Cache-Control', 'no-store');

  const profile = (await getSetting('agentPublic:' + id)) || {};
  let row = {};
  if (supabase) {
    try {
      const { data } = await supabase.from('agents')
        .select('id,name,email,phone,role').eq('id', id).maybeSingle();
      row = data || {};
    } catch (e) { /* the profile alone is enough to brand a report */ }
  }

  res.json({
    ok: true,
    id,
    name: row.name || sess.name || '',
    title: profile.title || '',
    photo: profile.photo || '',
    logo: profile.logo || '',
    teamName: profile.teamName || '',
    publicPhone: profile.publicPhone || row.phone || BROKERAGE_PHONE,
    email: profile.publicEmail || row.email || '',
    licenseNumbers: profile.licenseNumbers || {},
    licensedStates: licensedStatesOf(profile),
    /* How this agent last framed their headshot on a CMA, so the next one opens
       the way they left it rather than needing cropping again. */
    cmaFrame: profile.cmaFrame || null,
  });
});

app.post('/api/agent/:id/public', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  const id = String(req.params.id || '');
  const live = !!(req.body || {}).live;
  const map = await agentPublicMap();
  map[id] = live;
  const ok = await setSetting(AGENT_LIVE, map);
  if (ok === false) return res.status(500).json({ error: 'That did not save.' });
  console.log(`[agent] ${sess.name} set profile ${live ? 'LIVE' : 'hidden'} for ${id}`);
  res.json({ ok: true, live, map });
});

/* ⚠ PHOTO AND LOGO ONLY, merged server-side. Saving these from the CMA builder
   through the full profile route would mean the browser reading the whole
   profile, changing two fields and writing it all back — and anything it failed
   to read, such as a bio edited on another device a minute earlier, would be
   silently erased. This route touches the two fields it is given and nothing
   else, so a headshot saved from the CMA cannot cost somebody their bio.

   It exists because an agent should upload their headshot once, not once per
   report. The crop rides along so every new CMA starts framed the way they
   framed it. */
app.post('/api/agent/:id/brand', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  const id = String(req.params.id || '');
  if (sess.agentId !== id && !isStaff(sess)) {
    return res.status(403).json({ error: 'You can only change your own branding.' });
  }

  const b = req.body || {};
  const cleanPhoto = v => {
    const t = String(v || '');
    if (t.length > 900000) return null;          // too big: refuse, do not truncate
    if (t && !/^(https?:\/\/|data:image\/(jpeg|png|webp);base64,)/.test(t)) return null;
    return t;
  };
  const cleanFrame = f => {
    if (!f || typeof f !== 'object') return undefined;
    const n = (v, d) => { const x = Number(v); return isFinite(x) ? x : d; };
    return {
      zoom: Math.min(4, Math.max(1, n(f.zoom, 1))),
      x: Math.min(100, Math.max(0, n(f.x, 50))),
      y: Math.min(100, Math.max(0, n(f.y, 18))),
    };
  };

  const key = 'agentPublic:' + id;
  const existing = (await getSetting(key)) || {};
  const next = { ...existing };

  if (b.photo !== undefined) {
    const p = cleanPhoto(b.photo);
    if (p === null) return res.status(422).json({ error: 'That image is too large or not an image.' });
    next.photo = p;
  }
  if (b.logo !== undefined) {
    const l = cleanPhoto(b.logo);
    if (l === null) return res.status(422).json({ error: 'That logo is too large or not an image.' });
    next.logo = l;
  }
  if (b.cmaFrame !== undefined) {
    const f = cleanFrame(b.cmaFrame);
    if (f) next.cmaFrame = f;
  }

  const ok = await setSetting(key, next);
  if (ok === false) return res.status(500).json({ error: 'That did not save.' });
  console.log(`[brand] ${sess.name || id} updated ${Object.keys(b).join(', ')}`);
  res.json({ ok: true, photo: !!next.photo, logo: !!next.logo, cmaFrame: next.cmaFrame || null });
});

app.get('/api/agent/public-map', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  res.json({ ok: true, map: await agentPublicMap() });
});

app.get('/:slug', async (req, res, next) => {
  const slug = req.params.slug || '';
  if (slug.startsWith('api') || slug.includes('.')) return next();
  if (!CRAWLER_UA_PATTERN.test(req.headers['user-agent'] || '')) return next();
  try {
    const a = await loadAgentForSeo(slug);
    if (!a) return next();
    const origin = `${req.protocol}://${req.get('host')}`;
    console.log(`[seo] served agent page for ${slug}`);
    res.set('Content-Type', 'text/html; charset=utf-8').send(agentSeoHtml(a, origin));
  } catch (e) {
    console.error('[seo] agent page failed:', e.message);
    next();
  }
});

/* robots.txt moved below — it now depends on whether the site is private. */

/* Agent pages are the ones worth indexing individually — listings come and go
   and belong to the MLS, so they are deliberately left out. */
/* ---------- articles: SEO pages the newsletter also uses ----------
   The same writing does two jobs. A piece written for the monthly nurture email
   is also an indexable page at /insights/<slug>, so a stranger searching "gulf
   shores condo fees" lands on it with a lead form attached, and the newsletter
   sends traffic to your own domain rather than someone else's.

   Before this the whole site had two indexable page types: the homepage and
   agent bios. Every article added here is another way to be found. */
/* ⚠ Disclaimers are applied by the template, never by the author.
   Talking about insurance premiums, deductibles, loan terms or tax treatment
   edges toward advice that requires a licence we do not hold. A real estate
   licence is not an insurance licence, a mortgage licence, or a CPA.

   Articles carry a topic tag. Anything touching insurance, financing or tax gets
   the stronger wording on top of the general one. If an author forgets the tag,
   the keyword scan below catches it anyway — the failure mode is an extra
   disclaimer, not a missing one.

   ⚠ Have your attorney read this wording once. It is written to be sensible, not
   to be legal advice, and it is the kind of thing worth getting signed off. */
const DISCLAIMER_GENERAL =
  'This article is general information about the Alabama Gulf Coast market and is '
  + 'not advice about any specific property or situation. Market conditions change. '
  + 'Nothing here creates an agency relationship.';

/* ⚠ The same disclaimer, minus the word "article". DISCLAIMER_GENERAL was written
   for blog posts and then pasted onto the welcome email and the market letter, neither
   of which is an article — so an introduction to the site arrived describing itself as
   one, and the broker read it and reasonably asked where the article was. A disclaimer
   that misnames the thing it is attached to undermines the disclaimer. */
const DISCLAIMER_EMAIL =
  'This email is general information about the Alabama Gulf Coast market and is '
  + 'not advice about any specific property or situation. Market conditions change. '
  + 'Nothing here creates an agency relationship.';

const DISCLAIMER_REGULATED =
  'We are licensed real estate agents. We are not insurance agents, mortgage '
  + 'brokers, lenders, attorneys or tax advisers, and nothing here is insurance, '
  + 'lending, legal or tax advice. Figures are general estimates that vary by '
  + 'property, carrier, lender and individual circumstances — they are not quotes '
  + 'and should not be relied on. Get quotes and advice from a licensed professional '
  + 'in the relevant field before making any decision.';

const REGULATED_WORDS = /insur|premium|deductible|mortgage|lender|loan|interest rate|financ|tax|escrow|apprais|flood zone|wind mitigation/i;

function articleRegulated(a) {
  if (a.topic === 'regulated') return true;
  if (a.topic === 'general') return false;
  return REGULATED_WORDS.test(String(a.title || '') + ' ' + String(a.body || ''));
}

function previewToken(slug) {
  return crypto.createHmac('sha256', HR_KEY || 'fallback')
    .update('preview:' + slug).digest('hex').slice(0, 16);
}

/* ---------- article artwork ----------
   Drawn here rather than photographed: no licence to worry about, it carries the
   brand, and it is a couple of kilobytes. Keyed by article id so an article
   without one simply renders without a header image. */
const ARTICLE_ART = {
  /* ⚠ Details verified August 2026 against the resorts' own material and Historic Hotels
     of America. Room counts, amenities and unit sizes change with renovations — re-check
     before re-publishing rather than assuming these stay true. */
  art_landmarks: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Two tall towers beside a long low resort building under live oaks">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M40 40 C170 26, 300 30, 400 42"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M92 212 V72 H150 V212"/><path d="M166 212 V44 H224 V212"/></g>
<g stroke="#C89B4E" stroke-width="3" fill="none" opacity=".75" stroke-linecap="round">
<path d="M104 100 H138"/><path d="M104 132 H138"/><path d="M104 164 H138"/>
<path d="M178 76 H212"/><path d="M178 108 H212"/><path d="M178 140 H212"/><path d="M178 172 H212"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M414 212 V152 L500 112 L586 152 V212"/><path d="M448 212 V178 H478 V212"/>
<path d="M520 176 H556"/></g>
<g stroke="#0E1433" stroke-width="4.5" fill="none" stroke-linecap="round">
<path d="M646 212 V132"/><path d="M646 150 C616 140, 604 116, 616 98"/>
<path d="M646 150 C676 140, 690 116, 678 98"/><path d="M646 128 C628 118, 622 100, 632 86"/>
<path d="M646 128 C666 118, 674 100, 664 86"/></g>
</svg>`,

  /* ⚠ Named places here are long-standing institutions rather than new openings, and the
     article says explicitly that restaurants change. Do not add a new place to this list
     without a reason to think it will still be there in two years. */
  art_food: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A shrimp, an oyster on the half shell and a plate">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 206 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M40 44 C170 30, 320 34, 440 46"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M96 168 C96 122, 140 100, 186 108 C222 114, 236 142, 220 164 C206 182, 176 180, 170 160"/>
<path d="M96 168 C112 190, 148 194, 172 182"/>
<path d="M186 108 L206 88"/><path d="M186 108 L214 100"/><circle cx="176" cy="124" r="3.5"/></g>
<g stroke="#C89B4E" stroke-width="3" fill="none" opacity=".8" stroke-linecap="round">
<path d="M124 148 C136 158, 152 162, 166 158"/><path d="M132 132 C144 142, 160 146, 174 142"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M320 178 C300 150, 316 112, 356 104 C398 96, 428 126, 416 158 C408 178, 366 190, 320 178 Z"/></g>
<g stroke="#C89B4E" stroke-width="3.5" fill="none" stroke-linecap="round">
<path d="M340 156 C352 138, 380 130, 400 140"/><path d="M348 168 C362 150, 388 144, 406 152"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M508 182 C508 146, 546 122, 596 122 C646 122, 684 146, 684 182 Z"/>
<path d="M492 182 H700"/></g>
<g stroke="#C89B4E" stroke-width="3.5" fill="none" stroke-linecap="round">
<path d="M556 154 C568 144, 590 142, 604 150"/><path d="M572 168 C586 158, 610 158, 624 166"/></g>
</svg>`,

  art_fishing: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A fishing rod and line over water with a fish below">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 196 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".5" stroke-linecap="round">
<path d="M0 216 C90 204, 190 224, 300 212"/><path d="M340 232 C440 220, 560 238, 700 224"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M104 196 L262 66"/><path d="M132 172 L142 190"/><path d="M164 146 L176 164"/></g>
<path d="M262 66 C316 92, 356 128, 372 172" stroke="#0E1433" stroke-width="2.5" fill="none" opacity=".7"/>
<g stroke="#C89B4E" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M372 172 L366 186 L378 190 Z"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M470 152 C512 122, 588 122, 624 152 C588 182, 512 182, 470 152 Z"/>
<path d="M624 152 L664 130 L664 174 Z"/><circle cx="504" cy="146" r="3.5"/></g>
</svg>`,

  art_jobs: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A bridge between a house and an office tower">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M46 166 L104 118 L162 166"/><path d="M62 154 V212"/><path d="M146 154 V212"/>
<path d="M90 212 V184 H118 V212"/></g>
<g stroke="#C89B4E" stroke-width="5" fill="none" stroke-linecap="round">
<path d="M186 176 C280 108, 428 108, 522 176"/></g>
<g stroke="#0E1433" stroke-width="3" fill="none" stroke-linecap="round" opacity=".55">
<path d="M240 138 V176"/><path d="M300 120 V176"/><path d="M354 116 V176"/>
<path d="M408 120 V176"/><path d="M468 138 V176"/></g>
<path d="M186 176 H522" stroke="#0E1433" stroke-width="4" stroke-linecap="round"/>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M566 212 V96 H660 V212"/></g>
<g stroke="#0E1433" stroke-width="3.5" fill="none" opacity=".6" stroke-linecap="round">
<path d="M588 122 H638"/><path d="M588 150 H638"/><path d="M588 178 H638"/></g>
</svg>`,

  art_nightlife: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="String lights over a low skyline with a moon">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<path d="M40 56 C180 104, 320 104, 460 60 C560 30, 640 46, 690 62"
  stroke="#0E1433" stroke-width="3" fill="none" stroke-linecap="round"/>
<g stroke="#C89B4E" stroke-width="3.5" fill="none" stroke-linecap="round">
<path d="M108 82 V96"/><path d="M176 96 V110"/><path d="M248 100 V114"/><path d="M320 96 V110"/>
<path d="M392 82 V96"/><path d="M456 66 V80"/><path d="M528 48 V62"/><path d="M604 46 V60"/></g>
<g fill="#C89B4E" opacity=".85">
<circle cx="108" cy="102" r="5"/><circle cx="176" cy="116" r="5"/><circle cx="248" cy="120" r="5"/>
<circle cx="320" cy="116" r="5"/><circle cx="392" cy="102" r="5"/><circle cx="456" cy="86" r="5"/>
<circle cx="528" cy="68" r="5"/><circle cx="604" cy="66" r="5"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M70 212 V166 H164 V212"/><path d="M196 212 V146 H274 V212"/>
<path d="M306 212 V178 H396 V212"/><path d="M428 212 V158 H510 V212"/>
<path d="M542 212 V184 H646 V212"/></g>
<g stroke="#C89B4E" stroke-width="3" fill="none" opacity=".7">
<path d="M96 186 H120"/><path d="M222 170 H246"/><path d="M334 194 H358"/><path d="M456 180 H480"/></g>
</svg>`,

  art_funfacts: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A lighthouse, a ship and a crescent moon over water">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 200 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".5" stroke-linecap="round">
<path d="M0 222 C110 210, 220 230, 340 216"/><path d="M380 236 C500 224, 610 240, 718 228"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M84 200 L102 88 H140 L158 200"/><path d="M96 132 H146"/>
<path d="M98 88 H144"/><path d="M110 88 V70 H132 V88"/></g>
<g stroke="#C89B4E" stroke-width="3.5" fill="none" stroke-linecap="round">
<path d="M162 96 L206 78"/><path d="M162 112 L208 112"/><path d="M80 96 L36 78"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M392 200 L420 168 H556 L584 200 Z"/><path d="M488 168 V88"/>
<path d="M488 100 L548 128 L488 144 Z"/><path d="M488 100 L430 128 L488 144 Z"/></g>
<path d="M640 66 C616 74, 616 112, 640 120 C620 132, 592 112, 592 92 C592 72, 620 56, 640 66 Z"
  stroke="#C89B4E" stroke-width="4" fill="none" stroke-linejoin="round"/>
</svg>`,

  /* ⚠ Rent averages checked August 2026 across several listing sites, which disagreed by
     roughly $50 a month. The article gives a shape and a range rather than a figure, and
     says so, because a precise number here would be wrong within a quarter. */
  art_rent: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Two houses, one with a for rent sign, beside a calendar">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M40 42 C150 28, 280 32, 380 44"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M62 162 L128 108 L194 162"/><path d="M78 150 V212"/><path d="M178 150 V212"/>
<path d="M110 212 V180 H146 V212"/></g>
<g stroke="#0E1433" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M232 212 V150"/><path d="M232 150 H316 V190 H232"/></g>
<g stroke="#C89B4E" stroke-width="3.5" fill="none" stroke-linecap="round">
<path d="M248 166 H300"/><path d="M248 178 H286"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".5">
<path d="M360 168 L414 122 L468 168"/><path d="M374 158 V212"/><path d="M454 158 V212"/></g>
<g stroke="#0E1433" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M528 196 V116 H668 V196 Z"/><path d="M528 142 H668"/>
<path d="M560 116 V100"/><path d="M636 116 V100"/></g>
<g stroke="#C89B4E" stroke-width="4" fill="none" stroke-linecap="round">
<path d="M556 166 H584"/><path d="M612 166 H640"/><path d="M556 182 H584"/></g>
</svg>`,

  /* ⚠ Facility names and locations checked August 2026. South Baldwin Regional Medical
     Center rebranded to Baldwin Health and both names are still in local use, which is
     why the article gives both. The Thomas Hospital tower was due fall 2026 — CHECK
     WHETHER IT HAS OPENED before this is re-published. */
  art_healthcare: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A medical cross beside a road and a building">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M420 42 C520 28, 610 32, 690 44"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M84 212 V116 H236 V212"/><path d="M120 146 H140"/><path d="M130 136 V156"/>
<path d="M172 146 H192"/><path d="M182 136 V156"/><path d="M120 180 H140"/><path d="M172 180 H192"/></g>
<g stroke="#C89B4E" stroke-width="6" fill="none" stroke-linecap="round">
<path d="M298 212 C330 168, 380 160, 430 168 C482 176, 520 168, 556 140"/></g>
<g stroke="#0E1433" stroke-width="4" fill="none" stroke-linecap="round" opacity=".5">
<path d="M318 196 H344"/><path d="M372 178 H398"/><path d="M428 174 H454"/><path d="M486 168 H512"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M572 212 V128 H676 V212"/><path d="M604 158 H644"/><path d="M624 138 V178"/></g>
</svg>`,

  /* ⚠ Rates and phone numbers checked August 2026 against Baldwin County, Baldwin EMC and
     the city utilities. The kWh figures are averages and move; the article says so and
     gives no monthly bill estimate, because that depends entirely on the house. */
  art_utilities: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A house with a power line, a water drop and a flame beside it">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M40 44 C160 30, 300 34, 420 46"/></g>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M96 164 L172 106 L248 164"/><path d="M114 152 V212"/><path d="M230 152 V212"/>
<path d="M154 212 V178 H190 V212"/></g>
<g stroke="#0E1433" stroke-width="4" fill="none" stroke-linecap="round">
<path d="M330 212 V96"/><path d="M300 112 H360"/><path d="M306 132 H354"/>
<path d="M248 140 C282 128, 306 122, 330 118"/></g>
<g stroke="#C89B4E" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M330 118 C378 126, 420 140, 452 158"/></g>
<g stroke="#0E1433" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M496 196 C476 178, 490 154, 506 138 C522 154, 536 178, 516 196 Z"/></g>
<g stroke="#C89B4E" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M596 198 C572 176, 596 152, 604 132 C614 156, 640 176, 616 198 Z"/>
<path d="M604 190 C594 180, 602 168, 606 158" opacity=".7"/></g>
</svg>`,

  /* ⚠ Every figure here was checked in August 2026 against the City of Orange Beach, the
     City of Gulf Shores and Alabama State Parks. Parking rates on this coast changed on
     1 January 2026 and will change again. The article says when it was checked and tells
     people to confirm at the kiosk, because a stale fee on a page carrying schema markup
     is worse than no page at all. RE-CHECK THIS EVERY JANUARY. */
  art_beaches: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A beach boardwalk over dunes with a parking sign and a dog on a leash">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".5" stroke-linecap="round">
<path d="M300 44 C400 30, 520 34, 690 46"/><path d="M330 74 C430 60, 540 64, 684 76"/></g>
<g stroke="#0E1433" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M60 212 V150"/><path d="M60 150 H132 V186 H60"/></g>
<text x="72" y="176" font-family="Helvetica,Arial,sans-serif" font-size="26" font-weight="bold" fill="#0E1433">P</text>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M196 196 L336 150 L476 174"/><path d="M196 212 V196"/><path d="M266 190 V212"/>
<path d="M336 176 V212"/><path d="M406 176 V212"/><path d="M476 200 V212"/></g>
<g stroke="#C89B4E" stroke-width="3" fill="none" opacity=".8" stroke-linecap="round">
<path d="M180 212 C230 196, 268 200, 300 206"/><path d="M420 212 C460 198, 500 202, 540 208"/></g>
<g stroke="#0E1433" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M556 212 V186"/><path d="M556 186 H600"/><path d="M600 186 V206"/>
<path d="M566 206 V212"/><path d="M590 206 V212"/><circle cx="612" cy="180" r="11"/>
<path d="M620 170 L628 162"/></g>
<path d="M556 186 C540 168, 546 150, 562 146" stroke="#C89B4E" stroke-width="3" fill="none" stroke-linecap="round"/>
</svg>`,

  /* ⚠ 720x260, same box and palette as the others above. Line art only, no photographs:
     the whole set has to look like one publication, and a stock photo beside a drawing
     makes both look worse. */
  art_newbuild_agent: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Two figures either side of a table, one house behind each">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>

<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".5" stroke-linecap="round">
<path d="M40 44 C150 30, 260 34, 340 46"/><path d="M382 46 C470 32, 580 34, 684 48"/></g>

<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M96 168 L152 122 L208 168"/><path d="M112 156 V212"/><path d="M192 156 V212"/>
<path d="M138 212 V180 H166 V212"/></g>

<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity=".55">
<path d="M512 168 L568 122 L624 168"/><path d="M528 156 V212"/><path d="M608 156 V212"/>
<path d="M554 212 V180 H582 V212"/></g>

<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round">
<circle cx="300" cy="132" r="17"/><path d="M300 152 V190"/><path d="M300 166 L276 184"/>
<path d="M300 190 L286 212"/><path d="M300 190 L314 212"/></g>

<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" opacity=".55">
<circle cx="420" cy="132" r="17"/><path d="M420 152 V190"/><path d="M420 166 L444 184"/>
<path d="M420 190 L406 212"/><path d="M420 190 L434 212"/></g>

<path d="M268 186 H452" stroke="#C89B4E" stroke-width="6" stroke-linecap="round"/>
<path d="M360 186 V212" stroke="#C89B4E" stroke-width="4" stroke-linecap="round" opacity=".7"/>
</svg>`,

  art_newbuild_inspection: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A house frame before drywall, with a magnifying glass over the studs">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>

<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M36 40 C140 26, 250 30, 336 42"/><path d="M400 40 C500 26, 600 30, 690 42"/></g>

<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M150 150 L330 74 L510 150"/>
<path d="M172 142 V212"/><path d="M488 142 V212"/></g>

<g stroke="#0E1433" stroke-width="3.5" fill="none" stroke-linecap="round" opacity=".75">
<path d="M214 150 V212"/><path d="M256 150 V212"/><path d="M298 150 V212"/>
<path d="M340 150 V212"/><path d="M382 150 V212"/><path d="M424 150 V212"/>
<path d="M172 176 H488"/></g>

<g stroke="#C89B4E" stroke-width="3" fill="none" opacity=".85" stroke-linecap="round">
<path d="M330 92 L214 142"/><path d="M330 92 L446 142"/></g>

<g stroke="#0E1433" stroke-width="6" fill="none" stroke-linecap="round">
<circle cx="392" cy="150" r="52" fill="#F6EEDC"/>
<circle cx="392" cy="150" r="52"/>
<path d="M430 188 L468 226"/></g>

<g stroke="#C89B4E" stroke-width="4" fill="none" stroke-linecap="round">
<path d="M370 150 L385 166 L416 132"/></g>
</svg>`,

  art_insurance: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A house in high wind with a figure watching">
<rect width="720" height="260" fill="#F6EEDC"/>
<g stroke="#C89B4E" stroke-width="2.5" fill="none" opacity=".55" stroke-linecap="round">
<path d="M40 58 C130 36, 220 36, 300 54"/><path d="M20 88 C120 62, 240 62, 330 84"/>
<path d="M56 118 C140 98, 210 100, 268 112"/><path d="M30 158 C110 142, 176 144, 224 152"/></g>
<path d="M0 212 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<path d="M628 212 C622 178, 612 150, 578 130" stroke="#0E1433" stroke-width="6" fill="none" stroke-linecap="round"/>
<g stroke="#0E1433" stroke-width="5" fill="none" stroke-linecap="round" opacity=".9">
<path d="M578 130 C548 118, 520 118, 498 128"/><path d="M578 130 C552 132, 528 142, 512 158"/>
<path d="M578 130 C556 106, 532 96, 508 96"/></g>
<g transform="rotate(-5 430 172)">
<rect x="368" y="152" width="126" height="60" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M356 152 L431 106 L506 152 Z" fill="#C89B4E" stroke="#0E1433" stroke-width="3" stroke-linejoin="round"/>
<rect x="404" y="176" width="30" height="36" fill="#0E1433"/>
<rect x="448" y="168" width="26" height="20" fill="#4A7A9B" stroke="#0E1433" stroke-width="2.5"/></g>
<g fill="#C89B4E" stroke="#0E1433" stroke-width="2">
<rect x="300" y="100" width="26" height="14" rx="2" transform="rotate(-24 313 107)"/>
<rect x="252" y="128" width="22" height="12" rx="2" transform="rotate(-38 263 134)"/></g>
<g transform="translate(150 128)">
<circle cx="0" cy="0" r="15" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<ellipse cx="0" cy="6" rx="4" ry="5.5" fill="#0E1433"/>
<circle cx="-5.5" cy="-4" r="1.8" fill="#0E1433"/><circle cx="5.5" cy="-4" r="1.8" fill="#0E1433"/>
<path d="M-14 84 L-14 28 Q0 18 14 28 L14 84" fill="#0E1433"/>
<path d="M14 32 C26 24, 22 8, 8 10" stroke="#0E1433" stroke-width="6" fill="none" stroke-linecap="round"/>
<path d="M-14 32 C-28 40, -30 58, -22 68" stroke="#0E1433" stroke-width="6" fill="none" stroke-linecap="round"/></g></svg>`,

  art_condofees: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Two condo towers, one with many included layers and one with few">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 224 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<rect x="150" y="52" width="150" height="172" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<g fill="#C89B4E" opacity=".92"><rect x="150" y="52" width="150" height="24"/>
<rect x="150" y="88" width="150" height="24"/><rect x="150" y="124" width="150" height="24"/>
<rect x="150" y="160" width="150" height="24"/><rect x="150" y="196" width="150" height="24"/></g>
<rect x="150" y="52" width="150" height="172" fill="none" stroke="#0E1433" stroke-width="3"/>
<rect x="420" y="52" width="150" height="172" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<rect x="420" y="196" width="150" height="24" fill="#C89B4E" opacity=".92"/>
<g stroke="#0E1433" stroke-width="2" opacity=".2" stroke-dasharray="7 7">
<path d="M420 76 H570"/><path d="M420 112 H570"/><path d="M420 148 H570"/><path d="M420 184 H570"/></g>
<rect x="420" y="52" width="150" height="172" fill="none" stroke="#0E1433" stroke-width="3"/>
<g transform="translate(360 132)"><circle r="30" fill="#0E1433"/>
<text y="9" text-anchor="middle" font-family="Georgia,serif" font-size="30" fill="#E8D2A0">?</text></g>
<text x="360" y="32" text-anchor="middle" font-family="sans-serif" font-size="12.5" letter-spacing="2.5" font-weight="700" fill="#C89B4E">WHAT THE FEE COVERS</text>
<text x="225" y="248" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#0E1433">$$$ / month</text>
<text x="495" y="248" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#0E1433">$ / month</text></svg>`,

  art_wherelive: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A stylised coastline with four places marked">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 186 C120 172, 240 204, 360 192 C480 180, 600 204, 720 190 L720 260 L0 260 Z" fill="#4A7A9B" opacity=".85"/>
<g stroke="#fff" stroke-width="2.5" fill="none" opacity=".45" stroke-linecap="round">
<path d="M60 220 c18 -8 34 8 52 0"/><path d="M250 236 c18 -8 34 8 52 0"/>
<path d="M470 220 c18 -8 34 8 52 0"/><path d="M620 238 c18 -8 34 8 52 0"/></g>
<path d="M0 186 C120 172, 240 204, 360 192 C480 180, 600 204, 720 190" stroke="#C89B4E" stroke-width="4" fill="none"/>
<g font-family="sans-serif" font-size="12" font-weight="700" fill="#0E1433" text-anchor="middle">
<g transform="translate(105 178)"><circle r="9" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M0 -9 L0 -46" stroke="#0E1433" stroke-width="2.5"/>
<rect x="-50" y="-70" width="100" height="24" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text y="-53">Fort Morgan</text></g>
<g transform="translate(285 196)"><circle r="12" fill="#C89B4E" stroke="#0E1433" stroke-width="3"/>
<path d="M0 -12 L0 -66" stroke="#0E1433" stroke-width="2.5"/>
<rect x="-52" y="-90" width="104" height="24" rx="3" fill="#C89B4E" stroke="#0E1433" stroke-width="2.5"/>
<text y="-73">Gulf Shores</text></g>
<g transform="translate(455 185)"><circle r="11" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M0 -11 L0 -46" stroke="#0E1433" stroke-width="2.5"/>
<rect x="-54" y="-70" width="108" height="24" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text y="-53">Orange Beach</text></g>
<g transform="translate(632 196)"><circle r="9" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M0 -9 L0 -40" stroke="#0E1433" stroke-width="2.5"/>
<rect x="-50" y="-64" width="100" height="24" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text y="-47">Orange Beach</text></g></g>
<text x="20" y="30" font-family="sans-serif" font-size="12" letter-spacing="2.5" font-weight="700" fill="#C89B4E">THIRTY MILES, FOUR MARKETS</text></svg>`,

  art_firsttime: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Four numbered steps along a path toward a house">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M40 190 C170 190, 170 96, 300 96 C430 96, 430 190, 560 190" stroke="#C89B4E" stroke-width="4" fill="none" stroke-dasharray="10 8"/>
<g font-family="sans-serif" text-anchor="middle">
<g transform="translate(40 190)"><circle r="26" fill="#0E1433"/><text y="7" font-size="20" fill="#E8D2A0" font-weight="700">1</text>
<text y="52" font-size="12.5" font-weight="700" fill="#0E1433">Talk to a lender</text></g>
<g transform="translate(300 96)"><circle r="26" fill="#0E1433"/><text y="7" font-size="20" fill="#E8D2A0" font-weight="700">2</text>
<text y="-38" font-size="12.5" font-weight="700" fill="#0E1433">Decide how you</text>
<text y="-22" font-size="12.5" font-weight="700" fill="#0E1433">will use it</text></g>
<g transform="translate(430 152)"><circle r="26" fill="#0E1433"/><text y="7" font-size="20" fill="#E8D2A0" font-weight="700">3</text>
<text y="52" font-size="12.5" font-weight="700" fill="#0E1433">See it in February</text></g>
<g transform="translate(560 190)"><circle r="26" fill="#C89B4E"/><text y="7" font-size="20" fill="#241A08" font-weight="700">4</text>
<text y="52" font-size="12.5" font-weight="700" fill="#0E1433">Inspection +</text>
<text y="68" font-size="12.5" font-weight="700" fill="#0E1433">insurance together</text></g></g>
<g transform="translate(646 150)">
<rect x="-26" y="0" width="52" height="40" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M-34 0 L0 -26 L34 0 Z" fill="#C89B4E" stroke="#0E1433" stroke-width="3" stroke-linejoin="round"/>
<rect x="-8" y="18" width="16" height="22" fill="#0E1433"/></g>
<text x="20" y="34" font-family="sans-serif" font-size="12" letter-spacing="2.5" font-weight="700" fill="#C89B4E">THE ORDER MATTERS</text></svg>`,

  art_sellprep: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Three things that move the sale price: photography, first-week pricing, and the obvious objection">
<rect width="720" height="260" fill="#F6EEDC"/>
<text x="360" y="34" text-anchor="middle" font-family="sans-serif" font-size="12" letter-spacing="2.5" font-weight="700" fill="#C89B4E">THREE THINGS MOVE THE NUMBER</text>
<g font-family="sans-serif" text-anchor="middle">
<g transform="translate(140 130)">
<rect x="-56" y="-40" width="112" height="80" rx="4" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<rect x="-20" y="-52" width="40" height="14" rx="3" fill="#0E1433"/>
<circle cy="0" r="22" fill="#C89B4E" stroke="#0E1433" stroke-width="3"/><circle cy="0" r="9" fill="#0E1433"/>
<text y="66" font-size="13" font-weight="700" fill="#0E1433">Photography</text>
<text y="84" font-size="11.5" fill="#7A8199">More than a kitchen</text></g>
<g transform="translate(360 130)">
<path d="M-46 -40 H26 L52 -14 L14 40 H-46 Z" fill="#C89B4E" stroke="#0E1433" stroke-width="3" stroke-linejoin="round"/>
<circle cx="26" cy="-18" r="6" fill="#0E1433"/>
<text x="-12" y="8" font-size="19" font-weight="700" fill="#241A08">WK 1</text>
<text y="66" font-size="13" font-weight="700" fill="#0E1433">The first week</text>
<text y="84" font-size="11.5" fill="#7A8199">Where the attention is</text></g>
<g transform="translate(580 130)">
<path d="M0 -44 L40 -28 V6 C40 30, 20 42, 0 48 C-20 42, -40 30, -40 6 V-28 Z" fill="#fff" stroke="#0E1433" stroke-width="3" stroke-linejoin="round"/>
<path d="M-16 2 L-4 16 L18 -12" stroke="#2E7D5B" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
<text y="76" font-size="13" font-weight="700" fill="#0E1433">The obvious objection</text>
<text y="94" font-size="11.5" fill="#7A8199">Answered before it is asked</text></g></g></svg>`,

  art_eastern: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Mobile Bay with Fairhope, Daphne and Spanish Fort marked along the Eastern Shore">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 60 C110 74, 150 130, 168 196 C176 226, 182 244, 190 260 L0 260 Z" fill="#4A7A9B" opacity=".85"/>
<path d="M0 60 C110 74, 150 130, 168 196 C176 226, 182 244, 190 260" stroke="#C89B4E" stroke-width="4" fill="none"/>
<g stroke="#fff" stroke-width="2.5" fill="none" opacity=".4" stroke-linecap="round">
<path d="M40 150 c16 -8 30 8 46 0"/><path d="M60 214 c16 -8 30 8 46 0"/></g>
<text x="52" y="118" font-family="sans-serif" font-size="12" font-weight="700" fill="#fff" opacity=".9">Mobile Bay</text>
<g font-family="sans-serif" font-size="12.5" font-weight="700" fill="#0E1433">
<g transform="translate(214 214)"><circle r="11" fill="#C89B4E" stroke="#0E1433" stroke-width="3"/>
<rect x="24" y="-14" width="150" height="28" rx="3" fill="#C89B4E" stroke="#0E1433" stroke-width="2.5"/>
<text x="99" y="5" text-anchor="middle">Fairhope &middot; walkable</text></g>
<g transform="translate(178 146)"><circle r="10" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<rect x="22" y="-14" width="150" height="28" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="97" y="5" text-anchor="middle">Daphne &middot; practical</text></g>
<g transform="translate(146 82)"><circle r="10" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<rect x="22" y="-14" width="176" height="28" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="110" y="5" text-anchor="middle">Spanish Fort &middot; the bridge</text></g></g>
<g stroke="#0E1433" stroke-width="3" fill="none" stroke-dasharray="8 7" opacity=".55">
<path d="M120 62 C90 50, 66 46, 40 48"/></g>
<text x="470" y="40" font-family="sans-serif" font-size="12" letter-spacing="2.5" font-weight="700" fill="#C89B4E">TWENTY MINUTES APART</text>
<text x="470" y="62" font-family="sans-serif" font-size="12" letter-spacing="2.5" font-weight="700" fill="#C89B4E">GENUINELY DIFFERENT</text></svg>`,

  art_moving: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="July crowded against February quiet, the seasonal split on the coast">
<rect width="720" height="260" fill="#F6EEDC"/>
<rect x="0" y="0" width="360" height="260" fill="#C89B4E" opacity=".22"/>
<path d="M360 0 V260" stroke="#0E1433" stroke-width="2" opacity=".3" stroke-dasharray="8 7"/>
<text x="180" y="40" text-anchor="middle" font-family="sans-serif" font-size="13" letter-spacing="2.5" font-weight="700" fill="#8A6A28">JULY</text>
<text x="540" y="40" text-anchor="middle" font-family="sans-serif" font-size="13" letter-spacing="2.5" font-weight="700" fill="#4A7A9B">FEBRUARY</text>
<path d="M0 206 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<g fill="#0E1433">
<g transform="translate(46 206)"><circle cy="-58" r="11"/><rect x="-11" y="-44" width="22" height="44" rx="4"/></g>
<g transform="translate(92 206)"><circle cy="-64" r="11"/><rect x="-11" y="-50" width="22" height="50" rx="4"/></g>
<g transform="translate(138 206)"><circle cy="-56" r="11"/><rect x="-11" y="-42" width="22" height="42" rx="4"/></g>
<g transform="translate(184 206)"><circle cy="-66" r="11"/><rect x="-11" y="-52" width="22" height="52" rx="4"/></g>
<g transform="translate(230 206)"><circle cy="-58" r="11"/><rect x="-11" y="-44" width="22" height="44" rx="4"/></g>
<g transform="translate(276 206)"><circle cy="-62" r="11"/><rect x="-11" y="-48" width="22" height="48" rx="4"/></g>
<g transform="translate(320 206)"><circle cy="-56" r="11"/><rect x="-11" y="-42" width="22" height="42" rx="4"/></g>
</g>
<g transform="translate(540 206)" fill="#0E1433" opacity=".85">
<circle cy="-62" r="11"/><rect x="-11" y="-48" width="22" height="48" rx="4"/></g>
<g stroke="#4A7A9B" stroke-width="3" fill="none" opacity=".5" stroke-linecap="round">
<path d="M420 172 c20 -9 38 9 58 0"/><path d="M600 182 c20 -9 38 9 58 0"/></g>
<text x="180" y="240" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="700" fill="#0E1433">Drive the route you would really drive</text>
<text x="540" y="240" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="700" fill="#0E1433">The beach to yourself</text></svg>`,

  art_rental: `<svg viewBox="0 0 720 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="A large gross arrow entering a house and smaller costs leaving">
<rect width="720" height="260" fill="#F6EEDC"/>
<path d="M0 224 H720" stroke="#0E1433" stroke-width="2" opacity=".25"/>
<rect x="20" y="96" width="170" height="40" fill="#C89B4E"/>
<path d="M190 80 L234 116 L190 152 Z" fill="#C89B4E"/>
<text x="105" y="123" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#241A08">GROSS</text>
<rect x="276" y="112" width="146" height="112" fill="#fff" stroke="#0E1433" stroke-width="3"/>
<path d="M262 112 L349 56 L436 112 Z" fill="#0E1433"/>
<rect x="318" y="168" width="34" height="56" fill="#0E1433"/>
<rect x="292" y="132" width="24" height="22" fill="#4A7A9B" stroke="#0E1433" stroke-width="2.5"/>
<rect x="382" y="132" width="24" height="22" fill="#4A7A9B" stroke="#0E1433" stroke-width="2.5"/>
<g font-family="sans-serif" font-size="11" font-weight="700" fill="#0E1433">
<g transform="translate(440 74)"><rect width="104" height="22" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="52" y="15" text-anchor="middle">Management</text><path d="M-16 11 H0" stroke="#0E1433" stroke-width="2.5"/></g>
<g transform="translate(458 110)"><rect width="86" height="22" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="43" y="15" text-anchor="middle">Cleaning</text><path d="M-34 11 H0" stroke="#0E1433" stroke-width="2.5"/></g>
<g transform="translate(440 146)"><rect width="104" height="22" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="52" y="15" text-anchor="middle">Fees + insurance</text><path d="M-16 11 H0" stroke="#0E1433" stroke-width="2.5"/></g>
<g transform="translate(458 182)"><rect width="86" height="22" rx="3" fill="#fff" stroke="#0E1433" stroke-width="2.5"/>
<text x="43" y="15" text-anchor="middle">Your weeks</text><path d="M-34 11 H0" stroke="#0E1433" stroke-width="2.5"/></g></g>
<g transform="translate(600 102)"><rect width="92" height="28" fill="#0E1433"/>
<path d="M92 7 L110 14 L92 21 Z" fill="#0E1433"/>
<text x="46" y="20" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#E8D2A0">NET</text></g></svg>`,
};

/* ⚠ NOT slugify(). That one strips characters and inserts nothing, which is right
   for agent pages (/jimmythies) and wrong for an article — it produced
   /insights/buyingyourfirstplaceonthegulfcoasttheordertodothingsin. Hyphens are
   also what search engines read as word boundaries. */
function articleSlugify(t) {
  return String(t || '').toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80).replace(/-+$/, '');
}

function articleSlug(a) {
  return a.slug || articleSlugify(a.title || '');
}

/* Seeded so there is something to send and something to index the moment this
   deploys. Written for this coast specifically — the topics a national
   newsletter cannot cover and a local agent gets asked constantly. */
const ARTICLE_DEFAULTS = [
  { id: 'art_landmarks', published: false, deliver: true,
    title: 'The landmark places on this coast, and what it takes to own one',
    teaser: 'A hotel that has stood on Mobile Bay since 1847 and fired a cannon every afternoon since. Twin towers in Orange Beach where every balcony has its own hot tub. Here is what makes the famous addresses famous.',
    body: `Every coast has a handful of addresses that everybody knows. Ours are worth knowing properly, whether you want to spend a weekend in one or put your name on the deed.

THE GRAND HOTEL, POINT CLEAR

If you only see one place on this coast, see the Grand.

There has been a hotel on that spot since 1847. It sits on five hundred and fifty acres along Mobile Bay, under live oaks the resort protects so carefully that the landscaping is designed around them. It has been called the Queen of Southern Resorts for more than a hundred and seventy-five years and it has earned the name.

It has also been a Civil War hospital and a World War Two military training ground, and it does not treat that as trivia. Every afternoon there is a procession from the lobby fireplace down to Cannon Park on the edge of the bay, where a Civil War replica cannon is fired in salute to past and present military. It happens daily, it is open to guests, and it is genuinely moving rather than a gimmick.

The resort came through a three-year, thirty-five million dollar transformation and reopened in 2018 as part of Marriott's Autograph Collection, with just over four hundred rooms. It is also a member of Historic Hotels of America.

What is actually there: two championship golf courses at the Lakewood Club, both on the Robert Trent Jones Golf Trail. A twenty thousand square foot spa. Ten lit tennis courts, eleven pickleball courts, and two croquet lawns — croquet has been played there since the mid-1940s. A marina. Two beaches and several pools. Seven restaurants and bars, including a garden-to-glass cocktail bar named 1847 that uses herbs from the resort's own gardens, and Bucky's Lounge, named after a man who worked there for sixty years and who has a statue.

You do not need to be staying there to appreciate it. Sunset from the bayfront, with a drink, under those oaks, is one of the genuinely great things about living on the Eastern Shore.

TURQUOISE PLACE, ORANGE BEACH

The other end of the coast and the other end of the century.

Twin towers on Perdido Beach Boulevard, rising twenty-four and thirty stories straight off the sand. You can see them from a long way down the beach and they are the building people mean when they say the tall turquoise ones.

Every residence is Gulf-front. There are no interior units and no side views. Homes run from three to five bedrooms, and the sizes are what set the building apart: roughly twenty-seven hundred square feet for a three-bedroom, around four and a half thousand for a four, and a five-bedroom penthouse over five and a half thousand. Ten-foot ceilings, an en-suite bathroom for every bedroom.

The balconies are the signature. Each one has a private hot tub and a proper outdoor kitchen with a gas grill and a sink, looking straight out over the Gulf. Very little else on this coast does that.

The amenities deck is a small resort in itself — indoor and outdoor pools, a lazy river, a three-hundred-foot water slide, a putting green, an outdoor movie area, a splash pad, sauna and steam room, tennis and a fitness center.

WHAT ELSE ANCHORS THE COAST

The Beach Club, out on the Fort Morgan peninsula, is the quieter version of the same idea — a full resort with a spa, well away from the crowds, with the peninsula's isolation as part of the point.

The Wharf in Orange Beach is not somewhere you live, but it shapes what living nearby is like: marina, shops, restaurants, an amphitheater that brings national acts, and a Ferris wheel you can see from the water.

Ono Island sits behind a gate on its own island between Perdido Bay and the Intracoastal, and is about as private as this coast gets.

Kiva Dunes and the golf communities around Craft Farms are the inland version of the same buyer — space, quiet, and a course rather than a beach at the end of the street.

IF YOU ARE THINKING OF BUYING IN ONE

Landmark buildings come with landmark considerations, and the glossy ones need the most homework.

The master insurance policy and the deductible, which on a Gulf-front tower is the number that decides your annual cost.

The reserves, and what is scheduled. A tall building on salt water has an expensive maintenance life, and you want to know where it is in that cycle before you buy rather than after the assessment letter.

Whether the building supports conventional financing. Some coastal projects do not, and buyers find out at underwriting.

What the rental rules actually allow, if income is part of your plan, and what the on-site program takes.

None of that is a reason not to buy. It is a reason to ask before you make an offer, and it is the part of the job we care most about.

If there is a specific building you have your eye on, tell us which one. We will pull what actually sold there, what is on the market, and what the documents say — before you fall in love with a view.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_food', published: false, deliver: true,
    title: 'What to eat here, and where the good stuff hides',
    teaser: 'Royal Reds taste like lobster and are caught a thousand feet down. Fried crab claws were invented up the road. Here is what is actually worth driving for, and how to buy it straight off the boat.',
    body: `People move here for the water and stay for the food, and then spend two years finding out where anything is. Here is the short version.

START WITH ROYAL REDS

If you eat one thing on this coast, eat Royal Reds.

They are deep-water shrimp, pulled from somewhere between eight hundred and fifteen hundred feet down where the water is cold. The shell is already red before anybody cooks it, which is how you know you are looking at the real thing. The taste is closer to lobster or scallop than to a normal Gulf shrimp, and the texture is softer.

They also cook faster than regular shrimp and are easy to ruin, which is why the good places do almost nothing to them. Steamed, a little butter, done. If a menu is doing something elaborate to a Royal Red, order something else.

They are not always available. When they are on, they are on the board somewhere, and it is worth changing your dinner plans for.

THE REST OF THE SHORT LIST

Fried crab claws. Mobile claims to have invented them and nobody local is going to argue with that. Small, sweet, mostly a handle and a bite, and completely addictive.

West Indies salad. Lump crab meat, thin onion, oil and vinegar, left to sit cold. That is the whole recipe. It is credited to a restaurant near Mobile in the 1940s and it has been on menus around Mobile Bay ever since. Almost nowhere outside this stretch of coast has heard of it, which makes it the most genuinely local thing you can order.

Oysters. Alabama has a farmed oyster industry now alongside the wild ones, and the difference between a good raw oyster here and a supermarket one is not subtle. Char-grilled with butter and garlic is the version that converts people who think they do not like oysters.

Gumbo. Everyone makes it, everyone's is different, and arguing about it is a local sport.

Snapper, grouper, mahi, flounder, triggerfish. What is good depends entirely on what is in season and what came in that morning. A place that changes its fish board is telling you something good about itself.

WHERE THE DIFFERENT KINDS LIVE

There are roughly five sorts of eating here and they are not interchangeable.

The waterfront places. Orange Beach and the Intracoastal have restaurants you can arrive at by boat, where the view is doing half the work and the seafood is doing the other half. Fisher's at Orange Beach Marina, LuLu's on the Intracoastal, and the Flora-Bama out on the state line are the ones everybody names, and they have earned it. The Wharf has a cluster of them in one place.

The shacks. Low ceilings, paper towels on the table, a line out the door in July. If there is a line at a seafood shack, get in it. That is the single most reliable dining advice on this coast.

The oyster bars. Tin Top in Bon Secour is worth the drive out from the beach, under live oaks with Spanish moss, and there is a long outdoor oyster bar. Wintzell's over in Mobile has been serving them fried, stewed or nude for generations.

The proper restaurants. Fairhope has the most consistent chef-driven cooking in the county, and it does not empty out in January the way the beach does. Mobile has more depth again, and it is a genuine food city that most visitors never see.

Barbecue, which is not seafood but matters. Alabama white sauce is a real thing, it is mayonnaise-based, it goes on chicken, and you should try it once before deciding.

BUY IT YOURSELF

This is the part people who move here discover late, and it changes how you eat.

There are seafood markets all along the coast selling what came in that day — shrimp, Royal Reds when they are running, crab claws, crab meat, oysters, seasonal fish, sometimes crawfish in spring. Several will season and steam it for you while you wait.

Bon Secour Fisheries has been processing seafood since 1892 and supplies a lot of what you eat in restaurants here. The bayside communities were fishing villages long before they were anything else.

Buying a pound of shrimp off a market counter and cooking it that evening is genuinely one of the better parts of living here, and it costs a fraction of the restaurant version.

WHAT TO DRINK

The Bushwacker, which is essentially a frozen chocolate milkshake with rum in it and is far more dangerous than it tastes. Every beach bar has a version and everyone has an opinion about whose is best.

Conecuh sausage turns up in everything from gumbo to breakfast, and is an Alabama institution in its own right.

A NOTE ON TIMING

The beach places get very busy from March through October and go quiet after. Some close for a stretch in winter. Fairhope and Mobile carry on year-round.

Crawfish is a spring thing. Royal Reds come and go. Snapper has a season. If you eat here for a year you will learn the calendar without trying.

Restaurants open and close, so treat the names above as a starting point rather than a fixed list. If you want to know what is actually good right now, ask us — we eat out here constantly and we will tell you the truth, including which famous places are coasting.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_fishing', published: false, deliver: true,
    title: 'Fishing licenses here: what you need before you cast',
    teaser: 'Every Alabama fishing license expires on 31 August no matter when you bought it, saltwater and freshwater are separate, and the reef endorsement catches out people who think they are covered.',
    body: `Alabama does fishing licenses differently from most states, and the differences are the sort that get people a ticket rather than a warning. Here is what to know, checked in August 2026.

THE DATE THAT CATCHES EVERYONE

The Alabama license year runs 1 September to 31 August. Every license expires on 31 August regardless of when you bought it.

Buy one in July and you have about six weeks of it. Buy in September and you have a full year. Nobody tells you this at the counter, and it is worth timing.

FRESHWATER AND SALTWATER ARE SEPARATE

Unlike states that sell one all-water license, Alabama splits them, and having one does not cover you for the other.

For residents, the annual freshwater license has been running around seventeen dollars and the annual saltwater around thirty. For visitors it depends on your home state, because Alabama uses reciprocal pricing with Florida, Georgia, Louisiana, Mississippi and Tennessee. Non-residents from elsewhere pay roughly sixty-five for an annual saltwater license, with a seven-day trip license at about half that.

If you are fishing the Delta or upper Mobile Bay, which side of the line you are on genuinely matters. Check before you go rather than guessing.

THE REEF ENDORSEMENT PEOPLE MISS

If you are fishing for reef species in Alabama's Gulf waters — snapper and the rest — you need the Gulf Reef Fish Endorsement on top of your saltwater license. It has been ten dollars a year, or around two hundred and twenty for a lifetime version.

Here is the part that catches people. You need it even if you hold a lifetime saltwater license, even if you are sixty-five or older and exempt from the basic license, and even if you are fishing from a licensed pier. The exemptions that cover the license do not cover the endorsement.

There is also a reporting requirement for certain species. If you are keeping snapper, find out what you are required to report before the trip, not after.

WHO DOES NOT NEED A LICENSE

Anyone under sixteen fishes free, resident or not, fresh or salt.

Alabama residents aged sixty-five and over are exempt from the basic license, though as above, not from the reef endorsement.

There is a pier license as a cheaper option — a few dollars a year for residents and around ten for non-residents — which covers pier fishing only.

THE CHARTER TRAP

If you go out on a licensed charter, you are covered while you are on that boat. The moment you step off it, you are not.

So if you fish the charter in the morning and then cast off the Gulf State Park pier or wade the surf at Fort Morgan that evening, you need your own license for the second half of that day. Plenty of visitors buy a seven-day trip license precisely for this.

PRACTICALITIES

Buy through Outdoor Alabama, the state's official channel. A Social Security number is required by state and federal law for the purchase, and residency is established by driver's license or state ID.

Save a copy offline. Cell coverage out on the water is not reliable, and a license you cannot produce is not much use to you.

Season dates, size limits and creel limits change, sometimes at short notice. The license is the easy part; the rules on what you can keep are the part worth checking the week you go.

All fees above were current in August 2026 and are subject to change. Outdoor Alabama is the authority — confirm there before you buy.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_jobs', published: false, deliver: true,
    title: 'Working here: what the job market actually looks like',
    teaser: 'Nearly half the people who live in Baldwin County leave it to go to work. That single fact explains more about choosing where to live here than any list of employers.',
    body: `If you are moving here and still need to earn a living, the useful question is not what jobs exist in Baldwin County. It is where you will physically be at eight in the morning.

THE NUMBER THAT MATTERS

Around forty-four percent of Baldwin County's workforce commutes out of the county for work.

That is not a sign of a weak local economy. It is a sign that Mobile is across the bay with a very large employment base, and that plenty of people would rather live on this side and drive.

If you are one of them, where you buy changes everything. From Spanish Fort, Daphne or Fairhope you are close to the bridges and the tunnel and a Mobile commute is entirely normal. From Gulf Shores you are looking at well over an hour each way, every day, and the summer makes it worse.

People underestimate this and then live with it for years.

WHAT THE COUNTY ITSELF RUNS ON

Tourism, first and by a distance. Baldwin County accounted for close to ten billion dollars of Alabama's roughly twenty-four billion in tourism revenue in 2024, which is remarkable for one county. That supports an enormous amount of employment in hospitality, food, property management, construction and retail.

The catch is seasonality. Plenty of coastal work swings hard between summer and February, and a household budget built on July income does not survive January. Ask about year-round hours specifically.

Aerospace is the second story. Collins Aerospace in Foley is the county's largest manufacturing employer, making thrust reversers and nacelle components, and it supplies Airbus across the bay. Segers Aerospace in Fairhope has grown steadily. Airbus itself is in Mobile.

Manufacturing and distribution have grown fast. Novelis is building a multi-billion dollar aluminum mill at the mega site in Bay Minette — reportedly the first fully integrated aluminum mill built in the United States in decades — with roughly a thousand jobs expected. ALDI opened a large distribution center in Loxley. Quincy Compressor is headquartered in Bay Minette, and Vulcan and Ace Hardware have significant operations in Foley and Loxley.

Healthcare and education are large and stable. The Baldwin County school system is among the biggest employers in the area, and Infirmary Health, Baldwin Health and USA Health all have substantial presences.

And there is Bon Secour Fisheries, processing seafood since 1892, which is a reminder that some of the economy here long predates the tourists.

ACROSS THE BAY

Mobile brings Airbus, Austal USA and the Port of Mobile, which is among the largest ports in the country. The University of South Alabama is a major employer and a teaching hospital.

If your work is in aerospace, shipbuilding, logistics, healthcare or higher education, Mobile is where the depth is, and Baldwin County is where a lot of those people choose to live.

WHAT THIS MEANS FOR CHOOSING A HOUSE

Work out the commute before you choose the town, not after. Drive it at the hour you would actually drive it, on a weekday, and if you can, drive it once in July.

If you work remotely, check the internet at the specific address rather than the town. It varies more than you would expect, particularly on the peninsula and in the rural north of the county.

If your income is seasonal, be honest with your lender and with yourself about what the winter months look like.

We do this calculation with people most weeks. If you tell us where you will be working, we can tell you which parts of the county actually make sense to look in.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_nightlife', published: false, deliver: true,
    title: 'What there is to do after dark, and how it changes by season',
    teaser: 'The honest version: this coast has real nightlife for about five months a year, a quieter version the rest of the time, and the difference is bigger than most people expect.',
    body: `People visit in July, have a wonderful time, buy a house, and discover February.

That is not a warning against moving here. It is the single thing worth understanding before you choose which town, because the seasonal swing is far more pronounced in some places than others.

THE SEASON IS REAL

From roughly March through October this coast is busy, loud and genuinely fun. Live music most nights, restaurants with waits, festivals, boats everywhere.

From November through February a lot of it closes or drops to weekends only. Some places shut entirely for a stretch. It is quieter, cheaper, and a lot of people who live here full-time say it is their favorite part of the year.

Both of those are true at once. Which one you are buying into depends heavily on where.

BY AREA, HONESTLY

Gulf Shores and Orange Beach have the most going on in season and the sharpest drop out of it. The Wharf in Orange Beach is the closest thing to a year-round entertainment district on the beach side, with an amphitheater that brings in national acts. The beach bars along the strip are the classic version of a night out here and many of them run in some form year-round, just quieter.

Foley is where the family entertainment concentrates, and OWA has made it a genuine destination in its own right. Less a night out, more an evening with kids.

Fairhope has the most consistent year-round evening life in the county, and it is a different kind entirely — restaurants, wine bars, galleries, a walkable downtown that does not empty in January. If you want somewhere that feels alive on a Tuesday in February, this is the honest answer.

Daphne and Spanish Fort lean toward restaurants and shopping rather than a night out, and both are close enough to Mobile to borrow its evenings.

Mobile itself is the largest cultural offering in the region by a wide margin, and it is right there. Theater, museums, a genuine downtown, and a Mardi Gras that predates the one in New Orleans by some distance. If you live on the Eastern Shore, Mobile is your Friday night whenever you want it to be.

THINGS THAT ANCHOR THE CALENDAR

The Hangout Music Festival in Gulf Shores each spring is the largest single event on the coast and it changes the town completely for a weekend.

Mardi Gras runs through the winter on both sides of the bay, and it is a bigger deal here than people from outside the region realize. It is also, usefully, in the quiet season.

Snowbird season from roughly January to March brings its own social calendar — a great deal of organized activity aimed at people wintering here, and it keeps more open than you would otherwise expect.

Fishing tournaments, the shrimp festival in Gulf Shores in October, and a steady run of smaller town events through the year.

THE PRACTICAL ADVICE

If evenings out matter to you, visit in February before you buy. Everybody visits in summer. Almost nobody checks what their prospective street feels like in the off season, and it is the single most useful thing you can do.

If you want beach and quiet in winter, the beach towns are excellent. If you want somewhere that hums year-round, look hard at Fairhope and the Eastern Shore.

Specific venues open and close, so this is deliberately about places rather than names. Ask us what has changed recently — we are out in it.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_funfacts', published: false, deliver: true,
    title: 'Things about this coast you probably did not know',
    teaser: 'The biggest county in Alabama, a Mardi Gras older than the one in New Orleans, a town founded on a nineteenth-century economic theory, and a natural event that happens almost nowhere else on earth.',
    body: `Some of this is useful when you are deciding where to live. Some of it is just good to know when somebody asks you why you moved here.

BALDWIN IS THE BIGGEST COUNTY IN ALABAMA

By land area, nothing else comes close. It is larger than the state of Rhode Island.

That is worth holding onto when people talk about Baldwin County as though it is one place. Bay Minette and Gulf Shores are about seventy miles apart and have very little in common. Advice about "Baldwin County" is usually advice about one small part of it.

THE JUBILEE

Daphne calls itself the Jubilee City, and the reason is a genuine natural phenomenon that happens on the eastern shore of Mobile Bay and almost nowhere else in the world.

Under a specific combination of conditions, usually on still summer nights, oxygen levels in the shallows drop and flounder, crab, shrimp and eel move toward the shore in enormous numbers, where they can be gathered by hand. Word goes around, people come out with buckets and lights at three in the morning, and then it is over.

You cannot schedule it. People who have lived here decades have seen a handful.

MOBILE'S MARDI GRAS IS OLDER THAN NEW ORLEANS'

Mobile's celebration traces back to the early eighteenth century, when Mobile was the capital of French Louisiana, and it predates the New Orleans version. It is a genuine point of local pride and is best not argued about.

It is also a full winter season rather than one day, and it is family-oriented in a way that surprises people who only know the New Orleans reputation.

FAIRHOPE WAS FOUNDED AS AN ECONOMIC EXPERIMENT

Fairhope was established in the 1890s as a single-tax colony, based on the theories of the economist Henry George, who argued that land value rather than labor should be taxed. The founders picked the spot on Mobile Bay and named it for having a "fair hope" of succeeding.

Some of that structure still exists in the form of the Fairhope Single Tax Corporation, which holds land leased to residents. If you buy in certain parts of Fairhope you may encounter it, and it is worth understanding before you do.

THE BATTLE OF MOBILE BAY HAPPENED AT YOUR BEACH

In August 1864, Admiral Farragut ran the Union fleet past the guns of Fort Morgan into Mobile Bay, reportedly saying words that became "Damn the torpedoes, full speed ahead." Fort Morgan is still there at the tip of the peninsula and you can walk it.

The USS Alabama is permanently moored across the bay in Mobile, which is a different war and equally worth an afternoon.

ALABAMA'S ONLY SALTWATER BEACHES ARE HERE

The state has a short coastline, and effectively all of it is in Baldwin and Mobile counties. Nearly half of Alabama's Gulf-front beach lies along the fourteen miles of the Fort Morgan peninsula alone.

That scarcity is a large part of why property here holds value the way it does.

THE PORT AND THE PLANES

The Port of Mobile is among the largest ports in the United States by tonnage, and Airbus builds commercial aircraft there. For a region best known for beaches, the industrial base across the bay is substantial and growing.

BON SECOUR FISHERIES HAS BEEN AT IT SINCE 1892

Long before the tourists. The seafood industry here is older than the vacation industry by a century, and in the smaller bayside communities it is still the thing the town is actually about.

If any of this makes you want to see the place properly rather than the beach strip, tell us. The good parts are not the obvious ones.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_rent', published: false, deliver: true,
    title: 'What renting here actually costs, and why it is hard near the beach',
    teaser: 'Plenty of people plan to rent for a year before they buy. On this coast that plan runs into a problem, and it is worth knowing about before you arrive.',
    body: `The sensible advice for anybody moving somewhere new is to rent for a year first, learn the area, then buy. It is good advice and we give it ourselves.

On this coast it comes with a complication, and it is better to hear it now than after you have given notice on the house you are in.

THE NUMBERS FIRST

County-wide, average apartment rent in Baldwin County has been running somewhere around fifteen hundred dollars a month through 2026, depending which source you look at and when.

Broken down by town, the pattern is fairly consistent across the listing sites: Daphne sits at the lower end, Gulf Shores and Foley around the county average, Fairhope and Spanish Fort a little above, and Orange Beach highest of the main towns.

One-bedroom apartments have averaged somewhere in the thirteen to fifteen hundred range and two-bedrooms noticeably higher, with a very wide spread at the top end.

Treat all of that as a shape rather than a quote. These are apartment averages drawn from listing sites, they move constantly, and they do not tell you much about renting an actual house.

THE PART THAT CATCHES PEOPLE OUT

Long-term rentals near the beach are genuinely scarce, and the reason is simple economics.

An owner in Gulf Shores or Orange Beach can rent a property by the week to visitors for a large part of the year. Doing that generally earns considerably more than an annual lease would. So a great deal of the housing stock closest to the water is in the short-term rental pool and is not available to somebody who wants to live here.

What that means practically:

Annual leases in the beach towns are fewer, go quickly, and are priced against what the owner could have made short-term rather than against what a similar house costs inland.

If you are moving with a family, a dog and furniture, you may find the choice is far narrower than the listing sites suggest, because a lot of what appears is vacation inventory.

Availability moves with the season. Looking for an annual lease in Gulf Shores in April is a different experience from looking in October.

WHERE THE LONG-TERM RENTALS ACTUALLY ARE

Inland and north. Foley, Robertsdale, Loxley and Bay Minette have far more conventional rental stock, and it is cheaper.

The Eastern Shore — Daphne, Spanish Fort, Fairhope — has a proper year-round rental market, because those towns are commuter towns for Mobile rather than vacation towns. If your plan is to rent for a year while you look, the Eastern Shore is the easiest place in the county to do it.

Gulf Shores and Orange Beach have annual rentals, but you will work harder for them and pay more.

THE HONEST TRADE-OFF

If you are set on living at the beach, renting there first may cost you more per month than buying would, and take longer to find.

That is not us telling you to buy. It is a genuine feature of a market where a large share of the housing near the water earns its keep from tourism. Some people rent inland for a year and shop the beach at their leisure. Some people buy sooner than they planned because the rental math did not work. Both are reasonable, and which one fits depends on how certain you are.

WHAT ELSE TO BUDGET FOR

Overall cost of living in Baldwin County runs a little below the national average, though above the Alabama state average, which surprises people who assume Alabama is uniformly cheap. The coast is the expensive part of the state.

Electricity here is below the national average. Insurance is where the coast costs you, and it costs owners rather than renters, which is one genuine argument for renting first.

If you rent a furnished vacation property short-term while you look, understand that you are paying a seasonal rate and you should budget for it as a temporary expense rather than a baseline.

THE PRACTICAL VERSION

If you want to be at the beach and you want to rent first, start looking earlier than feels necessary and be flexible about which town.

If you mainly want a year to get your bearings, look at the Eastern Shore or inland. You will have more choice, pay less, and still be well inside an hour of the water.

And if you find that renting near the beach costs about what owning would, tell us, because that is a specific conversation worth having with real numbers rather than averages. We can put the two side by side for an actual address.

All figures here were current in August 2026 and rents move constantly. Check what is on the market today rather than planning around an average.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_healthcare', published: false, deliver: true,
    title: 'Healthcare on the coast: where the hospitals actually are',
    teaser: 'There is no full hospital in Gulf Shores or Orange Beach. There is a 24-hour emergency department, which is not the same thing, and the difference matters if you are moving here in retirement.',
    body: `This is the question that comes up most from people moving here later in life, and it usually comes up too late — after the house, rather than before it.

Here is the honest picture, checked in August 2026.

THE THING NOBODY TELLS YOU FIRST

There is no full hospital in Gulf Shores or Orange Beach.

What there is, and it matters, is a freestanding emergency department in Gulf Shores at 3590 Gulf Shores Parkway, next to Jack Edwards Airport. It runs twenty-four hours a day, seven days a week, with private treatment rooms, a trauma room, an on-site lab and blood bank, and imaging including CT, MRI, ultrasound, X-ray and mammography.

For an emergency that is a genuinely good facility and it is close. But a freestanding emergency department is not a hospital. If you need to be admitted, you are being transferred.

The nearest full hospital is in Foley.

WHERE THE HOSPITALS ARE

Baldwin Health, in Foley, is the main hospital for south Baldwin County. It was previously called South Baldwin Regional Medical Center and you will still hear both names locally. It runs a twenty-four hour emergency department, an extended-hours urgent care and imaging center, wound care and hyperbaric medicine, and it opened a new Specialty Surgical Center in February 2026. Its medical staff covers more than thirty specialties.

Thomas Hospital, in Fairhope, serves the Eastern Shore. It is part of Infirmary Health, the largest not-for-profit non-governmental health system in Alabama, and it has a new tower expected to open in fall 2026. Thomas also runs a freestanding emergency department at Malbis with lab, pharmacy and imaging.

Mobile, across the bay, is where you go for the largest specialist and academic medicine in the region. From the Eastern Shore that is a straightforward drive. From Gulf Shores it is not a short one.

WHAT THAT MEANS BY WHERE YOU LIVE

From Gulf Shores or Orange Beach you have emergency care close by and a hospital in Foley, roughly twenty to thirty minutes depending on the season and Highway 59.

Say that out loud: depending on the season. In July, Highway 59 is not a road you want to be depending on. Orange Beach runs and staffs its own ambulance service, which exists precisely because of that.

From Fairhope, Daphne or Spanish Fort you are close to Thomas Hospital and much closer to Mobile. If regular specialist care is part of your life, the Eastern Shore is materially easier than the beach towns, and that is worth weighing against everything else you like about being on the water.

From Fort Morgan you are furthest from everything. That is part of the appeal of the peninsula and it is also a real consideration.

OTHER THINGS WORTH KNOWING

Primary care and urgent care exist in both Gulf Shores and Orange Beach, so routine medicine does not mean driving to Foley.

EastPointe Hospital in Daphne is a twenty-four hour mental health facility and the only freestanding adult psychiatric hospital in the Mobile Bay area. Worth knowing it exists, because people rarely go looking for that information until they need it quickly.

USA Health has an OB-GYN and pediatrics practice at the Eastern Shore Centre in Spanish Fort.

Baldwin Health earned a five-star rating from the Centers for Medicare and Medicaid Services in July 2024. Ratings move, so check the current one rather than taking that as permanent, but it is a reasonable starting point.

THE PRACTICAL ADVICE

If you or your spouse have an ongoing condition that means regular appointments, work out where those appointments will physically be before you choose a town. Twenty-five minutes each way is nothing once a year and a great deal every other week.

Ask whether your specific plan is accepted by the practices you would actually use here. Coverage that worked in another state does not automatically travel, and this is a heavily Medicare and Medicare Advantage market, which is not the same thing as every plan being taken everywhere.

If you are a snowbird splitting the year, sort out a local primary care physician early rather than in an urgent situation. Practices here fill up in season.

And if healthcare access is genuinely one of your top three considerations, tell us that at the start. It changes which towns we show you, and it is a much better conversation to have before you have fallen for a house.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_utilities', published: false, deliver: true,
    title: 'What it actually costs to run a house here',
    teaser: 'Who supplies your power depends on your address rather than your city, you do not get to choose, and electricity on this coast is well below the national average. Here is the whole picture before you set anything up.',
    body: `People moving here spend a long time on the price of the house and almost no time on what it costs to run. That is the wrong way round, because two of the numbers are unusual on this coast — one in your favor and one against.

WHO SUPPLIES YOUR POWER IS DECIDED BY YOUR ADDRESS

Alabama has a regulated electricity market. You do not shop for a provider. Where you live determines who bills you, and that is the end of the discussion.

Baldwin EMC covers all of Gulf Shores and Orange Beach, plus most of the unincorporated county — which includes the Fort Morgan peninsula.

Riviera Utilities covers the electric side for Daphne, Spanish Fort, Point Clear, Loxley, Silverhill, Summerdale, Foley, Elberta, Lillian, Bon Secour and Magnolia Springs.

Alabama Power serves parts of the county as well.

The practical consequence is that two houses you are choosing between, twenty minutes apart, may be billed by different companies at different rates. It is worth knowing which one before you buy rather than after.

THE GOOD NEWS, AND IT IS REAL

Baldwin EMC is an electric cooperative rather than a for-profit utility, and its average residential rate has run around 13.3 cents per kilowatt hour, against roughly 15.9 cents for Alabama as a whole and about 16.2 cents nationally.

That is meaningfully below the national average. On a house that runs air conditioning hard from May to October, the difference over a year is not trivial.

Being a cooperative also means members are, in principle, part-owners rather than customers. Co-ops sometimes return margins to members as capital credits. Ask Baldwin EMC how that works for them currently rather than assuming anything about it.

WHAT ACTUALLY DRIVES THE BILL HERE

Cooling, and it is not close. A house on this coast runs air conditioning for most of the year, and August is relentless. Heating barely registers by comparison.

So the things that move your power bill are the things that affect cooling load: how well the house is insulated, how old and how well sized the air conditioning is, which way the house faces, how much glass it has, and whether the attic is properly ventilated. A newer, tighter house with a correctly sized system can cost noticeably less to run than an older one of the same square footage.

If the house has a pool, the pump is its own line item. If it is a rental, turnover means the air conditioning runs whether anybody is home or not.

WATER AND SEWER ARE SEPARATE AGAIN

Water depends on the city. Gulf Shores runs its own utilities. Orange Beach has its own water authority. Other towns have their own arrangements, and much of south Baldwin County is served on the water side by regional providers.

Sewer is a different question again, and in some areas it is Baldwin County Sewer Service rather than the city.

The one to actually check: not every property is on sewer. Parts of the county, including stretches of the peninsula and the more rural areas, are on septic. That changes what you are responsible for, what an inspection should look at, and what it costs you if something goes wrong. Ask, in writing, as part of your due diligence rather than assuming a house on a paved road is connected to something.

NATURAL GAS IS PATCHY

Riviera Utilities supplies gas directly to Foley, Magnolia Springs, Summerdale, Elberta, Miflin, Gulf Shores and Silverhill, and wholesales to some other municipalities.

Plenty of houses here have no gas at all and run entirely electric. If you cook on gas and care about it, that is a question to ask about a specific address rather than a specific town.

THE PART THAT WORKS AGAINST YOU

Insurance. It is the line item that surprises people moving from inland, and on this coast it can be the largest recurring cost of owning after the mortgage itself. Wind is often a separate policy from standard homeowners cover, and flood is separate again.

We are not insurance agents and we will not quote you a number. What we will say is that you should get real quotes on the specific address early, before you are committed, rather than budgeting from a national average. Two houses on the same street can differ.

SETTING IT ALL UP

Do it before closing, not after. Several of these are separate companies and each wants its own call.

Baldwin EMC, 251-989-6247. Riviera Utilities, 251-943-5001. Gulf Shores Utilities, 251-968-6323. Orange Beach Water Authority, 251-981-4233. Baldwin County Sewer Service, 251-971-3022.

Ask the seller or your agent which providers serve that exact address. On a street where the boundary runs down the middle, the answer is not obvious from a map.

THE HONEST SUMMARY

Power here is cheaper than most of the country. Insurance costs more than in most of the country. Water, sewer and gas depend entirely on where the house sits, and there is no single county-wide answer to give you.

If you want the real numbers for a specific house rather than county averages, ask us and we will help you chase them down before you are under contract. It is a much better time to find out.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_beaches', published: false, deliver: true,
    title: 'Beach parking, and where you can actually take the dog',
    teaser: 'Parking rates on this coast changed at the start of 2026, and the rules differ by which lot you pull into. The dog question has an answer most people get wrong.',
    body: `Two questions come up more than any others from people moving here with a family: where do I park, and can I bring the dog. Neither has a single answer, because this stretch of coast is run by three different authorities and they do not use the same rules.

Here is how it actually works, checked in August 2026.

WHO RUNS WHICH BEACH

Gulf State Park runs six beach accesses. Four are in Orange Beach: Romar Beach, Cotton Bayou, Alabama Point and Shell Beach. Two are in Gulf Shores: the Beach Pavilion and the Fishing and Education Pier.

The City of Gulf Shores runs its own public accesses along the numbered streets, from 2nd Street east and west of Highway 59.

Fort Morgan, out at the west end of the peninsula, is largely county and federal land, and that difference matters more than anything else on this page.

PARKING AT GULF STATE PARK

Pay at a kiosk in the lot, or scan the QR code and enter your license plate in the app. The kiosks take cash and cards but do not give change.

Rates went up on 1 January 2026. Daily parking for a personal vehicle is now posted at fifteen dollars, and thirty-five dollars for a bus, a large RV or anything with a trailer.

The annual pass is two hundred dollars for 2026, which is double what it was. It can only be bought and collected in person at Park Headquarters, 20115 State Park Road in Gulf Shores, and the decal goes on the lower left of the windshield.

Overnight parking is not allowed in any Gulf State Park beach lot.

If you paid at the kiosk, put the receipt on the dashboard. If you used the QR code, you do not need anything in the car.

PARKING IN GULF SHORES

The city lots use the ParkMobile app rather than kiosks, and paid parking runs roughly March through November.

Non-resident rates are charged by the hour and depend on which side of Beach Boulevard you are on, with a higher overnight rate. Some lots offer a four-hour or all-day rate instead. The rates are posted at each lot and they are not all the same, so read the sign rather than assuming.

TWO THINGS WORTH KNOWING IF YOU LIVE HERE

Gulf Shores residents park free at city lots with a valid hurricane re-entry decal displayed. If you have just moved and have not sorted your decal, that is a reason to do it before the season.

Orange Beach residents can get up to two no-charge annual passes for the Gulf State Park accesses from City Hall, with a third available for twenty-five dollars from Park Headquarters. The city defines a resident as somebody holding an Alabama driver's license showing a physical address inside the Orange Beach city limits.

That definition catches people out. Owning property in Orange Beach without living there does not qualify you, and Ono Island addresses are not eligible under the city's definition. If either applies to you, it is worth confirming with City Hall before you plan around it.

Active, former and veteran service members can get one free parking pass for the Gulf State Park accesses. It does not expire. Take proof of service and a valid ID to Park Headquarters.

NOW THE DOG

This is the one almost everybody gets wrong, and it is worth knowing before you sign a lease or buy a house because of the beach.

Dogs are not allowed on the beach in Gulf Shores, in Orange Beach, or at Gulf State Park beach accesses. Not on a leash, not early in the morning, not in the off season. Those are the main beaches, and they are closed to dogs.

There are places to take them, and they are worth knowing.

The Fort Morgan peninsula is the answer, and it is a better one than most people expect. The public beach accesses along the peninsula are unincorporated Baldwin County rather than city, so the city bans do not apply. Dogs are allowed on the Gulf-front beach there, and the Fort Morgan Civic Association describes it as the only Gulf beach in Alabama where that is true.

The county ordinance asks that a dog be under the owner's control rather than specifying a leash, but leash your dog anyway. The civic association is blunt that whether this continues is largely down to how responsibly dog owners behave, and off-leash dogs chasing shorebirds during nesting season is the complaint that turns up most often. Pick up after them.

Two exceptions on that same peninsula, and they matter.

Bon Secour National Wildlife Refuge is federal land and dogs are not permitted at any time, anywhere on it. It sits at the eastern end of the peninsula and it is a substantial stretch, so know where its boundary is before you let a dog out of the car.

The Fort Morgan Historic Site at the far western tip has its own rules, because it is state-run rather than county. Leashed dogs are welcome on the fort grounds but not inside the museum. On the beach there, the Gulf-front side is off-limits and part of the bay-front is allowed — roughly the stretch between the old fishing pier and the Old Fisherman's Wharf. Check their signage, because it is a different authority again.

Dauphin Island allows leashed dogs on its beaches, with the exception of West End Beach Park, which is closed to them to protect nesting birds. It is a short ferry ride from Fort Morgan and the ferry itself takes dogs.

The Hugh S. Branyon Backcountry Trail inside Gulf State Park is dog friendly, paved, and about twelve miles of it. It is also accessible for wheelchairs and strollers, which makes it one of the more genuinely usable public spaces in the county.

There are dog parks in Gulf Shores, Orange Beach and at Lake Shelby.

If you are crossing into Florida, note that Escambia County beaches are closed to dogs as well, so heading over the state line is not the workaround people assume.

THE PRACTICAL VERSION

If the beach with your dog is a genuine part of why you are moving here, that is a real argument for living on the Fort Morgan peninsula rather than in Gulf Shores or Orange Beach. It is the only Gulf-front beach in the state where the dog can come with you, and from Gulf Shores you are driving twenty to thirty minutes each way to use it.

If you have kids and a car and no dog, an annual Gulf State Park pass pays for itself in about fourteen visits at the current daily rate, and the resident and veteran passes are worth claiming if you qualify.

And check the posted rate at the lot. Parking on this coast changed at the start of 2026 and it will change again. Everything here was accurate in August 2026, and the kiosk is always right.

If you are trying to work out which part of the coast actually suits how you live, that is a conversation we have most weeks. Ask us.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_newbuild_agent', published: false, deliver: true,
    title: 'Do I need my own agent if the builder already has one?',
    teaser: 'The agent at the model home is usually helpful and usually good at their job. They also represent the builder. Here is what that means for you, what actually gets negotiated on a new build, and the one bit of timing worth knowing before you tour.',
    body: `Yes. And the reason has nothing to do with whether the on-site agent is good at their job.

Walk into a model home on the Alabama coast and you will usually meet somebody helpful. They know the floor plans, the lot inventory, the current incentives, and the construction schedule. They will answer your questions and they will not lie to you.

They also work for the builder. The builder pays them. Their obligation is to the builder's interests, not yours. That is not a criticism, it is simply who they represent, and any honest on-site agent will tell you the same thing if you ask them directly.

So the question is not whether they are trustworthy. It is who is looking out for you.

ONE PRACTICAL THING, BEFORE YOU GO

Most builders ask that your agent is with you, or registered, on your first visit. It is a completely normal policy and every builder we work with has some version of it.

It just means the timing matters. If you tour on your own first and decide later that you would like representation, it can be too late for that particular purchase.

So if you are even thinking about new construction, bring your agent the first time, or call them before you walk in. It takes a phone call and it saves an awkward conversation later.

WHAT AN AGENT ACTUALLY DOES ON A NEW BUILD

People assume that because the price is on a sheet and the house does not exist yet, there is nothing to negotiate and nothing to represent. Neither is true.

The contract is not the one you have seen before. A builder writes their own purchase agreement, and it is a different document from the standard residential contract used on a resale. Completion dates are often written as estimates rather than commitments. There may be language about what happens if the build runs long, what the builder can substitute without telling you, how disputes are handled, and what you are entitled to if you walk away. We read that before you sign it, and we tell you which parts are normal and which are worth pushing on.

Price is usually the least flexible thing. Builders protect their list price because it sets the comparable for every other house in the neighborhood. What often moves instead is upgrades, closing costs, a structural option, or the appliance package. Knowing which lever the builder is willing to pull, and when in the quarter they are willing to pull it, is worth more than asking for money off.

The lot matters more than the finishes. The finishes can be changed later. The lot cannot. What is planned for the empty ground behind it, where the water goes in a heavy rain, which way the house faces in August, whether the road on the plat is going to be a road — those are questions with answers, and they are easier to ask before you are committed.

Incentives are worth understanding properly. A builder may offer help with closing costs when you use a preferred lender or title company, and those are often genuinely strong offers. They are also easier to judge when you have something to compare them against. We will help you line the numbers up so you can see what you are choosing between.

Inspections are a separate job from code compliance. The city or county inspects against code. A private inspection looks at the house on your behalf and produces a list, which most builders would far rather receive before closing than after. Knowing when in the build to book it is half of getting value from it.

THE SHORT VERSION

Buying new construction here means making one of the largest purchases of your life, from a company that has its own contract, its own process and its own salesperson on site. All of that is entirely reasonable. It is simply all built around the builder's side of the table.

Having somebody whose only job is your side of it is not a formality, and it is not a comment on the builder. Good builders are used to working with buyers' agents and generally prefer it, because a buyer who understands what they are signing is a buyer who closes.

If you are already talking to a builder and are not sure where you stand, give us a call before your next visit. Even if the answer is that you are in good hands, you will know.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_newbuild_inspection', published: false, deliver: true,
    title: 'Why you still need an inspection on a brand-new house',
    teaser: 'It has never been lived in and the county has already signed it off, so what is left to find? Quite a lot, as it turns out — and the most valuable inspection is the one almost nobody books.',
    body: `Because new does not mean finished properly. It means nobody has lived in it yet.

A house is built by a long line of different trades, working to a schedule, often across several houses at once. Framing, roofing, plumbing, electrical, HVAC, insulation, drywall. Every one of those is a different crew on a different day, and the work of each gets covered up by the next.

That is not a criticism of anybody. It is simply how a house gets built, and it is why a second set of eyes at the right moment is worth having.

The county or city inspects the house. That inspection asks one question: does this meet code. Code is the minimum a house is allowed to be. It is not a judgement about quality, it does not cover workmanship, and the inspector is not there on your behalf.

None of that is a gap in anyone's work. It just means the one inspection carried out specifically on your behalf is the one you arrange.

THE ONE THAT MATTERS MOST

If you only do one inspection, do the pre-drywall.

Once the drywall goes up, the bones of the house disappear behind it for the next fifty years. Before that, everything is visible: framing, fasteners, plumbing runs, wiring, ductwork, the window and door flashing, how the roof is tied in, whether anything has been sitting wet.

That is a two-hour window in a six-month build, and it is the only chance anybody gets to look at the parts that matter most. It is also the cheapest possible time to fix something, which is exactly why builders are generally willing to address what comes up.

Ask your builder when drywall is scheduled and get your inspector booked before it happens. If the schedule moves, and it usually does, stay on it.

THE ONE ALMOST NOBODY BOOKS

Most builders provide a warranty covering the first year on many items. Most buyers use it for the obvious things in the first month and then forget it exists.

An eleven-month inspection, booked before that first year runs out, is the single most valuable one on this list. The house has been through a full year of weather. It has settled. The air conditioning has run through an Alabama August and a wet January. Anything that was going to reveal itself has had time to.

Whatever the inspector finds goes to the builder in writing while the warranty is still live. Booked at thirteen months, the same list is your problem.

Put it in your calendar the week you close. Not the month you close, the week.

WHAT AN INSPECTOR LOOKS AT HERE THAT THEY MIGHT NOT ELSEWHERE

This is the coast, and it is hard on houses.

Where and how the windows and doors are flashed, because wind-driven rain finds every shortcut. Whether the roof is detailed properly at the edges and penetrations. How the site drains, and where the water actually goes when it rains hard rather than where the plan says it goes. Whether the air conditioning is sized for the house rather than for the spreadsheet. Attic ventilation, which is unglamorous and matters enormously in this humidity. Whether anything has been closed up damp.

None of that is exotic. It is just specific to building near salt water in a hot, wet climate, and an inspector who works here every week will look for it without being asked.

CHOOSE YOUR OWN INSPECTOR

Builders often keep a list of inspectors they have worked with. Some of those people are excellent.

It is still worth having somebody whose only relationship is with you, and who will still be taking your call in eleven months. Ask what they will and will not look at, ask whether they come back for the warranty inspection, and ask for a sample report before you book.

WHAT TO DO WITH THE LIST

You will get a report with items on it. Most of them will be small. That is normal, including on a well-built house.

Put them in writing, send them through the proper channel rather than mentioning them to whoever is on site that day, and keep a record of what was agreed and when. Small items get fixed quickly when they are documented and slowly when they are not.

If you are buying new construction here and are not sure when to book what, ask us. We do this often enough to know where the schedule usually slips, and it is a great deal easier to plan the inspections before the build starts than to chase them once the drywall is going up.`,
    updatedAt: '2026-08-31T00:00:00.000Z' },

  { id: 'art_insurance', slug: 'gulf-coast-home-insurance-costs',
    title: 'What home insurance actually costs on the Alabama Gulf Coast',
    teaser: 'Wind, flood and hail are three separate conversations, and the difference between a mile inland and on the beach can be thousands a year.',
    body: `Most people budgeting for a home here budget for the house and forget the insurance. On the Alabama Gulf Coast that is the line item that changes the answer.

There are three separate policies to think about, and they are not one product. Standard homeowners covers fire, theft and liability. Wind and hail is frequently carved out into its own policy or its own deductible along the coast. Flood is federal or private, and it is never included in the other two.

The distance from the water matters more than almost anything else. A house a mile inland and a condo on the beach can differ by thousands a year on wind alone. Elevation matters for flood. Roof age and construction matter for wind, and a current wind mitigation certificate can cut the premium meaningfully.

The number that surprises people most is the hurricane deductible, because it is usually a percentage of the insured value rather than a flat figure. On a $500,000 policy a 5% hurricane deductible is $25,000 before anything pays out. That is a very different conversation from a $1,000 deductible, and it is worth having before you are under contract rather than after.

If you are looking at a specific street or building, the honest way to answer this is to get real quotes on that address rather than an average.`,
    updatedAt: '2026-08-01T00:00:00.000Z' },

  { id: 'art_condofees', slug: 'gulf-shores-condo-fees-explained',
    title: 'Condo fees on the Gulf Coast: what you are actually buying',
    teaser: 'Two buildings on the same stretch of beach can be hundreds apart, and the expensive one is sometimes the better deal.',
    body: `Comparing condo fees by the number alone is the most common mistake buyers make here, and it is usually the wrong way round.

Some buildings bundle wind insurance, water, cable, internet and full exterior maintenance into the fee. Others cover the hallways and not much else, and every owner buys their own wind policy separately. The building with the higher fee can easily be the cheaper one to own once you add back what the lower fee does not include.

Then there are reserves. A building that has been funding its reserves properly for years has a higher monthly fee and no nasty surprises. A building that has kept fees artificially low to look attractive on listings is the one where a special assessment arrives after a storm. Ask for the reserve study and the last two years of minutes before you get attached to a unit.

Rental rules matter as much as money if any part of the plan is renting it out. Some buildings allow nightly rentals, some require a week minimum, some are owner-occupied only. That single rule can change the income by a factor of three.

The short version: ask what the fee covers, what the reserves look like, and what the rental rules are. Those three answers tell you more than the fee itself.`,
    updatedAt: '2026-08-01T00:00:00.000Z' },

  { id: 'art_wherelive', slug: 'fort-morgan-gulf-shores-orange-beach',
    title: 'Fort Morgan, Gulf Shores or Orange Beach?',
    teaser: 'People treat this as one beach. It is really four or five markets, and the difference matters more than most expect.',
    body: `From Fort Morgan to the Florida line is about thirty miles of coast, and choosing between them is the decision that most affects whether you enjoy the place.

Fort Morgan is the quiet end. Fewer people, fewer restaurants, a longer drive for groceries, and the beach largely to yourself in February. If quiet is the point, this is the answer. If you want to walk to dinner, it is not.

Gulf Shores is the center of gravity. The most amenities, the most rental demand, the most traffic in July. Good if you want things open year round and you accept the season.

Orange Beach has the bigger buildings and the marinas. If boating matters, this is usually where the answer lands. It also has some of the strongest rental performance on the coast.

Inland — Foley, Elberta, Robertsdale — is where the same money buys substantially more house and land, at the cost of a fifteen to thirty minute drive to the water. A lot of people who arrive certain they want beachfront end up here once they see the difference in what they get.

The right question is not which is best. It is how you will actually use it: every weekend, two weeks a year, or renting it out most of the season.`,
    updatedAt: '2026-08-01T00:00:00.000Z' },
  { id: 'art_firsttime', slug: 'buying-your-first-place-on-the-gulf-coast', topic: 'general',
    title: 'Buying your first place on the Gulf Coast: the order to do things in',
    teaser: 'Most people do these in the wrong order and lose a house because of it.',
    body: `The order matters more than the speed.

Talk to a lender before you look at anything. Not because you need to borrow immediately, but because knowing your actual number changes which stretch of coast you look at. People who tour first and get approved second almost always fall for something above their range.

Decide how you will use it before you decide where. Every weekend, two weeks a year, or renting it most of the season are three different purchases, and they point at different towns and different buildings.

See the area out of season if you can. February tells you more than July does. A place that feels quiet and lovely in the winter is a very different proposition from one that only works when everything is open.

Get the inspection and the insurance quotes running early, in parallel, not one after the other. On this coast the insurance number can change whether the deal makes sense, and finding that out in the last week is how contracts fall apart.` },

  { id: 'art_sellprep', slug: 'getting-a-gulf-coast-home-ready-to-sell', topic: 'general',
    title: 'What actually moves the number when you sell here',
    teaser: 'Three things account for most of the difference, and none of them is a renovation.',
    body: `Sellers tend to spend money on the wrong things.

Photography first. More people decide whether to visit from the photos than from anything else, and on the coast that means shooting when the light is right and the water shows. A bad photo set costs more than a kitchen.

The first week of pricing is the whole game. A listing priced correctly gets its most attention in the first seven to ten days. Priced high with a plan to reduce later, you spend that attention on nobody, and the reductions afterwards read as a problem rather than a bargain.

Deal with the obvious objection before anyone raises it. If the roof is fifteen years old, get the wind mitigation report and have it ready. If the building has an assessment coming, know the number. Buyers do not walk because of problems, they walk because of surprises.

Everything else is smaller than people think. Paint and decluttering earn their money. Full renovations before a sale rarely return what they cost.` },

  { id: 'art_rental', slug: 'gulf-coast-vacation-rental-numbers', topic: 'regulated',
    title: 'What a Gulf Coast rental actually brings in',
    teaser: 'The numbers people quote are gross. The ones that decide it are net.',
    body: `Rental projections shared between owners are almost always gross revenue, and gross revenue is not the number that matters.

Out of it comes management, usually a meaningful percentage for full service. Cleaning between stays. Condo fees, which on the coast frequently include the wind insurance and sometimes do not. Utilities. Maintenance, which runs higher on a rental than on a home because of the turnover. And the weeks you keep for yourself, which are not income but are the reason many people buy in the first place.

The rules matter as much as the numbers. Some buildings allow nightly rentals, some require a week minimum, some are owner-occupied only. That one rule can change the income by a factor of three, and it is set by the association rather than by you.

Seasonality is sharper here than people expect. Summer carries the year on much of this coast, and a building that performs beautifully in July can sit quiet for months.

If you are weighing a specific building, ask for actual owner statements rather than projections.` },

  { id: 'art_eastern', slug: 'fairhope-daphne-spanish-fort-eastern-shore', topic: 'general',
    title: 'Fairhope, Daphne or Spanish Fort: choosing on the Eastern Shore',
    teaser: 'Twenty minutes apart and genuinely different places to live.',
    body: `The Eastern Shore is a different decision from the beach, and people who start out looking at Gulf Shores often end up here.

Fairhope is the walkable one. A real downtown, independent shops, the pier, and a strong sense of place. It prices accordingly, and the closer to downtown the sharper that gets.

Daphne is larger and more practical. More housing at more price points, easy access to the causeway and Mobile, and less of a tourist rhythm to the year.

Spanish Fort sits closest to the bridge and is the shortest commute into Mobile. Newer construction, more subdivisions, and generally more house for the money than Fairhope.

The common thread is that this is year-round living rather than seasonal. Schools matter more here than rental rules do, and the market moves on a different calendar from the beach.

If you are moving from out of state and are not sure whether you want beach or bay, it is worth spending a day on each before deciding.` },

  { id: 'art_moving', slug: 'moving-to-baldwin-county-what-to-know', topic: 'general',
    title: 'Moving to Baldwin County: what nobody tells you first',
    teaser: 'The practical things that shape daily life here, beyond the house itself.',
    body: `The house is the easy part. These are the things that shape whether you enjoy living here.

Seasonality is real and it is sharp. Traffic on the beach roads between May and August is a different world from November. If you are choosing where to live, drive the route you would actually drive, in July.

Distances are longer than the map suggests. Baldwin County is one of the largest counties east of the Mississippi. Twenty miles can be twenty minutes or fifty depending on the season and the road.

Hurricane season runs June through November and it shapes everything from insurance to when people list their homes. It is not a reason to avoid the coast; it is a reason to understand what you are buying and how it is built.

Bay and beach are different climates in practice. The Eastern Shore is greener, shadier and cooler than the strip. People who assume the whole county feels like Gulf Shores are surprised by Fairhope.

Work out where you will actually spend your time before you choose a town. The people who are happiest here picked the daily life first and the house second.` },
];

/* ⚠ Draft by default. Deploying the server used to publish every seeded article
   the moment it went up, which put pages on the public internet that the broker
   had never read. Nothing is public now until somebody sets published:true on it
   deliberately. The seeds ship as drafts to be reviewed, not as live pages. */
async function articlesAll() {
  const saved = await getSetting(ARTICLES_KEY);
  /* ⚠ Saved articles override the defaults entirely, so a new article shipped in
     ARTICLE_DEFAULTS would never appear on any site where the broker has ever pressed
     save in Content. This is the same trap the quiz had: the built-in list is only a
     fallback, and a fallback is not a delivery mechanism.

     Any default whose id is missing from the saved list is merged in as an UNPUBLISHED
     draft, so it turns up in Content to be read and published rather than appearing on
     the website unannounced.

     ⚠ Matched on id. A default the broker has deleted on purpose will come back — the
     alternative is new writing silently never arriving, which is worse. If deletions
     need to stick, record the removed ids rather than dropping this merge. */
  const savedList = Array.isArray(saved) ? saved : [];
  const have = new Set(savedList.map(a => a && a.id).filter(Boolean));
  /* ⚠ ONLY defaults flagged `deliver` are merged. Without that flag this resurrects
     every built-in article the broker has ever deleted from Content, which is a worse
     problem than the one it solves. Set `deliver: true` deliberately on genuinely new
     writing, and it can be removed once the article has been seen. */
  const missing = ARTICLE_DEFAULTS.filter(a => a.deliver && !have.has(a.id))
    .map(a => Object.assign({}, a, { published: a.published === true }));
  const list = savedList.length ? savedList.concat(missing) : ARTICLE_DEFAULTS;
  if (missing.length && savedList.length) {
    console.log('[content] ' + missing.length + ' new draft article(s) available in Content');
  }
  return list.map(a => Object.assign({}, a, {
    slug: articleSlug(a),
    published: a.published === true,
  }));
}

async function articlesPublic() {
  return (await articlesAll()).filter(a => a.published);
}

/* Is the whole site meant to be discoverable yet? While it is being built the
   answer is no: search engines are told to stay out and the sitemap goes empty.
   ⚠ This hides the site from Google. It does NOT make it private — anyone with
   the URL can still reach it. Real privacy needs a login in front of everything,
   which would also block the lead capture the site exists for. */
async function siteIsPrivate() {
  const m = await getSetting('settings:siteMode');
  return m !== 'live';          // private until explicitly switched on
}

/* An article reached through an agent's newsletter belongs to that agent. The
   page carries ?agent=<slug> straight through to the call-to-action, so a lead
   created from it lands on them and not on the brokerage. Attribution here is
   the same rule as everywhere else: it does not expire and it is not silently
   handed back. */
function articleSeoHtml(a, origin, agentSlug, noindex, others) {
  const url = `${origin}/insights/${a.slug}`;
  /* ⚠ `image` was stored on every article and validated on save, and rendered NOWHERE
     — not on the page, not in the share card. Another field written with no reader,
     which is the oldest bug in this codebase. A shared article showed a grey box with
     no picture, exactly as the grant pages did before server 158.
     ⚠ A relative path is made absolute: a social crawler cannot resolve "/x.png". */
  const rawImg = String(a.image || '').trim();
  const artImg = !rawImg ? ''
    : /^https?:\/\//i.test(rawImg) ? rawImg
    : origin + (rawImg.startsWith('/') ? '' : '/') + rawImg;
  const esc = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const desc = String(a.teaser || '').replace(/\s+/g, ' ').slice(0, 300);
  const paras = String(a.body || '').split(/\n{2,}/)
    .map(p => `<p>${esc(p.trim())}</p>`).join('\n');

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: a.title,
    description: desc,
    url,
    datePublished: a.updatedAt || new Date().toISOString(),
    dateModified: a.updatedAt || new Date().toISOString(),
    author: { '@type': 'Organization', name: BROKERAGE_NAME, url: origin },
    publisher: {
      '@type': 'RealEstateAgent', name: BROKERAGE_NAME, url: origin,
      telephone: BROKERAGE_PHONE, address: BROKERAGE_ADDRESS,
    },
    about: ['Gulf Shores', 'Orange Beach', 'Baldwin County', 'Alabama Gulf Coast']
      .map(x => ({ '@type': 'Place', name: x })),
  };

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(a.title)} | ${esc(BROKERAGE_NAME)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">${noindex ? '\n<meta name="robots" content="noindex,nofollow">' : ''}
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(a.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:site_name" content="${esc(BROKERAGE_NAME)}">
${artImg ? `<meta property="og:image" content="${esc(artImg)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(a.title)}">` : ''}
<meta name="twitter:card" content="${artImg ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${esc(a.title)}">
<meta name="twitter:description" content="${esc(desc)}">
${artImg ? `<meta name="twitter:image" content="${esc(artImg)}">` : ''}
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<style>
body{margin:0;background:#FBFAF7;color:#141A3C;
  font-family:'Public Sans',system-ui,-apple-system,sans-serif;line-height:1.7}
.w{max-width:720px;margin:0 auto;padding:38px 22px 70px}
.art{margin:0 0 26px;border:1px solid rgba(20,26,60,.12);border-radius:5px;overflow:hidden;
  line-height:0}
.art svg{display:block;width:100%;height:auto}
a{color:#C89B4E}
.eb{font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;font-weight:700}
h1{font-family:Georgia,serif;font-size:34px;line-height:1.15;font-weight:400;margin:12px 0 10px}
.te{font-size:17px;color:#3D456B;margin:0 0 26px}
p{font-size:16px;margin:0 0 18px}
.cta{margin-top:38px;padding:24px;background:#fff;border:1px solid rgba(20,26,60,.1);
  border-left:3px solid #C89B4E;border-radius:4px}
.cta h2{font-family:Georgia,serif;font-size:22px;font-weight:400;margin:0 0 8px}
.cta p{font-size:15px;color:#3D456B}
.btn{display:inline-block;background:#C89B4E;color:#241A08;text-decoration:none;
  padding:12px 22px;border-radius:3px;font-weight:700;font-size:13px;
  letter-spacing:.05em;text-transform:uppercase;margin-top:6px}
.back{display:inline-block;font-size:12.5px;color:#7A8199;text-decoration:none;
  margin:0 0 20px;letter-spacing:.03em}
.back:hover{color:#C89B4E}
.more{margin-top:40px;padding-top:24px;border-top:1px solid rgba(20,26,60,.12)}
.more .eb{margin-bottom:12px}
.nx{display:block;padding:14px 0;border-bottom:1px solid rgba(20,26,60,.08);
  text-decoration:none}
.nx:last-child{border-bottom:none}
.nx .t{display:block;font-family:Georgia,serif;font-size:18px;color:#141A3C;line-height:1.3}
.nx .s{display:block;font-size:13.5px;color:#7A8199;margin-top:4px;line-height:1.5}
.nx:hover .t{color:#C89B4E}
.dis{margin-top:38px;padding:16px 18px;background:#fff;
  border:1px solid rgba(20,26,60,.12);border-radius:4px;
  font-size:12.5px;line-height:1.6;color:#5A6178}
.ft{margin-top:24px;padding-top:20px;border-top:1px solid rgba(20,26,60,.1);
  font-size:13px;color:#7A8199}
</style></head><body><div class="w">
<a class="back" href="${origin}/insights">&larr; All guides</a>
${ARTICLE_ART[a.id] ? `<div class="art">${ARTICLE_ART[a.id]}</div>` : ''}
<div class="eb">Alabama Gulf Coast</div>
<h1>${esc(a.title)}</h1>
<p class="te">${esc(desc)}</p>
${paras}
<div class="cta">
  <h2>Want this answered for a specific address?</h2>
  <p>Averages are only useful up to a point. Tell us the street or the building and
     we will give you the real numbers for it.</p>
  <a class="btn" href="${origin}/?ask=${encodeURIComponent(a.slug)}${agentSlug ? '&agent=' + encodeURIComponent(agentSlug) : ''}">Ask about a property</a>
</div>
${(others && others.length) ? `<div class="more">
  <div class="eb">Keep reading</div>
  ${others.slice(0, 3).map(o => `<a class="nx" href="${origin}/insights/${o.slug}${
    agentSlug ? '?agent=' + encodeURIComponent(agentSlug) : ''}">
    <span class="t">${esc(o.title)}</span>
    <span class="s">${esc(o.teaser || '')}</span></a>`).join('')}
</div>` : ''}
<div class="dis">${articleRegulated(a) ? esc(DISCLAIMER_REGULATED) + ' ' : ''}${esc(DISCLAIMER_GENERAL)}</div>
<div class="ft">${esc(BROKERAGE_NAME)} &middot; ${esc(BROKERAGE_PHONE)}<br>
${esc(BROKERAGE_ADDRESS)}<br>
<a href="${origin}/insights">More guides</a> &nbsp;&middot;&nbsp;
<a href="${origin}/">Search every active listing</a></div>
</div></body></html>`;
}

app.get('/insights', async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const list = await articlesPublic();
  const esc = t => String(t || '').replace(/</g, '&lt;');
  res.type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gulf Coast buying and selling guides | ${esc(BROKERAGE_NAME)}</title>
<meta name="description" content="Straight answers about buying and selling on the Alabama Gulf Coast — insurance, condo fees, and where to actually live.">
<link rel="canonical" href="${origin}/insights">
<style>body{margin:0;background:#FBFAF7;color:#141A3C;font-family:'Public Sans',system-ui,sans-serif;line-height:1.7}
.w{max-width:720px;margin:0 auto;padding:38px 22px 70px}a{color:#141A3C;text-decoration:none}
h1{font-family:Georgia,serif;font-size:34px;font-weight:400;margin:0 0 26px}
.it{padding:20px 0;border-bottom:1px solid rgba(20,26,60,.1)}
.it h2{font-family:Georgia,serif;font-size:21px;font-weight:400;margin:0 0 6px}
.it p{margin:0;color:#3D456B;font-size:15px}</style></head><body><div class="w">
<div style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#C89B4E;
  font-weight:700;margin-bottom:8px">${esc(BROKERAGE_NAME)}</div>
<h1>Guides to buying and selling here</h1>
<p style="font-size:15px;color:#3D456B;margin:0 0 26px;max-width:620px">Straight answers
  about the Alabama Gulf Coast — what insurance really costs, what condo fees cover,
  and where to actually live. Written by people who work here.</p>
${list.length ? list.map(a => `<div class="it"><a href="${origin}/insights/${a.slug}">
  <h2>${esc(a.title)}</h2><p>${esc(a.teaser)}</p></a></div>`).join('\n')
  : '<p style="color:#7A8199">Nothing published yet.</p>'}
<div style="margin-top:34px;padding-top:20px;border-top:1px solid rgba(20,26,60,.1);
  font-size:13px;color:#7A8199">
  <a href="${origin}/" style="color:#C89B4E">Search every active listing on the coast</a>
  &nbsp;&middot;&nbsp; ${esc(BROKERAGE_PHONE)}</div>
</div></body></html>`);
});

app.get('/insights/:slug', async (req, res, next) => {
  try {
    // a draft is reachable only with the preview token, never by guessing the url
    const want = String(req.params.slug || '');
    const preview = req.query.preview === previewToken(want);
    const list = preview ? await articlesAll() : await articlesPublic();
    let a = list.find(x => x.slug === want);
    /* An article published before the slug fix has a hyphen-less URL in the wild.
       Match ignoring hyphens and send a permanent redirect to the real one, so
       nothing already emailed or indexed dies. */
    if (!a) {
      const bare = s => String(s).replace(/-/g, '');
      a = list.find(x => bare(x.slug) === bare(want));
      if (a && !preview) {
        return res.redirect(301, `/insights/${a.slug}`);
      }
    }
    if (!a) return next();
    const who = String(req.query.agent || '').slice(0, 60).replace(/[^a-z0-9-]/gi, '');
    // everything else that is live, so the reader always has somewhere to go next
    const others = (await articlesPublic()).filter(x => x.id !== a.id);
    res.type('html').send(articleSeoHtml(a, `${req.protocol}://${req.get('host')}`, who,
      (await siteIsPrivate()) || !a.published, others));
  } catch (e) { next(); }
});

/* The switch that decides whether the world can find this place. Broker only, and
   deliberately explicit — the site being reachable and the site being discoverable
   are different things, and confusing them costs months of search traffic. */
app.get('/api/site-mode', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  res.json({ ok: true, private: await siteIsPrivate() });
});

app.post('/api/site-mode', async (req, res) => {
  const sess = await requireSession(req, res); if (!sess) return;
  if (!isStaff(sess)) return res.status(403).json({ error: 'Broker only.' });
  const wantPrivate = (req.body || {}).private !== false;
  await setSetting('settings:siteMode', wantPrivate ? 'private' : 'live');
  console.log(`[site] switched to ${wantPrivate ? 'PRIVATE' : 'LIVE'} by ${sess.name || sess.agentId}`);
  res.json({ ok: true, private: wantPrivate });
});

app.get('/robots.txt', async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  /* ⚠ Never cache this. It is one line long, it changes the moment the broker presses
     a button, and a stale copy sitting in a CDN says "Disallow: /" to every crawler
     long after the site went live — which looks exactly like the switch not working. */
  res.set('Cache-Control', 'no-store, must-revalidate');
  if (await siteIsPrivate()) {
    return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  }
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
});

app.get('/sitemap.xml', async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  res.set('Cache-Control', 'no-store, must-revalidate');
  const urls = [{ loc: origin + '/', pri: '1.0' }];
  try {
    if (supabase) {
      const { data } = await supabase.from('agents').select('id,name,active').order('name');
      /* ⚠ A hidden profile must not be advertised in the sitemap either. Gating the page
         but leaving the URL in here tells Google exactly where to look. */
      const liveMap = await agentPublicMap();
      (data || []).filter(a => a.active !== false && agentIsPublic(liveMap, a.id)).forEach(a => {
        urls.push({ loc: origin + '/' + slugify(a.name), pri: '0.8' });
      });
    }
  } catch (e) { console.warn('[sitemap] agent list failed:', e.message); }
  // articles: the only pages besides the homepage and agent bios that Google can index
  if (await siteIsPrivate()) {
    // nothing to advertise while the site is still being built
    return res.type('application/xml').send(
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>\n');
  }
  try {
    /* ⚠ The grant pages are the only pages on this site that carry a hard date, so they
       are the ones most worth crawling promptly. Listed high, and above the articles. */
    urls.push({ loc: origin + '/help/down-payment-assistance', pri: '0.9' });
    urls.push({ loc: origin + '/help/fortified-roof-grant', pri: '0.9' });
    urls.push({ loc: origin + '/insights', pri: '0.7' });
    (await articlesPublic()).forEach(a => {
      urls.push({ loc: origin + '/insights/' + a.slug, pri: '0.7' });
    });
  } catch (e) { console.warn('[sitemap] articles failed:', e.message); }
  /* Area pages carry the highest commercial intent of anything here, so they go in
     above the guides. */
  urls.push({ loc: origin + '/homes', pri: '0.9' });
  AREAS.forEach(a => { urls.push({ loc: origin + '/homes/' + a.slug, pri: '0.9' }); });
  const today = new Date().toISOString().slice(0, 10);
  res.type('application/xml').send(
`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url><loc>${u.loc}</loc><lastmod>${today}</lastmod><priority>${u.pri}</priority></url>`).join('\n')}
</urlset>
`);
});

// ---------- static site ----------
/* ⚠ Served with no cache headers, index.html could sit in an intermediate cache for
   ten or twenty minutes after a deploy — long enough to look like a fix did not work,
   and the single biggest time sink in these sessions. A hard reload does not help,
   because the stale copy is upstream of the browser.

   index.html must be revalidated every time (it is the whole app, and it changes on
   every deploy). Everything else is fingerprinted or rarely changes, so it can be
   cached properly. */
/* ⚠ The home page was served by express.static below, which streams the file
   straight off disk and so never passes through res.send — meaning it was the
   one page the compression above could not reach, and it is the biggest page
   on the site. Serving it from the same in-memory copy the shared-listing
   pages already use puts it back on the compressed path. The cache headers
   are copied verbatim from the static handler's index.html branch so the
   behaviour is identical in every respect but size.
   The crawler branch for /?listing=... is registered earlier and still wins. */
app.get('/', (req, res, next) => {
  const html = loadAppShell();
  if (!html) return next();              // fall through to static if unreadable
  res.set('Cache-Control', 'no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.type('html').send(html);
});

app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    if (/index\.html$/i.test(filePath)) {
      res.set('Cache-Control', 'no-cache, must-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
    } else if (/\.(jpg|jpeg|png|gif|webp|svg|ico|woff2?|ttf)$/i.test(filePath)) {
      res.set('Cache-Control', 'public, max-age=604800');   // a week for images and fonts
    } else {
      res.set('Cache-Control', 'public, max-age=3600');
    }
  },
}));


/* ==================== STORAGE (server v213) ====================
   ⚠ WHY THIS EXISTS. Every file uploaded to this site is stored as base64 INSIDE
   its kv_store row. There is no file bucket. That was a deliberate trade — one
   database, one backup, no second service to pay for — but it means a 4MB photo
   from a phone becomes a ~5.4MB database row, and Supabase's free database stops
   at 500MB.

   Until now there was no way to see what was using the space and no way to clear
   it without opening the SQL editor. There were per-item Remove buttons, but they
   are scattered across separate panels, none of them shows a size, and nothing
   shows a total.

   Broker and admin only. Nothing is deleted unless it is named. There is
   deliberately no "empty everything" button, and the groups in
   STORAGE_PROTECTED cannot be deleted through here at all — a deal record with a
   24MB attachment inside it is still a deal, and freeing space must never be the
   reason one disappears. Those go from their own panel, which knows how. */

const STORAGE_LIMIT_BYTES = Math.max(0, Number(process.env.STORAGE_LIMIT_BYTES) || 0)
  || 500 * 1024 * 1024;

/* file:true means rows here normally carry base64, so they are measured a few at a
   time instead of in big pages. sweep:true means the group may be cleared by age. */
const STORAGE_KINDS = {
  'doc:':            { label: 'Agent documents',      note: 'Files and photos agents uploaded from the documents panel. The files live in the bucket; these rows are the details about them.', file: true, sweep: true },
  'cmafile:':        { label: 'CMA PDFs',             note: 'The PDF behind each CMA link sent to a client',             file: true, sweep: true },
  'receipt:':        { label: 'Expense receipts',     note: 'Receipt photos attached to expenses',                       file: true, sweep: true },
  'cmar:':           { label: 'Saved CMA reports',    note: 'CMAs saved in the builder to come back to',                 file: true, sweep: true },
  'marketingScans:': { label: 'Marketing scans',      note: 'Saved marketing scans',                                                 sweep: true },
  'promo:':          { label: 'Promotions',           note: 'Promotion records',                                                     sweep: true },
  'openHouse:':      { label: 'Open houses',          note: 'Open house records and who signed in',                                  sweep: true },
  'tracker:':        { label: 'Transaction trackers', note: 'Trackers shared with clients',                                          sweep: true },
  'savedSearch:':    { label: 'Saved searches',       note: 'Searches agents and clients saved',                                     sweep: true },
  'session:':        { label: 'Sign-in sessions',     note: 'Expire on their own. Clearing these signs everyone out — nothing else.', sweep: true },
  'clientSession:':  { label: 'Client sign-ins',      note: 'Expire on their own',                                                   sweep: true },
  'clientReset:':    { label: 'Password reset links', note: 'Expire on their own',                                                   sweep: true },
  'cma:':            { label: 'CMA records',          note: 'Who each CMA went to and when they opened it. Deleting one takes its PDF with it.', sweep: true },
  'cmaTok:':         { label: 'CMA links',            note: 'The share links for CMAs',                                              sweep: true },
  'ohTok:':          { label: 'Open house links',     sweep: true },
  'ssTok:':          { label: 'Saved search links',   sweep: true },
  'promoTok:':       { label: 'Promotion links',      sweep: true },
  'trackerTok:':     { label: 'Tracker links',        sweep: true },
  'quickLinks:':     { label: 'Quick links' },
  'photohosts':      { label: 'Photo host list' },
  'agentPublic:':    { label: 'Agent public pages' },
  'agentProfile:':   { label: 'Agent profiles' },
  'agentAlerts:':    { label: 'Agent alert settings' },
  'agentHR:':        { label: 'Agent HR records',     note: 'Pay, licence and onboarding records' },
  'agentDeals:':     { label: 'Deals',                note: 'Deals, and any files attached inside them. Remove a file from the deal itself.', file: true },
  'agent:':          { label: 'Agent accounts' },
  'lead:':           { label: 'Leads',                note: 'Everyone who has ever contacted the site' },
  'settings:':       { label: 'Site settings',        note: 'Configuration for the whole site' },
};

/* Deleting one of these to free space would destroy the thing itself, not a copy of
   it. Each has its own panel that knows how to take a record apart properly. */
const STORAGE_PROTECTED = ['settings:', 'lead:', 'agent:', 'agentHR:', 'agentDeals:',
                           'agentProfile:', 'agentPublic:', 'agentAlerts:'];

/* The longest known prefix wins, so 'cmafile:' is never read as 'cma'. An unknown key
   is grouped by whatever sits before its first colon, which is how a prefix added
   later shows up here on its own without this list being touched. */
const STORAGE_PREFIXES = Object.keys(STORAGE_KINDS).sort((a, b) => b.length - a.length);

function storagePrefix(key) {
  const k = String(key || '');
  for (const p of STORAGE_PREFIXES) if (k === p || k.startsWith(p)) return p;
  const i = k.indexOf(':');
  return i > 0 ? k.slice(0, i + 1) : '(other)';
}

function storageProtected(prefix) { return STORAGE_PROTECTED.includes(prefix); }

/* What to show a person about one row without showing them the row. Several record
   shapes, one answer — whichever field actually carries a human-readable name. */
function storageFacts(key, v) {
  const o = { name: '', who: '', at: '' };
  if (!v || typeof v !== 'object') return o;
  o.name = String(v.name || v.filename || v.address || v.subjectAddress || v.title
                  || v.leadName || v.label || v.email || '').slice(0, 120);
  o.who = String(v.agentName || v.agentId || v.owner || '').slice(0, 80);
  o.at = String(v.uploadedAt || v.createdAt || v.savedAt || v.sentAt || v.at
                || v.updatedAt || '').slice(0, 40);
  return o;
}

/* The date a row is judged by when sweeping. No date at all means it is never old
   enough to sweep by age — guessing would delete the one row that had no timestamp. */
function storageAge(v) {
  const f = storageFacts('', v);
  if (!f.at) return null;
  const t = Date.parse(f.at);
  return Number.isFinite(t) ? t : null;
}

/* Deleting a CMA record has to take its PDF with it, or the space never comes back
   and a link is left pointing at a record that is gone. */
function storageCompanions(key) {
  const k = String(key || '');
  if (k.startsWith('cma:')) return ['cmafile:' + k.slice(4)];
  return [];
}

/* Every key in the table, with no values at all — a few hundred kilobytes however
   big the database has become. */
async function storageAllKeys() {
  const keys = [];
  for (let from = 0; from < 40000; from += 1000) {
    const { data, error } = await supabase.from(KV_TABLE)
      .select('key').order('key').range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = data || [];
    for (const r of rows) keys.push(r.key);
    if (rows.length < 1000) break;
  }
  return keys;
}

/* ⚠ Values are fetched a few rows at a time on purpose. One page of 25 document rows
   is up to 300MB of base64 in memory and this box does not have it. Sizes are kept,
   the values are dropped on the next iteration. */
const STORAGE_MEASURE_CAP = 600;

async function storageMeasure(keys, isFile, onRow) {
  const page = isFile ? 6 : 150;
  for (let i = 0; i < keys.length; i += page) {
    const chunk = keys.slice(i, i + page);
    const { data, error } = await supabase.from(KV_TABLE).select('key,value').in('key', chunk);
    if (error) { console.error('[storage] measure failed:', error.message); return false; }
    for (const row of (data || [])) {
      let bytes = 0;
      try { bytes = Buffer.byteLength(JSON.stringify(row.value) ?? '', 'utf8'); } catch (e) { bytes = 0; }
      onRow(row.key, bytes, row.value);
    }
  }
  return true;
}

async function storageStaff(req, res) {
  if (!requireSupabase(res)) return null;
  const sess = await requireSession(req, res);
  if (!sess) return null;
  if (!isStaff(sess)) { res.status(403).json({ error: 'Broker and admin only.' }); return null; }
  return sess;
}

app.get('/api/storage/report', async (req, res) => {
  const sess = await storageStaff(req, res); if (!sess) return;

  let keys;
  try { keys = await storageAllKeys(); }
  catch (e) { return res.status(502).json({ error: 'Could not read the database: ' + e.message }); }

  const groups = new Map();
  for (const key of keys) {
    const p = storagePrefix(key);
    if (!groups.has(p)) {
      const k = STORAGE_KINDS[p] || {};
      groups.set(p, {
        prefix: p,
        label: k.label || p.replace(/:$/, ''),
        note: k.note || '',
        file: !!k.file,
        sweep: !!k.sweep && !storageProtected(p),
        locked: storageProtected(p),
        count: 0, bytes: 0, measured: 0, estimated: false,
        keys: [], items: [],
      });
    }
    const g = groups.get(p);
    g.keys.push(key);
    g.count++;
  }

  for (const g of groups.values()) {
    const list = g.keys.slice(0, STORAGE_MEASURE_CAP);
    const ok = await storageMeasure(list, g.file, (key, bytes, value) => {
      g.bytes += bytes;
      g.measured++;
      g.items.push(Object.assign({ key, bytes }, storageFacts(key, value)));
    });
    /* A group too big to measure in full is scaled by the average of what was
       measured, and SAID to be an estimate. A total that is quietly wrong is worse
       than one that admits it. */
    if (g.measured < g.count && g.measured > 0) {
      g.bytes = Math.round(g.bytes / g.measured * g.count);
      g.estimated = true;
    }
    if (!ok) g.estimated = true;
    g.items.sort((a, b) => b.bytes - a.bytes);
    g.items = g.items.slice(0, 50);
  }

  const out = [...groups.values()]
    .sort((a, b) => b.bytes - a.bytes)
    .map(({ keys: _k, ...g }) => g);

  /* Both numbers, because they are separate allowances and the whole point of the
     file storage work is moving weight from the first to the second. */
  const files = await fileStoreUsage();
  res.json({
    ok: true,
    total: { rows: keys.length, bytes: out.reduce((s, g) => s + g.bytes, 0) },
    limitBytes: STORAGE_LIMIT_BYTES,
    estimated: out.some(g => g.estimated),
    groups: out,
    files: {
      ready: files.ready, bucket: FILE_BUCKET,
      bytes: files.bytes, count: files.count,
      limitBytes: FILE_LIMIT_BYTES,
      error: files.error || fileStore.error || null,
      fallbacks: fileStore.fallbacks,
      lastFallbackAt: fileStore.lastFallbackAt,
      lastFallbackWhy: fileStore.lastFallbackWhy,
    },
  });
});

app.post('/api/storage/delete', async (req, res) => {
  const sess = await storageStaff(req, res); if (!sess) return;

  const raw = req.body && req.body.keys;
  const keys = (Array.isArray(raw) ? raw : []).map(k => String(k || '').slice(0, 200))
    .filter(Boolean).slice(0, 200);
  if (!keys.length) return res.status(400).json({ error: 'Nothing was named to delete.' });

  const deleted = [], refused = [];
  let freed = 0;
  for (const key of keys) {
    const prefix = storagePrefix(key);
    if (storageProtected(prefix)) {
      refused.push({ key, why: 'Protected. Remove it from its own panel instead.' });
      continue;
    }
    /* Measured before it goes, so the page can say how much came back rather than
       guessing, and so a key that was never there is reported as such. */
    const before = await getSetting(key);
    if (before === null || before === undefined) {
      refused.push({ key, why: 'Already gone.' });
      continue;
    }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(before) ?? '', 'utf8'); } catch (e) { bytes = 0; }

    if (!await delSetting(key)) {
      refused.push({ key, why: 'The database refused it.' });
      continue;
    }
    /* ⚠ The row is only half of a migrated file. Without this, freeing space
       frees the 300-byte row and leaves the 4MB file in the bucket for good. */
    if (before && before.storagePath) await fileDel(before.storagePath);
    freed += bytes;
    for (const c of storageCompanions(key)) {
      const cv = await getSetting(c);
      if (cv === null || cv === undefined) continue;
      try { freed += Buffer.byteLength(JSON.stringify(cv) ?? '', 'utf8'); } catch (e) {}
      await delSetting(c);
      if (cv.storagePath) await fileDel(cv.storagePath);
    }
    deleted.push(key);
  }

  console.log(`[storage] ${sess.name || sess.agentId} deleted ${deleted.length} row(s), `
    + `${Math.round(freed / 1024)} KB, refused ${refused.length}`);
  res.json({ ok: true, deleted, refused, freedBytes: freed });
});

app.post('/api/storage/sweep', async (req, res) => {
  const sess = await storageStaff(req, res); if (!sess) return;

  const b = req.body || {};
  if (String(b.confirm || '').trim().toUpperCase() !== 'DELETE') {
    return res.status(400).json({ error: 'Type DELETE to confirm.' });
  }
  const prefix = String(b.prefix || '');
  const kind = STORAGE_KINDS[prefix];
  if (!kind || !kind.sweep || storageProtected(prefix)) {
    return res.status(400).json({ error: 'That group cannot be cleared from here.' });
  }
  const days = Math.max(1, Math.min(3650, Number(b.olderThanDays) || 0));
  const cutoff = Date.now() - days * 86400000;

  let keys;
  try { keys = (await storageAllKeys()).filter(k => storagePrefix(k) === prefix); }
  catch (e) { return res.status(502).json({ error: 'Could not read the database: ' + e.message }); }

  /* One call clears at most this many, and says how many are left, so a sweep over a
     very large group cannot sit there until the request times out. */
  const BATCH = 300;
  const batch = keys.slice(0, BATCH);
  const doomed = [];
  let undated = 0;
  await storageMeasure(batch, !!kind.file, (key, bytes, value) => {
    const at = storageAge(value);
    if (at === null) { undated++; return; }   /* no date, never swept by age */
    if (at < cutoff) doomed.push({ key, bytes });
  });

  let freed = 0, gone = 0;
  for (const d of doomed) {
    const row = await getSetting(d.key);
    if (!await delSetting(d.key)) continue;
    if (row && row.storagePath) await fileDel(row.storagePath);
    freed += d.bytes;
    gone++;
    for (const c of storageCompanions(d.key)) {
      const cv = await getSetting(c);
      if (cv === null || cv === undefined) continue;
      try { freed += Buffer.byteLength(JSON.stringify(cv) ?? '', 'utf8'); } catch (e) {}
      await delSetting(c);
      if (cv.storagePath) await fileDel(cv.storagePath);
    }
  }

  console.log(`[storage] ${sess.name || sess.agentId} swept ${gone} ${prefix} row(s) `
    + `older than ${days}d, ${Math.round(freed / 1024)} KB`);
  res.json({
    ok: true, prefix, olderThanDays: days,
    deleted: gone, freedBytes: freed,
    undated, scanned: batch.length,
    remaining: Math.max(0, keys.length - batch.length),
  });
});

/* ==================== MOVING WHAT IS ALREADY THERE (server v215) ====================
   Everything uploaded before this build is base64 inside its row. This copies those
   files into the bucket and shrinks the rows.

   ⚠ THE ORDER IS THE WHOLE SAFETY ARGUMENT, and it is deliberately the slow one:

     1. write the file to the bucket
     2. read it back OUT of the bucket
     3. compare it to the original, byte for byte
     4. only then rewrite the row without its base64

   A failure at any step leaves the row untouched and still readable, because every
   read tries the bucket first and falls back to the row. So a migration that dies
   half way, or is interrupted by a restart, leaves nothing broken — it leaves some
   rows moved and some not, and both kinds work. Run it again and it picks up where
   it stopped.

   It is driven from the Storage page, in batches, and the dry run touches nothing. */

const MIGRATE_STORES = [
  { prefix: 'doc:',     kind: 'docs',     field: 'dataBase64',
    mime: r => r.type || 'application/octet-stream', ext: r => r.ext || 'bin' },
  { prefix: 'cmafile:', kind: 'cma',      field: 'b64',
    mime: () => 'application/pdf', ext: () => 'pdf' },
  { prefix: 'receipt:', kind: 'receipts', field: 'b64',
    mime: r => r.mime || 'application/octet-stream',
    ext:  r => (String(r.mime || '').split('/')[1] || 'bin') },
];

function migrateIdFrom(prefix, key) { return key.slice(prefix.length); }

/* A row needs moving when it still carries base64 and has no bucket path. */
function migrateNeeded(store, rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.storagePath) return false;
  return !!String(rec[store.field] || '');
}

app.post('/api/storage/migrate', async (req, res) => {
  const sess = await storageStaff(req, res); if (!sess) return;

  const b = req.body || {};
  const dryRun = b.dryRun !== false;              /* safe by default */
  const limit = Math.max(1, Math.min(200, Number(b.limit) || 25));

  if (!dryRun && !fileStore.ready) {
    return res.status(503).json({
      error: `File storage is not available, so there is nowhere to move these to. `
           + `Reason: ${fileStore.error || 'unknown'}. Nothing was changed.` });
  }

  let keys;
  try { keys = await storageAllKeys(); }
  catch (e) { return res.status(502).json({ error: 'Could not read the database: ' + e.message }); }

  const out = { ok: true, dryRun, bucket: FILE_BUCKET,
                moved: 0, movedBytes: 0, checked: 0, skipped: 0,
                failed: [], remaining: 0, stores: {} };

  for (const store of MIGRATE_STORES) {
    const mine = keys.filter(k => storagePrefix(k) === store.prefix);
    const st = { prefix: store.prefix, candidates: 0, bytes: 0, moved: 0, movedBytes: 0 };

    /* Read one at a time. These rows are up to 12MB of base64 each; a page of them
       is how you run a 512MB box out of memory while trying to save space. */
    for (const key of mine) {
      if (out.moved >= limit && !dryRun) { out.remaining++; continue; }
      if (dryRun && st.candidates >= 400) { out.remaining++; continue; }

      const rec = await getSetting(key);
      out.checked++;
      if (!migrateNeeded(store, rec)) { out.skipped++; continue; }

      const raw = String(rec[store.field] || '').replace(/^data:[^,]*,/, '');
      let original;
      try { original = Buffer.from(raw, 'base64'); } catch (e) { original = null; }
      if (!original || !original.length) {
        out.failed.push({ key, why: 'The stored data could not be decoded. Left alone.' });
        continue;
      }

      st.candidates++;
      st.bytes += original.length;

      if (dryRun) continue;

      const id = migrateIdFrom(store.prefix, key);
      const path = fileKeyFor(store.kind, id, store.ext(rec));

      /* 1. write */
      const put = await filePut(path, original, store.mime(rec));
      if (!put.ok) { out.failed.push({ key, why: 'Could not write to the bucket: ' + put.error }); continue; }

      /* 2 and 3. read it back and prove it is the same file. A length check is not
         enough — a truncated or re-encoded upload can land on the same length. */
      const back = await fileGet(path);
      if (!back || back.length !== original.length || !back.equals(original)) {
        out.failed.push({ key, why: 'The copy in the bucket did not match. Row left alone.' });
        await fileDel(path);
        continue;
      }

      /* 4. and only now shrink the row */
      const slim = Object.assign({}, rec);
      delete slim[store.field];
      slim.storagePath = path;
      slim.bytes = slim.bytes || original.length;
      slim.movedAt = new Date().toISOString();
      if (!await setSetting(key, slim)) {
        /* The row still has its base64 and the bucket now has a copy. Harmless:
           the read prefers the bucket, the row is the fallback, and the next run
           will try this row again. Nothing is lost either way. */
        out.failed.push({ key, why: 'The file was copied but the row would not save. It will be retried.' });
        continue;
      }

      out.moved++; out.movedBytes += original.length;
      st.moved++;  st.movedBytes += original.length;
    }

    st.estimatedFreed = Math.round(st.bytes * 4 / 3);   /* base64 is 33% bigger */
    out.stores[store.prefix] = st;
  }

  out.candidates = Object.values(out.stores).reduce((s, x) => s + x.candidates, 0);
  out.candidateBytes = Object.values(out.stores).reduce((s, x) => s + x.bytes, 0);
  /* What the DATABASE gets back is the base64 size, not the file size. */
  out.wouldFreeBytes = Math.round(out.candidateBytes * 4 / 3);

  if (!dryRun) {
    console.log(`[files] ${sess.name || sess.agentId} moved ${out.moved} file(s) `
      + `(${Math.round(out.movedBytes / 1024)} KB) into the bucket, `
      + `${out.failed.length} failed, ${out.remaining} still to do`);
  }
  res.json(out);
});

// Anything that isn't a file or an API call is treated as an agent slug and
// handed to the app, which resolves it client-side.
app.get('/:slug', (req, res, next) => {
  const slug = req.params.slug || '';
  if (slug.startsWith('api') || slug.includes('.')) return next();
  /* ⚠ sendFile streams from disk and bypasses res.send, so an agent's own link
     was the one route still shipping 1.9MB uncompressed. Same page, same
     headers, now through the compressed path. */
  const html = loadAppShell();
  if (html) {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    return res.type('html').send(html);
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ==================== RESCUE MANGLED LISTING LINKS (server v236) ====================
   ⚠ WHY. Facebook shows a shortened form of a link in its posts —
   bamacoast.com/.../8548c48d… — with the middle replaced by an ellipsis. Anyone
   who COPIES that text instead of clicking the link ends up requesting
   /.../8548c48d…, which matched nothing and returned a bare 404: not the site,
   not an error of ours, just a dead page. Jimmy hit it himself and reported the
   listing as dead when it was live the whole time.

   Clicking the link in the post has always worked and still does. This is only
   for the copied form — but people copy links to send them, which is exactly
   what sharing a listing is.

   A listing key is 32 hex characters, which is specific enough that a path
   ending in one can only have meant that listing. Anything ending in one is
   sent to its proper address, whatever mess precedes it. Registered after the
   real routes, so it can never shadow one. */
app.get(/^\/(?:.*\/)?([0-9a-f]{32})\/?$/i, (req, res) => {
  res.redirect(301, '/listing/' + req.params[0].toLowerCase());
});

const port = process.env.PORT || 3000;
/* ==================== SUPABASE HEARTBEAT (server v206) ====================
   ⚠ WHY THIS EXISTS. Supabase pauses a Free project after seven days of low
   DATABASE activity, and only real database requests count — Auth and Storage
   traffic on their own do not. A quiet week on the site was therefore enough to
   put the database to sleep, which takes the whole site down with it.

   This app runs continuously whether or not anyone visits, so it can keep the
   project awake on its own. One cheap SELECT every few hours is genuine
   database activity and resets the clock.

   ⚠ A READ, NOT A WRITE. A write every six hours would churn the table and the
   write-ahead log for nothing; a select of a single key is the smallest thing
   that still counts.

   ⚠ ITS LIMIT, STATED PLAINLY: this only beats while this process is alive. If
   the host restarts or idles the app and the heartbeat stops, nothing here will
   notice. That is why the state below is reported by /api/health — so a stopped
   heartbeat is visible before the pause email arrives, rather than discovered
   when a client cannot load the site. The only arrangement with no such caveat
   is a paid plan, which does not pause at all. */
const HEARTBEAT_HOURS = Math.min(Math.max(Number(process.env.HEARTBEAT_HOURS) || 6, 1), 24);
const heartbeat = {
  startedAt: null, lastAt: null, lastOk: null, lastError: null,
  beats: 0, failures: 0, consecutiveFailures: 0, everyHours: HEARTBEAT_HOURS,
  alertedAt: null, alerts: 0,
};

/* ==================== THE ALERT (server v214) ====================
   The heartbeat keeps the database awake. This says something when the
   heartbeat itself cannot reach it — because a keep-alive that has quietly
   stopped working is indistinguishable from one that is working, right up to
   the morning the site will not load.

   Two deliberate choices:
   • It waits for the SECOND consecutive failure. One failed query is a
     dropped packet; two in a row, hours apart, is the database.
   • At most one email a day while it stays down, and one when it comes back,
     so a bad week is two emails rather than twenty-eight. */
const HEARTBEAT_ALERT_AFTER = 2;
const HEARTBEAT_ALERT_EVERY_MS = 24 * 60 * 60 * 1000;

async function heartbeatAlert(subject, text) {
  if (!mailer) { console.error('[heartbeat] cannot send the alert — no RESEND_API_KEY'); return; }
  const to = await resolveNotifyAddress();
  if (!to) { console.error('[heartbeat] cannot send the alert — no address to send it to'); return; }
  try {
    await mailer.sendMail({ to, subject, text });
    heartbeat.alertedAt = new Date().toISOString();
    heartbeat.alerts++;
    console.log(`[heartbeat] alert emailed to ${to}: ${subject}`);
  } catch (e) {
    /* ⚠ Must never throw. This runs inside the heartbeat's own catch block; an
       error escaping here would take down the keep-alive to report that the
       keep-alive is in trouble. */
    console.error('[heartbeat] the alert email failed:', e.message);
  }
}

async function heartbeatOnce() {
  if (!supabase) return;
  try {
    const { error } = await supabase.from(KV_TABLE).select('key').limit(1);
    heartbeat.beats++;
    heartbeat.lastAt = new Date().toISOString();
    if (error) throw new Error(error.message || 'query error');
    heartbeat.lastOk = true;
    heartbeat.lastError = null;
    /* Recovered after an alert went out — say so, so nobody spends the morning
       chasing a problem that fixed itself. */
    if (heartbeat.consecutiveFailures >= HEARTBEAT_ALERT_AFTER && heartbeat.alertedAt) {
      const n = heartbeat.consecutiveFailures;
      heartbeat.consecutiveFailures = 0;
      heartbeat.alertedAt = null;
      await heartbeatAlert(
        'bamacoast.com — the database is reachable again',
        `The keep-alive reached the Supabase database again at ${heartbeat.lastAt}.\n\n`
        + `It had failed ${n} times in a row before this. The site should be behaving `
        + `normally. No action needed.\n`);
    }
    heartbeat.consecutiveFailures = 0;
  } catch (e) {
    heartbeat.lastAt = new Date().toISOString();
    heartbeat.lastOk = false;
    heartbeat.lastError = e.message;
    heartbeat.failures++;
    heartbeat.consecutiveFailures++;
    /* Logged every time. A heartbeat that fails twice running is the database
       being unreachable, which is the thing this was built to get ahead of. */
    console.error(`[heartbeat] FAILED (${heartbeat.consecutiveFailures} in a row): ${e.message}`);

    const due = !heartbeat.alertedAt
      || (Date.now() - Date.parse(heartbeat.alertedAt)) >= HEARTBEAT_ALERT_EVERY_MS;
    if (heartbeat.consecutiveFailures >= HEARTBEAT_ALERT_AFTER && due) {
      await heartbeatAlert(
        'bamacoast.com — the database keep-alive is failing',
        `The keep-alive could not reach the Supabase database.\n\n`
        + `Failed ${heartbeat.consecutiveFailures} times in a row. Last attempt `
        + `${heartbeat.lastAt}.\nError: ${e.message}\n\n`
        + `What this means: the keep-alive runs every ${HEARTBEAT_HOURS} hours to stop `
        + `Supabase pausing the project after seven quiet days. While it cannot reach `
        + `the database, nothing is holding that pause off.\n\n`
        + `What to check: open the Supabase dashboard and see whether the project is `
        + `paused, over its limits, or has had its keys rotated. /api/health on the site `
        + `reports the keep-alive's own state.\n\n`
        + `You will not get another one of these for 24 hours, and you will get one `
        + `when it starts working again.\n`);
    }
  }
}

function startHeartbeat() {
  if (!supabase) {
    console.log('[heartbeat] not started — no Supabase configured');
    return;
  }
  heartbeat.startedAt = new Date().toISOString();
  heartbeatOnce();
  const t = setInterval(heartbeatOnce, HEARTBEAT_HOURS * 60 * 60 * 1000);
  /* unref so the timer can never be the only reason this process stays alive. */
  if (t.unref) t.unref();
  console.log(`[heartbeat] every ${HEARTBEAT_HOURS}h, keeping the Supabase project awake`);
}

app.listen(port, async () => {
  console.log(`Avani & Co. server running on port ${port}`);

  startHeartbeat();
  startSearchSweep();
  await fileStoreInit();
  await loadPhotoHosts();
  if (photoHostsSeen.size) console.log(`[startup] Known MLS photo hosts: ${[...photoHostsSeen].join(', ')}`);

  // Test 1: can this app reach the general internet at all?
  try {
    const r = await fetch('https://api.github.com');
    console.log('[startup] General internet test: PASSED (status ' + r.status + ')');
  } catch (e) {
    console.log('[startup] General internet test: FAILED - ' + (e && e.message));
  }

  if (supabase) {
    try {
      const { data, error } = await supabase.from(KV_TABLE).select('key').limit(1);
      if (error) {
        console.log('[startup] Supabase connectivity test FAILED (query error). Full detail: ' + JSON.stringify(error));
      } else {
        console.log('[startup] Supabase connectivity test PASSED — able to reach and query kv_store.');
      }
    } catch (e) {
      console.log('[startup] Supabase connectivity test FAILED (thrown error). Full detail: ' + JSON.stringify({
        message: e && e.message,
        cause: e && e.cause ? { code: e.cause.code, message: e.cause.message, errno: e.cause.errno } : null,
      }));
    }
  }
});
