export class KernelEventBus {
  constructor() {
    this._listeners = new Map();
    this._history = [];
  }

  subscribe(eventType, handler) {
    if (!this._listeners.has(eventType)) {
      this._listeners.set(eventType, new Set());
    }
    this._listeners.get(eventType).add(handler);
    return () => this._listeners.get(eventType)?.delete(handler);
  }

  emit(eventType, payload) {
    const frozenEvent = Object.freeze({
      type: String(eventType),
      timestamp: new Date().toISOString(),
      payload: Object.freeze({ ...(payload || {}) }),
    });
    this._history.push(frozenEvent);
    const handlers = this._listeners.get(eventType);
    if (handlers) {
      for (const fn of handlers) {
        fn(frozenEvent);
      }
    }
    return frozenEvent;
  }

  history() {
    return Object.freeze([...this._history]);
  }
}
