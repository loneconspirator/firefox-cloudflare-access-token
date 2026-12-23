// The password form needs an https address, because password managers cannot work
// inside another extension's pages. Everything the server sends for this address is
// thrown away and replaced with the page below, which can run no scripts of its own.
const UNLOCK_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const UNLOCK_HTML = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Unlock Cloudflare Access token</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.45 system-ui; max-width: 340px; margin: 15vh auto; padding: 0 20px; }
  h1 { font-size: 20px; }
  label { display: block; margin: 0 0 12px; }
  input, button { font: inherit; box-sizing: border-box; width: 100%; padding: 8px; }
  input { margin-top: 4px; }
  button { margin-top: 4px; }
  [hidden] { display: none; }
  p { overflow-wrap: anywhere; }
</style>
<body data-access-token-page>
<h1 id="title">Cloudflare Access token</h1>
<p id="intro">Loading…</p>
<form id="form" method="post" hidden>
  <input id="username" name="username" autocomplete="username" value="Cloudflare Access token" readonly hidden>
  <label>Password <input id="password" name="password" type="password" required></label>
  <label id="confirmRow" hidden>Repeat password <input id="confirm" type="password" autocomplete="new-password"></label>
  <button id="submit" type="submit">Unlock</button>
  <button id="skip" type="button" hidden>Use the normal login instead</button>
</form>
<p id="message" role="status"></p>
</body>
</html>`;

const unlockFilter = { urls: [`${UNLOCK_URL}*`], types: ["main_frame"] };

browser.webRequest.onBeforeRequest.addListener(({ requestId }) => {
  const filter = browser.webRequest.filterResponseData(requestId);
  filter.onstart = () => {
    filter.write(new TextEncoder().encode(UNLOCK_HTML));
    filter.close();
  };
}, unlockFilter, ["blocking"]);

browser.webRequest.onHeadersReceived.addListener(() => ({
  responseHeaders: [
    { name: "Content-Type", value: "text/html; charset=utf-8" },
    { name: "Content-Security-Policy", value: UNLOCK_CSP },
    { name: "Cache-Control", value: "no-store" },
    { name: "Referrer-Policy", value: "no-referrer" },
    { name: "Link", value: "" },
    { name: "Refresh", value: "" },
  ],
}), unlockFilter, ["blocking", "responseHeaders"]);
