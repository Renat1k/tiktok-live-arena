'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { Script, createContext, runInContext } = require('node:vm');
const { ArenaRuntime } = require('../server/runtime');
const effects = require('../shared/effects.json');

const scripts = ['game-engine.js', 'overlay.js'].map((filename) =>
  new Script(readFileSync(require.resolve(`../public/js/${filename}`), 'utf8').split('\nfunction fit() {')[0], { filename })
);
const viewer = { id: 'mila', name: 'Mila' };
const botNames = ['Pip', 'Dot', 'Zig'];
const noop = () => {};

class Element {
  children = [];
  textContent = '';
  clientWidth = 1080;
  clientHeight = 1920;
  dataset = {};
  style = { setProperty: noop };
  classList = { add: noop, remove: noop, toggle: noop };
  addEventListener = noop;
  setAttribute = noop;

  get firstElementChild() { return this.children[0]; }
  set innerHTML(_) { this.replaceChildren(); }

  append(...children) {
    for (const child of children) {
      if (typeof child === 'string') continue;
      child.parent = this;
      this.children.push(child);
    }
  }

  appendChild(child) { this.append(child); }

  replaceChildren(...children) {
    this.children.length = 0;
    this.append(...children);
  }

  remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
}

function loadOverlay() {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const canvas = Object.fromEntries([
    'setTransform', 'save', 'restore', 'translate', 'fillRect', 'beginPath',
    'arc', 'fill', 'stroke', 'clip', 'fillText', 'strokeText', 'roundRect'
  ].map((method) => [method, noop]));
  canvas.createLinearGradient = () => ({ addColorStop: noop });
  canvas.createRadialGradient = () => ({ addColorStop: noop });
  element('arenaCanvas').getContext = () => canvas;

  let now = 0;
  let frame;
  const context = createContext({
    document: { documentElement: new Element(), createElement: () => new Element(), getElementById: element },
    window: { addEventListener: noop },
    Image: class { addEventListener = noop; },
    Date: class extends Date { static now() { return 100000 + now; } },
    EventSource: EventTarget,
    fetch: async () => {},
    AbortSignal: { timeout: noop },
    matchMedia: () => ({ matches: true }),
    performance: { now: () => now },
    requestAnimationFrame: (callback) => { frame = callback; },
    setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop
  });
  runInContext('Math.random = () => 0.5', context);
  for (const script of scripts) script.runInContext(context);
  const game = runInContext('new BroadcastArena()', context);
  game.token = 'test';
  game.pending = [];
  game.roundNumber = 0;
  game.nextPlayers = new Map();
  game.participants = new Map();
  game.setEffects(effects);
  game.applyConfig({
    settings: { roundSeconds: 90, gridCols: 27, gridRows: 40, likesToJoin: 200, autoNextRoundSec: 10, sound: false, speed: 1 },
    gifts: []
  });
  game.startNewRound();
  game.sync = () => {
    if (game.winnerToShow) {
      game.renderWinner(game.profiles.get(game.winnerToShow), game.winnerReason);
      game.updateWinnerCountdown();
      game.winnerToShow = null;
    }
  };
  const runtime = new ArenaRuntime(':memory:');
  function flushGifts() {
    const pending = runtime.pending(0);
    const changes = game.stageGifts(pending);
    runtime.commit(game.serializeSnapshot(), changes.map(({ row, amount, reason }) => ({ id: row.id, amount, reason })),
      new Map(pending.map((row) => [row.id, row.applied])));
  }

  return {
    game, element, runtime, flushGifts,
    advance(ms) {
      now += ms;
      const callback = frame;
      frame = undefined;
      callback(now);
      flushGifts();
    },
    join: (user = viewer) => game.handleEvent({ type: 'chat', user, text: '!join', join: true }),
    like: (count) => game.handleEvent({ type: 'like', user: viewer, count }),
    gift(effect = 'ball', user = viewer, count = 1) {
      const meta = effects.find(({ id }) => id === effect);
      runtime.receive({ count, user, gift: { name: effect, coins: 1, enabled: !!meta, effect } }, null,
        meta ? count * (meta.perGift || 1) : 0, 'No effect configured');
      flushGifts();
    },
    nextRound: () => game.handleCommand('newRound')
  };
}

function activeOverlay() {
  const overlay = loadOverlay();
  overlay.advance(5000);
  overlay.join();
  return { ...overlay, player: overlay.game.getProfileByExternalId(viewer.id) };
}

function ballsOf(game, player) {
  return game.balls.filter((ball) => ball.ownerId === player.id);
}

function cellsOf(game, ownerId) {
  const cells = [];
  for (const [r, row] of game.grid.entries()) {
    for (const [c, owner] of row.entries()) if (owner === ownerId) cells.push([r, c]);
  }
  return cells;
}

function leaveOnly(game, survivor) {
  for (const { id } of game.getAlivePlayers()) {
    if (id !== survivor.id) game.eliminatePlayer(id);
  }
}

function stealScenario() {
  const overlay = activeOverlay();
  const { game, join } = overlay;
  join({ id: 'rival', name: 'Rival' });
  const target = game.getProfileByExternalId('rival');
  leaveOnly(game, target);
  return { ...overlay, target, targetCells: cellsOf(game, target.id) };
}

test('empty lobby launches a labeled bot warm-up; first real viewer takes over immediately', () => {
  const empty = loadOverlay();
  assert.equal(empty.game.phase, 'countdown');
  assert.equal(String(empty.element('readyCount').textContent), '5');
  assert.deepEqual(empty.element('readyPlayers').children, []);
  empty.advance(5000);
  assert.equal(empty.game.phase, 'active');
  assert.equal(empty.game.getAlivePlayers().length, botNames.length);
  assert.equal(empty.game.timeLeftSec, 20);
  assert.equal(empty.game.getAlivePlayers().every(({ id }) => empty.game.profiles.get(id).name.endsWith('[BOT]')), true);
  empty.join();
  assert.equal(empty.game.getAlivePlayers().length, 1);
  assert.equal(empty.game.timeLeftSec, 90);
  assert.match(empty.element('playNotice').textContent, /You joined/);

  const { game, element, advance, join } = loadOverlay();
  join();
  assert.equal(game.nextPlayers.has(viewer.id), true);
  assert.equal(game.balls.length, 0);
  assert.deepEqual(element('readyPlayers').children.map(({ textContent }) => textContent), ['Mila']);
  advance(4999);
  assert.equal(game.phase, 'countdown');
  advance(1);

  assert.equal(game.phase, 'active');
  const profiles = Array.from(game.getAlivePlayers(), ({ id }) => game.profiles.get(id));
  assert.deepEqual(profiles.filter(({ isBot }) => isBot), []);
  assert.deepEqual(profiles.map(({ externalId }) => externalId), [viewer.id]);
  assert.equal(game.nextPlayers.size, 0);
  const player = game.getProfileByExternalId(viewer.id);
  assert.equal(ballsOf(game, player).length, 1);
  join();
  join();
  assert.equal(ballsOf(game, player).length, 1);
  assert.equal(game.nextPlayers.size, 0);
});

test('removePlayer command removes a player, their cells, and balls from the arena', () => {
  const { game, player } = activeOverlay();
  assert.equal(game.isProfileAlive(player), true);
  assert.ok(cellsOf(game, player.id).length > 0);
  game.handleCommand('removePlayer', { playerId: player.id });
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(cellsOf(game, player.id).length, 0);
  assert.equal(ballsOf(game, player).length, 0);
  assert.equal(game.participants.has(viewer.id), false);
});

test('late entry does not reset the clock during a human round', () => {
  const { game, advance, join } = loadOverlay();
  advance(5000);
  join({ id: 'first', name: 'First' });
  const first = game.getProfileByExternalId('first');
  leaveOnly(game, first);
  game.timeLeftSec = 10;
  game.addViewer({ id: 'late-player', name: 'Late' });
  assert.equal(game.soloOvertime, false);
  assert.equal(game.timeLeftSec, 10);
  assert.equal(game.roundEnded, false);
});

test('199 + 1 likes add exactly one ball for a live player and none after elimination', () => {
  const { game, player, like } = activeOverlay();
  like(199);
  assert.equal(ballsOf(game, player).length, 1);
  like(1);
  assert.equal(ballsOf(game, player).length, 2);
  like(1);
  assert.equal(ballsOf(game, player).length, 2);

  game.eliminatePlayer(player.id);
  like(200);
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);
});

test('200 likes joins a new viewer into the active round, but eliminated players cannot rejoin via likes', () => {
  const { game, advance, like } = loadOverlay();
  advance(5000);
  like(199);
  assert.equal(game.getProfileByExternalId(viewer.id), null);
  like(1);
  const player = game.getProfileByExternalId(viewer.id);
  assert.ok(player);
  assert.equal(game.isProfileAlive(player), true);
  assert.equal(ballsOf(game, player).length, 1);

  game.eliminatePlayer(player.id);
  like(200);
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);
});

test('a gift waiting for a free entry is delivered exactly once after 200 likes', () => {
  const { game, gift, like, runtime, advance, element } = loadOverlay();
  game.settings.giftAutoJoin = false;
  advance(5000);
  gift('ball', viewer, 10);
  like(199);
  assert.equal(game.getProfileByExternalId(viewer.id), null);
  assert.equal(runtime.summary().recent[0].status, 'Queued');
  assert.equal(runtime.summary().applied, 0);
  like(1);
  const player = game.getProfileByExternalId(viewer.id);
  assert.equal(game.isProfileAlive(player), true);
  assert.match(element('playNotice').textContent, /You joined with likes/);
  assert.equal(ballsOf(game, player).length, 1);
  advance(16);
  assert.equal(ballsOf(game, player).length, 11);
  assert.equal(runtime.summary().applied, 10);
  assert.equal(runtime.summary().pending, 0);
  game.restoreSnapshot(runtime.snapshot());
  advance(16);
  assert.equal(ballsOf(game, player).length, 11);
  assert.equal(runtime.summary().applied, 10);
});

test('a gift auto-joins a viewer, but legacy instant win is unavailable', () => {
  const { game, advance, gift } = loadOverlay();
  advance(5000);
  gift('ball', viewer);
  const player = game.getProfileByExternalId(viewer.id);
  assert.ok(player);
  assert.equal(game.isProfileAlive(player), true);
  assert.equal(ballsOf(game, player).length, 2);

  gift('win', viewer);
  assert.equal(game.roundEnded, false);
  assert.equal(player.wins, 0);
});

test('an eliminated player’s !join and +1 gift wait until the next launch', () => {
  const { game, player, join, gift, advance, nextRound } = activeOverlay();
  game.eliminatePlayer(player.id);
  join();
  assert.equal(game.nextPlayers.has(viewer.id), true);
  gift();
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);

  nextRound();
  advance(4999);
  assert.equal(ballsOf(game, player).length, 0);
  advance(1);
  assert.equal(game.isProfileAlive(player), true);
  assert.equal(ballsOf(game, player).length, 2);
});

test('a played +1 gift does not replay when its sender joins the next round', () => {
  const { game, player, gift, nextRound, join, advance } = activeOverlay();
  gift();
  assert.equal(ballsOf(game, player).length, 2);
  nextRound();
  join();
  advance(5000);
  assert.equal(ballsOf(game, player).length, 1);
});

test('Shield cannot revive its sender, and a shielded target cannot be stolen from', () => {
  const { game, player, target, targetCells, gift } = stealScenario();
  gift('shield');
  assert.equal(game.isProfileAlive(player), false);
  gift('shield', { id: target.externalId, name: target.name });
  gift('steal');
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);
  assert.deepEqual(cellsOf(game, target.id), targetCells);
});

test('Steal cannot revive a sender when the target has no actual cells on the grid', () => {
  const { game, player, targetCells, gift } = stealScenario();
  for (const [r, c] of targetCells) game.grid[r][c] = null;
  gift('steal');
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);
});

test('Steal waits for a new round if the sender is eliminated, and transfers cells once eligible', () => {
  const { game, player, target, targetCells, gift, advance } = stealScenario();
  gift('steal');
  assert.equal(game.isProfileAlive(player), false);
  assert.equal(ballsOf(game, player).length, 0);
  assert.deepEqual(cellsOf(game, target.id), targetCells);
  game.startNewRound();
  advance(5000);
  assert.equal(game.isProfileAlive(player), true);
  assert.ok(cellsOf(game, player.id).length > 9);
  const balls = ballsOf(game, player);
  assert.equal(balls.length, 1);
  assert.equal(balls[0].expiresAt, null);
});

test('a lone player wins on time and the deadline survives reload without a second win', () => {
  const { game, player, element, advance } = activeOverlay();
  leaveOnly(game, player);
  game.timeLeftSec = 0.01;
  advance(20);
  assert.equal(game.timeLeftSec, 0);
  assert.equal(game.roundEnded, true);
  assert.equal(game.lastWinnerId, player.id);
  assert.equal(element('winnerName').textContent, player.name);
  assert.equal(element('winnerReason').textContent, 'Most territory');
  advance(3000);
  assert.equal(game.restoreSnapshot(game.serializeSnapshot()), true);
  assert.equal(element('winnerCountdown').textContent, 'Next round in 7s');
  assert.equal(game.profiles.get(player.id).wins, 1);
  advance(7000);
  assert.equal(game.phase, 'countdown');
  assert.equal(game.roundEnded, false);
});

test('the timer picks the player with the most cells when multiple players remain', () => {
  const { game, player, element, advance, join } = activeOverlay();
  join({ id: 'rival', name: 'Rival' });
  const [cell] = cellsOf(game, null);
  game.assignCell(...cell, player.id, game.lastTime, false);
  game.timeLeftSec = 0.01;
  advance(20);
  assert.equal(game.roundEnded, true);
  assert.equal(game.lastWinnerId, player.id);
  assert.equal(element('winnerReason').textContent, 'Most territory');
});

test('Rose ×1, ×10, 10 singles, ×100 and ×1,000 create real balls and retain all overflow', () => {
  for (const [batches, expected, pending] of [[[1], 1, 0], [[10], 10, 0], [Array(10).fill(1), 10, 0], [[100], 50, 50], [[1000], 50, 950]]) {
    const { game, player, gift, runtime, advance } = activeOverlay();
    for (const count of batches) gift('ball', viewer, count);
    assert.equal(ballsOf(game, player).length, expected + 1);
    assert.equal(runtime.summary().applied, expected);
    assert.equal(runtime.summary().pending, pending);
    if (pending) {
      advance(20001);
      assert.equal(ballsOf(game, player).length, 51);
      assert.equal(runtime.summary().applied, 100);
      assert.equal(runtime.summary().pending, pending - 50);
    }
  }
});

test('Lollipop ×2 and Hearts ×2 create all balls; Doughnut ×2 stacks duration', () => {
  const { gift, player, game, runtime } = activeOverlay();
  gift('multiball', viewer, 2);
  assert.equal(ballsOf(game, player).length, 7);
  gift('mega', viewer, 2);
  assert.equal(ballsOf(game, player).filter((ball) => ball.isBig && ball.expiresAt === 65000).length, 2);
  gift('speed', viewer, 2);
  assert.equal(game.roundPlayers.get(player.id).speedBoostUntil, 29000);
  assert.equal(runtime.summary().applied, 10);
});

test('territory and timed effects mutate the field; a shielded or missing target stays queued', () => {
  const { game, player, gift, runtime, join } = activeOverlay();
  const rp = game.roundPlayers.get(player.id);
  gift('bomb');
  assert.equal(runtime.summary().recent[0].status, 'Queued');
  gift('lightning');
  assert.equal(cellsOf(game, player.id).length, 21);
  gift('rain');
  assert.equal(cellsOf(game, player.id).length, 41);
  gift('shield');
  assert.equal(rp.shieldUntil, 20000);
  join({ id: 'rival', name: 'Rival' });
  join({ id: 'another', name: 'Another' });
  gift('freeze');
  assert.ok(game.getAlivePlayers().some(({ id, frozenUntil }) => id !== player.id && frozenUntil === 10000));
  assert.equal(runtime.summary().pending, 0);
});

test('partial effect and checkpoint are rolled back together on a save failure', () => {
  const { game, player, runtime } = activeOverlay();
  const event = { count: 1000, user: viewer, gift: { name: 'Rose', effect: 'ball', enabled: true } };
  const before = game.serializeSnapshot();
  runtime.commit(before, [], new Map());
  runtime.receive(event, 'stable-id', 1000, '');
  const pending = runtime.pending(0);
  const [change] = game.stageGifts(pending);
  assert.equal(ballsOf(game, player).length, 51);
  const updates = [{ id: change.row.id, amount: change.amount, reason: change.reason }];
  const offered = new Map([[change.row.id, 0]]);
  runtime.db.exec("CREATE TRIGGER fail_save BEFORE UPDATE ON checkpoints BEGIN SELECT RAISE(ABORT, 'simulated checkpoint failure'); END;");
  assert.throws(() => runtime.commit(game.serializeSnapshot(), updates, offered), /simulated checkpoint failure/);
  assert.equal(runtime.pending(0)[0].applied, 0);
  assert.equal(runtime.snapshot().balls.length, 1);
  game.restoreSnapshot(runtime.snapshot());
  runtime.db.exec('DROP TRIGGER fail_save');
  game.stageGifts(runtime.pending(0));
  runtime.commit(game.serializeSnapshot(), updates, offered);
  game.restoreSnapshot(runtime.snapshot());
  assert.ok(game.stageGifts(runtime.pending(0)).every(({ amount }) => amount === 0));
  assert.equal(ballsOf(game, player).length, 51);
  assert.equal(runtime.summary().pending, 950);
  assert.equal(runtime.rejectDuplicate('stable-id'), true);
});

test('a full arena rotates waiting viewers in ahead of previously active players', () => {
  const { game, join, nextRound, advance, element } = activeOverlay();
  game.settings.maxPlayers = 2;
  join({ id: 'second', name: 'Second' });
  join({ id: 'third', name: 'Third' });
  assert.match(element('playNotice').textContent, /Queue #1/);
  assert.equal(game.humanCount(), 2);
  nextRound();
  advance(5000);
  assert.equal(game.isProfileAlive(game.getProfileByExternalId('third')), true);
  assert.deepEqual([...game.nextPlayers.keys()], ['second']);
});

test('paused gifts wait without consuming units; resume delivers the original count', () => {
  const { game, player, gift, runtime, advance } = activeOverlay();
  game.setPaused(true);
  gift('ball', viewer, 10);
  assert.equal(ballsOf(game, player).length, 1);
  assert.equal(runtime.summary().recent[0].reason, 'Paused');
  advance(21000);
  game.setPaused(false);
  advance(16);
  assert.equal(ballsOf(game, player).length, 11);
  assert.equal(runtime.summary().pending, 0);
});

test('chat cannot change the fixed arcade rules between rounds', () => {
  const { game, player, advance } = activeOverlay();
  game.timeLeftSec = 0.01;
  advance(20);
  assert.equal(player.wins, 1);
  game.handleEvent({ type: 'chat', user: viewer, text: '!classic' });
  game.handleEvent({ type: 'chat', user: viewer, text: '!sprint' });
  assert.equal(game.restoreSnapshot(game.serializeSnapshot()), true);
  advance(10000);
  assert.equal(game.roundDurationSec, 90);
  assert.equal(game.profiles.get(player.id).wins, 1);
  assert.equal('roundNumber' in game.stateForPanel(), false);
});

test('balls in adjacent collision buckets still bounce', () => {
  const { game, player } = activeOverlay();
  game.effectBall(player, 1);
  const [a, b] = ballsOf(game, player);
  const size = game.getBallRadius(true) * 3;
  Object.assign(a, { x: size - 1, y: size * 2, vx: 10, vy: 0 });
  Object.assign(b, { x: size + 1, y: size * 2, vx: -10, vy: 0 });
  game.resolveBallToBallCollisions(game.lastTime);
  assert.equal(a.vx, -10);
  assert.equal(b.vx, 10);
});
