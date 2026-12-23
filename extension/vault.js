// Encrypts the secrets with a password: PBKDF2-SHA256, then AES-256-GCM.
const ITERATIONS = 600_000;
const MIN_PASSWORD = 12;

const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function createLock(password) {
  if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await deriveKey(password, salt, ITERATIONS), salt: toBase64(salt), iterations: ITERATIONS };
}

async function seal({ key, salt, iterations }, secrets) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(secrets)));
  return { salt, iterations, iv: toBase64(iv), data: toBase64(data) };
}

async function unseal(sealed, password) {
  const { salt, iterations } = sealed;
  const key = await deriveKey(password, fromBase64(salt), iterations);
  let plain;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.data));
  } catch {
    throw new Error("Wrong password.");
  }
  return { lock: { key, salt, iterations }, secrets: JSON.parse(new TextDecoder().decode(plain)) };
}
