# Game profile: VALORANT, mouse and keyboard, hip-fire

Source of truth in code: `src/profile/valorant.ts`.

## Sensitivity conversion

- Yaw per mouse count = **0.07° × in-game sensitivity**. Sensitivity 1.0 turns 0.07° per count.
- Pitch uses the same factor times the *vertical sensitivity multiplier* (default 1.0), which the setup screen asks for.
- cm per 360° = `360 / (0.07 × sens) / DPI × 2.54`. Example: 0.40 at 800 DPI = 12 857 counts = 40.8 cm.
- The game accepts 3 decimals. Every candidate is rounded to 3 decimals *before* it is played, so each tested
  gain corresponds exactly to a value you can type into the game.
- Candidates are expressed as ratios of your own setting. A ratio carries over to the game exactly, because
  the game's turn is linear in sensitivity. Calibration only affects how closely the app's feel matches the game.

## FOV and aspect ratio

- Horizontal FOV is fixed at **103°** at 16:9 (no FOV slider in the game). Vertical FOV at 16:9 = 70.5°.
- Narrower than 16:9 (16:10, 4:3, not stretched): the app keeps 103° horizontal and shows more vertically (Vert+).
- Wider than 16:9 (21:9, 32:9): the game does not support ultrawide and shows a 16:9 picture with bars, so the app
  pillarboxes to 16:9 as well.
- **To verify in game:** the 4:3 / 16:10 behaviour (especially with "stretched" fill modes) has not been checked
  against a live game by this project. At 16:9, the common case, there is no ambiguity.

Sensitivity is tested as an angle per count. FOV only changes how targets look, not how far a count turns you,
so a FOV difference would not change the tested ratio.

## Browser input and calibration

- Pointer Lock with `unadjustedMovement: true` is requested first. Only Chromium browsers honour it (Windows,
  macOS, ChromeOS). Elsewhere the app falls back to ordinary Pointer Lock and records `rawInput: false`.
- Because browser counts may not equal the game's raw counts (OS scaling, acceleration, display scaling), the app
  measures **browser counts per cm** directly. The player sweeps the mouse between two ruler marks, twice slowly
  and twice at flick speed. Then gain = `360 / (cm360 × browser counts per cm)`, so one in-game 360 distance is one 360 here.
- A separate verification sweep over the player's own in-game 360 marks must turn 360° ± 5%.
- Slow sweeps must agree within 4%. Fast sweeps must agree with slow ones within 5% (a larger gap means pointer
  acceleration) and must really be fast (≥ 25 cm/s and ≥ 3× the slow speed).
- If the player entered a DPI, the expected cm/360 from sens and DPI is compared with the measured one (warning only).
- If calibration is inconsistent, the player can practise and recalibrate, or continue. The final setting is then
  reported as approximate and as a relative change.

## Target sizes and distances (visual angles, at 10 m)

| Drill | Sizes (radius) | Distances / speeds |
|---|---|---|
| Wide flicks | A 1.6°, B 1.2° | 12°, 22°, 35°; left/right balanced, ±20° tilt |
| Micro-corrections | 0.55° | 2.5°, 4°, 5.5°; 8 directions |
| Target switching | 1.3° | 5 targets, 10–25° apart, mirrored every other attempt |
| Click timing | 1.0° | 12 and 24 °/s × 500 and 800 ms exposure, both sides |
| Smooth tracking | 1.3° | mean 25, 35, 45 °/s; 5 s runs |
| Reactive tracking | 1.4° | 25, 32, 40 °/s; direction changes every 0.35–0.9 s |
| Strafe tracking | 1.5° | walk 3 m/s; cue alternates every 1.25 s (left = right time) |
| Turn and reacquire | 1.5° | 100°, 125°, 150°, left/right balanced |

Timeouts and penalties: flicks 3 s → 4 s, micro 2 s → 2.5 s, turn 4 s → 5 s, switching 6 s.

## Drill weights (fixed before any data)

Flicks 20%, micro 20%, click timing 15%, switching 10%, reactive 10%, strafe 10%, turn 10%, smooth 5%.
VALORANT rewards first-shot precision and timing far more than long smooth tracking.
Broad search drills: flicks, micro-corrections, reactive tracking.
