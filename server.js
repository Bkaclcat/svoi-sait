'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const content = require('./lib/content');
const mailer = require('./lib/mailer');
const { GUIDES, VIDEO_GROUPS } = require('./lib/guides');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const COURSE_DIR = process.env.COURSE_DIR
  ? path.resolve(process.env.COURSE_DIR)
  : path.resolve(ROOT, '..', 'Arduino');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const SESSION_DAYS = 30;
const MAX_JSON = 256 * 1024;
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.exe': 'application/octet-stream',
  '.ino': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

// ---------- утилиты ----------

function localISO(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function encodeRel(rel) {
  return rel.split(path.sep).join('/').split('/').map(encodeURIComponent).join('/');
}

function toUrl(prefix, absPath) {
  return prefix + encodeRel(path.relative(COURSE_DIR, absPath));
}

function statSafe(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function walkDirs(dir, depth, out) {
  if (depth > 7) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    out.push({ dir: full, name: e.name });
    walkDirs(full, depth + 1, out);
  }
}

function walkFiles(dir, depth, out) {
  if (depth > 7) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      walkFiles(full, depth + 1, out);
    } else if (e.isFile()) {
      out.push(full);
    }
  }
}

// ---------- каталог курса ----------

const allDirs = [];
walkDirs(COURSE_DIR, 0, allDirs);

function cleanTitle(name) {
  let t = name.replace(/^\d+\s+Урок\s+/i, '').trim();
  t = t.replace(/_([^_]+)_/g, '«$1»');
  t = t.replace(/^_+|_+$/g, '').replace(/\s+/g, ' ').trim();
  return t;
}

function buildLessons() {
  const found = [];
  for (const d of allDirs) {
    const m = d.name.match(/^(\d{1,2})\s+Урок\s+(.+)$/i);
    if (!m) continue;
    let files;
    try {
      files = fs.readdirSync(d.dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
    } catch {
      continue;
    }
    if (!files.length) continue;
    const video = files.find((f) => /\.mp4$/i.test(f)) || null;
    if (!video) continue; // берём только папки с видеоуроком
    const isImg = (f) => IMAGE_EXT.has(path.extname(f).toLowerCase());
    const scheme = files.find((f) => isImg(f) && /схем/i.test(f)) || null;
    const photos = files.filter((f) => isImg(f) && /фото|скан/i.test(f));
    const known = new Set([video, scheme, ...photos].filter(Boolean));
    const extras = files.filter((f) => !known.has(f) && !/\.mp4$/i.test(f)).map((f) => {
      const abs = path.join(d.dir, f);
      const st = statSafe(abs);
      return { name: f, size: st ? st.size : 0, url: toUrl('/dl/', abs) };
    });
    const meta = content.find((c) => c.n === Number(m[1]));
    found.push({
      n: Number(m[1]),
      title: (meta && meta.title) || cleanTitle(d.name),
      summary: (meta && meta.summary) || '',
      parts: (meta && meta.parts) || [],
      video: toUrl('/media/', path.join(d.dir, video)),
      scheme: scheme ? toUrl('/media/', path.join(d.dir, scheme)) : null,
      photo: photos.length ? toUrl('/media/', path.join(d.dir, photos[0])) : null,
      photos: photos.map((f) => toUrl('/media/', path.join(d.dir, f))),
      extras
    });
  }
  found.sort((a, b) => a.n - b.n);
  return found;
}

const LESSONS = buildLessons();

// ---------- файлы для скачивания ----------

const allFiles = [];
walkFiles(COURSE_DIR, 0, allFiles);
const allFileNames = allFiles.map((f) => ({ abs: f, name: path.basename(f) }));

function findOne(re) {
  const hit = allFileNames.find((f) => re.test(f.name));
  return hit ? hit.abs : null;
}

function item(absPath, title, note) {
  const st = statSafe(absPath);
  if (!st) return null;
  return { title: title || path.basename(absPath), note: note || '', size: st.size, url: toUrl('/dl/', absPath) };
}

function buildDownloads() {
  const groups = [];

  const ide = [
    item(findOne(/^arduino-ide_2\.3\.10_Windows_64bit\.exe$/i), 'Arduino IDE 2.3.10 для Windows', 'Windows 10 и 11'),
    item(findOne(/^arduino-1\.8\.19-windows\.exe$/i), 'Arduino IDE 1.8.19 для Windows', 'Если Windows 7 или 8'),
    item(findOne(/^arduino-ide_2\.3\.7_Linux_64bit\.zip$/i), 'Arduino IDE 2.3.7 для Linux', 'Архив, 64 бита')
  ].filter(Boolean);
  if (ide.length) groups.push({ title: 'Среда разработки', items: ide });

  const drivers = [
    item(findOne(/^CH341SER\.EXE$/i), 'Драйвер CH340', 'Для плат-клонов с чипом CH340'),
    item(findOne(/FTDI_Setup\.rar$/i), 'Драйвер FTDI', 'Для плат с чипом FTDI')
  ].filter(Boolean);
  if (drivers.length) groups.push({ title: 'Драйверы', items: drivers });

  const libDirs = allDirs.filter((d) => /^Библиотеки$/i.test(d.name));
  const libs = [];
  for (const d of libDirs) {
    let names = [];
    try {
      names = fs.readdirSync(d.dir).filter((f) => /\.zip$/i.test(f));
    } catch {
      continue;
    }
    for (const f of names) {
      const abs = path.join(d.dir, f);
      const st = statSafe(abs);
      if (!st) continue;
      libs.push({
        title: f.replace(/\.zip$/i, '').replace(/_/g, ' '),
        note: 'Библиотека Arduino',
        size: st.size,
        url: toUrl('/dl/', abs)
      });
    }
  }
  if (libs.length) groups.push({ title: 'Библиотеки', items: libs });

  const docs = [
    item(findOne(/^Инструкция\.pdf$/i), 'Инструкция к набору', 'Комплектация, схемы, советы'),
    item(findOne(/^Документация Arduino.*\.md$/i), 'Справочник ссылок по Arduino', 'Функции языка и документация')
  ].filter(Boolean);
  if (docs.length) groups.push({ title: 'Документация', items: docs });

  const sketches = [];
  for (const f of allFiles) {
    if (!/\.ino$/i.test(f)) continue;
    if (!/lesson-\d+-/i.test(f)) continue;
    if (/platformio-version/i.test(f)) continue; // в папках PlatformIO лежат копии скетчей
    const folder = path.basename(path.dirname(f));
    const m = folder.match(/^lesson-(\d+)-(.+)$/i);
    const slug = m ? m[2].replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()) : folder;
    const title = m ? `Урок ${Number(m[1])}: ${slug}` : folder;
    const it = item(f, title, path.basename(f));
    if (it) sketches.push(it);
  }
  const sketchNumber = (item) => {
    const m = /^Урок\s+(\d+)/.exec(item.title);
    return m ? Number(m[1]) : 0;
  };
  sketches.sort((a, b) => sketchNumber(a) - sketchNumber(b) || a.title.localeCompare(b.title, 'ru'));
  if (sketches.length) groups.push({ title: 'Скетчи уроков', items: sketches });

  return groups;
}

const DOWNLOADS = buildDownloads();

// ---------- хранилище ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `s1$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 's1') return false;
  const salt = parts[1];
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function seedDB() {
  const now = new Date();
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 20, 0, 0, 0);
  const lessons = {};
  for (const c of content) {
    // сроки не задаются заранее: их выставляет учитель
    lessons[c.n] = {
      classwork: { text: c.classwork, due: null },
      homework: { text: c.homework, due: null }
    };
  }
  return {
    version: 2,
    createdAt: new Date().toISOString(),
    users: [
      {
        id: 'u_student',
        username: 'student',
        displayName: 'Ученик',
        role: 'student',
        passHash: hashPassword('arduino2026'),
        email: null,
        emailVerified: false,
        lastLoginAt: null,
        lastSeenAt: null
      },
      {
        id: 'u_teacher',
        username: 'teacher',
        displayName: 'Учитель',
        role: 'teacher',
        passHash: hashPassword('teacher2026'),
        email: null,
        emailVerified: false,
        lastLoginAt: null,
        lastSeenAt: null
      }
    ],
    sessions: [],
    lessons,
    submissions: [],
    messages: [],
    emailCodes: [],
    lessonViews: []
  };
}

let db;

function loadDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    db = seedDB();
    saveDB();
    return;
  }
  db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  db.sessions = (db.sessions || []).filter((s) => s.expires > Date.now());

  // мягкая миграция базы, созданной первой версией сайта
  let changed = false;
  for (const user of db.users || []) {
    for (const [key, value] of [
      ['email', null],
      ['emailVerified', false],
      ['lastLoginAt', null],
      ['lastSeenAt', null]
    ]) {
      if (user[key] === undefined) {
        user[key] = value;
        changed = true;
      }
    }
  }
  for (const sub of db.submissions || []) {
    if (sub.grade === undefined) {
      sub.grade = null;
      changed = true;
    }
  }
  if (!Array.isArray(db.emailCodes)) {
    db.emailCodes = [];
    changed = true;
  }
  if (!Array.isArray(db.lessonViews)) {
    db.lessonViews = [];
    changed = true;
  }
  if (db.version !== 2) {
    db.version = 2;
    changed = true;
  }
  if (changed) saveDB();
}

function saveDB() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

// ---------- аутентификация ----------

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function getUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const session = db.sessions.find((s) => s.token === token && s.expires > Date.now());
  if (!session) return null;
  return db.users.find((u) => u.id === session.userId) || null;
}

function publicUser(user) {
  return user
    ? {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        email: user.email || null,
        emailVerified: Boolean(user.emailVerified),
        lastLoginAt: user.lastLoginAt || null,
        lastSeenAt: user.lastSeenAt || null
      }
    : null;
}

function sessionCookie(token, maxAgeSec) {
  const secure = process.env.SECURE_COOKIES === '1' ? '; Secure' : '';
  return `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

const loginAttempts = new Map();
const actionLimits = new Map();

function underLimit(key, max, windowMs) {
  const now = Date.now();
  const list = (actionLimits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    actionLimits.set(key, list);
    return false;
  }
  list.push(now);
  actionLimits.set(key, list);
  return true;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function issueEmailCode(user, email, purpose) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const record = {
    id: crypto.randomBytes(8).toString('hex'),
    userId: user.id,
    email,
    purpose,
    hash: hashPassword(code),
    expires: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    createdAt: new Date().toISOString()
  };
  db.emailCodes = (db.emailCodes || []).filter((r) => !(r.userId === user.id && r.purpose === purpose));
  db.emailCodes.push(record);
  saveDB();
  return code;
}

function checkEmailCode(record, code) {
  if (!record) return { ok: false, error: 'Код не найден. Запроси новый.' };
  if (record.expires < Date.now()) return { ok: false, error: 'Код истёк. Запроси новый.' };
  if (record.attempts >= 5) return { ok: false, error: 'Слишком много попыток. Запроси новый код.' };
  if (!verifyPassword(code, record.hash)) {
    record.attempts += 1;
    saveDB();
    return { ok: false, error: 'Неверный код' };
  }
  return { ok: true };
}

function touchUser(user) {
  const now = Date.now();
  const last = user.lastSeenAt ? new Date(user.lastSeenAt).getTime() : 0;
  if (now - last > 60 * 1000) {
    user.lastSeenAt = new Date(now).toISOString();
    saveDB();
  }
}

// ---------- HTTP ----------

function sendJSON(res, status, payload, headers) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...(headers || {})
  });
  res.end(body);
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_JSON) {
        reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function requireUser(req) {
  const user = getUser(req);
  if (!user) {
    const err = new Error('Нужно войти');
    err.status = 401;
    throw err;
  }
  touchUser(user);
  return user;
}

function requireTeacher(req) {
  const user = requireUser(req);
  if (user.role !== 'teacher') {
    const err = new Error('Доступно только учителю');
    err.status = 403;
    throw err;
  }
  return user;
}

function tasksOfStudent(studentId) {
  const out = [];
  for (const lesson of LESSONS) {
    for (const type of ['classwork', 'homework']) {
      const t = (db.lessons[lesson.n] && db.lessons[lesson.n][type]) || { text: '', due: null };
      const sub = db.submissions.find((s) => s.lesson === lesson.n && s.type === type && s.userId === studentId) || null;
      out.push({ lesson: lesson.n, type, due: t.due, submission: sub });
    }
  }
  return out;
}

function computeStats() {
  const student = db.users.find((u) => u.role === 'student');
  const tasks = student ? tasksOfStudent(student.id) : [];
  const now = Date.now();
  const stats = { total: tasks.length, accepted: 0, submitted: 0, returned: 0, overdue: 0, dueSoon: 0, pendingReview: 0, percent: 0 };
  for (const t of tasks) {
    const sub = t.submission;
    if (sub && sub.status === 'accepted') stats.accepted += 1;
    else if (sub && sub.status === 'submitted') stats.submitted += 1;
    else if (sub && sub.status === 'returned') stats.returned += 1;
    if (!sub || sub.status !== 'accepted') {
      if (t.due && new Date(t.due).getTime() < now) stats.overdue += 1;
    }
    if (sub && sub.status === 'submitted') stats.pendingReview += 1;
    if (t.due) {
      const dt = new Date(t.due).getTime() - now;
      if (!sub && dt > 0 && dt < 3 * 86400000) stats.dueSoon += 1;
    }
  }
  if (stats.total) stats.percent = Math.round((stats.accepted / stats.total) * 100);
  return stats;
}

function lessonPayload(lesson, user) {
  const tasks = {};
  const student = db.users.find((u) => u.role === 'student');
  for (const type of ['classwork', 'homework']) {
    const saved = (db.lessons[lesson.n] && db.lessons[lesson.n][type]) || { text: '', due: null };
    const task = { text: saved.text || '', due: saved.due || null, submission: null };
    if (user.role === 'student') {
      task.submission =
        db.submissions.find((s) => s.lesson === lesson.n && s.type === type && s.userId === user.id) || null;
    } else {
      task.submission = student
        ? db.submissions.find((s) => s.lesson === lesson.n && s.type === type && s.userId === student.id) || null
        : null;
      task.submissions = db.submissions
        .filter((s) => s.lesson === lesson.n && s.type === type)
        .map((s) => enrichSubmission(s))
        .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
    }
    tasks[type] = task;
  }
  return { ...lesson, tasks };
}

function enrichSubmission(sub) {
  const user = db.users.find((u) => u.id === sub.userId);
  const lesson = LESSONS.find((l) => l.n === sub.lesson);
  return {
    ...sub,
    studentName: user ? user.displayName : 'Ученик',
    lessonTitle: lesson ? lesson.title : `Урок ${sub.lesson}`
  };
}

async function handleAPI(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/me' && method === 'GET') {
    const user = getUser(req);
    return sendJSON(res, 200, { user: publicUser(user), stats: user ? computeStats() : null });
  }

  if (p === '/api/auth/code/request' && method === 'POST') {
    const ip = req.socket.remoteAddress || 'local';
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) return sendJSON(res, 400, { error: 'Укажи корректный адрес почты' });
    const user = db.users.find((u) => u.email === email && u.emailVerified);
    if (!user) return sendJSON(res, 404, { error: 'Этот адрес не привязан ни к одному аккаунту' });
    if (!underLimit(`otp-email:${email}`, 3, 10 * 60 * 1000) || !underLimit(`otp-ip:${ip}`, 10, 10 * 60 * 1000)) {
      return sendJSON(res, 429, { error: 'Слишком много запросов кода. Подожди десять минут.' });
    }
    const code = issueEmailCode(user, email, 'login');
    const result = await mailer.sendCode({ to: email, code, name: user.displayName, purpose: 'login' });
    if (result.reason === 'send-failed') {
      return sendJSON(res, 502, { error: 'Не удалось отправить письмо. Проверь настройки почты на сервере.' });
    }
    return sendJSON(res, 200, {
      sent: result.sent,
      dev: result.reason === 'not-configured',
      message: result.sent
        ? `Код отправлен на ${email}`
        : 'Почта ещё не настроена: код записан в data/outbox.log на сервере'
    });
  }

  if (p === '/api/auth/code/verify' && method === 'POST') {
    const ip = req.socket.remoteAddress || 'local';
    if (!underLimit(`otp-verify:${ip}`, 20, 10 * 60 * 1000)) {
      return sendJSON(res, 429, { error: 'Слишком много попыток. Подожди десять минут.' });
    }
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    const code = String(body.code || '').trim();
    if (!/^\d{6}$/.test(code)) return sendJSON(res, 400, { error: 'Код состоит из шести цифр' });
    const user = db.users.find((u) => u.email === email && u.emailVerified);
    if (!user) return sendJSON(res, 404, { error: 'Этот адрес не привязан ни к одному аккаунту' });
    const record = db.emailCodes.find((r) => r.userId === user.id && r.email === email && r.purpose === 'login');
    const check = checkEmailCode(record, code);
    if (!check.ok) return sendJSON(res, 400, { error: check.error });
    db.emailCodes = db.emailCodes.filter((r) => r.id !== record.id);
    const token = crypto.randomBytes(32).toString('hex');
    db.sessions = db.sessions.filter((s) => s.expires > Date.now());
    db.sessions.push({ token, userId: user.id, created: Date.now(), expires: Date.now() + SESSION_DAYS * 86400000 });
    user.lastLoginAt = new Date().toISOString();
    user.lastSeenAt = user.lastLoginAt;
    saveDB();
    return sendJSON(res, 200, { user: publicUser(user), stats: computeStats() }, {
      'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400)
    });
  }

  if (p === '/api/login' && method === 'POST') {
    const ip = req.socket.remoteAddress || 'local';
    const attempt = loginAttempts.get(ip) || { count: 0, reset: 0 };
    if (attempt.reset > Date.now() && attempt.count >= 10) {
      return sendJSON(res, 429, { error: 'Слишком много попыток. Подожди десять минут.' });
    }
    const body = await readJSON(req);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = db.users.find((u) => u.username.toLowerCase() === username);
    if (!user || !verifyPassword(password, user.passHash)) {
      attempt.count += 1;
      attempt.reset = Date.now() + 10 * 60 * 1000;
      loginAttempts.set(ip, attempt);
      return sendJSON(res, 401, { error: 'Неверный логин или пароль' });
    }
    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    db.sessions = db.sessions.filter((s) => s.expires > Date.now());
    db.sessions.push({ token, userId: user.id, created: Date.now(), expires: Date.now() + SESSION_DAYS * 86400000 });
    user.lastLoginAt = new Date().toISOString();
    user.lastSeenAt = user.lastLoginAt;
    saveDB();
    return sendJSON(res, 200, { user: publicUser(user), stats: computeStats() }, {
      'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400)
    });
  }

  if (p === '/api/logout' && method === 'POST') {
    const token = parseCookies(req).sid;
    if (token) {
      db.sessions = db.sessions.filter((s) => s.token !== token);
      saveDB();
    }
    return sendJSON(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (p === '/api/profile' && method === 'PATCH') {
    const user = requireUser(req);
    const body = await readJSON(req);
    if (body.displayName !== undefined) {
      const name = String(body.displayName).trim();
      if (name.length < 1 || name.length > 40) return sendJSON(res, 400, { error: 'Имя должно быть от 1 до 40 символов' });
      user.displayName = name;
    }
    if (body.newPassword) {
      const current = String(body.currentPassword || '');
      if (!verifyPassword(current, user.passHash)) {
        return sendJSON(res, 400, { error: 'Текущий пароль неверный' });
      }
      const next = String(body.newPassword);
      if (next.length < 6) return sendJSON(res, 400, { error: 'Новый пароль короче шести символов' });
      user.passHash = hashPassword(next);
      const token = parseCookies(req).sid;
      db.sessions = db.sessions.filter((s) => s.userId !== user.id || s.token === token);
    }
    saveDB();
    return sendJSON(res, 200, { user: publicUser(user) });
  }

  if (p === '/api/profile/email/request' && method === 'POST') {
    const user = requireUser(req);
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) return sendJSON(res, 400, { error: 'Укажи корректный адрес почты' });
    if (user.email === email && user.emailVerified) return sendJSON(res, 400, { error: 'Этот адрес уже привязан' });
    const taken = db.users.find((u) => u.id !== user.id && u.email === email && u.emailVerified);
    if (taken) return sendJSON(res, 409, { error: 'Этот адрес уже привязан к другому аккаунту' });
    if (!underLimit(`bind:${user.id}`, 5, 10 * 60 * 1000)) {
      return sendJSON(res, 429, { error: 'Слишком много запросов. Подожди десять минут.' });
    }
    const code = issueEmailCode(user, email, 'bind');
    const result = await mailer.sendCode({ to: email, code, name: user.displayName, purpose: 'bind' });
    if (result.reason === 'send-failed') {
      return sendJSON(res, 502, { error: 'Не удалось отправить письмо. Проверь настройки почты на сервере.' });
    }
    return sendJSON(res, 200, {
      sent: result.sent,
      dev: result.reason === 'not-configured',
      message: result.sent
        ? `Код подтверждения отправлен на ${email}`
        : 'Почта ещё не настроена: код записан в data/outbox.log на сервере'
    });
  }

  if (p === '/api/profile/email/confirm' && method === 'POST') {
    const user = requireUser(req);
    const body = await readJSON(req);
    const code = String(body.code || '').trim();
    if (!/^\d{6}$/.test(code)) return sendJSON(res, 400, { error: 'Код состоит из шести цифр' });
    const record = db.emailCodes.find((r) => r.userId === user.id && r.purpose === 'bind');
    const check = checkEmailCode(record, code);
    if (!check.ok) return sendJSON(res, 400, { error: check.error });
    const taken = db.users.find((u) => u.id !== user.id && u.email === record.email && u.emailVerified);
    if (taken) return sendJSON(res, 409, { error: 'Этот адрес уже привязан к другому аккаунту' });
    user.email = record.email;
    user.emailVerified = true;
    db.emailCodes = db.emailCodes.filter((r) => r.id !== record.id);
    saveDB();
    return sendJSON(res, 200, { user: publicUser(user), message: 'Почта привязана' });
  }

  if (p === '/api/ping' && method === 'POST') {
    const user = requireUser(req);
    return sendJSON(res, 200, { ok: true, lastSeenAt: user.lastSeenAt });
  }

  if (p === '/api/catalog' && method === 'GET') {
    const user = requireUser(req);
    const student = db.users.find((u) => u.role === 'student');
    const progressUser = user.role === 'teacher' ? student : user;
    const lessons = LESSONS.map((lesson) => {
      const tasks = {};
      for (const type of ['classwork', 'homework']) {
        const saved = (db.lessons[lesson.n] && db.lessons[lesson.n][type]) || { text: '', due: null };
        tasks[type] = {
          due: saved.due || null,
          submission: progressUser
            ? db.submissions.find(
                (s) => s.lesson === lesson.n && s.type === type && s.userId === progressUser.id
              ) || null
            : null
        };
        if (user.role === 'teacher') {
          tasks[type].submittedCount = db.submissions.filter(
            (s) => s.lesson === lesson.n && s.type === type && s.status === 'submitted'
          ).length;
        }
      }
      return { n: lesson.n, title: lesson.title, summary: lesson.summary, tasks };
    });
    return sendJSON(res, 200, { lessons, stats: computeStats() });
  }

  const lessonMatch = p.match(/^\/api\/lessons\/(\d+)$/);
  if (lessonMatch && method === 'GET') {
    const user = requireUser(req);
    const lesson = LESSONS.find((l) => l.n === Number(lessonMatch[1]));
    if (!lesson) return sendJSON(res, 404, { error: 'Урок не найден' });
    return sendJSON(res, 200, { lesson: lessonPayload(lesson, user) });
  }

  const viewedMatch = p.match(/^\/api\/lessons\/(\d+)\/viewed$/);
  if (viewedMatch && method === 'POST') {
    const user = requireUser(req);
    if (user.role !== 'student') return sendJSON(res, 200, { ok: true });
    const n = Number(viewedMatch[1]);
    if (!LESSONS.some((l) => l.n === n)) return sendJSON(res, 404, { error: 'Урок не найден' });
    const now = new Date().toISOString();
    let view = db.lessonViews.find((v) => v.userId === user.id && v.lesson === n);
    if (!view) {
      view = { userId: user.id, lesson: n, firstViewedAt: now, lastViewedAt: now, views: 1, videoPlays: 0, videoSeconds: 0, videoDuration: 0 };
      db.lessonViews.push(view);
    } else {
      if (Date.now() - new Date(view.lastViewedAt).getTime() > 5 * 60 * 1000) view.views += 1;
      view.lastViewedAt = now;
    }
    saveDB();
    return sendJSON(res, 200, { ok: true, views: view.views });
  }

  const videoMatch = p.match(/^\/api\/lessons\/(\d+)\/video$/);
  if (videoMatch && method === 'POST') {
    const user = requireUser(req);
    if (user.role !== 'student') return sendJSON(res, 200, { ok: true });
    const n = Number(videoMatch[1]);
    const body = await readJSON(req);
    const now = new Date().toISOString();
    let view = db.lessonViews.find((v) => v.userId === user.id && v.lesson === n);
    if (!view) {
      view = { userId: user.id, lesson: n, firstViewedAt: now, lastViewedAt: now, views: 1, videoPlays: 0, videoSeconds: 0, videoDuration: 0 };
      db.lessonViews.push(view);
    }
    if (body.event === 'play') view.videoPlays = (view.videoPlays || 0) + 1;
    const duration = Number(body.duration);
    const position = Number(body.time);
    if (Number.isFinite(duration) && duration > 0) view.videoDuration = Math.max(view.videoDuration || 0, duration);
    if (Number.isFinite(position) && position >= 0) view.videoSeconds = Math.max(view.videoSeconds || 0, position);
    view.lastViewedAt = now;
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  const taskMatch = p.match(/^\/api\/lessons\/(\d+)\/tasks$/);
  if (taskMatch && method === 'PATCH') {
    requireTeacher(req);
    const n = Number(taskMatch[1]);
    if (!db.lessons[n]) return sendJSON(res, 404, { error: 'Урок не найден' });
    const body = await readJSON(req);
    for (const type of ['classwork', 'homework']) {
      if (!body[type]) continue;
      const cur = db.lessons[n][type] || { text: '', due: null };
      if (body[type].text !== undefined) {
        if (String(body[type].text).length > 4000) return sendJSON(res, 400, { error: 'Текст задания слишком длинный' });
        cur.text = String(body[type].text);
      }
      if (body[type].due !== undefined) {
        if (body[type].due === '' || body[type].due === null) {
          cur.due = null;
        } else {
          const d = new Date(body[type].due);
          if (Number.isNaN(d.getTime())) return sendJSON(res, 400, { error: 'Некорректная дата' });
          cur.due = String(body[type].due).slice(0, 16);
        }
      }
      db.lessons[n][type] = cur;
    }
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  const submitMatch = p.match(/^\/api\/lessons\/(\d+)\/submit$/);
  if (submitMatch && method === 'POST') {
    const user = requireUser(req);
    if (user.role !== 'student') return sendJSON(res, 403, { error: 'Сдавать работу может только ученик' });
    const n = Number(submitMatch[1]);
    if (!db.lessons[n]) return sendJSON(res, 404, { error: 'Урок не найден' });
    const body = await readJSON(req);
    const type = body.type;
    if (type !== 'classwork' && type !== 'homework') return sendJSON(res, 400, { error: 'Неизвестный тип задания' });
    const note = String(body.note || '').trim();
    const link = String(body.link || '').trim();
    if (note.length > 2000) return sendJSON(res, 400, { error: 'Комментарий слишком длинный' });
    if (link && !/^https?:\/\//i.test(link)) return sendJSON(res, 400, { error: 'Ссылка должна начинаться с http:// или https://' });
    let sub = db.submissions.find((s) => s.lesson === n && s.type === type && s.userId === user.id);
    if (!sub) {
      sub = {
        id: crypto.randomBytes(8).toString('hex'),
        lesson: n,
        type,
        userId: user.id,
        status: 'submitted',
        note,
        link,
        submittedAt: new Date().toISOString(),
        reviewedAt: null,
        comment: '',
        grade: null
      };
      db.submissions.push(sub);
    } else {
      sub.status = 'submitted';
      sub.note = note;
      sub.link = link;
      sub.submittedAt = new Date().toISOString();
      sub.reviewedAt = null;
      sub.comment = '';
      sub.grade = null;
    }
    saveDB();
    return sendJSON(res, 200, { submission: sub });
  }

  if (p === '/api/submissions' && method === 'GET') {
    const user = requireUser(req);
    let list = db.submissions.slice();
    if (user.role !== 'teacher') list = list.filter((s) => s.userId === user.id);
    list = list
      .map(enrichSubmission)
      .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
    return sendJSON(res, 200, { submissions: list });
  }

  const reviewMatch = p.match(/^\/api\/submissions\/([a-f0-9]+)$/);
  if (reviewMatch && method === 'PATCH') {
    requireTeacher(req);
    const sub = db.submissions.find((s) => s.id === reviewMatch[1]);
    if (!sub) return sendJSON(res, 404, { error: 'Работа не найдена' });
    const body = await readJSON(req);
    const status = body.status;
    if (status !== 'accepted' && status !== 'returned') return sendJSON(res, 400, { error: 'Неизвестный статус' });
    sub.status = status;
    sub.comment = String(body.comment || '').slice(0, 2000);
    if (body.grade !== undefined) {
      const grade = body.grade === '' || body.grade === null ? null : Number(body.grade);
      if (grade !== null && ![1, 2, 3, 4, 5].includes(grade)) return sendJSON(res, 400, { error: 'Оценка должна быть от 1 до 5' });
      sub.grade = grade;
    }
    sub.reviewedAt = new Date().toISOString();
    saveDB();
    return sendJSON(res, 200, { submission: enrichSubmission(sub) });
  }

  if (p === '/api/messages' && method === 'GET') {
    const user = requireUser(req);
    let list = db.messages.slice();
    if (user.role !== 'teacher') list = list.filter((m) => m.userId === user.id);
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return sendJSON(res, 200, {
      messages: list.map((m) => ({
        ...m,
        authorName: (db.users.find((u) => u.id === m.userId) || {}).displayName || 'Ученик'
      }))
    });
  }

  if (p === '/api/messages' && method === 'POST') {
    const user = requireUser(req);
    const body = await readJSON(req);
    const subject = String(body.subject || '').trim();
    const text = String(body.body || '').trim();
    if (subject.length < 2 || subject.length > 120) return sendJSON(res, 400, { error: 'Тема должна быть от 2 до 120 символов' });
    if (text.length < 2 || text.length > 2000) return sendJSON(res, 400, { error: 'Сообщение должно быть от 2 до 2000 символов' });
    const msg = {
      id: crypto.randomBytes(8).toString('hex'),
      userId: user.id,
      subject,
      body: text,
      createdAt: new Date().toISOString(),
      replies: []
    };
    db.messages.push(msg);
    saveDB();
    return sendJSON(res, 200, { message: msg });
  }

  const replyMatch = p.match(/^\/api\/messages\/([a-f0-9]+)\/replies$/);
  if (replyMatch && method === 'POST') {
    const user = requireUser(req);
    const msg = db.messages.find((m) => m.id === replyMatch[1]);
    if (!msg) return sendJSON(res, 404, { error: 'Сообщение не найдено' });
    if (user.role !== 'teacher' && msg.userId !== user.id) return sendJSON(res, 403, { error: 'Нет доступа' });
    const body = await readJSON(req);
    const text = String(body.body || '').trim();
    if (text.length < 1 || text.length > 2000) return sendJSON(res, 400, { error: 'Ответ должен быть от 1 до 2000 символов' });
    msg.replies.push({
      id: crypto.randomBytes(6).toString('hex'),
      userId: user.id,
      role: user.role,
      authorName: user.displayName,
      body: text,
      createdAt: new Date().toISOString()
    });
    saveDB();
    return sendJSON(res, 200, { message: msg });
  }

  if (p === '/api/guides' && method === 'GET') {
    requireUser(req);
    const media = (n, kind) => {
      const lesson = LESSONS.find((l) => l.n === n);
      if (!lesson) return null;
      return kind === 'photo' ? lesson.photo : lesson.scheme;
    };
    const guides = GUIDES.map((guide) => ({
      ...guide,
      images: guide.images.map((img) => ({ ...img, url: media(img.lesson, img.kind) })),
      lessonTitle: (LESSONS.find((l) => l.n === guide.lesson) || {}).title || null
    }));
    const videos = VIDEO_GROUPS.map((group) => ({
      ...group,
      videos: group.videos.map((video) => ({
        ...video,
        lessonTitle: (LESSONS.find((l) => l.n === video.lesson) || {}).title || null
      }))
    }));
    return sendJSON(res, 200, { guides, videos, mailConfigured: mailer.isConfigured() });
  }

  if (p === '/api/teacher/overview' && method === 'GET') {
    requireTeacher(req);
    const student = db.users.find((u) => u.role === 'student');
    const views = (db.lessonViews || [])
      .filter((v) => student && v.userId === student.id)
      .map((v) => {
        const lesson = LESSONS.find((l) => l.n === v.lesson);
        return {
          ...v,
          lessonTitle: lesson ? lesson.title : `Урок ${v.lesson}`,
          watchedPercent: v.videoDuration ? Math.min(100, Math.round((v.videoSeconds / v.videoDuration) * 100)) : 0
        };
      })
      .sort((a, b) => String(b.lastViewedAt).localeCompare(String(a.lastViewedAt)));
    const submissions = db.submissions
      .map(enrichSubmission)
      .sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
    const graded = submissions.filter((s) => typeof s.grade === 'number');
    const average = graded.length
      ? Math.round((graded.reduce((sum, s) => sum + s.grade, 0) / graded.length) * 10) / 10
      : null;
    return sendJSON(res, 200, {
      student: publicUser(student),
      stats: computeStats(),
      views,
      viewedLessons: new Set(views.map((v) => v.lesson)).size,
      totalLessons: LESSONS.length,
      submissions,
      gradeAverage: average,
      gradedCount: graded.length
    });
  }

  if (p === '/api/teacher/deadlines' && method === 'POST') {
    requireTeacher(req);
    const body = await readJSON(req);
    const items = Array.isArray(body.items) ? body.items : [];
    let changed = 0;
    for (const item of items) {
      const n = Number(item.lesson);
      const type = item.type;
      if (!db.lessons[n] || (type !== 'classwork' && type !== 'homework')) continue;
      const due = item.due ? String(item.due).slice(0, 16) : null;
      if (due && Number.isNaN(new Date(due).getTime())) continue;
      db.lessons[n][type].due = due;
      changed += 1;
    }
    saveDB();
    return sendJSON(res, 200, { ok: true, changed });
  }

  if (p === '/api/downloads' && method === 'GET') {
    requireUser(req);
    return sendJSON(res, 200, { groups: DOWNLOADS });
  }

  return sendJSON(res, 404, { error: 'Не найдено' });
}

function serveFile(req, res, absPath, opts) {
  const st = statSafe(absPath);
  if (!st) {
    if (opts.download) return sendText(res, 404, 'Файл не найден');
    return sendText(res, 404, 'Не найдено');
  }
  const ext = path.extname(absPath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': opts.download ? 'private, max-age=300' : 'private, max-age=3600'
  };
  if (opts.download) {
    const name = path.basename(absPath);
    headers['Content-Disposition'] =
      `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      let start = m[1] === '' ? null : Number(m[1]);
      let end = m[2] === '' ? null : Number(m[2]);
      if (start === null && end !== null) {
        start = Math.max(0, st.size - end);
        end = st.size - 1;
      } else if (start !== null && end === null) {
        end = st.size - 1;
      }
      if (start === null) start = 0;
      if (end === null || end >= st.size) end = st.size - 1;
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(absPath, { start, end }).pipe(res);
    }
  }

  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(absPath).pipe(res);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function resolveUnder(root, rel) {
  const abs = path.resolve(root, rel);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!abs.startsWith(prefix)) return null;
  return abs;
}

function serveMedia(req, res, url, download) {
  const user = getUser(req);
  if (!user) return sendText(res, 401, 'Нужно войти');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname.replace(download ? /^\/dl\// : /^\/media\//, ''));
  } catch {
    return sendText(res, 400, 'Некорректный путь');
  }
  const abs = resolveUnder(COURSE_DIR, rel);
  if (!abs) return sendText(res, 403, 'Запрещено');
  serveFile(req, res, abs, { download });
}

function serveStatic(req, res, url) {
  let rel;
  try {
    rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return sendText(res, 400, 'Некорректный путь');
  }
  if (!rel) rel = 'index.html';
  const abs = resolveUnder(PUBLIC_DIR, rel);
  if (!abs) return sendText(res, 403, 'Запрещено');
  const st = statSafe(abs);
  if (!st) return sendText(res, 404, 'Не найдено');
  const ext = path.extname(abs).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': ext === '.html' ? 'no-store' : ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache'
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(abs).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST' && req.method !== 'PATCH') {
      return sendText(res, 405, 'Метод не поддерживается');
    }

    if (p.startsWith('/api/')) return await handleAPI(req, res, url);
    if (p.startsWith('/media/')) return serveMedia(req, res, url, false);
    if (p.startsWith('/dl/')) return serveMedia(req, res, url, true);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
    return sendText(res, 404, 'Не найдено');
  } catch (err) {
    if (err && err.status) return sendJSON(res, err.status, { error: err.message });
    console.error(err);
    if (!res.headersSent) sendJSON(res, 500, { error: 'Внутренняя ошибка сервера' });
    else res.destroy();
  }
});

loadDB();

server.listen(PORT, HOST, () => {
  console.log(`Ардуино-класс запущен: http://localhost:${PORT}`);
  console.log(`Материалы курса: ${COURSE_DIR}`);
  console.log(`Найдено уроков: ${LESSONS.length}`);
  if (!LESSONS.length) console.warn('ВНИМАНИЕ: уроки не найдены. Проверь путь COURSE_DIR.');
});
