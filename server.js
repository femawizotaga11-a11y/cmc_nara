'use strict';
/**
 * Community Care OSP Dashboard — Standalone Web Server (Zero Dependencies)
 * - Serves static Web App (index.html + data/dashboard-data.json)
 * - GET  /api/health  : Server health & counts
 * - GET  /api/data    : Current dataset JSON
 * - POST /api/import  : Import XLSX (Roster / Perf) & CSV (Visits) -> updates data/dashboard-data.json
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'dashboard-data.json');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const DROP_COLS = ['ธนาคาร', 'เลขบัญชี'];
const MAX_BODY = 25 * 1024 * 1024; // 25 MB

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* ---------------- Date Helpers (Asia/Bangkok) ---------------- */
function currentRound() {
  const now = new Date(Date.now() + 7 * 3600 * 1000);
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  if (now.getUTCDate() >= 21) m++;
  const d = new Date(Date.UTC(y, m, 1));
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

/* ---------------- Pure Node.js ZIP + XLSX Parser ---------------- */
function unzip(buf) {
  const files = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ไฟล์ XLSX ไม่ใช่รูปแบบ ZIP ที่ถูกต้อง');
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdEntries = buf.readUInt16LE(eocd + 10);
  let pos = cdOffset;
  for (let n = 0; n < cdEntries; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const compMethod = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.slice(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(dataStart, dataStart + compSize);
    if (compMethod === 0) files[name] = raw.toString('utf8');
    else if (compMethod === 8) files[name] = zlib.inflateRawSync(raw).toString('utf8');
  }
  return files;
}

function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

function colIdx(ref) {
  const s = ref.replace(/\d+/g, '');
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1;
}

function parseXlsx(buf) {
  const files = unzip(buf);
  const ss = [];
  if (files['xl/sharedStrings.xml']) {
    const sis = files['xl/sharedStrings.xml'].match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
    for (const si of sis) {
      let t = '';
      const ts = si.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || [];
      for (const el of ts) t += decodeXml(el.replace(/^<t\b[^>]*>|<\/t>$/g, ''));
      ss.push(t);
    }
  }
  const sheetNames = Object.keys(files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  if (!sheetNames.length) throw new Error('ไม่พบชีตข้อมูลในไฟล์ XLSX');
  return sheetNames.map((name) => {
    const xml = files[name];
    const rows = [];
    const rowMatches = xml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
    for (const rowXml of rowMatches) {
      const arr = [];
      const cellMatches = rowXml.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || [];
      for (const cXml of cellMatches) {
        const refM = /\br="([A-Z]+\d+)"/.exec(cXml);
        if (!refM) continue;
        const idx = colIdx(refM[1]);
        const typeM = /\bt="([^"]+)"/.exec(cXml);
        const type = typeM ? typeM[1] : 'n';
        let val = '';
        if (type === 'inlineStr') {
          const ts = cXml.match(/<t\b[^>]*>[\s\S]*?<\/t>/g) || [];
          val = ts.map((el) => decodeXml(el.replace(/^<t\b[^>]*>|<\/t>$/g, ''))).join('');
        } else {
          const vM = /<v[^>]*>([\s\S]*?)<\/v>/.exec(cXml);
          const raw = vM ? decodeXml(vM[1]) : '';
          val = type === 's' ? (ss[Number(raw)] || '') : raw;
        }
        while (arr.length < idx) arr.push('');
        arr[idx] = String(val);
      }
      if (arr.length) rows.push(arr);
    }
    return rows;
  });
}

/* ---------------- CSV Parser & De-identification ---------------- */
function parseCsv(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
}

function tableToObjects(rows) {
  if (!rows || rows.length < 2) return [];
  const head = rows[0];
  return rows.slice(1).map((r) => {
    const o = {};
    head.forEach((k, i) => { o[k] = r[i] == null ? '' : String(r[i]); });
    return o;
  });
}

function visitsDeidentified(csvRows) {
  const h = csvRows[0] || [];
  const ix = (n) => h.indexOf(n);
  const iD = ix('วันที่เยี่ยม'), iA = ix('พื้นที่'), iS = ix('สถานะ'), iB = ix('ความดัน'),
        iG = ix('น้ำตาล(DTX)'), iP = ix('GPS'), iR = ix('ส่งต่อ'), iT = ix('Tele-consult'), iU = ix('ผู้บันทึก(อสพ.)');
  if (iD < 0) throw new Error('ไม่พบคอลัมน์ "วันที่เยี่ยม" ในไฟล์ CSV');
  const out = [];
  for (const r of csvRows.slice(1)) {
    if (!r[iD]) continue;
    const d = String(r[iD]).split('/');
    if (d.length !== 3) continue;
    const iso = (Number(d[2]) - 543) + '-' + String(d[1]).padStart(2, '0') + '-' + String(d[0]).padStart(2, '0');
    const a = String(r[iA] || '').split('/');
    const bp = String(r[iB] || '').split('/');
    const hi = bp.length === 2 && (Number(bp[0]) >= 140 || Number(bp[1]) >= 90) ? '1' : '0';
    out.push({
      'วันที่': iso,
      'อำเภอ': a[0] || '',
      'ตำบล': a[1] || '',
      'สถานะ': r[iS] || '',
      'วัดความดัน': r[iB] ? '1' : '0',
      'ความดันสูง': hi,
      'วัดน้ำตาล': r[iG] ? '1' : '0',
      'GPS': r[iP] || '',
      'ส่งต่อ': r[iR] ? '1' : '0',
      'Tele': r[iT] ? '1' : '0',
      'อสพ.': r[iU] || ''
    });
  }
  return out;
}

/* ---------------- Data Persistence ---------------- */
function loadData() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const d = JSON.parse(raw);
    d.currentRound = currentRound();
    return d;
  } catch (e) {
    return { roster: [], perf: [], visits: [], lastSync: null, currentRound: currentRound() };
  }
}

function saveData(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

/* ---------------- HTTP Helpers ---------------- */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('ขนาดไฟล์เกินกำหนด 25 MB')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ---------------- HTTP Server ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(urlObj.pathname);

    if (pathname === '/api/health' && req.method === 'GET') {
      const d = loadData();
      return sendJson(res, 200, {
        ok: true,
        mode: 'node-server',
        lastSync: d.lastSync,
        counts: { roster: d.roster.length, perf: d.perf.length, visits: d.visits.length }
      });
    }

    if (pathname === '/api/data' && req.method === 'GET') {
      return sendJson(res, 200, loadData());
    }

    if (pathname === '/api/import' && req.method === 'POST') {
      if (ADMIN_TOKEN && req.headers['x-admin-token'] !== ADMIN_TOKEN) {
        return sendJson(res, 401, { error: 'Unauthorized: invalid admin token' });
      }
      const raw = await readBody(req);
      const payload = JSON.parse(raw || '{}');
      const data = loadData();
      const log = [];

      if (payload.rosterB64) {
        const rep = parseXlsx(Buffer.from(payload.rosterB64, 'base64'))[0];
        if (!rep || rep.length < 2) throw new Error('ไฟล์ Roster ว่างหรือรูปแบบไม่ถูกต้อง');
        const head = rep[0];
        const keep = head.map((h) => DROP_COLS.indexOf(h) < 0);
        const cleaned = rep.map((r) => r.filter((_, i) => keep[i]));
        data.roster = tableToObjects(cleaned);
        log.push('roster ' + data.roster.length);
      }

      if (Array.isArray(payload.perfFiles) && payload.perfFiles.length) {
        const replacing = new Set();
        const added = [];
        for (const f of payload.perfFiles) {
          const month = String(f.month || '').trim();
          if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('รูปแบบรอบเดือนไม่ถูกต้อง: ' + month);
          const sh = parseXlsx(Buffer.from(f.b64, 'base64'))[0];
          if (!sh || sh.length < 2) throw new Error('ไฟล์ผลงานรอบ ' + month + ' ว่าง');
          replacing.add(month);
          const head = ['รอบ(YYYY-MM)'].concat(sh[0]);
          const rows = sh.slice(1).map((r) => [month].concat(r));
          added.push(...tableToObjects([head].concat(rows)));
          log.push('perf ' + month + ':' + rows.length);
        }
        data.perf = (data.perf || []).filter((r) => !replacing.has(String(r['รอบ(YYYY-MM)']))).concat(added);
      }

      if (payload.visitsCsv) {
        const csv = parseCsv(payload.visitsCsv);
        if (csv.length < 2) throw new Error('ไฟล์ CSV การเยี่ยมบ้านว่าง');
        data.visits = visitsDeidentified(csv);
        log.push('visits ' + data.visits.length);
      }

      if (!log.length) throw new Error('กรุณาเลือกไฟล์อย่างน้อย 1 รายการ');
      data.lastSync = new Date().toISOString();
      data.currentRound = currentRound();
      saveData(data);
      return sendJson(res, 200, { ok: true, summary: log.join(' · '), data });
    }

    // Static file serving (strict allowlist + dot-segment protection)
    const rel = pathname === '/' ? '/index.html' : pathname;
    const segments = rel.split('/').filter(Boolean);
    const filePath = path.resolve(ROOT, '.' + rel);
    const allowed = rel === '/index.html' || rel === '/data/dashboard-data.json';
    if (!allowed || !filePath.startsWith(ROOT) || segments.some((s) => s.startsWith('.'))) {
      res.writeHead(403); return res.end('Forbidden');
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404); return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.json' ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'Server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`OSP Dashboard Web Server running at http://localhost:${PORT}`);
});
