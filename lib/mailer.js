'use strict';

const fs = require('fs');
const path = require('path');

let nodemailer = null;
try {
  nodemailer = require('nodemailer');
} catch {
  nodemailer = null;
}

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config', 'mail.json');
const OUTBOX = path.join(ROOT, 'data', 'outbox.log');

function loadConfig() {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    file = {};
  }
  const pick = (key, env) => (process.env[env] !== undefined ? process.env[env] : file[key]);
  const port = Number(pick('port', 'SMTP_PORT') || 465);
  return {
    host: pick('host', 'SMTP_HOST'),
    port,
    secure: String(pick('secure', 'SMTP_SECURE') ?? (port === 465 ? 'true' : 'false')) === 'true',
    user: pick('user', 'SMTP_USER'),
    pass: pick('pass', 'SMTP_PASS'),
    from: pick('from', 'SMTP_FROM') || pick('user', 'SMTP_USER')
  };
}

function isConfigured() {
  const c = loadConfig();
  return Boolean(nodemailer && c.host && c.user && c.pass && c.from);
}

function rememberLocally(to, code, purpose) {
  try {
    fs.mkdirSync(path.dirname(OUTBOX), { recursive: true });
    const line = `${new Date().toISOString()}\t${purpose}\t${to}\t${code}\n`;
    fs.appendFileSync(OUTBOX, line, 'utf8');
    console.log(`[почта не настроена] Код ${purpose} для ${to}: ${code} (сохранён в data/outbox.log)`);
  } catch (err) {
    console.error('Не удалось записать outbox:', err.message);
  }
}

function letter(name, code, purpose) {
  const what = purpose === 'bind' ? 'подтверждение почты' : 'вход в Ардуино-класс';
  const subject = purpose === 'bind' ? 'Подтверждение почты — Ардуино-класс' : 'Код входа — Ардуино-класс';
  const text = [
    `Привет, ${name || 'ученик'}!`,
    '',
    `Код для ${what}: ${code}`,
    '',
    'Код действует 10 минут. Если ты не запрашивал его, просто проигнорируй письмо.',
    '',
    'Ардуино-класс'
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;color:#16221b">
    <p style="background:#0f3d31;color:#eef1e6;padding:14px 18px;margin:0">Ардуино-класс</p>
    <div style="border:1px solid #c7d1bb;border-top:3px solid #b26a3d;padding:20px">
      <p>Привет, ${name || 'ученик'}!</p>
      <p>Код для ${what}:</p>
      <p style="font-family:monospace;font-size:32px;letter-spacing:8px;margin:14px 0">${code}</p>
      <p style="color:#6d7d70;font-size:13px">Код действует 10 минут. Если ты не запрашивал его, просто проигнорируй письмо.</p>
    </div>
  </div>`;
  return { subject, text, html };
}

async function sendCode({ to, code, name, purpose }) {
  if (!isConfigured()) {
    rememberLocally(to, code, purpose);
    return { sent: false, reason: 'not-configured' };
  }
  const c = loadConfig();
  try {
    const transport = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.secure,
      auth: { user: c.user, pass: c.pass }
    });
    const mail = letter(name, code, purpose);
    await transport.sendMail({ from: c.from, to, ...mail });
    return { sent: true };
  } catch (err) {
    console.error('Ошибка отправки почты:', err.message);
    rememberLocally(to, code, purpose);
    return { sent: false, reason: 'send-failed', message: err.message };
  }
}

module.exports = { isConfigured, sendCode, loadConfig };
