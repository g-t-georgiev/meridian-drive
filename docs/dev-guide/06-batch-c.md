# 6. Batch C

**Roadmap phase:** LA open world and editor (road runs, junctions, race authoring), plus the start of Traffic and pedestrians (ambient traffic). Released in **v0.2.0** (#49).
**PRs:** #43–#49. **Date:** 17 December 2026.

## Editor: road runs, splits and junctions (#43)

- **Test:** in the editor, select a road (S), then R (**Edit the whole run**). C splits a road; J joins crossing roads with a junction. Rebuild.
- **Expected:**
  - One height profile edits the road through its junctions.
  - A clash between roads shows a **Fix** button that lifts the approaches.
  - Split and junction show up after the rebuild.

## Race authoring in the editor (#44)

- **Test:** in the editor's side panel, make a course:
  - G adds gates: [ ] turn one, F reverses it, + − widen it.
  - T places the start.
  - **Save course**, then **Race here**.
- **Expected:**
  - The course is saved to `content/races/<area>/<id>.json`.
  - **Race here** opens the game on it (`?course=…`).

## Ground surfaces, banked roads, ghost without a shadow (#45)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/>. Drive from asphalt onto grass, dirt and sand; take banked curves on Mulholland.
- **Expected:**
  - Ground colours follow the land cover, and grip and sound change with the surface (T shows the surface name).
  - Curves lean into the turn.
  - The race ghost casts no shadow.

## Ambient traffic (#46)

- **Test:** <https://g-t-georgiev.github.io/meridian-drive/> drive around. Then <https://g-t-georgiev.github.io/meridian-drive/?traffic=off> and <https://g-t-georgiev.github.io/meridian-drive/?traffic=7>.
- **Expected:**
  - Cars keep their lanes, follow each other, yield at junctions, and are spawned around you.
  - Cars turn smoothly through bends and junctions. None snaps to a new direction, turns on the spot, or swerves and brakes where the road ahead only splits (watch the oncoming cars at the junction about 50 m ahead of the default start).
  - Cars near you are real physics cars that can be hit.
  - `traffic=off` gives empty roads. Another number gives different, but repeatable, traffic.
- **More:** [traffic.md](../traffic.md).

## Streets under the freeway

- **What:** short tunnels under other roads are open streets, building roofs are solid, buildings the map lists under 2 m are one storey high, and the ground no longer sticks up through the asphalt ([hybrid-maps.md](../hybrid-maps.md#where-roads-meet)).
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?at=470,-25> (Odin Street), then `?at=954,380` (Holly Drive) and `?at=1040,425` (Ivar Avenue). For the roofs, `?at=43,-337`, the public toilets by the Hollywood Bowl car parks.
- **Expected:**
  - The street runs on under the freeway and its ramps, and traffic drives through both ways.
  - The toilets are a 3 m high building, not a flat slab, and the car stands on the roof instead of sinking in.

## Back onto the road

- **What:** the ground beside a road slopes up to its edge, where it used to stop at a step of about 0.3 m that a car could not climb ([hybrid-maps.md](../hybrid-maps.md#where-roads-meet)).
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?at=200,-500>. Go left off the road and down the bank to the freeway, stop beside it, then drive on.
- **Expected:** the car drives up onto the freeway. A car can still hang with its belly on the crest of a steep bank.

## Road segments that meet

- **What:** a road goes on over the border of a map tile, and from one segment to the next in a bend, without a cut across it or a missing corner ([hybrid-maps.md](../hybrid-maps.md#where-roads-meet)).
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?at=672,-256>, then `?at=-208,-1024`. Both start by a border; drive along the road.
- **Expected:** one unbroken surface, and no bump at the border.

## Race routes (#47)

- **What:** gate kinds (checkpoint, sector, bonus, slalom, pair), a countdown, a route corridor with an off-route warning, and auto gates along a route ([race.md](../race.md)).
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?race=mulholland-drive>.
- **Expected:**
  - Gates of different looks along the road.
  - Green arrows on the road show the route, closer together in bends.
  - Driving on the verge does nothing. More than 6 m off the road, the HUD counts down "BACK TO THE ROAD" and then puts the car back where it left the road, facing on.
  - Sector splits are shown as you pass.

## Draw-call budgets in Hollywood (#48)

- **What:** the CPU skips batches a view can't see. On low, Hollywood went from 699 draw calls to 231.
- **Test:** <https://g-t-georgiev.github.io/meridian-drive/?quality=low>. CI checks the low and medium budgets in Hollywood on every PR.
- **Expected:** smooth 30 fps on low on a phone.
