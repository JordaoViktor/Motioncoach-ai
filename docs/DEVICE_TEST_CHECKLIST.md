# Real-device manual test checklist

Status in this build environment: **not executed on physical phones** (no device
available). Complete and record this checklist before claiming iOS Safari or Android
Chrome compatibility. Desktop Chromium emulation is not a substitute.

Record: device model, OS version, browser/PWA version, date, tester, build commit,
model asset version.

## Both platforms

- [ ] Fresh install: PWA installs (Android `Install app`, iOS Share → Add to Home
      Screen); icon, name, splash/theme colors and standalone display look correct.
- [ ] Viewport: safe-area insets, portrait layout, large touch targets, visible
      keyboard focus, no horizontal scroll, dynamic type readable.
- [ ] Camera permission: denied → clear error + retry + manual fallback; granted →
      front camera default, rear camera switch works, mirrored front preview option
      does not affect angles/counts or labels.
- [ ] Camera requires HTTPS: confirm `http://LAN-IP` is rejected with secure-context
      error and trusted HTTPS works.
- [ ] Stop/cleanup: finish set, pause, route exit and switching camera stop camera
      tracks (camera indicator turns off); backgrounding/locking stops camera and
      requires explicit resume; no continuous worker after leaving session.
- [ ] Framing: video aspect ratio correct (`object-fit: contain`), skeleton overlay
      aligns with body, overlay line/joint visibility correct in light/dark.
- [ ] Calibration: capture start/end works; poor calibration rejected with reasons;
      skip uses labeled experimental defaults; saved calibration opt-in works.
- [ ] Counting: validate one set each for biceps curl, squat, push-up, lateral raise
      (bilateral default + unilateral option). Check no false counts on static hold,
      threshold oscillation, reverse motion, partial rep, walking out of frame.
- [ ] Review/save: detected vs confirmed values distinct; manual edit source
      `camera_corrected`; manual mode source `manual` with no detected value;
      optional load kg + per-dumbbell/total/bodyweight; RPE/notes.
- [ ] Rest timer: starts after save, deadline accurate after backgrounding, skip and
      +15s work; next set requires user action (no auto camera).
- [ ] Offline: "Preparar uso offline" completes; airplane mode: app shell reloads,
      manual mode and demo mode work, saved history persists; reconnect syncs outbox;
      repeated retry creates no duplicate sets (check server).
- [ ] Voice: enable speech, unlock in user gesture, hear count/target/tracking-lost/
      rest-complete in pt-BR if voice installed; fallback silent without errors;
      cancels on pause/exit; never requests microphone.
- [ ] Screen Wake Lock: acquired only during active set when supported; released on
      pause/exit; fallback hint shown when unsupported.
- [ ] Performance diagnostics (enable in Settings): record inference FPS, p95
      inference ms, dropped frames, tracking coverage, model delegate/provider for a
      30–60s set; verify adaptive reduction if device is slow. Report real numbers,
      not estimates.
- [ ] Accessibility: keyboard navigation, screen reader labels for rep count/timer/
      controls, status not conveyed by color alone, reduced-motion respected.
- [ ] Privacy: network capture shows no camera frames/landmarks leaving device; API
      requests only confirmed aggregates; no third-party hosts.

## iPhone (Safari installed PWA)

- [ ] Add to Home Screen instructions and standalone launch.
- [ ] Front/rear camera switch, playsInline/muted, orientation change keeps controls.
- [ ] Background/lock behavior stops camera; resume needs tap.
- [ ] Speech unlock inside user gesture; voice availability/fallback.
- [ ] Offline reload from installed icon; storage eviction warning/readiness.
- [ ] Wake Lock support/fallback.

## Android (Chrome installed PWA)

- [ ] Install prompt or menu install; standalone launch.
- [ ] Camera switch, pause/resume, permission persistence.
- [ ] Offline reload; background/foreground behavior.
- [ ] Speech voices and wake lock behavior.

## Measured results log (fill on device)

| Device | OS/Browser | Model | FPS | p95 ms | Dropped | Coverage | Exact sets / tested | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| _(untested)_ | | | | | | | | |
