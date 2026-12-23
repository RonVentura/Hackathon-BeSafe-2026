"use strict";

let dbPromise = null;

function openDatabase() {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable"));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    let request;
    try {
      request = indexedDB.open("besafe", 1);
    } catch (error) {
      dbPromise = null;
      reject(error);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      let store;
      if (!db.objectStoreNames.contains("decisions")) {
        store = db.createObjectStore("decisions", { keyPath: "key" });
      } else {
        store = request.transaction.objectStore("decisions");
      }
      if (!store.indexNames.contains("savedAt")) {
        store.createIndex("savedAt", "savedAt", { unique: false });
      }
    };
    request.onerror = () => {
      settled = true;
      dbPromise = null;
      reject(request.error || new Error("Could not open IndexedDB"));
    };
    request.onblocked = () => {
      settled = true;
      dbPromise = null;
      reject(new Error("IndexedDB open request was blocked"));
    };
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        dbPromise = null;
        db.close();
      };
      resolve(db);
    };
  });

  return dbPromise;
}

function validKey(key) {
  return typeof key === "string" && key.length > 0;
}

async function get(key) {
  if (!validKey(key)) throw new TypeError("Decision key must be a non-empty string");
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("decisions", "readonly");
    const request = tx.objectStore("decisions").get(key);
    tx.oncomplete = () => resolve(request.result ?? null);
    tx.onerror = () => reject(tx.error || request.error || new Error("Could not read decision"));
    tx.onabort = () => reject(tx.error || new Error("Decision read was aborted"));
  });
}

async function save(key, result, source) {
  if (!validKey(key)) throw new TypeError("Decision key must be a non-empty string");
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("decisions", "readwrite");
    tx.objectStore("decisions").put({
      key,
      result,
      savedAt: Date.now(),
      site: source?.site ?? null,
      conversationId: source?.conversationId ?? null
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not save decision"));
    tx.onabort = () => reject(tx.error || new Error("Decision save was aborted"));
  });
}

// Returns every decision saved at or after the given time (milliseconds).
async function getSince(startTime) {
  if (typeof startTime !== "number" || !Number.isFinite(startTime)) {
    throw new RangeError("startTime must be a finite number");
  }
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("decisions", "readonly");
    const index = tx.objectStore("decisions").index("savedAt");
    const request = index.getAll(IDBKeyRange.lowerBound(startTime));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error || request.error || new Error("Could not read decisions"));
    tx.onabort = () => reject(tx.error || new Error("Decisions read was aborted"));
  });
}

async function deleteOlderThan(maxAgeMs) {
  if (typeof maxAgeMs !== "number" || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new RangeError("maxAgeMs must be a positive finite number");
  }
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("decisions", "readwrite");
    const range = IDBKeyRange.upperBound(Date.now() - maxAgeMs);
    const index = tx.objectStore("decisions").index("savedAt");
    const request = index.openCursor(range);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Could not delete old decisions"));
    tx.onabort = () => reject(tx.error || new Error("Decision cleanup was aborted"));
  });
}

const decisionStore = Object.freeze({ get, save, getSince, deleteOlderThan });
globalThis.decisionStore = decisionStore;
if (typeof module !== "undefined" && module.exports) {
  module.exports = decisionStore;
}
