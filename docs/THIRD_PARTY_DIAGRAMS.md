# Third-party code in Diagrams

The diagram editor ships a subset of draw.io, fetched at build time by `scripts/fetch_drawio.mjs` from the pinned release in `scripts/drawio_vendor.json` and copied into the build as `drawio/32.8.3/`. Nothing from it is committed to this repository. Tessera calls the feature "Diagrams", describes it as opening and saving `.drawio` files and ships no draw.io or diagrams.net logo or name in its interface.

## draw.io 32.8.3

| Field | Value |
|---|---|
| Project | draw.io by JGraph Ltd and draw.io AG, `https://github.com/jgraph/drawio` |
| Revision | tag `v32.8.3` |
| Archive | `https://github.com/jgraph/drawio/archive/refs/tags/v32.8.3.tar.gz`, 60,100,842 bytes, SHA-256 `9bfe5ea59b3a23a84c96736a39bc17fe2291658e86c92033efca7cc61623c5f4` |
| License | Apache License 2.0, shipped as `drawio/32.8.3/LICENSE.txt` |
| Included | `js/app.min.js` (editor, graph engine and shape libraries), `js/stencils.min.js`, `js/shapes-14-6-5.min.js`, `styles/grapheditor.css`, `styles/fonts`, `mxgraph/css`, `mxgraph/images`, `img` (icon libraries), `resources/dia.txt` (English strings), `math4/es5` (math typesetting), `README.md`, `VERSION` |
| Not included | `extensions.min.js` and the separate importers, the cloud connectors' scripts, the service worker, the desktop shell and all logos |
| Changes | None to the files. Tessera's frame code (`src/features/diagrams/frame/`) configures and wraps the engine at run time |

### Stencil and icon terms

`drawio/32.8.3/stencils/LICENSE`, `drawio/32.8.3/shapes/LICENSE` and `drawio/32.8.3/img/LICENSE` carry an extra condition on the icon sets and stencil libraries: they, and derivatives of them, may not be used as software assets in, distributed for use with, or incorporated into Atlassian products or products distributed through the Atlassian marketplace or plugin ecosystem without written permission. The condition does not apply to diagrams users draw and export. Tessera is not an Atlassian product and is not distributed through that marketplace; anyone redistributing Tessera inside one needs that permission or must remove these libraries.

Several icon libraries show vendors' product marks (AWS, Azure, Google Cloud, Cisco, Atlassian and others). They are offered for drawing diagrams about those products, as in draw.io, and imply no endorsement.

### Code bundled inside `app.min.js`

The minified editor contains these libraries, with their notices kept in the file:

| Library | License |
|---|---|
| mxGraph (JGraph) | Apache-2.0 |
| DOMPurify 3.5.1 (Cure53 and contributors) | Apache-2.0 or MPL-2.0 |
| CryptoJS (Jeff Mott, Evan Vosberg) | BSD-3-Clause style (CryptoJS license) |
| pako | MIT and Zlib |
| regenerator runtime (Facebook) | MIT |

`math4/es5` contains MathJax (Apache-2.0) with the mhchem extension (Martin Hensel, Apache-2.0).

## Not shipped, pending a decision

`extensions.min.js` (4.6 MB) adds the Visio, Gliffy and Lucidchart importers, Mermaid and PlantUML import, ELK layouts and the libavoid connector router. It bundles libavoid under LGPL-2.1 and ELK under EPL-2.0. Shipping it needs an owner decision on those licenses; see the parity table in `docs/DIAGRAMS.md` for what is missing without it.
