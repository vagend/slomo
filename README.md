# SloMo

A Chrome extension for practicing music. Change the pitch and speed of any song
or video, loop the hard parts, and shape the sound with an EQ.

## What it does (version 0.9)

- **Power switch:** turn SloMo off in every tab with one click (top of the
  side panel). Videos then play with their original pitch, speed and sound;
  your settings are kept for when you turn it back on. The toolbar button shows
  OFF while it's off.

- **Pitch:** shift up or down by up to 12 semitones, with fine-tuning in cents.
  The speed stays the same, and voices keep sounding natural instead of like
  chipmunks or monsters.
- **Formant:** change the tone of voices and instruments (brighter or darker)
  without changing the pitch. 0 = natural. Untick the box to bypass it, so the
  tone moves with the pitch as in a classic pitch shifter.
- **Engine:** Studio (the Rubber Band Library, the default: cleanest sound,
  most accurate formants, best on guitar bends and vibrato, 64 ms delay),
  Smooth (Signalsmith Stretch), Tight (Signalsmith with a shorter window) or
  Basic (SloMo's own simpler shifter). Applies to all tabs.
- **Speed:** 25% to 200% without changing the pitch. With the Studio engine,
  Chrome changes the speed like a record and Rubber Band puts the pitch and
  tone back, which sounds much cleaner at slow speeds than Chrome's own
  pitch-keeping (used with the other engines, and when Studio can't start).
- **Loops:** set A and B points (buttons, drag on the timeline, or nudge), and
  save as many named loops per song as you like. Zoom the timeline (+/−,
  "Fit loop", or scroll on it; Shift+scroll moves along) down to a 1-second
  window to set the points to the hundredth of a second. A strip under the
  zoomed timeline shows the whole song; drag its box to move around.
- **Equalizer:** bass, mid and treble, ±12 dB.
- **Lyrics on the video** (Lyrics tab):
  - Find synced lyrics on [LRCLIB](https://lrclib.net), a free lyrics
    database. Artist and song are filled in from the video title.
  - Or paste your own (plain text or `.lrc`), or open an `.lrc` file, and tap
    Space as each line starts to sync them. Backspace undoes a tap.
  - Nudge all lines earlier or later, re-sync parts, and save the result as an
    `.lrc` file.
  - Change one line's time (nudge, type a time, or "Set to now" while it
    plays). With "Move all later lines too" on, every later line moves by the
    same amount, e.g. to fix everything after a solo in one go. Undo is there.
  - Lyric-video looks, as in the metal lyric video maker: 12 fonts (Metal
    Mania, New Rocker, Blackletter, Pirata One, Grenze Gotisch, Nosifer,
    Eater, Germania One, Cinzel, Black Ops One, Bebas Neue, Oswald) plus your
    own .ttf/.otf/.woff fonts; animations (slam with screen shake, glitch, burn
    in, shatter, word punch, typewriter, fade); text and glow colours, glow
    amount, outline, ALL CAPS, chrome metal fill, size, position, next line,
    and a "dim video" slider. Quick looks (Metal, Chrome, Gothic, Horror,
    Poster, Karaoke, Clean) set several of these at once.
  - Works in YouTube fullscreen, follows speed and loops, and allows for the
    pitch engine's delay.
  - **Make a video:** record the whole song, the A–B loop, or from the
    current spot. SloMo draws the video picture and your lyrics (same look and
    animations as on screen) into a video file, with the sound as you hear it
    (pitch, speed, EQ), and saves it to your Downloads as MP4 (WebM where MP4
    isn't available), up to 1080p. It records in real time; keep the tab
    visible while it does. Lyrics and music are usually copyrighted: fine for
    your own practice, but posting them publicly can get them taken down.
  - Lyrics are saved per song.
- **Remembers each song:** pitch, speed, EQ and loops are saved per video or
  file and come back the next time you open it.
- **Local files:** a built-in player for MP3, WAV, M4A, MP4 and other files on
  your computer.
- **Side panel:** the controls stay open next to the page.
- **Keyboard shortcuts:** Alt+Shift+↑/↓ for pitch, Alt+Shift+→/← for speed.
  Power, loop on/off, formant on/off and reset can be given keys at `chrome://extensions/shortcuts`.

## Install (developer mode)

1. Download this repository (**Code → Download ZIP** on GitHub) and unzip it.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (the one that
   contains `manifest.json`).
5. Pin SloMo to the toolbar (puzzle-piece icon → pin).
6. **Reload any tabs that were already open**, then click the SloMo button
   to open the side panel.

To update later, download the new version, replace the folder, and click the
reload arrow on SloMo's card in `chrome://extensions`.

## Where it works

| Site | Speed and loops | Pitch and EQ |
| --- | --- | --- |
| YouTube, YouTube Music | Yes | Yes |
| Local files (built-in player) | Yes | Yes |
| Most sites that play video or audio | Yes | Usually |
| Spotify, Netflix and other DRM-protected sites | Yes | No |
| Sites that stream audio from another server without permission | Yes | No |

When pitch and EQ can't work on a page, the side panel says so. Speed and loops
still work there.

The first time you change the pitch or EQ on a page, the browser may ask you to
click the page once. Browsers block sound changes until you interact with a
page.

## Privacy

SloMo only talks to the internet when you search for lyrics: it then sends the
artist and song name to lrclib.net. Everything else stays in your browser.

## How it works

- `vendor/rubberband/`: the [Rubber Band Library](https://breakfastquay.com/rubberband/)
  by Breakfast Quay, compiled to WebAssembly by Dani Biro
  ([rubberband-wasm](https://github.com/Daninet/rubberband-wasm)), used by the
  Studio engine through `src/dsp/rubberband-worklet.js`. It is licensed under
  the GNU GPL v2 (see `vendor/rubberband/LICENSE`): if you share SloMo with
  others, it has to be under the GPL too, with its source code available.
- `vendor/signalsmith-stretch/`: [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/)
  by Geraint Luff / Signalsmith Audio (MIT licence), the main pitch and formant
  engine. It runs as WebAssembly on Chrome's audio thread and adds about 120 ms
  of delay while pitch or formant is changed. The side panel footer shows which
  engine is running.
- `src/dsp/pitch-shifter.js`: SloMo's own backup engine, used on sites that
  block WebAssembly: a phase-vocoder pitch shifter with phase
  locking around spectral peaks. It measures each moment's spectral envelope
  (cepstral smoothing) and puts it back after shifting, so formants stay where
  they were. It adds about 32 ms of delay, and only while pitch or formant is
  changed.
- `src/dsp/pitch-worklet.js`: runs the shifter on Chrome's audio thread
  (AudioWorklet). On sites whose security rules block that, the extension falls
  back to a ScriptProcessor running the same code.
- `src/content/`: finds the playing media on a page and applies the settings.
  Speed uses the browser's own pitch-preserving playback rate.
- `src/content/lyrics.js`: stores lyrics per song, tap-to-sync, and draws the
  lyrics over the video.
- `src/content/recorder.js`: the lyric video recorder (canvas + MediaRecorder;
  the picture is held back by the pitch engine's delay so it stays in sync
  with the sound).
- `src/shared/lyrics-util.js`: LRC reading/writing, guessing artist and song
  from a title, LRCLIB search.
- `src/shared/lyric-looks.js`: the lyric fonts, animations and quick looks.
- `fonts/`: the 12 lyric fonts, all under the SIL Open Font License (see the
  OFL files), from [Google Fonts](https://github.com/google/fonts).
- `src/sidepanel/`: the side panel UI.
- `src/player/`: the local file player.
- `src/background/`: opens the side panel and handles keyboard shortcuts.

## Tests

```bash
npm test
```

This checks that the pitch shifter hits the right frequency (within 5 cents),
keeps the volume steady for shifts from −12 to +12 semitones, and keeps
formants in place (or moves them when asked).

## Planned

- Next: clips and sequences, varispeed, vocal reducer, sync across computers.
- Version 3: tempo detection, chord detection, stem separation.
