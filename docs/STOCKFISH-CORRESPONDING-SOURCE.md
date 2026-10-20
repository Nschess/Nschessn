# Stockfish.js corresponding-source record

This release record identifies the exact public source package corresponding to the Stockfish.js 16 artifacts shipped by Nschess. It is a technical source record, not legal advice. The verified source archive is mirrored in the release materials and included by the static distribution build; the release owner must still complete the human licensing review before publication.

## Release artifacts

| Local artifact | SHA-256 |
| --- | --- |
| `assets/stockfish/stockfish-nnue-16-single.js` | `8DAED7A71AAEE09C38956E8A99DB1F2430334218937E76A48ED3B905C5B3560E` |
| `assets/stockfish/stockfish-nnue-16-single.wasm` | `A7ACF7F20CB81D755B39B3DD42A4BDFD6E8C8D3D203D9FBDC525E40E1F68DF08` |

## Corresponding source

The source distribution identified for this build is the immutable npm package `stockfish@16.0.0`:

- [Immutable npm package archive](https://registry.npmjs.org/stockfish/-/stockfish-16.0.0.tgz)
- [Mirrored release archive](licenses/vendor/stockfish-16.0.0-source.tgz)
- [Package directory](https://unpkg.com/stockfish@16.0.0/)
- [Stockfish.js 16 JavaScript artifact](https://unpkg.com/stockfish@16.0.0/src/stockfish-nnue-16-single.js)
- [Stockfish.js 16 WASM artifact](https://unpkg.com/stockfish@16.0.0/src/stockfish-nnue-16-single.wasm)
- [GPL/source files in the package](https://app.unpkg.com/stockfish@16.0.0/)

The package contains the source/build distribution records needed for this release line, including `Copying.txt`, `build.js`, `README.upstream.md`, `AUTHORS`, `package.json`, and the `src/` tree. The upstream projects are [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) and [official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish).

The mirrored archive is the unmodified npm tarball. npm registry metadata identifies it as version `16.0.0`, with package license `GPL`, tarball size 62,846,059 bytes, and unpacked size 91,118,121 bytes. Its published integrity is `sha512-uu4AqsE2x0tD+SsYzZy4UtqeH4U9zDi1V8loDFDbMwCtvumGXF9j81Pg1ZmIkUgZhwQqPxQAv8IN5oy6hZa7Bw==` and SHA-1 is `b643061b0f159fbd2b55da4e3d44515cf0c9fc74` ([registry metadata](https://registry.npmjs.org/stockfish/16.0.0)).

## Verification performed

On 2026-09-06, the package files were fetched read-only and compared with the release artifacts:

- The WASM file matched byte-for-byte.
- The JavaScript file matched after normalizing the package's LF line endings against the local CRLF line endings; the executable content and text are otherwise identical.
- The local banner identifies Stockfish.js 16, nmrugg's project, GPLv3, and the upstream Stockfish lineage.
- On 2026-10-20, the immutable npm tarball was fetched again and its SHA-512 and SHA-1 matched the registry metadata above. The archive contains 66 entries, all under `package/`, including the recorded license, build, README, author, package metadata, JavaScript, and WASM files. The verified archive was copied unchanged to the mirrored release path above.

## Publication requirement

Before publication, the release owner must choose and verify one of these source-delivery methods:

1. Include the mirrored archive with every distributed copy of the Stockfish binaries. The current static build copies `docs/licenses/` into the release artifact.
2. Publish a valid written source offer with an official licensing contact, a durable source location, the exact artifact hashes above, and the required offer period.

The archive is not part of the service-worker precache, so it does not add to the app's offline cache. Do not substitute a floating repository branch or an unpinned CDN URL for the immutable package record. The release owner remains responsible for confirming the final distribution includes this archive and satisfying the applicable GPLv3 terms.
