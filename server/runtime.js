'use strict';

const { DatabaseSync } = require('node:sqlite');

class ArenaRuntime {
  constructor(filename, legacySnapshot = null) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS checkpoints (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT);
      CREATE TABLE IF NOT EXISTS gifts (
        id INTEGER PRIMARY KEY, identity TEXT UNIQUE, event TEXT NOT NULL,
        count INTEGER NOT NULL, total INTEGER NOT NULL, applied INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL, reason TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pending_gifts ON gifts(id) WHERE applied < total;
      CREATE TABLE IF NOT EXISTS commands (id INTEGER PRIMARY KEY, command TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS counters (id INTEGER PRIMARY KEY CHECK (id = 1), duplicates INTEGER NOT NULL);
      INSERT OR IGNORE INTO counters VALUES (1, 0);
    `);
    if (!this.db.prepare('PRAGMA table_info(gifts)').all().some(({ name }) => name === 'notified')) {
      this.db.exec('ALTER TABLE gifts ADD COLUMN notified INTEGER NOT NULL DEFAULT 1');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS gift_notices ON gifts(id) WHERE notified = 0');
    this.db.prepare('INSERT OR IGNORE INTO checkpoints VALUES (1, ?)').run(JSON.stringify(legacySnapshot));
  }

  snapshot() {
    return JSON.parse(this.db.prepare('SELECT snapshot FROM checkpoints WHERE id = 1').get().snapshot);
  }

  rejectDuplicate(identity) {
    if (!identity || !this.db.prepare('SELECT id FROM gifts WHERE identity = ?').get(identity)) return false;
    this.db.exec('UPDATE counters SET duplicates = duplicates + 1 WHERE id = 1');
    return true;
  }

  receive(event, identity, total, noEffectReason, alert = true) {
    const status = total ? 'Received' : 'No effect configured';
    const reason = total ? 'Waiting for the active overlay' : noEffectReason;
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO gifts (identity, event, count, total, status, reason, notified)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(identity, JSON.stringify(event), event.count, total, status, reason, alert ? 0 : 1);
    return { id: Number(lastInsertRowid), event, total, applied: 0, status, reason };
  }

  unpack({ event, ...row }) {
    return { ...row, event: JSON.parse(event) };
  }

  pending(after, limit = 48) {
    let rows = this.db.prepare(`SELECT id, event, total, applied, status, reason FROM gifts
      WHERE applied < total AND id > ? ORDER BY id LIMIT ?`).all(after, limit);
    if (!rows.length && after) rows = this.db.prepare(`SELECT id, event, total, applied, status, reason FROM gifts
      WHERE applied < total ORDER BY id LIMIT ?`).all(limit);
    return rows.map((row) => this.unpack(row));
  }

  queueCommand(command, payload) {
    this.db.prepare('INSERT INTO commands (command, payload) VALUES (?, ?)').run(command, JSON.stringify(payload));
  }

  commands() {
    return this.db.prepare('SELECT id, command, payload FROM commands ORDER BY id LIMIT 32').all()
      .map(({ payload, ...row }) => ({ ...row, payload: JSON.parse(payload) }));
  }

  nextGiftNotice() {
    const row = this.db.prepare('SELECT id, event FROM gifts WHERE notified = 0 ORDER BY id LIMIT 1').get();
    return row ? this.unpack(row) : null;
  }

  commit(snapshot, updates, offered, commandIds = [], noticeId = null) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const save = this.db.prepare(`UPDATE gifts SET applied = applied + ?,
        status = CASE WHEN applied + ? = total THEN 'Applied' ELSE 'Queued' END, reason = ?
        WHERE id = ? AND applied = ? AND applied < total AND applied + ? <= total`);
      const seen = new Set();
      for (const { id, amount, reason } of updates) {
        if (!Number.isSafeInteger(id) || !offered.has(id) || seen.has(id) ||
            !Number.isSafeInteger(amount) || amount < 0 || typeof reason !== 'string' || reason.length > 120) {
          throw Object.assign(new Error('Invalid gift delivery update'), { status: 409 });
        }
        seen.add(id);
        if (save.run(amount, amount, reason, id, offered.get(id), amount).changes !== 1) {
          throw Object.assign(new Error('Gift delivery changed; reload checkpoint'), { status: 409 });
        }
      }
      const removeCommand = this.db.prepare('DELETE FROM commands WHERE id = ?');
      for (const id of commandIds) removeCommand.run(id);
      if (noticeId !== null) this.db.prepare('UPDATE gifts SET notified = 1 WHERE id = ?').run(noticeId);
      this.db.prepare('UPDATE checkpoints SET snapshot = ? WHERE id = 1').run(JSON.stringify(snapshot));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  summary() {
    return {
      ...this.db.prepare(`SELECT COUNT(*) AS events, COALESCE(SUM(count), 0) AS received,
        COALESCE(SUM(CASE WHEN applied < total THEN 1 ELSE 0 END), 0) AS pendingEvents,
        COALESCE(SUM(applied), 0) AS applied, COALESCE(SUM(total - applied), 0) AS pending,
        COALESCE(SUM(CASE WHEN total = 0 THEN count ELSE 0 END), 0) AS unconfigured FROM gifts`).get(),
      ...this.db.prepare('SELECT duplicates FROM counters WHERE id = 1').get(),
      recent: this.db.prepare('SELECT id, event, total, applied, status, reason FROM gifts ORDER BY id DESC LIMIT 12')
        .all().map((row) => this.unpack(row))
    };
  }
}

module.exports = { ArenaRuntime };
