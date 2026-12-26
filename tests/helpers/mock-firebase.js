/**
 * Realistic in-memory Cloud Firestore + Firebase Auth test harness.
 * Simulates snapshots, FieldValue sentinels, queries, and transactions
 * strictly for isolated unit and API handler tests (never touches live DB).
 */

const SERVER_TS_SENTINEL = Object.freeze({ __hoaMockSentinel: 'serverTimestamp' });

export const MockFieldValue = {
  serverTimestamp() {
    return SERVER_TS_SENTINEL;
  },
  increment(delta) {
    return { __hoaMockSentinel: 'increment', delta: Number(delta) || 0 };
  }
};

function makeTimestamp(ms) {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1000000,
    toDate: () => new Date(ms),
    toMillis: () => ms
  };
}

function deepClone(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (val.__hoaMockSentinel) return val;
  if (typeof val.toMillis === 'function') return makeTimestamp(val.toMillis());
  if (Array.isArray(val)) return val.map(deepClone);
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = deepClone(v);
  }
  return out;
}

function applySentinels(existing, patch, nowMs) {
  const result = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === SERVER_TS_SENTINEL || v?.__hoaMockSentinel === 'serverTimestamp') {
      result[k] = makeTimestamp(nowMs);
    } else if (v?.__hoaMockSentinel === 'increment') {
      result[k] = (Number(existing?.[k]) || 0) + v.delta;
    } else if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.toMillis !== 'function') {
      result[k] = applySentinels(existing?.[k] || {}, v, nowMs);
    } else {
      result[k] = deepClone(v);
    }
  }
  return result;
}

function toComparable(val) {
  if (val && typeof val.toMillis === 'function') return val.toMillis();
  if (val instanceof Date) return val.getTime();
  return val;
}

function makeDocSnapshot(id, rawData, ref) {
  const exists = rawData !== undefined && rawData !== null;
  const cloned = exists ? deepClone(rawData) : undefined;
  return {
    id,
    exists,
    ref,
    data: () => (exists ? deepClone(cloned) : undefined)
  };
}

function makeQuerySnapshot(docs) {
  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: cb => docs.forEach(cb)
  };
}

export class MockFirestore {
  constructor(initialCollections = {}) {
    this._cols = new Map();
    this._versions = new Map();
    this._autoSeq = 1;
    this._clockMs = Date.UTC(2026, 11, 26, 10, 0, 0);

    for (const [colName, docsObj] of Object.entries(initialCollections)) {
      const colMap = new Map();
      for (const [docId, docData] of Object.entries(docsObj || {})) {
        colMap.set(docId, deepClone(docData));
        this._versions.set(`${colName}/${docId}`, 1);
      }
      this._cols.set(colName, colMap);
    }
  }

  _getVersion(path) {
    return this._versions.get(path) || 0;
  }

  _bumpVersion(path) {
    const next = this._getVersion(path) + 1;
    this._versions.set(path, next);
    return next;
  }

  _getColMap(name) {
    if (!this._cols.has(name)) this._cols.set(name, new Map());
    return this._cols.get(name);
  }

  _nextNow() {
    this._clockMs += 1000;
    return this._clockMs;
  }

  _applySetSync(colName, id, data, options = {}) {
    const col = this._getColMap(colName);
    const now = this._nextNow();
    const existing = col.get(id) || {};
    const resolved = applySentinels(existing, data, now);
    col.set(id, options?.merge ? { ...existing, ...resolved } : resolved);
    this._bumpVersion(`${colName}/${id}`);
  }

  _applyUpdateSync(colName, id, patch) {
    const col = this._getColMap(colName);
    if (!col.has(id)) throw new Error(`NOT_FOUND: ${colName}/${id}`);
    const existing = col.get(id);
    const resolved = applySentinels(existing, patch, this._nextNow());
    col.set(id, { ...existing, ...resolved });
    this._bumpVersion(`${colName}/${id}`);
  }

  _applyDeleteSync(colName, id) {
    this._getColMap(colName).delete(id);
    this._bumpVersion(`${colName}/${id}`);
  }

  _makeDocRef(colName, id) {
    const db = this;
    const path = `${colName}/${id}`;
    return {
      id,
      colName,
      path,
      async get() {
        const col = db._getColMap(colName);
        return makeDocSnapshot(id, col.get(id), this);
      },
      async set(data, options = {}) {
        db._applySetSync(colName, id, data, options);
      },
      async update(patch) {
        db._applyUpdateSync(colName, id, patch);
      },
      async delete() {
        db._applyDeleteSync(colName, id);
      }
    };
  }

  collection(colName) {
    const db = this;
    const makeQuery = (filters = [], orders = [], limitN = null) => ({
      where(field, op, value) {
        return makeQuery([...filters, { field, op, value }], orders, limitN);
      },
      orderBy(field, dir = 'asc') {
        return makeQuery(filters, [...orders, { field, dir }], limitN);
      },
      limit(n) {
        return makeQuery(filters, orders, Number(n));
      },
      async get() {
        const col = db._getColMap(colName);
        let rows = Array.from(col.entries()).map(([id, data]) => ({
          id,
          data,
          ref: db._makeDocRef(colName, id)
        }));

        for (const f of filters) {
          rows = rows.filter(r => {
            const actual = r.data?.[f.field];
            if (f.op === '==') return actual === f.value;
            if (f.op === '!=') return actual !== f.value;
            if (f.op === '>=') return toComparable(actual) >= toComparable(f.value);
            if (f.op === '<=') return toComparable(actual) <= toComparable(f.value);
            throw new Error(`Unsupported mock where op: ${f.op}`);
          });
        }

        for (let i = orders.length - 1; i >= 0; i--) {
          const { field, dir } = orders[i];
          rows.sort((a, b) => {
            const av = toComparable(a.data?.[field]) ?? 0;
            const bv = toComparable(b.data?.[field]) ?? 0;
            if (av === bv) return 0;
            return dir === 'desc' ? (av < bv ? 1 : -1) : av > bv ? 1 : -1;
          });
        }

        if (limitN !== null && Number.isFinite(limitN)) {
          rows = rows.slice(0, limitN);
        }

        return makeQuerySnapshot(rows.map(r => makeDocSnapshot(r.id, r.data, r.ref)));
      }
    });

    return {
      ...makeQuery(),
      doc(customId) {
        const id = customId || `auto_${db._autoSeq++}`;
        return db._makeDocRef(colName, id);
      },
      async add(data) {
        const id = `auto_${db._autoSeq++}`;
        const ref = db._makeDocRef(colName, id);
        await ref.set(data);
        return ref;
      }
    };
  }

  async runTransaction(fn) {
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const readVersions = new Map();
      const writes = [];
      let hasWritten = false;

      const tx = {
        get: async ref => {
          if (hasWritten) {
            throw new Error('Firestore transactions require all reads to be executed before all writes.');
          }
          // Yield a microtask so concurrent Promise.all transactions can legitimately race on reads
          await Promise.resolve();
          const snap = await ref.get();
          if (!readVersions.has(ref.path)) {
            readVersions.set(ref.path, this._getVersion(ref.path));
          }
          return snap;
        },
        set: (ref, data, opts = {}) => {
          hasWritten = true;
          writes.push({ op: 'set', ref, data, opts });
        },
        update: (ref, patch) => {
          hasWritten = true;
          writes.push({ op: 'update', ref, patch });
        },
        delete: ref => {
          hasWritten = true;
          writes.push({ op: 'delete', ref });
        }
      };

      const result = await fn(tx);

      // Atomic synchronous commit: check versions then apply all writes without yielding
      let conflict = false;
      for (const [docPath, expectedVersion] of readVersions.entries()) {
        if (this._getVersion(docPath) !== expectedVersion) {
          conflict = true;
          break;
        }
      }

      if (conflict) {
        if (attempt === maxAttempts) {
          throw new Error('ABORTED: Firestore transaction contention persisted across retries.');
        }
        await Promise.resolve();
        continue;
      }

      for (const w of writes) {
        if (w.op === 'set') this._applySetSync(w.ref.colName, w.ref.id, w.data, w.opts);
        else if (w.op === 'update') this._applyUpdateSync(w.ref.colName, w.ref.id, w.patch);
        else if (w.op === 'delete') this._applyDeleteSync(w.ref.colName, w.ref.id);
      }
      return result;
    }
  }

  dumpCollection(colName) {
    const col = this._getColMap(colName);
    return Object.fromEntries(Array.from(col.entries()).map(([k, v]) => [k, deepClone(v)]));
  }
}

export class MockAdminAuth {
  constructor(tokenMap = {}) {
    this._tokens = new Map(Object.entries(tokenMap));
  }

  async verifyIdToken(token) {
    if (token === 'expired-token') {
      const err = new Error('Firebase ID token has expired.');
      err.code = 'auth/id-token-expired';
      throw err;
    }
    const decoded = this._tokens.get(token);
    if (!decoded) {
      const err = new Error('Invalid ID token.');
      err.code = 'auth/argument-error';
      throw err;
    }
    return deepClone(decoded);
  }
}
