// A site is "app.example.com", "*.example.com" (subdomains only) or either with a path.
const SITE = /^(\*\.)?((?:[a-z0-9-]+\.)+[a-z0-9-]+)(\/\S*)?$/;

function parseSites(text) {
  const sites = [];
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const [, host, path] = raw.replace(/^https?:\/\//i, "").match(/^([^/]*)(.*)$/);
    const site = host.toLowerCase() + path.replace(/\/+$/, "");
    if (!SITE.test(site)) throw new Error(`Not a valid site: ${raw}`);
    if (!sites.includes(site)) sites.push(site);
  }
  return sites;
}

function hostMatches(site, hostname) {
  const [, wildcard, host] = site.match(SITE);
  return wildcard ? hostname.endsWith("." + host) : hostname === host;
}

function urlMatches(sites, url) {
  const { hostname, pathname } = new URL(url);
  return sites.some((site) => {
    const path = site.match(SITE)[3] ?? "";
    return hostMatches(site, hostname) && (pathname === path || pathname.startsWith(path + "/"));
  });
}

// Whether a page on this URL may trigger background requests that carry the token.
function trustedOrigin(sites, url) {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && sites.some((site) => hostMatches(site, hostname));
  } catch {
    return false;
  }
}

// "*" as the scheme is what makes Firefox include WebSockets.
function siteOrigins(sites) {
  return [...new Set(sites.map((site) => {
    const [, wildcard = "", host] = site.match(SITE);
    return `*://${wildcard}${host}/*`;
  }))];
}
