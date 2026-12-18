# Third-party notices

Notices that ship with the game. Licences of everything else are listed in [DATA_SOURCES.md](DATA_SOURCES.md).

## Basis Universal

The game ships Binomial's own WebAssembly build of the Basis Universal transcoder (`basis_transcoder.js` and `basis_transcoder.wasm`, release `v2_50`, commit `9bebe16726b3a61c8c213eeee3b7cffb462ef34e`, unmodified; vendored in [`packages/render/vendor/basis-universal/`](packages/render/vendor/basis-universal/README.md) with its LICENSE and NOTICE) to load KTX2 textures. The car kit's `car-ktx2` tool uses the Basis Universal encoder build from the [`ktx2-encoder`](https://www.npmjs.com/package/ktx2-encoder) package, version 0.6.0; the encoder isn't shipped.

- Project: [Basis Universal](https://github.com/BinomialLLC/basis_universal)
- Licence: [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)
- The build includes the Zstandard decoder (BSD-3-Clause, © Meta Platforms, Inc.) for supercompressed KTX2. Full texts are in the upstream [LICENSES folder](https://github.com/BinomialLLC/basis_universal/tree/master/LICENSES).

Its NOTICE, reproduced as Apache License 2.0 §4(d) asks:

```text
Basis Universal™ Supercompressed GPU Texture Compression Library

Copyright © 2016–2026 Binomial LLC.
All rights reserved except as granted under the Apache 2.0 license
(https://github.com/BinomialLLC/basis_universal/blob/master/LICENSE).
"Basis Universal" is a trademark of Binomial LLC.

The documents in the Basis Universal wiki, and the Basis Universal library,
example, and tool source code, fall under the Apache 2.0 license, unless
otherwise explicitly indicated.

Redistributions or derivative works must include a readable copy of the
attribution notices from this NOTICE file (see Apache License 2.0 §4(d)).
```
