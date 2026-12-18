# Iron Society iOS companion

This optional target syncs supported Apple Health workouts only. It does not read body mass, heart rate, sleep or recovery, and it never writes Health data. The lock-screen widget is a generic shortcut with no access to the HealthKit entitlement or the pairing Keychain entry.

## Signing and running

1. On macOS with Xcode 15 or newer and XcodeGen, run `cd ios && xcodegen generate`. Open `IronSociety.xcodeproj`; this repo tracks `project.yml` rather than the generated project.
2. Choose your Apple Developer signing team for both targets. Set bundle and App Group IDs that your team owns. If you change the group ID, update both targets in `project.yml` and `Shared/WidgetPreferences.swift`; keep the same group on both targets. Enable HealthKit on the companion App ID and App Groups on both App IDs.
3. Install the app on a supported iPhone running iOS 17 or later. The device needs HTTPS access to the Iron Society instance, which must have applied migration 010. Open the regular web app, sign in, select a club and create an Apple Health pairing code from **Connections**. Paste the HTTPS origin and one-time code into the companion within five minutes. The resulting token stays in device-only Keychain storage; replacing the pairing revokes the old token.
4. Tap **Choose workout permission**, then **Sync new workouts**. The phone sends private workout summaries and deletions in batches; the local HealthKit anchor advances only for processed results. An empty result does not establish whether permission was denied. Denying permission prevents new HealthKit reads; it does not delete data previously sent. Use the web app’s **Revoke and remove provider data** for that.

## M5.2 device verification checklist

Device checks are **not run** in the Linux environment. The server-side Playwright test uses synthetic payloads and does not stand in for these checks:

- [ ] Grant workout read access and verify one visible imported private workout; verify no heart rate, body mass or other permission is requested.
- [ ] Sync twice, add one supported workout, then sync again. Only one new workout should appear. Delete one existing Health record and confirm the next sync reflects that deletion.
- [ ] Deny or remove HealthKit read permission and confirm no new workout is uploaded. Revoke the pairing in Connections and check that a device sync with a pending workout is rejected.
- [ ] Add the rectangular and circular widgets to a locked iPhone. With the opt-in toggle off, check that only the neutral shield appears. Turn the toggle on and verify that only the generic label is added, with no workout, member, date, club or credential information. Unpair and check the label is removed again.
