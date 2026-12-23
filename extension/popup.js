const $ = (id) => document.getElementById(id);
const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "Unknown");
let missing = [];

async function send(action) {
  const reply = await browser.runtime.sendMessage({ action });
  $("unlock").hidden = !reply.locked;
  if (reply.locked) {
    for (const id of ["details", "rotate", "allow", "lock"]) $(id).hidden = true;
    $("password").focus();
  }
  if (!reply.ok) {
    $("message").textContent = reply.error;
    return null;
  }
  missing = reply.missing;
  $("message").textContent = "";
  $("details").hidden = false;
  browser.runtime.sendMessage({ action: "settings" }).then((s) => { $("lock").hidden = !s.stored; });
  $("sites").textContent = reply.sites.length;
  $("sites").title = reply.sites.join("\n");
  $("rotated").textContent = date(reply.rotatedAt);
  $("expires").textContent = date(reply.expiresAt);
  $("rotate").hidden = !reply.canRotate;
  $("allow").hidden = !missing.length;
  $("allow").textContent = `Allow access to ${missing.length} site${missing.length === 1 ? "" : "s"}`;
  return reply;
}

$("rotate").addEventListener("click", async () => {
  $("rotate").disabled = true;
  $("message").textContent = "Rotating…";
  const reply = await send("rotate");
  if (reply) {
    $("message").textContent = reply.grace
      ? "Rotated. The old token stops working in 5 minutes."
      : "Rotated. The old token no longer works.";
  }
  $("rotate").disabled = false;
});

$("allow").addEventListener("click", () => {
  browser.permissions.request({ origins: missing }).then(() => send("status"));
  window.close(); // the permission prompt opens behind the popup
});

$("unlock").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("message").textContent = "Unlocking…";
  const reply = await browser.runtime.sendMessage({ action: "unlock", password: $("password").value });
  $("password").value = "";
  if (reply.ok) await send("status");
  else $("message").textContent = reply.error;
});

$("manager").addEventListener("click", () => {
  browser.tabs.create({ url: UNLOCK_URL });
  window.close();
});

$("lock").addEventListener("click", async (event) => {
  event.preventDefault();
  await browser.runtime.sendMessage({ action: "lock" });
  await send("status");
});

$("settings").addEventListener("click", (event) => {
  event.preventDefault();
  browser.runtime.openOptionsPage();
  window.close();
});

send("reload");
