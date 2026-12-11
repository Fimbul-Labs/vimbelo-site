# Vimbelo's site

The public pages of Vimbelo: the terms of use and the privacy policy, and the consent page Claude's
connector opens to sign a person in (ADR 0081). Served by GitHub Pages from
`Fimbul-Labs/vimbelo-site`; this folder in the app's repository is the source, tested in CI
(`node --test tools/site-test/*.test.mjs`), and `tools/site/publish.sh` mirrors it there.

- `index.html`: what Vimbelo is, and the links.
- `legal/terms.html`, `legal/privacy.html`: made by the publish step from the app's own texts
  (`app/src/main/assets/legal/*.md`, ADR 0072), so there is one source.
- `delete-account.html` and `account.js`: Delete my account on the web (ADR 0086), as Google Play
  asks beside the app's own button: sign in with Google, see which account, confirm; the same server
  route as the app (`DELETE .../functions/v1/mcp/account`).
- `admin.html` and `admin.js`: the admin panel (ADR 0091), for the admins the database's `admins`
  table lists: the use against Supabase's quotas, the switches, people, plans, limits, suspensions,
  removals, the decisions and what admins changed. It calls the database's `admin_*` functions with
  the admin's own token; removing an app goes through `DELETE .../functions/v1/mcp/admin/apps/…`.
- `signin.js`: what the pages share: Google's sign-in through Supabase (PKCE), the calls, and
  what a tab keeps across the trip to Google and back.
- `oauth/consent.html` and `consent.js`: where Supabase Auth, the OAuth 2.1 server, sends a person
  when Claude asks to connect (`?authorization_id=…`). It signs them in with Google (PKCE, through
  Supabase), shows who asks and where it returns, and sends Allow or Deny. No SDK, no script from
  another site, no inline script; it refuses to open inside another page.
- `favicon.svg` and `icon-192.png`: Vimbelo's mark in the browser tab and on a home screen (ADR 0087),
  made from `brand/vimbelo-icon.svg`; `style.css` has its raspberry accent.
- `config.js`: the Supabase project's address and publishable key; stand-ins here, the real ones
  written by the publish step.
- `.github/workflows/keep-awake.yml`: once a day, one read of the public catalogue, so the Free
  plan never pauses the project for a week's idleness (security review O3); no secret needed.

Supabase must know the site (the owner's steps in ADR 0081): the Site URL is the site's address,
the OAuth server's Authorization Path is `/oauth/consent.html`, and the site's address is among the
redirect URLs, since the consent calls are refused from an origin Supabase does not list. The pages
that sign in (the consent page, Delete my account, the admin panel) must each be among the redirect
URLs, or Google cannot send the person back to them.
