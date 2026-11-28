'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { Script, createContext, runInContext } = require('node:vm');

const scripts = ['game-engine.js', 'overlay.js'].map((filename) =>
  new Script(readFileSync(require.resolve(`../public/js/${filename}`), 'utf8'), { filename })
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

  get firstElementChild() { return this.children[0]; }
  set innerHTML(_) { this.replaceChildren(); }

  append(...children) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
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
    Image: class {},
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
  const { game, events } = runInContext('({ game, events })', context);
  const send = (message) => events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  const event = (type, user, fields) => send({ type: 'tiktok', event: { type, user, ...fields } });
  send({ type: 'hello', config: {
    settings: { roundSeconds: 30, gridCols: 14, gridRows: 18, likesToJoin: 200, showcaseRotateSec: 8, sound: false },
    gifts: []
  } });

  return {
    game, element,
    advance(ms) {
      now += ms;
      const callback = frame;
      frame = undefined;
      callback(now);
    },
    join: (user = viewer) => event('chat', user, { text: '!join' }),
    like: (count) => event('like', viewer, { count }),
    gift: (effect = 'ball', user = viewer) => event('gift', user, {
      count: 1, final: true, gift: { name: effect, coins: 1, enabled: true, effect }
    }),
    nextRound: () => send({ type: 'command', command: 'newRound' })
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
  const { game } = overlay;
  const target = game.profiles.get(game.getAlivePlayers()[0].id);
  leaveOnly(game, target);
  return { ...overlay, target, targetCells: cellsOf(game, target.id) };
}

test('bots fill only an empty round and are not shown in the ready roster', () => {
  const empty = loadOverlay();
  assert.equal(empty.game.phase, 'countdown');
  assert.equal(String(empty.element('readyCount').textContent), '5');
  assert.deepEqual(empty.element('readyPlayers').children, []);
  assert.match(empty.element('readySummary').textContent, /3 bots will fill/);
  empty.advance(5000);
  assert.deepEqual(
    Array.from(empty.game.getAlivePlayers(), ({ id }) => empty.game.profiles.get(id).name).sort(),
    [...botNames].sort()
  );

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

test('bots are not carried into the next round after a viewer joins', () => {
  const { game, advance, join, nextRound, element } = loadOverlay();
  advance(5000);
  assert.equal(game.getAlivePlayers().filter(({ id }) => game.profiles.get(id).isBot).length, 3);
  join();
  nextRound();
  assert.deepEqual(element('readyPlayers').children.map(({ textContent }) => textContent), ['Mila']);
  assert.equal([...game.nextPlayers.values()].filter(({ id }) => id.startsWith('bot:')).length, 0);
  advance(5000);
  assert.equal(game.getAlivePlayers().filter(({ id }) => game.profiles.get(id).isBot).length, 0);
  assert.equal(game.getAlivePlayers().filter(({ id }) => !game.profiles.get(id).isBot).length, 1);
});

test('a late opponent rejoining solo overtime restores a short timer', () => {
  const { game, advance } = loadOverlay();
  advance(5000);
  leaveOnly(game, game.profiles.get(game.getAlivePlayers()[0].id));
  game.timeLeftSec = 0;
  game.soloOvertime = true;
  game.addViewer({ id: 'late-player', name: 'Late' });
  assert.equal(game.soloOvertime, false);
  assert.ok(game.timeLeftSec >= 1 && game.timeLeftSec <= 60);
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

test('a gift auto-joins a non-eliminated viewer immediately, and win effect ends the round', () => {
  const { game, advance, gift } = loadOverlay();
  advance(5000);
  gift('ball', viewer);
  const player = game.getProfileByExternalId(viewer.id);
  assert.ok(player);
  assert.equal(game.isProfileAlive(player), true);
  assert.equal(ballsOf(game, player).length, 2);

  gift('win', viewer);
  assert.equal(game.roundEnded, true);
  assert.equal(player.wins, 1);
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

test('Steal revives with the unshielded target’s cells and a permanent ball', () => {
  const { game, player, target, targetCells, gift } = stealScenario();
  gift('steal');
  assert.equal(game.isProfileAlive(player), true);
  const lost = targetCells.filter(([r, c]) => game.grid[r][c] !== target.id);
  assert.ok(lost.length > 0);
  assert.deepEqual(cellsOf(game, player.id), lost);
  const balls = ballsOf(game, player);
  assert.equal(balls.length, 1);
  assert.equal(balls[0].expiresAt, null);
});

test('a lone player keeps playing at zero and wins only after claiming the full map', () => {
  const { game, player, element, advance } = activeOverlay();
  leaveOnly(game, player);
  game.timeLeftSec = 0.01;
  advance(20);
  assert.equal(game.timeLeftSec, 0);
  assert.equal(game.roundEnded, false);

  const [lastCell, ...others] = cellsOf(game, null);
  for (const cell of others) game.assignCell(...cell, player.id, game.lastTime, false);
  const [r, c] = lastCell;
  const vx = c === 0 ? -1 : 1;
  const [ball] = ballsOf(game, player);
  Object.assign(ball, { x: (c + 0.5 - vx) * game.cellSize, y: (r + 0.5) * game.cellSize, vx, vy: 0 });
  advance(20);
  assert.equal(game.grid[r][c], player.id);
  assert.equal(game.roundEnded, true);
  assert.equal(game.lastWinnerId, player.id);
  assert.equal(element('winnerReason').textContent, 'Full map!');
});

test('the timer picks the player with the most cells when multiple players remain', () => {
  const { game, player, element, advance, gift } = activeOverlay();
  const bot = game.profiles.get(game.getAlivePlayers()[0].id);
  gift('ball', { id: bot.externalId, name: bot.name });
  const [cell] = cellsOf(game, null);
  game.assignCell(...cell, player.id, game.lastTime, false);
  game.timeLeftSec = 0.01;
  advance(20);
  assert.equal(game.roundEnded, true);
  assert.equal(game.lastWinnerId, player.id);
  assert.equal(element('winnerReason').textContent, 'Most territory');
});
