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

### Configure Telegram

Set `IRON_TELEGRAM_BOT_TOKEN` for @IronSocietyBot and a separate random `IRON_TELEGRAM_WEBHOOK_SECRET` (32–256 letters, digits, underscores or hyphens). Use the public HTTPS app origin in `IRON_PUBLIC_URL`; register `/api/telegram/webhook` with Telegram's `setWebhook`, passing the webhook secret as `secret_token` and allowing `message` and `callback_query` updates.

Members with a previously verified phone number can link by tapping **Share my phone number** in their private bot chat. Otherwise, use **Connections → Connect Telegram** in the app. Members can unlink in **Connections → Telegram**. Send workout results such as `bench 185x5x3`, answer clarifications, or use `/cancel` to discard unresolved notes. Like SMS, results can add to an unfinished or scheduled workout; send `/finish` to complete it. Photos with an optional caption go to your current or most recent manually logged workout in your most recently joined club. Linked members receive a recap and PNG when they finish in the app or bot.

To plan a workout in Telegram, send `plan Thu: bench 3x5; 2 mi run` or `/plan tomorrow: Strength A with Jane Doe` (using a template and club member name). Use `/today` or `/week` to see scheduled workouts in your club's timezone. Tap **Start** to log your next message against that workout.

## Five-minute walkthrough

1. As Alex, open Home and choose **Start scheduled workout** to log today's strength session. Check off a set; open Calendar and use **Resume workout** to return to your draft.
2. In Bea's independent session, start her corresponding scheduled workout. Compare the first exercise: Alex sees 205 lb; Bea sees 170 lb, scaled to their seeded results.
3. Complete a set as Bea and choose **Finish workout → Confirm Finish**, keeping it club-visible. Alex should see the update on Home within eight seconds and can clap for it.
4. From Bea's summary, choose **Edit workout**, make it private, and save. Alex's activity and club totals no longer include that workout.
5. On Bea's Progress screen, pick **Mile** and inspect her 53.3% demo goal. Use Alex's Clubhouse to create a one-time invitation, then open it in a different profile to review the club before accepting.

For the offline path, begin a workout while online on a secure origin, wait for **Offline logging ready**, then disconnect. Complete sets and reload the same URL. Confirm Finish offline and reconnect to sync it. Use conflict controls to select your local draft or the latest server version if another device saved in the meantime.

Use a production build to verify offline reload: run `npm run build && npm run start -- --port 3100`, then try the flow at `http://localhost:3100`. Under `next dev`, reloading offline can stall on “Opening the clubhouse…” because the development shell and assets are not a stable offline build.

In **Train → History**, download the CSV template to import historical strength or cardio. Map the columns, check the error and duplicate preview, then confirm. Imports start private. Only exact repeats of earlier imports are recognized as duplicates; review suspected matches to manually entered workouts before importing.

### Design and schedule workouts

On **Home → Start workout**, add strength and cardio exercises, set targets and rest, then choose **Save template**, **Place on calendar** with a date, or **Start now**. In **Train → Templates**, place or start any visible template, duplicate it, or edit and delete your own. Templates are private unless shared with the club. Calendar placements are independent copies; changing or deleting a template does not alter workouts already scheduled or logged.

Opening a workout lets you review and edit its sets before pressing **Start** to begin the elapsed timer. Until then, a personal workout on **Calendar** can still be rescheduled or removed. Previously published plan versions are copied to templates; their existing occurrences, dates and history are preserved.

Use **Lifting with** in the workout designer or edit an unstarted calendar placement to tag club members. Each member gets a separately scaled workout and can remove it from their calendar before starting. The host can edit or move the unstarted copies; started and completed logs stay intact. Only shared results appear in the club feed.

**Train → Templates** includes 12 shared Iron Society library workouts for each club, including push/pull/legs, upper/lower A/B, and focused muscle-group days. Allow roughly 45–60 minutes including a warm-up. Start with lighter ramp-up sets, then select your own working loads using the RPE targets (8 ≈ two reps in reserve). Any member can use or duplicate them; the owner can edit the club’s original. These are original sessions informed by [Hevy’s upper/lower examples](https://www.hevyapp.com/upper-lower-split-complete-guide/) and [Muscle & Strength’s 45–60 minute upper/lower workouts](https://www.muscleandstrength.com/workouts/maul-workout).

### Group workouts

On **Calendar → Group meetups**, schedule a meetup and attach a template. The host can change or remove the attachment before the meetup date. RSVP **Going** to add a personal session to your calendar; percentage-based loads and paces use your own training history. **Can’t go** removes an unstarted session, but does not delete workouts already started or saved. RSVPing again does not create a second session.

Each attendee logs independently and selects their own visibility. The meetup shows who’s going and visible results. The home feed combines club-shared results into one **Group session** post; private results stay out of the club feed. Demo Mode seeds **Foundry Group Strength** with Alex and Bea.

## Try competition

1. In Foundry Athletics, open **Compete → Standings** to see the seeded Foundry Training League. Expand a standings row for its score breakdown and eligible workouts.
2. Open **Player cards** and choose an athlete. Club cards use the last 90 days of shared results. The separate personal card may include your private results. Incomplete cards show coverage and aren't ranked. Anchor scores are game settings, not population norms or training advice.
3. As an owner or commissioner, choose **Draft a season**, set a Monday start, tests, anchors, and at least one dated challenge. Opening enrollment freezes the rules. Members enroll with club-visible goals and committed weeks; late entrants are exhibition-only.
4. Lock commitments, enter due challenge scores, and grant session exemptions without entering health details. When the season has ended, start the 72-hour review, then finalize. Later corrections need a reason and create a new revision. If supporting evidence stops being public, the affected standing is hidden even if it appeared in a final snapshot.

Live adherence counts calendar workouts placed by the start of their club week, with no required weekdays. Moving or removing a placement before its week starts can change that week's commitments; after the week starts, a locked commitment stays in its original week. Extra workouts and same-week additions do not increase adherence. Club-visible results establish common-test baselines from the preceding 28 days, or from week one if a test has no history. The demo includes a prior archive rehearsal, not a precomputed championship award history.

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

## Deploy to Render

1. **Create the accounts.** The club owner needs to create or authorize the [Render account](https://dashboard.render.com/), connect GitHub, and approve billing; these cannot be set up on the owner's behalf without their authorization. Use a Resend account and a domain whose DNS you control for real email delivery.
2. **Verify a sender in Resend.** In [Resend → Domains](https://resend.com/domains), add a sending subdomain such as `send.example.com`. Copy the generated DKIM and SPF records (TXT and MX or CNAME as shown) to your DNS provider, using the exact names and values Resend gives you, then verify the domain in Resend. Create a sending-only API key restricted to that domain and choose a sender such as `Iron Society <hello@send.example.com>`. Email DNS is separate from the Render web address; you can use the default Render web URL and still need a verified sending domain to email members.
3. **Import the Blueprint.** In Render, choose **New → Blueprint**, connect this repository, select the deploy branch (normally `main` once the Blueprint is merged), and use the root `render.yaml`. Review the paid web service, private managed PostgreSQL database, and two cron jobs before approving. The Blueprint sets `DATABASE_URL` from the database's private connection string. Enter `RESEND_API_KEY`, `IRON_EMAIL_FROM`, and `IRON_CONNECTION_KEY` when prompted. Generate the last value locally with `openssl rand -hex 32`; Render's generated secrets are base64, not the required 64 hex characters. Store secrets in Render and a password manager, never in git or chat. Render builds on Node 24 and runs `npm run db:migrate` as a pre-deploy step on every deployment. No seed or reset runs.
4. **Use the Render address or attach a domain.** The service is named `iron-society`, so the suggested starting URL is `https://iron-society.onrender.com/home`. Use the actual URL shown in the Render Dashboard if Render assigns a different hostname. For a custom URL such as `https://train.example.com/home`, add `train.example.com` in the web service's **Settings → Custom Domains**, then add a `CNAME` for `train` pointing at the actual `onrender.com` hostname. Remove conflicting A/AAAA records for that name, click **Verify**, and wait for Render to issue the TLS certificate. For an apex domain, follow [Render's provider-specific DNS instructions](https://render.com/docs/custom-domains#2-configure-dns-with-your-provider). Set the web service's `IRON_PUBLIC_URL` to the verified HTTPS origin (no `/home`) to use it in invitation emails. If disabling the default Render hostname, also set `IRON_JOB_URL` to your custom origin on both cron services and update those overrides in the Blueprint so future syncs preserve them.
5. **Bootstrap the first owner.** Visit `/home`, enter the owner's real email, and use the six-digit email code to sign in. Complete **Member profile**, then choose **Create my club**. The creator becomes the owner; other users cannot join that club without an invitation. In **Club → Invitations**, enter a recipient's email to send a single-use, seven-day link. Leave the email blank for a copy-only link. If email delivery cannot be confirmed, the link can still be copied and shared privately. Missing Resend settings block deployment; invalid credentials or provider errors make code delivery unavailable without revealing the provider response to the user. Before sharing the URL, verify sign-in, invite acceptance, and the secure session cookie over HTTPS.
6. **Enable optional integrations.** Leave the Strava variables unset unless enabling Strava. In the web service environment, add `IRON_STRAVA_CLIENT_ID`, `IRON_STRAVA_CLIENT_SECRET`, and `IRON_STRAVA_CALLBACK` (the chosen HTTPS origin plus `/api/strava-callback`); set the same hostname as the authorization callback domain in the Strava app. For webhooks, set `IRON_STRAVA_HOOK_SECRET` and a separate `IRON_STRAVA_VERIFY_TOKEN`, register `https://<your-host>/api/strava-hook/<IRON_STRAVA_HOOK_SECRET>` with Strava, then set `IRON_STRAVA_SUBSCRIPTION` to the returned subscription ID. Keep the webhook URL private. Coaching works without AI; to enable AI headlines, add `IRON_COACH_AI_ENDPOINT`, `IRON_COACH_AI_KEY`, and `IRON_COACH_AI_MODEL` to the web service.
7. **Operate and rotate.** Keep `IRON_DEPLOYMENT=production`, `IRON_DEMO=0`, and `IRON_EMAIL_MODE=resend`; leave `IRON_ALLOW_RESET` and `IRON_CLOCK` unset. Render's production checks do not affect local production builds used for demo testing. For job token rotation, suspend the corresponding cron, replace its token in the web service with a new random value, redeploy, and sync the Blueprint so the cron receives the replacement before resuming it. Trigger **Run Now** on each cron to verify authenticated delivery. For Resend rotation, update the private key in Render, verify sending, then revoke the old key. Do not rotate the connection encryption key as if it were a bearer token: replacing it invalidates stored Strava credentials, so plan to reconnect affected accounts.

### Optional: plain-text workout entry

In **Design a workout** (including template editing), enter notes such as `bench 5x5 @185, rows 3x10, 2 mi easy run` and select **Convert notes**. If the preview says **Needs clarification**, reply in the separate text box to update the preview without rewriting your notes. Review the proposed exercises before replacing the exercise list. In a started workout, try `bench 185x5,5,5,4; rows 135x10x3`. Confirming the preview fills unchecked matching sets in order and adds extra sets or movements. Completed sets are not overwritten. Finish the workout as usual to record results.

To enable conversion in production, add `OPENAI_API_KEY` in the Render web service's **Environment** and ensure the associated OpenAI API project has billing enabled. Leave `IRON_LLM_MODE` unset or set it to `openai`. Optionally set `IRON_LLM_MODEL` to another Responses API model that supports strict structured output (default: `gpt-5.6-sol`). Without a key, production hides the input. Demo mode uses a deterministic local parser by default; use `IRON_LLM_MODE=fake` for nonproduction tests, or `IRON_LLM_MODE=openai` to test the provider with a key.

Finished workouts also get a short recap using the same model settings. Finishing never waits for it, and the workout and its downloadable PNG card still show stats if there is no written recap. Recaps follow workout visibility and don't send private notes, photos, or partner names to the model.

On conversion, the app sends the entered notes, unit preference, and relevant movement names to OpenAI, not the athlete's identity or existing results. On follow-up turns it also sends the previous conversion preview, unresolved fragments, and clarification replies. It requests no response storage and does not log prompts or provider error bodies. Original notes are limited to 2,000 characters, replies to 1,000 characters, and each conversion or clarification counts toward the limit of 20 requests per hour per athlete. Review your club's preferences on external processing before enabling it.

### Optional: log workouts by SMS with Twilio

1. In the web service environment, set `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` (an SMS-capable Twilio number in E.164 format). The API key sends verification codes; the Account Auth Token verifies incoming requests. SMS also requires plain-text workout conversion to be enabled.
2. In Twilio, configure incoming messages to use **HTTP POST** to exactly `https://<public-host>/api/sms/inbound` (no query string or trailing slash). The host must match `IRON_PUBLIC_URL` or, by default, `RENDER_EXTERNAL_URL`. Configure Twilio opt-out handling and satisfy applicable sender registration and messaging consent requirements before enabling real delivery.
3. Members link their number in **Settings → Log workouts by text** and verify the six-digit code. Text results such as `bench 185x5x3; run 2 mi in 18 min`. The app uses the most recently joined active club, preferring its running workout, then its latest open draft, then a workout planned for today. Planned and open workouts stay unfinished for review; other texts create a completed workout for today in the club timezone using the member's default visibility. Reply HELP for help and STOP to opt out.

Without configured credentials in production, the Settings controls are hidden. In nonproduction, set `IRON_SMS_MODE=fake` (also the demo default); verification codes appear in the server log without phone numbers. The fake adapter uses `+12025550100` and the test Auth Token `iron-demo-sms` unless overridden; it never contacts Twilio. Set `IRON_PUBLIC_URL` to your local origin when not using port 3100. Text conversion shares the in-app 20-per-hour limit; Iron Society does not log SMS bodies or full sender numbers.

## Engineering choices and production checklist

- The app uses Next.js App Router, strict TypeScript, React, CSS, PostgreSQL, Zod, IndexedDB, Vitest and Playwright. A private PostgreSQL server replaces Supabase locally, and plain CSS replaces Tailwind. Database access stays behind authenticated server endpoints; the service database role must never be available to browsers. Tables enable default-deny RLS for unprivileged SQL connections. The server service role owns the tables and explicitly authorizes requests.
- Training facts are the source of truth. Wrap-up/edit/discard record facts and outbox events transactionally. The preview reads records and feed summaries directly from current visible facts, so revocation does not await a background worker. A scheduled projection/notifications worker and third-party adapters remain unimplemented.
- For production on another host, set `IRON_DEPLOYMENT=production` and `IRON_PUBLIC_URL`, provision private PostgreSQL with TLS and managed backups, inject `DATABASE_URL` through the host secret store, and use the same production settings described above. Build with `npm ci && npm run build`, apply `npm run db:migrate`, then run `npm run start` behind HTTPS with proxy headers preserved. Do not bake credentials into the build or assets. Configure rate limiting behind your trusted proxy and verify delivered codes and links before inviting members.
- Use least-privilege runtime database permissions and nonpublic object storage before enabling media. Configure lifecycle policies, monitoring and encrypted backup retention for the production database. Before each migration, snapshot the database; if migration fails, the current migration rolls back atomically. For recovery after a successful but bad migration, restore the prior snapshot to a new database, validate membership, workouts, and records there and then switch the application connection. Rehearse this with nonproduction data first; this branch has not performed a production restore rehearsal.
