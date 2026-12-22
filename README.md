[![make.fun bounty](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600)
[![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/lebahclipper/pasar-malam-gp/rank.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600)
[![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/lebahclipper/pasar-malam-gp/reward.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600)

# PASAR MALAM GP

![PASAR MALAM GP cover](screenshots/1-start.jpg)

Eight karts, three laps, one night market. Race a circuit threaded between
sate stalls, es teh carts and jagung bakar grills under strings of magenta,
teal and amber festoon lights, with a lit ferris wheel turning in the
infield. Start fifth on the grid, drift the S-curves to bank a boost, grab
the floating item boxes, and be first across the chequered line.

## How to play

- **Grid start:** 8 karts (you + 7 rivals) launch on a 3-2-1-GO countdown.
- **Track:** a closed circuit with a long market straight, a tight east
  hairpin and an S-curve across the top; chequered kerbs and painted tyre
  stacks mark the edges, and leaving the asphalt slows you down.
- **Items:** drive through a floating `?` box to pick up one of four —
  **Cabai Boost** (chilli flame boost), **Durian Drop** (leave a spiky trap
  behind you), **Es Teh Shield** (one free hit) and **Petasan** (a
  firecracker blast that spins nearby rivals). Racers further back draw
  stronger items more often, so nobody is ever out of the race.
- **AI rivals** brake for corners, change lanes, dodge durians, use their
  items and can absolutely finish ahead of you.
- **HUD:** big LAP x/3 and position x/8, race timer, live standings,
  minimap with every kart, speedometer and a large held-item slot.
- **Finish:** full 1–8 results table with times and best laps, confetti and
  a JUARA 1 banner if you cross first — and a complete table if you don't.

## Controls

| Input | Action |
|---|---|
| ↑ / W | Accelerate |
| ↓ / S | Brake / reverse |
| ← → / A D | Steer |
| SHIFT / SPACE | Drift (release to spend the charge as boost) |
| E / click | Use item |
| ENTER / click | Start / race again |
| P | Pause |
| R | Restart race |
| M | Mute |

## Run it

Static files, no build step, no network: serve `game/` with any static
server (for example `node serve.ts`, then open the printed URL) or open
`game/index.html` in desktop Chrome. All art is drawn with canvas paths and
all sound is synthesised with WebAudio — there are no asset files.
`node main.ts` copies `game/` and `screenshots/` to `/output` (or
`$MAKEFUN_OUTPUT_DIR`) and writes `dossier.json`.

Screenshot states are reproducible with `?shot=start|midrace|item|finish&seed=7`,
and `?sim=fast|slow` runs a full autopilot race for verification.
