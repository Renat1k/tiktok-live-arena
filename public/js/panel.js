'use strict';

const $ = (id) => document.getElementById(id);
const socketUrl = 'ws://localhost:21213/';
const overlayUrl = new URL('/overlay', location.origin).href;
const time = new Intl.DateTimeFormat('en-US', { timeStyle: 'medium' });
const number = new Intl.NumberFormat('en-US');
const OVERLAY_PROTOCOL = 2;

const settingsForm = $('settings-form');
const settingsInputs = [...settingsForm.querySelectorAll('input[name]')];
const giftForm = $('gift-form');
const giftFields = giftForm.elements;
const dialog = $('gift-dialog');
const giftSelect = $('demo-gift');
const commandButtons = [...document.querySelectorAll('[data-command]')];
const logFilters = [...document.querySelectorAll('[data-filter]')];
const busy = new Set();
const drafts = new Set();
const effects = new Map();
let config = null;
let tikfinity = null;
let statusVersion = 0;
let game = null;
let roundTimer;
let connected = false;
let compatible = false;
let lastLiveAt = 0;
let live = null;
let overlayActive = false;
let logFilter = 'all';
let logs = [];
let savedGift = null;
let previewUrl = '';
let dialogTrigger = null;
let noticeTimer;
let giftDirectory = [];

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}

async function api(path, method, body) {
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
  } catch (error) {
    throw new Error(error.name === 'TimeoutError' ? 'Server timed out. Check the result before retrying.' : 'Local server unavailable. Check that the app is running.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = result?.error;
    throw Object.assign(new Error(message && message !== 'Not found' ? message : `Server error (${response.status})`), { status: response.status });
  }
  return result;
}

function notice(text, error = false) {
  const target = $('notice');
  target.textContent = text;
  target.classList.toggle('is-error', error);
  target.hidden = false;
  clearTimeout(noticeTimer);
  if (!error) noticeTimer = setTimeout(() => { target.hidden = true; }, 6000);
}

function giftMessage(text, error = false) {
  const target = $('gift-message');
  target.classList.toggle('is-error', error);
  target.textContent = text;
  target.hidden = !text;
}

async function run(key, action, report = notice) {
  if (busy.has(key)) return;
  busy.add(key);
  renderControls();
  try {
    await action();
  } catch (error) {
    report(error.message, true);
    if (report === notice) appendLog({ source: 'system', message: error.message });
  } finally {
    busy.delete(key);
    renderControls();
  }
}

function getGift(id) {
  return config?.gifts.find((gift) => gift.id === id);
}

function renderControls() {
  const ready = connected && compatible && Boolean(config);
  const overlayReady = roundAvailable();
  const socketState = tikfinity?.state;
  const socketBusy = !ready || busy.has('socket');
  $('connect').disabled = socketBusy || socketState === 'connecting' || socketState === 'connected';
  $('disconnect').disabled = socketBusy || !socketState || socketState === 'offline';
  for (const button of commandButtons) {
    button.disabled = !overlayReady || busy.has('round');
  }
  $('round-toggle').disabled = !overlayReady || busy.has('round');
  $('demo-join').disabled = !overlayReady || busy.has('demo');
  $('demo-like').disabled = !overlayReady || !likesThreshold() || busy.has('demo');
  giftSelect.disabled = !ready || !giftSelect.value || busy.has('demo');
  $('demo-send').disabled = giftSelect.disabled;
  $('settings-fields').disabled = !ready || busy.has('settings');
  $('settings-save').disabled = $('settings-revert').disabled = drafts.size === 0;
  $('gift-add').disabled = !ready || busy.has('import');
  $('import-button').disabled = !ready || busy.has('import');
  $('load-popular-gifts').disabled = !ready || busy.has('import');
  $('apply-balanced-gifts').disabled = !ready || busy.has('import');
  $('gift-fields').disabled = !ready || busy.has('gift');
  $('gift-close').disabled = busy.has('gift');
  const currentGift = savedGift && getGift(savedGift.id);
  $('gift-test').disabled = !ready || !currentGift?.enabled || busy.has('demo');
}

function badge(id, message, tone) {
  const el = $(id);
  if (el.textContent !== message) el.textContent = message;
  el.dataset.tone = tone;
}

function renderConnection() {
  const states = {
    offline: ['Disconnected', 'neutral'], connecting: ['Connecting…', 'wait'],
    connected: ['Connected to TikFinity', 'ok'], reconnecting: ['Reconnecting…', 'wait'],
    error: ['Connection error', 'error']
  };
  badge('socket-status', ...(connected ? (states[tikfinity?.state] || ['Waiting for server', 'neutral']) : ['Server unavailable', 'neutral']));
  const error = $('socket-error');
  error.textContent = connected ? tikfinity?.lastError || '' : '';
  error.hidden = !error.textContent;
  $('live-events').textContent = live === false ? 'LIVE ended' : lastLiveAt ? 'LIVE events received' : 'No events received';
  $('live-detail').textContent = lastLiveAt ? `Last event at ${time.format(lastLiveAt)}` : 'Socket connection alone does not mean LIVE is running.';
  renderControls();
}

function roundPaused() {
  return game?.paused === true || game?.phase === 'paused' || game?.status === 'paused';
}

function roundAvailable() {
  return connected && compatible && overlayActive && game?.ts && Date.now() - game.ts < 5500;
}

function renderRound() {
  const active = roundAvailable();
  clearTimeout(roundTimer);
  if (active) roundTimer = setTimeout(renderRound, Math.max(1, game.ts + 5500 - Date.now()));
  badge('overlay-status', active ? 'Active overlay' : 'No active overlay', active ? 'ok' : 'neutral');
  let status;
  if (!active) status = connected && !compatible ? 'Restart the Arena server to control the round.' : 'Open the overlay to control the round.';
  else if (game.phase === 'countdown') {
    status = 'Lobby';
    if (Number.isFinite(game.queueLength)) status += ` · Waiting: ${number.format(game.queueLength)}`;
    if (roundPaused()) status += ' · Paused';
  } else if (roundPaused()) status = 'Paused';
  else status = game.roundEnded ? 'Round complete' : game.warmup ? 'Bot warm-up' : 'In play';
  $('round-queue').hidden = !active || !game.queue?.length;
  $('round-queue').textContent = active && game.queue?.length ? `Next round: ${game.queue.map((name, i) => `#${i + 1} ${name}`).join(' · ')}` : '';
  if ($('round-status').textContent !== status) $('round-status').textContent = status;
  if (!active) {
    $('round-time').textContent = '—:—';
    $('round-players').textContent = '—';
  } else {
    const seconds = game.timeLeftSec ?? game.remainingSec;
    const players = game.playerCount ?? game.aliveCount ?? (Array.isArray(game.players) ? game.players.length : game.players);
    const total = Math.max(0, Math.ceil(seconds));
    $('round-time').textContent = Number.isFinite(seconds) ? `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}` : '—:—';
    $('round-players').textContent = Number.isFinite(players) ? number.format(players) : '—';
  }
  const toggle = active && roundPaused() ? 'Resume' : 'Pause';
  if ($('round-toggle').textContent !== toggle) $('round-toggle').textContent = toggle;
  renderLivePlayers(active ? game.players : []);
  renderControls();
}

function renderLivePlayers(players) {
  const list = $('live-players-list');
  const empty = $('live-players-empty');
  if (!list || !empty) return;
  const rows = Array.isArray(players) ? players : [];
  empty.hidden = rows.length > 0;
  list.hidden = rows.length === 0;
  if (!rows.length) { list.replaceChildren(); return; }
  const items = rows.map((p) => {
    const li = element('li', null, 'live-player-row');
    const dot = element('span', null, 'live-player-dot');
    dot.style.background = p.color || '#888';
    const info = element('div', null, 'live-player-info');
    info.append(
      element('strong', p.name + (p.isBot ? ' 🤖' : '')),
      element('small', `${p.cells} cells · ${p.balls} balls`)
    );
    const btns = element('div', null, 'live-player-actions');
    const acts = [
      { effect: 'ball', label: '+1', title: 'Grant one ball (20s)' },
      { effect: 'speed', label: '⚡', title: 'Grant double speed' },
      { effect: 'mega', label: '🔥', title: 'Grant a mega ball' },
      { effect: 'bomb', label: '💣', title: 'Bomb the leading opponent' },
      { effect: '__remove__', label: '✕', title: 'Remove player from the arena', danger: true }
    ];
    for (const a of acts) {
      const b = element('button', a.label, a.danger ? 'mini-grant-btn is-danger' : 'mini-grant-btn');
      b.type = 'button';
      b.title = a.title;
      b.setAttribute('aria-label', `${a.title}: ${p.name}`);
      b.dataset.playerId = String(p.id);
      b.dataset.playerName = p.name;
      b.dataset.effect = a.effect;
      btns.append(b);
    }
    li.append(dot, info, btns);
    return li;
  });
  list.replaceChildren(...items);
}

function safeImage(value) {
  const input = value?.trim();
  if (!input) return '';
  if (/^\/(?:uploads\/[a-z0-9._-]+|assets\/[a-z0-9._/-]+)$/i.test(input)) {
    const url = new URL(input, location.origin);
    return /^\/(uploads|assets)\//i.test(url.pathname) ? url.href : '';
  }
  if (!/^https:\/\//i.test(input)) return '';
  try {
    const url = new URL(input);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function imageTile(url) {
  const tile = element('span', null, 'gift-image');
  tile.setAttribute('aria-hidden', 'true');
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  icon.classList.add('gift-icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', 'M3 8h18v4H3zM5 12v8h14v-8M12 8v12m0-12c-4 0-6-1-6-3 0-3 4-3 6 3Zm0 0c4 0 6-1 6-3 0-3-4-3-6 3Z');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linejoin', 'round');
  icon.append(path);
  tile.append(icon);
  if (url) {
    const img = element('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove(), { once: true });
    img.src = url;
    tile.append(img);
  }
  return tile;
}

function renderCatalog() {
  if (!config) return;
  const query = $('gift-search').value.trim().toLowerCase();
  const matches = config.gifts.filter((gift) => {
    const effect = effects.get(gift.effect)?.label;
    return [gift.name, gift.id, gift.tiktokId, gift.effect, effect].some((value) => value?.toLowerCase().includes(query));
  });
  const list = $('gift-list');
  const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.giftId : '';
  const cards = matches.map((gift) => {
    const card = element('li', null, 'gift-card');
    const details = element('div');
    const meta = element('p', null, 'gift-meta');
    const tag = element('span', gift.enabled ? effects.get(gift.effect)?.label || gift.effect : gift.effect ? 'Disabled' : 'No effect configured', `gift-tag${gift.enabled ? '' : ' off'}`);
    meta.append(tag, ` ${number.format(gift.coins)} coins`, gift.tiktokId ? ` · ID ${gift.tiktokId}` : '');
    details.append(element('p', gift.name, 'gift-title'), meta);
    if (effects.has(gift.effect)) details.append(element('p', effects.get(gift.effect).description, 'gift-description'));
    const edit = element('button', 'Edit', 'button');
    edit.type = 'button';
    edit.dataset.giftId = gift.id;
    edit.setAttribute('aria-label', `Edit gift: ${gift.name}`);
    card.append(imageTile(safeImage(gift.image)), details, edit);
    return card;
  });
  list.replaceChildren(...cards);
  if (focusedId) [...list.querySelectorAll('button')].find((button) => button.dataset.giftId === focusedId)?.focus({ preventScroll: true });
  $('gift-count').textContent = query ? `${matches.length} of ${config.gifts.length}` : `${config.gifts.length} gifts`;
  $('gift-empty').hidden = matches.length > 0;
  $('gift-empty').textContent = query ? 'No matches. Try another name or ID.' : 'Add a gift or import a catalog.';
}

function renderGiftSelect() {
  const previous = giftSelect.value;
  const options = config.gifts.map((gift) => new Option(`${gift.name}${gift.enabled ? '' : ' (no effect)'}`, gift.id));
  giftSelect.replaceChildren(...(options.length ? options : [new Option('No gifts', '')]));
  if (options.some((option) => option.value === previous)) giftSelect.value = previous;
}

function fieldValue(input) {
  if (input.type === 'checkbox') return input.checked;
  return input.type === 'number' ? input.valueAsNumber : input.value.trim();
}

function setField(input, value) {
  if (input.type === 'checkbox') input.checked = Boolean(value);
  else input.value = value ?? '';
}

function likesThreshold() {
  return config?.settings.joinViaLikes ? config.settings.likesToJoin : 0;
}

function renderSettings() {
  const values = config.settings;
  for (const input of settingsInputs) {
    if (drafts.has(input.name) && fieldValue(input) === values[input.name]) drafts.delete(input.name);
    if (!drafts.has(input.name)) setField(input, values[input.name]);
  }
  $('demo-join').textContent = values.joinCommand;
  const threshold = likesThreshold();
  $('demo-like').textContent = threshold ? `Send ${number.format(threshold)} likes` : 'Like entry disabled';
  $('demo-entry-rule').textContent = threshold ? `${number.format(threshold)} likes to join free. Chat is optional.` : `Type ${values.joinCommand} to join free.`;
  renderSettingsNote();
}

function renderSettingsNote() {
  $('settings-note').textContent = drafts.size ? 'Unsaved changes' : 'Saved';
  renderControls();
}

function applyConfig(next, fromHello = false) {
  if (!next || !Array.isArray(next.gifts) || !next.settings) return;
  if (!fromHello && config && next.revision <= config.revision) return;
  const giftsChanged = fromHello || !config || JSON.stringify(config.gifts) !== JSON.stringify(next.gifts);
  config = next;
  renderSettings();
  if (giftsChanged) {
    renderCatalog();
    renderGiftSelect();
  }
  renderControls();
}

function logRow(entry) {
  const row = element('li');
  const stamp = element('time', time.format(entry.at));
  stamp.dateTime = new Date(entry.at).toISOString();
  const label = entry.source === 'live' ? 'LIVE' : entry.source === 'demo' ? 'Demo' : 'Server';
  row.append(stamp, element('span', label, `log-label ${entry.source}`), element('span', entry.message, entry.level === 'error' ? 'is-error' : ''));
  return row;
}

function renderLog() {
  const entries = logs.filter((entry) => logFilter === 'all' || entry.source === logFilter);
  $('log-list').replaceChildren(...entries.map(logRow));
  $('log-list').hidden = entries.length === 0;
  $('log-empty').hidden = entries.length > 0;
  $('log-empty').textContent = logFilter === 'all' ? 'No events yet.' : 'No events for this filter.';
}

function appendLog(entry) {
  const item = { at: Date.now(), ...entry };
  logs.unshift(item);
  const removed = logs.length > 100 ? logs.pop() : null;
  const list = $('log-list');
  const visible = (value) => logFilter === 'all' || logFilter === value.source;
  if (visible(item)) list.prepend(logRow(item));
  if (removed && visible(removed)) list.lastElementChild?.remove();
  list.hidden = list.childElementCount === 0;
  $('log-empty').hidden = !list.hidden;
}

function onTikTok(event, at, delivery) {
  if (!event) return;
  const source = event.source === 'tikfinity' ? 'live' : event.source === 'demo' ? 'demo' : 'system';
  if (source === 'live') {
    if (event.type === 'liveStatus') live = event.live;
    else lastLiveAt = at || Date.now();
    renderConnection();
  }
  const name = event.user?.name || 'Viewer';
  let message;
  switch (event.type) {
    case 'chat': message = `${name}: ${event.text}`; break;
    case 'like': message = `${name}: +${event.count} likes`; break;
    case 'gift':
      if (event.final === false) return;
      message = `${name}: ${event.gift?.name || 'Gift'} ×${number.format(event.count)} · ${delivery?.status || 'Received'}`;
      break;
    case 'viewers': message = `Viewers: ${event.count}`; break;
    case 'liveStatus': message = event.live ? 'LIVE started' : 'LIVE ended'; break;
    case 'member': message = `${name} joined the LIVE`; break;
    case 'follow': message = `${name} followed`; break;
    case 'share': message = `${name} shared the LIVE`; break;
    case 'subscribe': message = `${name} subscribed`; break;
    default: return;
  }
  appendLog({ source, message, at: at || Date.now() });
}

function updateSocket(status) {
  tikfinity = status;
  statusVersion++;
  renderConnection();
}

function showDelivery(summary) {
  if (!summary) return;
  $('delivery-totals').textContent = `${number.format(summary.received)} gifts received · ${number.format(summary.applied)} units applied · ${number.format(summary.pending)} units pending (${number.format(summary.pendingEvents)} events) · ${number.format(summary.unconfigured)} gifts without effect · ${number.format(summary.duplicates)} duplicates rejected`;
  $('delivery-empty').hidden = summary.events > 0;
  $('delivery-list').replaceChildren(...summary.recent.map(({ event, total, applied, status, reason }) => {
    const row = element('li');
    const unit = effects.get(event.gift.effect)?.unit || 'units';
    row.append(element('span', event.source === 'demo' ? 'Demo' : 'LIVE'), element('strong', `${event.gift.name} ×${number.format(event.count)}`),
      element('span', `${event.user.name} · ${status} · ${total ? `${number.format(applied)} ${unit} applied, ${number.format(total - applied)} pending · ` : ''}${reason}`));
    return row;
  }));
}

function updateDeliveryState(message) {
  overlayActive = message.overlayActive === true;
  if (message.liveInput) ({ lastEventAt: lastLiveAt, live } = message.liveInput);
  showDelivery(message.gifts);
}

setInterval(async () => {
  if (!connected || !compatible) return;
  try {
    updateDeliveryState(await api('/delivery'));
    renderConnection();
    renderRound();
  } catch {}
}, 1800);

const stream = new EventSource('/api/events');
stream.addEventListener('error', () => {
  connected = false;
  badge('panel-status', 'Local server disconnected · retrying…', 'error');
  renderConnection();
  renderRound();
});
stream.addEventListener('message', ({ data }) => {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (!compatible && msg.type !== 'hello') return;
  switch (msg.type) {
    case 'hello':
      connected = true;
      compatible = msg.overlayProtocol === OVERLAY_PROTOCOL;
      $('compat-warning').hidden = compatible;
      badge('panel-status', compatible ? 'Local server online' : 'Server restart required', compatible ? 'ok' : 'error');
      if (!compatible) {
        overlayActive = false;
        $('delivery-totals').textContent = 'Gift delivery unavailable until the Arena server is restarted.';
        renderConnection();
        renderRound();
        break;
      }
      if (!config) {
        logs = (msg.logs || []).filter((entry) => entry.level !== 'gift').slice(-80).reverse().map((entry) => ({ ...entry, source: 'system' }));
        renderLog();
      }
      effects.clear();
      for (const effect of msg.effects || []) effects.set(effect.id, effect);
      applyConfig(msg.config, true);
      game = msg.gameState;
      updateDeliveryState(msg);
      updateSocket(msg.tikfinity);
      renderRound();
      break;
    case 'config': applyConfig(msg.config); break;
    case 'status': updateSocket(msg.tikfinity); break;
    case 'gameState': game = msg.state; overlayActive = true; showDelivery(msg.gifts); renderRound(); break;
    case 'tiktok': onTikTok(msg.event, msg.at, msg.delivery); break;
    case 'log':
      if (msg.level !== 'gift') appendLog({ ...msg, source: 'system' });
      break;
    default: break;
  }
});

$('copy-overlay').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(overlayUrl);
    notice('Overlay link copied.');
  } catch {
    window.prompt('Copy the overlay link:', overlayUrl);
  }
});

function controlSocket(action) {
  run('socket', async () => {
    const version = statusVersion;
    const result = await api(`/tikfinity/${action}`, 'POST', action === 'connect' ? { url: socketUrl } : {});
    if (version === statusVersion) updateSocket(result.tikfinity);
  });
}
$('connect').addEventListener('click', () => controlSocket('connect'));
$('disconnect').addEventListener('click', () => controlSocket('disconnect'));

function command(name, payload = {}) {
  return api('/command', 'POST', { command: name, payload });
}

function sendCommand(name, payload) {
  run('round', async () => {
    await command(name, payload);
    notice('Command sent to the active overlay.');
  });
}

$('round-toggle').addEventListener('click', () => sendCommand(roundAvailable() && roundPaused() ? 'start' : 'pause'));
for (const button of commandButtons) {
  button.addEventListener('click', () => {
    const name = button.dataset.command;
    if (name === 'reset' && !window.confirm('Reset the round and player scores? Pending gifts are kept.')) return;
    sendCommand(name);
  });
}

function demo(kind, name, extra) {
  return api('/demo', 'POST', { kind, name, ...extra });
}

function sendDemo(kind, extra) {
  const input = $('demo-name');
  if (!input.reportValidity()) return;
  const name = input.value.trim();
  if (!name) { notice('Enter a demo player name.', true); input.focus(); return; }
  run('demo', async () => {
    const result = await demo(kind, name, extra);
    notice(demoReceipt(result, name));
  });
}

function demoReceipt({ delivery, overlayActive: active }, name) {
  if (!delivery) return active ? `Demo event sent: ${name}.` : 'No active overlay; demo input was not delivered.';
  const receipt = `${delivery.event.gift.name} ×${number.format(delivery.event.count)} · ${delivery.status}`;
  if (!delivery.total) return receipt;
  return `${receipt}. ${active ? 'Check Gift delivery for the outcome.' : 'No active overlay. The server saved this gift for later.'}`;
}

$('demo-join').addEventListener('click', () => sendDemo('chat', { text: config.settings.joinCommand }));
$('demo-like').addEventListener('click', () => {
  const count = likesThreshold();
  if (count > 0) sendDemo('likes', { count });
});
$('demo-send').addEventListener('click', () => {
  const count = $('demo-count');
  if (getGift(giftSelect.value) && count.reportValidity()) sendDemo('gift', { giftId: giftSelect.value, count: count.valueAsNumber });
});

async function putSettings(settings) {
  const result = await api('/settings', 'PUT', { settings });
  applyConfig(result.config);
}

settingsForm.addEventListener('input', ({ target }) => {
  if (fieldValue(target) === config.settings[target.name]) drafts.delete(target.name);
  else drafts.add(target.name);
  renderSettingsNote();
});

$('settings-revert').addEventListener('click', () => {
  drafts.clear();
  renderSettings();
});

settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!drafts.size || $('settings-fields').disabled) return;
  const patch = Object.fromEntries(settingsInputs.filter((input) => drafts.has(input.name)).map((input) => [input.name, fieldValue(input)]));
  run('settings', async () => {
    await putSettings(patch);
    drafts.clear();
    renderSettings();
    notice('Settings saved.');
  });
});

function updatePreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const file = $('gift-file').files[0];
  previewUrl = file ? URL.createObjectURL(file) : '';
  $('gift-preview').replaceChildren(imageTile(previewUrl || safeImage(giftFields.image.value)));
}

async function ensureGiftDirectory() {
  if (giftDirectory.length) return;
  try {
    const res = await fetch('/api/gifts/directory');
    const data = await res.json();
    if (Array.isArray(data?.gifts)) giftDirectory = data.gifts;
  } catch {}
}

function renderGiftPicker() {
  const container = $('gift-picker-list');
  if (!container) return;
  const q = ($('gift-picker-search')?.value || '').trim().toLowerCase();
  const list = giftDirectory.filter((g) => !q || g.name.toLowerCase().includes(q) || String(g.tiktokId).includes(q));
  container.replaceChildren();
  if (!list.length) {
    container.append(element('p', giftDirectory.length ? 'No matching gifts' : 'TikTok directory unavailable', 'hint'));
    return;
  }
  for (const g of list) {
    const btn = element('button', null, 'gift-picker-item');
    btn.type = 'button';
    btn.title = `${g.name} · ${number.format(g.coins)} coins · ID ${g.tiktokId}`;
    const img = element('img');
    img.src = g.image;
    img.alt = g.name;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    btn.append(
      img,
      element('span', g.name, 'gift-picker-name'),
      element('span', `◈ ${number.format(g.coins)} · #${g.tiktokId}`, 'gift-picker-meta')
    );
    btn.addEventListener('click', () => {
      setField(giftFields.name, g.name);
      setField(giftFields.tiktokId, g.tiktokId);
      setField(giftFields.coins, g.coins);
      setField(giftFields.image, g.image);
      $('gift-file').value = '';
      updatePreview();
      giftMessage(`${g.name} selected (ID ${g.tiktokId}, ${number.format(g.coins)} coins). Choose an effect and save.`);
    });
    container.append(btn);
  }
}

function renderGiftRule() {
  $('gift-rule').textContent = effects.get(giftFields.effect.value)?.description || 'No effect configured';
}
giftFields.effect.addEventListener('change', renderGiftRule);

function openGift(gift, trigger) {
  savedGift = gift || null;
  dialogTrigger = trigger;
  giftForm.reset();
  const values = gift || { coins: 1, effect: 'ball', enabled: true };
  giftFields.effect.replaceChildren(new Option('No effect configured', ''), ...[...effects.values()].map(({ id, label }) => new Option(label, id)));
  for (const key of ['name', 'tiktokId', 'coins', 'effect', 'description', 'image', 'enabled']) setField(giftFields[key], values[key]);
  renderGiftRule();
  $('gift-editor-title').textContent = gift ? 'Edit gift' : 'Add gift';
  $('gift-editor-id').textContent = gift ? `Catalog ID: ${gift.id}` : '';
  $('gift-editor-id').hidden = !gift;
  $('gift-test').hidden = !gift;
  $('gift-test').title = 'Send a local simulation of this gift';
  if ($('gift-picker-search')) $('gift-picker-search').value = '';
  giftMessage('');
  updatePreview();
  renderControls();
  dialog.showModal();
  ensureGiftDirectory().then(renderGiftPicker);
}

function verifiedImageFile(file) {
  if (file.size > 900 * 1024) throw new Error('Choose an image up to 900 KB.');
  if (!/^image\/(?:png|jpeg|webp|gif)$/i.test(file.type)) throw new Error('Choose a PNG, JPG, WEBP, or GIF image.');
}

function fileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', () => reject(new Error('Could not read the image.')), { once: true });
    reader.readAsDataURL(file);
  });
}

$('gift-search').addEventListener('input', renderCatalog);
$('gift-picker-search')?.addEventListener('input', renderGiftPicker);
$('gift-add').addEventListener('click', (event) => openGift(null, event.currentTarget));
$('gift-list').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-gift-id]');
  if (!button) return;
  const gift = getGift(button.dataset.giftId);
  if (gift) openGift(gift, button);
});
$('gift-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => { if (busy.has('gift')) event.preventDefault(); });
dialog.addEventListener('close', () => {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  const replacement = savedGift && [...$('gift-list').querySelectorAll('button')].find((button) => button.dataset.giftId === savedGift.id);
  const target = dialogTrigger?.isConnected ? dialogTrigger : (replacement || $('gift-add'));
  target.focus({ preventScroll: true });
});

giftFields.image.addEventListener('change', () => {
  $('gift-file').value = '';
  updatePreview();
});
$('gift-file').addEventListener('change', () => {
  try {
    const file = $('gift-file').files[0];
    if (file) verifiedImageFile(file);
    giftMessage('');
  } catch (error) {
    $('gift-file').value = '';
    giftMessage(error.message, true);
  }
  updatePreview();
});

giftForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if ($('gift-fields').disabled) return;
  const original = savedGift;
  const values = Object.fromEntries(['name', 'tiktokId', 'coins', 'effect', 'description', 'image', 'enabled'].map((key) => [key, fieldValue(giftFields[key])]));
  const file = $('gift-file').files[0];
  run('gift', async () => {
    if (original && !getGift(original.id)) throw new Error('Gift no longer exists. Reopen the catalog.');
    if (!values.name) throw new Error('Enter a gift name.');
    const normalizedName = values.name.replace(/\s+/g, ' ').toLowerCase();
    if ((!original || values.name !== original.name) && config.gifts.some((gift) => gift.id !== original?.id && gift.name.toLowerCase() === normalizedName)) {
      throw new Error('A gift with that name already exists. Edit the existing entry.');
    }
    if (values.tiktokId && values.tiktokId !== original?.tiktokId && config.gifts.some((gift) => gift.id !== original?.id && gift.tiktokId === values.tiktokId)) {
      throw new Error('A gift with that TikTok ID already exists.');
    }
    if (file) {
      verifiedImageFile(file);
      const { url } = await api('/upload', 'POST', { dataUrl: await fileAsDataUrl(file) });
      values.image = giftFields.image.value = url;
      $('gift-file').value = '';
      updatePreview();
    } else if (values.image && !safeImage(values.image)) {
      throw new Error('Enter an HTTPS URL, an /uploads/ path, or an /assets/ path.');
    }
    const patch = original ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== original[key])) : values;
    if (Object.keys(patch).length) {
      const result = await api(original ? `/gifts/${encodeURIComponent(original.id)}` : '/gifts', original ? 'PATCH' : 'POST', patch);
      applyConfig(result.config);
    }
    dialog.close();
    notice('Gift saved.');
  }, giftMessage);
});

$('gift-test').addEventListener('click', () => {
  const gift = savedGift && getGift(savedGift.id);
  if (!gift?.enabled) return;
  const name = 'Gift Test';
  run('gift', async () => {
    if (roundAvailable()) await demo('chat', name, { text: config.settings.joinCommand });
    giftMessage(demoReceipt(await demo('gift', name, { giftId: gift.id, count: 1 }), name));
  }, giftMessage);
});

$('live-players-list')?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-effect]');
  if (!btn) return;
  const playerId = Number(btn.dataset.playerId);
  const playerName = btn.dataset.playerName || 'Player';
  const effect = btn.dataset.effect;
  run('round', async () => {
    if (effect === '__remove__') {
      await command('removePlayer', { playerId });
      notice(`Removal requested for ${playerName}.`);
      return;
    }
    await command('grantEffect', { playerId, effect, count: 1 });
    notice(`Requested ${effects.get(effect)?.label || effect} for ${playerName}.`);
  });
});

$('apply-balanced-gifts').addEventListener('click', () => {
  run('import', async () => {
    const result = await api('/gifts/apply-balanced', 'POST', {});
    applyConfig(result.config);
    notice('Launch gifts loaded. Check the six named gifts and their effect rules.');
  });
});

$('load-popular-gifts').addEventListener('click', () => {
  run('import', async () => {
    const result = await api('/gifts/load-popular', 'POST', {});
    applyConfig(result.config);
    notice(`Loaded ${result.added} TikTok directory entries.`);
  });
});

$('import-button').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  run('import', async () => {
    if (file.size > 1024 * 1024) throw new Error('Choose a JSON file up to 1 MB.');
    let raw;
    try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw new Error('Could not read the JSON file.'); }
    const entries = Array.isArray(raw) ? raw : raw?.gifts;
    if (!Array.isArray(entries) || !entries.length || entries.length > 250) throw new Error('Provide a gift array or a gifts field with 1–250 entries.');
    const gifts = entries.map((item, index) => {
      const tiktokId = typeof item?.tiktokId === 'number' ? String(item.tiktokId) : item?.tiktokId;
      const name = item?.name;
      const coins = item?.coins ?? 0;
      const image = item?.image ?? '';
      if (typeof name !== 'string' || !name.trim() || (tiktokId != null && typeof tiktokId !== 'string') || !Number.isInteger(coins) || coins < 0 || coins > 10000000 || typeof image !== 'string') {
        throw new Error(`Entry ${index + 1}: check tiktokId, name, coins, and image.`);
      }
      return { tiktokId: tiktokId?.trim() || '', name: name.trim(), coins, image: image.trim() };
    });
    try {
      const result = await api('/gifts/import', 'POST', { gifts });
      applyConfig(result.config);
      notice('Gift catalog imported.');
    } catch (error) {
      if (error.status === 404) throw new Error('This server version does not support catalog import.');
      throw error;
    }
  });
});

for (const filter of logFilters) {
  filter.addEventListener('click', () => {
    logFilter = filter.dataset.filter;
    for (const button of logFilters) button.setAttribute('aria-pressed', String(button === filter));
    renderLog();
  });
}
