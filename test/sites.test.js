const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");

const context = vm.createContext({ URL });
vm.runInContext(readFileSync(`${__dirname}/../extension/sites.js`, "utf8"), context);
const { parseSites, urlMatches, trustedOrigin, siteOrigins } = context;
const plain = (value) => JSON.parse(JSON.stringify(value));

test("parseSites normalises and deduplicates", () => {
  assert.deepEqual(plain(parseSites("https://App.Example.com/\napp.example.com, *.x.org\ny.org/Admin/")),
    ["app.example.com", "*.x.org", "y.org/Admin"]);
});

test("parseSites rejects anything too broad or malformed", () => {
  for (const bad of ["*", "*.com", "com", "a.*.com", "http://", "user@x.com", "x.com:8443"]) {
    assert.throws(() => parseSites(bad), /Not a valid site/, bad);
  }
});

test("urlMatches respects host and path boundaries", () => {
  const sites = ["app.example.com", "*.x.org", "y.org/admin"];
  for (const url of ["https://app.example.com/", "https://a.b.x.org/q", "https://y.org/admin", "https://y.org/admin/1"]) {
    assert.equal(urlMatches(sites, url), true, url);
  }
  for (const url of ["https://app.example.com.evil.net/", "https://evilx.org/", "https://x.org/", "https://y.org/", "https://y.org/administrator"]) {
    assert.equal(urlMatches(sites, url), false, url);
  }
});

test("trustedOrigin needs https and a configured host", () => {
  assert.equal(trustedOrigin(["y.org/admin"], "https://y.org/"), true);
  for (const url of ["http://y.org/", "https://evil.net/", undefined, "null"]) {
    assert.equal(trustedOrigin(["y.org/admin"], url), false);
  }
});

test("siteOrigins gives one pattern per host", () => {
  assert.deepEqual(plain(siteOrigins(["y.org/a", "y.org/b", "*.x.org"])), ["*://y.org/*", "*://*.x.org/*"]);
});
