'use strict';

const view = (id) => document.getElementById(id);
const item = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const STARTER_BOTS = ['Pip', 'Dot', 'Zig'].map((name) => ({ id: `bot:${name}`, name }));
const number = new Intl.NumberFormat('en-US');
const WARMUP_SECONDS = 20;
const OVERLAY_PROTOCOL = 2;
const GIFT_NOTICE_MS = 2500;
const RESTART_REQUIRED = 'Restart the Arena server with start.bat, then refresh this page.';

async function overlayRequest(path, body) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(2500)
  });
  if (!response.ok) throw Object.assign(new Error('Overlay sync failed'), { status: response.status });
  return response.json();
}

function giftArt(gift, effect) {
  const box = item('div', effect.icon || '🎁', 'gift-art');
  box.style.setProperty('--gift-color', /^#[\da-f]{6}$/i.test(effect.accent) ? effect.accent : '#c7b5ff');
  if (/^https:\/\//i.test(gift.image) || /^\/(?:uploads|assets)\/[\w./-]+$/i.test(gift.image)) {
    const img = item('img');
    img.alt = '';
    img.addEventListener('error', () => img.remove(), { once: true });
    img.src = gift.image;
    box.append(img);
  }
  return box;
}

class BroadcastArena extends TerritoryArenaGame {
  likesEntry() {
    return this.settings.joinViaLikes && this.settings.likesToJoin > 0
      ? `${number.format(this.settings.likesToJoin)} likes to join free` : '';
  }

  applyConfig(config) {
    const { settings } = config;
    if (config.revision <= this.configRevision) return;
    this.configRevision = config.revision;
    this.settings = { ...this.settings, ...settings };
    window.applyArenaLayout?.(settings);
    this.sound.enabled = settings.sound;
    const command = settings.joinCommand || '!join';
    const likes = this.likesEntry();
    const chat = item('div', undefined, likes ? 'join-sub join-alternative' : 'join-line');
    chat.append(likes ? 'Or type ' : 'Type ', item('kbd', command), likes ? ' in chat' : ' to play free.');
    view('joinHint').replaceChildren(item('strong', 'Claim the most territory.'),
      ...(likes ? [item('div', likes, 'join-line likes-entry')] : []), chat);
    view('joinHint').hidden = settings.showJoinHint === false;
    view('emptyHint').textContent = likes || `Type ${command} to play free`;
    this.gifts = config.gifts
      .filter((gift) => gift.enabled && gift.effect)
      .sort((a, b) => (a.coins || 0) - (b.coins || 0));
    this.renderShelf();
    this.renderReady();
  }

  cardsPerPage() {
    return Math.min(this.settings.showcaseCount || 3, 3, this.gifts.length);
  }

  renderShelf() {
    const track = view('giftTrack');
    const count = this.cardsPerPage();
    if (!count) {
      track.replaceChildren(item('div', 'No gifts', 'shelf-empty'));
      return;
    }
    const makeCard = (gift) => {
      const effect = this.getEffectMeta(gift.effect);
      const card = item('article', undefined, 'gift-card');
      const label = effect.short;
      card.title = `${gift.name} · ${effect.description}`;
      card.setAttribute('aria-label', card.title);
      card.style.setProperty('--gift-color', /^#[\da-f]{6}$/i.test(effect.accent) ? effect.accent : '#c7b5ff');
      const text = item('div', undefined, 'gift-text');
      const topRow = item('div', undefined, 'gift-card-top');
      topRow.append(item('strong', gift.name || label));
      if (this.settings.showCoins && gift.coins > 0) {
        topRow.append(item('span', `◈${gift.coins.toLocaleString('en-US')}`, 'gift-coins'));
      }
      text.append(topRow, item('small', label));
      card.append(giftArt(gift, effect), text);
      return card;
    };
    track.replaceChildren(...this.gifts.slice(0, count).map(makeCard));
  }

  prepareField(duration = this.settings.roundSeconds, speed = this.settings.speed) {
    this.cols = this.settings.gridCols;
    this.rows = this.settings.gridRows;
    this.roundDurationSec = duration;
    this.timeLeftSec = this.roundDurationSec;
    this.speedMultiplier = speed;
    this.initGrid();
    this.resizeCanvas();
    this.updateTimerDisplay();
  }

  startNewRound() {
    clearInterval(this.countdownTimer);
    const played = new Set([...this.roundPlayers.keys()].map((id) => this.profiles.get(id)?.externalId));
    const waiting = [...this.nextPlayers.keys()].filter((id) => !played.has(id));
    this.participants = new Map([...new Set([...waiting,
      ...[...this.participants.keys()].filter((id) => !played.has(id)), ...this.participants.keys()
    ])].map((id) => [id, this.participants.get(id) || this.nextPlayers.get(id)]));
    this.roundNumber++;
    this.phase = 'countdown';
    this.readyMs = 5000;
    this.soloOvertime = false;
    this.roundEnded = false;
    this.winnerDeadline = null;
    this.winnerReason = null;
    this.warmup = false;
    if (this.paused) this.pauseStartedAt = performance.now();
    this.currentLeaderId = null;
    this.leaderHoldSec = 0;
    this.crownPos = null;
    this.roundPlayers.clear();
    this.balls = [];
    this.pickups = [];
    this.particles = [];
    this.shockwaves = [];
    this.lightningBolts = [];
    this.floatingTexts = [];
    this.shakeTime = 0;
    this.lastPickupSpawnAt = performance.now();
    view('winnerOverlay').classList.add('hidden');
    view('elimToastLayer').replaceChildren();
    this.prepareField();
    this.nextPlayers = new Map(this.participants);
    this.readySignature = '';
    this.refreshUI();
    this.renderReady();
  }

  launchRound() {
    this.phase = 'active';
    const waiting = [...this.nextPlayers.values()];
    this.nextPlayers.clear();
    view('readyOverlay').classList.add('hidden');
    for (const user of waiting) {
      if (!this.addViewer(user, { silent: true })) this.queuePlayer(user);
    }
    if (!this.humanCount()) {
      this.warmup = true;
      this.timeLeftSec = WARMUP_SECONDS;
      for (const user of STARTER_BOTS) this.addViewer({ ...user, name: `${user.name} [BOT]` }, { isBot: true, silent: true });
      this.updateTimerDisplay();
    }
    this.flushLikeBonuses();
    this.lastPickupSpawnAt = performance.now();
    this.refreshUI();
  }

  renderReady() {
    view('readyOverlay').classList.toggle('hidden', this.phase !== 'countdown');
    if (this.phase !== 'countdown') return;
    const seconds = Math.ceil(this.readyMs / 1000);
    const count = view('readyCount');
    if (count.textContent !== String(seconds)) {
      count.textContent = seconds;
      count.classList.remove('pop');
      void count.offsetWidth;
      count.classList.add('pop');
    }
    const players = [...this.nextPlayers.values()];
    const shown = players.slice(0, this.settings.maxPlayers);
    const names = shown.slice(0, 6).map((user) => user.name || user.username || 'Viewer');
    const entry = this.likesEntry() || `Type ${this.settings.joinCommand || '!join'} to play free`;
    const signature = JSON.stringify([names, shown.length, players.length, entry]);
    if (this.readySignature === signature) return;
    this.readySignature = signature;
    view('readyPlayers').replaceChildren(...names.map((name) => item('li', name)));
    const queue = players.length > shown.length ? ` · ${players.length - shown.length} in queue` : '';
    view('readySummary').textContent = shown.length
      ? `${shown.length} ready${shown.length > 6 ? ` · +${shown.length - 6} more` : ''}${queue}`
      : `Lobby open · ${entry}`;
  }

  queuePlayer(user) {
    if (user?.id && !String(user.id).startsWith('bot:')) this.participants.set(user.id, user);
    if (!this.nextPlayers.has(user.id)) this.nextPlayers.set(user.id, user);
    this.renderReady();
    return [...this.nextPlayers.keys()].indexOf(user.id) + 1;
  }

  join(user, viaLikes = false) {
    if (user?.id) this.participants.set(user.id, user);
    const profile = this.getProfileByExternalId(user.id);
    if (this.isProfileAlive(profile) && !this.roundEnded) return profile;
    const queue = () => {
      const alreadyWaiting = this.nextPlayers.has(user.id);
      const position = this.queuePlayer(user);
      if (!alreadyWaiting) this.showNotice(`${user.name} · ${viaLikes ? 'Likes accepted · ' : ''}Queue #${position} for the next round`);
      return null;
    };
    if (this.phase !== 'active' || this.roundEnded || (profile && this.roundPlayers.has(profile.id))) {
      return queue();
    }
    if (this.warmup) {
      this.warmup = false;
      this.roundPlayers.clear();
      this.balls = [];
      this.pickups = [];
      this.currentLeaderId = null;
      this.leaderHoldSec = 0;
      this.prepareField(this.roundDurationSec, this.speedMultiplier);
    }
    if (this.humanCount() >= this.settings.maxPlayers) return queue();
    const joined = this.addViewer(user, { silent: true });
    if (!joined) return queue();
    this.nextPlayers.delete(user.id);
    this.sound.join();
    this.showNotice(`${joined.name} · ${viaLikes ? 'You joined with likes' : 'You joined'}`, joined.color);
    if (!this.paused) this.awardLikeBalls(joined);
    return joined;
  }

  handleLike(user, count) {
    if (!this.settings.joinViaLikes || this.settings.likesToJoin <= 0) return;
    const amount = Math.max(0, Math.floor(Number(count) || 0));
    if (!amount) return;
    const threshold = this.settings.likesToJoin;
    const nextCredits = Math.min(Number.MAX_SAFE_INTEGER, (this.likeCredits.get(user.id) || 0) + amount);
    this.likeCredits.set(user.id, nextCredits);

    const profile = this.getProfileByExternalId(user.id);
    const inThisRound = Boolean(profile && this.roundPlayers.has(profile.id));
    const eliminatedThisRound = inThisRound && !this.roundPlayers.get(profile.id).alive;

    // Auto-join via likes if the viewer is not in this round yet (never rejoin if eliminated!)
    if (!inThisRound && !this.participants.has(user.id) && nextCredits >= threshold) {
      this.likeCredits.set(user.id, nextCredits - threshold);
      this.join(user, true);
      return;
    }

    if (!eliminatedThisRound && this.phase === 'active' && !this.roundEnded && !this.paused) {
      this.awardLikeBalls(profile);
    }
  }

  awardLikeBalls(profile) {
    if (!this.isProfileAlive(profile) || profile.isBot || !this.settings.joinViaLikes || this.settings.likesToJoin <= 0) return;
    const threshold = this.settings.likesToJoin;
    const credits = this.likeCredits.get(profile.externalId) || 0;
    const balls = Math.min(5, Math.floor(credits / threshold));
    if (!balls) return;
    const added = this.effectBall(profile, balls, LIKE_BALL_TTL_MS, true);
    if (!added) return;
    this.likeCredits.set(profile.externalId, credits - added * threshold);
  }

  flushLikeBonuses() {
    for (const player of this.getAlivePlayers()) this.awardLikeBalls(this.profiles.get(player.id));
  }

  deliverGift({ event: { gift, user }, total, applied }, budget) {
    const wait = (reason) => ({ amount: 0, reason });
    if (this.paused) return wait('Paused');
    if (this.phase !== 'active' || this.roundEnded) {
      if (this.settings.giftAutoJoin) this.queuePlayer(user);
      return wait('Waiting for round start');
    }
    const profile = this.getProfileByExternalId(user.id);
    let player = profile;
    if (!this.isProfileAlive(profile)) {
      if (!this.settings.giftAutoJoin && !this.participants.has(user.id)) return wait(this.likesEntry() || `Type ${this.settings.joinCommand || '!join'} to enter`);
      if (profile && this.roundPlayers.has(profile.id)) {
        this.queuePlayer(user);
        return wait('Player out; waiting for the next round');
      }
      if (!this.nextPlayers.has(user.id) || this.warmup || this.humanCount() < this.settings.maxPlayers) player = this.join(user);
      if (!this.isProfileAlive(player)) return wait(`Waiting for a player slot · queue #${this.queuePlayer(user)}`);
    }
    const limit = Math.min(total - applied, budget);
    let amount = 0;
    const balls = ['ball', 'multiball', 'mega'].includes(gift.effect);
    if (gift.effect === 'ball' || gift.effect === 'multiball') {
      amount = this.effectBall(player, limit);
    } else {
      const attempts = gift.effect === 'mega' ? limit : Math.min(limit, 2);
      while (amount < attempts && !this.roundEnded && this.isProfileAlive(player) && this.applyEffect(gift.effect, player, 1)) amount++;
    }
    return { amount, reason: applied + amount === total ? 'Delivered' : amount === limit
      ? 'More delivery pending' : balls ? 'Waiting for ball capacity' : 'Waiting for a target, cells or effect capacity' };
  }

  setPaused(paused, flush = true) {
    if (paused === this.paused) return;
    const now = performance.now();
    if (paused) this.pauseStartedAt = now;
    else {
      const duration = now - (this.pauseStartedAt ?? now);
      for (const ball of this.balls) if (ball.expiresAt !== null) ball.expiresAt += duration;
      for (const player of this.roundPlayers.values()) {
        for (const key of ['speedBoostUntil', 'frozenUntil', 'shieldUntil']) {
          if (player[key] > this.pauseStartedAt) player[key] += duration;
        }
      }
      if (this.winnerDeadline) this.winnerDeadline += Date.now() - this.pauseWallAt;
    }
    this.paused = paused;
    if (paused) this.pauseWallAt = Date.now();
    if (!paused && flush && this.phase === 'active' && !this.roundEnded) this.flushLikeBonuses();
  }

  resetAll() {
    this.setPaused(false, false);
    this.nextPlayers.clear();
    this.participants.clear();
    this.likeCredits.clear();
    this.profiles.clear();
    this.roundNumber = 0;
    this.lastWinnerId = null;
    this.winnerToShow = null;
    this.colorIndex = 0;
    this.nextPlayerId = 1;
    view('elimToastLayer').replaceChildren();
    this.startNewRound();
  }

  serializeSnapshot() {
    if (!this.phase) return null;
    const now = this.paused ? this.pauseStartedAt : performance.now();
    return {
      v: 1,
      roundNumber: this.roundNumber,
      phase: this.phase,
      readyMs: this.readyMs,
      timeLeftSec: this.timeLeftSec,
      roundDurationSec: this.roundDurationSec,
      speedMultiplier: this.speedMultiplier,
      warmup: this.warmup,
      winnerReason: this.winnerReason,
      winnerDeadline: this.winnerDeadline ? this.winnerDeadline + (this.paused ? Date.now() - this.pauseWallAt : 0) : null,
      roundEnded: this.roundEnded,
      paused: this.paused,
      cols: this.cols,
      rows: this.rows,
      grid: this.grid,
      nextPlayerId: this.nextPlayerId,
      colorIndex: this.colorIndex,
      lastWinnerId: this.lastWinnerId,
      profiles: [...this.profiles.values()].map((p) => ({
        id: p.id, externalId: p.externalId, name: p.name, color: p.color,
        avatarUrl: p.avatarUrl, fallbackAvatarUrl: p.fallbackAvatarUrl,
        isBot: Boolean(p.isBot), wins: p.wins || 0, donations: p.donations || 0,
        demoDonations: p.demoDonations || 0, streak: p.streak || 0
      })),
      roundPlayers: [...this.roundPlayers.values()].map((rp) => ({
        id: rp.id, cells: rp.cells, alive: rp.alive, ballCount: rp.ballCount,
        speedBoostRem: Math.max(0, (rp.speedBoostUntil || 0) - now),
        frozenRem: Math.max(0, (rp.frozenUntil || 0) - now),
        shieldRem: Math.max(0, (rp.shieldUntil || 0) - now)
      })),
      balls: this.balls.map((b) => ({
        ownerId: b.ownerId,
        cx: b.x / (this.cellSize || 1),
        cy: b.y / (this.cellSize || 1),
        vx: b.vx / (this.cellSize || 1),
        vy: b.vy / (this.cellSize || 1),
        isBig: Boolean(b.isBig),
        expiresRem: b.expiresAt !== null ? Math.max(0, b.expiresAt - now) : null
      })),
      participants: [...(this.participants?.entries() || [])],
      nextPlayers: [...(this.nextPlayers?.entries() || [])],
      likeCredits: [...(this.likeCredits?.entries() || [])]
    };
  }

  restoreSnapshot(snap) {
    if (!snap || snap.v !== 1 || !Array.isArray(snap.grid) || !snap.cols || !snap.rows) return false;
    const now = performance.now();
    this.cols = snap.cols;
    this.rows = snap.rows;
    this.speedMultiplier = snap.speedMultiplier || this.settings.speed;
    this.roundNumber = Number(snap.roundNumber) || 1;
    this.phase = snap.phase || 'active';
    this.readyMs = Number(snap.readyMs) || 0;
    this.roundDurationSec = Number(snap.roundDurationSec) || this.settings.roundSeconds;
    this.timeLeftSec = Number.isFinite(snap.timeLeftSec) ? snap.timeLeftSec : this.roundDurationSec;
    this.soloOvertime = false;
    this.warmup = Boolean(snap.warmup);
    this.roundEnded = Boolean(snap.roundEnded);
    this.paused = Boolean(snap.paused);
    this.pauseStartedAt = now;
    this.pauseWallAt = Date.now();
    this.winnerReason = snap.winnerReason || 'Round winner';
    this.winnerDeadline = snap.winnerDeadline ? snap.winnerDeadline + (this.paused ? Math.max(0, Date.now() - (snap.savedAt || Date.now())) : 0) : Date.now();
    this.nextPlayerId = Number(snap.nextPlayerId) || 1;
    this.colorIndex = Number(snap.colorIndex) || 0;
    this.lastWinnerId = snap.lastWinnerId ?? null;

    this.grid = snap.grid.map((row) => row.slice());
    this.flashGrid = Array.from({ length: this.rows }, () => Array(this.cols).fill(0));
    this.resizeCanvas();

    this.profiles.clear();
    for (const p of (snap.profiles || [])) {
      const avatarImg = new Image();
      avatarImg.addEventListener('error', () => {
        if (p.fallbackAvatarUrl && avatarImg.src !== p.fallbackAvatarUrl) avatarImg.src = p.fallbackAvatarUrl;
      }, { once: true });
      avatarImg.src = p.avatarUrl || p.fallbackAvatarUrl || '';
      this.profiles.set(p.id, { ...p, avatarImg });
    }

    this.roundPlayers.clear();
    for (const rp of (snap.roundPlayers || [])) {
      this.roundPlayers.set(rp.id, {
        id: rp.id, cells: rp.cells, alive: rp.alive, ballCount: rp.ballCount,
        speedBoostUntil: rp.speedBoostRem > 0 ? now + rp.speedBoostRem : 0,
        frozenUntil: rp.frozenRem > 0 ? now + rp.frozenRem : 0,
        shieldUntil: rp.shieldRem > 0 ? now + rp.shieldRem : 0
      });
    }

    const cs = this.cellSize;
    this.balls = (snap.balls || []).map((b) => ({
      ownerId: b.ownerId,
      x: b.cx * cs,
      y: b.cy * cs,
      vx: b.vx * cs,
      vy: b.vy * cs,
      radius: this.getBallRadius(b.isBig),
      isBig: Boolean(b.isBig),
      expiresAt: b.expiresRem !== null && b.expiresRem !== undefined ? now + b.expiresRem : null,
      trail: []
    }));

    this.participants = new Map(snap.participants || []);
    this.nextPlayers = new Map(snap.nextPlayers || []);
    this.likeCredits = new Map(snap.likeCredits || []);
    view('readyOverlay').classList.toggle('hidden', this.phase !== 'countdown');
    const winner = this.roundEnded && this.profiles.get(this.lastWinnerId);
    if (winner && this.winnerDeadline > Date.now()) {
      this.renderWinner(winner, this.winnerReason);
      this.updateWinnerCountdown();
    } else if (this.roundEnded) this.startNewRound();
    else view('winnerOverlay').classList.add('hidden');
    this.updateTimerDisplay();
    this.refreshUI();
    return true;
  }

  presentWinner(profile, reason) {
    this.winnerReason = this.warmup ? 'Bot warm-up complete' : reason;
    this.winnerDeadline = Date.now() + this.settings.autoNextRoundSec * 1000;
    this.winnerToShow = profile.id;
  }

  updateWinnerCountdown() {
    const remaining = this.winnerDeadline - (this.paused ? this.pauseWallAt : Date.now());
    view('winnerCountdown').textContent = this.paused ? 'Next round paused' : `Next round in ${Math.max(0, Math.ceil(remaining / 1000))}s`;
    if (!this.paused && remaining <= 0) this.startNewRound();
  }

  handleEvent(event) {
    if (!event) return;
    if (event.type === 'viewers') { this.setViewerCount(event.count); return; }
    if (event.type === 'liveStatus' && !event.live) this.setViewerCount(0);
    if (!event.user?.id || event.user.id === 'guest') return;
    const join = event.type === 'chat' && event.join === true;
    if (join) this.join(event.user);
    if (event.type === 'like') this.handleLike(event.user, event.count);
  }

  handleCommand(command, payload = {}) {
    if (command === 'newRound') {
      this.setPaused(false, false);
      this.startNewRound();
    }
    if (command === 'reset') this.resetAll();
    if (command === 'pause') this.setPaused(typeof payload.paused === 'boolean' ? payload.paused : !this.paused);
    if (command === 'start') this.setPaused(false);
    if (command === 'sound') this.sound.enabled = payload.enabled === true;
    if (command === 'showHint' || command === 'hideHint') view('joinHint').hidden = command === 'hideHint';
    if (command === 'grantEffect' && this.phase === 'active' && !this.roundEnded && !this.paused) {
      const profile = this.profiles.get(Number(payload.playerId));
      if (profile && this.isProfileAlive(profile)) {
        this.applyEffect(payload.effect || 'ball', profile, Number(payload.count) || 1);
        this.refreshUI();
      }
    }
    if (command === 'removePlayer') {
      this.removePlayerFromArena(Number(payload.playerId));
    }
  }

  removePlayerFromArena(playerId) {
    const profile = this.profiles.get(playerId);
    if (!profile) return;
    // Clear all cells owned by this player
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.grid[r][c] === playerId) this.grid[r][c] = null;
      }
    }
    this.balls = this.balls.filter((b) => b.ownerId !== playerId);
    this.roundPlayers.delete(playerId);
    if (profile.externalId) {
      this.participants?.delete(profile.externalId);
      this.nextPlayers?.delete(profile.externalId);
    }
    if (this.currentLeaderId === playerId) {
      this.currentLeaderId = null;
      this.leaderHoldSec = 0;
      this.crownPos = null;
    }
    this.refreshUI();
  }

  showGiftAlert({ gift, user, count }) {
    if (this.settings.giftAlerts === false) return;
    const banner = view('giftAlert');
    const text = item('div');
    text.append(item('strong', `${gift.name} ×${number.format(count)}`), item('small', user.name || 'Viewer'));
    banner.replaceChildren(giftArt(gift, this.getEffectMeta(gift.effect)), text);
    banner.classList.remove('hidden');
    clearTimeout(this.giftTimer);
    this.nextGiftNoticeAt = performance.now() + GIFT_NOTICE_MS;
    this.giftTimer = setTimeout(() => banner.classList.add('hidden'), GIFT_NOTICE_MS);
  }

  showNotice(text, color) {
    if (this.staging) return;
    const toast = view('playNotice');
    toast.textContent = text;
    toast.style.setProperty('--notice-color', color || '#fff');
    toast.classList.remove('hidden');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => toast.classList.add('hidden'), 3200);
  }

  showEventToast() {}
  addFloatingText() {}

  addFeed() {}
  updateLikeLadder() {}

  triggerShake(duration, intensity) {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) super.triggerShake(duration, intensity);
  }

  addChatMessage() {}

  renderPodium() {
    const ranked = this.getAlivePlayers().map((player) => ({ profile: this.profiles.get(player.id), value: player.cells }));
    ranked.sort((a, b) => b.value - a.value || a.profile.id - b.profile.id);
    const emptyNames = ['Open', '—', '—'];
    [1, 2, 3].forEach((slot, index) => {
      const player = ranked[index];
      const profile = player?.profile;
      const avatar = view(`avatar${slot}`);
      view(`podiumSlot${slot}`).classList.toggle('empty', !profile);
      if (avatar.dataset.player !== String(profile?.id || '')) {
        avatar.dataset.player = String(profile?.id || '');
        avatar.replaceChildren();
        if (profile) {
          const img = item('img');
          img.alt = '';
          img.addEventListener('error', () => { img.src = profile.fallbackAvatarUrl; }, { once: true });
          img.src = profile.avatarUrl;
          avatar.append(img);
        }
      }
      const name = view(`name${slot}`);
      name.textContent = profile?.name || emptyNames[index];
      name.title = profile?.name || '';
      view(`stat${slot}`).textContent = player ? `${number.format(player.value)} cells` : '';
    });
  }

  refreshUI() {
    const alive = this.getAlivePlayers().length;
    view('aliveCount').textContent = alive;
    view('roundFormat').textContent = this.warmup ? 'Bot warm-up' : this.roundEnded ? 'Results' : this.phase === 'countdown' ? 'Lobby' : 'Time left';
    view('pauseLabel').classList.toggle('hidden', !this.paused);
    view('arenaHint').classList.toggle('hidden', alive > 0 || this.roundEnded || this.phase === 'countdown');
    this.renderPodium();
  }

  renderTerritoryBar() {}

  stateForPanel() {
    return {
      warmup: this.warmup,
      timeLeftSec: Math.ceil(this.phase === 'countdown' ? this.readyMs / 1000 : this.timeLeftSec),
      phase: this.roundEnded ? 'ended' : this.phase, queueLength: this.nextPlayers.size,
      queue: [...this.nextPlayers.values()].slice(0, 30).map(({ name }) => name),
      paused: this.paused, roundEnded: this.roundEnded, aliveCount: this.getAlivePlayers().length,
      players: this.getAlivePlayers().sort((a, b) => b.cells - a.cells).map((rp) => {
        const p = this.profiles.get(rp.id);
        return { id: rp.id, name: p?.name || 'Player', color: p?.color || '#888', cells: rp.cells, balls: rp.ballCount, isBot: Boolean(p?.isBot) };
      })
    };
  }

  stageGifts(batch) {
    let budget = BALLS_PER_PLAYER - 1;
    const changes = [];
    const enabled = this.sound.enabled;
    this.sound.enabled = false;
    this.staging = true;
    try {
      for (const row of batch) {
        if (budget <= 0) break;
        const change = this.deliverGift(row, budget);
        budget -= change.amount;
        if (change.amount || row.status === 'Received' || change.reason !== row.reason) changes.push({ row, ...change });
      }
    } finally {
      this.staging = false;
      this.sound.enabled = enabled;
    }
    return changes;
  }

  async sync() {
    if (this.reporting || this.retryAt > performance.now()) return;
    this.reporting = true;
    const claiming = !this.token;
    try {
      if (!this.token) {
        const claim = await overlayRequest('/api/overlay/claim', { owner: this.owner, protocol: OVERLAY_PROTOCOL });
        if (claim.overlayProtocol !== OVERLAY_PROTOCOL) throw Object.assign(new Error(RESTART_REQUIRED), { status: 404 });
        this.token = claim.token;
        this.pending = claim.pending;
        this.commands = claim.commands;
        this.giftNotice = claim.notice;
        this.setEffects(claim.effects);
        this.configRevision = undefined;
        this.applyConfig(claim.config);
        this.setViewerCount(claim.viewers);
        this.winnerToShow = null;
        if (!this.restoreSnapshot(claim.snapshot)) this.resetAll();
      }
      for (const input of this.inputs.splice(0)) input();
      for (const entry of this.commands) this.handleCommand(entry.command, entry.payload);
      const changes = this.stageGifts(this.pending);
      const notice = (!this.nextGiftNoticeAt || performance.now() >= this.nextGiftNoticeAt) ? this.giftNotice : null;
      const result = await overlayRequest('/api/game-state', {
        token: this.token, snapshot: this.serializeSnapshot(), state: this.stateForPanel(),
        configRevision: this.configRevision, commandIds: this.commands.map(({ id }) => id),
        noticeId: notice?.id ?? null,
        updates: changes.map(({ row, amount, reason }) => ({ id: row.id, amount, reason }))
      });
      this.pending = result.pending;
      this.commands = result.commands;
      this.giftNotice = result.notice;
      if (result.config) this.applyConfig(result.config);
      if (notice) this.showGiftAlert(notice.event);
      if (this.winnerToShow) {
        this.renderWinner(this.profiles.get(this.winnerToShow), this.winnerReason);
        this.updateWinnerCountdown();
        this.winnerToShow = null;
      }
      this.syncWarning = '';
      connectionLabel();
    } catch (error) {
      this.token = null;
      this.winnerToShow = null;
      this.syncWarning = error.status === 404 ? RESTART_REQUIRED
        : error.status === 426 ? 'Refresh this page to use the updated Arena server.'
        : error.status === 409 && claiming ? 'Another overlay controls this session'
        : error.status >= 500 ? 'Local server error. Gift delivery is waiting for the next successful save.'
        : 'Reconnecting to local server';
      this.retryAt = performance.now() + (error.status === 404 ? 2000 : 500);
      connectionLabel();
    } finally {
      this.reporting = false;
    }
  }

  loop(now) {
    const elapsed = Math.max(0, now - this.lastTime);
    const dt = Math.min(0.05, elapsed / 1000);
    this.lastTime = now;
    requestAnimationFrame((time) => this.loop(time));
    if (!this.token || this.reporting) return;
    if (this.roundEnded) {
      this.updateEffects(dt);
      if (!this.winnerToShow) this.updateWinnerCountdown();
    } else
    if (this.phase === 'countdown' && !this.paused) {
      this.readyMs = Math.max(0, this.readyMs - elapsed);
      if (!this.readyMs) this.launchRound();
      else this.renderReady();
    } else if (this.phase === 'active') {
      this.updatePhysics(dt, now, elapsed / 1000);
      if (!this.roundEnded && !this.paused && !this.getAlivePlayers().length) this.startNewRound();
      if (!this.paused && !this.roundEnded && now - (this.lastRewardsCheck || 0) > 750) {
        this.lastRewardsCheck = now;
        this.flushLikeBonuses();
      }
    }
    this.render(now);
    if (now - this._lastUiSync > 250) {
      this._lastUiSync = now;
      this.refreshUI();
    }
    if (this.winnerToShow) this.sync();
  }
}

function fit() {
  const scale = Math.min(document.documentElement.clientWidth / 1080, document.documentElement.clientHeight / 1920);
  view('stage').style.setProperty('--scale', scale);
}
fit();
window.addEventListener('resize', fit);
window.visualViewport?.addEventListener('resize', fit);

const game = new BroadcastArena();
game.roundNumber = 0;
game.nextPlayers = new Map();
game.participants = new Map();
game.owner = crypto.randomUUID();
game.inputs = [];
window.addEventListener('pointerdown', () => { if (game.sound.enabled) game.sound.ensureCtx(); });
window.addEventListener('pagehide', () => {
  if (game.token) navigator.sendBeacon('/api/overlay/release', new Blob([JSON.stringify({ token: game.token })], { type: 'application/json' }));
  game.token = null;
});
const events = new EventSource('/api/events');
let desktop = false;
let live = false;
function connectionLabel() {
  const error = game.syncWarning || '';
  const status = error || (!game.token ? 'Connecting to arena' : !game.connected ? 'Event feed reconnecting' : live ? 'LIVE input' : desktop ? 'Waiting for LIVE events' : 'Local demo');
  view('linkStatus').textContent = status;
  view('livePill').textContent = live && game.connected ? 'LIVE' : 'ARENA';
  view('controlWarning').textContent = error;
  view('controlWarning').classList.toggle('hidden', !error);
}
events.addEventListener('error', () => { game.connected = false; connectionLabel(); });
events.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  switch (message.type) {
    case 'hello':
      game.connected = true;
      if (game.token) game.inputs.push(() => game.applyConfig(message.config));
      game.setViewerCount(message.stats?.viewers);
      desktop = message.tikfinity?.state === 'connected';
      live = desktop && message.liveInput?.live === true;
      connectionLabel();
      break;
    case 'config': if (game.token) game.inputs.push(() => game.applyConfig(message.config)); break;
    case 'status':
      desktop = message.tikfinity?.state === 'connected';
      if (!desktop) live = false;
      connectionLabel();
      break;
    case 'tiktok':
      if (message.event?.source === 'tikfinity') {
        if (message.event.type === 'liveStatus') live = message.event.live;
        connectionLabel();
      }
      if (game.token && message.event?.type !== 'gift') game.inputs.push(() => game.handleEvent(message.event));
      break;
  }
});
setInterval(() => game.sync(), 500);
game.sync();
