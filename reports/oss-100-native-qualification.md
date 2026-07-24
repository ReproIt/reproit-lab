# OSS-100 native deferred-target qualification

This review covers the 18 deferred Flutter, Android, and WinUI rows in
`oss-100.json`. It does not promote or enable a target. Shared `targets.json`
was not modified, no application backend was contacted, and no credentials were
used.

## Outcome

Four targets are conditional candidates for a credentials-free, local-only
native smoke: LocalSend, Kazumi, SimpMusic, and DevToys. None is executable by
the current lab campaign yet. Each needs lifecycle fields that `lab.mjs` cannot
currently express, and each still has a native setup blocker documented in the
companion JSON.

| Target | Route | Result | Main blocker |
| --- | --- | --- | --- |
| LocalSend | Flutter on reset iOS simulator | conditional | Reproit test overlay and native lifecycle adapter absent |
| Kazumi | Flutter on reset iOS simulator | conditional | exact Flutter 3.44.5 and test overlay absent |
| SimpMusic | Appium on reset Android AVD | conditional | Android platform 37 absent, required submodule not prepared |
| DevToys | UIA on reset Windows VM | conditional | VM gateway currently unreachable |

The pinned DevToys Windows project is WPF with `BlazorWebView`, not WinUI 3.
It remains technically driveable by Reproit's Windows UIA backend, but the
catalog platform label should not be used as evidence of WinUI coverage.

## Native host evidence

- Flutter 3.44.2 stable and Dart 3.12.2 are installed.
- Android SDK platforms 34 through 36.1 and build tools through 36.0.0 are
  installed. Five arm64 AVDs exist, including `ReproitValidation_API36`.
- Android Studio JBR 21.0.9, Appium, UiAutomator2, and XCUITest are installed.
- No Android device was attached during review.
- The required Windows chain failed at its first hop with
  `ssh: connect to host zgx-5a09.local port 22: No route to host`.

## Safety boundary

Every proposed run starts from a reset simulator, emulator, or VM; disables
runtime external networking before application launch; denies permissions; and
uses a small navigation-only action allowlist. Android jank findings remain
disabled. Sending files, playback, downloads, authentication, external links,
system changes, extension installation, and host filesystem access are denied.

The exact proposed setup, launch identifiers, time budgets, action budgets,
and per-target blockers are recorded in
`oss-100-native-qualification.json`.

## Remaining deferred targets

The other 14 targets remain deferred. Twelve were reviewed from pinned catalog
metadata only, so no repository-specific build or launch claim is made. The two
other pinned-source reviews were also deferred:

- Pixiv Shaft embeds Firebase configuration and a default external event
  endpoint, with no verified offline flavor.
- RyTuneX exposes direct Windows service, package, registry, and policy changes,
  and the current runner cannot enforce read-only navigation.

The exact blocker for every one of the 18 rows is in the JSON report.
