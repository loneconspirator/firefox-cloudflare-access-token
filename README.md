# Service Token Sign-in for Cloudflare Access

A Firefox extension that skips the Cloudflare Access login page on your own sites. It sends a [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) with requests to the sites you list, and can rotate that token in one click.

Not affiliated with Cloudflare.

## Install

Download the `.xpi` from [Releases](https://github.com/loneconspirator/firefox-cloudflare-access-token/releases) and open it in Firefox 140 or later. Updates install automatically.

## Set up

1. In Cloudflare Zero Trust, create a service token.
2. On each Access application, add a policy with the action **Service Auth** that includes the token. Keep your login policy for other browsers.
3. In the extension's settings, enter the client ID, client secret and sites: `app.example.com`, `*.example.com` (subdomains only) or `example.com/admin`.
4. Choose a password of at least 12 characters, ideally a random one from your password manager. The token is encrypted with it, and it cannot be recovered.
5. Optional, for one-click rotation: add your account ID and a Cloudflare API token that can edit Access service tokens.

## Security

- **Anyone holding the token gets past Access** on every application that accepts it. The applications' own logins still apply.
- The client ID, client secret, account ID and API token are **only ever stored encrypted**, with a key derived from your password (PBKDF2-SHA256 with 600,000 iterations, then AES-256-GCM). The site list and dates are not encrypted.
- While unlocked, the secrets are in Firefox's memory. Encryption does not protect against malware running as you while Firefox is unlocked, or a weak password.
- The optional API token can change every service token in the account. Give it only that permission.
- The token is sent only to listed sites, only over HTTPS, and only for pages you open or requests made by listed sites.
- The extension contacts your sites and, for rotation, `api.cloudflare.com`. Nothing goes to the developer.
- Service tokens carry no email address, so applications that identify you by the Access email will not recognise you.

## Unlocking

The first time you open one of your sites after starting Firefox, you are asked for the password and then sent on to the site. You can choose the normal Cloudflare login instead, or unlock from the toolbar popup.

The unlock page is at `https://loneconspirator.github.io/firefox-cloudflare-access-token/unlock`. It needs a web address because password managers cannot fill in another extension's pages. The extension discards whatever the server sends for that address and substitutes its own page, which is not allowed to run scripts or submit anywhere. The password goes only to the extension. Opening the page does make a plain request to GitHub.

As with any web page, other extensions with access to all sites can read what you type there. If that concerns you, use the popup.

## Rotation

The old secret keeps working for five minutes. Cloudflare can take several seconds to accept a new one, so the extension switches after a minute. Rotating also resets the token's expiry.

## Keychain helper (macOS, optional)

The helper keeps the secret in the Keychain, so there is no password to enter, and adds the policy to your applications for you.

```sh
native/access_token_helper.py setup --account ACCOUNT_ID --zone example.com
```

It asks for an API token that can edit Access service tokens and Access applications and policies, lists the applications it will change, and asks before changing them. Then choose the helper in the extension's settings. After adding an Access application, run `native/access_token_helper.py sync` and open the popup. If you move this folder, run `setup` again.

By default the token goes only to the applications found. To allow a whole domain once instead, add `--site '*.example.com'` to `setup`. New applications then need only `sync`, but every subdomain receives the token, including ones not behind Access.

## Development

```sh
node --test test/sites.test.js
(cd extension && zip -qr /tmp/ext.xpi .) && uv run --with selenium python test/integration.py /tmp/ext.xpi
```

The integration test uses a throwaway Firefox profile and a local fake of Cloudflare. `./release.sh` signs and publishes a version.
