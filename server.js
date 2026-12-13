const express = require('express');
const path = require('path');
const fs = require('fs');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Railway Volume path (/app/auth_info) ya local folder
const AUTH_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'auth_info');
if (!fs.existsSync(AUTH_DIR)) {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
}

let sock = null;
let connectionStatus = 'disconnected'; // disconnected | qr | connected
let currentQR = null;
let connectedUser = null;

async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['WA Checker', 'Chrome', '120.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      connectionStatus = 'qr';
      currentQR = await QRCode.toDataURL(qr);
    }

    if (connection === 'open') {
      connectionStatus = 'connected';
      currentQR = null;
      connectedUser = sock.user?.id?.split(':')[0] || 'Connected';
      console.log('WhatsApp Connected:', connectedUser);
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      connectionStatus = 'disconnected';
      currentQR = null;
      connectedUser = null;

      if (shouldReconnect) {
        setTimeout(connectWhatsApp, 3000);
      } else {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        fs.mkdirSync(AUTH_DIR, { recursive: true });
        setTimeout(connectWhatsApp, 2000);
      }
    }
  });
}

connectWhatsApp();

// Status & QR API
app.get('/api/status', (req, res) => {
  res.json({
    status: connectionStatus,
    qr: currentQR,
    user: connectedUser
  });
});

// Logout / Reset Session API
app.post('/api/logout', async (req, res) => {
  try {
    if (sock) await sock.logout();
  } catch (e) {}
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  connectionStatus = 'disconnected';
  currentQR = null;
  connectedUser = null;
  connectWhatsApp();
  res.json({ ok: true });
});

// Batch Number Check API (Ek baar me max 100 numbers)
app.post('/api/check-batch', async (req, res) => {
  if (connectionStatus !== 'connected' || !sock) {
    return res.status(400).json({ error: 'WhatsApp connected nahi hai. Pehle QR scan karein.' });
  }

  const { numbers } = req.body;
  if (!Array.isArray(numbers) || numbers.length === 0) {
    return res.json({ registered: [] });
  }

  try {
    const results = await sock.onWhatsApp(...numbers);
    const registered = results
      .filter((item) => item.exists)
      .map((item) => item.jid.split('@')[0]);

    res.json({ registered });
  } catch (err) {
    console.error('Check error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
