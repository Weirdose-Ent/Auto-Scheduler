# Shorts pipeline (DaVinci Resolve)

Turns any clip, landscape or portrait, into a captioned 1080×1920 short with DaVinci
Resolve Studio, with no clicks: it opens Resolve, reframes landscape clips on the speaker with Resolve's
**Smart Reframe**, transcribes the audio with Resolve's own speech-to-text, adds
captions in the group's style and renders the result.

Covers P3 (9:16 conversion with face tracking) and P4 (captions + Resolve script)
in the vault plan.

## What you need

- DaVinci Resolve **Studio** 19.1 or newer (tested on 21.1.2, Windows). Smart Reframe
  and the subtitle API don't work in the free version. Teammates' Macs need Studio too.
- Python 3.8+ (`py -3` on Windows, `python3` on macOS).
- In Resolve: Preferences → System → General → *External scripting using* = **Local**.
- Optional: `ffprobe` on the PATH, so the project takes the first clip's frame rate.

## Run it

```sh
# Windows
py -3 shorts_pipeline.py --style styles/presets/chivo-mono-hook.json --out "D:\Shorts\out" "D:\Footage\clip1.mp4" "D:\Footage\clip2.mp4"

# macOS
python3 shorts_pipeline.py --style styles/default.json --out ~/Movies/Shorts --folder ~/Movies/Footage
```

Each run makes a new Resolve project (`Daily Dose Shorts <date time>`, or `--project`),
so nothing in existing projects is touched. For each clip you get:

- `<name> - 9x16.mp4`: the finished short
- `<name>.srt`: the captions as text, handy for platforms that take a caption file
- `report.json`: one entry per clip (status, output, srt, errors) for the desktop app

**Portrait and square clips** keep the whole picture and just get captions. A 9:16 clip
fills the frame as filmed; other shapes (4:5, square) sit over a blurred copy so the sides
aren't cut off. `--layout` and `--no-reframe` don't affect them.

**Landscape clips.** `--layout` picks how they go to 9:16:

- `follow`: Smart Reframe follows the main subject (one speaker).
- `wide`: the whole shot across the width, over a blurred copy of itself, so nobody is cut out.
- `auto` (default): counts faces on 9 frames and uses `wide` when most of them show two or
  more, otherwise `follow`. Counting needs OpenCV 4 (`py -3 -m pip install "opencv-python<5"`).
  Without it, `auto` behaves like `follow`. The face detector only sees faces turned towards
  the camera, so profile shots stay on `follow`; use `--layout wide` for those.

If no face is found, Smart Reframe still tracks the main subject and otherwise holds the
centre, which is the fallback.

Useful options: `--render-preset "Shorts 30M"` (start from one of your Resolve render
presets), `--no-render` (stop so you can check the timeline in Resolve first),
`--no-reframe`, `--no-captions`, `--language auto`. `--help` lists them all.

## How each step works

| Step | Resolve API |
|---|---|
| Open Resolve | `DaVinciResolveScript.scriptapp("Resolve")`; if that fails the script starts Resolve and waits for it |
| 9:16 timeline | project `timelineResolutionWidth/Height` = 1080×1920, `timelineInputResMismatchBehavior` = `scaleToCrop` |
| Face tracking | `TimelineItem.SmartReframe()`, then `Project.GetSmartReframeStatus()` until Complete. Portrait and square clips are skipped |
| Wide layout | a second copy on a new track, zoomed so the whole picture fits, also used for 4:5 and square clips (`SetProperty("ZoomX"/"ZoomY")`); the bottom copy gets a Fusion Blur node (`AddFusionComp`) |
| Transcription | `Timeline.CreateSubtitlesFromAudio()` with the style's characters per line; non-speech tags like `(music)` are dropped |
| Styled captions | Each subtitle block is split into words (time shared by word length) and grouped by `words_per_caption`. One Text+ per caption is made on a helper timeline, then cut into the short on a new video track with `MediaPool.AppendToTimeline` (the API can't trim titles directly) |
| Render | `LoadRenderPreset` or H.264 MP4, `SetRenderSettings`, `AddRenderJob`, `StartRendering` |

## Caption looks to pick from

Make shorts shows a grid of caption looks with a preview of each. The pick is remembered
per group on each computer. From the command line pass the file: `--style styles/presets/karaoke.json`.

| Look | File | What it does |
|---|---|---|
| Gluten Pop (house) | `styles/default.json` | From past videos: Gluten Bold with bouncy letters, one word, white with a green outline, low in the frame |
| Classic highlight | `presets/classic-highlight.json` | Bold capitals, 3 words, bottom centre; the spoken word turns yellow and grows |
| Left block | `presets/left-block.json` | Lines stacked down the left over a dark fade, a different font per line |
| Karaoke | `presets/karaoke.json` | A short sentence on a dark card; spoken words light up, the rest are dimmed |
| Pop box | `presets/pop-box.json` | Heavy type; the spoken word sits on a coloured box |
| Big punch | `presets/big-punch.json` | One huge tilted word at a time, colours swapping |
| Editorial | `presets/editorial.json` | Serif italic, sentence case with punctuation, soft shadow |
| Label | `presets/label.json` | Lower-case typewriter text on white tags; spoken word in red |
| Marker | `presets/marker.json` | Hand-drawn marker capitals, tilted; spoken word in pink |
| Chivo Mono Hook | `presets/chivo-mono-hook.json` | From past hook titles: Chivo Mono Bold, lower case, near the top |
| Poppins Subtitle | `presets/poppins-subtitle.json` | Lower case, two rows of three words, commas kept |
| Poppins Clean | `presets/poppins-clean.json` | From profile cards: Poppins SemiBold, white, pink glow |
| Gochi Hand | `presets/gochi-hand.json` | From credits and handles: Gochi Hand, white lower case |
| MV Boli Shout | `presets/mv-boli-shout.json` | From "OUT NOW!": MV Boli capitals (stand-in: Permanent Marker) |

Looks are named after their font, not after people. **Customise this style…** in Make shorts
opens an editor with a live preview: font and weight (any font on the computer, plus the ones
that ship with the app), size, letter case and spacing, words on screen, words per row, rows,
text and highlight colours, highlight type, outline, shadow, card, height, width and tilt.
Saved styles go in the app's data folder (`caption-styles/`), so app updates keep them.

`font` can be a file in `fonts/` or a family name with an optional `weight`
(`"font": "Chivo Mono", "weight": "Black"`); `font_index.py` finds families in `fonts/` and the
computer's font folders, variable fonts included. A font that isn't on a teammate's computer
uses the style's `stand_in` (a font that ships with the app). MV Boli (Windows) is not shipped.
ADELIA and Nordic Whimsy (used in past videos) are personal-use or paid fonts, so their looks
were remade with free lookalikes Leon picked: Gluten Bold with `bounce` and Gochi Hand.
`bounce` {`angle`, `lift`} tilts and lifts each letter a little, the same way in every frame.

These are **overlay** styles (`"mode": "overlay"`): `caption_render.py` draws each caption
step as a transparent 1080×1920 PNG with Pillow and the fonts in `fonts/`, and the script lays
the stills on a new video track as one image sequence at the timeline frame rate (Resolve ignores the length asked for single stills). That's what makes per-word highlights and mixed fonts possible,
which Text+ can't do from a script. Highlight looks get one image per word, the others one per
phrase. The images are kept in `caption images/` in the output folder.

- Needs Pillow: `py -3 -m pip install pillow` (Make shorts offers an **Install it** button).
  Without it, an overlay style falls back to plain Text+ in its colours.
- Text is kept inside the area no app covers on a 1080×1920 frame: x 60–900, y 250–1420
  (TikTok, Reels, Shorts and Facebook put buttons on the right and text at the top and bottom).
- Fonts are free to use and ship with the app: Anton, Archivo Black, Bebas Neue, Chivo Mono, Instrument
  Serif, Gluten, Gochi Hand, Montserrat, Playfair Display, Poppins, Space Mono (SIL Open Font License) and
  Permanent Marker (Apache 2.0). Licences are in `fonts/licenses/`.
- Overlay fields: `layout` (`lines` or `left_block`), `words_per_caption`, `max_chars`, `case`
  (`as-is`, `upper`, `lower`, `title`), `font` (file in `fonts/`), `size` (px), `color`,
  `stroke` {`color`, `width`}, `shadow` {`opacity`, `offset`, `blur`}, `box` (card behind the
  phrase, or `per_line`), `highlight` {`mode`: `color` | `box` | `karaoke` | `none`, `color`,
  `scale`, `upcoming_opacity`}, `anchor` [x, y] (0–1 from top left), `max_width`, `max_lines`,
  `rotate`, `rotate_alternate`, `colors_cycle`. `left_block` adds `lines` (font per line),
  `words_per_line`, `panel` and `accent_bar`.
- `python3 make_previews.py --out ../src/assets/captions` redraws the previews the app shows: `<name>.png` is just the words (transparent, cropped close; the picker shows these by default) and `<name>.jpg` the caption over a stand-in video frame.

## Caption styles (data from past shorts)

A style is a JSON file per **group**. Styles never mix groups, the same rule as the rest
of the app.

`extract_style.py` reads the Text+ captions in a past short and writes the style for you:

```sh
py -3 extract_style.py --project "My Shorts" --timeline "CaptionWords" --group mygroup --name "Font Name Look" --out styles/mygroup.json
```

It takes the most common font, size, colours, outline and position, the usual number of
words per caption, the letter case and whether punctuation is shown. It only reads the
project. Gluten Pop's settings came from 142 captions this way.

Fields: `mode` (`textplus`, or `subtitle` to keep Resolve's subtitle track and burn it
in), `words_per_caption`, `case` (`as-is`, `lower`, `upper`), `remove_punctuation`,
`font`, `font_style`, `size`, `color` (RGB 0–1), `outline` {`enabled`, `color`,
`thickness`}, `center` [x, y] (0–1, from bottom left), `chars_per_line`, `min_frames`.

## Tests

The caption timing code runs without Resolve:

```sh
python3 -m unittest discover -s resolve/tests
```
