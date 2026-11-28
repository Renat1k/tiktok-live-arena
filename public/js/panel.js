'use strict';

const $ = (id) => document.getElementById(id);
const socketUrl = 'ws://localhost:21213/';
const overlayUrl = new URL('/overlay', location.origin).href;
const time = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'medium' });
const number = new Intl.NumberFormat('ru-RU');
const presets = [
  { id: 'classic', label: 'Классика', labelEn: 'Classic', description: '5 минут · обычная скорость', settings: { roundSeconds: 300, speed: 1 } },
  { id: 'sprint', label: 'Спринт', labelEn: 'Sprint', description: '2 минуты · скорость ×1,25', settings: { roundSeconds: 120, speed: 1.25 } },
  { id: 'turbo', label: 'Турбо', labelEn: 'Turbo', description: '3 минуты · скорость ×2', settings: { roundSeconds: 180, speed: 2 } }
];

const settingsForm = $('settings-form');
const settingsInputs = [...settingsForm.querySelectorAll('input[name]')];
const giftForm = $('gift-form');
const giftFields = giftForm.elements;
const dialog = $('gift-dialog');
const presetSelect = $('poll-preset');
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
let lastLiveAt = 0;
let liveCount = 0;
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
    throw new Error(error.name === 'TimeoutError' ? 'Сервер не ответил вовремя. Проверьте результат перед повтором.' : 'Сервер недоступен. Проверьте, запущено ли приложение.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = result?.error;
    throw Object.assign(new Error(message && message !== 'Not found' ? message : `Ошибка сервера (${response.status})`), { status: response.status });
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
  const ready = connected && Boolean(config);
  const overlayReady = roundAvailable();
  const socketState = tikfinity?.state;
  const socketBusy = !connected || busy.has('socket');
  $('connect').disabled = socketBusy || socketState === 'connecting' || socketState === 'connected';
  $('disconnect').disabled = socketBusy || !socketState || socketState === 'offline';
  for (const button of commandButtons) {
    button.disabled = !overlayReady || busy.has(button.dataset.command.startsWith('poll') ? 'poll' : 'round');
  }
  $('round-toggle').disabled = !overlayReady || busy.has('round');
  $('demo-join').disabled = !ready || busy.has('demo');
  $('demo-like').disabled = !ready || busy.has('demo');
  giftSelect.disabled = !ready || !giftSelect.value || busy.has('demo');
  $('demo-send').disabled = giftSelect.disabled;
  $('poll-apply').disabled = !ready || !overlayReady || busy.has('poll') || busy.has('settings');
  $('settings-fields').disabled = !ready || busy.has('settings') || busy.has('poll');
  $('settings-save').disabled = $('settings-revert').disabled = drafts.size === 0;
  $('gift-add').disabled = !ready || busy.has('import');
  $('import-button').disabled = !ready || busy.has('import');
  $('load-popular-gifts').disabled = !ready || busy.has('import');
  $('apply-balanced-gifts').disabled = !ready || busy.has('import');
  $('gift-fields').disabled = !ready || busy.has('gift');
  $('gift-close').disabled = busy.has('gift');
  const currentGift = savedGift && getGift(savedGift.id);
  $('gift-test').disabled = !currentGift?.enabled || busy.has('demo');
}

function badge(id, message, tone) {
  const el = $(id);
  if (el.textContent !== message) el.textContent = message;
  el.dataset.tone = tone;
}

function renderConnection() {
  const states = {
    offline: ['Отключён', 'neutral'], connecting: ['Подключается…', 'wait'],
    connected: ['Подключён', 'ok'], reconnecting: ['Повтор подключения…', 'wait'],
    error: ['Ошибка подключения', 'error']
  };
  badge('socket-status', ...(connected ? (states[tikfinity?.state] || ['Нет данных', 'neutral']) : ['Нет связи с панелью', 'neutral']));
  const error = $('socket-error');
  error.textContent = connected ? tikfinity?.lastError || '' : '';
  error.hidden = !error.textContent;
  $('live-events').textContent = liveCount ? `Получено: ${number.format(liveCount)}` : 'Не получены';
  $('live-detail').textContent = lastLiveAt ? `Последнее в ${time.format(lastLiveAt)}` : 'За время работы этого пульта';
  renderControls();
}

function roundPaused() {
  return game?.paused === true || game?.phase === 'paused' || game?.status === 'paused';
}

function roundAvailable() {
  return connected && game?.ts && Date.now() - game.ts < 15000;
}

function renderRound() {
  const active = roundAvailable();
  clearTimeout(roundTimer);
  if (active) roundTimer = setTimeout(renderRound, Math.max(1, game.ts + 15000 - Date.now()));
  let status;
  if (!active) status = 'Откройте экран игры, чтобы управлять раундом.';
  else if (game.phase === 'countdown') {
    status = 'До старта';
    if (Number.isFinite(game.queueLength)) status += ` · В очереди: ${number.format(game.queueLength)}`;
    if (roundPaused()) status += ' · На паузе';
  } else if (roundPaused()) status = 'На паузе';
  else status = game.roundEnded || game.phase === 'ended' ? 'Раунд завершён' : 'Оверлей на связи';
  if ($('round-status').textContent !== status) $('round-status').textContent = status;
  if (!active) {
    $('round-number').textContent = '—';
    $('round-time').textContent = '—:—';
    $('round-players').textContent = '—';
  } else {
    const round = game.roundNumber ?? game.round;
    const seconds = game.timeLeftSec ?? game.remainingSec;
    const players = game.playerCount ?? game.aliveCount ?? (Array.isArray(game.players) ? game.players.length : game.players);
    $('round-number').textContent = Number.isFinite(round) ? `№ ${round}` : '—';
    const total = Math.max(0, Math.ceil(seconds));
    $('round-time').textContent = Number.isFinite(seconds) ? `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}` : '—:—';
    $('round-players').textContent = Number.isFinite(players) ? number.format(players) : '—';
  }
  const toggle = active && roundPaused() ? 'Продолжить' : 'Пауза';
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
      element('small', `${p.cells} кл. · ${p.balls} ш.`)
    );
    const btns = element('div', null, 'live-player-actions');
    const acts = [
      { effect: 'ball', label: '+1', title: 'Выдать +1 шар (20с)' },
      { effect: 'speed', label: '⚡', title: 'Выдать ускорение ×2' },
      { effect: 'mega', label: '🔥', title: 'Выдать мега-шар' },
      { effect: 'bomb', label: '💣', title: 'Сбросить бомбу в лидера' },
      { effect: 'win', label: '👑', title: 'Засчитать победу в раунде' },
      { effect: '__remove__', label: '✕', title: 'Удалить игрока с арены', danger: true }
    ];
    for (const a of acts) {
      const b = element('button', a.label, a.danger ? 'mini-grant-btn is-danger' : 'mini-grant-btn');
      b.type = 'button';
      b.title = a.title;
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
    const tag = element('span', gift.enabled ? effects.get(gift.effect)?.label || gift.effect : 'Выключен', `gift-tag${gift.enabled ? '' : ' off'}`);
    meta.append(tag, ` ${number.format(gift.coins)} мон.`, gift.tiktokId ? ` · ID ${gift.tiktokId}` : '');
    details.append(element('p', gift.name, 'gift-title'), meta);
    if (gift.description) details.append(element('p', gift.description, 'gift-description'));
    const edit = element('button', 'Править', 'button');
    edit.type = 'button';
    edit.dataset.giftId = gift.id;
    edit.setAttribute('aria-label', `Изменить подарок «${gift.name}»`);
    card.append(imageTile(safeImage(gift.image)), details, edit);
    return card;
  });
  list.replaceChildren(...cards);
  if (focusedId) [...list.querySelectorAll('button')].find((button) => button.dataset.giftId === focusedId)?.focus({ preventScroll: true });
  $('gift-count').textContent = query ? `${matches.length} из ${config.gifts.length}` : `В каталоге: ${config.gifts.length}`;
  $('gift-empty').hidden = matches.length > 0;
  $('gift-empty').textContent = query ? 'Ничего не найдено. Попробуйте другое название или ID.' : 'Добавьте подарок вручную или импортируйте каталог.';
}

function renderGiftSelect() {
  const previous = giftSelect.value;
  const options = config.gifts.map((gift) => new Option(`${gift.name}${gift.enabled ? '' : ' (выключен)'}`, gift.id));
  giftSelect.replaceChildren(...(options.length ? options : [new Option('Нет подарков', '')]));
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

function renderSettings() {
  const values = config.settings;
  for (const input of settingsInputs) {
    if (drafts.has(input.name) && fieldValue(input) === values[input.name]) drafts.delete(input.name);
    if (!drafts.has(input.name)) setField(input, values[input.name]);
  }
  $('demo-join').textContent = values.joinCommand;
  renderSettingsNote();
}

function renderSettingsNote() {
  $('settings-note').textContent = drafts.size ? 'Есть несохранённые правки' : 'Сохранено';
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
  const label = entry.source === 'live' ? 'Эфир' : entry.source === 'demo' ? 'Демо' : 'Сервер';
  row.append(stamp, element('span', label, `log-label ${entry.source}`), element('span', entry.message, entry.level === 'error' ? 'is-error' : ''));
  return row;
}

function renderLog() {
  const entries = logs.filter((entry) => logFilter === 'all' || entry.source === logFilter);
  $('log-list').replaceChildren(...entries.map(logRow));
  $('log-list').hidden = entries.length === 0;
  $('log-empty').hidden = entries.length > 0;
  $('log-empty').textContent = logFilter === 'all' ? 'Событий пока нет.' : 'Для этого фильтра пока нет событий.';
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

function onTikTok(event, at) {
  if (!event) return;
  const source = event.source === 'tikfinity' ? 'live' : event.source === 'demo' ? 'demo' : 'system';
  if (source === 'live') {
    lastLiveAt = at || Date.now();
    liveCount++;
    $('live-events').textContent = `Получено: ${number.format(liveCount)}`;
    $('live-detail').textContent = `Последнее в ${time.format(lastLiveAt)}`;
  }
  const name = event.user?.name || 'Гость';
  let message;
  switch (event.type) {
    case 'chat': message = `${name}: ${event.text}`; break;
    case 'like': message = `${name}: +${event.count} лайков`; break;
    case 'gift':
      if (event.final === false) return;
      message = `${name}: ${event.gift?.name || 'подарок'} ×${event.count}`;
      break;
    case 'viewers': message = `Зрителей: ${event.count}`; break;
    case 'liveStatus': message = event.live ? 'Эфир начался' : 'Эфир завершён'; break;
    case 'member': message = `${name} вошёл в эфир`; break;
    case 'follow': message = `${name} подписался`; break;
    case 'share': message = `${name} поделился эфиром`; break;
    case 'subscribe': message = `${name} оформил подписку`; break;
    default: return;
  }
  appendLog({ source, message, at: at || Date.now() });
}

function updateSocket(status) {
  tikfinity = status;
  statusVersion++;
  renderConnection();
}

const stream = new EventSource('/api/events');
stream.addEventListener('error', () => {
  connected = false;
  badge('panel-status', 'Связь потеряна · повтор…', 'error');
  renderConnection();
  renderRound();
});
stream.addEventListener('message', ({ data }) => {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  switch (msg.type) {
    case 'hello':
      if (!config) {
        logs = (msg.logs || []).filter((entry) => entry.level !== 'gift').slice(-80).reverse().map((entry) => ({ ...entry, source: 'system' }));
        renderLog();
      }
      connected = true;
      effects.clear();
      for (const effect of msg.effects || []) effects.set(effect.id, effect);
      badge('panel-status', 'Локальный сервер на связи', 'ok');
      applyConfig(msg.config, true);
      updateSocket(msg.tikfinity);
      game = msg.gameState;
      renderRound();
      break;
    case 'config': applyConfig(msg.config); break;
    case 'status': updateSocket(msg.tikfinity); break;
    case 'gameState': game = msg.state; renderRound(); break;
    case 'tiktok': onTikTok(msg.event, msg.at); break;
    case 'log':
      if (msg.level !== 'gift') appendLog({ ...msg, source: 'system' });
      break;
    default: break;
  }
});

$('copy-overlay').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(overlayUrl);
    notice('Ссылка на оверлей скопирована.');
  } catch {
    window.prompt('Скопируйте ссылку на оверлей:', overlayUrl);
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
  run(name.startsWith('poll') ? 'poll' : 'round', async () => {
    await command(name, payload);
    notice(roundAvailable() ? 'Команда отправлена.' : 'Команда отправлена, но оверлей не на связи.');
  });
}

$('round-toggle').addEventListener('click', () => sendCommand(roundAvailable() && roundPaused() ? 'start' : 'pause'));
for (const button of commandButtons) {
  button.addEventListener('click', () => {
    const name = button.dataset.command;
    if (name === 'reset' && !window.confirm('Сбросить игру? Прогресс текущей игры будет потерян.')) return;
    sendCommand(name, name === 'pollShow' ? { options: presets.map(({ settings, ...preset }) => preset) } : {});
  });
}

function demo(kind, name, extra) {
  return api('/demo', 'POST', { kind, name, ...extra });
}

function sendDemo(kind, extra) {
  const input = $('demo-name');
  if (!input.reportValidity()) return;
  const name = input.value.trim();
  if (!name) { notice('Укажите имя демо-игрока.', true); input.focus(); return; }
  run('demo', async () => {
    await demo(kind, name, extra);
    notice(`Демо-событие отправлено: ${name}.`);
  });
}

$('demo-join').addEventListener('click', () => sendDemo('chat', { text: config.settings.joinCommand }));
$('demo-like').addEventListener('click', () => sendDemo('likes', { count: 25 }));
$('demo-send').addEventListener('click', () => {
  const count = $('demo-count');
  if (getGift(giftSelect.value) && count.reportValidity()) sendDemo('gift', { giftId: giftSelect.value, count: count.valueAsNumber });
});

async function putSettings(settings) {
  const result = await api('/settings', 'PUT', { settings });
  applyConfig(result.config);
}

presetSelect.replaceChildren(...presets.map((preset) => new Option(preset.label, preset.id)));
function updatePreset() {
  $('preset-detail').textContent = presets.find((preset) => preset.id === presetSelect.value).description;
}
presetSelect.addEventListener('change', updatePreset);
updatePreset();

$('poll-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const { settings, ...result } = presets.find((preset) => preset.id === presetSelect.value);
  run('poll', async () => {
    await putSettings(settings);
    try {
      await command('pollResult', result);
    } catch (error) {
      throw new Error(`Пресет сохранён, но итог не отправлен. ${error.message}`);
    }
    notice(`Пресет «${result.label}» применён. ${roundAvailable() ? 'Итог отправлен в оверлей.' : 'Оверлей не на связи.'}`);
  });
});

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
    notice('Настройки сохранены.');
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
    container.append(element('p', giftDirectory.length ? 'Ничего не найдено' : 'Загрузка списка TikTok…', 'hint'));
    return;
  }
  for (const g of list) {
    const btn = element('button', null, 'gift-picker-item');
    btn.type = 'button';
    btn.title = `${g.name} · ${number.format(g.coins)} мон. · ID ${g.tiktokId}`;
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
      giftMessage(`Выбран «${g.name}» (ID ${g.tiktokId}, ${number.format(g.coins)} мон.). Выберите эффект и сохраните.`);
    });
    container.append(btn);
  }
}

function openGift(gift, trigger) {
  savedGift = gift || null;
  dialogTrigger = trigger;
  giftForm.reset();
  const values = gift || { coins: 1, effect: 'ball', enabled: true };
  giftFields.effect.replaceChildren(...[...effects.values()].map(({ id, label }) => new Option(label, id)));
  for (const key of ['name', 'tiktokId', 'coins', 'effect', 'description', 'image', 'enabled']) setField(giftFields[key], values[key]);
  $('gift-editor-title').textContent = gift ? 'Изменить подарок' : 'Добавить подарок';
  $('gift-editor-id').textContent = gift ? `ID в каталоге: ${gift.id}` : '';
  $('gift-editor-id').hidden = !gift;
  $('gift-test').hidden = !gift;
  $('gift-test').title = gift?.enabled ? 'Отправить сохранённый подарок от имени «Тест подарка»' : 'Сначала включите и сохраните подарок';
  if ($('gift-picker-search')) $('gift-picker-search').value = '';
  giftMessage('');
  updatePreview();
  renderControls();
  dialog.showModal();
  ensureGiftDirectory().then(renderGiftPicker);
}

function verifiedImageFile(file) {
  if (file.size > 900 * 1024) throw new Error('Выберите картинку до 900 КБ.');
  if (!/^image\/(?:png|jpeg|webp|gif)$/i.test(file.type)) throw new Error('Выберите PNG, JPG, WEBP или GIF.');
}

function fileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', () => reject(new Error('Не удалось прочитать картинку.')), { once: true });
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
    if (original && !getGift(original.id)) throw new Error('Подарок больше не найден. Откройте каталог заново.');
    if (!values.name) throw new Error('Укажите название подарка.');
    const normalizedName = values.name.replace(/\s+/g, ' ').toLowerCase();
    if ((!original || values.name !== original.name) && config.gifts.some((gift) => gift.id !== original?.id && gift.name.toLowerCase() === normalizedName)) {
      throw new Error('Подарок с таким названием уже есть. Откройте его для редактирования.');
    }
    if (values.tiktokId && values.tiktokId !== original?.tiktokId && config.gifts.some((gift) => gift.id !== original?.id && gift.tiktokId === values.tiktokId)) {
      throw new Error('Подарок с таким ID TikTok уже есть.');
    }
    if (file) {
      verifiedImageFile(file);
      const { url } = await api('/upload', 'POST', { dataUrl: await fileAsDataUrl(file) });
      values.image = giftFields.image.value = url;
      $('gift-file').value = '';
      updatePreview();
    } else if (values.image && !safeImage(values.image)) {
      throw new Error('Укажите HTTPS-ссылку или путь /uploads/… либо /assets/…');
    }
    const patch = original ? Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== original[key])) : values;
    if (Object.keys(patch).length) {
      const result = await api(original ? `/gifts/${encodeURIComponent(original.id)}` : '/gifts', original ? 'PATCH' : 'POST', patch);
      applyConfig(result.config);
    }
    dialog.close();
    notice('Подарок сохранён.');
  }, giftMessage);
});

$('gift-test').addEventListener('click', () => {
  const gift = savedGift && getGift(savedGift.id);
  if (!gift?.enabled) return;
  const name = 'Тест подарка';
  run('gift', async () => {
    await demo('chat', name, { text: config.settings.joinCommand });
    await demo('gift', name, { giftId: gift.id, count: 1 });
    giftMessage(`Подарок «${gift.name}» отправлен от имени «${name}».`);
  }, giftMessage);
});

$('live-players-list')?.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-effect]');
  if (!btn) return;
  const playerId = Number(btn.dataset.playerId);
  const playerName = btn.dataset.playerName || 'Игрок';
  const effect = btn.dataset.effect;
  run('round', async () => {
    if (effect === '__remove__') {
      await command('removePlayer', { playerId });
      notice(`Игрок ${playerName} удалён с арены.`);
      return;
    }
    await command('grantEffect', { playerId, effect, count: 1 });
    notice(`Выдан эффект «${effects.get(effect)?.label || effect}» игроку ${playerName}.`);
  });
});

$('apply-balanced-gifts').addEventListener('click', () => {
  run('import', async () => {
    const result = await api('/gifts/apply-balanced', 'POST', {});
    applyConfig(result.config);
    notice('Настроены подарки: 1 / 10 / 30 / 100 / 200 / 400 / 1000 монет (+ эквиваленты).');
  });
});

$('load-popular-gifts').addEventListener('click', () => {
  run('import', async () => {
    const result = await api('/gifts/load-popular', 'POST', {});
    applyConfig(result.config);
    notice(`Загружен список популярных подарков TikTok (${result.added} шт.) с ID и иконками.`);
  });
});

$('import-button').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  run('import', async () => {
    if (file.size > 1024 * 1024) throw new Error('Выберите JSON до 1 МБ.');
    let raw;
    try { raw = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch { throw new Error('Не удалось прочитать JSON-файл.'); }
    const entries = Array.isArray(raw) ? raw : raw?.gifts;
    if (!Array.isArray(entries) || !entries.length || entries.length > 250) throw new Error('Нужен массив подарков или объект с полем gifts (1–250 записей).');
    const gifts = entries.map((item, index) => {
      const tiktokId = typeof item?.tiktokId === 'number' ? String(item.tiktokId) : item?.tiktokId;
      const name = item?.name;
      const coins = item?.coins ?? 0;
      const image = item?.image ?? '';
      if (typeof name !== 'string' || !name.trim() || (tiktokId != null && typeof tiktokId !== 'string') || !Number.isInteger(coins) || coins < 0 || coins > 10000000 || typeof image !== 'string') {
        throw new Error(`Запись № ${index + 1}: проверьте tiktokId, name, coins и image.`);
      }
      return { tiktokId: tiktokId?.trim() || '', name: name.trim(), coins, image: image.trim() };
    });
    try {
      const result = await api('/gifts/import', 'POST', { gifts });
      applyConfig(result.config);
      notice('Каталог импортирован.');
    } catch (error) {
      if (error.status === 404) throw new Error('Эта версия сервера не поддерживает импорт каталога.');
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
