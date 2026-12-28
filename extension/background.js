const HELPER = "cloudflare_access_token";
const API = "https://api.cloudflare.com/client/v4";
const GRACE_MS = 5 * 60_000; // how long Cloudflare keeps accepting the old secret
const SWITCH_MS = 60_000; // when we start sending the new one
const HELPER_TIMEOUT_MS = 10_000;
const RETRY_MS = 10_000;

let state = null; // { clientId, clientSecret, sites, rotatedAt, expiresAt, canRotate }
let pending = null;
let failure = null; // { error, until }
let switchTimer = null; // set while rotated but still sending the old secret
let rotating = false;

let vault = null; // { lock, secrets } once unlocked; memory only
let draft = null; // settings waiting for a new password; memory only
let skipUnlock = false; // the user chose the normal login until Firefox restarts
const returnTo = new Map(); // tab id -> where to go after the unlock page

// --- Token kept by the helper on this computer

async function askHelper(action) {
  if (!browser.runtime.sendNativeMessage) throw new Error("Allow the helper in settings first.");
  let reply;
  try {
    reply = await browser.runtime.sendNativeMessage(HELPER, { action });
  } catch (error) {
    throw new Error(`Firefox could not start the helper (${error.message}).`);
  }
  if (!reply.ok) throw new Error(reply.error);
  return {
    clientId: reply.client_id,
    clientSecret: reply.client_secret,
    sites: reply.sites,
    rotatedAt: reply.rotated_at,
    expiresAt: reply.expires_at,
    grace: reply.grace,
    helperPath: reply.helper_path,
    canRotate: true,
  };
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("The helper did not answer.")), ms)),
  ]);
}

// --- Token kept in this extension. Stored: { mode, sites, rotatedAt, expiresAt, sealed }.
// clientId, clientSecret, accountId and apiToken exist on disk only inside `sealed`.

async function fromVault() {
  const { sites, rotatedAt, expiresAt } = await browser.storage.local.get();
  const { clientId, clientSecret, apiToken } = vault.secrets;
  return { clientId, clientSecret, sites, rotatedAt, expiresAt, canRotate: Boolean(apiToken) };
}

async function saveVault(target, secrets, plain) {
  const sealed = await seal(target.lock, secrets);
  await browser.storage.local.set({ ...plain, sealed });
  target.secrets = secrets;
}

class LockedError extends Error {
  constructor() { super("Locked. Enter your password to use the token."); this.locked = true; }
}

async function cloudflare({ accountId, apiToken }, method, path, body) {
  const response = await fetch(`${API}/accounts/${accountId}/access/service_tokens${path}`, {
    method,
    credentials: "omit",
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    const reason = data.errors?.map((e) => e.message).join(", ") || "no details";
    const error = new Error(`Cloudflare API ${response.status}: ${reason}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function findToken(settings) {
  for (let page = 1; ; page++) {
    const { result, result_info: info } = await cloudflare(settings, "GET", `?per_page=50&page=${page}`);
    const token = result.find((t) => t.client_id === settings.clientId);
    if (token) return token;
    if (page >= (info?.total_pages ?? 1)) {
      throw new Error("No service token with this client ID in that Cloudflare account.");
    }
  }
}

async function rotateStored() {
  const target = vault; // stays usable if the user locks meanwhile
  const settings = target.secrets;
  const { id } = await findToken(settings);
  let grace = true;
  let rotated;
  try {
    const until = new Date(Date.now() + GRACE_MS).toISOString().replace(/\.\d+Z$/, "Z");
    rotated = await cloudflare(settings, "POST", `/${id}/rotate`, { previous_client_secret_expires_at: until });
  } catch (error) {
    // Cloudflare allows no grace period for a secret reported as leaked.
    if (error.status !== 400) throw error;
    grace = false;
    rotated = await cloudflare(settings, "POST", `/${id}/rotate`, {});
  }
  // Save first: the new secret is shown only once.
  await saveVault(target, { ...settings, clientSecret: rotated.result.client_secret },
    { rotatedAt: new Date().toISOString() });
  try {
    const { result } = await cloudflare(settings, "POST", `/${id}/refresh`);
    await browser.storage.local.set({ expiresAt: result.expires_at });
  } catch (error) {
    console.error("Rotated, but could not extend the expiry:", error.message);
  }
  if (!vault) throw new LockedError();
  return { ...await fromVault(), grace };
}

// --- Current credentials

async function read() {
  const settings = await browser.storage.local.get();
  if (settings.mode === "helper") return withTimeout(askHelper("get"), HELPER_TIMEOUT_MS);
  if (!settings.sealed) throw new Error("Not set up yet.");
  if (!vault) throw new LockedError();
  return fromVault();
}

function load() {
  if (state) return Promise.resolve(state);
  if (failure && Date.now() < failure.until) return Promise.reject(failure.error);
  pending ??= read()
    .then((creds) => (state = creds))
    .catch((error) => {
      if (!error.locked) failure = { error, until: Date.now() + RETRY_MS };
      throw error;
    })
    .finally(() => { pending = null; });
  return pending;
}

function forget() {
  clearTimeout(switchTimer);
  switchTimer = null;
  state = null;
  pending = null;
  failure = null;
}

// Cloudflare needs a few seconds to accept a new secret everywhere, so stay on
// the old one for a minute while its grace period runs.
async function rotate() {
  if (rotating || switchTimer) throw new Error("Just rotated. Try again in a minute.");
  rotating = true;
  draft = null; // it would hold the old secret
  try {
    const old = await load();
    const { mode } = await browser.storage.local.get("mode");
    const fresh = await (mode === "helper" ? askHelper("rotate") : rotateStored());
    if (fresh.grace) {
      state = { ...fresh, clientSecret: old.clientSecret };
      switchTimer = setTimeout(() => { state = fresh; switchTimer = null; }, SWITCH_MS);
    } else {
      state = fresh;
    }
    return fresh;
  } finally {
    rotating = false;
  }
}

// --- Requests. Plain http is never matched, so the secret is never sent in the clear.

// Opening a site while locked goes through the unlock page first.
browser.webRequest.onBeforeRequest.addListener(
  async ({ method, tabId, url }) => {
    if (vault || skipUnlock || method !== "GET" || tabId < 0) return {};
    const { mode, sealed, sites } = await browser.storage.local.get(["mode", "sealed", "sites"]);
    if (mode === "helper" || !sealed || !urlMatches(sites, url)) return {};
    returnTo.set(tabId, url);
    return { redirectUrl: UNLOCK_URL };
  },
  { urls: ["https://*/*"], types: ["main_frame"] },
  ["blocking"],
);

browser.tabs.onRemoved.addListener((tabId) => returnTo.delete(tabId));

browser.webRequest.onBeforeSendHeaders.addListener(
  async (details) => {
    let creds;
    try {
      creds = await load();
    } catch (error) {
      if (!error.locked) console.error("Cloudflare Access token:", error.message);
      return {}; // falls back to the normal login page
    }
    if (!urlMatches(creds.sites, details.url)) return {};
    // Other sites must not be able to make signed-in background requests.
    if (details.type !== "main_frame"
        && !trustedOrigin(creds.sites, details.originUrl ?? details.documentUrl)) return {};
    const requestHeaders = details.requestHeaders.filter((h) => !/^cf-access-client-/i.test(h.name));
    requestHeaders.push(
      { name: "CF-Access-Client-Id", value: creds.clientId },
      { name: "CF-Access-Client-Secret", value: creds.clientSecret },
    );
    return { requestHeaders };
  },
  { urls: ["https://*/*", "wss://*/*"] },
  ["blocking", "requestHeaders"],
);

// --- Popup and settings

async function missingOrigins(sites) {
  const origins = siteOrigins(sites);
  const granted = await Promise.all(origins.map((o) => browser.permissions.contains({ origins: [o] })));
  return origins.filter((_, i) => !granted[i]);
}

const OPTIONS_URL = browser.runtime.getURL("options.html");

async function describe(creds) {
  const { sites, rotatedAt, expiresAt, canRotate, grace, helperPath } = creds;
  return { sites, rotatedAt, expiresAt, canRotate, grace, helperPath, missing: await missingOrigins(sites) };
}

// Use the current settings now, and check the API token if there is one.
async function activate() {
  forget();
  if (vault?.secrets.apiToken) {
    const { expires_at: expiresAt } = await findToken(vault.secrets);
    await browser.storage.local.set({ expiresAt });
  }
  return describe(await load());
}

function leaveUnlockPage(sender) {
  if (!sender.url.startsWith(UNLOCK_URL)) return;
  const url = returnTo.get(sender.tab.id) ?? OPTIONS_URL;
  returnTo.delete(sender.tab.id);
  browser.tabs.update(sender.tab.id, { url });
}

// Allowed from the unlock page, which has a web address.
const unlockActions = {
  unlockPage: async (_, sender) => {
    const { mode, sealed } = await browser.storage.local.get(["mode", "sealed"]);
    const locked = mode !== "helper" && sealed && !vault;
    const target = returnTo.get(sender.tab.id);
    return {
      purpose: draft ? "create" : locked ? "unlock" : "none",
      canSkip: !draft && Boolean(target) && target !== OPTIONS_URL,
    };
  },
  unlock: async ({ password }, sender) => {
    const { sealed } = await browser.storage.local.get("sealed");
    if (!sealed) throw new Error("Not set up yet.");
    vault = await unseal(sealed, password);
    forget();
    leaveUnlockPage(sender);
  },
  create: async ({ password }, sender) => {
    if (!draft) throw new Error("Nothing to save. Start again from the settings.");
    const { secrets, plain } = draft;
    const target = { lock: await createLock(password), secrets };
    await saveVault(target, secrets, plain);
    vault = target;
    draft = null;
    forget();
    leaveUnlockPage(sender);
  },
  skip: async (_, sender) => {
    skipUnlock = true;
    leaveUnlockPage(sender);
  },
};

// Allowed only from the popup and settings.
const ownActions = {
  status: async () => describe(await load()),
  rotate: async () => describe(await rotate()),
  // Re-read the settings or the helper's site list.
  reload: async () => {
    if (!switchTimer && !rotating) forget();
    return describe(await load());
  },
  activate,
  lock: async () => { forget(); vault = null; draft = null; skipUnlock = false; },
  // What the settings page may show. Never includes the secrets.
  settings: async () => {
    const { mode, sealed, sites } = await browser.storage.local.get();
    const { clientId, accountId, apiToken } = vault?.secrets ?? {};
    return {
      mode, sites, clientId, accountId,
      stored: Boolean(sealed), locked: Boolean(sealed) && !vault, hasApiToken: Boolean(apiToken),
    };
  },
  useHelper: async () => {
    forget();
    vault = draft = null;
    await browser.storage.local.clear(); // leave no secrets behind
    await browser.storage.local.set({ mode: "helper" });
    return activate();
  },
  save: async ({ settings, forgetApi }) => {
    if (rotating) throw new Error("Wait for the rotation to finish.");
    const { sealed } = await browser.storage.local.get("sealed");
    if (sealed && !vault) throw new LockedError();
    const old = vault?.secrets ?? {};
    const secrets = {
      clientId: settings.clientId,
      clientSecret: settings.clientSecret || old.clientSecret,
      accountId: settings.accountId,
      apiToken: forgetApi ? "" : settings.apiToken || old.apiToken || "",
    };
    if (!secrets.clientSecret) throw new Error("Enter the client secret.");
    if (secrets.apiToken && !secrets.accountId) throw new Error("Rotation needs the account ID too.");
    const plain = { mode: "standalone", sites: settings.sites };
    if (secrets.clientId !== old.clientId || secrets.clientSecret !== old.clientSecret) {
      Object.assign(plain, { rotatedAt: null, expiresAt: null });
    }
    if (!vault) {
      draft = { secrets, plain };
      return { needsPassword: true };
    }
    await saveVault(vault, secrets, plain);
    return activate();
  },
  changePassword: async () => {
    if (!vault) throw new LockedError();
    draft = { secrets: vault.secrets, plain: {} };
  },
  erase: async () => {
    forget();
    vault = draft = null;
    await browser.storage.local.clear();
  },
};

browser.runtime.onMessage.addListener(async (message, sender) => {
  const own = sender.url.startsWith(browser.runtime.getURL(""));
  const allowed = own ? { ...unlockActions, ...ownActions } : unlockActions;
  try {
    if (!own && !sender.url.startsWith(UNLOCK_URL)) throw new Error("Not allowed.");
    if (!Object.hasOwn(allowed, message.action)) throw new Error("Not allowed.");
    return { ok: true, ...await allowed[message.action](message, sender) };
  } catch (error) {
    return { ok: false, error: error.message, locked: Boolean(error.locked) };
  }
});

browser.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") browser.runtime.openOptionsPage();
});
