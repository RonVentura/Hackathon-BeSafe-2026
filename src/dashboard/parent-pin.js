// A simple parent PIN. It stops a casual look at the dashboard, but it is not
// strong security: anyone who controls this browser can get around it.
function createParentPin(storage) {
  const storageKey = "besafeParentPin";

  const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const fromHex = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));

  function isValid(pin) {
    return typeof pin === "string" && /^[0-9]{4}$/.test(pin);
  }

  // The PIN itself is never saved, only a value calculated from it (a hash).
  // The random salt makes the same PIN give a different hash on each computer.
  async function hash(pin, salt) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: 200000 }, key, 256
    );
    return toHex(new Uint8Array(bits));
  }

  async function read() {
    return (await storage.get(storageKey))[storageKey] ?? null;
  }

  return Object.freeze({
    isValid,

    async isSet() {
      return (await read()) !== null;
    },

    async create(pin) {
      if (!isValid(pin)) throw new TypeError("PIN must be four digits");
      if (await read()) throw new Error("PIN already exists");
      const salt = crypto.getRandomValues(new Uint8Array(16));
      await storage.set({ [storageKey]: { salt: toHex(salt), hash: await hash(pin, salt) } });
    },

    async matches(pin) {
      const saved = await read();
      if (!saved || !isValid(pin)) return false;
      return await hash(pin, fromHex(saved.salt)) === saved.hash;
    }
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createParentPin };
}
