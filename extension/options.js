const $ = (id) => document.getElementById(id);
const form = $("form");
const send = (action, extra) => browser.runtime.sendMessage({ action, ...extra });
const plural = (n) => `${n} site${n === 1 ? "" : "s"}`;
let saved = {};
let missing = [];

function showMode() {
  const helper = form.mode.value === "helper";
  const locked = !helper && saved.locked;
  $("locked").hidden = !locked;
  $("helper").hidden = !helper;
  $("standalone").hidden = helper || locked;
  for (const field of $("standalone").querySelectorAll("input, textarea")) field.disabled = helper || locked;
  $("save").hidden = locked;
  $("changePassword").hidden = helper || locked || !saved.stored;
  $("erase").hidden = helper || !saved.stored;
}

async function render() {
  saved = await send("settings");
  form.mode.value = saved.mode ?? "standalone";
  $("clientId").value = saved.clientId ?? "";
  $("sites").value = (saved.sites ?? []).join("\n");
  $("accountId").value = saved.accountId ?? "";
  $("clientSecret").value = $("apiToken").value = "";
  $("clientSecret").placeholder = saved.stored ? "Saved. Leave blank to keep it." : "";
  $("apiToken").placeholder = saved.hasApiToken ? "Saved. Leave blank to keep it." : "";
  $("clientSecret").required = !saved.stored;
  $("forgetApi").checked = false;
  $("forgetRow").hidden = !saved.hasApiToken;
  showMode();
}

function show(reply) {
  missing = reply.ok ? reply.missing : [];
  $("helperPath").textContent = reply.helperPath ?? "";
  $("helperFound").hidden = !reply.helperPath;
  $("helperMissing").hidden = Boolean(reply.helperPath);
  $("allow").hidden = !missing.length;
  $("allow").textContent = `Allow access to ${plural(missing.length)}`;
  if (!reply.ok) $("message").textContent = `Saved, but there is a problem: ${reply.error}`;
  else if (missing.length) $("message").textContent = "Saved. Firefox still needs your permission for these sites.";
  else $("message").textContent = `Saved. Active on ${plural(reply.sites.length)}.`;
}

form.addEventListener("change", showMode);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    // Permission requests must come before any await, while this still counts as a click.
    if (form.mode.value === "helper") {
      if (!await browser.permissions.request({ permissions: ["nativeMessaging"] })) {
        throw new Error("Not saved: the helper needs that permission.");
      }
      const reply = await send("useHelper");
      await render();
      show(reply);
      return;
    }
    const settings = {
      clientId: $("clientId").value.trim(),
      clientSecret: $("clientSecret").value.trim(),
      sites: parseSites($("sites").value),
      accountId: $("accountId").value.trim().toLowerCase(),
      apiToken: $("apiToken").value.trim(),
    };
    const usesApi = settings.apiToken || (saved.hasApiToken && !$("forgetApi").checked);
    await browser.permissions.request({
      origins: [...siteOrigins(settings.sites), ...(usesApi ? ["*://api.cloudflare.com/*"] : [])],
    });
    $("message").textContent = "Checking…";
    const reply = await send("save", { settings, forgetApi: $("forgetApi").checked });
    if (reply.needsPassword) {
      location.href = UNLOCK_URL; // comes back here once the password is set
      return;
    }
    if (!reply.ok && !(await send("settings")).stored) throw new Error(reply.error);
    await render();
    show(reply);
  } catch (error) {
    $("message").textContent = error.message;
  }
});

$("allow").addEventListener("click", async () => {
  await browser.permissions.request({ origins: missing });
  show(await send("status"));
});

$("unlock").addEventListener("click", () => { location.href = UNLOCK_URL; });

$("changePassword").addEventListener("click", async () => {
  const reply = await send("changePassword");
  if (reply.ok) location.href = UNLOCK_URL;
  else $("message").textContent = reply.error;
});

$("erase").addEventListener("click", async () => {
  if ($("erase").dataset.sure) {
    await send("erase");
    delete $("erase").dataset.sure;
    $("erase").textContent = "Erase saved token";
    await render();
    $("message").textContent = "Erased.";
  } else {
    $("erase").dataset.sure = "1";
    $("erase").textContent = "Click again to erase";
  }
});

render().then(async () => {
  if (saved.mode === "helper" || (saved.stored && !saved.locked)) show(await send("activate"));
});
