# Iron Society

A private athletic club for friends who train together.

Schedule and log workouts, enter club competition, organize traditions, or review your training in the Coaching desk. See [REQUIREMENTS.md](REQUIREMENTS.md) for coverage and gaps.

## Run locally

Prerequisites: Node 24 LTS, npm and Docker Compose. From the repository root:

```sh
cp .env.example .env.local
docker compose up -d --wait
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

Open **http://localhost:3000/home**. Demo mode is labeled in the UI. Choose **Alex Morgan** (owner) or **Bea Santos** (member) for Foundry Athletics. Open a second browser profile or incognito window to use both accounts at once. Cal is a commissioner, Eli belongs to the separate Summit Athletics club, and Frankie owns the empty demo club.

Sign-in by email code also works locally in sandbox mode. Enter an email, then read the six-digit code from the server terminal's `[sandbox email]` line. No email actually leaves the machine. For a browser preview, restrict access to authorized reviewers; anyone with preview access can act as a fictional demo athlete.

## Coaching desk

Under **Coaching** (in **More** on mobile), choose a completed week. The personal analyst uses your own workouts, calendar, comparable outdoor mile results and goals. Club bulletins count only eligible shared data and link to source records; making a workout private or opting out refreshes the bulletin when it is next read without delivering a second copy. Staff can publish a completed week manually. Delivery means one in-app bulletin, not email or push.

To automate in-app delivery, set a long random `IRON_COACH_JOB_TOKEN` and have your private scheduler send an authenticated `POST /api/coaching-job` with `Authorization: Bearer …` (for example, hourly to cover all club time zones). Missing weeks are caught up for up to four completed weeks after the first delivery. The database enforces one publication per club and week. Optional `IRON_COACH_AI_ENDPOINT`, `IRON_COACH_AI_KEY` and `IRON_COACH_AI_MODEL` enable an HTTPS chat-completion adapter that can select only a vetted headline. It sees only aggregate counts from members who explicitly opt in; names, notes, private results, source links and Ask requests never leave the app. No key, a timeout, or an invalid response uses a template.

**Ask Iron Society** offers typed, date-filtered questions rather than an open chat: club bench change, personal Friday adherence, personal block comparisons and hypothetical benchmark standings. **Plan builder** makes a one-week editable draft with a hybrid or ski-prep option. It checks availability, strength recovery, session length and overlaps; it adds nothing to Calendar without explicit approval.

## Connected training

Open **Connections** (in **More** on mobile). The web app works without providers. Strava supports workout summaries for run, walk, hike, ride, ski, row and swim using its limited `activity:read` scope; Apple Health workout summaries come from the separately built [iOS companion](ios/README.md). Neither makes workouts visible to the club or sends them to an AI provider. Unsupported providers can use the existing CSV importer. For cross-source duplicate review include a `started_at` ISO timestamp with time zone in the CSV. A match requires the same athlete and sport, starts within two minutes and duration within 5%. **Merge** keeps the manual/CSV workout and hides the connected copy; **Keep separate** and **Undo** are also available.

### Configure Strava

1. Register an app and HTTPS callback `/api/strava-callback` in [Strava API settings](https://www.strava.com/settings/api). Add the callback URL and credentials from `.env.example` to the server environment. Generate a separate 32-byte encryption key (e.g. `openssl rand -hex 32`) and store it securely; losing it requires reconnecting. Strava documents code exchange with a client secret and state, but does not document server-side PKCE support.
2. Create the provider subscription using the [Strava webhook instructions](https://developers.strava.com/docs/webhooks/). Use HTTPS callback `/api/strava-hook/<IRON_STRAVA_HOOK_SECRET>` with a strong random unguessable path segment and a **different** verification token; configure the returned subscription ID. Avoid recording the webhook path in access logs. Strava documents no payload signature; accepted webhooks are only queued hints, and the authenticated API is the source of truth. The worker verifies removals against the authenticated API before deleting workouts.
3. Have a private scheduler send an authenticated `POST /api/connection-job` with `Authorization: Bearer …` using `IRON_CONNECTION_JOB_TOKEN`. Start with a five-minute interval. Each connection reconciles hourly, starting with the most recent 30 days. Overlapping refreshes and replays are idempotent; rate-limit responses back off. A first window that exceeds the five-page safety cap is reported as partial. **Disconnect** clears local credentials; **Revoke and remove provider data** revokes active Strava OAuth access and purges imports; reauthorize before revoking at Strava from this app if you already disconnected, or revoke directly in Strava settings.

| Provider | Current status | What remains |
|---|---|---|
| Strava | Adapter verified against a local provider fixture | Real OAuth app, webhook subscription, athlete-capacity review and live verification. No detailed splits or health streams. See [authentication](https://developers.strava.com/docs/authentication/), [rate limits](https://developers.strava.com/docs/rate-limits/) and [API agreement](https://www.strava.com/legal/api). |
| Garmin | Blocked; no live connector | [Developer program](https://developer.garmin.com/gc-developer-program/overview/) access, applicable data rights and testing. |
| WHOOP | Blocked; no live connector | [Developer app and sandbox credentials](https://developer.whoop.com/docs/developing/oauth/) and [review](https://developer.whoop.com/docs/developing/app-approval/) for broader access. |
| Oura | Blocked; no live connector | [OAuth app and scope approval](https://cloud.ouraring.com/v2/docs) and testing. |
| Apple Health | Pairing and import API verified against synthetic payloads; native source supplied | macOS/Xcode signing, an entitled iPhone and hardware verification; the widget deliberately contains no health or club data. |

## Five-minute walkthrough

1. As Alex, open Home and start today's strength session. Check off a set; open Calendar and use **Resume workout** to return to your draft.
2. In Bea's independent session, start her corresponding scheduled workout. Compare the first exercise: Alex sees 205 lb; Bea sees 170 lb, scaled to their seeded results.
3. Complete a set as Bea and choose **Finish workout → Confirm Finish**, keeping it club-visible. Alex should see the update on Home within eight seconds and can clap for it.
4. From Bea's summary, choose **Edit workout**, make it private, and save. Alex's activity and club totals no longer include that workout.
5. On Bea's Progress screen, pick **Mile** and inspect her 53.3% demo goal. Use Alex's Clubhouse to create a one-time invitation, then open it in a different profile to review the club before accepting.

For the offline path, begin a workout while online on a secure origin, wait for **Offline logging ready**, then disconnect. Complete sets and reload the same URL. Confirm Finish offline and reconnect to sync it. Use conflict controls to select your local draft or the latest server version if another device saved in the meantime.

Use a production build to verify offline reload: run `npm run build && npm run start -- --port 3100`, then try the flow at `http://localhost:3100`. Under `next dev`, reloading offline can stall on “Opening the clubhouse…” because the development shell and assets are not a stable offline build.

In **Train → History**, download the CSV template to import historical strength or cardio. Map the columns, check the error and duplicate preview, then confirm. Imports start private. Only exact repeats of earlier imports are recognized as duplicates; review suspected matches to manually entered workouts before importing.

### Group workouts

On **Calendar → Group meetups**, schedule a meetup and attach a template or a published plan session. The host can change or remove the attachment before the meetup date. RSVP **Going** to add a personal session to your calendar; percentage-based loads and paces use your own training history. **Can’t go** removes an unstarted session, but does not delete workouts already started or saved. RSVPing again does not create a second session.

Each attendee logs independently and selects their own visibility. The meetup shows who’s going and visible results. The home feed combines club-shared results into one **Group session** post; private results stay out of the club feed. Demo Mode seeds **Foundry Group Strength** with Alex and Bea.

## Try competition

1. In Foundry Athletics, open **Compete → Standings** to see the seeded Foundry Training League. Expand a standings row for its score breakdown and eligible workouts.
2. Open **Player cards** and choose an athlete. Club cards use the last 90 days of shared results. The separate personal card may include your private results. Incomplete cards show coverage and aren't ranked. Anchor scores are game settings, not population norms or training advice.
3. As an owner or commissioner, choose **Draft a season**, set a Monday start, tests, anchors, and at least one dated challenge. Opening enrollment freezes the rules. Members enroll with club-visible goals and committed weeks; late entrants are exhibition-only.
4. Lock commitments, enter due challenge scores, and grant session exemptions without entering health details. When the season has ended, start the 72-hour review, then finalize. Later corrections need a reason and create a new revision. If supporting evidence stops being public, the affected standing is hidden even if it appeared in a final snapshot.

Live adherence includes only eligible planned sessions committed by the start of their club week. Extra workouts do not increase adherence. Club-visible results establish common-test baselines from the preceding 28 days, or from week one if a test has no history. The demo includes a prior archive rehearsal, not a precomputed championship award history.

### Challenges, matchups and club history

Open **Compete → Traditions**. Preview published rules before entering a challenge or RSVPing to a combine. The seeded **Foundry to the Coast** route counts each shared workout once and does not collect location. Making a workout private removes its route contribution without affecting personal history. The seeded round-robin previews weekly pairings; staff can publish a Monday-start rotation or a Saturday–Sunday combine. A judge records attempts, the entrant confirms or disputes them, and staff resolve disputes with a recorded reason. Only valid attempts count toward the division standings.

For team challenges, publish at least two team names and have each entrant choose one when accepting. Team distance is summed, a ranked contest uses each team’s best valid result, and other challenges average entrant points. A challenge entrant can file one dispute; only the entrant and staff see its text. Staff can uphold or exclude the result with a reason. Pending and excluded results do not score. A completed matchup shows the head-to-head scores and current streak; staff can schedule the same pairing for a future week after the original rotation. Use **Print scorecard** for a combine-only layout.

The trophy cabinet shows traveling-belt custody. The **Annual recap** counts only your currently shared workouts and lets you preview and download an SVG with the fields you choose. The opt-in **Progress photo vault** accepts JPEG, PNG and WebP up to 4 MB, strips metadata, and keeps each photo private until you share that specific item. You can make it private again or delete it. **Quick view** is available at `/quick` and as a shortcut in browsers that support installed web app shortcuts. It shows your training for today, the top standings and the next club milestone. It needs a connection; native widgets are separate.

## Checks and data

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright starts a production build on port 3100 by default and uses local demo data. Run it only against disposable fixtures: it writes test clubs and workouts. Set `IRON_SCREENSHOTS` to an absolute directory to capture walkthrough screenshots. Set `IRON_TEST_URL` to reuse an already running server. Tests that manipulate timestamps directly use `DATABASE_URL` or the Compose database default; the browser server and the test runner must point to the same database. After building, run `npm run test:e2e -- --grep M2.1` for championship or `npm run test:e2e -- tests/traditions.spec.ts` for the M3 gates.

`npm run db:seed` adds fixtures only when `IRON_DEMO=1`. `IRON_CLOCK` can freeze the application and seed time in demo mode (ISO instant, set before migration/seed and restart the app after changing it). `npm run db:reset && npm run db:seed` is destructive and works only on a local database with `IRON_ALLOW_RESET=1`. Never use your real club database for reset, seed or these tests.

## Engineering choices and production checklist

- The app uses Next.js App Router, strict TypeScript, React, CSS, PostgreSQL, Zod, IndexedDB, Vitest and Playwright. A private PostgreSQL server replaces Supabase locally, and plain CSS replaces Tailwind. Database access stays behind authenticated server endpoints; the service database role must never be available to browsers. Tables enable default-deny RLS for unprivileged SQL connections. The server service role owns the tables and explicitly authorizes requests.
- Training facts are the source of truth. Wrap-up/edit/discard record facts and outbox events transactionally. The preview reads records and feed summaries directly from current visible facts, so revocation does not await a background worker. A scheduled projection/notifications worker and third-party adapters remain unimplemented.
- **Do not deploy this preview as a production club with the sandbox settings.** For production, provision a private PostgreSQL instance with TLS and managed backups, inject `DATABASE_URL` through the host secret store, and disable `IRON_DEMO`, `IRON_EMAIL_MODE=sandbox`, `IRON_ALLOW_RESET` and `IRON_CLOCK`. Build with `npm ci && npm run build`, apply `npm run db:migrate` using the migration account, then run `npm run start` behind HTTPS with host headers preserved. Do not bake credentials into the build or assets.
- Before opening the service to real members, wire a transactional delivery provider into `sendCode` in `lib/server/auth.ts` (or replace the sandbox adapter with production auth), remove code logging, configure rate limiting behind your trusted proxy, verify delivered codes, links, redirects and secure cookie behavior, then create the first owner after verified sign-in. Keep invitations and notifications in sandbox until delivery is verified. Missing production credentials are not substituted with demo sign-in.
- Use least-privilege runtime database permissions and nonpublic object storage before enabling media. Configure lifecycle policies, monitoring and encrypted backup retention for the production database. Before each migration, snapshot the database; if migration fails, the current migration rolls back atomically. For recovery after a successful but bad migration, restore the prior snapshot to a new database, validate membership, workouts, and records there and then switch the application connection. Rehearse this with nonproduction data first; this branch has not performed a production restore rehearsal.
