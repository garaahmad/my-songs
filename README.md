# mySongs();

Ahmad's audio-only player — text-only, monospace, bracket links,
in the spirit of musicforprogramming.net. No video, no noise.

## How it works

- Upload your own audio files (MP3 / Opus / M4A / AAC / WAV / FLAC, max 50MB)
  through the `[upload]` form, protected by an admin token (`ADMIN_TOKEN` env var).
- Uploads are transcoded to Opus 96kbps with ffmpeg (~0.7MB per minute)
  and stored on a persistent disk (`DATA_DIR`, `/data` on Render) with a
  JSON index. Streaming supports HTTP Range (seeking, fast start).
- Playback is a plain `<audio>` element: `[play] [prev] [next] [random] [fav]`,
  seek bar, time readout, auto-advance, keyboard shortcuts.
- Only files the owner uploads are hosted. No YouTube downloading or
  URL fetching of any kind.

## Run

```sh
ADMIN_TOKEN=secret DATA_DIR=./data node server.js   # http://localhost:10000
```

Docker image includes ffmpeg. Deployed on Render as a Docker web service
(Starter) with a persistent disk mounted at `/data`.

## Catalogs & device recognition

- Mood catalogs (seeded: قديمة، جديدة، حب، قرآن) — create/rename/delete
  and move songs between catalogs; `[all]` shows everything.
- A long-lived first-party device cookie (`ms_device`, 1 year, SameSite=Lax)
  keys per-device state on the disk: favourites, last catalog, last song +
  playback position (resume), volume and random preference.
- Entering the admin token once sets an httpOnly `ms_admin` cookie
  (SHA-256 of the token) so uploads don't need retyping; `[logout]` clears it.
  Recognition is per device/browser; clearing cookies resets it.
