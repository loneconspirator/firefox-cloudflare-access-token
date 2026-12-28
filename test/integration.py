"""Drives a throwaway headless Firefox against a fake internet; never contacts Cloudflare.

  cd extension && zip -qr /tmp/ext.xpi . && cd ..
  uv run --with selenium python test/integration.py /tmp/ext.xpi
"""
import base64, hashlib, json, socketserver, ssl, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler
from selenium import webdriver
from selenium.webdriver.common.by import By

UUID = "11111111-2222-4333-8444-555555555555"
ID = "cloudflare-access-token@loneconspirator.github.io"
ACCOUNT = "a" * 32
seen, api, pages = [], [], []
PASSWORD = "correct horse battery"
rotations = 0

class Site(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def reply(self, body, kind="text/html", status=200):
        self.send_response(status); self.send_header("Content-Type", kind)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self): self.handle_any()
    def do_POST(self): self.handle_any()
    def handle_any(self):
        global rotations
        host = self.headers["Host"]
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if host == "api.cloudflare.com":
            api.append((self.command, self.path, self.headers["Authorization"], body))
            if self.path.endswith("/rotate"):
                rotations += 1
                result = {"client_id": "id.access", "client_secret": f"new{rotations}"}
            elif self.path.endswith("/refresh"): result = {"expires_at": "2031-05-05T00:00:00Z"}
            else: result = [{"id": "tok", "client_id": "id.access", "expires_at": "2030-01-01T12:00:00Z"}]
            return self.reply(json.dumps({"success": True, "errors": [], "result": result}).encode(), "application/json")
        if host == "loneconspirator.github.io":
            pages.append((self.command, self.path, body))
            return self.reply(b"<!doctype html><title>server</title><script>fetch('/pwned')</script><form><input type=password></form>", status=404)
        # Firefox makes requests of its own; only the test sites matter.
        if host.endswith(".example") and self.path != "/favicon.ico": seen.append((host, self.path, self.headers["CF-Access-Client-Secret"]))
        if self.headers.get("Upgrade", "").lower() == "websocket":
            accept = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
            self.send_response(101); self.send_header("Upgrade", "websocket"); self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept); self.end_headers(); self.close_connection = True; return
        self.reply(b"<!doctype html><title>t</title>hi")

tmp = tempfile.mkdtemp()
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test",
                "-keyout", f"{tmp}/k", "-out", f"{tmp}/c"], check=True, capture_output=True)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); tls.load_cert_chain(f"{tmp}/c", f"{tmp}/k")

class Proxy(socketserver.BaseRequestHandler):
    """Answers every CONNECT itself, so no request leaves this machine."""
    def handle(self):
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = self.request.recv(4096)
            if not chunk: return
            data += chunk
        if not data.startswith(b"CONNECT"):
            head = data.decode("latin1"); host = head.split("Host: ")[1].split("\r\n")[0]
            seen.append(("http:" + host, "", "LEAK" if "cf-access-client" in head.lower() else None))
            self.request.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi"); return
        self.request.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
        try: Site(tls.wrap_socket(self.request, server_side=True), self.client_address, self.server)
        except (ssl.SSLError, OSError): pass

class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True; allow_reuse_address = True
server = Server(("127.0.0.1", 0), Proxy); port = server.server_address[1]
threading.Thread(target=server.serve_forever, daemon=True).start()

options = webdriver.FirefoxOptions(); options.add_argument("-headless"); options.accept_insecure_certs = True
options.binary_location = "/Applications/Firefox.app/Contents/MacOS/firefox"
for key, value in {
    "extensions.webextensions.uuids": json.dumps({ID: UUID}), "extensions.webextOptionalPermissionPrompts": False,
    "network.proxy.type": 1, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": port,
    "network.proxy.http": "127.0.0.1", "network.proxy.http_port": port,
    "signon.rememberSignons": True, "dom.security.https_first": False, "dom.security.https_only_mode": False,
}.items(): options.set_preference(key, value)
d = webdriver.Firefox(options=options, service=webdriver.FirefoxService(service_args=["--allow-system-access"]))
d.set_page_load_timeout(20); d.set_script_timeout(20)
failed = []
def check(name, ok, detail=""):
    print("ok  " if ok else "FAIL", name, "" if ok else detail)
    if not ok: failed.append(name)
def last(host): return next((s for h, _, s in reversed(seen) if h == host), "never requested")
def visit(url):
    d.get(url); return last(url.split("/")[2])
def open_page(page):
    before = set(d.window_handles)
    with d.context("chrome"):
        d.execute_script("gBrowser.selectedTab=gBrowser.addTab(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})", f"moz-extension://{UUID}/{page}")
    time.sleep(1.5); d.switch_to.window((set(d.window_handles) - before).pop())
def text(id): return d.find_element(By.ID, id).text
def until(fn, seconds=10):
    end = time.time() + seconds
    while time.time() < end and not fn(): time.sleep(.1)
    return fn()
def disk():
    with d.context("chrome"):
        return d.execute_async_script("""const done=arguments[1];(async()=>{const {ExtensionStorageIDB}=ChromeUtils.importESModule("resource://gre/modules/ExtensionStorageIDB.sys.mjs");
          const ext=WebExtensionPolicy.getByID(arguments[0]).extension; const db=await ExtensionStorageIDB.open(ExtensionStorageIDB.getStoragePrincipal(ext)); return JSON.stringify(await db.get(null));})().then(done,e=>done("ERR "+e))""", ID)
def fill_password(*values):
    until(lambda: d.find_elements(By.ID, "form") and d.find_element(By.ID, "form").is_displayed())
    for id, value in zip(["password", "confirm"], values): d.find_element(By.ID, id).clear(); d.find_element(By.ID, id).send_keys(value)
    d.find_element(By.ID, "submit").click()
FETCH = "const done=arguments[1]; fetch(arguments[0],{mode:'no-cors'}).then(()=>done('ok'),e=>done(String(e)))"
SOCKET = "const done=arguments[1]; const w=new WebSocket(arguments[0]); w.onopen=()=>done('open'); w.onerror=()=>done('error')"
try:
    d.install_addon(sys.argv[1], temporary=True); time.sleep(1.5)
    main = d.window_handles[0]; d.switch_to.window(main)
    check("nothing sent before setup", visit("https://app.test.example/") is None)
    open_page("options.html"); settings = d.current_window_handle
    for id, value in {"clientId": "id.access", "clientSecret": "first", "accountId": ACCOUNT, "apiToken": "apikey",
                      "sites": "app.test.example\n*.wild.example\npath.example/admin"}.items():
        d.find_element(By.ID, id).send_keys(value)
    d.find_element(By.CSS_SELECTOR, "[type=submit]").click()
    until(lambda: d.current_url.startswith("https://loneconspirator"))
    until(lambda: d.find_element(By.ID, "form").is_displayed())
    check("nothing on disk before the password", "id.access" not in disk() and "sealed" not in disk(), disk())
    check("server's page replaced", d.title.startswith("Unlock") and not d.find_elements(By.TAG_NAME, "script"), d.title)
    fill_password("short", "short"); until(lambda: "at least" in text("message"))
    check("short password refused", "at least 12" in text("message"), text("message"))
    fill_password(PASSWORD, PASSWORD + "x"); check("mismatch refused", "do not match" in text("message"))
    fill_password(PASSWORD, PASSWORD)
    until(lambda: d.current_url.startswith("moz-extension") and text("message").startswith("Saved"))
    with d.context("chrome"):
        offered = until(lambda: d.execute_script("return !!window.PopupNotifications.getNotification('password', gBrowser.selectedBrowser)"), 3)
    print("info Firefox offered to save the password:", bool(offered))
    stored = disk()
    check("only ciphertext on disk", '"sealed"' in stored and not any(x in stored for x in ("first", "id.access", "apikey", ACCOUNT, PASSWORD)), stored)
    check("settings saved", text("message") == "Saved. Active on 3 sites.", text("message"))
    check("secret not shown again", d.find_element(By.ID, "clientSecret").get_property("value") == "")
    d.switch_to.window(main)
    check("sent to a site", visit("https://app.test.example/") == "first", seen[-3:])
    check("sent to a wildcard site", visit("https://a.wild.example/") == "first", seen[-3:])
    check("not sent to the wildcard's parent", visit("https://wild.example/") is None)
    check("sent under a path", visit("https://path.example/admin/x") == "first")
    check("not sent outside the path", visit("https://path.example/") is None)
    check("not sent over http", visit("http://app.test.example/") != "LEAK" and last("http:app.test.example") is None, seen[-3:])
    check("not sent to other sites", visit("https://evil.example/") is None)
    d.execute_async_script(FETCH, "https://app.test.example/csrf")
    check("not sent for another site's request", seen[-1] == ("app.test.example", "/csrf", None), seen[-1])
    visit("https://a.wild.example/"); d.execute_async_script(FETCH, "https://app.test.example/api")
    check("sent for own request", seen[-1] == ("app.test.example", "/api", "first"), seen[-1])
    result = d.execute_async_script(SOCKET, "wss://app.test.example/ws")
    check("sent for WebSockets", result == "open" and seen[-1] == ("app.test.example", "/ws", "first"), (result, seen[-1]))
    open_page("popup.html")
    until(lambda: text("sites") == "3")
    check("popup shows expiry", "2030" in text("expires"), text("expires"))
    before = disk()
    d.find_element(By.ID, "rotate").click(); start = time.time()
    until(lambda: text("message").startswith("Rotated"))
    check("rotated", "5 minutes" in text("message") and "2031" in text("expires"), text("message"))
    check("grace period requested", any(p.endswith("/tok/rotate") and b"previous_client_secret_expires_at" in b for _, p, _, b in api))
    check("api token used", all(a == "Bearer apikey" for *_, a, _ in api))
    d.find_element(By.ID, "rotate").click(); until(lambda: text("message").startswith("Just"))
    check("second rotation refused", rotations == 1 and "Just rotated" in text("message"))
    d.refresh(); d.switch_to.window(main)
    check("old secret kept at first", visit("https://app.test.example/") == "first")
    check("rotated secret encrypted on disk", disk() != before and "new1" not in disk(), disk())
    time.sleep(max(0, 62 - (time.time() - start)))
    check("new secret after a minute", visit("https://app.test.example/") == "new1", seen[-1])
    open_page("popup.html"); until(lambda: d.find_element(By.ID, "lock").is_displayed())
    d.find_element(By.ID, "lock").click(); until(lambda: d.find_element(By.ID, "unlock").is_displayed())
    check("popup shows locked", not d.find_element(By.ID, "rotate").is_displayed())
    d.switch_to.window(main); count = len(seen); d.get("https://app.test.example/deep?q=1")
    check("locked site opens the unlock page", d.current_url.startswith("https://loneconspirator") and len(seen) == count, d.current_url)
    check("destination not in the address", "deep" not in d.current_url)
    fill_password("wrong password!!"); until(lambda: "Wrong" in text("message"))
    check("wrong password refused", text("message") == "Wrong password.", text("message"))
    fill_password(PASSWORD); until(lambda: d.current_url == "https://app.test.example/deep?q=1")
    check("unlock returns to the site with the token", d.current_url.endswith("/deep?q=1") and seen[-1][2] == "new1", (d.current_url, seen[-1]))
    check("nothing reached the unlock page's server", all(m == "GET" and not b and p.endswith(("/unlock", "/favicon.ico")) for m, p, b in pages), pages)
    d.get("https://app.test.example/"); r = d.execute_async_script("const done=arguments[0]; const f=document.createElement('iframe'); f.src='https://loneconspirator.github.io/firefox-cloudflare-access-token/unlock'; f.onload=()=>done(1); document.body.append(f)")
    d.switch_to.frame(0); check("no form when framed", not d.find_elements(By.ID, "username")); d.switch_to.default_content()
    # change the password, then check that only the new one works
    open_page("options.html"); until(lambda: d.find_element(By.ID, "changePassword").is_displayed())
    d.find_element(By.ID, "changePassword").click(); until(lambda: d.current_url.startswith("https://loneconspirator"))
    fill_password(PASSWORD + " two", PASSWORD + " two"); until(lambda: d.current_url.startswith("moz-extension") and text("message").startswith("Saved"))
    check("password changed", text("message") == "Saved. Active on 3 sites.", text("message"))
    def lock():
        open_page("popup.html"); until(lambda: d.find_element(By.ID, "lock").is_displayed())
        d.find_element(By.ID, "lock").click(); until(lambda: d.find_element(By.ID, "unlock").is_displayed())
    lock(); field = d.find_element(By.ID, "password")
    field.send_keys(PASSWORD); field.submit(); until(lambda: "Wrong" in text("message"))
    check("old password refused", text("message") == "Wrong password.", text("message"))
    field.send_keys(PASSWORD + " two"); field.submit(); until(lambda: text("sites") == "3")
    unlocked = text("sites") == "3"; d.switch_to.window(main)
    check("popup unlocks with the new password", unlocked and visit("https://app.test.example/") == "new1", seen[-1])
    lock(); d.switch_to.window(main); d.get("https://app.test.example/skipped")
    until(lambda: d.find_element(By.ID, "skip").is_displayed()); d.find_element(By.ID, "skip").click()
    until(lambda: d.current_url.endswith("/skipped"))
    check("normal login still possible", seen[-1] == ("app.test.example", "/skipped", None), seen[-1])
    open_page("options.html"); until(lambda: d.find_element(By.ID, "erase").is_displayed())
    check("locked settings hide the form", not d.find_element(By.ID, "clientId").is_displayed())
    d.find_element(By.ID, "erase").click(); d.find_element(By.ID, "erase").click(); until(lambda: text("message") == "Erased.")
    check("erase leaves nothing on disk", disk() == "{}", disk())
finally:
    d.quit(); server.shutdown()
sys.exit(f"{len(failed)} failed" if failed else 0)
