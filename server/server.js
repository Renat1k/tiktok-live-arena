'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { ConfigStore, EFFECTS, DATA_DIR, UPLOADS_DIR, safeImageUrl } = require('./config');
const { ArenaRuntime } = require('./runtime');
const POPULAR_GIFTS = require('../shared/tiktok-gifts.json');
const RUNTIME_STATE_PATH = path.join(DATA_DIR, 'runtime-state.json');
const { TikFinityClient, DEFAULT_URL } = require('./tikfinity');
const {
  normalizeTikFinity,
  buildDemoEvent,
  parseJoinCommand,
  DEMO_NAMES
} = require('./events');

const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const HOST = process.env.HOST === '::1' ? '::1' : '127.0.0.1';
const START_PORT = Math.max(1, Math.min(65535, Number.parseInt(process.env.PORT || '3000', 10) || 3000));
const LOOPBACK_AUTHORITY = /^(localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const OVERLAY_LEASE_MS = 5000;
const OVERLAY_PROTOCOL = 2;

const store = new ConfigStore();
const tikfinity = new TikFinityClient();
const sseClients = new Set();
const logs = [];

let lastGameState = null;
let legacySnapshot = null;
try {
  if (fs.existsSync(RUNTIME_STATE_PATH)) {
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_STATE_PATH, 'utf8'));
    if (parsed && typeof parsed === 'object' && Date.now() - (parsed.savedAt || 0) < 30 * 60 * 1000) {
      legacySnapshot = parsed;
    }
  }
} catch {}
const runtime = new ArenaRuntime(path.join(DATA_DIR, 'arena-runtime.sqlite'), legacySnapshot);
let overlayLease = null;
let lastLiveEventAt = 0;
let liveStatus = null;
let giftsChanged = true;
let demoSequence = 0;
let lastTikFinityState = 'offline';
let lastTikFinityErrorLogAt = 0;
let messageId = 0;

const stats = {
  viewers: 0,
  likes: 0,
  gifts: 0,
  joins: 0,
  events: 0,
  lastEventAt: 0
};

function activeOverlay() {
  return Boolean(overlayLease && overlayLease.until > Date.now() && overlayLease.ready);
}

function giftSummary() {
  const summary = runtime.summary();
  stats.gifts = summary.received;
  return summary;
}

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
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8'
};

function localServerUrl(port) {
  return `http://${HOST === '::1' ? '[::1]' : 'localhost'}${port === 80 ? '' : `:${port}`}`;
}

function publicState() {
  const { port } = server.address();
  const serverUrl = localServerUrl(port);
  return {
    overlayProtocol: OVERLAY_PROTOCOL,
    config: store.snapshot(),
    effects: EFFECTS,
    gifts: giftSummary(),
    stats: { ...stats },
    gameState: lastGameState,
    overlayActive: activeOverlay(),
    liveInput: { lastEventAt: lastLiveEventAt, live: liveStatus },
    logs: logs.slice(-80),
    server: {
      panelUrl: `${serverUrl}/panel`,
      overlayUrl: `${serverUrl}/overlay`,
      port,
      startedAt: process.uptime()
    },
    tikfinity: tikfinity.snapshot()
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      if (size > limit) return;
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > limit) return;
      if (!chunks.length) return resolve({});
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        const body = JSON.parse(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          reject(Object.assign(new Error('A JSON object is required'), { status: 400 }));
          return;
        }
        resolve(body);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function pushLog(level, message) {
  const entry = { level, message, at: Date.now() };
  logs.push(entry);
  if (logs.length > 120) logs.shift();
  broadcast({ type: 'log', ...entry });
}

function broadcast(message) {
  const payload = `data: ${JSON.stringify({ ...message, id: ++messageId })}\n\n`;
  for (const res of sseClients) {
    try {
      if (res.writableLength > 256 * 1024) res.destroy();
      else res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function broadcastConfig() {
  broadcast({ type: 'config', config: store.snapshot() });
}

function broadcastStatus() {
  const status = tikfinity.snapshot();
  broadcast({ type: 'status', tikfinity: status });
  if (status.state !== lastTikFinityState) {
    lastTikFinityState = status.state;
    if (status.state === 'connected') {
      pushLog('ok', 'Connected to TikFinity. Waiting for LIVE events.');
      lastTikFinityErrorLogAt = 0;
    } else if (status.state === 'error' && Date.now() - lastTikFinityErrorLogAt > 30000) {
      pushLog('error', status.lastError || 'TikFinity connection error.');
      lastTikFinityErrorLogAt = Date.now();
    }
  }
}

function attachGiftConfig(event, giftConfig) {
  const effect = giftConfig?.effect ?? null;
  Object.assign(event.gift, {
    configId: giftConfig?.id ?? null,
    enabled: giftConfig?.enabled === true && effect !== null,
    effect,
    effectLabel: effect ?? '',
    description: EFFECTS.find((item) => item.id === effect)?.description ?? '',
    image: giftConfig?.image || event.gift.image,
    name: event.gift.name || giftConfig?.name || 'Gift'
  });
}

function handleNormalized(event, demoGift = null) {
  if (!event || typeof event !== 'object') return;
  const live = event.source === 'tikfinity';
  if (live) {
    if (event.type === 'liveStatus') liveStatus = event.live;
    else lastLiveEventAt = Date.now();
  }
  let delivery;
  if (event.type === 'gift') {
    if (!event.final) return;
    const group = event.groupId && (event.streakable || !event.messageId);
    const identifier = group ? event.groupId : event.messageId;
    const key = live && identifier ? JSON.stringify([
      group ? 'group' : 'message', identifier, event.user.id,
      event.gift.tiktokId || event.gift.name.toLowerCase()
    ]) : null;
    if (runtime.rejectDuplicate(key)) { giftsChanged = true; return; }

    const before = store.config.revision;
    let giftConfig = demoGift;
    if (live) {
      giftConfig = store.findGiftForEvent(event.gift);
      try {
        giftConfig = store.ensureGiftFromEvent(event.gift) || giftConfig;
      } catch {
        pushLog('warn', 'Gift catalog update failed; keeping the current effect mapping.');
      }
    }
    attachGiftConfig(event, giftConfig);
    const units = event.gift.enabled ? event.count * (EFFECTS.find(({ id }) => id === event.gift.effect)?.perGift || 1) : 0;
    delivery = runtime.receive(event, key, units, giftConfig?.effect ? 'Gift disabled' : 'No effect configured', store.config.settings.giftAlerts);
    giftsChanged = true;
    if (store.config.revision !== before) broadcastConfig();
  }

  stats.events++;
  stats.lastEventAt = Date.now();

  if (event.type === 'viewers') {
    stats.viewers = event.count;
  } else if (event.type === 'like') {
    stats.likes += event.count;
  } else if (event.type === 'chat') {
    event.join = parseJoinCommand(event.text, store.config.settings.joinCommand);
    if (event.join) stats.joins++;
  } else if (event.type === 'liveStatus') {
    broadcast({ type: 'liveStatus', live: event.live, at: event.ts });
  } else if (event.type === 'gift' && event.final) {
    stats.gifts += event.count;
  } else if (event.type === 'member') {
    if (event.viewerCount) stats.viewers = event.viewerCount;
  }

  broadcast({ type: 'tiktok', event, delivery, at: Date.now() });
  return delivery;
}

function overlayBatch() {
  const pending = runtime.pending(overlayLease.cursor);
  const commands = runtime.commands();
  const notice = runtime.nextGiftNotice();
  overlayLease.cursor = pending.at(-1)?.id || 0;
  overlayLease.offered = new Map(pending.map(({ id, applied }) => [id, applied]));
  overlayLease.commandIds = commands.map(({ id }) => id);
  overlayLease.noticeId = notice?.id ?? null;
  return { pending, commands, notice };
}

function makeDemoUser(name, index) {
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 24) : '';
  const finalName = cleanName || DEMO_NAMES[Math.abs(index) % DEMO_NAMES.length];
  const key = finalName.toLowerCase().replace(/[^a-zа-я0-9_-]/gi, '') || `guest${index}`;
  return { userId: `demo-${key}`, uniqueId: `demo_${key}`, nickname: finalName, profilePictureUrl: '' };
}

function runDemo(kind, options = {}) {
  const index = Number.isSafeInteger(options.index) ? options.index : demoSequence++;
  const user = makeDemoUser(options.name, index);
  let event = null;
  let gift = null;

  if (kind === 'join') {
    event = buildDemoEvent('join', { user, command: store.config.settings.joinCommand });
  } else if (kind === 'chat') {
    event = buildDemoEvent('chat', { user, text: options.text || '!join' });
  } else if (kind === 'likes' || kind === 'like') {
    event = buildDemoEvent('likes', { user, count: options.count || 25 });
  } else if (kind === 'gift') {
    gift = options.giftId ? store.findGift(options.giftId) : store.config.gifts[0];
    if (options.giftId && !gift) throw Object.assign(new Error('Gift not found'), { status: 404 });
    event = buildDemoEvent('gift', {
      user,
      giftId: gift?.tiktokId ?? '',
      giftName: gift ? gift.name : 'Rose',
      coins: gift ? gift.coins : 1,
      image: gift ? gift.image : '',
      count: options.count || 1
    });
  } else if (kind === 'viewers') {
    event = buildDemoEvent('viewers', { count: options.count || stats.viewers + 7 });
  } else if (kind === 'follow') {
    event = buildDemoEvent('follow', { user });
  }

  if (!event) throw Object.assign(new Error('Unknown demo event type'), { status: 400 });
  const delivery = handleNormalized(event, gift);
  return { event, delivery };
}

function sanitizeUpload(dataUrl) {
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([a-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!match) throw Object.assign(new Error('Choose a PNG, JPG, WEBP, or GIF image'), { status: 400 });
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length < 64) throw Object.assign(new Error('Image file too small'), { status: 400 });
  if (buffer.length > 900 * 1024) throw Object.assign(new Error('Image must be 900 KB or smaller'), { status: 413 });
  const signature = buffer.subarray(0, 12);
  const isPng = signature[0] === 0x89 && signature[1] === 0x50;
  const isJpg = signature[0] === 0xff && signature[1] === 0xd8;
  const isGif = signature.toString('ascii', 0, 3) === 'GIF';
  const isWebp = signature.toString('ascii', 0, 4) === 'RIFF' && signature.toString('ascii', 8, 12) === 'WEBP';
  if (!isPng && !isJpg && !isGif && !isWebp) {
    throw Object.assign(new Error('File is not a supported image'), { status: 400 });
  }
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOADS_DIR, name), buffer);
  return `/uploads/${name}`;
}

function serveStatic(req, res, pathname) {
  let relative;
  if (pathname.startsWith('/uploads/')) {
    relative = pathname.slice('/uploads/'.length);
    if (!safeImageUrl(pathname) || relative.endsWith('.')) return sendText(res, 404, 'Not found');
    const filePath = path.join(UPLOADS_DIR, relative);
    return serveFile(res, filePath);
  }

  const aliases = {
    '/': '/panel.html',
    '/panel': '/panel.html',
    '/overlay': '/overlay.html',
    '/setup': '/panel.html'
  };
  relative = aliases[pathname] || pathname;
  if (/[\\:\x00-\x1f]/.test(relative) || relative.split('/').some((part) => /[. ]$/.test(part))) {
    return sendText(res, 403, 'Forbidden');
  }
  const filePath = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    return sendText(res, 403, 'Forbidden');
  }
  return serveFile(res, filePath);
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (error, data) => {
    if (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') return sendText(res, 404, 'Not found');
      return sendText(res, 500, 'Server error');
    }
    const ext = path.extname(filePath).toLowerCase();
    const isFont = ext === '.woff2' || ext === '.woff';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': isFont ? 'public, max-age=86400' : 'no-cache'
    });
    res.end(data);
  });
}

function openBrowser(url) {
  if (process.platform !== 'win32') return;
  try {
    const child = spawn('cmd', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  } catch {}
}

async function handleApi(req, res, pathname) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const types = req.headersDistinct['content-type'];
    if (types?.length !== 1 || types[0].split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    }
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, publicState());
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, uptime: process.uptime(), port: req.socket.localPort });
  }

  if (pathname === '/api/delivery' && req.method === 'GET') {
    return sendJson(res, 200, { gifts: giftSummary(), overlayActive: activeOverlay(),
      liveInput: { lastEventAt: lastLiveEventAt, live: liveStatus } });
  }

  if (pathname === '/api/effects' && req.method === 'GET') {
    return sendJson(res, 200, { effects: EFFECTS });
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 2000\n\n');
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: 'hello', ...publicState(), id: ++messageId })}\n\n`);
    res.on('close', () => sseClients.delete(res));
    res.on('error', () => sseClients.delete(res));
    return;
  }

  if (pathname === '/api/settings' && (req.method === 'PUT' || req.method === 'PATCH')) {
    const body = await readBody(req);
    const config = store.updateSettings(body.settings || body);
    broadcastConfig();
    pushLog('ok', 'Game settings saved.');
    return sendJson(res, 200, { config });
  }

  if (pathname === '/api/gifts' && req.method === 'POST') {
    const body = await readBody(req);
    const gift = store.addGift(body);
    broadcastConfig();
    pushLog('ok', `Gift added: ${gift.name}.`);
    return sendJson(res, 201, { gift, config: store.snapshot() });
  }

  if (pathname === '/api/gifts/import' && req.method === 'POST') {
    const body = await readBody(req);
    const config = store.importGifts(body.gifts);
    broadcastConfig();
    pushLog('ok', 'Gift catalog imported.');
    return sendJson(res, 200, { config });
  }

  if (pathname === '/api/gifts/directory' && req.method === 'GET') {
    return sendJson(res, 200, { gifts: POPULAR_GIFTS });
  }

  if (pathname === '/api/gifts/load-popular' && req.method === 'POST') {
    await readBody(req);
    const entries = POPULAR_GIFTS.map(({ tiktokId, name, coins, image }) => ({ tiktokId, name, coins, image }));
    const config = store.importGifts(entries);
    broadcastConfig();
    pushLog('ok', `Loaded ${entries.length} TikTok gift directory entries.`);
    return sendJson(res, 200, { config, added: entries.length });
  }

  if (pathname === '/api/gifts/apply-balanced' && req.method === 'POST') {
    await readBody(req);
    const config = store.applyBalancedPreset(POPULAR_GIFTS);
    broadcastConfig();
    pushLog('ok', 'Launch gifts loaded.');
    return sendJson(res, 200, { config });
  }

  if (/^\/api\/gifts\/[^/]+$/.test(pathname) && req.method === 'PATCH') {
    const id = pathname.slice('/api/gifts/'.length);
    const body = await readBody(req);
    const gift = store.updateGift(id, body);
    broadcastConfig();
    return sendJson(res, 200, { gift, config: store.snapshot() });
  }

  if (/^\/api\/gifts\/[^/]+$/.test(pathname) && req.method === 'DELETE') {
    await readBody(req);
    const id = pathname.slice('/api/gifts/'.length);
    const removed = store.removeGift(id);
    if (removed) broadcastConfig();
    return sendJson(res, 200, { removed, config: store.snapshot() });
  }

  if (pathname.match(/^\/api\/gifts\/[^/]+\/test$/) && req.method === 'POST') {
    await readBody(req);
    const id = pathname.slice('/api/gifts/'.length, -'/test'.length);
    const gift = store.findGift(id);
    if (!gift) return sendJson(res, 404, { error: 'Gift not found' });
    return sendJson(res, 200, runDemo('gift', { giftId: gift.id, name: 'Test', count: 1 }));
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    const url = sanitizeUpload(body.dataUrl);
    return sendJson(res, 200, { url });
  }

  if (pathname === '/api/config/import' && req.method === 'POST') {
    const body = await readBody(req, 2 * 1024 * 1024);
    const config = store.importConfig(body.config || body);
    broadcastConfig();
    pushLog('ok', 'Settings imported.');
    return sendJson(res, 200, { config });
  }

  if (pathname === '/api/config/export' && req.method === 'GET') {
    const payload = JSON.stringify(store.snapshot(), null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="arena-settings.json"',
      'Cache-Control': 'no-store'
    });
    return res.end(payload);
  }

  if (pathname === '/api/tikfinity/connect' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.url !== undefined && body.url !== DEFAULT_URL) {
      return sendJson(res, 400, { error: `Only ${DEFAULT_URL} is supported` });
    }
    tikfinity.connect();
    pushLog('info', 'Connecting to TikFinity.');
    return sendJson(res, 200, { tikfinity: tikfinity.snapshot() });
  }

  if (pathname === '/api/tikfinity/disconnect' && req.method === 'POST') {
    await readBody(req);
    tikfinity.disconnect();
    liveStatus = null;
    lastLiveEventAt = 0;
    pushLog('info', 'Disconnected from TikFinity.');
    return sendJson(res, 200, { tikfinity: tikfinity.snapshot() });
  }

  if (pathname === '/api/demo' && req.method === 'POST') {
    const body = await readBody(req);
    const result = runDemo(body.kind || 'join', body);
    return sendJson(res, 200, { ...result, overlayActive: activeOverlay() });
  }

  if (pathname === '/api/command' && req.method === 'POST') {
    const body = await readBody(req);
    const allowed = new Set([
      'newRound', 'reset', 'pause', 'start', 'showHint', 'hideHint', 'sound', 'grantEffect', 'removePlayer'
    ]);
    if (!allowed.has(body.command)) {
      return sendJson(res, 400, { error: 'Unknown command' });
    }
    if (!activeOverlay()) return sendJson(res, 409, { error: 'No active overlay. Open the overlay and try again.' });
    runtime.queueCommand(body.command, body.payload || {});
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/overlay/claim' && req.method === 'POST') {
    const { owner, protocol } = await readBody(req);
    if (protocol !== OVERLAY_PROTOCOL) return sendJson(res, 426, { error: 'Refresh the overlay to use this server.' });
    if (typeof owner !== 'string' || !/^[\da-f-]{36}$/i.test(owner)) {
      return sendJson(res, 400, { error: 'Invalid overlay ID' });
    }
    if (overlayLease?.until > Date.now() && overlayLease.owner !== owner) {
      return sendJson(res, 409, { error: 'Another overlay controls this session.' });
    }
    overlayLease = { owner, token: crypto.randomUUID(), until: Date.now() + OVERLAY_LEASE_MS, cursor: 0, ready: false };
    return sendJson(res, 200, { overlayProtocol: OVERLAY_PROTOCOL, token: overlayLease.token, snapshot: runtime.snapshot(), ...overlayBatch(),
      config: store.snapshot(), effects: EFFECTS, viewers: stats.viewers });
  }

  if (pathname === '/api/overlay/release' && req.method === 'POST') {
    const { token } = await readBody(req);
    if (overlayLease && token === overlayLease.token) overlayLease = null;
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/game-state' && req.method === 'POST') {
    const { state, snapshot, updates, token, commandIds, configRevision, noticeId = null } = await readBody(req, 2 * 1024 * 1024);
    if (!overlayLease || overlayLease.until <= Date.now() || token !== overlayLease.token) {
      return sendJson(res, 409, { error: 'Overlay lease expired' });
    }
    if (!state || typeof state !== 'object' || Array.isArray(state) || !Array.isArray(snapshot?.grid) ||
        !Array.isArray(updates) || updates.length > 48 || !Array.isArray(commandIds) ||
        commandIds.length !== overlayLease.commandIds.length || commandIds.some((id, i) => id !== overlayLease.commandIds[i]) ||
        (noticeId !== null && noticeId !== overlayLease.noticeId)) {
      return sendJson(res, 400, { error: 'A valid checkpoint and gift updates are required' });
    }
    runtime.commit({ ...snapshot, savedAt: Date.now() }, updates, overlayLease.offered, commandIds, noticeId);
    overlayLease.until = Date.now() + OVERLAY_LEASE_MS;
    overlayLease.ready = true;
    lastGameState = { ...state, ts: Date.now() };
    if (updates.length) giftsChanged = true;
    const delivery = giftsChanged ? giftSummary() : undefined;
    giftsChanged = false;
    broadcast({ type: 'gameState', state: lastGameState, gifts: delivery });
    return sendJson(res, 200, { ...overlayBatch(), config: configRevision !== store.config.revision ? store.snapshot() : undefined });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

function isLocalRequest(req) {
  const hosts = req.headersDistinct.host;
  if (hosts?.length !== 1) return false;
  const match = LOOPBACK_AUTHORITY.exec(hosts[0]);
  if (!match || Number(match[2] || 80) !== req.socket.localPort) return false;

  const origins = req.headersDistinct.origin;
  const authority = match[1].toLowerCase() + (match[2] && match[2] !== '80' ? `:${match[2]}` : '');
  return origins === undefined || (origins.length === 1 && origins[0] === `http://${authority}`);
}

const server = http.createServer(async (req, res) => {
  if (!isLocalRequest(req)) return sendJson(res, 403, { error: 'Only same-origin loopback requests are allowed' });
  let pathname = '/';
  try {
    if (!req.url.startsWith('/') || /^\/[\\/]/.test(req.url)) return sendText(res, 400, 'Bad request');
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return sendText(res, 400, 'Bad request');
  }

  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendText(res, 405, 'Method not allowed');
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('Could not process the request.');
    if (!res.headersSent) {
      return sendJson(res, status, { error: status >= 500 ? 'Server error' : error.message });
    }
    try { res.end(); } catch {}
  }
});
server.once('close', () => runtime.db.close());

tikfinity.on('raw', (raw) => {
  try {
    const event = normalizeTikFinity(raw, 'tikfinity');
    if (event) handleNormalized(event);
  } catch {
    pushLog('error', 'Could not process a TikFinity event.');
  }
});

tikfinity.on('status', () => broadcastStatus());
tikfinity.on('log', (entry) => pushLog(entry.level || 'info', entry.message || 'TikFinity'));

function listenWithFallback(candidate, attemptsLeft = 12) {
  const onError = (error) => {
    server.removeListener('listening', onListening);
    if (error.code === 'EADDRINUSE' && attemptsLeft > 0 && candidate < 65535) {
      console.warn(`Порт ${candidate} занят, пробую ${candidate + 1}…`);
      setTimeout(() => listenWithFallback(candidate + 1, attemptsLeft - 1), 120);
      return;
    }
    console.error(`Не удалось запустить сервер: ${error.message}`);
    process.exit(1);
  };

  const onListening = () => {
    server.removeListener('error', onError);
    const serverUrl = localServerUrl(candidate);
    const overlayUrl = `${serverUrl}/overlay`;
    const panelUrl = `${serverUrl}/panel`;

    console.log('');
    console.log('  TIKTOK LIVE ARENA');
    console.log(`  Панель:  ${panelUrl}`);
    console.log(`  Оверлей: ${overlayUrl}`);
    console.log('');
    console.log(`  TikFinity Event API: ${DEFAULT_URL}`);
    console.log('  Закрой это окно, чтобы остановить игру.');
    console.log('');

    if (!process.argv.includes('--no-open') && process.env.NO_OPEN !== '1') {
      openBrowser(panelUrl);
    }
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(candidate, HOST);
}

if (require.main === module) {
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
    }
  }, 15000);

  function shutdown() {
    clearInterval(heartbeat);
    tikfinity.disconnect();
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  listenWithFallback(START_PORT);
}

module.exports = { server, tikfinity };
