# Liveries (planned)

A livery editor for the player's car is planned, not built. This page records how it will work, as Georgi decided on 18 December 2026.

## Layers, not images

Liveries are made the way Forza's vinyl groups, Gran Turismo's livery editor and Need for Speed's wraps make them:

- **Shapes and decals over the paint.** A livery is a list of layers: vector shapes (rectangles, circles, stripes, curves, text) and decals from the game's own library (numbers, sponsor-style marks, patterns), each with a colour, position, size, rotation and mirror flag, placed on the car's body.
- **Drawn from data.** The game renders the layers on top of the car's paint at run time, or bakes them into a texture on the player's GPU. A saved livery is a small JSON file, not an image.
- **No raw image upload.** Players can't import their own picture files.
- **No compression on the player's side.** The KTX2 encoder (`bun run car-ktx2`, [car-asset-kit.md](car-asset-kit.md#compressing-textures)) stays a developer tool and never ships with the game. Only the transcoder ships, to load the textures our own cars come with.

## Why

- **The download stays small.** The encoder is about 3.3 MB of WebAssembly, and slow on phones.
- **Liveries stay small and easy to share.** A layer list is a few kilobytes.
- **Moderation is simpler.** There are no arbitrary uploaded pictures to check.

## Open questions for when it's built

- How layers project onto the body: a UV layout made for liveries in each car's files, or decals projected from the camera.
- Which decal library ships, and its licences ([DATA_SOURCES.md](../DATA_SOURCES.md)).
- Whether the shared format is versioned the way sound banks are ([audio.md](audio.md)).
