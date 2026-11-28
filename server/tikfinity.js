'use strict';

const { EventEmitter } = require('events');

const DEFAULT_URL = 'ws://localhost:21213/';
const RECONNECT_MS = 4000;

class TikFinityClient extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.manualStop = true;
    this.reconnectTimer = null;
    this.messageCount = 0;
    this.status = {
      state: 'offline',
      url: DEFAULT_URL,
      lastMessageAt: 0,
      lastError: '',
      messageCount: 0
    };
  }

  snapshot() {
    return { ...this.status, messageCount: this.messageCount };
  }

  setStatus(patch) {
    this.status = { ...this.status, ...patch, messageCount: this.messageCount };
    this.emit('status', this.snapshot());
  }

  connect() {
    if (typeof WebSocket !== 'function') {
      this.setStatus({
        state: 'error',
        lastError: 'Node.js не поддерживает WebSocket. Нужен Node 22 или новее.'
      });
      return;
    }

    this.manualStop = false;
    this.clearReconnect();
    this.closeSocket();
    this.openSocket();
  }

  disconnect() {
    this.manualStop = true;
    this.clearReconnect();
    this.closeSocket();
    this.setStatus({ state: 'offline', lastError: '' });
  }

  clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  closeSocket() {
    if (!this.ws) return;
    const socket = this.ws;
    this.ws = null;
    try { socket.close(); } catch {}
  }

  scheduleReconnect() {
    if (this.manualStop || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualStop) this.openSocket();
    }, RECONNECT_MS);
  }

  openSocket() {
    this.setStatus({
      state: 'connecting',
      lastError: ''
    });

    let socket;
    try {
      socket = new WebSocket(DEFAULT_URL);
    } catch {
      this.setStatus({ state: 'error', lastError: 'Не удалось открыть соединение с TikFinity.' });
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.addEventListener('open', () => {
      if (this.ws !== socket) return;
      this.setStatus({
        state: 'connected',
        lastError: ''
      });
    });

    socket.addEventListener('message', (event) => {
      if (this.ws !== socket) return;
      const wasQuiet = this.messageCount === 0;
      this.messageCount++;
      this.status.lastMessageAt = Date.now();
      if (wasQuiet) {
        this.setStatus({ state: 'connected', lastError: '' });
      }

      let parsed;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        this.emit('log', {
          level: 'warn',
          message: 'TikFinity прислал некорректное JSON-сообщение.'
        });
        return;
      }

      if (Array.isArray(parsed)) {
        for (const item of parsed) this.emit('raw', item);
      } else if (parsed && typeof parsed === 'object') {
        if (parsed.messages && Array.isArray(parsed.messages)) {
          for (const item of parsed.messages) this.emit('raw', item);
        } else {
          this.emit('raw', parsed);
        }
      }
    });

    socket.addEventListener('error', () => {
      if (this.ws !== socket) return;
      this.setStatus({
        state: 'error',
        lastError: 'Не удалось подключиться к TikFinity. TikFinity Desktop запущен?'
      });
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.manualStop) {
        this.setStatus({ state: 'offline' });
        return;
      }
      this.setStatus({
        state: 'reconnecting',
        lastError: this.status.lastError || 'Соединение закрыто',
        lastMessageAt: this.status.lastMessageAt
      });
      this.scheduleReconnect();
    });
  }
}

module.exports = { TikFinityClient, DEFAULT_URL };
