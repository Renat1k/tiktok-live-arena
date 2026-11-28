'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('node:events');
const http = require('node:http');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-arena-test-'));
process.env.ARENA_DATA_DIR = tempDir;
test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const {
  ConfigStore,
  CONFIG_PATH,
  defaultEffectForCoins,
  sanitizeGift,
  sanitizeSettings,
  safeImageUrl
} = require('../server/config');
const {
  normalizeTikFinity,
  parseJoinCommand,
  buildDemoEvent
} = require('../server/events');
const { DEFAULT_URL } = require('../server/tikfinity');

test.beforeEach(() => fs.rmSync(CONFIG_PATH, { force: true }));

test('settings are clamped and the join command is normalized', () => {
  const settings = sanitizeSettings({
    roundSeconds: 5,
    gridCols: 999,
    gridRows: 1,
    likesToJoin: -20,
    joinCommand: 'JOIN',
    showcaseCount: 20,
    sound: 'yes'
  });
  assert.equal(settings.roundSeconds, 30);
  assert.equal(settings.gridCols, 60);
  assert.equal(settings.gridRows, 18);
  assert.equal(settings.likesToJoin, 0);
  assert.equal(settings.joinCommand, '!join');
  assert.equal(settings.showcaseCount, 3);
  assert.equal(settings.sound, false);
});

test('chat height defaults to 300 and is clamped to an integer between 120 and 560', () => {
  assert.equal(sanitizeSettings().chatHeight, 300);
  assert.equal(sanitizeSettings({ chatHeight: '420' }).chatHeight, 300);
  assert.equal(sanitizeSettings({ chatHeight: 100 }).chatHeight, 120);
  assert.equal(sanitizeSettings({ chatHeight: 360.9 }).chatHeight, 360);
  assert.equal(sanitizeSettings({ chatHeight: 600 }).chatHeight, 560);
});

test('gift fields are sanitized and image URLs are restricted', () => {
  const gift = sanitizeGift({
    name: '  Test   Gift ',
    coins: -5,
    effect: 'does-not-exist',
    image: 'javascript:alert(1)'
  });
  assert.equal(gift.name, 'Test Gift');
  assert.equal(gift.coins, 0);
  assert.equal(gift.image, '');
  assert.equal(gift.effect, 'ball');
  assert.equal(safeImageUrl('https://cdn.example.com/gift.png'), 'https://cdn.example.com/gift.png');
  assert.equal(safeImageUrl('/uploads/pic.png'), '/uploads/pic.png');
  assert.equal(safeImageUrl('http://example.com/pic.png'), '');
});

test('coin tiers map to a sensible default effect', () => {
  assert.equal(defaultEffectForCoins(1), 'ball');
  assert.equal(defaultEffectForCoins(30), 'speed');
  assert.equal(defaultEffectForCoins(300), 'lightning');
  assert.equal(defaultEffectForCoins(1500), 'mega');
  assert.equal(defaultEffectForCoins(29999), 'steal');
});

test('launch gifts only match by configured identity and cannot include instant win', () => {
  const store = new ConfigStore();
  store.applyBalancedPreset(require('../shared/tiktok-gifts.json'));
  assert.equal(store.findGiftForEvent({ tiktokId: '5655' }).effect, 'ball');
  assert.equal(store.findGiftForEvent({ tiktokId: 'unknown', coins: 1 }), null);
  assert.equal(sanitizeGift({ id: 'team-crown', name: 'Team Crown', effect: 'win', enabled: true }).enabled, false);
});

test('config store persists gifts and settings', () => {
  const store = new ConfigStore();
  assert.equal(store.config.gifts.length, 3);

  const added = store.addGift({
    name: 'Ice Cream',
    coins: 5,
    effect: 'ball',
    description: 'Тестовый подарок'
  });
  assert.equal(added.name, 'Ice Cream');
  assert.equal(added.auto, false);

  store.updateGift(added.id, { effect: 'speed', image: '/uploads/ice.png' });
  store.updateSettings({ roundSeconds: 120 });
  assert.equal(store.findGift(added.id).effect, 'speed');
  assert.equal(store.findGift(added.id).image, '/uploads/ice.png');

  const reloaded = new ConfigStore();
  assert.equal(reloaded.config.settings.roundSeconds, 120);
  assert.equal(reloaded.findGift(added.id).effect, 'speed');
  assert.equal(reloaded.findGift(added.id).imageAuto, false);

  assert.equal(reloaded.removeGift(added.id), true);
  assert.equal(reloaded.findGift(added.id), null);
});

test('the old default likes threshold migrates on load and import, but can be set again', () => {
  const fresh = new ConfigStore().snapshot();
  assert.equal(fresh.settings.likesToJoin, 200);
  const { chatHeight, ...oldSettings } = fresh.settings;
  assert.equal(chatHeight, 300);
  const legacy = { ...fresh, version: 1, settings: { ...oldSettings, likesToJoin: 100, roundSeconds: 120 } };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(legacy));

  const store = new ConfigStore();
  const migrated = store.snapshot();
  assert.deepEqual(migrated, {
    ...fresh,
    settings: { ...fresh.settings, roundSeconds: 120 }
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')), migrated);

  store.updateSettings({ likesToJoin: 100 });
  assert.equal(new ConfigStore().snapshot().settings.likesToJoin, 100);
  assert.equal(store.importConfig(legacy).settings.likesToJoin, 200);
});

test('a custom likes threshold is preserved when loading a legacy config', () => {
  new ConfigStore();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ version: 1, settings: { likesToJoin: 350 }, gifts: [] }));
  assert.equal(new ConfigStore().snapshot().settings.likesToJoin, 350);
});

test('a failed save restores the last persisted config', () => {
  const store = new ConfigStore();
  const before = store.snapshot();
  const nextSeconds = before.settings.roundSeconds === 240 ? 300 : 240;
  store.save = () => { throw new Error('disk full'); };
  assert.throws(() => store.updateSettings({ roundSeconds: nextSeconds }), /disk full/);
  const after = store.snapshot();
  assert.equal(after.settings.roundSeconds, before.settings.roundSeconds);
  assert.equal(after.revision, before.revision);
});

test('unknown live gifts are captured once and images are attached', () => {
  const store = new ConfigStore();
  const first = store.ensureGiftFromEvent({
    tiktokId: '777',
    name: 'Galaxy',
    coins: 1000,
    image: 'https://cdn.example.com/galaxy.png'
  });
  assert.ok(first);
  assert.equal(first.name, 'Galaxy');
  assert.equal(first.tiktokId, '777');
  assert.equal(first.imageAuto, true);
  assert.equal(first.enabled, false);
  assert.equal(first.effect, null);

  const again = store.ensureGiftFromEvent({
    tiktokId: '777',
    name: 'Galaxy',
    coins: 1000,
    image: 'https://cdn.example.com/new.png'
  });
  assert.equal(again.id, first.id);
  assert.equal(store.config.gifts.filter((gift) => gift.name === 'Galaxy').length, 1);
  assert.equal(new ConfigStore().findGift(first.id).effect, null);
  assert.equal(store.updateGift(first.id, { enabled: true }).enabled, false);
  const activated = store.updateGift(first.id, { enabled: true, effect: 'mega' });
  assert.equal(activated.enabled, true);
  assert.equal(activated.effect, 'mega');
});

test('gift matching prefers exact IDs and uses names only when an ID is absent', () => {
  const store = new ConfigStore();
  const rose = store.ensureGiftFromEvent({ tiktokId: '101', name: 'rose' });
  assert.equal(rose.id, 'rose');
  const otherRose = store.ensureGiftFromEvent({ tiktokId: '102', name: 'Rose' });
  assert.notEqual(otherRose.id, rose.id);
  assert.equal(otherRose.enabled, false);
  assert.equal(store.findGiftForEvent({ tiktokId: '102', name: 'Different' }).id, otherRose.id);
  assert.equal(store.findGiftForEvent({ name: 'Rose' }), null);
  const before = store.snapshot();
  assert.equal(store.ensureGiftFromEvent({ name: 'Rose' }), null);
  assert.deepEqual(store.snapshot(), before);
  assert.equal(store.findGiftForEvent(null), null);
  store.ensureGiftFromEvent({ name: 'Galaxy', tiktokId: '777' });
  assert.equal(store.findGiftForEvent({ name: 'Galaxy' }).tiktokId, '777');
  assert.equal(store.findGiftForEvent({ tiktokId: '103', name: 'Rose' }), null);
});

test('old flat TikTok payloads normalize', () => {
  const chat = normalizeTikFinity({
    event: 'chat',
    data: {
      comment: '!join',
      userId: '42',
      uniqueId: 'mila',
      nickname: 'Mila',
      profilePictureUrl: 'https://cdn.example.com/mila.png'
    }
  });
  assert.equal(chat.type, 'chat');
  assert.equal(chat.user.id, '42');
  assert.equal(chat.user.name, 'Mila');
  assert.equal(chat.text, '!join');

  const like = normalizeTikFinity({
    event: 'like',
    data: { userId: '42', uniqueId: 'mila', nickname: 'Mila', count: 12, total: 500 }
  });
  assert.equal(like.type, 'like');
  assert.equal(like.count, 12);
  assert.equal(like.total, 500);
  const explicitLike = normalizeTikFinity({ event: 'like', data: { likeCount: 7, count: 500, totalLikeCount: 900 } });
  assert.equal(explicitLike.count, 7);
  assert.equal(explicitLike.total, 900);
  assert.equal(normalizeTikFinity({ event: 'like', data: { totalLikeCount: 900 } }), null);
});

test('new nested TikTok payloads normalize, streaks are marked', () => {
  const gift = normalizeTikFinity({
    event: 'gift',
    data: {
      giftId: '5655',
      repeatCount: 3,
      repeatEnd: false,
      groupId: 'group-1',
      user: {
        userId: '99',
        displayId: 'sasha',
        nickname: 'Sasha',
        avatarThumb: { uri: 'avatar-key', url_list: [null, 'https://cdn.example.com/avatar.png'] }
      },
      gift: {
        id: '5655',
        name: 'Rose',
        type: 1,
        diamondCount: 1,
        image: { url: 'https://cdn.example.com/fallback.png', uri: 'image-key', urlList: ['', 'https://cdn.example.com/rose.png'] }
      }
    }
  });
  assert.equal(gift.type, 'gift');
  assert.equal(gift.gift.name, 'Rose');
  assert.equal(gift.gift.coins, 1);
  assert.equal(gift.gift.image, 'https://cdn.example.com/rose.png');
  assert.equal(gift.user.avatar, 'https://cdn.example.com/avatar.png');
  assert.equal(gift.count, 3);
  assert.equal(gift.streakable, true);
  assert.equal(gift.final, false);

  const finalGift = normalizeTikFinity({
    event: 'gift',
    data: {
      giftId: '5655',
      repeatCount: 3,
      repeatEnd: true,
      user: { userId: '99', displayId: 'sasha', nickname: 'Sasha' },
      gift: { id: '5655', name: 'Rose', type: 1, diamondCount: 1 }
    }
  });
  assert.equal(finalGift.final, true);
  assert.equal(finalGift.count, 3);
});

test('null TikFinity fields do not crash or create nameless gifts', () => {
  assert.equal(normalizeTikFinity({ event: 'gift', data: { user: null, gift: null, extendedGiftInfo: null } }), null);
  const event = normalizeTikFinity({ event: 'gift', data: {
    user: null, gift: null, extendedGiftInfo: null, giftId: '404', giftType: 1, repeatEnd: null
  } });
  assert.equal(event.gift.tiktokId, '404');
  assert.equal(event.gift.name, '');
  assert.equal(event.final, false);
});

test('join command parsing is strict enough to avoid accidental joins', () => {
  assert.equal(parseJoinCommand('!join', '!join'), true);
  assert.equal(parseJoinCommand('  !JOIN  ', '!join'), true);
  assert.equal(parseJoinCommand('!join now', '!join'), false);
  assert.equal(parseJoinCommand('join', '!join'), false);
  assert.equal(parseJoinCommand('!joiner', '!join'), false);
});

test('demo events go through the same normalizer', () => {
  const user = {
    userId: 'demo-mila',
    uniqueId: 'demo_mila',
    nickname: 'Mila',
    profilePictureUrl: ''
  };
  const join = buildDemoEvent('join', { user });
  assert.equal(join.type, 'chat');
  assert.equal(join.text, '!join');
  assert.equal(join.source, 'demo');

  const gift = buildDemoEvent('gift', {
    user,
    giftId: 'rose',
    giftName: 'Rose',
    coins: 1,
    count: 2
  });
  assert.equal(gift.type, 'gift');
  assert.equal(gift.gift.name, 'Rose');
  assert.equal(gift.count, 2);
  assert.equal(gift.final, true);

  const viewers = buildDemoEvent('viewers', { count: 321 });
  assert.equal(viewers.type, 'viewers');
  assert.equal(viewers.count, 321);
});

function openResponse(port, pathname, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers }, resolve);
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error(`Timed out: ${pathname}`)));
    req.end(body);
  });
}

async function* sseMessages(res) {
  let buffer = '';
  res.setEncoding('utf8');
  for await (const chunk of res) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6));
    }
  }
}

test('local HTTP API and TikFinity event stream', async (t) => {
  const { server, tikfinity } = require('../server/server');
  const sockets = [];
  class FakeWebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
    }

    close() {}

    receive(data) {
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  }
  const webSocketDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  globalThis.WebSocket = FakeWebSocket;
  t.after(() => Object.defineProperty(globalThis, 'WebSocket', webSocketDescriptor));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    tikfinity.disconnect();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  async function request(pathname, options) {
    const res = await openResponse(port, pathname, options);
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    return {
      status: res.statusCode,
      headers: res.headers,
      body: res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : text
    };
  }

  function json(pathname, method, body, headers = {}) {
    return request(pathname, {
      method,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
      body: JSON.stringify(body)
    });
  }

  async function state() {
    const result = await request('/api/state');
    assert.equal(result.status, 200);
    return result.body;
  }

  await t.test('root serves the panel; API requires loopback authority, same origin and JSON', async () => {
    const root = await request('/');
    assert.equal(root.status, 200);
    assert.equal(root.body, (await request('/panel')).body);
    for (const host of [`localhost.example.test:${port}`, `127.0.0.2:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1']) {
      assert.equal((await request('/api/state', { headers: { Host: host } })).status, 403, host);
    }
    for (const badOrigin of ['null', `${origin}/`, `http://localhost:${port}`, `https://127.0.0.1:${port}`]) {
      assert.equal((await json('/api/settings', 'PATCH', {}, { Origin: badOrigin })).status, 403, badOrigin);
    }
    assert.equal((await request('/api/gifts/rose', { method: 'DELETE' })).status, 415);
    assert.equal((await request('/api/tikfinity/connect', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: '{}'
    })).status, 415);
    const preflight = await request('/api/settings', {
      method: 'OPTIONS', headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'PATCH' }
    });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
    assert.equal((await json('/api/settings', 'PATCH', null)).status, 400);
    assert.equal((await json('/api/settings', 'PATCH', { roundSeconds: 90 }, { Origin: origin })).status, 200);
  });

  await t.test('overlay can save chat height without replacing other settings', async () => {
    const res = await openResponse(port, '/api/events');
    try {
      const messages = sseMessages(res);
      const hello = (await messages.next()).value;
      assert.equal(hello.type, 'hello');
      assert.equal(hello.overlayProtocol, 2);
      assert.equal(hello.config.settings.chatHeight, 300);

      const result = await json('/api/settings', 'PUT', { settings: { chatHeight: 420.8 } }, { Origin: origin });
      assert.equal(result.status, 200);
      const { config } = result.body;
      assert.deepEqual(config.settings, { ...hello.config.settings, chatHeight: 420 });
      const update = (await messages.next()).value;
      assert.equal(update.type, 'config');
      assert.deepEqual(update.config, config);
      assert.deepEqual(new ConfigStore().snapshot(), config);
    } finally {
      res.destroy();
    }
  });

  await t.test('catalog import is atomic and preserves manual mappings and images', async () => {
    await json('/api/gifts/rose', 'PATCH', { description: 'Manual mapping', image: '/uploads/manual.png' });
    const before = (await state()).config;
    const incoming = { tiktokId: '200', name: 'Rose', coins: 12, image: 'https://cdn.example.test/rose.png' };
    for (const invalid of [null, { ...incoming, coins: '12' }, { ...incoming, image: '/assets/../bad.png' }, incoming]) {
      const result = await json('/api/gifts/import', 'POST', { gifts: [incoming, invalid] });
      assert.equal(result.status, 400);
      assert.deepEqual((await state()).config, before);
    }
    const entries = [
      { ...incoming, enabled: false, effect: 'steal', description: 'Ignore this' },
      { ...incoming, tiktokId: 201, coins: 30, enabled: true, effect: 'speed' }
    ];
    const full = Array.from({ length: 250 }, (_, i) => ({ name: `New ${i}` }));
    assert.equal((await json('/api/gifts/import', 'POST', { gifts: full })).status, 409);
    assert.deepEqual((await state()).config, before);

    const res = await openResponse(port, '/api/events');
    try {
      const messages = sseMessages(res);
      assert.equal((await messages.next()).value.type, 'hello');
      const result = await json('/api/gifts/import', 'POST', { gifts: entries }, { Origin: origin });
      assert.equal(result.status, 200);
      const { config } = result.body;
      assert.equal(config.revision, before.revision + 1);
      assert.deepEqual(config.settings, before.settings);
      assert.equal(config.gifts.length, before.gifts.length + 1);
      const rose = config.gifts.find((gift) => gift.id === 'rose');
      assert.equal(rose.tiktokId, '200');
      assert.equal(rose.coins, 12);
      assert.equal(rose.image, '/uploads/manual.png');
      assert.equal(rose.effect, 'ball');
      assert.equal(rose.description, 'Manual mapping');
      assert.equal(rose.enabled, true);
      const other = config.gifts.find((gift) => gift.tiktokId === '201');
      assert.equal(other.effect, null);
      assert.equal(other.enabled, false);
      assert.equal(other.image, incoming.image);
      assert.deepEqual(new ConfigStore().snapshot(), config);
      const message = (await messages.next()).value;
      assert.equal(message.type, 'config');
      assert.deepEqual(message.config, config);
      assert.equal((await json('/api/gifts/import', 'POST', { gifts: [{ name: 'Rose' }] })).status, 409);
      assert.deepEqual((await state()).config, config);
    } finally {
      res.destroy();
    }
  });

  await t.test('demo gift uses the exact configured gift without touching the catalog', async () => {
    const before = (await state()).config;
    const result = await json('/api/demo', 'POST', { kind: 'gift', giftId: 'doughnut' });
    assert.equal(result.status, 200);
    const { event } = result.body;
    assert.equal(event.source, 'demo');
    assert.equal(event.gift.tiktokId, '');
    assert.equal(event.gift.configId, 'doughnut');
    assert.equal(event.gift.effect, 'speed');
    assert.equal(event.gift.enabled, true);
    assert.match(event.gift.description, /12 seconds/);
    assert.equal(result.body.delivery.status, 'Received');
    assert.equal(result.body.overlayActive, false);
    assert.deepEqual((await state()).config, before);
    assert.equal((await json('/api/demo', 'POST', { kind: 'gift', giftId: 'missing' })).status, 404);
  });

  await t.test('fixed endpoint, sanitized failures and final-group dedupe before catalog changes', async (t) => {
    assert.equal((await json('/api/tikfinity/connect', 'POST', { url: 'ws://example.test/' })).status, 400);
    assert.equal(sockets.length, 0);
    assert.equal((await json('/api/tikfinity/connect', 'POST', { url: DEFAULT_URL })).status, 200);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].url, DEFAULT_URL);
    sockets[0].dispatchEvent(new Event('open'));

    const before = await state();
    const res = await openResponse(port, '/api/events');
    try {
      const messages = sseMessages(res);
      assert.equal((await messages.next()).value.type, 'hello');
      const data = {
        userId: 'live-user', giftId: '202', giftName: 'Live gift', diamondCount: 50,
        giftType: 1, repeatEnd: false, repeatCount: 1, groupId: 'new-group'
      };
      const gift = (changes = {}) => ({ event: 'gift', data: { ...data, ...changes } });
      sockets[0].receive(JSON.stringify(gift()));
      assert.equal((await messages.next()).value.type, 'status');
      assert.equal((await state()).stats.gifts, before.stats.gifts);
      assert.equal((await state()).config.revision, before.config.revision);

      const final = gift({ repeatEnd: true, repeatCount: 3 });
      const failingSave = t.mock.method(ConfigStore.prototype, 'save', () => {
        throw new Error('private error details');
      }, { times: 1 });
      sockets[0].receive('private malformed payload');
      sockets[0].receive(JSON.stringify({ messages: [final, final] }));
      failingSave.mock.restore();
      const badMessage = (await messages.next()).value;
      const badEvent = (await messages.next()).value;
      assert.equal(badMessage.type, 'log');
      assert.equal(badEvent.type, 'log');
      assert.doesNotMatch(`${badMessage.message} ${badEvent.message}`, /private/);
      const liveUpdate = (await messages.next()).value;
      assert.equal(liveUpdate.type, 'tiktok');
      assert.equal(liveUpdate.event.final, true);
      assert.equal(liveUpdate.event.gift.configId, null);
      assert.equal(liveUpdate.event.gift.enabled, false);
      assert.equal(liveUpdate.event.gift.effect, null);
      assert.equal(liveUpdate.event.gift.description, '');
      assert.equal(liveUpdate.delivery.status, 'No effect configured');

      const after = await state();
      assert.equal(after.stats.gifts, before.stats.gifts + 3);
      sockets[0].receive(JSON.stringify(gift({ repeatEnd: true, repeatCount: 9, diamondCount: 800 })));
      const deduped = await state();
      assert.deepEqual(deduped.config, after.config);
      assert.deepEqual(deduped.stats, after.stats);
      sockets[0].receive(JSON.stringify(gift({ repeatEnd: true, groupId: 'discovery-group' })));
      const configUpdate = (await messages.next()).value;
      const discovered = configUpdate.config.gifts.find((item) => item.tiktokId === '202');
      assert.equal((await messages.next()).value.event.gift.configId, discovered.id);
      assert.equal((await json(`/api/gifts/${discovered.id}`, 'PATCH', {
        enabled: true, effect: 'rain', description: 'Now active'
      })).status, 200);
      assert.equal((await messages.next()).value.type, 'config');
      sockets[0].receive(JSON.stringify(gift({ repeatEnd: true, groupId: 'another-group' })));
      const active = (await messages.next()).value.event.gift;
      assert.equal(active.enabled, true);
      assert.equal(active.effect, 'rain');
      assert.match(active.description, /20 eligible cells/);
    } finally {
      res.destroy();
    }
  });

  await t.test('one overlay lease works across hostnames and fences old writes', async () => {
    const owner = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    const claim = (owner, headers) => json('/api/overlay/claim', 'POST', { owner, protocol: 2 }, headers);
    assert.equal((await json('/api/overlay/claim', 'POST', { owner, protocol: 1 })).status, 426);
    const first = await claim(owner);
    const localhost = { Host: `localhost:${port}`, Origin: `http://localhost:${port}` };
    assert.equal(first.status, 200);
    assert.equal((await claim(other, localhost)).status, 409);
    assert.equal((await json('/api/game-state', 'POST', { state: {}, snapshot: { grid: [] }, updates: [], commandIds: [], token: first.body.token })).status, 200);
    assert.equal((await state()).overlayActive, true);
    await json('/api/overlay/release', 'POST', { token: first.body.token });
    assert.equal((await claim(other, localhost)).status, 200);
    assert.equal((await json('/api/game-state', 'POST', { state: {}, snapshot: { grid: [] }, updates: [], commandIds: [], token: first.body.token })).status, 409);
  });

  await t.test('acknowledged gift notice stays gone across overlay claims while the gift remains queued', async () => {
    const owner = '22222222-2222-4222-8222-222222222222';
    const claim = async () => (await json('/api/overlay/claim', 'POST', { owner, protocol: 2 })).body;
    const first = await claim();
    assert.ok(first.notice);
    const commit = (lease, noticeId) => json('/api/game-state', 'POST', {
      token: lease.token, state: {}, snapshot: { grid: [] }, updates: [], commandIds: [], noticeId
    });
    assert.equal((await commit(first, first.notice.id + 1000)).status, 400);
    assert.equal((await claim()).notice.id, first.notice.id);
    const current = await claim();
    assert.equal((await commit(current, current.notice.id)).status, 200);
    const next = await claim();
    assert.notEqual(next.notice?.id, current.notice.id);
    assert.ok(next.pending.some((row) => row.id === current.notice.id && row.applied === 0));
    await commit(next, null);
    assert.equal((await json('/api/command', 'POST', { command: 'pollShow' })).status, 400);
  });
});
