# Credits

## Style grammar
The three looks follow style prompts from the Lemo-Opuscar library
(https://github.com/lemomo-ai/lemo-opuscar): `one-bit-dither`, `woodcut`, `marker-paper`.
That library is made for 16:9 films rendered to MP4; nothing in it targets e-ink, portrait
screens or touch. Only the visual rules of each `STYLE.md` were followed. All code here is
written new for an interactive 864x1216 1-bit screen; no library code or text is copied.
The library's `*.md` files are CC BY-NC 4.0 with an added permission to follow them for
your own work; check that licence yourself before commercial use.

Where the styles were bent for 1-bit e-ink:
- one-bit-dither: 2D Canvas instead of a 3D render; dots are anchored to each object by
  translation only; 10 fps instead of 30.
- woodcut: no colour plate; no paper-peel transition; cuts are redrawn from fixed seeds.
- marker-paper: the red and blue "meaning" inks do not exist on 1-bit, so everything is the
  black marker; the boil runs only while something moves, so a finished picture is still.

## Fonts
Fredoka and Lilita One, SIL Open Font License 1.1 (see `fonts/OFL.md`). Chinese text uses
whatever CJK font the device has.

## Sound
All effects are synthesised in the browser (WebAudio). The word is spoken by the browser's
speech synthesis, where the device supports it.

## PAD port

The PAD version renders the prototype's scenes at 684 × 1216 through shared C
code. Its packed Latin glyphs were derived from Fredoka and Lilita One under
the included SIL Open Font License. IPA glyphs use DejaVu Sans. Chinese glyphs
use Droid Sans Fallback, copyright © 2006–2010 Google Corp., under the Apache
License 2.0. Both notices are included with the app. WebAudio synthesis and
browser pronunciation are carried over to the Web simulator.

Glyphs added later with `tools/add-glyphs.py`, including those in
`glyphs-passport.inc`, come from WenQuanYi Micro Hei, which derives from Droid
Sans Fallback and is offered under the Apache License 2.0 or GPLv3 with a font
embedding exception.

## Pronunciation model

The PAD lite_v1 phoneme model was trained on [LibriSpeech](https://www.openslr.org/12/) (Panayotov et al., 2015) using [LibriSpeech Alignments](https://zenodo.org/record/2619474) (Lugosch et al., 2019). The derived weights are distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
