# Narcissolo

A light, open tablature editor that **writes the tab while you play**, from a MIDI instrument or straight from your guitar.
It runs in the browser, uses one runtime dependency ([alphaTab](https://alphatab.net)), and nothing you open or record leaves your computer.

**[Open Narcissolo](https://alessiomoraschini.github.io/GuitarBro/)** in Chrome or Edge. Press **Install app** to keep it as a desktop app that also works offline.

User guide: [English](https://alessiomoraschini.github.io/GuitarBro/guide.html), [Italiano](https://alessiomoraschini.github.io/GuitarBro/guida.html)

> Early demo. Expect rough edges.

## What it does

- Opens Guitar Pro 3 to 8 files and MusicXML, saves `.gp` where you choose
- Plays at 0.5x, 0.75x, 0.8x, 0.9x, 1x or any custom speed, with optional metronome and count-in
- Records while the other tracks play, from a MIDI or audio input
  - rhythm quantized to 1/8, 1/16, 1/32 or 1/64
  - dynamics fixed (ppp to fff) or detected, with adjustable sensitivity
  - fingering chosen to keep the hand still; every take is a single undo step
- Adds and renames tracks: guitars from standard to drop C, 7-string, acoustic and bass
- Basic editing: frets, lengths, dots, dynamics, hammer-on, bend, vibrato, palm mute, let ring, dead notes. Bars always stay complete
- Lets you hear yourself in real time: MIDI plays with the sound of the track, audio input is passed through (off by default)
- Track and bar navigator with mute, solo and volume
- Guitar Pro 7 and 8 sounds, opened, edited and saved back
  - pedals and amps: turn the knobs, switch on and off, reorder, add, remove
  - the studio instruments of Guitar Pro 7, or the MIDI ones for files from Guitar Pro 3 to 6
  - automation of tempo, time signature, sound, volume and pan, for tracks and master, drawn under the bars

## Improvise

Press **Scales**. No recording needed.

- Ranks the scales that fit the selected part, or the whole track when nothing is selected, by the share of playing time inside each scale; notes left out are listed. It can also look at all tracks together
- Changes tempo and time signature of the song or of the selected bars, keeping either the bars or every note
- 128 built-in sounds to give to a track
- Select by dragging or with Shift+click, on the score or on the bars below
- Draws your instrument, whatever the track is: guitar in several tunings, bass or keyboard, seen by the player or in tab order
- Shows the notes you play as you play them, and during playback the notes of the current bar
- **Loop** repeats the part, **H** turns your own sound on and off

Experimental: chords from audio, bend and vibrato detection.

## Record your first take

Open **Settings**, allow MIDI or audio input, choose the source and press **Test input** to check the signal. Then select a track and a bar, then press the red button.
If notes land late, press **Measure it** in Settings and play on the clicks. Use headphones when recording through a microphone.

| Key | Action |
| --- | --- |
| Arrows | Move between beats and strings |
| 0-9 | Fret |
| + / - / . | Shorter, longer, dotted |
| X, Delete | Dead note, remove note |
| Space, R, M, L | Play, record, metronome, loop |
| Drag, Shift+click, Esc | Select a part, clear the selection |
| K | Lock the scale |
| A | Automation |
| N, H | Scales panel, hear yourself |
| Ctrl+Z, Ctrl+Y, Ctrl+S | Undo, redo, save |

## Known limits

- Effects are edited and saved for Guitar Pro, not heard here yet. The same goes for master pan and gradual tempo changes
- Pedal knobs have no names: the file does not store them. Effects can be added only when their number of controls is known
- Instruments that exist only in Guitar Pro 8 are kept when a file has them, but are not in the list
- Effects can be read only from `.gp` files, not `.gpx`. Files are always saved as `.gp`
- While recording, notes appear in a live strip and reach the score when you stop
- Recording replaces the bars you played in and leaves silent bars untouched
- No triplets when recording; drum tracks are view only
- From audio, octave doublings inside chords may be missed, and notes played over strings left ringing are less reliable

## Development

Needs [Node.js](https://nodejs.org) 22.12 or later. Every push to `main` is tested and published to GitHub Pages.

```sh
npm install
npm run dev
npm test                    # unit tests
npm run build && npm run e2e   # drives a real headless Chrome (Node 22.18+)
```

`src/core` is pure logic (quantizing, dynamics, fingering, audio analysis), `src/input` the devices, `src/score` the score model, `src/ui` the interface.

## License

[MPL-2.0](LICENSE). alphaTab is MPL-2.0; it ships the Bravura font (SIL OFL) and the Sonivox sound font (Apache 2.0).
Guitar Pro is a trademark of Arobas Music, which is not affiliated with this project.
