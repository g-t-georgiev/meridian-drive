# Thread handover: Polish HUD dials, garage and city look

Repos: metro-rush-99 (reference)

Thread: "Polish HUD dials, garage and city look" (cloud, Dec 10 2026, 3 messages plus status cards, resolved Dec 13 by the coordinator). Repository: metro-rush-99. Read in full [thread messages 2026-12-10 19:06-19:15 UTC].

## 1. Objective

Polish the HUD (analog speedometer and tachometer), an optional manual gearbox with over-rev engine damage, pedestrian AI, city/roads/signals, and a 3D garage with tuning and repair; show a display case with options before implementing anything [thread root, Georgi].

## 2. Investigated and discovered

The game already had a manual gearbox (Q/E, 5 gears) with no redline penalty; HUD in `src/ui/hud/Dashboard.tsx`, garage in `src/ui/drawer/GarageTab.tsx` [memory: hud-polish-2026-12.md]. Georgi's spec ZIP (AI Studio images + "Master Redesign" MD) was read but not copied to project files [same].

## 3. Reasoning and decisions

Missions hub and bigger maps left out of round 1 [thread, 19:15 UTC].

## 4. Files created, modified or deleted

None in the repo. Display case artifact "Metro Rush 99 polish picks": `https://claude.ai/artifact/Dpf33zPpyTb4VwZdYsjuUc` (its source was in an ephemeral cloud folder) [memory: hud-polish-2026-12.md].

## 5. Git branch and commits

### metro-rush-99

None: no branch, commit or PR; code only read [thread].

## 6. Implemented and verified

The display case only: live dials off a small engine model, manual demo with redline, damage gauges, a top-down pedestrian corner, signal/marking/dressing styles, three garage bays [thread, 19:15 UTC].

## 7. Bugs and blockers

Waiting on Georgi's picks; never answered.

## 8. Rejected approaches

None.

## 9. Remaining work

All implementation. Suggested picks: dial A, gearbox C, over-rev A, gauge A, peds A, signals A, markings A, dressing C, garage A [memory: hud-polish-2026-12.md].

## 10. Exact next steps

Only if Georgi revives metro-rush-99 polish: get his 9 picks, then one feature branch per area off `dev`.

## 11. Dependencies on other threads

Superseded by the Dec 13 AAA direction (Unreal and Meridian) [memory: MEMORY.md Dec 13].

## 12. What the coordinator must know

Treat as abandoned unless Georgi asks; ideas (analog dials, manual gearbox with redline damage, 3D garage) may be worth carrying into Meridian's HUD later.
