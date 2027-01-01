# Sens Lab: blind FPS sensitivity optimizer

A desktop-browser aim trainer that finds a better mouse sensitivity *without asking the player which one feels better*.
The player just aims. During each of eight drills the app secretly changes the real camera sensitivity between short
sets of attempts. It measures performance, picks the next values to test from the results, and shows the values only
at the end. The winning setting is then checked against the player's current one in a fresh blind head-to-head.

TypeScript + Vite + Three.js. No account and no server: sessions are saved in the browser (IndexedDB) and can be
exported as JSON. First game profile: **VALORANT, mouse and keyboard, hip-fire** (see [docs/PROFILE.md](docs/PROFILE.md)).

## Run it

```sh
npm install
npm run dev        # http://127.0.0.1:5173
npm test           # automated tests (about 10 s)
npm run simulate   # Monte Carlo report -> docs/SIMULATION.md
npm run build      # static site in dist/, works from any static host or subfolder
npm run preview    # serve the built dist/ locally
```

Use Chrome or Edge for raw mouse input (`unadjustedMovement`). Firefox works, but falls back to OS-processed movement,
which the calibration measures and corrects (except for acceleration, which it detects and asks you to turn off).

## What a session looks like (about 45 to 55 minutes plus breaks)

1. **Setup:** in-game sensitivity, measured cm/360 and, optionally, DPI and vertical multiplier.
2. **Calibration:** slow and flick sweeps between ruler marks, then one sweep over your in-game 360 marks, which must turn 360°.
3. **Part 1, exploring:** flicks, micro-corrections and reactive tracking. Starts with ×0.8 / ×1 / ×1.25 (0.32 / 0.40 / 0.50).
   An interior winner narrows the spacing, an edge winner expands past the edge (within ×0.5 to ×2), and a noisy result
   is repeated once, then ends the search as inconclusive. At most 5 comparisons.
4. **Part 2, all drills:** the top two settings plus your own, across all eight drills. If drills disagree (for example
   0.32 wins micro-corrections and 0.50 wins tracking), their weighted midpoint is *tested* as a separate candidate;
   it is never assumed.
5. **Part 3, final blind check:** the chosen setting is frozen and played against your current one, with new target
   patterns, in balanced AB/BA order over 3 rounds × 8 drills.
6. **Results:** switch, keep, or not enough evidence, with the tested values, per-drill differences and the drills that drove the result.
7. **Next-day rematch:** only the blind check (about 15 minutes), pooled with the first day's.

Each drill starts with an unscored practice round. Breaks are offered every 6 minutes. Progress is saved after every
set. Losing pointer lock or focus discards and restarts the set in progress, and the interruption is logged.

## How the hidden experiment works

- **Set (block):** one drill at one sensitivity: 2 unscored adjustment attempts, then 6 scored ones (tracking: 1 + 3
  runs of 5 s). These are tunable per drill in `src/drills/specs.ts`. Every attempt is preceded by an identical 0.45 s pause.
  The gain is applied only in the pause before a set and the camera refuses gain changes during an attempt, so nothing
  ever changes mid-flick or mid-run.
- **Round:** every candidate plays the same multiset of target sizes, distances, directions and paths, shuffled. Rounds
  come in pairs with reversed order, rotated per drill, so warm-up and fatigue affect every candidate equally. Tracking
  paths are mirrored so each candidate gets left and right equally over a round pair.
- **Scores:** one number per set from scored attempts only (table on the results screen and in `src/scoring/metrics.ts`).
  They are compared as log ratios against your own setting's set in the same round. That makes them unit-free, so they
  can be combined with the fixed drill weights.
- **Decision:** the unit of evidence is one *paired set* (same drill, same round). One tracking run counts once, however
  many frames it had. "Switch" needs the 95% interval above zero, an estimate ≥ +3%, and most rounds in favour.
  "Keep" means the interval's upper end is below +3%. Anything else is "not enough evidence".

## Code map

| Concern | Files |
|---|---|
| Mouse input, Pointer Lock | `src/input/pointer.ts` |
| Camera conversion (counts → angle) | `src/camera/aim.ts`, `src/profile/valorant.ts` |
| Calibration analysis | `src/calibration/calibration.ts` |
| Drill logic (8 drills, time-based, no DOM) | `src/drills/runners.ts`, `src/drills/block.ts`, `src/drills/specs.ts` |
| Candidate selection and adaptive search | `src/search/experiment.ts` |
| Scoring and statistics | `src/scoring/metrics.ts`, `src/scoring/stats.ts` |
| Storage and export | `src/storage/db.ts` |
| Presentation | `src/render/scene.ts`, `src/ui/app.ts`, `src/ui/styles.css` |
| Simulated players and test bot | `src/sim/simPlayer.ts`, `src/sim/bot.ts` |

## Acceptance tests

| Requirement | Test |
|---|---|
| Same mouse deltas give the same camera angle at 30–360 fps | `tests/camera.test.ts` |
| Hidden candidate changes alter the real gain by the intended ratio | `tests/camera.test.ts`, `tests/drills.test.ts` |
| No gain change during an active flick or tracking run | `tests/camera.test.ts` (lock), `tests/drills.test.ts` (full comparison with real drill code) |
| Adjustment attempts never enter the score | `tests/drills.test.ts` (all 8 drills) |
| Balanced difficulty, exposure and order within comparison rounds | `tests/search.test.ts` |
| Narrows around an interior winner, expands past a boundary, stops when evidence is insufficient, respects the budget | `tests/search.test.ts` |
| Flat and practice-only players rarely get a change recommendation | `tests/falserec.test.ts`, `docs/SIMULATION.md` |
| The recommendation is always a setting the player actually played | `tests/search.test.ts` |
| Tracking is scored by elapsed time, including under uneven frame rates | `tests/drills.test.ts` |
| Calibration catches inconsistency and acceleration | `tests/calibration-storage.test.ts` |
| IndexedDB save and reload, JSON export with raw data, seeds and interruptions | `tests/calibration-storage.test.ts` |
| Session replay from seed and results is exact; rematch runs only the blind check | `tests/search.test.ts` |

Simulated results (fixed seeds, 400 sessions per row, details in [docs/SIMULATION.md](docs/SIMULATION.md)):
players with no real sensitivity effect were told to switch in **1.0–3.3%** of sessions (flat, noisy, practice-only,
warm-up + fatigue). A real 10% advantage at ×1.25 or ×0.8 was detected in about **40%** of single sessions; a 15%
advantage at ×1.6 in 64%. The rest mostly end as "not enough evidence", which is what the rematch is for.

## What still needs validation with real players

- **Noise and effect sizes are assumed, not measured.** The simulations use ~30% attempt-to-attempt variation and a
  single sensitivity curve shared by all drills. Real data may be noisier, drill-specific, or change within a session.
  The false-recommendation rate and power should be re-estimated from exported real sessions.
- **Session length vs. power.** 45 to 55 minutes detects only fairly large effects in one sitting. Real sessions will show
  whether the set counts (tunable in `src/drills/specs.ts`) and the 3% minimum improvement are well chosen.
- **Transfer to the game.** Better drill scores at a setting do not prove better in-game results. Only a follow-up with real
  matches can show that. The drills are simplified (no recoil, movement inaccuracy or enemy behaviour).
- **Blindness.** Set boundaries have no visible or audible signal, but a player may still notice a large change (×2).
  Worth asking players afterwards whether they noticed and which set felt different.
- **Profile details:** VALORANT's 4:3 / 16:10 FOV handling, and behaviour with raw input off, need an in-game check (docs/PROFILE.md).
- **Browsers:** tested headless in Chromium. Raw input, high polling rates (4–8 kHz), display refresh above 144 Hz,
  and Firefox/Safari Pointer Lock behaviour need testing on real hardware.
- **Calibration thresholds** (4% / 5% / 5%) are reasoned guesses; real sweeps will show typical human error.
