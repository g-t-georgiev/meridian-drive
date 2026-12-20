# Thread handover: Fix police cars stuck in buildings

Repos: metro-rush-99 (worked)

Thread: "Fix police cars stuck in buildings" (cloud, Dec 4 2026, 11 messages, resolved Dec 5). Repository: metro-rush-99. Read almost in full [thread messages 2026-12-04 17:02-17:27 UTC].

## 1. Objective

Fix police cars getting stuck in buildings, found by Georgi while playing; sync with the other active thread to avoid conflicts [thread root and 17:02 UTC].

## 2. Investigated and discovered

Three causes: wall-avoidance turn direction inverted (all AI, cops most); chasing cops drove straight at the player through blocks; after a chase cops headed straight for a distant old patrol point [thread, 17:08 UTC].

## 3. Reasoning and decisions

Cops follow roads when a building blocks line of sight (close ramming unchanged); resume patrol from the nearest junction; backup: any AI car pinned 0.8 s reverses out, except at lights [thread, 17:08 UTC].

## 4. Files created, modified or deleted

`src/ecs/aiSystems.ts` (PolicePursuitSystem), `src/ecs/components.ts` (PoliceBrainComponent, KinematicBodyComponent), `src/ecs/agentSystems.ts` (AgentLocomotionSystem, edge clamp in AgentStaticCollisionSystem), `src/game/roadRoute.ts`, a new test [thread messages to the other thread, 17:04-17:08 UTC].

## 5. Git branch and commits

### metro-rush-99

Branch `claude/project-thread-dm0760`; PR #45 "fix(ai): stop police cars getting stuck against buildings", merged Dec 4 17:15 UTC [GitHub PR list].

## 6. Implemented and verified

Headless 3-minute Midtown chase: cops pinned 64-79% of the time before, ~1% after; 339 tests pass, 7 new [thread, 17:08 UTC].

## 7. Bugs and blockers

Folder access request to sync the local clone was blocked once; the other session synced it [thread, 17:15-17:26 UTC].

## 8. Rejected approaches

None recorded.

## 9. Remaining work

Georgi mentioned "a few bugs"; only this one was sent [thread root, 17:08 UTC]. Others: Unknown.

## 10. Exact next steps

None.

## 11. Dependencies on other threads

File ownership agreed with "Build data-driven content and level builder" (#46 touched `AgentPlayerCollisionSystem` only) [thread, 17:04 UTC].

## 12. What the coordinator must know

Later (#53) every AI car moved onto the player's physics, so this logic was reworked; behaviour should be re-checked there if needed [memory: playtest-batch-2026-12-05.md].
