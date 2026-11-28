'use strict';

const view = (id) => document.getElementById(id);
const item = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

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
    if (!this.roundPlayers.size && !this.roundEnded) this.prepareField();
    this.sound.enabled = settings.sound;
    const command = settings.joinCommand;
    const hint = settings.joinViaLikes && settings.likesToJoin > 0
      ? `или ${settings.likesToJoin} лайков` : 'Вход в игру';
    view('joinHint').replaceChildren(item('kbd', command), item('span', hint));
    view('joinHint').hidden = settings.showJoinHint === false;
    view('emptyHint').textContent = `Напиши ${command}, чтобы сыграть`;
    this.gifts = config.gifts.filter((gift) => gift.enabled && gift.effect);
    this.shelfPage = 0;
    this.renderShelf();
    clearInterval(this.shelfTimer);
    this.shelfTimer = setInterval(() => {
      const pages = Math.ceil(this.gifts.length / this.cardsPerPage());
      if (pages < 2) return;
      this.shelfPage = (this.shelfPage + 1) % pages;
      this.renderShelf();
    }, settings.showcaseRotateSec * 1000);
  }

  cardsPerPage() {
    return Math.min(this.settings.showcaseCount || 4, matchMedia('(max-width: 480px)').matches ? 2 : 4);
  }

  renderShelf() {
    const track = view('giftTrack');
    const pages = Math.ceil(this.gifts.length / this.cardsPerPage());
    if (this.shelfPage >= pages) this.shelfPage = 0;
    view('giftPage').textContent = pages > 1 ? `${this.shelfPage + 1} / ${pages}` : '';
    if (!pages) {
      const empty = item('div', 'Здесь появятся эффекты', 'shelf-empty');
      empty.append(item('span', 'Вступить в игру можно бесплатно.'));
      track.replaceChildren(empty);
      return;
    }
    const offset = this.shelfPage * this.cardsPerPage();
    const cards = this.gifts.slice(offset, offset + this.cardsPerPage()).map((gift) => {
      const effect = this.getEffectMeta(gift.effect);
      const card = item('article', undefined, 'gift-card');
      const text = item('div');
      text.append(item('strong', gift.name), item('small', gift.description || effect.short));
      if (this.settings.showCoins && gift.coins > 0) text.append(item('b', `🪙 ${gift.coins.toLocaleString('ru-RU')}`));
      card.append(giftArt(gift, effect), text);
      return card;
    });
    track.replaceChildren(...cards);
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

  startModePoll() { this.startNewRound(); }

  startNewRound() {
    clearInterval(this.countdownTimer);
    this.roundNumber++;
    this.roundEnded = false;
    this.paused = false;
    this.hadMultiplePlayers = false;
    this.currentLeaderId = null;
    this.leaderHoldSec = 0;
    this.crownPos = null;
    this.roundPlayers.clear();
    this.likeCredits.clear();
    this.likeNames.clear();
    this.likeJoinedThisRound.clear();
    this.eligible.clear();
    this.balls = [];
    this.pickups = [];
    this.particles = [];
    this.shockwaves = [];
    this.lightningBolts = [];
    this.floatingTexts = [];
    this.shakeTime = 0;
    this.lastPickupSpawnAt = performance.now();
    view('winnerOverlay').classList.add('hidden');
    view('leaderHoldPill').classList.add('hidden');
    view('roundNumber').textContent = this.roundNumber;
    this.prepareField();
    this.refreshUI();
    const pending = this.pendingEvents || [];
    this.pendingEvents = [];
    for (const event of pending) this.handleEvent(event);
  }

  resetAll() {
    this.pendingEvents = [];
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
    const gift = event.type === 'gift' && event.final && event.gift?.enabled && event.gift?.effect;
    if (this.roundEnded && (join || gift || event.type === 'like')) {
      this.pendingEvents ||= [];
      if (this.pendingEvents.length < 256) this.pendingEvents.push(event);
      return;
    }
    if (join) this.addViewer(event.user, { source: 'join' });
    if (event.type === 'like') this.handleLike(event.user, event.count);
    if (gift) this.applyGift(event);
  }

  showPoll(command, payload) {
    const banner = view('pollBanner');
    clearTimeout(this.pollTimer);
    if (command === 'pollHide') { banner.classList.add('hidden'); return; }
    if (command === 'pollResult') {
      banner.replaceChildren(item('strong', `Следующий раунд: ${String(payload.label || 'условие выбрано').slice(0, 80)}`));
      this.pollTimer = setTimeout(() => banner.classList.add('hidden'), 5500);
    } else {
      banner.replaceChildren(item('strong', 'Опрос в TikTok'));
      for (const option of (Array.isArray(payload.options) ? payload.options : []).slice(0, 5)) {
        banner.append(item('p', String(option?.label || option).slice(0, 80)));
      }
    }
    banner.classList.remove('hidden');
  }

  handleCommand(command, payload = {}) {
    if (command === 'newRound') this.startNewRound();
    if (command === 'reset') this.resetAll();
    if (command === 'pause') this.paused = typeof payload.paused === 'boolean' ? payload.paused : !this.paused;
    if (command === 'start') this.paused = false;
    if (['pollShow', 'pollHide', 'pollResult'].includes(command)) this.showPoll(command, payload);
    if (command === 'sound') this.sound.enabled = payload.enabled === true;
    if (command === 'showHint' || command === 'hideHint') view('joinHint').hidden = command === 'hideHint';
    this.reportState();
  }

  showGiftAlert(gift, user, effect, count) {
    if (this.settings.giftAlerts === false) return;
    const banner = view('giftAlert');
    const text = item('div');
    text.append(item('strong', `${user.name || 'Зритель'}: ${gift.name} ×${count}`), item('small', gift.description || effect.short));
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
    if (type === 'elim') this.showEventToast(null, `${author} покидает карту`, 'elim');
  }

  renderPodium() {
    const ranked = this.getAlivePlayers().sort((a, b) => b.cells - a.cells).slice(0, 3);
    [1, 2, 3].forEach((slot, index) => {
      const player = ranked[index];
      const profile = player && this.profiles.get(player.id);
      const avatar = view(`avatar${slot}`);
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
      view(`name${slot}`).textContent = profile?.name || '—';
      view(`stat${slot}`).textContent = player ? `${player.cells} кл.` : '—';
    });
  }

  refreshUI() {
    const alive = this.getAlivePlayers().length;
    view('aliveCount').textContent = alive;
    view('pauseLabel').classList.toggle('hidden', !this.paused);
    view('arenaHint').classList.toggle('hidden', alive > 0 || this.roundEnded);
    this.renderPodium();
    this.renderTerritoryBar();
  }

  async reportState() {
    if (!this.connected || this.reporting) return;
    this.reporting = true;
    try {
      await fetch('/api/game-state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: {
          roundNumber: this.roundNumber, timeLeftSec: Math.ceil(this.timeLeftSec),
          paused: this.paused, roundEnded: this.roundEnded, aliveCount: this.getAlivePlayers().length
        } }), signal: AbortSignal.timeout(2000)
      });
    } catch {} finally { this.reporting = false; }
  }

  loop(now) {
    const dt = Math.max(0, Math.min(0.05, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.updatePhysics(dt, now);
    this.render(now);
    if (now - this._lastUiSync > 250) {
      this._lastUiSync = now;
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
matchMedia('(max-width: 480px)').addEventListener('change', () => { if (game.gifts) game.renderShelf(); });
window.addEventListener('pointerdown', () => { if (game.sound.enabled) game.sound.ensureCtx(); });
const events = new EventSource('/api/events');
let desktop = false;
let live = false;
function connectionLabel() {
  view('linkStatus').textContent = !game.connected ? 'Связь потеряна' : live ? 'В эфире' : desktop ? 'Ждём событий' : 'Демо';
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
