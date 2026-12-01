import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { URL } from 'node:url';
import QRCode from 'qrcode';
import P from 'pino';
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '@whiskeysockets/baileys';

const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = process.env.AUTH_DIR || new URL('./auth/', import.meta.url).pathname;
const KEEPALIVE_URL = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
const KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000;
const logger = P({ level: process.env.LOG_LEVEL || 'warn' });
let sock;
let qrDataUrl = null;
let status = 'starting';
let lastError = null;

function json(res, code, payload) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function page(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  [
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>WhatsApp API — QR Code</title>',
    '<style>body{font-family:system-ui,sans-serif;background:#111827;color:#f9fafb;display:grid;place-items:center;min-height:100vh;margin:0}main{width:min(92vw,420px);text-align:center;background:#1f2937;border-radius:18px;padding:28px;box-shadow:0 12px 40px #0006}h1{font-size:1.35rem;margin:0 0 8px}p{color:#9ca3af}#status{font-weight:700;color:#34d399;margin:18px 0}#qr{width:280px;height:280px;max-width:80vw;background:#fff;border-radius:12px;margin:18px auto;display:grid;place-items:center}#qr img{width:100%;border-radius:12px}</style>',
    '<main><h1>Conectar WhatsApp</h1><p>Abra WhatsApp → Aparelhos conectados → Conectar aparelho.</p><div id="status">Iniciando...</div><div id="qr">Aguardando QR Code</div></main>',
    '<script>async function refresh(){const data=await fetch("/api/status",{cache:"no-store"}).then(r=>r.json());const status=document.querySelector("#status");const qr=document.querySelector("#qr");status.textContent=data.status;if(data.qr){qr.innerHTML="";const image=document.createElement("img");image.alt="QR Code para conectar";image.src=data.qr;qr.appendChild(image);}else{qr.textContent=data.status==="connected"?"WhatsApp conectado":"Aguardando QR Code";}}refresh();setInterval(refresh,1500);</script></html>'
  ].forEach((line) => res.write(line));
  res.end();
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  sock = makeWASocket({ auth: state, printQRInTerminal: false, logger });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
      status = 'escaneie o QR Code';
    }
    if (connection === 'open') {
      qrDataUrl = null;
      status = 'connected';
      lastError = null;
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        status = 'logged_out';
        lastError = 'Sessão encerrada. Remova a pasta auth e conecte novamente.';
        return;
      }
      status = 'reconnecting';
      setTimeout(connect, 2000);
    }
  });
}

async function profilePicture(phone) {
  if (!sock || status !== 'connected') return null;
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (!digits.startsWith('55') && (digits.length === 10 || digits.length === 11)) {
    digits = '55' + digits;
  }
  try {
    const matches = await sock.onWhatsApp(digits);
    const jid = matches?.find((match) => match.exists)?.jid;
    if (!jid) {
      logger.warn({ registered: Boolean(matches?.length) }, 'WhatsApp number lookup returned no matching JID');
      return null;
    }
    return await sock.profilePictureUrl(jid, 'image');
  } catch (error) {
    logger.warn({ error: error.message }, 'Failed to fetch WhatsApp profile picture');
    return null;
  }
}

async function sendProfilePicture(phone, res) {
  const imageUrl = await profilePicture(phone);
  if (!imageUrl) return json(res, 404, { error: 'Profile picture unavailable' });

  try {
    const image = await fetch(imageUrl);
    const contentType = image.headers.get('content-type') || 'image/jpeg';
    if (!image.ok || !contentType.startsWith('image/')) {
      return json(res, 502, { error: 'Could not retrieve profile picture' });
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Disposition': 'inline',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    });
    res.end(Buffer.from(await image.arrayBuffer()));
  } catch {
    json(res, 502, { error: 'Could not retrieve profile picture' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/') return page(res);
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return json(res, 200, { status, qr: qrDataUrl, error: lastError });
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, { ok: true, whatsapp: status });
  }
  if (req.method === 'GET' && url.pathname === '/api/profile-picture') {
    const phone = url.searchParams.get('phone');
    const available = await profilePicture(phone);
    const baseUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
    const imageUrl = available
      ? new URL(`/api/profile-picture/image?phone=${encodeURIComponent(phone || '')}`, baseUrl).toString()
      : null;
    return json(res, 200, { urlImage: imageUrl });
  }
  if (req.method === 'GET' && url.pathname === '/api/profile-picture/image') {
    return sendProfilePicture(url.searchParams.get('phone'), res);
  }
  json(res, 404, { error: 'Not found' });
});

await mkdir(AUTH_DIR, { recursive: true });
server.listen(PORT, '0.0.0.0', () => console.log('WhatsApp API listening on port ' + PORT));

if (KEEPALIVE_URL) {
  setInterval(() => {
    fetch(KEEPALIVE_URL + '/health').catch(() => {});
  }, KEEPALIVE_INTERVAL_MS);
}

connect().catch((error) => {
  status = 'error';
  lastError = error.message;
});
