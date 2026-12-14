# Open Family Tree

A free, self-hostable family tree service. Anyone can sign up, create one or more family trees, invite relatives to help, and move data in and out with **GEDCOM 5.5.1**. It works with Ancestry, MyHeritage, FamilySearch, Gramps and most other genealogy software. It is built for South Asian families first, and it's available in 11 languages.

**Features**

- **Two views.** *Family* is an hourglass around one person, showing grandparents, parents, siblings, partners, children and grandchildren. *Whole tree* shows every family line at once, with dashed links between partners who come from different lines. You can pan, zoom and fit to the screen. The details panel can be collapsed to give the tree the full screen.
- **Editing in the browser.** Add parents, partners, children and siblings, or link people who are already in the tree. You can record marriages, nicknames (daak naam) and notes, and unlink or delete people. Dates are free text, and years typed in Bengali, Devanagari or Urdu digits are understood.
- **Many trees, many people.** Each account can own several trees. Each tree has its own members: **owners** manage it, **editors** change it and **viewers** browse and export it. Invite links are single-use, expire after 14 days and can be shared over WhatsApp or email. Every change records who made it, there's a *Recent changes* feed, and open browsers pick up other people's edits within seconds.
- **11 languages:** English, বাংলা, हिन्दी, اردو, العربية, 中文, Español, Français, Português, Русский and Bahasa Indonesia. The interface mirrors right-to-left for Urdu and Arabic, and numbers and dates appear in local digits. The language is detected from the browser and can be changed from the globe menu.
- **Service basics.** Open or invite-only sign-up, password reset by email, rate limits on login, sign-up and reset, per-account and per-tree size limits, and site statistics for admins.

**Stack (all open source):** [Hono](https://hono.dev) (MIT) for the API, SQLite for storage ([Cloudflare D1](https://developers.cloudflare.com/d1/) or Node's built-in `node:sqlite`), and plain HTML/CSS/JS for the frontend with no build step. Passwords are hashed with PBKDF2-SHA256. Sessions use HttpOnly cookies.

```
public/           frontend: index.html, app.js, styles.css, js/ (layout, i18n), locales/*.json
src/app.js        API shared by both runtimes
src/gedcom.js     GEDCOM parser / writer
src/mail.js       password-reset email (Resend HTTP API)
src/schema.js     tables + automatic upgrade of older databases
src/worker.js     Cloudflare Workers entry (D1)
src/node.js       Node / Docker entry (SQLite file)
```

## Settings

All settings are optional. In Docker, set them as environment variables. On Cloudflare, set them under `[vars]` in `wrangler.toml`, and add the API key with `wrangler secret put`.

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | request origin | Public URL, used in password-reset links |
| `ALLOW_SIGNUP` | `true` | `false` makes the site invite-only (the very first account can always be created) |
| `MAX_TREES_PER_USER` | `10` | Trees one account can own (admins are exempt) |
| `MAX_PEOPLE_PER_TREE` | `50000` | Size cap per tree |
| `ADMIN_EMAILS` | — | Extra site admins, comma-separated. The first account ever created is always an admin. |
| `RESEND_API_KEY`, `MAIL_FROM` | — | Send reset emails through [Resend](https://resend.com) (free tier: 3,000 emails a month). Without them, reset links are printed to the server log. |
| `PORT`, `HOST`, `DB_PATH` | `8787`, `0.0.0.0`, `./data/family-tree.db` | Node / Docker only |

## Deploy with Docker / Portainer

```bash
docker compose up -d     # then open http://localhost:8787
```

In Portainer, go to **Stacks → Add stack** and paste `docker-compose.yml`, changing `build: .` to your image, e.g. `image: ghcr.io/<you>/<repo>:latest`. The `docker-image.yml` GitHub Action builds and publishes that image on every push to `main`. If the repo is private, add `ghcr.io` under **Registries** using a classic token with `read:packages`.

All data is in a single SQLite file in the `family-tree-data` volume. Back it up by copying `family-tree.db` while the container is stopped. Put HTTPS in front before inviting anyone, using Caddy, Nginx Proxy Manager, Traefik or a Cloudflare Tunnel.

## Deploy on Cloudflare

```bash
npm install
npx wrangler login
npx wrangler d1 create family-tree        # paste the database_id into wrangler.toml
npx wrangler secret put RESEND_API_KEY    # optional, for reset emails
npx wrangler deploy
```

To auto-deploy from GitHub, add the repo secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `D1_DATABASE_ID`. If you only use Docker, set the repo variable `DEPLOY_CLOUDFLARE=false`. Cloudflare has data centres in Dhaka, Karachi, Lahore and many Indian cities, so pages load quickly for users in the region.

## Upgrading from the single-tree version

Nothing to do. On first start, the existing data becomes one tree, the previous members keep their roles in it, and the previous owner becomes a site admin.

## Adding a language

Copy `public/locales/en.json` to `public/locales/<code>.json` and translate the values, keeping `{placeholders}` as they are. Then add the language to `LANGS` in `public/js/i18n.js` (with `rtl: true` for right-to-left scripts) and to `LANGS` in `src/app.js`. Bengali, Hindi and Urdu also have password-reset email text in `src/mail.js`. Other languages fall back to English there.

## Before opening it to the public

- **Privacy policy and terms.** You're storing personal data about living people. Bangladesh's Personal Data Protection Ordinance, India's DPDP Act and Pakistan's draft data protection law all expect a clear privacy notice and a way to delete data. Members can already delete trees and people. Add pages that explain this.
- **Email.** Set up Resend (or swap `src/mail.js` for your SMTP provider) so users can reset passwords.
- **Abuse limits.** The built-in rate limits are basic. On Cloudflare, add a rate-limiting rule for `/api/login` and `/api/signup`.
- **Backups.** D1 has point-in-time recovery (Time Travel): 7 days on the free plan, 30 days on Workers Paid. For Docker, schedule a copy of the volume.
- **Cloudflare free-plan limits.** One D1 database holds up to 500 MB and accepts 100,000 row writes a day on the free plan. That's plenty for a few hundred active families. For a busy public service, use Workers Paid ($5/month, 10 GB per database) or the Docker setup on your VPS.

### GEDCOM notes

- Supported: names (`NAME`, `GIVN`, `SURN`, `NICK`), `SEX`, `BIRT`/`DEAT` with `DATE` and `PLAC`, notes with `CONT`/`CONC`, and families (`FAM` with `HUSB`, `WIFE`, `CHIL`, `MARR`).
- Other events, sources and media are skipped on import, so keep your original file if you rely on them.
- Files should be UTF-8.

## License

MIT


## Sign-up, login, bot check and email

- **Sign-up** needs a 6-digit code sent to the email address (15 minutes, 5 tries, resend every 60 s). The very first account skips it so a fresh install cannot lock itself out.
- **Cloudflare Turnstile** (free) guards sign-up, login and forgot-password. Create a widget at dash.cloudflare.com, then set `TURNSTILE_SITE_KEY` (public) and `TURNSTILE_SECRET` (secret). With no secret the check is skipped.
- **Email through n8n**: import a workflow with a POST webhook that checks the `x-ft-key` header and sends `{to, subject, html, text}`. Set `N8N_MAIL_URL` and the secret `N8N_MAIL_SECRET`. With no URL, codes and links are printed to the server log.
- **Dark mode**: Auto / Light / Dark, under the account menu and on the sign-in screen.
- Sign-ups can be opened and closed from the admin panel (the `signup_open` row in the `settings` table overrides `ALLOW_SIGNUP`).

On Cloudflare: `wrangler secret put TURNSTILE_SECRET` and `wrangler secret put N8N_MAIL_SECRET`.
