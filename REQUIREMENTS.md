# Requirements checklist

**Scope of this branch: M1 training and the M2 competition preview (sections 1–4, 8 and 9).** M3–M5 are open. “Partial” means not a release claim.

| Spec | Status | Main implementation / verification |
|---|---|---|
| §1 persistent private club, repeatable tests and sandbox fixtures | Implemented for local use | `compose.yaml`, `db/001_training.sql`, `scripts/db.mjs`, `scripts/seed.mjs`, `README.md`, CI. |
| §1 activation and retention analytics | Open | No dashboards or scheduled analytics. |
| §2 navigation, responsive identity and working deep links | Implemented for the training loop and competition | `components/society.tsx`, `app/style.css`, `public/shield.svg`; 360px and 1440px Playwright walkthrough in `tests/preview.spec.ts`. Workout deep links resolve to the athlete’s authorized club. Compete includes standings, player cards and club records. |
| §2 installable PWA and offline workout reload | Implemented, install prompt not manually verified | `app/manifest.ts`, `public/worker.js`, `lib/client.ts`; offline Playwright. The service worker caches no authenticated payload. |
| §3A verification, club creation, invite preview/accept/revoke, removal, commissioner and owner role changes | Implemented with sandbox email only | `lib/server/auth.ts`, `lib/server/membership.ts`; invite expiry, reuse, revocation and club isolation in M1.1 test. |
| §3A onboarding, consent, visibility and sensitive fields | Partial | Initials, availability, units, timezone and summary consent; tests and goals are separate optional screens after onboarding. No avatar upload or derived health comparisons. |
| §3B templates, blocks, recurrence, immutable versions, per-athlete loads and calendar | Substantial | `components/plans.tsx`, `components/clubhouse.tsx`, `lib/server/plans.ts`; M1.2. Supports voting, meetup invitations/RSVP, percentages of lifting max and mile speed, lighter weeks, skip/copy/reschedule/overlap checks, and side-by-side review before opting into changes to future occurrences. No drag UI (accessible date picker is provided), time-of-day availability, or invitation delivery. |
| §3C strength/cardio recording and reliable sync | Partial | `components/workout.tsx`, `lib/server/workouts.ts`, `lib/workout-math.ts`; M1.3 and M1.4. Includes private notes/HR, work/warm-up/tested categories, rest timestamps, conflict choice, elevation, plate calculator and confirmed PRs. `lib/server/imports.ts` and `components/csv-import.tsx` handle mapped CSV preview/import, row errors and exact reimport dedupe. Form media/feedback, full cardio splits/zones, provisional PRs and broader CSV fuzzy matching remain open. |
| §3D clubhouse and scoped feedback | Partial | `lib/server/dashboard.ts`, `components/clubhouse.tsx`; M1.5. Feed refreshes every eight seconds with pagination, comments/deletion and claps, and derives PRs from stored visible results. Weekly totals and per-athlete drilldowns include planned completions, lifting volume, running miles and PRs. Richer reactions, mention/mute/report and notifications remain open. |
| §3E progress and goals | Partial | `components/people.tsx`, `lib/server/dashboard.ts`; M1.6. Numeric goals, archive/reopen, revision snapshots, benchmark entry, major benchmark protocols, charts and calendar-date overlays; advanced metric coverage, heatmap/ghost, alternate comparison axes and goal families/forecasts remain open. |
| §8 M1 database and integrity | Partial | PostgreSQL, composite FKs, default-deny RLS on tables, role/access checks in server endpoints, typed input schemas, transactional writes/outbox and receipts. No Supabase Auth, end-user SQL policies, private media, worker/scheduler, production monitoring, backup restore rehearsal or decade-volume/performance tests. |
| §8 privacy settings | Partial | Per-item visibility for workouts/tests/goals, no-cache authenticated API, private notes/HR, scoped JSON export, sign-out, leave and account deletion with transfer-first enforcement and a de-identified history key. No CSV export or media download yet. |
| §4 championship | Implemented for the preview | `db/006_competition.sql`, `lib/competition.ts`, `lib/server/competition.ts`, `components/competition.tsx`. Twelve-week seasons, versioned frozen rules, baseline week, enrollment/exhibition, committed-week adherence, session-level recovery exemptions, manual challenge scores, withdrawal, provisional standings, review and revisioned final snapshots with privacy checks. No dedicated dispute inbox or bulk recovery pause. |
| §4 fair comparisons and player cards | Partial | Seven anchored attributes, 90-day shared/personal cards, provisional coverage, OVR, archetype, accessible radar data, history, next-point targets, season delta and trailing consistency/Workhorse. Recorded comeback baselines and Comeback Kid, club voting on alternate rules, pound-for-pound, Big Three, full record-holder history and advanced goal forecasts are open. |
| §9 demo fixtures | Partial | Four members, outsider and empty club, 16 weeks each of training, editable templates, shared plan, group meetup, missed session, private results, tied benchmark, active season, recovery exemption and prior archive rehearsal. No seeded final-award archive or upcoming combine. |

## Acceptance gates

| Gate | Automated result checked in this branch |
|---|---|
| M1.1 | Separate authenticated clients verify invite preview, idempotent same-user accept, rejected token reuse by another user, expiry and revocation, and removed-member deep-link API denial. |
| M1.2 | 275 / 225 lb estimates produce 205 / 170 lb for the same 4×5 plan. A personal move preserves the original date and the other member’s schedule. Publishing v2 preserves v1 prescriptions; opting in preserves a rescheduled occurrence. |
| M1.3 | 225 × 5 × 3 plus warm-up yields 3,375 lb volume and a 262.5 lb estimate; no tested single. |
| M1.4 | Browser goes offline, checks two sets, reloads offline, queues Finish and reconnects. Identical retries produce one workout, one feed event and one observation. |
| M1.5 | A friend claps for a PR; a correction restores the previous club record. Switching to private removes the workout, observation, record and volume from that friend's authorized dashboard response, including inputs to the chart. |
| M1.6 | Mile test and goal store 53.3%; Vitest verifies conversion, DST, missing baseline, zero reps and competition ties. |
| M2.1 | `tests/competition.spec.ts` checks 3/4 plus 2 extras → 75%, exemption → 100%, week-one baseline fallback, provisional and private card coverage, frozen rules, 72-hour review and frozen/revised snapshots. `tests/domain.unit.ts` verifies the weighted 78.0 example and provisional normalization. |
| M3.1–M5.2 | Open; outside this branch. |
