# Successful Marriage: website, admin panel and appointment booking

The public site is the same static HTML as before (`index.html`, `about/`, `endorsements/`, `faq/`, `buy/`), plus new `book/` and `teachings/` pages. A small Node server serves it and adds:

- **Admin panel** at `/portal/` (on the live site, https://panel.rabbiashermelamed.com/portal/). Sign in, then:
  - **Edit pages**: click any text on a page and type, or click a picture to replace it or change its description. Text that appears on several pages (menu, footer, "Buy on Amazon") changes everywhere at once. You can also edit each page's title and search description.
  - **Images**: replace any image on the site. Big photos are resized to fit automatically. "Restore original" puts the old image back.
  - **Links**: change a web address (for example the Amazon link) once, and every button that uses it updates.
  - **Appointments**: requests from `/book/`. Reply by email, set a status (New, Contacted, Confirmed, Done, Cancelled), add private notes, or download a CSV.
  - **Teachings**: add videos (YouTube or Vimeo links play on the page), audio classes (MP3 links get a player, other links get a Listen button) and articles. Each can be shown or kept as a draft. The newest one is named in the Teachings box on the home page.
  - **Storage**: private online storage for documents, audio, video, pictures and anything else. Drag files in (several at once, up to 5 GB each by default; change with `MAX_FILE_MB`), then open, download, rename or delete them. Only logged-in admins can see them; they are never part of the public site.
  - **Settings**: which weekdays can be booked, how far ahead, days off, and admin logins.
- **Booking page** at `/book/`: visitors pick a day in the coming week and leave their name, email, phone and an optional message.
- **Teachings page** at `/teachings/`: videos, audio classes and articles in their own sections, newest first. A type with nothing in it yet is hidden. `teachings/#some-title` links straight to one item (and opens an article).
- **Home page boxes** right under the cover: "Book an Appointment" and "Teachings", with counts and the newest teaching filled in by the server.

The HTML files are never rewritten. Edits are stored in `DATA_DIR/content.json` and applied when a page is served, so developers can keep changing the HTML in git. If a developer changes the original text of an element that the owner also edited, the developer's version wins and the owner's old edit for that element no longer shows. Every save keeps a copy of the previous edits in `DATA_DIR/history/`.

## Run locally

```
npm install
cp .env.example .env     # set ADMIN_USER and ADMIN_PASSWORD
npm start
```

Open http://localhost:3000 and http://localhost:3000/portal/.

To add a login or reset a password from the command line:

```
npm run add-admin -- <username> <password>
```

## Where things are saved (DATA_DIR, default `./data`)

| File | What |
| --- | --- |
| `content.json` | Text, image descriptions, page titles and link changes |
| `media/images/...` | Replacement images (they take priority over the originals in `images/`) |
| `bookings.json` | Appointment requests |
| `teachings.json` | Videos, audio classes and articles |
| `files.json`, `files/` | The Files storage: list of files and the files themselves (stored under random ids) |
| `settings.json` | Booking days |
| `users.json` | Admin logins (passwords are hashed) |
| `secret` | Key that signs login cookies |
| `history/` | A copy of `content.json` from before each save |

Back this folder up. It is not in git.

## Deploy to the VPS (centrx)

GitHub Pages can't run the admin panel or the booking form, so the site runs as a Node service on centrx (Ubuntu 24.04, Node at `/usr/bin/node`), behind the Caddy that already serves the other apps there.

| What | Where |
| --- | --- |
| Code (git clone, owned by `bookauthor`) | `/opt/bookauthor` |
| Saved data (`DATA_DIR`, back this up) | `/var/lib/bookauthor` |
| Settings and secrets | `/etc/bookauthor.env` (from `deploy/bookauthor.env.example`) |
| Service | `bookauthor.service` (from `deploy/bookauthor.service`), listens on `127.0.0.1:3010` |
| Caddy site | `/etc/caddy/bookauthor.caddy` (from `deploy/bookauthor.caddy`) |

**1. Code and data folder** (skip what already exists):

```
sudo adduser --system --group --no-create-home --home /opt/bookauthor bookauthor
sudo git clone https://github.com/shama45haider/bookauthor.git /opt/bookauthor
sudo chown -R bookauthor:bookauthor /opt/bookauthor
sudo install -d -o bookauthor -g bookauthor -m 750 /var/lib/bookauthor
cd /opt/bookauthor && sudo -u bookauthor npm ci --omit=dev
```

**2. Settings.** Fill in `ADMIN_PASSWORD` and `SESSION_SECRET` (`openssl rand -hex 32`), plus the `SMTP_*` lines if you want an email for each appointment request. Keep `HOST=127.0.0.1` and `TRUST_PROXY=1`.

```
sudo install -m 600 -o root -g root /opt/bookauthor/deploy/bookauthor.env.example /etc/bookauthor.env
sudo nano /etc/bookauthor.env
```

**3. Service:**

```
sudo cp /opt/bookauthor/deploy/bookauthor.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bookauthor
curl -sI http://127.0.0.1:3010/ | head -n 1     # expect HTTP/1.1 200 OK
sudo journalctl -u bookauthor -n 30              # shows "Created admin user ..." on first start
```

**4. Caddy and HTTPS.** This replaces the static `file_server` site with a proxy to the app. Caddy gets the certificates itself once the DNS record for the name it serves points at centrx. Right now the Caddy file serves only `panel.rabbiashermelamed.com`, because the main site is still on GitHub Pages; when that moves to centrx, add `rabbiashermelamed.com, www.rabbiashermelamed.com` to the site address line.


```
sudo cp /opt/bookauthor/deploy/bookauthor.caddy /etc/caddy/bookauthor.caddy
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

**5. Panel address.** The admin panel is served from its own hostname, https://panel.rabbiashermelamed.com/portal/ (set by `PANEL_HOST` in `/etc/bookauthor.env`). Before reloading Caddy, add a DNS record for it at the domain registrar, the same as for the main site: an **A** record with host `panel` pointing at centrx's IP address (or a CNAME to `rabbiashermelamed.com`). The Caddy file already lists both names, so the certificate is issued automatically. Visiting `/portal/` or `/admin/` on the main site forwards to the panel address, and logging in only works there; the booking form on the main site is unaffected. Locally, leave `PANEL_HOST` unset and use http://localhost:3000/portal/.

Then sign in at https://panel.rabbiashermelamed.com/portal/.

**Updating** after new commits are pushed:

```
sudo -u bookauthor git -C /opt/bookauthor pull
cd /opt/bookauthor && sudo -u bookauthor npm ci --omit=dev
sudo systemctl restart bookauthor
```

If `npm ci` complains that it can't write its cache (the system user has no home folder), add `--cache /tmp/npm-bookauthor`.

**Adding a login or resetting a password from the server:**

```
cd /opt/bookauthor && sudo -u bookauthor DATA_DIR=/var/lib/bookauthor node server/add-admin.js <username> <password>
```

The service picks up the change straight away; no restart is needed.

**Once the domain points at centrx,** turn off the GitHub Pages workflow (`.github/workflows/static.yml`). Otherwise Pages keeps publishing a copy where the admin panel and booking form don't work.

Other hosts (Render, Railway, Fly.io) work too: run `npm start`, put `DATA_DIR` on a persistent disk or volume, and set `TRUST_PROXY=1`.

## Notes and limits

- The Teachings page starts with the videos in `server/seed/teachings.json`. The first time a teaching is added, changed or deleted in the admin panel, the whole list is saved to `DATA_DIR/teachings.json`, and the seed file is no longer used.
- While the site is still on GitHub Pages, the workflow runs `node server/build-static.js` to fill the Teachings list into the static pages, because Pages can't run the server.

- Each admin can edit everything. There are no roles.
- Image replacement keeps each image's file name and format. Use a picture with the same shape as the original for the best fit.
- The search-engine data inside `<script type="application/ld+json">` blocks and the `og:`/`twitter:` preview tags are not editable in the panel. Change those in the HTML.
- Email sending uses SMTP via nodemailer and only runs when `SMTP_HOST` is set.
