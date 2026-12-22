# Caption test page (throwaway)

A test of captioning a video on the phone itself, before anything goes into the
real phone site. It is only ever published as a Cloudflare Pages *preview* of
`auto-scheduler-view` (branch `caption-test`), which sits behind the same
Cloudflare Access sign-in. It never touches view.weirdose.com or its data.

- The video stays on the phone. Only its sound is sent, to `/transcribe`, which
  asks Workers AI (`whisper-large-v3-turbo`) for the words and their times.
- `src/captions.js` is a canvas version of `resolve/caption_render.py` and
  `build_phrases` in `resolve/captions.py`, reading the same style files.
- The preview environment needs an AI binding called `AI`.

`npm install && npm run build` puts the page in `dist/`.
