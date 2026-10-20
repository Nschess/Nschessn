# Third-party source and license manifest

This manifest accompanies the release notices. It identifies the copyleft artifacts that require corresponding-source and license handling. It is an operational release record, not a legal opinion.

## Stockfish.js 16

- Runtime artifacts: `assets/stockfish/stockfish-nnue-16-single.js` and `assets/stockfish/stockfish-nnue-16-single.wasm`
- License identified by the local JavaScript header: GPLv3
- Upstream project: [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js)
- Upstream Stockfish project: [official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish)
- JavaScript SHA-256: `8DAED7A71AAEE09C38956E8A99DB1F2430334218937E76A48ED3B905C5B3560E`
- WASM SHA-256: `A7ACF7F20CB81D755B39B3DD42A4BDFD6E8C8D3D203D9FBDC525E40E1F68DF08`
- Corresponding-source verification record: [`docs/STOCKFISH-CORRESPONDING-SOURCE.md`](STOCKFISH-CORRESPONDING-SOURCE.md)
- Mirrored source archive: [`docs/licenses/vendor/stockfish-16.0.0-source.tgz`](licenses/vendor/stockfish-16.0.0-source.tgz); npm integrity values are recorded in the corresponding-source verification record.

Before distribution, include this exact corresponding source archive with these artifact hashes, include the applicable GPLv3 text, preserve all upstream copyright notices, and have a human reviewer clear the distribution terms. The source archive is mirrored here; this record does not claim that the binary can be reproduced from Nschess's exact build configuration using this checkout alone.

## Active copyleft piece themes

- `cburnett`, `merida`: GPLv2+ per the per-theme ledger.
- `pixel`, `pirouetti`, `letter`: AGPLv3+ per the per-theme ledger.
- The full AGPLv3 text retained for the Lichess provenance review is [`assets/pieces/LICENSE.lila`](../assets/pieces/LICENSE.lila).
- Official license references: [GNU GPLv2](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html), [GNU GPLv3](https://www.gnu.org/licenses/gpl-3.0.html), and [GNU AGPLv3](https://www.gnu.org/licenses/agpl-3.0.html).
- Per-theme provenance and upstream references are in [`docs/ASSET-LICENSE-LEDGER.md`](ASSET-LICENSE-LEDGER.md).

Before distribution, preserve each theme's copyright notice, applicable license text, source/provenance reference, and any corresponding-source obligations. Do not treat `LICENSE.lila` as a blanket license for unrelated themes.

## Release gate

- [x] Mirror the exact Stockfish corresponding-source archive for the hashes above; confirm the final release artifact includes it and complete human licensing review before publication.
- [x] Attach the applicable GPLv2/GPLv3/AGPLv3 license texts and per-theme notices in `docs/licenses/`.
- [x] Verify the final distribution still contains only the approved active piece themes; final clean-build verification remains a release check.
