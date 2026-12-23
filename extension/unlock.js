// Content script for the unlock page.
const $ = (id) => document.getElementById(id);
const send = (message) => browser.runtime.sendMessage(message);

async function start() {
  // Never ask for a password on anything but the page this extension wrote.
  if (!document.querySelector("body[data-access-token-page]") || document.scripts.length) return;
  const { purpose, canSkip } = await send({ action: "unlockPage" });
  if (purpose === "none") {
    $("intro").textContent = "Nothing to unlock. You can close this tab.";
    return;
  }
  const create = purpose === "create";
  $("intro").textContent = create
    ? "Choose a password to encrypt the token on this computer. You enter it once each time Firefox starts. It cannot be recovered."
    : "Enter your password to use the token until Firefox closes.";
  $("submit").textContent = create ? "Encrypt and save" : "Unlock";
  $("password").autocomplete = create ? "new-password" : "current-password";
  $("confirmRow").hidden = !create;
  $("confirm").required = create;
  $("skip").hidden = !canSkip;
  $("form").hidden = false;
  $("password").focus();

  $("skip").addEventListener("click", () => send({ action: "skip" }));
  $("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (create && $("password").value !== $("confirm").value) {
      $("message").textContent = "The passwords do not match.";
      return;
    }
    $("submit").disabled = true;
    $("message").textContent = create ? "Encrypting…" : "Unlocking…";
    // On success the background moves this tab on.
    const reply = await send({ action: create ? "create" : "unlock", password: $("password").value });
    if (!reply.ok) $("message").textContent = reply.error;
    $("submit").disabled = false;
  });
}

start();
