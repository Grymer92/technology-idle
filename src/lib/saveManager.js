// ─── Config ──────────────────────────────────────────────────────────────────

const SAVE_VERSION      = 7;
const LOCAL_KEY         = 'bar-rush-save';
const LOCAL_INTERVAL_MS = 10_000;   // save to localStorage every 10s (if dirty)
const REMOTE_INTERVAL_MS = 60_000;  // sync to remote every 60s

// Set to your API endpoint, e.g. 'https://your-api.com/saves/me'
// POST to save, GET to load. Set null to disable remote saves.
export const REMOTE_URL = null;

// ─── Serialization ────────────────────────────────────────────────────────────

export function serialize(money, bars, totalEarned, rebirthMultiplier, rebirthExponent, ancestryPoints, ancestryUnlocked, ancestryRawEarned) {
  return {
    version:           SAVE_VERSION,
    savedAt:           Date.now(),
    totalEarned:       totalEarned       ?? 0,
    rebirthMultiplier: rebirthMultiplier ?? 1,
    rebirthExponent:   rebirthExponent   ?? 1.0,
    ancestryPoints:    ancestryPoints    ?? 0,
    ancestryUnlocked:  ancestryUnlocked  ?? false,
    ancestryRawEarned: ancestryRawEarned ?? 0,
    money,
    // Only persist the mutable fields — reward/color/etc come from BAR_DEFS
    bars: bars.map(b => ({
      speed:        b.speed,
      speedLevel:   b.speedLevel,
      costLevel:    b.costLevel,
      progress:     b.progress,
      value:        b.value,
      upgradeTier:  b.upgradeTier,
    })),
  };
}

export function deserialize(raw, barDefs) {
  if (!raw || raw.version !== SAVE_VERSION) return null;
  return {
    money:             raw.money             ?? 0,
    totalEarned:       raw.totalEarned       ?? 0,
    rebirthMultiplier: raw.rebirthMultiplier ?? 1,
    rebirthExponent:   raw.rebirthExponent   ?? 1.0,
    ancestryPoints:    raw.ancestryPoints    ?? 0,
    ancestryUnlocked:  raw.ancestryUnlocked  ?? false,
    ancestryRawEarned: raw.ancestryRawEarned ?? 0,
    bars: barDefs.map((def, i) => {
      const saved = raw.bars?.[i] ?? {};
      return {
        ...def,
        speed:        saved.speed        ?? 0,
        speedLevel:   saved.speedLevel   ?? 0,
        costLevel:    saved.costLevel    ?? 0,
        progress:     saved.progress     ?? 0,
        value:        saved.value        ?? 1.0,
        upgradeTier:  saved.upgradeTier  ?? 0,
      };
    }),
  };
}

// ─── localStorage layer ───────────────────────────────────────────────────────

function saveLocal(state) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(
      serialize(state.money, state.bars, state.totalEarned, state.rebirthMultiplier, state.rebirthExponent, state.ancestryPoints, state.ancestryUnlocked, state.ancestryRawEarned)
    ));
  } catch (e) {
    console.warn('[SaveManager] localStorage write failed:', e);
  }
}

function loadLocal(barDefs) {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY));
    return deserialize(raw, barDefs);
  } catch {
    return null;
  }
}

// ─── Remote layer ─────────────────────────────────────────────────────────────

async function saveRemote(state) {
  if (!REMOTE_URL) return;
  try {
    const res = await fetch(REMOTE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(serialize(state.money, state.bars, state.totalEarned, state.rebirthMultiplier, state.rebirthExponent, state.ancestryPoints, state.ancestryUnlocked, state.ancestryRawEarned)),
    });
    if (!res.ok) console.warn('[SaveManager] Remote save returned', res.status);
  } catch (e) {
    console.warn('[SaveManager] Remote save failed:', e);
  }
}

// sendBeacon is used on beforeunload — fetch gets killed mid-flight, beacon survives
function beaconRemote(state) {
  if (!REMOTE_URL || !navigator.sendBeacon) return;
  const blob = new Blob([JSON.stringify(
    serialize(state.money, state.bars, state.totalEarned, state.rebirthMultiplier, state.rebirthExponent, state.ancestryPoints, state.ancestryUnlocked, state.ancestryRawEarned)
  )], { type: 'application/json' });
  navigator.sendBeacon(REMOTE_URL, blob);
}

async function loadRemote(barDefs) {
  if (!REMOTE_URL) return null;
  try {
    const res = await fetch(REMOTE_URL);
    if (!res.ok) return null;
    const raw = await res.json();
    // Pick the newer save between remote and local
    const local = loadLocal(barDefs);
    if (local && local.savedAt > (raw.savedAt ?? 0)) return local;
    return deserialize(raw, barDefs);
  } catch {
    return null;
  }
}

// ─── SaveManager class ────────────────────────────────────────────────────────

export class SaveManager {
  #getState   = null;
  #barDefs    = null;
  #isDirty    = false;
  #localTimer = null;
  #remoteTimer = null;
  #onVisibility = null;
  #onUnload     = null;

  /**
   * @param {object} opts
   * @param {() => { money: number, bars: object[] }} opts.getState  - snapshot callback
   * @param {object[]} opts.barDefs  - the static BAR_DEFS array for deserialization
   */
  init({ getState, barDefs }) {
    this.#getState = getState;
    this.#barDefs  = barDefs;

    this.#localTimer  = setInterval(() => this.#flushLocal(),  LOCAL_INTERVAL_MS);
    this.#remoteTimer = setInterval(() => this.#flushRemote(), REMOTE_INTERVAL_MS);

    this.#onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        saveLocal(this.#getState());
        this.#flushRemote();
      }
    };

    this.#onUnload = () => {
      const state = this.#getState();
      saveLocal(state);    // sync, fine on unload
      beaconRemote(state); // async-safe beacon
    };

    document.addEventListener('visibilitychange', this.#onVisibility);
    window.addEventListener('beforeunload', this.#onUnload);
  }

  destroy() {
    clearInterval(this.#localTimer);
    clearInterval(this.#remoteTimer);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    window.removeEventListener('beforeunload', this.#onUnload);
  }

  /** Call whenever state mutates (e.g. on purchase) */
  markDirty() {
    this.#isDirty = true;
  }

  /** Immediately write to localStorage — use after purchases */
  saveLocalNow() {
    saveLocal(this.#getState());
    this.#isDirty = false;
  }

  /** Try remote first, fall back to localStorage, fall back to null */
  async load() {
    const remote = await loadRemote(this.#barDefs);
    if (remote) return remote;
    return loadLocal(this.#barDefs);
  }

  // ── Private ──────────────────────────────────────────────────────────────

  #flushLocal() {
    if (!this.#isDirty) return;
    this.saveLocalNow();
  }

  #flushRemote() {
    if (!this.#getState) return;
    saveRemote(this.#getState()); // fire and forget
  }
}
