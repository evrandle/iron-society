# Requirements checklist

**Scope of this branch: M1 (sections 1–3), plus the M1 calculation contracts in sections 4, 8 and 9.** M2–M5 are open. “Partial” means not a release claim.

| Spec | Status | Main implementation / verification |
|---|---|---|
| §1 persistent private club, repeatable tests and sandbox fixtures | Implemented for local use | `compose.yaml`, `db/001_training.sql`, `scripts/db.mjs`, `scripts/seed.mjs`, `README.md`, CI. |
| §1 activation and retention analytics | Open | No dashboards or scheduled analytics. |
| §2 navigation, responsive identity and working deep links | Implemented for the training loop | `components/society.tsx`, `app/style.css`, `public/shield.svg`; 360px and 1440px Playwright walkthrough in `tests/preview.spec.ts`. Workout deep links resolve to the athlete’s authorized club. Competition navigation is a club records view until M2. |
| §2 installable PWA and offline workout reload | Implemented, install prompt not manually verified | `app/manifest.ts`, `public/worker.js`, `lib/client.ts`; offline Playwright. The service worker caches no authenticated payload. |
| §3A verification, club creation, invite preview/accept/revoke, removal, commissioner and owner role changes | Implemented with sandbox email only | `lib/server/auth.ts`, `lib/server/membership.ts`; invite expiry, reuse, revocation and club isolation in M1.1 test. |
| §3A onboarding, consent, visibility and sensitive fields | Partial | Initials, availability, units, timezone and summary consent; tests and goals are separate optional screens after onboarding. No avatar upload or derived health comparisons. |
| §3B templates, blocks, recurrence, immutable versions, per-athlete loads and calendar | Substantial | `components/plans.tsx`, `components/clubhouse.tsx`, `lib/server/plans.ts`; M1.2. Supports voting, meetup invitations/RSVP, percentages of lifting max and mile speed, lighter weeks, skip/copy/reschedule/overlap checks, and side-by-side review before opting into changes to future occurrences. No drag UI (accessible date picker is provided), time-of-day availability, or invitation delivery. |
| §3C strength/cardio recording and reliable sync | Partial | `components/workout.tsx`, `lib/server/workouts.ts`, `lib/workout-math.ts`; M1.3 and M1.4. Includes private notes/HR, work/warm-up/tested categories, rest timestamps, conflict choice, elevation, plate calculator and confirmed PRs. `lib/server/imports.ts` and `components/csv-import.tsx` handle mapped CSV preview/import, row errors and exact reimport dedupe. Form media/feedback, full cardio splits/zones, provisional PRs and broader CSV fuzzy matching remain open. |
| §3D clubhouse and scoped feedback | Partial | `lib/server/dashboard.ts`, `components/clubhouse.tsx`; M1.5. Feed refreshes every eight seconds with pagination, comments/deletion and claps, and derives PRs from stored visible results. Weekly totals and per-athlete drilldowns include planned completions, lifting volume, running miles and PRs. Richer reactions, mention/mute/report and notifications remain open. |
| §3E progress and goals | Partial | `components/people.tsx`, `lib/server/dashboard.ts`; M1.6. Numeric goals, archive/reopen, revision snapshots, benchmark entry, major benchmark protocols, charts and calendar-date overlays; advanced metric coverage, heatmap/ghost, alternate comparison axes and goal families/forecasts remain open. |
| §8 M1 database and integrity | Partial | PostgreSQL, composite FKs, default-deny RLS on tables, role/access checks in server endpoints, typed input schemas, transactional writes/outbox and receipts. No Supabase Auth, end-user SQL policies, private media, worker/scheduler, production monitoring, backup restore rehearsal or decade-volume/performance tests. |
| §8 privacy settings | Partial | Per-item visibility for workouts/tests/goals, no-cache authenticated API, private notes/HR, scoped JSON export, sign-out, leave and account deletion with transfer-first enforcement and a de-identified history key. No CSV export or media download yet. |
| §9 demo fixtures | Partial | Four members, outsider and empty club, 16 weeks each of training, editable templates, shared plan, group meetup, missed session, private results and tied benchmark. Competition fixtures and recovery exemption deferred to later milestones. |

## Acceptance gates

| Gate | Automated result checked in this branch |
|---|---|
| M1.1 | Separate authenticated clients verify invite preview, idempotent same-user accept, rejected token reuse by another user, expiry and revocation, and removed-member deep-link API denial. |
| M1.2 | 275 / 225 lb estimates produce 205 / 170 lb for the same 4×5 plan. A personal move preserves the original date and the other member’s schedule. Publishing v2 preserves v1 prescriptions; opting in preserves a rescheduled occurrence. |
| M1.3 | 225 × 5 × 3 plus warm-up yields 3,375 lb volume and a 262.5 lb estimate; no tested single. |
| M1.4 | Browser goes offline, checks two sets, reloads offline, queues Finish and reconnects. Identical retries produce one workout, one feed event and one observation. |
| M1.5 | A friend claps for a PR; a correction restores the previous club record. Switching to private removes the workout, observation, record and volume from that friend's authorized dashboard response, including inputs to the chart. |
| M1.6 | Mile test and goal store 53.3%; Vitest verifies conversion, DST, missing baseline, zero reps and competition ties. |
| M2.1–M5.2 | Open; outside this branch. |
