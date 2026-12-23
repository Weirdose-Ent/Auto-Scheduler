# Caption test page (throwaway)

A test of captioning a video on the phone itself, before anything goes into the
real phone site. It is only ever published as a Cloudflare Pages *preview* of
`auto-scheduler-view` (branch `caption-test`), which sits behind the same
Cloudflare Access sign-in. It never touches view.weirdose.com or its data.

- The video stays on the device. Its sound is first compared with the saved songs
  (`src/match.js`). A clip of a known song gets that song's own words and times.
- Otherwise the sound goes to `/transcribe`, which asks Workers AI for the words:
  `whisper-large-v3-turbo`, then `nova-3` too when few words came back.
- Song files are made with `make-song.mjs` and kept in the browser. They hold
  lyrics and sound, so never commit one: this repository is public.
- `src/captions.js` is a canvas version of `resolve/caption_render.py` and
  `build_phrases` in `resolve/captions.py`, reading the same style files.
- The preview environment needs an AI binding called `AI`.

`npm install && npm run build` puts the page in `dist/`.
