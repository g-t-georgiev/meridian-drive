# Hybrid-map edits

Each world can have an edits file here, `content/worlds/<area>/edits.json`, applied on top of
its OpenStreetMap import by the world build (`bun run --filter @meridian/world-import area
<area>` picks it up). The import itself is never changed, so a fresh OSM download keeps every
edit. The format is in [docs/hybrid-maps.md](../../docs/hybrid-maps.md); the editor writes these
files.
