'use strict';

const { safeImageUrl } = require('./config');

const DEMO_NAMES = [
  'Mila', 'Max', 'Sasha', 'Nika', 'Timur', 'Anya', 'Roman', 'Olya',
  'Gleb', 'Eva', 'Denis', 'Kira', 'Mark', 'Sofa', 'Nazar', 'Yana'
];

function first(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return '';
}

function toInt(value, fallback = 0) {
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toCount(value, fallback = 1) {
  if (typeof value !== 'string' && typeof value !== 'number') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(100000, Math.floor(n));
}

function text(value, maxLength = 300) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function imageFrom(...values) {
  for (const value of values) {
    const image = record(value);
    const candidates = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [
      ...(Array.isArray(image.urlList) ? image.urlList : []),
      ...(Array.isArray(image.url_list) ? image.url_list : []),
      image.url, image.mUrl, image.m_url, image.uri
    ];
    for (const entry of candidates) {
      const url = safeImageUrl(entry);
      if (url) return url;
    }
  }
  return '';
}

function normalizeUser(input) {
  const data = record(input);
  const user = record(data.user);
  const idRaw = first(
    user.userId,
    user.idStr,
    user.id,
    data.userId,
    data.user_id,
    data.uniqueId,
    data.unique_id
  );
  const username = first(
    user.uniqueId,
    user.displayId,
    user.unique_id,
    data.uniqueId,
    data.unique_id,
    user.nickname,
    data.nickname
  );
  const name = first(
    user.nickname,
    user.displayId,
    user.uniqueId,
    data.nickname,
    data.uniqueId,
    data.unique_id,
    'Viewer'
  );
  const avatar = imageFrom(
    user.profilePictureUrl,
    user.profilePictureURL,
    data.profilePictureUrl,
    data.profilePictureURL,
    user.avatarThumb,
    user.avatarMedium,
    user.avatarLarge,
    data.avatarThumb,
    data.profilePicture
  );

  return {
    id: text(idRaw || username || name, 80) || 'guest',
    username: text(username || name, 80),
    name: text(name, 40) || 'Viewer',
    avatar
  };
}

function giftFrom(input) {
  const data = record(input);
  const gift = record(data.gift);
  const extended = record(data.extendedGiftInfo);
  const tiktokId = text(first(
    data.giftId,
    data.gift_id,
    gift.id,
    gift.giftId,
    gift.gift_id,
    extended.id,
    extended.giftId,
    extended.gift_id
  ), 40);
  const name = text(first(
    data.giftName,
    gift.name,
    extended.name,
    extended.giftName
  ), 40);
  const coins = Math.max(0, Math.min(10000000, toInt(first(
    data.diamondCount,
    data.diamond_count,
    gift.diamondCount,
    gift.diamond_count,
    extended.diamond_count,
    extended.diamondCount,
    extended.coins,
    0
  ), 0)));
  const image = imageFrom(
    data.giftPictureUrl,
    data.giftPictureURL,
    data.giftImageUrl,
    gift.image,
    extended.image,
    extended.giftImage
  );

  return { tiktokId, name, coins, image };
}

function normalizeTikFinity(raw, source = 'tikfinity') {
  if (!raw || typeof raw !== 'object') return null;
  const event = text(raw.event) || text(raw.type);
  if (!event) return null;
  const data = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const lower = event.toLowerCase();

  if (lower === 'roomuser' || lower === 'room_user_seq') {
    return {
      type: 'viewers',
      source,
      count: Math.max(0, toInt(first(data.viewerCount, data.viewer_count, data.total, data.totalUser, 0), 0)),
      ts: Date.now()
    };
  }

  if (lower === 'livestatuschange' || lower === 'live_status_change' || lower === 'streamstatus') {
    const live = Boolean(first(data.isLive, data.is_live, data.live, data.status === 2, false));
    return { type: 'liveStatus', source, live, ts: Date.now() };
  }

  if (lower === 'chat' || lower === 'comment') {
    const comment = text(first(data.comment, data.content, data.text), 300);
    if (!comment) return null;
    return {
      type: 'chat',
      source,
      user: normalizeUser(data),
      text: comment,
      ts: Date.now()
    };
  }

  if (lower === 'like') {
    const user = normalizeUser(data);
    const count = Math.max(0, toInt(first(data.likeCount, data.like_count, data.count), 0));
    if (!count) return null;
    return {
      type: 'like',
      source,
      user,
      count,
      total: Math.max(0, toInt(first(data.totalLikeCount, data.total_like_count, data.total), 0)),
      ts: Date.now()
    };
  }

  if (lower === 'gift') {
    const user = normalizeUser(data);
    const gift = giftFrom(data);
    const nested = record(data.gift);
    const extended = record(data.extendedGiftInfo);
    const giftType = toInt(first(
      data.giftType,
      data.gift_type,
      nested.type,
      nested.giftType,
      extended.gift_type,
      extended.giftType,
      0
    ), 0);
    const repeatEnd = data.repeatEnd ?? data.repeat_end ??
      nested.repeatEnd ?? nested.repeat_end;
    const streakable = giftType === 1 || (giftType === 0 && repeatEnd != null);
    const final = !streakable || repeatEnd === true ||
      repeatEnd === 1 || repeatEnd === '1' || repeatEnd === 'true';
    const count = toCount(first(
      data.repeatCount,
      data.repeat_count,
      data.comboCount,
      nested.repeatCount,
      nested.repeat_count,
      1
    ), 1);
    const groupId = text(first(
      data.groupId,
      data.group_id,
      nested.groupId,
      nested.group_id
    ), 80);
    const messageId = text(first(data.msgId, data.msg_id, raw.msgId, raw.msg_id), 80);

    if (!gift.name && !gift.tiktokId) return null;
    return {
      type: 'gift',
      source,
      user,
      gift,
      count,
      final,
      streakable,
      groupId: groupId === '0' ? '' : groupId,
      messageId: messageId === '0' ? '' : messageId,
      ts: Date.now()
    };
  }

  if (lower === 'member' || lower === 'join') {
    return {
      type: 'member',
      source,
      user: normalizeUser(data),
      viewerCount: Math.max(0, toInt(first(data.memberCount, data.viewerCount, 0), 0)),
      ts: Date.now()
    };
  }

  if (lower === 'follow') {
    return { type: 'follow', source, user: normalizeUser(data), ts: Date.now() };
  }

  if (lower === 'share') {
    return { type: 'share', source, user: normalizeUser(data), ts: Date.now() };
  }

  if (lower === 'subscribe') {
    return {
      type: 'subscribe',
      source,
      user: normalizeUser(data),
      month: Math.max(1, toInt(first(data.subMonth, data.sub_month, 1), 1)),
      ts: Date.now()
    };
  }

  return null;
}

function parseJoinCommand(message, joinCommand = '!join') {
  if (typeof message !== 'string') return false;
  const normalized = message.trim().toLowerCase().replace(/\s+/g, ' ');
  const command = String(joinCommand || '!join').trim().toLowerCase();
  return normalized === command;
}

function demoUser(index = 0) {
  const safeIndex = Math.abs(Number(index) || 0);
  const name = DEMO_NAMES[safeIndex % DEMO_NAMES.length];
  const id = `demo-${name.toLowerCase()}`;
  return {
    userId: id,
    uniqueId: `demo_${name.toLowerCase()}`,
    nickname: name,
    profilePictureUrl: ''
  };
}

function buildDemoRaw(kind, options = {}) {
  const user = options.user && typeof options.user === 'object'
    ? options.user
    : demoUser(options.index || 0);
  const base = {
    userId: user.userId || user.id || `demo-${Date.now()}`,
    uniqueId: user.uniqueId || user.username || `demo_${Date.now()}`,
    nickname: user.nickname || user.name || 'Viewer',
    profilePictureUrl: user.profilePictureUrl || user.avatar || ''
  };

  if (kind === 'join') {
    return { event: 'chat', data: { ...base, comment: options.command || '!join' } };
  }
  if (kind === 'chat') {
    return { event: 'chat', data: { ...base, comment: options.text || '!join' } };
  }
  if (kind === 'likes' || kind === 'like') {
    return {
      event: 'like',
      data: { ...base, count: Math.max(1, toInt(options.count, 25)), total: options.total || 0 }
    };
  }
  if (kind === 'gift') {
    return {
      event: 'gift',
      data: {
        ...base,
        giftId: options.giftId ?? 'demo-gift',
        giftName: options.giftName || 'Rose',
        diamondCount: options.coins ?? 1,
        giftPictureUrl: options.image || '',
        giftType: 1,
        repeatCount: Math.max(1, toInt(options.count, 1)),
        repeatEnd: true,
        groupId: `demo-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      }
    };
  }
  if (kind === 'viewers') {
    return { event: 'roomUser', data: { viewerCount: Math.max(1, toInt(options.count, 100)) } };
  }
  if (kind === 'follow') {
    return { event: 'follow', data: base };
  }
  return null;
}

function buildDemoEvent(kind, options = {}) {
  const raw = buildDemoRaw(kind, options);
  if (!raw) return null;
  return normalizeTikFinity(raw, 'demo');
}

module.exports = {
  DEMO_NAMES,
  normalizeTikFinity,
  parseJoinCommand,
  demoUser,
  buildDemoRaw,
  buildDemoEvent,
  giftFrom,
  normalizeUser
};
