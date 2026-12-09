# Northlight Coffee Roasters diagrams

Six draw.io diagrams for the fictional Northlight Coffee Roasters notes vault. Each file sits in the folder where it lives in the vault, and `scripts/generate_remote_test_vault.mjs` copies them there.

`northlight_diagrams.ts` builds the files with the demo diagram kit in `src/platform/demoDiagrams.ts`, so they share the demo vault's look: a title block, one accent hue per diagram from the Mosaic palette, neutral cards, group washes that suit every skin's canvas and connector labels beside their lines. Rebuild them after a change with:

```sh
npx vite-node scripts/northlight_diagrams/write_northlight_diagrams.ts
```

`tests/unit/demo_diagrams_quality.test.ts` checks that the committed files match the builder, that every link resolves to a note the generator writes, that no connector has a loose end and that shapes outside containers do not overlap.

## Roasts/Bean to cup.drawio

A flowchart in Sienna that follows a lot from green coffee arriving to a served cup, with a cupping score decision that sends a lot back. The "Owners" page repeats the steps in four lanes (Buying, Quality, Roasting, Wholesale), and each lane links to its owner: Jonas Lindqvist, Priya Nair, Mara Okafor and Wei Chen. Steps link to Roasts/Roast plan Q1 and Projects/Compostable bags.

## Suppliers/Sourcing map.drawio

A map in Celadon of the six suppliers grouped by country (Ethiopia, Colombia, Rwanda and Brazil), with altitude and process, feeding a green coffee buying hexagon and the green store. Suppliers link to their notes, the hexagon to Green coffee buying/Buying checklist, the note shape to Reference/Origin guide and "All suppliers" to Suppliers/Index.

## People/Team.drawio

An org chart in Cobalt with Mara Okafor above three teams of three (Sourcing, Operations, Customers). Every card has initials and links to its People note.

## Projects/Wholesale portal architecture.drawio

An architecture diagram in Aubergine: a cafe partner orders through the web portal and order service in "Customer facing", which reserve inventory and message the roast schedule, accounts and email notifications. Solid lines are requests and dashed lines are asynchronous messages. The partner links to Wholesale/Accounts/Harbor Lane Cafe, the roast schedule to Roasts/Roast plan Q1 and accounts to People/Samir Haddad.

## Projects/Spring release plan.drawio

A four-week timeline in Ochre with three workstreams (Sourcing, Roasting, Launch), dependency arrows between tasks and a "Launch tasting" milestone that links to People/Ines Duarte. Tasks link to the cupping session meeting, Roasts/Roast plan Q1 and Projects/Compostable bags, and a note shape links to Projects/Spring release.

## Home map.drawio

A hub in Oxblood with Home in the middle and eight spokes to Reference/Origin guide, Roasts/Roast plan Q1, Suppliers/Index, People/Mara Okafor, Wholesale/Accounts/Harbor Lane Cafe, Tasting notes/Q&A with growers and the two Q1 meetings (Supplier sync 2026-03-03 and Cupping session 2026-03-16).

The files are synthetic demo content for the fictional Northlight vault.
