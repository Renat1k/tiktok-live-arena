// ============================================================
// TikTok Live — Territory Arena Prototype v3
// ============================================================

const DEMO_NAMES = [
  'Alex', 'Kate', 'Max', 'Dima', 'Liza', 'Sasha', 'Vlad', 'Mila',
  'Artem', 'Nika', 'Igor', 'Vika', 'Timur', 'Anya', 'Roman', 'Olya',
  'Gleb', 'Eva', 'Denis', 'Kira', 'Mark', 'Sofa', 'Nazar', 'Yana'
];

const AVATAR_EMOJIS = [
  '😎', '🦊', '🐱', '🐼', '🦁', '🐸', '🐵', '🦄',
  '🤖', '👽', '👻', '🥷', '🧙', '🧛', '🤠', '😈',
  '🐯', '🐻', '🐨', '🐙', '🦖', '🐝', '🦅', '🐺'
];

const PLAYER_PALETTE = [
  '#ff4d6d', '#00bbf9', '#00f5d4', '#fee440', '#9b5de5', '#f15bb5',
  '#ff9f1c', '#2ec4b6', '#8ac926', '#ff595e', '#3a86ff', '#fb5607',
  '#06d6a0', '#c77dff', '#ffbe0b', '#4cc9f0', '#f72585', '#72efdd'
];

const GAME_MODES = {
  arcade: { id: 'arcade', label: 'Аркада', desc: 'Каждый сам за себя' }
};

// Constants
const MIN_SURVIVE_CELLS = 1;
const EXTRA_BALL_TTL_MS = 20000;      // Extra normal ball (1-coin gift) lives 20s
const LIKE_BALL_TTL_MS = 10000;       // Extra ball from 200 likes lives 10s
const BIG_BALL_TTL_MS = 60000;        // Big ball lives 60s
const LEADER_BONUS_HOLD_SEC = 10;     // Hold #1 (>=40% map) for 10s -> +1 bonus ball
const LEADER_MIN_TERRITORY_PCT = 0.4; // Must own at least 40% of arena to become Leader
const PICKUP_SPAWN_INTERVAL_MS = 18000;
const MAX_PICKUPS_ON_MAP = 3;

function createDemoAvatarUrl(emoji, bgColor) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
    <defs>
      <radialGradient id="g" cx="35%" cy="30%" r="75%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0.28"/>
      </radialGradient>
    </defs>
    <rect width="96" height="96" rx="48" fill="${bgColor}"/>
    <rect width="96" height="96" rx="48" fill="url(#g)"/>
    <text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" font-size="50">${emoji}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

class SoundFX {
  constructor() {
    this.enabled = false;
    this.voiceEnabled = false;
    this.ctx = null;
    this.lastSpeakAt = 0;
  }

  ensureCtx() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  playTone(freq, duration = 0.06, type = 'sine', volume = 0.05) {
    if (!this.enabled) return;
    this.ensureCtx();
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
    gain.gain.setValueAtTime(volume, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + duration);
  }

  capture() { this.playTone(300 + Math.random() * 220, 0.035, 'triangle', 0.03); }
  bigCapture() { this.playTone(155, 0.09, 'sawtooth', 0.055); }
  ballBounce() { this.playTone(480, 0.03, 'sine', 0.025); }
  pickup() {
    this.playTone(620, 0.07, 'sine', 0.06);
    setTimeout(() => this.playTone(920, 0.1, 'sine', 0.06), 60);
  }
  bomb() {
    this.playTone(120, 0.22, 'sawtooth', 0.09);
    setTimeout(() => this.playTone(70, 0.28, 'triangle', 0.09), 70);
  }
  freeze() {
    this.playTone(880, 0.12, 'sine', 0.06);
    setTimeout(() => this.playTone(1180, 0.18, 'sine', 0.05), 80);
  }
  join() {
    this.playTone(520, 0.08, 'sine', 0.06);
    setTimeout(() => this.playTone(720, 0.1, 'sine', 0.06), 60);
  }
  gift() {
    this.playTone(660, 0.08, 'sine', 0.07);
    setTimeout(() => this.playTone(880, 0.12, 'sine', 0.07), 70);
  }
  elim() {
    this.playTone(250, 0.12, 'sawtooth', 0.07);
    setTimeout(() => this.playTone(140, 0.22, 'sawtooth', 0.07), 90);
  }
  win() {
    [523, 659, 784, 1046].forEach((f, i) => {
      setTimeout(() => this.playTone(f, 0.18, 'triangle', 0.08), i * 95);
    });
  }

  speak(text, priority = false) {
    if (!this.voiceEnabled || !('speechSynthesis' in window)) return;
    const now = performance.now();
    if (!priority && now - this.lastSpeakAt < 1800) return;
    if (priority) window.speechSynthesis.cancel();
    this.lastSpeakAt = now;

    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = 1.12;
    utter.pitch = 1.05;
    window.speechSynthesis.speak(utter);
  }
}

class TerritoryArenaGame {
  constructor(options = {}) {
    this.canvas = document.getElementById('arenaCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.container = document.getElementById('arenaContainer');
    this.sound = new SoundFX();
    this.options = options;

    this.settings = {
      roundSeconds: Number(options.roundSeconds) || 300,
      gridCols: Number(options.gridCols) || 24,
      gridRows: Number(options.gridRows) || 40,
      speed: Number(options.speed) || 1,
      likesToJoin: Number.isFinite(Number(options.likesToJoin)) ? Number(options.likesToJoin) : 100,
      joinViaLikes: options.joinViaLikes !== false,
      joinCommand: options.joinCommand || '!join',
      maxPlayers: Number(options.maxPlayers) || 24,
      autoNextRoundSec: Number(options.autoNextRoundSec) || 10,
      giftAutoJoin: options.giftAutoJoin !== false,
      sound: options.sound === true
    };

    // Arena grid
    this.cols = this.settings.gridCols;
    this.rows = this.settings.gridRows;
    this.cellSize = 11;
    this.grid = [];
    this.flashGrid = [];
    this.pendingGrid = null;

    // Game mode
    this.currentMode = 'arcade';

    // Persistent viewer profiles
    this.profiles = new Map();
    this.lastWinnerId = null;
    this.nextPlayerId = 1;
    this.colorIndex = 0;

    // Players who earned a place and return in the next round
    this.eligible = new Map();
    this.likeCredits = new Map();
    this.likeNames = new Map();
    this.likeJoinedThisRound = new Set();
    this.viewerCount = 0;

    // Round state
    this.roundNumber = 1;
    this.roundDurationSec = this.settings.roundSeconds;
    this.timeLeftSec = this.settings.roundSeconds;
    this.roundPlayers = new Map();
    this.balls = [];
    this.pickups = [];
    this.lastPickupSpawnAt = performance.now();
    this.particles = [];
    this.shockwaves = [];
    this.lightningBolts = [];
    this.floatingTexts = [];
    this.shakeTime = 0;
    this.shakeIntensity = 0;
    this.hadMultiplePlayers = false;
    this.roundEnded = false;
    this.paused = false;
    this.speedMultiplier = this.settings.speed;

    // Leader 10s hold bonus state
    this.currentLeaderId = null;
    this.leaderHoldSec = 0;
    this.crownPos = null;

    // Manual TikTok poll banner and winner countdown
    this.countdownTimer = null;
    this.pollState = null;

    // Gift alert queue and showcase state
    this.giftAlertQueue = [];
    this.giftAlertBusy = false;
    this.sound.enabled = this.settings.sound;

    this.initGrid();
    this.resizeCanvas();
    this.updateTimerDisplay();
    this.refreshUI();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(this.container);
    }
    window.addEventListener('resize', () => this.resizeCanvas());

    this.lastTime = performance.now();
    this._lastUiSync = 0;
    this._lastSnapshotAt = 0;
    requestAnimationFrame((t) => this.loop(t));
  }

  // ----------------------------------------------------------
  // GRID, CANVAS & LIVE RESIZE
  // ----------------------------------------------------------
  initGrid() {
    this.grid = Array.from({ length: this.rows }, () => Array(this.cols).fill(null));
    this.flashGrid = Array.from({ length: this.rows }, () => Array(this.cols).fill(0));
  }

  resizeCanvas() {
    const pad = 6;
    const availW = Math.max(100, this.container.clientWidth - pad);
    const availH = Math.max(100, this.container.clientHeight - pad);
    const newCellSize = Math.max(4, Math.floor(Math.min(availW / this.cols, availH / this.rows)));
    const oldCellSize = this.cellSize;

    if (newCellSize !== oldCellSize) {
      const scale = newCellSize / oldCellSize;
      this.cellSize = newCellSize;
      for (const b of this.balls) {
        b.x *= scale;
        b.y *= scale;
        b.vx *= scale;
        b.vy *= scale;
        b.radius = this.getBallRadius(b.isBig);
      }
    }

    const dpr = 1;
    const cssW = this.cols * this.cellSize;
    const cssH = this.rows * this.cellSize;
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  resizeGridLive(deltaCols, deltaRows) {
    const newCols = Math.max(14, Math.min(52, this.cols + deltaCols));
    const newRows = Math.max(18, Math.min(70, this.rows + deltaRows));
    if (newCols === this.cols && newRows === this.rows) return;

    const offsetC = Math.floor((newCols - this.cols) / 2);
    const offsetR = Math.floor((newRows - this.rows) / 2);

    const nextGrid = Array.from({ length: newRows }, () => Array(newCols).fill(null));
    const nextFlash = Array.from({ length: newRows }, () => Array(newCols).fill(0));

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const nr = r + offsetR;
        const nc = c + offsetC;
        if (nr >= 0 && nr < newRows && nc >= 0 && nc < newCols) {
          nextGrid[nr][nc] = this.grid[r][c];
          nextFlash[nr][nc] = this.flashGrid[r][c];
        }
      }
    }

    const oldCs = this.cellSize;
    this.cols = newCols;
    this.rows = newRows;
    this.grid = nextGrid;
    this.flashGrid = nextFlash;

    for (const b of this.balls) {
      b.x += offsetC * oldCs;
      b.y += offsetR * oldCs;
    }
    this.pickups = this.pickups
      .map((pk) => ({ ...pk, r: pk.r + offsetR, c: pk.c + offsetC }))
      .filter((pk) => pk.r >= 0 && pk.r < newRows && pk.c >= 0 && pk.c < newCols);

    this.resizeCanvas();

    const arenaW = this.cols * this.cellSize;
    const arenaH = this.rows * this.cellSize;
    for (const b of this.balls) {
      b.x = Math.max(b.radius + 1, Math.min(arenaW - b.radius - 1, b.x));
      b.y = Math.max(b.radius + 1, Math.min(arenaH - b.radius - 1, b.y));
    }

    this.recountCellsAndCheckElim();
    this.refreshUI();
  }

  recountCellsAndCheckElim() {
    for (const rp of this.roundPlayers.values()) rp.cells = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const owner = this.grid[r][c];
        if (owner !== null) {
          const rp = this.roundPlayers.get(owner);
          if (rp) rp.cells++;
        }
      }
    }
    for (const rp of this.roundPlayers.values()) {
      if (rp.alive && rp.cells < MIN_SURVIVE_CELLS) {
        this.eliminatePlayer(rp.id);
      }
    }
  }

  getBallRadius(isBig = false) {
    const base = Math.max(4.5, this.cellSize * 0.44);
    return isBig ? base * 1.65 : base;
  }

  getBaseSpeed() {
    return this.cellSize * 9.5;
  }

  // ----------------------------------------------------------
  // PROFILES, JOINS, LIKES & SPAWNING
  // ----------------------------------------------------------
  pickRandomName() {
    const usedNames = new Set([...this.profiles.values()].map((p) => p.name));
    const available = DEMO_NAMES.filter((n) => !usedNames.has(n));
    if (available.length > 0) return available[Math.floor(Math.random() * available.length)];
    return `Player${this.nextPlayerId}`;
  }

  getProfileByExternalId(externalId) {
    if (!externalId) return null;
    for (const profile of this.profiles.values()) {
      if (profile.externalId === externalId) return profile;
    }
    return null;
  }

  getOrCreateProfile({ name, color, emoji, isBot = false, externalId = '', avatarUrl = '' }) {
    if (externalId) {
      const existing = this.getProfileByExternalId(externalId);
      if (existing) return existing;
    } else {
      for (const profile of this.profiles.values()) {
        if (profile.name.toLowerCase() === String(name || '').toLowerCase()) return profile;
      }
    }

    let displayName = String(name || '').trim().slice(0, 18) || this.pickRandomName();
    const duplicate = [...this.profiles.values()].some(
      (profile) => profile.name.toLowerCase() === displayName.toLowerCase() &&
        profile.externalId !== externalId
    );
    if (duplicate) displayName = `${displayName.slice(0, 13)} ${this.nextPlayerId}`;

    const id = this.nextPlayerId++;
    const chosenColor = color || PLAYER_PALETTE[this.colorIndex % PLAYER_PALETTE.length];
    const chosenEmoji = emoji || AVATAR_EMOJIS[this.colorIndex % AVATAR_EMOJIS.length];
    this.colorIndex++;
    const fallbackAvatarUrl = createDemoAvatarUrl(chosenEmoji, chosenColor);
    const finalAvatarUrl = /^https:\/\//i.test(avatarUrl) ? avatarUrl : fallbackAvatarUrl;
    const avatarImg = new Image();
    avatarImg.referrerPolicy = 'no-referrer';
    avatarImg.onerror = () => {
      if (avatarImg.src !== fallbackAvatarUrl) avatarImg.src = fallbackAvatarUrl;
    };
    avatarImg.src = finalAvatarUrl;

    const profile = {
      id,
      externalId: externalId || `name:${displayName.toLowerCase()}`,
      name: displayName,
      color: chosenColor,
      avatarUrl: finalAvatarUrl,
      fallbackAvatarUrl,
      avatarImg,
      isBot,
      wins: 0,
      donations: 0,
      streak: 0
    };
    this.profiles.set(id, profile);
    return profile;
  }

  addViewer(userInput = {}, options = {}) {
    const user = typeof userInput === 'string' ? { name: userInput } : (userInput || {});
    const name = String(user.nickname || user.name || user.displayName || '').trim();
    const externalId = String(user.userId || user.externalId || user.id || '').trim() ||
      (name ? `name:${name.toLowerCase()}` : '');

    if ((!name && !externalId) || this.roundEnded) return null;

    const profile = this.getOrCreateProfile({
      name,
      externalId,
      isBot: options.isBot === true,
      avatarUrl: user.profilePictureUrl || user.avatar || ''
    });

    const existingRP = this.roundPlayers.get(profile.id);
    if (existingRP) return existingRP.alive ? profile : null;
    if (!profile.isBot && this.humanCount() >= this.settings.maxPlayers) return null;

    const center = this.findBest3x3Center();
    if (!center) return null;
    this.createPlayerState(profile.id);

    const now = performance.now();
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        this.assignCell(center.r + dr, center.c + dc, profile.id, now, false);
      }
    }

    const x = (center.c + 0.5) * this.cellSize;
    const y = (center.r + 0.5) * this.cellSize;
    this.createBall(profile.id, x, y, false, false);

    if (this.getAlivePlayers().length >= 2) this.hadMultiplePlayers = true;
    this.resumeFromSoloOvertime();

    const hint = document.getElementById('arenaHint');
    if (hint) hint.classList.add('hidden');

    if (!options.silent) {
      this.sound.join();
      this.showEventToast(profile, `${profile.name} joined`, 'join');
    }
    this.refreshUI();
    return profile;
  }

  createPlayerState(id) {
    const state = { id, cells: 0, alive: true, ballCount: 0, speedBoostUntil: 0, frozenUntil: 0, shieldUntil: 0 };
    this.roundPlayers.set(id, state);
    return state;
  }

  humanCount() {
    return this.getAlivePlayers().filter((player) => !this.profiles.get(player.id)?.isBot).length;
  }

  resumeFromSoloOvertime() {
    if (!this.soloOvertime || this.getAlivePlayers().length < 2) return;
    this.soloOvertime = false;
    this.timeLeftSec = Math.max(this.timeLeftSec, Math.min(60, this.roundDurationSec));
    this.updateTimerDisplay();
  }

  handleLike(user, count) {
    if (!user || !user.id) return;
    const amount = Math.max(0, Number(count) || 0);
    if (!amount) return;
    const key = user.id;
    const next = (this.likeCredits.get(key) || 0) + amount;
    this.likeCredits.set(key, next);
    this.likeNames.set(key, user.name || user.username || 'Зритель');
    this.updateLikeLadder();

    if (!this.settings.joinViaLikes || this.settings.likesToJoin <= 0) return;
    const threshold = this.settings.likesToJoin;
    if (next < threshold) return;
    if (this.likeJoinedThisRound.has(key)) return;
    this.likeJoinedThisRound.add(key);
    this.likeCredits.set(key, next - threshold);

    if (this.roundEnded) {
      this.eligible.set(key, user);
      return;
    }
    this.addViewer(user, { source: 'likes' });
  }

  setViewerCount(count) {
    this.viewerCount = Math.max(0, Number(count) || 0);
    const el = document.getElementById('viewerCount');
    if (el) el.textContent = this.viewerCount.toLocaleString('en-US');
  }

  findBest3x3Center() {
    const neutralCenters = [];
    const fallbackCenters = [];

    const now = performance.now();
    for (let r = 1; r < this.rows - 1; r++) {
      for (let c = 1; c < this.cols - 1; c++) {
        let neutralCount = 0;
        let wouldEliminateSomeone = false;
        const victimCounts = new Map();

        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const owner = this.grid[r + dr][c + dc];
            if (owner === null) neutralCount++;
            else victimCounts.set(owner, (victimCounts.get(owner) || 0) + 1);
          }
        }

        for (const [ownerId, lost] of victimCounts.entries()) {
          const rp = this.roundPlayers.get(ownerId);
          if (rp && (rp.cells - lost < MIN_SURVIVE_CELLS || rp.shieldUntil > now)) {
            wouldEliminateSomeone = true;
            break;
          }
        }

        if (neutralCount === 9) neutralCenters.push({ r, c });
        else if (!wouldEliminateSomeone) fallbackCenters.push({ r, c, neutralCount });
      }
    }

    if (neutralCenters.length > 0) {
      return neutralCenters[Math.floor(Math.random() * neutralCenters.length)];
    }
    if (fallbackCenters.length > 0) {
      fallbackCenters.sort((a, b) => b.neutralCount - a.neutralCount);
      const topSlice = fallbackCenters.slice(0, Math.min(10, fallbackCenters.length));
      return topSlice[Math.floor(Math.random() * topSlice.length)];
    }
    return null;
  }

  createBall(ownerId, x, y, isBig = false, isTemporary = false, ttlMs = null) {
    const rp = this.roundPlayers.get(ownerId);
    if (isTemporary && (!rp || rp.ballCount >= 8 || this.balls.length >= 100)) return false;
    const angle = Math.random() * Math.PI * 2;
    const speed = this.getBaseSpeed();
    const now = performance.now();
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : (isBig ? BIG_BALL_TTL_MS : EXTRA_BALL_TTL_MS);

    const ball = {
      ownerId,
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: this.getBallRadius(isBig),
      isBig,
      expiresAt: isTemporary ? now + ttl : null,
      trail: []
    };
    this.nudgeAngle(ball, speed);
    this.balls.push(ball);
    if (rp) rp.ballCount++;
    return true;
  }

  spawnBallOnTerritory(ownerId, isBig = false, isTemporary = true, ttlMs = null) {
    const ownedCells = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === ownerId) ownedCells.push({ r, c });
      }
    }
    if (ownedCells.length === 0) return false;
    const pick = ownedCells[Math.floor(Math.random() * ownedCells.length)];
    const x = (pick.c + 0.5) * this.cellSize;
    const y = (pick.r + 0.5) * this.cellSize;
    // Guarantee at least 1 permanent ball if owner somehow has 0 permanent balls
    const hasPermanent = this.balls.some((b) => b.ownerId === ownerId && b.expiresAt === null);
    return this.createBall(ownerId, x, y, isBig, hasPermanent ? isTemporary : false, ttlMs);
  }

  // ----------------------------------------------------------
  // GIFTS & EFFECTS
  // ----------------------------------------------------------
  setEffects(effects) {
    this.effects = new Map((effects || []).map((effect) => [effect.id, effect]));
  }

  getEffectMeta(effectId) {
    return (this.effects && this.effects.get(effectId)) || {
      id: effectId || 'ball',
      label: 'Gift',
      short: 'Gift',
      icon: '🎁',
      description: '',
      accent: '#FF6B6B'
    };
  }

  isProfileAlive(profile) {
    return Boolean(profile && this.roundPlayers.get(profile.id)?.alive);
  }

  getLeader(excludePlayerId = null) {
    const alive = this.getAlivePlayers()
      .filter((rp) => rp.id !== excludePlayerId)
      .sort((a, b) => b.cells - a.cells);
    if (!alive.length) return null;
    return this.profiles.get(alive[0].id) || null;
  }

  applyGift(event) {
    if (!event || !event.gift) return;
    const gift = event.gift;
    const user = event.user || {};
    const count = Math.max(1, Math.min(50, Number(event.count) || 1));
    const meta = this.getEffectMeta(gift.effect);

    if (!event.final || gift.enabled !== true || !gift.effect) return;

    let profile = this.getProfileByExternalId(user.id);
    if (!this.isProfileAlive(profile)) {
      if (!this.settings.giftAutoJoin) {
        this.showEventToast(null, `🎁 Подарок от ${user.name || 'зрителя'} — но он не на арене`, 'bonus');
        return;
      }
      profile = this.addViewer(user, { source: 'gift' });
    }

    this.showGiftAlert(gift, user, meta, count);
    if (!profile) return;

    profile.donations += Math.max(0, Number(gift.coins) || 0) * count;
    this.applyEffect(gift.effect || 'ball', profile, count);
    this.addFeed('gift', user.name || profile.name, profile.color, `${gift.name || 'Подарок'} ×${count} · ${meta.short}`);
    this.refreshUI();
  }

  applyEffect(effectId, profile, count = 1) {
    switch (effectId) {
      case 'ball':
        return this.effectBall(profile, count) > 0;
      case 'speed':
        return this.effectSpeed(profile);
      case 'multiball':
        return this.effectMultiball(profile);
      case 'lightning':
        return this.effectLightning(profile, count);
      case 'freeze':
        return this.effectFreeze(profile, count);
      case 'mega':
        return this.effectMega(profile);
      case 'rain':
        return this.effectRain(profile, count);
      case 'shield':
        return this.effectShield(profile);
      case 'bomb':
        return this.effectBomb(profile, count);
      case 'steal':
        return this.effectSteal(profile, count) > 0;
      case 'win':
        return this.effectWin(profile);
      default:
        return false;
    }
  }

  effectWin(profile) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive || this.roundEnded) return false;
    this.declareWinner(profile.id, '👑 INSTANT WIN!');
    return true;
  }

  effectBall(profile, count = 1, ttlMs = null) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive) return;
    let balls = 0;
    for (let i = 0; i < Math.min(5, Math.max(1, count)); i++) {
      if (this.spawnBallOnTerritory(profile.id, false, true, ttlMs)) balls++;
    }
    if (!balls) return 0;
    const center = this.getTerritoryCentroid(profile.id);
    if (center) this.addFloatingText(center.x, center.y - 10, `+${balls}`, profile.color);
    this.showEventToast(profile, `${profile.name} · +${balls} ${balls === 1 ? 'ball' : 'balls'}`, 'bonus');
    this.sound.gift();
    return balls;
  }

  effectSpeed(profile) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive) return false;
    const now = performance.now();
    rp.speedBoostUntil = Math.max(now, rp.speedBoostUntil) + 12000;
    this.showEventToast(profile, `⚡ ${profile.name} · Speed ×2`, 'bonus');
    this.sound.pickup();
    return true;
  }

  effectMultiball(profile) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive) return false;
    let added = 0;
    for (let i = 0; i < 3; i++) if (this.spawnBallOnTerritory(profile.id, false, true)) added++;
    if (!added) return false;
    const center = this.getTerritoryCentroid(profile.id);
    if (center) this.addFloatingText(center.x, center.y - 10, `+${added}`, '#FFB74D');
    this.showEventToast(profile, `🎈 ${profile.name} · +${added}`, 'bonus');
    this.sound.gift();
    return true;
  }

  effectLightning(profile, count = 1) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive) return false;
    const now = performance.now();
    const candidates = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const owner = this.grid[r][c];
        if (owner !== profile.id && !(this.roundPlayers.get(owner)?.shieldUntil > now)) candidates.push({ r, c });
      }
    }
    if (!candidates.length) return false;

    const strikes = [];
    const struck = Math.min(12 + Math.max(0, count - 1) * 6, 30, candidates.length);
    for (let i = 0; i < struck; i++) {
      const idx = Math.floor(Math.random() * candidates.length);
      strikes.push(candidates.splice(idx, 1)[0]);
    }
    strikes.sort((a, b) => a.r - b.r || a.c - b.c);

    const points = [];
    for (const cell of strikes) {
      this.assignCell(cell.r, cell.c, profile.id, now, true);
      points.push({
        x: (cell.c + 0.5) * this.cellSize,
        y: (cell.r + 0.5) * this.cellSize
      });
    }
    if (points.length >= 2) {
      this.lightningBolts.push({ points, color: profile.color, life: 0.45, maxLife: 0.45 });
    }
    const mid = points[Math.floor(points.length / 2)];
    if (mid) this.addFloatingText(mid.x, mid.y, `⚡ +${struck}`, '#7C6BFF');
    this.triggerShake(0.22, 4);
    this.showEventToast(profile, `🌩️ ${profile.name} · +${points.length} cells`, 'bonus');
    this.sound.pickup();
    this.checkWinCondition();
    return true;
  }

  effectFreeze(profile, count = 1) {
    if (!this.isProfileAlive(profile) || this.getAlivePlayers().length < 2) return false;
    const now = performance.now();
    const seconds = Math.min(10, 5 + Math.max(0, count - 1));
    for (const rp of this.roundPlayers.values()) {
      if (rp.alive && rp.id !== profile.id) {
        rp.frozenUntil = Math.max(now, rp.frozenUntil) + seconds * 1000;
      }
    }
    this.showEventToast(profile, `❄️ ${profile.name} · Freeze ${seconds}s`, 'freeze');
    this.sound.freeze();
    return true;
  }

  effectMega(profile) {
    if (!this.isProfileAlive(profile) || !this.spawnBallOnTerritory(profile.id, true, true)) return false;
    const center = this.getTerritoryCentroid(profile.id);
    if (center) this.addFloatingText(center.x, center.y - 10, '🔥 MEGA', '#FF8A3D');
    this.showEventToast(profile, `🔥 ${profile.name} · Mega`, 'bonus');
    this.sound.gift();
    return true;
  }

  effectRain(profile, count = 1) {
    if (!this.isProfileAlive(profile)) return false;
    const now = performance.now();
    const candidates = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const owner = this.grid[r][c];
        if (owner !== profile.id && !(this.roundPlayers.get(owner)?.shieldUntil > now)) candidates.push({ r, c });
      }
    }
    if (!candidates.length) return false;
    const amount = Math.min(20 + Math.max(0, count - 1) * 5, 40, candidates.length);
    for (let i = 0; i < amount; i++) {
      const idx = Math.floor(Math.random() * candidates.length);
      const cell = candidates.splice(idx, 1)[0];
      this.assignCell(cell.r, cell.c, profile.id, now, true);
      if (i % 4 === 0) {
        this.shockwaves.push({
          x: (cell.c + 0.5) * this.cellSize,
          y: (cell.r + 0.5) * this.cellSize,
          radius: 2,
          maxRadius: this.cellSize * 2.2,
          life: 0.35,
          maxLife: 0.35,
          color: '#B388FF'
        });
      }
    }
    this.showEventToast(profile, `✨ ${profile.name} · Starfall`, 'bonus');
    this.sound.pickup();
    this.checkWinCondition();
    return true;
  }

  effectShield(profile) {
    const rp = this.roundPlayers.get(profile.id);
    if (!rp || !rp.alive) return false;
    const now = performance.now();
    rp.shieldUntil = Math.max(now, rp.shieldUntil || 0) + 15000;
    this.showEventToast(profile, `🛡️ ${profile.name} · Shield 15s`, 'freeze');
    this.sound.pickup();
    return true;
  }

  effectBomb(profile, count = 1) {
    const leader = this.getLeader(profile ? profile.id : null);
    if (!leader) return false;
    const leaderRP = this.roundPlayers.get(leader.id);
    const now = performance.now();
    if (leaderRP.shieldUntil > now) return false;
    const blastRadius = Math.min(3, 2 + (count >= 3 ? 1 : 0));
    const leaderCells = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === leader.id) leaderCells.push({ r, c });
      }
    }
    if (!leaderCells.length) return false;

    const targetCell = leaderCells[Math.floor(Math.random() * leaderCells.length)];
    for (let dr = -blastRadius; dr <= blastRadius; dr++) {
      for (let dc = -blastRadius; dc <= blastRadius; dc++) {
        const rr = targetCell.r + dr;
        const cc = targetCell.c + dc;
        if (rr >= 0 && rr < this.rows && cc >= 0 && cc < this.cols && this.grid[rr][cc] !== null) {
          this.assignCell(rr, cc, null, now, false);
        }
      }
    }

    const px = (targetCell.c + 0.5) * this.cellSize;
    const py = (targetCell.r + 0.5) * this.cellSize;
    this.triggerShake(0.32, 6);
    this.addFloatingText(px, py, '💣 BOOM!', '#FF5252');
    this.shockwaves.push({
      x: px,
      y: py,
      radius: 4,
      maxRadius: this.cellSize * (blastRadius * 2.2),
      life: 0.45,
      maxLife: 0.45,
      color: '#FF5252'
    });
    for (let i = 0; i < 22; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 120;
      this.particles.push({
        x: px,
        y: py,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        color: i % 2 === 0 ? '#FFC93C' : '#FF5252',
        size: 3.6
      });
    }
    const sizeTxt = `${blastRadius * 2 + 1}×${blastRadius * 2 + 1}`;
    this.showEventToast(leader, `💣 ${sizeTxt} blast · ${leader.name}`, 'elim');
    this.sound.bomb();
    this.checkWinCondition();
    return true;
  }

  effectSteal(profile, count = 1) {
    const leader = this.getLeader(profile.id);
    if (!leader) return 0;
    const leaderRP = this.roundPlayers.get(leader.id);
    const now = performance.now();
    if (!leaderRP?.cells || leaderRP.shieldUntil > now) return 0;

    const take = Math.min(24 + Math.max(0, count - 1) * 8, 40);
    const leaderCells = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === leader.id) leaderCells.push({ r, c });
      }
    }
    if (!leaderCells.length) return 0;
    const comeback = !this.isProfileAlive(profile);
    if (comeback) this.createPlayerState(profile.id);
    let stolen = 0;
    for (let i = 0; i < take && leaderCells.length > 0; i++) {
      const idx = Math.floor(Math.random() * leaderCells.length);
      const cell = leaderCells.splice(idx, 1)[0];
      if (this.grid[cell.r][cell.c] !== leader.id) continue;
      const before = leaderRP.cells;
      this.assignCell(cell.r, cell.c, profile.id, now, true);
      if (leaderRP.cells < before) stolen++;
    }
    if (comeback) {
      this.spawnBallOnTerritory(profile.id, false, false);
      this.resumeFromSoloOvertime();
    }
    const center = this.getTerritoryCentroid(profile.id);
    if (center) this.addFloatingText(center.x, center.y - 10, `🪄 +${stolen}`, '#F06292');
    this.showEventToast(profile, `🪄 ${profile.name} · ${stolen} stolen${comeback ? ' · Back in' : ''}`, 'bonus');
    this.sound.gift();
    this.checkWinCondition();
    return stolen;
  }

  // ----------------------------------------------------------
  // MAP PICKUPS (RANDOM BOXES ON ARENA)
  // ----------------------------------------------------------
  spawnRandomPickup() {
    if (this.pickups.length >= MAX_PICKUPS_ON_MAP) return;
    const types = [
      { type: 'speed', icon: '⚡', color: '#25f4ee', label: 'Speed x2 (8s)' },
      { type: 'balls', icon: '+2', color: '#ffd166', label: '+2 balls' },
      { type: 'bomb', icon: '💣', color: '#ff4d6d', label: 'Mini-bomb 3×3' }
    ];
    const pick = types[Math.floor(Math.random() * types.length)];
    const r = 2 + Math.floor(Math.random() * (this.rows - 4));
    const c = 2 + Math.floor(Math.random() * (this.cols - 4));
    this.pickups.push({ ...pick, r, c, spawnedAt: performance.now() });
  }

  collectPickup(pickup, ball, now) {
    const profile = this.profiles.get(ball.ownerId);
    const rp = this.roundPlayers.get(ball.ownerId);
    if (!profile || !rp) return;

    this.sound.pickup();
    if (pickup.type === 'speed') {
      rp.speedBoostUntil = Math.max(now, rp.speedBoostUntil) + 8000;
      this.addFeed('join', profile.name, profile.color, 'подобрал ⚡ ускорение');
    } else if (pickup.type === 'balls') {
      this.spawnBallOnTerritory(ball.ownerId, false, true);
      this.spawnBallOnTerritory(ball.ownerId, false, true);
      this.addFeed('join', profile.name, profile.color, 'подобрал +2 шара');
    } else if (pickup.type === 'bomb') {
      this.effectBomb(profile, 1);
    }
    this.refreshUI();
  }

  // ----------------------------------------------------------
  // CELL CAPTURE, ELIMINATION & LEADER 10s BONUS
  // ----------------------------------------------------------
  assignCell(r, c, newOwnerId, now, emitParticles = true) {
    if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return;
    const prevOwnerId = this.grid[r][c];
    if (prevOwnerId === newOwnerId) return;

    if (prevOwnerId !== null && newOwnerId !== prevOwnerId) {
      const protectedPlayer = this.roundPlayers.get(prevOwnerId);
      if (protectedPlayer && protectedPlayer.alive && now < (protectedPlayer.shieldUntil || 0)) {
        return;
      }
    }

    if (prevOwnerId !== null) {
      const prevPlayer = this.roundPlayers.get(prevOwnerId);
      if (prevPlayer && prevPlayer.alive) {
        prevPlayer.cells = Math.max(0, prevPlayer.cells - 1);
      }
    }

    this.grid[r][c] = newOwnerId;
    this.flashGrid[r][c] = now;

    if (newOwnerId !== null) {
      const newPlayer = this.roundPlayers.get(newOwnerId);
      if (newPlayer) newPlayer.cells++;
    }

    if (emitParticles && newOwnerId !== null) {
      const profile = this.profiles.get(newOwnerId);
      const px = (c + 0.5) * this.cellSize;
      const py = (r + 0.5) * this.cellSize;
      for (let i = 0; i < 3; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 22 + Math.random() * 44;
        this.particles.push({
          x: px,
          y: py,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 0.24 + Math.random() * 0.14,
          maxLife: 0.38,
          color: profile ? profile.color : '#fff',
          size: 2.1
        });
      }
    }

    if (prevOwnerId !== null) {
      const prevPlayer = this.roundPlayers.get(prevOwnerId);
      if (prevPlayer && prevPlayer.alive && prevPlayer.cells < MIN_SURVIVE_CELLS) {
        this.eliminatePlayer(prevOwnerId);
      }
    }
  }

  captureWithBall(ball, hitR, hitC, now) {
    if (ball.isBig) {
      const offsets = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dr, dc] of offsets) {
        this.assignCell(hitR + dr, hitC + dc, ball.ownerId, now, true);
      }
      const profile = this.profiles.get(ball.ownerId);
      this.shockwaves.push({
        x: (hitC + 0.5) * this.cellSize,
        y: (hitR + 0.5) * this.cellSize,
        radius: this.cellSize * 0.4,
        maxRadius: this.cellSize * 2.4,
        life: 0.25,
        maxLife: 0.25,
        color: profile ? profile.color : '#ffd166'
      });
      this.sound.bigCapture();
    } else {
      this.assignCell(hitR, hitC, ball.ownerId, now, true);
      this.sound.capture();
    }
  }

  eliminatePlayer(playerId) {
    const rp = this.roundPlayers.get(playerId);
    if (!rp || !rp.alive) return;

    rp.alive = false;
    rp.ballCount = 0;
    rp.cells = 0;

    const profile = this.profiles.get(playerId);
    const color = profile ? profile.color : '#ff4d6d';

    let sumX = 0, sumY = 0, count = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === playerId) {
          this.grid[r][c] = null;
          const px = (c + 0.5) * this.cellSize;
          const py = (r + 0.5) * this.cellSize;
          sumX += px;
          sumY += py;
          count++;
          for (let i = 0; i < 6; i++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 40 + Math.random() * 90;
            this.particles.push({
              x: px, y: py,
              vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
              life: 0.45 + Math.random() * 0.25, maxLife: 0.7,
              color, size: 3.4
            });
          }
        }
      }
    }

    for (const b of this.balls) {
      if (b.ownerId === playerId) {
        sumX += b.x;
        sumY += b.y;
        count++;
        for (let i = 0; i < 12; i++) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 50 + Math.random() * 110;
          this.particles.push({
            x: b.x, y: b.y,
            vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
            life: 0.5 + Math.random() * 0.25, maxLife: 0.75,
            color: i % 2 === 0 ? '#ffffff' : color, size: 3.8
          });
        }
      }
    }
    this.balls = this.balls.filter((b) => b.ownerId !== playerId);

    if (count > 0) {
      this.triggerShake(0.24, 4.5);
      this.addFloatingText(sumX / count, sumY / count, `💀 ${profile ? profile.name : ''}`, '#ff4d6d');
      this.shockwaves.push({
        x: sumX / count,
        y: sumY / count,
        radius: 6,
        maxRadius: this.cellSize * 4.5,
        life: 0.45,
        maxLife: 0.45,
        color: '#fe2c55'
      });
    }

    if (profile) {
      this.showEventToast(profile, `💀 ${profile.name} ELIMINATED!`, 'elim');
      this.sound.speak(`${profile.name} is out!`);
    }

    this.sound.elim();
    this.checkWinCondition();
    this.refreshUI();
  }

  getTerritoryCentroid(ownerId) {
    let sumR = 0;
    let sumC = 0;
    let count = 0;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === ownerId) {
          sumR += r;
          sumC += c;
          count++;
        }
      }
    }
    if (count === 0) return null;
    return {
      x: (sumC / count + 0.5) * this.cellSize,
      y: (sumR / count + 0.5) * this.cellSize
    };
  }

  updateLeaderHoldBonus(dt) {
    const aliveReal = this.getAlivePlayers().filter((rp) => !this.profiles.get(rp.id)?.isBot);
    const pill = document.getElementById('leaderHoldPill');
    const totalCells = this.cols * this.rows;

    if (aliveReal.length === 0) {
      this.currentLeaderId = null;
      this.leaderHoldSec = 0;
      this.crownPos = null;
      if (pill) pill.classList.add('hidden');
      return;
    }

    aliveReal.sort((a, b) => b.cells - a.cells);
    const topPlayer = aliveReal[0];

    // Must control at least 40% of the arena to become Leader!
    if (topPlayer.cells / totalCells < LEADER_MIN_TERRITORY_PCT) {
      this.currentLeaderId = null;
      this.leaderHoldSec = 0;
      this.crownPos = null;
      if (pill) pill.classList.add('hidden');
      return;
    }

    const leader = topPlayer;
    const centroid = this.getTerritoryCentroid(leader.id);

    if (leader.id !== this.currentLeaderId) {
      this.currentLeaderId = leader.id;
      this.leaderHoldSec = 0;
      this.crownPos = centroid;
    } else {
      if (centroid) {
        if (!this.crownPos) {
          this.crownPos = centroid;
        } else {
          // Smoothly glide crown toward center of leader's territory
          const lerp = Math.min(1, dt * 6);
          this.crownPos.x += (centroid.x - this.crownPos.x) * lerp;
          this.crownPos.y += (centroid.y - this.crownPos.y) * lerp;
        }
      }

      this.leaderHoldSec += dt;
      if (this.leaderHoldSec >= LEADER_BONUS_HOLD_SEC) {
        this.leaderHoldSec = 0;
        const profile = this.profiles.get(leader.id);
        this.spawnBallOnTerritory(leader.id, false, true);
        if (this.crownPos) {
          this.addFloatingText(this.crownPos.x, this.crownPos.y - 10, '👑 +1 BALL!', '#ffd166');
          this.shockwaves.push({
            x: this.crownPos.x,
            y: this.crownPos.y,
            radius: 6,
            maxRadius: this.cellSize * 3.8,
            life: 0.4,
            maxLife: 0.4,
            color: '#ffd166'
          });
        }
        if (profile) {
          this.showEventToast(profile, `👑 ${profile.name} held #1 for 10s (+1 ball)!`, 'bonus');
          this.addChatMessage('win', profile.name, profile.color, 'held Leader for 10s and got 👑 +1 ball!');
          this.sound.pickup();
        }
        this.refreshUI();
      }
    }

    if (pill) {
      const remain = Math.max(1, Math.ceil(LEADER_BONUS_HOLD_SEC - this.leaderHoldSec));
      pill.textContent = `${remain}s`;
      pill.classList.remove('hidden');
    }
  }

  showEventToast(profile, text, variant = 'elim') {
    const layer = document.getElementById('elimToastLayer');
    const toast = document.createElement('div');
    toast.className = `elim-toast ${variant}`;
    const label = document.createElement('div');
    label.className = 'elim-toast-text';
    label.textContent = text;
    toast.appendChild(label);
    while (layer.children.length >= 3) layer.firstElementChild.remove();
    layer.appendChild(toast);
    setTimeout(() => toast.remove(), 2250);
  }

  // ----------------------------------------------------------
  // WIN CONDITION, STREAK & POST-ROUND MODE POLL
  // ----------------------------------------------------------
  checkWinCondition() {
    if (this.roundEnded) return;
    const alive = this.getAlivePlayers();
    const totalCells = this.cols * this.rows;

    if (alive.length === 1 && alive[0].cells === totalCells) {
      this.declareWinner(alive[0].id, 'Full map!');
    }
  }

  finishByTimer() {
    if (this.roundEnded) return;
    const alive = this.getAlivePlayers();
    if (alive.length < 2) return;
    alive.sort((a, b) => b.cells - a.cells);
    this.declareWinner(alive[0].id, 'Most territory');
  }

  declareWinner(winnerId, reasonText) {
    this.roundEnded = true;
    const profile = this.profiles.get(winnerId);
    if (!profile) return;

    profile.wins++;
    // Update win streaks
    if (this.lastWinnerId === winnerId) {
      profile.streak = (profile.streak || 1) + 1;
    } else {
      if (this.lastWinnerId && this.profiles.has(this.lastWinnerId)) {
        this.profiles.get(this.lastWinnerId).streak = 0;
      }
      profile.streak = 1;
      this.lastWinnerId = winnerId;
    }

    this.sound.win();
    this.sound.speak(`${profile.name} wins the round!`, true);

    // Winner confetti burst across the arena!
    const arenaW = this.cols * this.cellSize;
    const arenaH = this.rows * this.cellSize;
    const confettiColors = ['#ffd166', '#fe2c55', '#25f4ee', '#a855f7', '#10b981', '#ffffff'];
    for (let i = 0; i < 65; i++) {
      this.particles.push({
        x: arenaW * (0.15 + Math.random() * 0.7),
        y: arenaH * (0.1 + Math.random() * 0.4),
        vx: (Math.random() - 0.5) * 160,
        vy: -60 - Math.random() * 110,
        gravity: 220,
        life: 1.4 + Math.random() * 1.1,
        maxLife: 2.5,
        color: confettiColors[i % confettiColors.length],
        size: 3.5 + Math.random() * 2
      });
    }

    const winWord = profile.wins === 1 ? 'win' : 'wins';

    this.addChatMessage(
      'win',
      profile.name,
      profile.color,
      `🏆 WON Round #${this.roundNumber}! Total: ${profile.wins} ${winWord}${profile.streak >= 2 ? ` (🔥 x${profile.streak})` : ''}`
    );

    const overlay = document.getElementById('winnerOverlay');
    document.getElementById('winnerReason').textContent = reasonText;
    const winnerAvatar = document.createElement('img');
    winnerAvatar.alt = '';
    winnerAvatar.addEventListener('error', () => { winnerAvatar.src = profile.fallbackAvatarUrl; }, { once: true });
    winnerAvatar.src = profile.avatarUrl;
    document.getElementById('winnerAvatar').replaceChildren(winnerAvatar);
    document.getElementById('winnerName').textContent = profile.name;
    document.getElementById('winnerWins').textContent = `Wins: ${profile.wins}`;

    const streakEl = document.getElementById('winnerStreak');
    if (profile.streak >= 2) {
      streakEl.textContent = `🔥 Streak ×${profile.streak}`;
      streakEl.classList.remove('hidden');
    } else {
      streakEl.classList.add('hidden');
    }
    overlay.classList.remove('hidden');

    let sec = this.settings.autoNextRoundSec;
    document.getElementById('winnerCountdown').textContent = `Next round in ${sec}s`;
    clearInterval(this.countdownTimer);
    this.countdownTimer = setInterval(() => {
      if (this.paused) return;
      sec--;
      if (sec <= 0) {
        clearInterval(this.countdownTimer);
        overlay.classList.add('hidden');
        this.startNewRound();
      } else {
        document.getElementById('winnerCountdown').textContent = `Next round in ${sec}s`;
      }
    }, 1000);

    this.refreshUI();
  }

  startModePoll() {
    clearInterval(this.countdownTimer);
    document.getElementById('winnerOverlay').classList.add('hidden');
    this.roundEnded = true;

    // Pick 3 modes for the poll
    const allKeys = Object.keys(GAME_MODES);
    const shuffled = allKeys.sort(() => Math.random() - 0.5).slice(0, 3);
    this.pollState = {
      options: shuffled.map((k, idx) => ({ num: idx + 1, mode: GAME_MODES[k], votes: 0 })),
      timeLeft: 10
    };

    const pollOverlay = document.getElementById('pollOverlay');
    pollOverlay.classList.remove('hidden');
    this.renderPollUI();
    this.sound.speak('Vote for the next mode!', true);

    this.countdownTimer = setInterval(() => {
      if (!this.pollState) return;
      this.pollState.timeLeft--;
      if (this.pollState.timeLeft <= 0) {
        clearInterval(this.countdownTimer);
        const sorted = [...this.pollState.options].sort((a, b) => b.votes - a.votes);
        const chosen = sorted[0].mode.id;
        this.currentMode = chosen;
        this.pollState = null;
        pollOverlay.classList.add('hidden');
        this.updateModeBadge();
        this.startNewRound();
      } else {
        document.getElementById('pollTimerText').textContent =
          `Click an option or type 1, 2, 3 (${this.pollState.timeLeft}s)`;
      }
    }, 1000);
  }

  renderPollUI() {
    if (!this.pollState) return;
    document.getElementById('pollTimerText').textContent =
      `Click an option or type 1, 2, 3 (${this.pollState.timeLeft}s)`;
    const totalVotes = this.pollState.options.reduce((s, o) => s + o.votes, 0);
    const container = document.getElementById('pollOptions');
    container.innerHTML = '';

    for (const opt of this.pollState.options) {
      const pct = totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
      const btn = document.createElement('button');
      btn.className = 'poll-option-btn';
      btn.innerHTML = `
        <div class="poll-option-fill" style="width:${pct}%"></div>
        <div class="poll-option-content">
          <span>${opt.num}. ${opt.mode.label}</span>
          <span class="poll-votes-badge">${opt.votes} (${pct}%)</span>
        </div>
      `;
      btn.addEventListener('click', () => {
        opt.votes++;
        this.sound.pickup();
        this.renderPollUI();
      });
      container.appendChild(btn);
    }
  }

  startNewRound() {
    clearInterval(this.countdownTimer);
    this.pollState = null;
    this.roundNumber++;
    this.roundEnded = false;
    this.hadMultiplePlayers = false;
    this.timeLeftSec = this.roundDurationSec;
    this.currentLeaderId = null;
    this.leaderHoldSec = 0;
    this.roundPlayers.clear();
    this.balls = [];
    this.pickups = [];
    this.particles = [];
    this.shockwaves = [];
    this.lightningBolts = [];
    this.floatingTexts = [];
    this.shakeTime = 0;
    this.shakeIntensity = 0;
    this.initGrid();

    document.getElementById('winnerOverlay').classList.add('hidden');
    document.getElementById('pollOverlay').classList.add('hidden');
    document.getElementById('arenaHint').classList.remove('hidden');
    document.getElementById('leaderHoldPill').classList.add('hidden');
    document.getElementById('roundNumber').textContent = this.roundNumber;
    this.updateTimerDisplay();
    this.updateModeBadge();
    this.spawnWarmupBots();
    this.addChatMessage(
      'system',
      'SYS',
      '#25f4ee',
      `Round #${this.roundNumber} (${GAME_MODES[this.currentMode].label})! 3 bots are live.`
    );
    this.refreshUI();
  }

  resetAll() {
    clearInterval(this.countdownTimer);
    this.profiles.clear();
    this.lastWinnerId = null;
    this.nextPlayerId = 1;
    this.colorIndex = 0;
    this.roundNumber = 0;
    document.getElementById('chatMessages').innerHTML = '';
    this.startNewRound();
  }

  getAlivePlayers() {
    return [...this.roundPlayers.values()].filter((p) => p.alive);
  }

  // ----------------------------------------------------------
  // PHYSICS: AXIS-SEPARATED CELLS + BALL-TO-BALL COLLISIONS + TTL
  // ----------------------------------------------------------
  findOverlappingForeignCell(x, y, radius, ownerId) {
    const cs = this.cellSize;
    const minC = Math.max(0, Math.floor((x - radius) / cs));
    const maxC = Math.min(this.cols - 1, Math.floor((x + radius) / cs));
    const minR = Math.max(0, Math.floor((y - radius) / cs));
    const maxR = Math.min(this.rows - 1, Math.floor((y + radius) / cs));

    let best = null;
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (this.grid[r][c] === ownerId) continue;

        const left = c * cs;
        const right = left + cs;
        const top = r * cs;
        const bottom = top + cs;

        const closestX = Math.max(left, Math.min(x, right));
        const closestY = Math.max(top, Math.min(y, bottom));
        const dx = x - closestX;
        const dy = y - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq < radius * radius) {
          if (!best || distSq < best.distSq) best = { r, c, distSq };
        }
      }
    }
    return best;
  }

  resolveBallToBallCollisions(now) {
    for (let i = 0; i < this.balls.length; i++) {
      const a = this.balls[i];
      const rpA = this.roundPlayers.get(a.ownerId);
      if (!rpA || !rpA.alive) continue;

      for (let j = i + 1; j < this.balls.length; j++) {
        const b = this.balls[j];
        const rpB = this.roundPlayers.get(b.ownerId);
        if (!rpB || !rpB.alive) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        const minDist = (a.radius + b.radius) * 0.92;

        if (distSq > 0.0001 && distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;

          // Separate gently (only within own territory bounds to avoid pushing into enemy cells)
          const overlap = (minDist - dist) * 0.5;
          const aFrozen = now < rpA.frozenUntil;
          const bFrozen = now < rpB.frozenUntil;

          if (!aFrozen) {
            a.x -= nx * overlap;
            a.y -= ny * overlap;
          }
          if (!bFrozen) {
            b.x += nx * overlap;
            b.y += ny * overlap;
          }

          // Elastic velocity exchange along collision normal
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const velAlongNormal = rvx * nx + rvy * ny;

          if (velAlongNormal < 0) {
            const impulse = -velAlongNormal;
            if (!aFrozen) {
              a.vx -= impulse * nx;
              a.vy -= impulse * ny;
            }
            if (!bFrozen) {
              b.vx += impulse * nx;
              b.vy += impulse * ny;
            }
            this.sound.ballBounce();
          }
        }
      }
    }
  }

  addFloatingText(x, y, text, color = '#ffffff') {
    this.floatingTexts.push({
      x,
      y,
      text,
      color,
      life: 1.1,
      maxLife: 1.1
    });
  }

  triggerShake(duration = 0.25, intensity = 5) {
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  updateEffects(dt) {
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.gravity) p.vy += p.gravity * dt;
      p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      sw.radius = sw.maxRadius * (1 - Math.max(0, sw.life / sw.maxLife));
      if (sw.life <= 0) this.shockwaves.splice(i, 1);
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.y -= 26 * dt;
      ft.life -= dt;
      if (ft.life <= 0) this.floatingTexts.splice(i, 1);
    }

    for (let i = this.lightningBolts.length - 1; i >= 0; i--) {
      this.lightningBolts[i].life -= dt;
      if (this.lightningBolts[i].life <= 0) this.lightningBolts.splice(i, 1);
    }
  }

  updatePhysics(dt, now, elapsed = dt) {
    this.updateEffects(dt);
    if (this.paused || this.roundEnded) return;

    const aliveCount = this.getAlivePlayers().length;
    if (aliveCount > 0) {
      this.timeLeftSec = Math.max(0, this.timeLeftSec - elapsed);
      this.updateTimerDisplay();
      if (this.timeLeftSec <= 0 && !this.soloOvertime) {
        if (aliveCount > 1) { this.finishByTimer(); return; }
        this.soloOvertime = true;
      }

      this.updateLeaderHoldBonus(dt);

      // Spawn random map pickups periodically
      if (now - this.lastPickupSpawnAt >= PICKUP_SPAWN_INTERVAL_MS) {
        this.lastPickupSpawnAt = now;
        this.spawnRandomPickup();
      }
    }

    // Expire temporary extra balls (45s normal / 65s big)
    let expiredAny = false;
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      if (b.expiresAt !== null && now >= b.expiresAt) {
        const rp = this.roundPlayers.get(b.ownerId);
        // Never remove a player's very last ball!
        if (rp && rp.ballCount > 1) {
          rp.ballCount--;
          for (let p = 0; p < 6; p++) {
            const ang = Math.random() * Math.PI * 2;
            this.particles.push({
              x: b.x, y: b.y,
              vx: Math.cos(ang) * 35, vy: Math.sin(ang) * 35,
              life: 0.3, maxLife: 0.3, color: '#ffffff', size: 2.2
            });
          }
          this.balls.splice(i, 1);
          expiredAny = true;
        } else {
          b.expiresAt = null; // Promote to permanent last ball
        }
      }
    }
    if (expiredAny) this.refreshUI();

    const cs = this.cellSize;
    const arenaW = this.cols * cs;
    const arenaH = this.rows * cs;

    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      const ownerState = this.roundPlayers.get(b.ownerId);
      if (!ownerState || !ownerState.alive) continue;

      // Frozen balls stay still!
      if (now < ownerState.frozenUntil) continue;

      const isBoosted = now < ownerState.speedBoostUntil;
      const boostFactor = isBoosted ? 2.1 : 1.0;
      const bigFactor = b.isBig ? 0.88 : 1.0;
      const botFactor = this.profiles.get(b.ownerId)?.isBot ? 0.78 : 1;
      const targetSpeed = this.getBaseSpeed() * this.speedMultiplier * boostFactor * bigFactor * botFactor;

      const curSpd = Math.hypot(b.vx, b.vy) || 1;
      b.vx = (b.vx / curSpd) * targetSpeed;
      b.vy = (b.vy / curSpd) * targetSpeed;

      if (isBoosted || b.isBig) {
        b.trail.push({ x: b.x, y: b.y });
        if (b.trail.length > 7) b.trail.shift();
      } else if (b.trail.length > 0) {
        b.trail.shift();
      }

      const curC = Math.max(0, Math.min(this.cols - 1, Math.floor(b.x / cs)));
      const curR = Math.max(0, Math.min(this.rows - 1, Math.floor(b.y / cs)));
      if (this.grid[curR][curC] !== b.ownerId) {
        this.assignCell(curR, curC, b.ownerId, now, false);
        if (!ownerState.alive || this.roundEnded) continue;
      }

      const dist = targetSpeed * dt;
      const maxStep = Math.max(1.2, cs * 0.18);
      const steps = Math.max(1, Math.ceil(dist / maxStep));
      const subDt = dt / steps;
      const colRadius = Math.min(b.radius * 0.85, cs * 0.44);

      for (let s = 0; s < steps; s++) {
        if (!ownerState.alive || this.roundEnded) break;

        // STEP X
        const prevX = b.x;
        b.x += b.vx * subDt;

        if (b.x - b.radius < 0) {
          b.x = b.radius;
          b.vx = Math.abs(b.vx);
          this.nudgeAngle(b, targetSpeed);
        } else if (b.x + b.radius > arenaW) {
          b.x = arenaW - b.radius;
          b.vx = -Math.abs(b.vx);
          this.nudgeAngle(b, targetSpeed);
        } else {
          const hitX = this.findOverlappingForeignCell(b.x, b.y, colRadius, b.ownerId);
          if (hitX) {
            b.x = prevX;
            b.vx = -b.vx;
            this.nudgeAngle(b, targetSpeed);
            this.captureWithBall(b, hitX.r, hitX.c, now);
            this.checkWinCondition();
            if (this.roundEnded || !ownerState.alive) break;
          }
        }

        // STEP Y
        const prevY = b.y;
        b.y += b.vy * subDt;

        if (b.y - b.radius < 0) {
          b.y = b.radius;
          b.vy = Math.abs(b.vy);
          this.nudgeAngle(b, targetSpeed);
        } else if (b.y + b.radius > arenaH) {
          b.y = arenaH - b.radius;
          b.vy = -Math.abs(b.vy);
          this.nudgeAngle(b, targetSpeed);
        } else {
          const hitY = this.findOverlappingForeignCell(b.x, b.y, colRadius, b.ownerId);
          if (hitY) {
            b.y = prevY;
            b.vy = -b.vy;
            this.nudgeAngle(b, targetSpeed);
            this.captureWithBall(b, hitY.r, hitY.c, now);
            this.checkWinCondition();
            if (this.roundEnded || !ownerState.alive) break;
          }
        }
      }

      // Check map pickup collection
      for (let pIdx = this.pickups.length - 1; pIdx >= 0; pIdx--) {
        const pk = this.pickups[pIdx];
        const px = (pk.c + 0.5) * cs;
        const py = (pk.r + 0.5) * cs;
        if (Math.hypot(b.x - px, b.y - py) < b.radius + cs * 0.75) {
          this.pickups.splice(pIdx, 1);
          this.collectPickup(pk, b, now);
        }
      }
    }

    // Ball-to-ball elastic collisions (own & enemy balls bounce off each other!)
    this.resolveBallToBallCollisions(now);
  }

  nudgeAngle(ball, speed) {
    const jitter = (Math.random() - 0.5) * 0.08;
    let ang = Math.atan2(ball.vy, ball.vx) + jitter;
    let vx = Math.cos(ang) * speed;
    let vy = Math.sin(ang) * speed;

    const minAxis = speed * 0.18;
    if (Math.abs(vx) < minAxis) vx = (vx >= 0 ? 1 : -1) * minAxis;
    if (Math.abs(vy) < minAxis) vy = (vy >= 0 ? 1 : -1) * minAxis;

    const mag = Math.hypot(vx, vy);
    ball.vx = (vx / mag) * speed;
    ball.vy = (vy / mag) * speed;
  }

  // ----------------------------------------------------------
  // RENDERING
  // ----------------------------------------------------------
  render(now) {
    const ctx = this.ctx;
    const cs = this.cellSize;
    const w = this.cols * cs;
    const h = this.rows * cs;

    ctx.save();
    if (this.shakeTime > 0) {
      const mag = this.shakeIntensity * (this.shakeTime / 0.3);
      ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
    }

    if (!this._fieldGradient || this._fieldW !== w || this._fieldH !== h) {
      const gradient = ctx.createRadialGradient(w * 0.5, h * 0.34, 0, w * 0.5, h * 0.34, Math.max(w, h) * 0.82);
      gradient.addColorStop(0, '#fffdf7');
      gradient.addColorStop(0.58, '#fbf7ec');
      gradient.addColorStop(1, '#f1e9d8');
      this._fieldGradient = gradient;
      this._fieldW = w;
      this._fieldH = h;
    }
    ctx.fillStyle = this._fieldGradient;
    ctx.fillRect(0, 0, w, h);

    const territoryStats = new Map();
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const ownerId = this.grid[r][c];
        if (ownerId === null) continue;
        const x = c * cs;
        const y = r * cs;
        const profile = this.profiles.get(ownerId);
        ctx.fillStyle = profile ? profile.color : '#888';
        ctx.fillRect(x, y, cs, cs);

        let st = territoryStats.get(ownerId);
        if (!st) {
          st = { sumR: 0, sumC: 0, count: 0, minC: c, maxC: c, minR: r, maxR: r };
          territoryStats.set(ownerId, st);
        }
        st.sumR += r;
        st.sumC += c;
        st.count++;
        if (c < st.minC) st.minC = c;
        if (c > st.maxC) st.maxC = c;
        if (r < st.minR) st.minR = r;
        if (r > st.maxR) st.maxR = r;

        const flashAge = now - this.flashGrid[r][c];
        if (flashAge < 160) {
          ctx.fillStyle = `rgba(255, 255, 255, ${(1 - flashAge / 160) * 0.5})`;
          ctx.fillRect(x, y, cs, cs);
        }
      }
    }

    // Draw player nickname in the center of their territory when it is large enough
    for (const [ownerId, st] of territoryStats.entries()) {
      if (st.count < 14) continue;
      const rp = this.roundPlayers.get(ownerId);
      const profile = this.profiles.get(ownerId);
      if (!rp || !rp.alive || !profile) continue;
      const boxW = (st.maxC - st.minC + 1) * cs;
      const boxH = (st.maxR - st.minR + 1) * cs;
      if (boxW < 54 || boxH < 28) continue;

      const cx = (st.sumC / st.count + 0.5) * cs;
      const cy = (st.sumR / st.count + 0.5) * cs;
      const fontSize = Math.max(13, Math.min(26, Math.round(Math.min(boxW * 0.19, boxH * 0.28))));
      const label = profile.name.length > 12 ? `${profile.name.slice(0, 11)}…` : profile.name;

      ctx.save();
      ctx.font = `900 ${fontSize}px Nunito, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.22));
      ctx.strokeStyle = 'rgba(15, 11, 23, 0.72)';
      ctx.strokeText(label, cx, cy);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fillText(label, cx, cy);
      ctx.restore();
    }

    // Draw map pickups (pulsing glowing boxes)
    for (const pk of this.pickups) {
      const px = (pk.c + 0.5) * cs;
      const py = (pk.r + 0.5) * cs;
      const pulse = 1 + Math.sin(now * 0.008) * 0.14;
      const r = Math.max(7.5, cs * 0.72) * pulse;

      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 253, 248, 0.96)';
      ctx.fill();
      ctx.lineWidth = Math.max(2, cs * 0.08);
      ctx.strokeStyle = pk.color;
      ctx.stroke();

      ctx.font = `900 ${Math.max(10, Math.round(r * 1.15))}px Nunito, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#241b36';
      ctx.fillText(pk.icon, px, py + 0.5);
      ctx.restore();
    }

    // Draw shockwaves
    for (const sw of this.shockwaves) {
      const alpha = Math.max(0, sw.life / sw.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha * 0.85;
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw particles
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Draw balls with avatars, streak aura, freeze overlay, and expiry blink
    for (const b of this.balls) {
      const profile = this.profiles.get(b.ownerId);
      const rp = this.roundPlayers.get(b.ownerId);
      const isBoosted = rp && now < rp.speedBoostUntil;
      const isFrozen = rp && now < rp.frozenUntil;
      const isShielded = rp && now < rp.shieldUntil;
      const hasStreak = profile && profile.streak >= 2;

      // Blink gently during last 4 seconds of temporary ball life
      let alpha = 1;
      if (b.expiresAt !== null && b.expiresAt - now < 4000) {
        alpha = 0.55 + Math.sin(now * 0.025) * 0.35;
      }

      if (b.trail.length > 1 && !isFrozen) {
        for (let t = 0; t < b.trail.length; t++) {
          const pt = b.trail[t];
          const frac = (t + 1) / b.trail.length;
          ctx.save();
          ctx.globalAlpha = frac * 0.35;
          ctx.fillStyle = isBoosted ? '#25f4ee' : '#ffd166';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, b.radius * (0.45 + frac * 0.45), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }

      const drawR = Math.max(b.radius * 1.42, b.isBig ? 24 : 15.5);
      ctx.save();
      ctx.globalAlpha = alpha;

      if (isShielded) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, drawR + 6, 0, Math.PI * 2);
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#167fa3';
        ctx.stroke();
      }

      // Win streak fiery aura
      if (hasStreak) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, drawR + 3.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 159, 28, 0.45)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(b.x, b.y, drawR + 1.6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(b.x, b.y, drawR + 0.7, 0, Math.PI * 2);
      ctx.fillStyle = isFrozen ? '#38bdf8' : b.isBig ? '#ffd166' : isBoosted ? '#25f4ee' : '#ffffff';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(b.x, b.y, drawR - 0.8, 0, Math.PI * 2);
      ctx.clip();

      if (profile && profile.avatarImg && profile.avatarImg.complete && profile.avatarImg.naturalWidth > 0) {
        ctx.drawImage(profile.avatarImg, b.x - drawR, b.y - drawR, drawR * 2, drawR * 2);
      } else {
        ctx.fillStyle = profile ? profile.color : '#fff';
        ctx.fillRect(b.x - drawR, b.y - drawR, drawR * 2, drawR * 2);
      }

      if (isFrozen) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.48)';
        ctx.fillRect(b.x - drawR, b.y - drawR, drawR * 2, drawR * 2);
      }
      ctx.restore();

      // Status icon above ball: all balls of the active Leader wear a crown!
      const isLeaderBall = this.currentLeaderId !== null && b.ownerId === this.currentLeaderId;
      const icon = isFrozen ? '❄️' : isLeaderBall ? '👑' : b.isBig ? '🔥' : isBoosted ? '⚡' : hasStreak ? '🔥' : null;
      if (icon) {
        ctx.font = `${Math.max(8, Math.round(drawR * 0.85))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(icon, b.x, b.y - drawR - 3);
      }
    }

    // Draw chain lightning bolts
    for (const bolt of this.lightningBolts) {
      if (bolt.points.length < 2) continue;
      const alpha = Math.max(0, bolt.life / bolt.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 4.5;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(bolt.points[0].x, bolt.points[0].y);
      for (let i = 1; i < bolt.points.length; i++) {
        ctx.lineTo(bolt.points[i].x, bolt.points[i].y);
      }
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // Draw Leader Crown (80% transparent) + Progress Bar (50% transparent), no background
    if (this.currentLeaderId !== null && this.crownPos && !this.roundEnded) {
      const cx = Math.max(22, Math.min(w - 22, this.crownPos.x));
      const cy = Math.max(20, Math.min(h - 18, this.crownPos.y));
      const progress = Math.max(0, Math.min(1, this.leaderHoldSec / LEADER_BONUS_HOLD_SEC));
      const bob = Math.sin(now * 0.006) * 2;
      const barW = 36;
      const barH = 5;

      ctx.save();
      // Crown emoji — 80% transparent (0.20 opacity)
      ctx.globalAlpha = 0.22;
      ctx.font = '20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('👑', cx, cy - 6 + bob);

      // Progress bar under crown — 50% transparent (0.50 opacity)
      ctx.globalAlpha = 0.5;
      const barX = cx - barW / 2;
      const barY = cy + 8 + bob;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, barH, 3);
      ctx.fill();

      if (progress > 0) {
        const grad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
        grad.addColorStop(0, '#ffd166');
        grad.addColorStop(1, '#25f4ee');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(barX, barY, Math.max(3, barW * progress), barH, 3);
        ctx.fill();
      }
      ctx.restore();
    }

    // Draw floating event texts (+1 ШАР, БУМ, ВЫБЫЛ!)
    for (const ft of this.floatingTexts) {
      const alpha = Math.max(0, ft.life / ft.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = '800 12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(ft.text, ft.x, ft.y);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
      ctx.restore();
    }

    ctx.restore();
  }

  // ----------------------------------------------------------
  // TERRITORY BAR, TIMER, LEADERBOARD & UI
  // ----------------------------------------------------------
  renderTerritoryBar() {}

  updateTimerDisplay() {
    const el = document.getElementById('roundTimer');
    if (!el) return;
    if (this.soloOvertime && this.timeLeftSec <= 0) {
      if (el.textContent !== 'OT') el.textContent = 'OT';
      el.classList.add('urgent');
      return;
    }
    const total = Math.ceil(this.timeLeftSec);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    const text = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('urgent', total <= 30 && total > 0 && this.getAlivePlayers().length > 0);
  }

  updateLeaderboardRotation(dtMs, now) {
    const current = LB_ROTATION[this.lbIndex];
    if (now >= this.lbManualLockUntil) {
      this.lbElapsed += dtMs;
      if (this.lbElapsed >= current.duration) {
        this.lbElapsed = 0;
        this.lbIndex = (this.lbIndex + 1) % LB_ROTATION.length;
        this.updateLeaderboardTabs();
      }
    }
    const active = LB_ROTATION[this.lbIndex];
    const pct = Math.max(0, Math.min(100, (1 - this.lbElapsed / active.duration) * 100));
    document.getElementById('lbProgressBar').style.width = `${pct}%`;
  }

  updateLeaderboardTabs() {
    const mode = LB_ROTATION[this.lbIndex].mode;
    document.querySelectorAll('.lb-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    this.renderPodium();
  }

  renderPodium() {
    const mode = LB_ROTATION[this.lbIndex].mode;
    let ranked = [];

    if (mode === 'cells') {
      ranked = [...this.roundPlayers.values()]
        .filter((rp) => rp.alive)
        .map((rp) => ({
          profile: this.profiles.get(rp.id),
          value: rp.cells,
          label: `${rp.cells} cells`
        }))
        .sort((a, b) => b.value - a.value);
    } else if (mode === 'wins') {
      ranked = [...this.profiles.values()]
        .filter((p) => p.wins > 0)
        .map((p) => ({
          profile: p,
          value: p.wins,
          label: `🏆 ${p.wins}${p.streak >= 2 ? ` 🔥x${p.streak}` : ''}`
        }))
        .sort((a, b) => b.value - a.value);
    } else {
      ranked = [...this.profiles.values()]
        .filter((p) => p.donations > 0)
        .map((p) => ({
          profile: p,
          value: p.donations,
          label: `🪙 ${p.donations}`
        }))
        .sort((a, b) => b.value - a.value);
    }

    [1, 2, 3].forEach((slotNum, idx) => {
      const entry = ranked[idx];
      const avatarEl = document.getElementById(`avatar${slotNum}`);
      const nameEl = document.getElementById(`name${slotNum}`);
      const statEl = document.getElementById(`stat${slotNum}`);

      if (entry && entry.profile) {
        avatarEl.innerHTML = `<img src="${entry.profile.avatarUrl}" alt="" />`;
        avatarEl.style.background = entry.profile.color;
        nameEl.textContent = entry.profile.name;
        statEl.textContent = entry.label;
      } else {
        avatarEl.textContent = '?';
        avatarEl.style.background = '#2b324d';
        nameEl.textContent = slotNum === 1 ? 'Open' : '—';
        statEl.textContent = '0';
      }
    });
  }

  refreshUI() {
    const alive = this.getAlivePlayers();
    document.getElementById('aliveCount').textContent = alive.length;
    document.getElementById('rosterCount').textContent = `${alive.length} / ${this.roundPlayers.size}`;

    const select = document.getElementById('giftTargetSelect');
    const prevVal = select.value;
    select.innerHTML = '<option value="random">🎲 Random alive player</option>';
    for (const rp of alive) {
      const p = this.profiles.get(rp.id);
      if (!p) continue;
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${p.name} (${rp.cells} cells, ${rp.ballCount} balls)`;
      select.appendChild(opt);
    }
    if ([...select.options].some((o) => o.value === prevVal)) select.value = prevVal;

    const rosterEl = document.getElementById('rosterList');
    const allRound = [...this.roundPlayers.values()].sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      return b.cells - a.cells;
    });

    if (allRound.length === 0) {
      rosterEl.innerHTML = '<div class="roster-empty">No players yet</div>';
    } else {
      rosterEl.innerHTML = '';
      const now = performance.now();
      for (const rp of allRound) {
        const p = this.profiles.get(rp.id);
        if (!p) continue;
        const boostSec = Math.max(0, Math.ceil((rp.speedBoostUntil - now) / 1000));
        const freezeSec = Math.max(0, Math.ceil((rp.frozenUntil - now) / 1000));
        const tag = freezeSec > 0 ? ` • ❄️${freezeSec}s` : boostSec > 0 ? ` • ⚡${boostSec}s` : '';
        const streakTag = p.streak >= 2 ? ` 🔥x${p.streak}` : '';
        const item = document.createElement('div');
        item.className = `roster-item${rp.alive ? '' : ' eliminated'}`;
        item.innerHTML = `
          <div class="roster-avatar" style="border-color:${p.color}"><img src="${p.avatarUrl}" alt="" /></div>
          <div class="roster-info">
            <div class="roster-name">${this.escapeHtml(p.name)}${streakTag}</div>
            <div class="roster-meta">${rp.cells} cells • ${rp.ballCount} balls • 🏆 ${p.wins}${tag}</div>
          </div>
          ${
            rp.alive
              ? `<div class="roster-actions">
                  <button class="roster-mini-btn" data-act="rose" data-id="${p.id}" title="+1 ball">🌹</button>
                  <button class="roster-mini-btn" data-act="donut" data-id="${p.id}" title="Speed x2">🍩</button>
                  <button class="roster-mini-btn" data-act="lion" data-id="${p.id}" title="Mega ball">🦁</button>
                 </div>`
              : `<button class="roster-mini-btn" data-act="bomb" data-id="${p.id}" title="Drop Bomb on Leader">💣</button>`
          }
        `;
        rosterEl.appendChild(item);
      }

      rosterEl.querySelectorAll('.roster-mini-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = Number(btn.dataset.id);
          const act = btn.dataset.act;
          if (act === 'rose') this.sendGiftRose(id);
          else if (act === 'donut') this.sendGiftDonut(id);
          else if (act === 'lion') this.sendGiftLion(id);
          else if (act === 'bomb') this.sendGiftBomb(id, 2);
        });
      });
    }

    this.renderPodium();
    this.renderTerritoryBar();
  }

  addChatMessage(type, author, color, text) {
    const container = document.getElementById('chatMessages');
    const div = document.createElement('div');
    div.className = `chat-msg ${type}`;
    if (type === 'system') {
      div.innerHTML = `<span class="chat-badge">SYS</span><span>${this.escapeHtml(text)}</span>`;
    } else {
      div.innerHTML = `<span class="chat-author" style="color:${color}">${this.escapeHtml(author)}</span><span>${this.escapeHtml(text)}</span>`;
    }
    container.appendChild(div);
    while (container.children.length > 40) container.removeChild(container.firstChild);
    container.scrollTop = container.scrollHeight;
  }

  escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // ----------------------------------------------------------
  // UI EVENTS
  // ----------------------------------------------------------
  bindUI() {
    document.getElementById('modeSelect').addEventListener('change', (e) => {
      this.currentMode = e.target.value;
      this.startNewRound();
    });

    document.getElementById('btnStartPollNow').addEventListener('click', () => {
      this.startModePoll();
    });

    document.getElementById('btnAddPlayer').addEventListener('click', () => this.addViewer());
    document.getElementById('btnAddFive').addEventListener('click', () => {
      for (let i = 0; i < 5; i++) this.addViewer();
    });

    const customInput = document.getElementById('customNameInput');
    const addCustom = () => {
      this.addViewer(customInput.value);
      customInput.value = '';
    };
    document.getElementById('btnAddCustom').addEventListener('click', addCustom);
    customInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addCustom();
    });

    const getGiftTarget = () => {
      const val = document.getElementById('giftTargetSelect').value;
      return val === 'random' ? 'random' : Number(val);
    };

    document.getElementById('btnGiftRose').addEventListener('click', () => this.sendGiftRose(getGiftTarget()));
    document.getElementById('btnGiftDonut').addEventListener('click', () => this.sendGiftDonut(getGiftTarget()));
    document.getElementById('btnGiftLion').addEventListener('click', () => this.sendGiftLion(getGiftTarget()));
    document.getElementById('btnGiftBomb').addEventListener('click', () => this.sendGiftBomb(getGiftTarget(), 2));
    document.getElementById('btnGiftFreeze').addEventListener('click', () => this.sendGiftFreeze(getGiftTarget()));
    document.getElementById('btnGiftLightning').addEventListener('click', () => this.sendGiftLightning(getGiftTarget()));

    document.getElementById('btnObsMode').addEventListener('click', () => this.setObsMode(true));
    document.getElementById('btnExitObs').addEventListener('click', () => this.setObsMode(false));
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('obs-mode')) {
        this.setObsMode(false);
      }
    });

    document.getElementById('btnExpandArena').addEventListener('click', () => this.resizeGridLive(4, 6));
    document.getElementById('btnShrinkArena').addEventListener('click', () => this.resizeGridLive(-4, -6));

    const speedSlider = document.getElementById('speedSlider');
    speedSlider.addEventListener('input', () => {
      this.speedMultiplier = Number(speedSlider.value);
      document.getElementById('speedValue').textContent = `${this.speedMultiplier.toFixed(1)}x`;
    });

    document.getElementById('timerDurationSelect').addEventListener('change', (e) => {
      this.roundDurationSec = Number(e.target.value);
      this.timeLeftSec = this.roundDurationSec;
      this.updateTimerDisplay();
    });

    const btnPause = document.getElementById('btnPause');
    btnPause.addEventListener('click', () => {
      this.paused = !this.paused;
      btnPause.textContent = this.paused ? '▶️ Resume' : '⏸️ Pause';
    });

    const btnSound = document.getElementById('btnSound');
    btnSound.addEventListener('click', () => {
      this.sound.enabled = !this.sound.enabled;
      btnSound.textContent = this.sound.enabled ? '🔊 SFX: On' : '🔇 SFX: Off';
    });

    const btnVoice = document.getElementById('btnVoice');
    btnVoice.addEventListener('click', () => {
      this.sound.voiceEnabled = !this.sound.voiceEnabled;
      btnVoice.textContent = this.sound.voiceEnabled ? '🗣️ Voice: On' : '🔇 Voice: Off';
      if (this.sound.voiceEnabled) this.sound.speak('Voice enabled!', true);
    });

    document.getElementById('btnNewRound').addEventListener('click', () => this.startNewRound());
    document.getElementById('btnResetAll').addEventListener('click', () => this.resetAll());

    document.querySelectorAll('.lb-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = LB_ROTATION.findIndex((item) => item.mode === btn.dataset.mode);
        if (idx !== -1) {
          this.lbIndex = idx;
          this.lbElapsed = 0;
          this.lbManualLockUntil = performance.now() + 4000;
          this.updateLeaderboardTabs();
        }
      });
    });
  }

  setObsMode(enabled) {
    document.body.classList.toggle('obs-mode', enabled);
    document.getElementById('btnExitObs').classList.toggle('hidden', !enabled);
    setTimeout(() => this.resizeCanvas(), 30);
  }

  // ----------------------------------------------------------
  // MAIN LOOP
  // ----------------------------------------------------------
  loop(now) {
    const dtMs = Math.min(50, now - this.lastTime);
    const dt = dtMs / 1000;
    this.lastTime = now;

    this.updatePhysics(dt, now);
    this.render(now);
    this.updateLeaderboardRotation(dtMs, now);

    if (!this._lastUiSync || now - this._lastUiSync > 250) {
      this._lastUiSync = now;
      this.renderPodium();
      this.renderTerritoryBar();
      if (this.roundPlayers.size > 0) this.updateRosterCountsOnly(now);
    }

    requestAnimationFrame((t) => this.loop(t));
  }

  updateRosterCountsOnly(now) {
    const items = document.querySelectorAll('#rosterList .roster-item');
    const allRound = [...this.roundPlayers.values()].sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      return b.cells - a.cells;
    });
    if (items.length !== allRound.length) {
      this.refreshUI();
      return;
    }
    items.forEach((el, idx) => {
      const rp = allRound[idx];
      const p = this.profiles.get(rp.id);
      if (!p) return;
      const meta = el.querySelector('.roster-meta');
      if (meta) {
        const boostSec = Math.max(0, Math.ceil((rp.speedBoostUntil - now) / 1000));
        const freezeSec = Math.max(0, Math.ceil((rp.frozenUntil - now) / 1000));
        const tag = freezeSec > 0 ? ` • ❄️${freezeSec}s` : boostSec > 0 ? ` • ⚡${boostSec}s` : '';
        meta.textContent = `${rp.cells} cells • ${rp.ballCount} balls • 🏆 ${p.wins}${tag}`;
      }
    });
  }
}
