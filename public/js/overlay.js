'use strict';

const view = (id) => document.getElementById(id);
const item = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const STARTER_BOTS = ['Pip', 'Dot', 'Zig'].map((name) => ({ id: `bot:${name}`, name }));
const GIFT_LABELS = Object.freeze({
  ball: '+1 Ball (20s)',
  speed: 'x2 Speed (12s)',
  multiball: '+3 Balls (20s)',
  lightning: '+12 Cells',
  freeze: 'Freeze 5s',
  mega: 'Mega Ball',
  rain: '+20 Cells',
  shield: 'Shield 15s',
  bomb: '5×5 Bomb',
  steal: 'Steal Cells',
  win: 'INSTANT WIN!'
});
const SNAPSHOT_STORAGE_KEY = 'arena_live_snapshot_v1';
const RANKS = [{ title: 'Territory', interval: 12000 }, { title: 'Top gifters', interval: 8000 }, { title: 'Wins', interval: 8000 }];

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
  applyConfig(config) {
    const { settings } = config;
    this.settings = { ...this.settings, ...settings };
    window.applyArenaLayout?.(settings);
    this.sound.enabled = settings.sound;
    const command = settings.joinCommand || '!join';
    const joinLine = item('div', undefined, 'join-line');
    joinLine.append(item('kbd', command), item('span', 'to play'));
    view('joinHint').replaceChildren(joinLine);
    if (settings.joinViaLikes && settings.likesToJoin > 0) {
      view('joinHint').append(item('small', `${settings.likesToJoin} ❤️ = join / +1 ball`, 'join-sub'));
    }
    view('joinHint').hidden = settings.showJoinHint === false;
    view('emptyHint').textContent = `Type ${command} to play`;
    this.gifts = config.gifts
      .filter((gift) => gift.enabled && gift.effect)
      .sort((a, b) => (a.coins || 0) - (b.coins || 0));
    this.shelfPage ||= 0;
    this.renderShelf();
    clearInterval(this.shelfTimer);
    if (this.gifts.length > this.cardsPerPage()) {
      this.shelfTimer = setInterval(() => {
        this.shelfPage = (this.shelfPage + this.gifts.length - 1) % this.gifts.length;
        this.renderShelf(true);
      }, settings.showcaseRotateSec * 1000);
    }
    if (!this.phase) {
      if (!this.tryRestoreLocalSnapshot()) this.startNewRound();
    }
  }

  cardsPerPage() {
    return Math.min(this.settings.showcaseCount || 7, 7, this.gifts.length);
  }

  renderShelf(animate = false) {
    const track = view('giftTrack');
    const count = this.cardsPerPage();
    if (this.shelfPage >= this.gifts.length) this.shelfPage = 0;
    view('giftPage').textContent = this.gifts.length > count ? `${this.shelfPage + 1}/${this.gifts.length}` : '';
    if (!count) {
      track.replaceChildren(item('div', 'No gifts', 'shelf-empty'));
      return;
    }
    const makeCard = (gift) => {
      const effect = this.getEffectMeta(gift.effect);
      const card = item('article', undefined, 'gift-card');
      const label = GIFT_LABELS[gift.effect] || 'Gift';
      card.title = `${gift.name} · ${label}`;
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
    if (animate && track.children.length === count && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const step = count > 1
        ? track.children[1].offsetTop - track.children[0].offsetTop
        : track.children[0].offsetHeight + (parseFloat(getComputedStyle(track).rowGap) || 0);
      track.getAnimations().forEach((animation) => animation.cancel());
      track.lastElementChild.remove();
      track.prepend(makeCard(this.gifts[this.shelfPage]));
      track.animate([{ transform: `translateY(-${step}px)` }, { transform: 'translateY(0)' }], { duration: 410, easing: 'cubic-bezier(.22,.61,.36,1)' });
    } else {
      track.replaceChildren(...Array.from({ length: count }, (_, index) => makeCard(this.gifts[(this.shelfPage + index) % this.gifts.length])));
    }
  }

  prepareField() {
    this.cols = this.settings.gridCols;
    this.rows = this.settings.gridRows;
    this.roundDurationSec = this.settings.roundSeconds;
    this.timeLeftSec = this.roundDurationSec;
    this.speedMultiplier = this.settings.speed;
    this.initGrid();
    this.resizeCanvas();
    this.updateTimerDisplay();
  }

  startNewRound() {
    clearInterval(this.countdownTimer);
    this.roundNumber++;
    this.phase = 'countdown';
    this.readyMs = 5000;
    this.soloOvertime = false;
    this.roundEnded = false;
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
    view('giftAlert').classList.add('hidden');
    this.prepareField();
    this.participants ||= new Map();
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
    this.flushWaitingGifts();
    this.flushLikeBonuses();
    this.lastPickupSpawnAt = performance.now();
    this.refreshUI();
    this.reportState();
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
    const signature = JSON.stringify([names, shown.length, players.length]);
    if (this.readySignature === signature) return;
    this.readySignature = signature;
    view('readyPlayers').replaceChildren(...names.map((name) => item('li', name)));
    const queue = players.length > shown.length ? ` · ${players.length - shown.length} in queue` : '';
    view('readySummary').textContent = shown.length
      ? `${shown.length} ready${shown.length > 6 ? ` · +${shown.length - 6} more` : ''}${queue}`
      : 'Type !join or send 200 ❤️ to play';
  }

  queuePlayer(user) {
    if (user?.id && !String(user.id).startsWith('bot:')) this.participants.set(user.id, user);
    if (!this.nextPlayers.has(user.id)) this.nextPlayers.set(user.id, user);
    this.renderReady();
  }

  join(user) {
    if (user?.id) this.participants.set(user.id, user);
    const profile = this.getProfileByExternalId(user.id);
    if (this.phase !== 'active' || this.roundEnded || (profile && this.roundPlayers.has(profile.id))) {
      if (this.phase !== 'active' || this.roundEnded || !this.isProfileAlive(profile)) this.queuePlayer(user);
      return;
    }
    const joined = this.addViewer(user);
    if (!joined) { this.queuePlayer(user); return; }
    if (!this.paused) {
      this.flushWaitingGifts(user.id);
      this.awardLikeBalls(joined);
    }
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
    if (!inThisRound && nextCredits >= threshold) {
      this.likeCredits.set(user.id, nextCredits - threshold);
      this.join(user);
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
    const added = this.effectBall(profile, balls, LIKE_BALL_TTL_MS);
    if (!added) return;
    this.likeCredits.set(profile.externalId, credits - added * threshold);
  }

  flushLikeBonuses() {
    for (const player of this.getAlivePlayers()) this.awardLikeBalls(this.profiles.get(player.id));
  }

  resolveGift(event) {
    const { gift, user } = event;
    const profile = this.getProfileByExternalId(user.id);
    if (this.phase !== 'active' || this.roundEnded || this.paused) return false;
    const count = Math.max(1, Math.min(50, Number(event.count) || 1));
    if (gift.effect === 'steal') {
      if (!this.effectSteal(profile, count)) return false;
    } else {
      if (!this.isProfileAlive(profile)) return false;
      if (gift.effect === 'ball') {
        if (!this.effectBall(profile, count)) return false;
      } else if (!this.applyEffect(gift.effect, profile, count)) return false;
    }
    this.showGiftAlert(gift, user, this.getEffectMeta(gift.effect), count);
    this.awardLikeBalls(profile);
    return true;
  }

  receiveGift(event) {
    const { gift, user } = event;
    const profile = this.getOrCreateProfile({ name: user.name, externalId: user.id, avatarUrl: user.avatar });
    const coins = Math.max(0, Number(gift.coins) || 0) * Math.max(1, Number(event.count) || 1);
    if (event.source === 'demo') profile.demoDonations = (profile.demoDonations || 0) + coins;
    else profile.donations += coins;
    if (!gift.enabled || !gift.effect) return;
    const inThisRound = Boolean(profile && this.roundPlayers.has(profile.id));
    let alive = this.isProfileAlive(profile);
    // If viewer is not in this round yet (and was NOT eliminated in this round), auto-join them immediately!
    if (!inThisRound && this.phase === 'active' && !this.roundEnded && !this.paused && this.settings.giftAutoJoin) {
      const joined = this.addViewer(user, { source: 'gift' });
      if (joined) alive = this.isProfileAlive(joined);
    }
    if (!alive && !this.settings.giftAutoJoin && gift.effect !== 'steal') {
      this.showGiftAlert(gift, user, this.getEffectMeta(gift.effect), event.count, 'Type !join first');
      return;
    }
    if (user?.id && !String(user.id).startsWith('bot:') && (this.settings.giftAutoJoin || gift.effect === 'steal')) {
      this.participants.set(user.id, user);
    }
    if (this.resolveGift(event)) return;
    const canResume = this.phase === 'active' && !this.roundEnded && this.paused &&
      (alive || gift.effect === 'steal');
    if (this.waitingGifts.length >= 200) this.waitingGifts.shift();
    this.waitingGifts.push({ ...event, playableRound: canResume ? this.roundNumber : this.roundNumber + (this.phase === 'countdown' ? 0 : 1) });
    if (!canResume && (this.settings.giftAutoJoin || gift.effect === 'steal')) this.queuePlayer(user);
    const pending = canResume ? 'Saved until resume' : this.phase === 'countdown' ? 'Saved for round start' : 'Saved for the next round';
    this.showGiftAlert(gift, user, this.getEffectMeta(gift.effect), event.count, pending);
  }

  flushWaitingGifts(userId) {
    this.waitingGifts = this.waitingGifts.filter((event) => {
      if (userId && event.user.id !== userId) return true;
      if (event.playableRound > this.roundNumber) return true;
      if (this.resolveGift(event)) return false;
      if (this.settings.giftAutoJoin) {
        this.queuePlayer(event.user);
        event.playableRound = this.roundNumber + 1;
      }
      return true;
    });
  }

  setPaused(paused, flush = true) {
    if (paused === this.paused) return;
    const now = performance.now();
    if (paused) this.pauseStartedAt = now;
    else {
      const duration = now - (this.pauseStartedAt || now);
      for (const ball of this.balls) if (ball.expiresAt !== null) ball.expiresAt += duration;
      for (const player of this.roundPlayers.values()) {
        for (const key of ['speedBoostUntil', 'frozenUntil', 'shieldUntil']) {
          if (player[key] > this.pauseStartedAt) player[key] += duration;
        }
      }
    }
    this.paused = paused;
    if (!paused && flush && this.phase === 'active' && !this.roundEnded) {
      this.flushWaitingGifts();
      this.flushLikeBonuses();
    }
  }

  resetAll() {
    this.setPaused(false, false);
    this.nextPlayers.clear();
    this.participants.clear();
    this.waitingGifts = [];
    this.likeCredits.clear();
    this.profiles.clear();
    this.roundNumber = 0;
    this.lastWinnerId = null;
    this.colorIndex = 0;
    this.nextPlayerId = 1;
    view('elimToastLayer').replaceChildren();
    view('giftAlert').classList.add('hidden');
    this.showPoll('pollHide', {});
    try { window.localStorage?.removeItem(SNAPSHOT_STORAGE_KEY); } catch {}
    this.startNewRound();
  }

  serializeSnapshot() {
    if (!this.phase) return null;
    const now = performance.now();
    return {
      v: 1,
      roundNumber: this.roundNumber,
      phase: this.phase,
      readyMs: this.readyMs,
      timeLeftSec: this.timeLeftSec,
      roundDurationSec: this.roundDurationSec,
      soloOvertime: this.soloOvertime,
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
        expiresRem: b.expiresAt !== null ? Math.max(500, b.expiresAt - now) : null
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
    this.roundNumber = Number(snap.roundNumber) || 1;
    this.phase = snap.phase || 'active';
    this.readyMs = Number(snap.readyMs) || 0;
    this.roundDurationSec = Number(snap.roundDurationSec) || this.settings.roundSeconds;
    this.timeLeftSec = Number.isFinite(snap.timeLeftSec) ? snap.timeLeftSec : this.roundDurationSec;
    this.soloOvertime = Boolean(snap.soloOvertime);
    this.roundEnded = Boolean(snap.roundEnded);
    this.paused = Boolean(snap.paused);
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
    view('winnerOverlay').classList.toggle('hidden', !this.roundEnded);
    this.updateTimerDisplay();
    this.refreshUI();
    return true;
  }

  saveLocalSnapshot() {
    try {
      const snap = this.serializeSnapshot();
      if (snap) window.localStorage?.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(snap));
    } catch {}
  }

  tryRestoreLocalSnapshot() {
    try {
      const raw = window.localStorage?.getItem(SNAPSHOT_STORAGE_KEY);
      if (!raw) return false;
      const snap = JSON.parse(raw);
      return this.restoreSnapshot(snap);
    } catch {
      return false;
    }
  }

  handleEvent(event) {
    if (!event) return;
    if (event.type === 'viewers') { this.setViewerCount(event.count); return; }
    if (event.type === 'liveStatus' && !event.live) this.setViewerCount(0);
    if (!event.user?.id || event.user.id === 'guest') return;
    const join = event.type === 'chat' && event.text.trim().toLowerCase() === this.settings.joinCommand;
    if (join) this.join(event.user);
    if (event.type === 'like') this.handleLike(event.user, event.count);
    if (event.type === 'gift' && event.final && event.gift) this.receiveGift(event);
  }

  showPoll(command, payload) {
    const banner = view('pollBanner');
    clearTimeout(this.pollTimer);
    if (command === 'pollHide') { banner.classList.add('hidden'); return; }
    if (command === 'pollResult') {
      banner.replaceChildren(item('strong', `Next round: ${String(payload.labelEn || 'Preset selected').slice(0, 80)}`));
      this.pollTimer = setTimeout(() => banner.classList.add('hidden'), 5500);
    } else {
      banner.replaceChildren(item('strong', 'Vote on TikTok'));
      for (const option of (Array.isArray(payload.options) ? payload.options : []).slice(0, 5)) {
        if (option?.labelEn) banner.append(item('p', option.labelEn.slice(0, 80)));
      }
    }
    banner.classList.remove('hidden');
  }

  handleCommand(command, payload = {}) {
    if (command === 'newRound') {
      this.setPaused(false, false);
      this.startNewRound();
    }
    if (command === 'reset') this.resetAll();
    if (command === 'pause') this.setPaused(typeof payload.paused === 'boolean' ? payload.paused : !this.paused);
    if (command === 'start') this.setPaused(false);
    if (['pollShow', 'pollHide', 'pollResult'].includes(command)) this.showPoll(command, payload);
    if (command === 'sound') this.sound.enabled = payload.enabled === true;
    if (command === 'showHint' || command === 'hideHint') view('joinHint').hidden = command === 'hideHint';
    if (command === 'grantEffect' && this.phase === 'active' && !this.roundEnded) {
      const profile = this.profiles.get(Number(payload.playerId));
      if (profile && this.isProfileAlive(profile)) {
        this.applyEffect(payload.effect || 'ball', profile, Number(payload.count) || 1);
        this.refreshUI();
      }
    }
    if (command === 'removePlayer') {
      this.removePlayerFromArena(Number(payload.playerId));
    }
    this.reportState();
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
    this.saveLocalSnapshot();
    this.refreshUI();
  }

  showGiftAlert(gift, user, effect, count, pending = '') {
    if (this.settings.giftAlerts === false) return;
    const banner = view('giftAlert');
    const text = item('div');
    const label = GIFT_LABELS[gift.effect] || 'Gift';
    text.append(item('strong', `${user.name || 'Viewer'} · ${label} ×${count}`), item('small', pending || gift.name));
    banner.replaceChildren(giftArt(gift, effect), text);
    banner.classList.remove('hidden');
    clearTimeout(this.giftTimer);
    this.giftTimer = setTimeout(() => banner.classList.add('hidden'), 3400);
  }

  addFeed() {}
  updateLikeLadder() {}

  triggerShake(duration, intensity) {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) super.triggerShake(duration, intensity);
  }

  addChatMessage(type, author, color, text) {
    if (type === 'elim') this.showEventToast(null, `${author} is out`, 'elim');
  }

  getRankEntries(index) {
    if (!index) {
      return this.getAlivePlayers().map((player) => ({ profile: this.profiles.get(player.id), value: player.cells }));
    }
    return [...this.profiles.values()].filter((profile) => !profile.isBot).map((profile) => ({
      profile,
      value: index === 1 ? profile.donations + (live ? 0 : profile.demoDonations || 0) : profile.wins
    })).filter((entry) => entry.value > 0);
  }

  renderPodium() {
    let idx = this.rankIndex || 0;
    let ranked = this.getRankEntries(idx);
    // Skip empty Wins / Top gifters tabs so active Territory leaders stay visible
    if (idx !== 0 && ranked.length === 0) {
      idx = 0;
      this.rankIndex = 0;
      ranked = this.getRankEntries(0);
    }
    const ranks = RANKS[idx];
    view('rankTitle').textContent = ranks.title;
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
      view(`name${slot}`).textContent = profile?.name || emptyNames[idx];
      view(`stat${slot}`).textContent = player ? player.value.toLocaleString('en-US') : '';
    });
  }

  refreshUI() {
    const alive = this.getAlivePlayers().length;
    view('aliveCount').textContent = alive;
    view('pauseLabel').classList.toggle('hidden', !this.paused);
    view('arenaHint').classList.toggle('hidden', alive > 0 || this.roundEnded || this.phase === 'countdown');
    this.renderPodium();
  }

  renderTerritoryBar() {}

  async reportState() {
    if (!this.connected || this.reporting || (typeof document !== 'undefined' && document.hidden)) return;
    this.reporting = true;
    const now = performance.now();
    const includeSnapshot = !this._lastSnapSentAt || now - this._lastSnapSentAt > 2000;
    const snapshot = includeSnapshot ? this.serializeSnapshot() : undefined;
    if (includeSnapshot && snapshot) {
      this._lastSnapSentAt = now;
      this.saveLocalSnapshot();
    }
    try {
      await fetch('/api/game-state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: {
            roundNumber: this.roundNumber, timeLeftSec: Math.ceil((this.phase === 'countdown' ? this.readyMs / 1000 : this.timeLeftSec)),
            phase: this.roundEnded ? 'ended' : this.phase, queueLength: this.nextPlayers.size,
            paused: this.paused, roundEnded: this.roundEnded, aliveCount: this.getAlivePlayers().length,
            players: this.getAlivePlayers()
              .sort((a, b) => b.cells - a.cells)
              .map((rp) => {
                const p = this.profiles.get(rp.id);
                return { id: rp.id, name: p?.name || 'Player', color: p?.color || '#888', cells: rp.cells, balls: rp.ballCount, isBot: Boolean(p?.isBot) };
              })
          },
          snapshot
        }), signal: AbortSignal.timeout(4000)
      });
    } catch {} finally { this.reporting = false; }
  }

  loop(now) {
    const elapsed = Math.max(0, now - this.lastTime);
    const dt = Math.min(0.05, elapsed / 1000);
    this.lastTime = now;
    if (this.phase === 'countdown' && !this.paused) {
      this.readyMs = Math.max(0, this.readyMs - elapsed);
      if (!this.readyMs) this.launchRound();
      else this.renderReady();
    } else if (this.phase === 'active') {
      this.updatePhysics(dt, now, elapsed / 1000);
      if (!this.roundEnded && this.roundPlayers.size > 0 && !this.getAlivePlayers().length) this.startNewRound();
      if (!this.paused && !this.roundEnded && now - (this.lastRewardsCheck || 0) > 750) {
        this.lastRewardsCheck = now;
        this.flushLikeBonuses();
      }
    }
    this.render(now);
    if (now - this._lastUiSync > 250) {
      this._lastUiSync = now;
      if (!this.rankDeadline || now >= this.rankDeadline) {
        this.rankIndex = this.rankIndex === undefined ? 0 : (this.rankIndex + 1) % RANKS.length;
        this.rankDeadline = now + RANKS[this.rankIndex].interval;
      }
      this.refreshUI();
    }
    if (now - this._lastSnapshotAt > 1000) {
      this._lastSnapshotAt = now;
      this.reportState();
    }
    requestAnimationFrame((time) => this.loop(time));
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
game.waitingGifts = [];
window.addEventListener('pointerdown', () => { if (game.sound.enabled) game.sound.ensureCtx(); });
window.addEventListener('beforeunload', () => game.saveLocalSnapshot());
const events = new EventSource('/api/events');
let desktop = false;
let live = false;
function connectionLabel() {
  view('linkStatus').textContent = !game.connected ? 'Reconnecting' : live ? 'Live' : desktop ? 'Waiting for LIVE' : 'Demo';
}
events.addEventListener('error', () => { game.connected = false; connectionLabel(); });
events.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  switch (message.type) {
    case 'hello':
      game.connected = true;
      game.setEffects(message.effects);
      if (!game.phase && message.gameSnapshot) game.restoreSnapshot(message.gameSnapshot);
      game.applyConfig(message.config);
      game.setViewerCount(message.stats?.viewers);
      desktop = message.tikfinity?.state === 'connected';
      connectionLabel();
      game.reportState();
      break;
    case 'config': game.applyConfig(message.config); break;
    case 'status':
      desktop = message.tikfinity?.state === 'connected';
      if (!desktop) live = false;
      connectionLabel();
      break;
    case 'tiktok':
      if (message.event?.source === 'tikfinity') {
        live = message.event.type === 'liveStatus' ? message.event.live : true;
        connectionLabel();
      }
      game.handleEvent(message.event);
      break;
    case 'command': game.handleCommand(message.command, message.payload); break;
  }
});
