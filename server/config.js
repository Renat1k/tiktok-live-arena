'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EFFECTS = require('../shared/effects.json');
const EFFECT_IDS = new Set(EFFECTS.map((effect) => effect.id));
const EFFECT_BY_ID = new Map(EFFECTS.map((effect) => [effect.id, effect]));

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = process.env.ARENA_DATA_DIR
  ? path.resolve(process.env.ARENA_DATA_DIR)
  : path.join(ROOT_DIR, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const CONFIG_VERSION = 2;
const MAX_GIFTS = 250;
const MAX_COINS = 10000000;

const DEFAULT_SETTINGS = {
  roundSeconds: 300,
  gridCols: 27,
  gridRows: 40,
  speed: 1,
  sound: false,
  likesToJoin: 200,
  joinViaLikes: true,
  giftAutoJoin: true,
  joinCommand: '!join',
  maxPlayers: 24,
  showcaseCount: 7,
  showcaseRotateSec: 6,
  chatHeight: 300,
  showCoins: true,
  giftAlerts: true,
  autoNextRoundSec: 10,
  showJoinHint: true
};

const SEED_GIFTS = [
  {
    id: 'rose',
    name: 'Rose',
    coins: 1,
    image: 'https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/eba3a9bb85c33e017f3648eaf88d7189~tplv-obj.png',
    effect: 'ball',
    description: '+1 шар на 45 секунд',
    enabled: true,
    auto: false,
    tiktokId: '',
    imageAuto: true,
    lastSeenAt: 0,
    createdAt: 0
  },
  {
    id: 'doughnut',
    name: 'Doughnut',
    coins: 30,
    image: 'https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/4e7ad6bdf0a1d860c538f38026d4e812~tplv-obj.png',
    effect: 'speed',
    description: 'Ускоряет шары игрока вдвое на 12 секунд',
    enabled: true,
    auto: false,
    tiktokId: '',
    imageAuto: true,
    lastSeenAt: 0,
    createdAt: 0
  },
  {
    id: 'lion',
    name: 'Lion',
    coins: 29999,
    image: 'https://p16-webcast.tiktokcdn.com/img/maliva/webcast-va/4fb89af2082a290b37d704e20f4fe729~tplv-obj.png',
    effect: 'steal',
    description: 'Переносит до 24 клеток лидера игроку',
    enabled: true,
    auto: false,
    tiktokId: '',
    imageAuto: true,
    lastSeenAt: 0,
    createdAt: 0
  }
];

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanText(value, maxLength, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, maxLength) : fallback;
}

function safeImageUrl(value) {
  const url = typeof value === 'string' ? value.trim() : '';
  if (!url || url.length > 1500 || /[\s\x00-\x1f\x7f\\]/.test(url)) return '';
  if (/^https:\/\/[^/]/i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname && !parsed.username && !parsed.password) return url;
    } catch {}
  }
  if ((/^\/uploads\/[a-z0-9._-]+$/i.test(url) || /^\/assets\/[a-z0-9._/-]+$/i.test(url)) &&
      !url.split('/').some((part) => part === '..' || part === '.')) return url;
  return '';
}

function cleanTikTokId(value, maxLength = 40) {
  if (Number.isSafeInteger(value) && value >= 0) value = String(value);
  return cleanText(value, maxLength);
}

function matchGift(gifts, tiktokId, name) {
  const exact = tiktokId && gifts.find((gift) => gift.tiktokId === tiktokId);
  if (exact || !name) return { gift: exact || null, ambiguous: false };
  const key = name.toLowerCase();
  const matches = gifts.filter((gift) => (!tiktokId || !gift.tiktokId) && gift.name.toLowerCase() === key);
  return { gift: matches.length === 1 ? matches[0] : null, ambiguous: matches.length > 1 };
}

function inputError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function validateCatalogGift(item, index) {
  const invalid = () => inputError(`Запись № ${index + 1}: проверьте tiktokId, name, coins и image.`);
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
  const { tiktokId = '', name, coins = 0, image = '' } = item;
  if (!(typeof tiktokId === 'string' || (Number.isSafeInteger(tiktokId) && tiktokId >= 0)) ||
      typeof name !== 'string' || !Number.isInteger(coins) || coins < 0 || coins > MAX_COINS ||
      typeof image !== 'string') throw invalid();
  const idText = String(tiktokId).trim();
  const nameText = cleanText(name, 41);
  const imageUrl = safeImageUrl(image);
  if (idText.length > 40 || /[\s\x00-\x1f\x7f]/.test(idText) ||
      !nameText || nameText.length > 40 || /[\x00-\x1f\x7f]/.test(nameText) ||
      (image.trim() && !imageUrl)) throw invalid();
  return { tiktokId: idText, name: nameText, coins, image: imageUrl };
}

function normalizeJoinCommand(value) {
  const text = cleanText(value, 24, '!join').replace(/^!+/, '');
  return `!${text || 'join'}`.toLowerCase();
}

function sanitizeSettings(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const settings = {};
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    if (typeof fallback === 'boolean') {
      settings[key] = typeof source[key] === 'boolean' ? source[key] : fallback;
    } else if (typeof fallback === 'number') {
      settings[key] = typeof source[key] === 'number' && Number.isFinite(source[key])
        ? source[key]
        : fallback;
    } else {
      settings[key] = typeof source[key] === 'string' ? source[key] : fallback;
    }
  }

  settings.roundSeconds = clampInt(settings.roundSeconds, 30, 3600, DEFAULT_SETTINGS.roundSeconds);
  settings.gridCols = clampInt(settings.gridCols, 14, 60, DEFAULT_SETTINGS.gridCols);
  settings.gridRows = clampInt(settings.gridRows, 18, 80, DEFAULT_SETTINGS.gridRows);
  settings.speed = clampNumber(settings.speed, 0.5, 2.5, DEFAULT_SETTINGS.speed);
  settings.likesToJoin = clampInt(settings.likesToJoin, 0, 100000, DEFAULT_SETTINGS.likesToJoin);
  settings.maxPlayers = clampInt(settings.maxPlayers, 2, 60, DEFAULT_SETTINGS.maxPlayers);
  settings.showcaseCount = clampInt(settings.showcaseCount, 1, 8, DEFAULT_SETTINGS.showcaseCount);
  settings.showcaseRotateSec = clampInt(settings.showcaseRotateSec, 2, 60, DEFAULT_SETTINGS.showcaseRotateSec);
  settings.chatHeight = Math.min(560, Math.max(120, Math.trunc(settings.chatHeight)));
  settings.autoNextRoundSec = clampInt(settings.autoNextRoundSec, 3, 60, DEFAULT_SETTINGS.autoNextRoundSec);
  settings.joinCommand = normalizeJoinCommand(settings.joinCommand);

  return settings;
}

function defaultEffectForCoins(coins) {
  const value = Number(coins) || 0;
  if (value >= 20000) return 'steal';
  if (value >= 5000) return 'bomb';
  if (value >= 1000) return 'mega';
  if (value >= 200) return 'lightning';
  if (value >= 50) return 'rain';
  if (value >= 10) return 'speed';
  return 'ball';
}

function defaultDescriptionForEffect(effectId) {
  const effect = EFFECT_BY_ID.get(effectId);
  return effect ? effect.description.slice(0, 120) : '';
}

function sanitizeGift(input, { keepId = true } = {}) {
  const source = input && typeof input === 'object' ? input : {};
  let id = keepId ? cleanText(source.id, 64, '') : '';
  if (!id) id = `gift-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  id = id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || `gift-${Date.now().toString(36)}`;

  const effect = EFFECT_IDS.has(source.effect) ? source.effect
    : source.effect === null || source.effect === '' ? null : defaultEffectForCoins(source.coins);
  const name = cleanText(source.name, 40, 'Подарок');
  const image = safeImageUrl(source.image);
  const tiktokId = cleanTikTokId(source.tiktokId);

  return {
    id,
    name,
    coins: clampInt(source.coins, 0, MAX_COINS, 0),
    image,
    effect,
    description: cleanText(source.description, 120, defaultDescriptionForEffect(effect)),
    enabled: effect !== null && source.enabled !== false,
    auto: source.auto === true,
    tiktokId,
    imageAuto: Boolean(image) && source.imageAuto === true,
    lastSeenAt: clampInt(source.lastSeenAt, 0, Number.MAX_SAFE_INTEGER, 0),
    createdAt: clampInt(source.createdAt, 0, Number.MAX_SAFE_INTEGER, Date.now())
  };
}

function uniqueById(gifts) {
  const seen = new Set();
  const result = [];
  for (const raw of gifts) {
    const gift = sanitizeGift(raw);
    if (seen.has(gift.id)) {
      gift.id = `${gift.id}-${crypto.randomBytes(2).toString('hex')}`;
    }
    seen.add(gift.id);
    result.push(gift);
  }
  return result.slice(0, MAX_GIFTS);
}

function createDefaultConfig() {
  return {
    version: CONFIG_VERSION,
    revision: 1,
    settings: sanitizeSettings(DEFAULT_SETTINGS),
    gifts: uniqueById(SEED_GIFTS.map((gift) => ({ ...gift, createdAt: Date.now() })))
  };
}

function isLegacyConfig(source) {
  return (source.version ?? 1) < CONFIG_VERSION;
}

function sanitizeConfig(input) {
  const source = input && typeof input === 'object' ? input : {};
  const gifts = Array.isArray(source.gifts) ? uniqueById(source.gifts) : [];
  const settings = sanitizeSettings(source.settings);
  if (isLegacyConfig(source) && source.settings?.likesToJoin === 100) {
    settings.likesToJoin = DEFAULT_SETTINGS.likesToJoin;
  }
  if (isLegacyConfig(source) && settings.gridCols === 28 && settings.gridRows === 30) {
    settings.gridCols = DEFAULT_SETTINGS.gridCols;
    settings.gridRows = DEFAULT_SETTINGS.gridRows;
  }
  return {
    version: CONFIG_VERSION,
    revision: clampInt(source.revision, 0, Number.MAX_SAFE_INTEGER, 1),
    settings,
    gifts
  };
}

class ConfigStore {
  constructor() {
    ensureDirs();
    this.config = createDefaultConfig();
    this.load();
  }

  load() {
    if (!fs.existsSync(CONFIG_PATH)) {
      this.save();
      return;
    }

    let migrated = false;
    try {
      const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const sanitized = sanitizeConfig(parsed);
      if (!Array.isArray(parsed.gifts)) sanitized.gifts = [];
      this.config = sanitized;
      this.config.revision = Math.max(1, sanitized.revision);
      migrated = isLegacyConfig(parsed);
    } catch {
      const backup = `${CONFIG_PATH}.broken-${Date.now()}`;
      try { fs.copyFileSync(CONFIG_PATH, backup); } catch {}
      console.warn('[config] Could not read config.json. Using defaults.');
      this.config = createDefaultConfig();
      this.save();
    }
    if (migrated) this.save();
  }

  save(config = this.config) {
    ensureDirs();
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_PATH);
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.config));
  }

  bump() {
    this.config.revision = (this.config.revision || 0) + 1;
    try {
      this.save();
    } catch (error) {
      try { this.load(); } catch {}
      throw error;
    }
    return this.snapshot();
  }

  commitGifts(gifts) {
    const next = { ...this.config, gifts, revision: this.config.revision + 1 };
    this.save(next);
    this.config = next;
  }

  updateSettings(patch) {
    this.config.settings = sanitizeSettings({ ...this.config.settings, ...(patch || {}) });
    return this.bump();
  }

  findGift(id) {
    return this.config.gifts.find((gift) => gift.id === id) || null;
  }

  addGift(input) {
    const name = cleanText(input && input.name, 40, '');
    if (!name) throw inputError('Укажи название подарка');
    const tiktokId = cleanTikTokId(input.tiktokId);
    const { gift: existing, ambiguous } = matchGift(this.config.gifts, tiktokId, name);
    if (ambiguous) throw inputError('Укажи ID TikTok: подарков с таким названием несколько', 409);
    if (existing) {
      return this.updateGift(existing.id, { ...input, name, tiktokId: tiktokId || existing.tiktokId });
    }

    if (this.config.gifts.length >= MAX_GIFTS) {
      throw inputError('В каталоге уже 250 подарков — удали лишние', 409);
    }

    const effect = EFFECT_IDS.has(input.effect)
      ? input.effect
      : defaultEffectForCoins(input.coins);
    const gift = sanitizeGift({
      ...input,
      id: '',
      name,
      effect,
      description: input.description || defaultDescriptionForEffect(effect),
      auto: false,
      imageAuto: false,
      createdAt: Date.now()
    }, { keepId: false });
    this.config.gifts.push(gift);
    this.bump();
    return gift;
  }

  updateGift(id, patch) {
    const gift = this.findGift(id);
    if (!gift) throw inputError('Подарок не найден', 404);
    if (patch?.effect != null && patch.effect !== '' && !EFFECT_IDS.has(patch.effect)) {
      throw inputError('Неизвестный эффект подарка');
    }
    const next = sanitizeGift({ ...gift, ...(patch || {}), id });
    if (next.tiktokId && this.config.gifts.some((item) => item !== gift && item.tiktokId === next.tiktokId)) {
      throw inputError('Подарок с таким ID TikTok уже есть', 409);
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'image')) {
      next.imageAuto = false;
    }
    Object.assign(gift, next);
    this.bump();
    return gift;
  }

  removeGift(id) {
    const before = this.config.gifts.length;
    this.config.gifts = this.config.gifts.filter((gift) => gift.id !== id);
    if (this.config.gifts.length !== before) this.bump();
    return this.config.gifts.length !== before;
  }

  importConfig(input) {
    const sanitized = sanitizeConfig(input);
    sanitized.revision = (this.config.revision || 0) + 1;
    const previous = this.config;
    this.config = sanitized;
    try {
      this.save();
    } catch (error) {
      this.config = previous;
      throw error;
    }
    return this.snapshot();
  }

  importGifts(entries) {
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_GIFTS) {
      throw inputError('Нужен массив gifts из 1–250 записей.');
    }
    const incoming = Array.from(entries, validateCatalogGift);
    const gifts = this.config.gifts.slice();
    const seen = new Set();
    for (const item of incoming) {
      const { gift, ambiguous } = matchGift(gifts, item.tiktokId, item.name);
      if (ambiguous) throw inputError('Укажи ID TikTok: подарков с таким названием несколько', 409);
      if (gift) {
        if (seen.has(gift.id)) throw inputError('Повторяющийся подарок в импорте.');
        const next = { ...gift, name: item.name, coins: item.coins, tiktokId: item.tiktokId || gift.tiktokId };
        if (item.image && (!gift.image || gift.imageAuto)) {
          next.image = item.image;
          next.imageAuto = true;
        }
        gifts[gifts.indexOf(gift)] = next;
        seen.add(gift.id);
      } else {
        if (gifts.length >= MAX_GIFTS) throw inputError('В каталоге не может быть больше 250 подарков.', 409);
        const created = sanitizeGift({ ...item, enabled: false, effect: null, imageAuto: Boolean(item.image) });
        gifts.push(created);
        seen.add(created.id);
      }
    }
    this.commitGifts(gifts);
    return this.snapshot();
  }

  ensureGiftFromEvent(eventGift) {
    if (!eventGift) return null;
    const name = cleanText(eventGift.name, 40);
    const tiktokId = cleanTikTokId(eventGift.tiktokId);
    if (!name && !tiktokId) return null;
    const coins = clampInt(eventGift.coins, 0, MAX_COINS, 0);
    const image = safeImageUrl(eventGift.image);
    const { gift, ambiguous } = matchGift(this.config.gifts, tiktokId, name);
    if (ambiguous) return null;

    if (gift) {
      const next = { ...gift, tiktokId: gift.tiktokId || tiktokId, coins: coins || gift.coins, lastSeenAt: Date.now() };
      if (image && (!gift.image || gift.imageAuto)) {
        next.image = image;
        next.imageAuto = true;
      }
      if (next.tiktokId !== gift.tiktokId || next.coins !== gift.coins || next.image !== gift.image) {
        this.commitGifts(this.config.gifts.map((item) => item === gift ? next : item));
        return next;
      }
      gift.lastSeenAt = next.lastSeenAt;
      return gift;
    }

    if (this.config.gifts.length >= MAX_GIFTS) return null;
    const created = sanitizeGift({
      name,
      coins,
      image,
      effect: null,
      enabled: false,
      auto: true,
      tiktokId,
      imageAuto: Boolean(image),
      lastSeenAt: Date.now(),
      createdAt: Date.now()
    }, { keepId: false });
    this.commitGifts([...this.config.gifts, created]);
    return created;
  }

  findGiftForEvent(eventGift) {
    if (!eventGift) return null;
    const tiktokId = cleanTikTokId(eventGift.tiktokId);
    const name = cleanText(eventGift.name, 40);
    return matchGift(this.config.gifts, tiktokId, name).gift;
  }

  findEquivalentGiftByCoins(coins) {
    const value = clampInt(coins, 0, MAX_COINS, 0);
    if (value <= 0) return null;
    const tol = value <= 1 ? 0 : value <= 105 ? 1 : value <= 250 ? 2 : 5;
    let best = null;
    let bestDiff = Infinity;
    for (const gift of this.config.gifts) {
      if (!gift.enabled || !gift.effect || gift.coins <= 0) continue;
      const diff = Math.abs(gift.coins - value);
      if (diff <= tol && diff < bestDiff) {
        best = gift;
        bestDiff = diff;
      }
    }
    return best;
  }

  applyBalancedPreset(directoryGifts) {
    const byId = new Map((directoryGifts || []).map((g) => [String(g.tiktokId), g]));
    const tiers = [
      { id: 'rose', tiktokId: '5655', name: 'Rose', coins: 1, effect: 'ball', description: '+1 шар на 20 секунд (и любой подарок за 1 монету)' },
      { id: 'lollipop', tiktokId: '5657', name: 'Lollipop', coins: 10, effect: 'multiball', description: '+3 шара на 20 секунд (9–11 монет)' },
      { id: 'doughnut', tiktokId: '5879', name: 'Doughnut', coins: 30, effect: 'speed', description: 'Скорость ×2 на 12 секунд (29–31 монета)' },
      { id: 'confetti', tiktokId: '5585', name: 'Confetti', coins: 100, effect: 'lightning', description: 'Молния +12 клеток (99–101 монета)' },
      { id: 'hearts', tiktokId: '5586', name: 'Hearts', coins: 199, effect: 'mega', description: 'Мега-шар на 60 секунд (198–202 монеты)' },
      { id: 'necklace', tiktokId: '5662', name: 'Necklace', coins: 400, effect: 'bomb', description: 'Бомба 5×5 по лидеру (395–405 монет)' },
      { id: 'team-crown', tiktokId: '6182', name: 'Team Crown', coins: 1000, effect: 'win', description: 'Мгновенная победа в раунде (995–1005 монет)' }
    ];

    const gifts = this.config.gifts.slice();
    // Disable old starter Lion (29,999) so the showcase highlights the 1–1000 coin ladder cleanly
    for (let i = 0; i < gifts.length; i++) {
      if (gifts[i].id === 'lion') gifts[i] = { ...gifts[i], enabled: false };
    }

    for (const tier of tiers) {
      const ref = byId.get(tier.tiktokId);
      const image = ref?.image || '';
      const existingIdx = gifts.findIndex((g) =>
        g.id === tier.id ||
        (g.tiktokId && g.tiktokId === tier.tiktokId) ||
        g.name.toLowerCase() === tier.name.toLowerCase()
      );
      const entry = sanitizeGift({
        id: existingIdx >= 0 ? gifts[existingIdx].id : tier.id,
        tiktokId: tier.tiktokId,
        name: tier.name,
        coins: tier.coins,
        image: image || (existingIdx >= 0 ? gifts[existingIdx].image : ''),
        effect: tier.effect,
        description: tier.description,
        enabled: true,
        auto: false,
        imageAuto: true
      });
      if (existingIdx >= 0) gifts[existingIdx] = entry;
      else gifts.push(entry);
    }

    this.commitGifts(gifts);
    return this.snapshot();
  }
}

module.exports = {
  ConfigStore,
  EFFECTS,
  EFFECT_IDS,
  EFFECT_BY_ID,
  DEFAULT_SETTINGS,
  SEED_GIFTS,
  DATA_DIR,
  UPLOADS_DIR,
  CONFIG_PATH,
  sanitizeConfig,
  sanitizeSettings,
  sanitizeGift,
  safeImageUrl,
  cleanText,
  defaultEffectForCoins,
  defaultDescriptionForEffect
};
