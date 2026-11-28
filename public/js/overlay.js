'use strict';

const view = (id) => document.getElementById(id);
const item = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const STARTER_BOTS = ['Pip', 'Dot', 'Zig'].map((name) => ({ id: `bot:${name}`, name }));
const GIFT_LABELS = Object.freeze({ ball: '+1', speed: 'Speed', multiball: '+3', lightning: 'Bolt', freeze: 'Freeze', mega: 'Mega', rain: 'Stars', shield: 'Shield', bomb: 'Blast', steal: 'Steal' });
const RANKS = [{ title: 'Territory', interval: 12000 }, { title: 'Top gifters', interval: 8000 }, { title: 'Wins', interval: 8000 }];

function giftArt(gift, effect) {
  const box = item('div', effect.icon || '🎁', 'gift-art');
  box.style.setProperty('--gift-color', /^#[\da-f]{6}$/i.test(effect.accent) ? effect.accent : '#c7b5ff');
  if (/^https:\/\//i.test(gift.image) || /^\/uploads\/[\w.-]+$/i.test(gift.image)) {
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
      view('joinHint').append(item('small', `${settings.likesToJoin} likes = +1 ball`, 'join-sub'));
    }
    view('joinHint').hidden = settings.showJoinHint === false;
    view('emptyHint').textContent = `Type ${command} to play`;
    this.gifts = config.gifts.filter((gift) => gift.enabled && gift.effect);
    this.shelfPage ||= 0;
    this.renderShelf();
    clearInterval(this.shelfTimer);
    if (this.gifts.length > this.cardsPerPage()) {
      this.shelfTimer = setInterval(() => {
        this.shelfPage = (this.shelfPage + this.gifts.length - 1) % this.gifts.length;
        this.renderShelf(true);
      }, settings.showcaseRotateSec * 1000);
    }
    if (!this.phase) this.startNewRound();
  }

  cardsPerPage() {
    return Math.min(this.settings.showcaseCount || 4, 4, this.gifts.length);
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
      const text = item('div');
      text.append(item('strong', label));
      if (this.settings.showCoins && gift.coins > 0) text.append(item('small', `◈ ${gift.coins.toLocaleString('en-US')}`));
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
    if (!waiting.length) {
      for (const user of STARTER_BOTS) this.addViewer(user, { silent: true, isBot: true });
    } else {
      for (const user of waiting) {
        if (!this.addViewer(user, { silent: true })) this.queuePlayer(user);
      }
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
      : '3 bots will fill the arena if nobody joins';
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
    this.likeCredits.set(user.id, Math.min(Number.MAX_SAFE_INTEGER, (this.likeCredits.get(user.id) || 0) + amount));
    if (this.phase === 'active' && !this.roundEnded && !this.paused) {
      this.awardLikeBalls(this.getProfileByExternalId(user.id));
    }
  }

  awardLikeBalls(profile) {
    if (!this.isProfileAlive(profile) || profile.isBot || !this.settings.joinViaLikes || this.settings.likesToJoin <= 0) return;
    const threshold = this.settings.likesToJoin;
    const credits = this.likeCredits.get(profile.externalId) || 0;
    const balls = Math.min(5, Math.floor(credits / threshold));
    if (!balls) return;
    const added = this.effectBall(profile, balls);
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
    const alive = this.isProfileAlive(profile);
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
    this.startNewRound();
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
    this.reportState();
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

  renderPodium() {
    const ranks = RANKS[this.rankIndex || 0];
    view('rankTitle').textContent = ranks.title;
    let ranked;
    if (!this.rankIndex) {
      ranked = this.getAlivePlayers().map((player) => ({ profile: this.profiles.get(player.id), value: player.cells }));
    } else {
      ranked = [...this.profiles.values()].filter((profile) => !profile.isBot).map((profile) => ({
        profile,
        value: this.rankIndex === 1 ? profile.donations + (live ? 0 : profile.demoDonations || 0) : profile.wins
      })).filter((entry) => entry.value > 0);
    }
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
      view(`name${slot}`).textContent = profile?.name || emptyNames[this.rankIndex || 0];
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
    if (!this.connected || this.reporting) return;
    this.reporting = true;
    try {
      await fetch('/api/game-state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: {
          roundNumber: this.roundNumber, timeLeftSec: Math.ceil((this.phase === 'countdown' ? this.readyMs / 1000 : this.timeLeftSec)),
          phase: this.roundEnded ? 'ended' : this.phase, queueLength: this.nextPlayers.size,
          paused: this.paused, roundEnded: this.roundEnded, aliveCount: this.getAlivePlayers().length
        } }), signal: AbortSignal.timeout(2000)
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
      if (!this.roundEnded && !this.getAlivePlayers().length) this.startNewRound();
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
