# Bracket Deviation

Measures how far each placed orthodontic bracket is from its planned
(reference) position, for a whole case at once.

Load the case once: the original library bracket for each tooth (in its own
coordinates, named with the FDI tooth number) and the reference bracket at its
planned position. The app keeps it in your browser. Then import all the placed
brackets in one go, as STL files or a zip, and the app reports for every tooth:

| Dimension | Unit | Positive (+) | Negative (−) |
| --- | --- | --- | --- |
| Mesiodistal | mm | Mesial translation | Distal translation |
| Buccolingual | mm | Buccal translation | Lingual translation |
| Occlusogingival | mm | Occlusal translation | Gingival translation |
| Torque | ° | Buccal crown torque | Lingual crown torque |
| Tip | ° | Mesial crown tip | Distal crown tip |
| Rotation | ° | Mesial-in | Mesial-out |

Signs follow Table 1 (Directionality of Bonding Error), Angle Orthodontist
2022;92(3). The app also gives the 3D distance, the total rotation angle,
summary rows (mean, SD, mean absolute, max absolute) and an Excel download
with the results, the sign conventions and the per-tooth fit details.

Live app: https://amsaleh1998-spec.github.io/Bracket-Deviation/

Everything runs in the browser. Bracket files are never uploaded anywhere, and
none are stored in this repository or on the live site.

## Using it

1. The first time, open **Load the case** and drop the original files
   (`11 - 780-0101.stl`) and the reference files (`780-0101r.stl`), or zips of
   them. The case is saved in this browser and loads by itself next time.
2. Drop the placed brackets (e.g. `780-0101p.stl`, or a zip of them) on
   **Import all placed brackets**. Each file is matched to its tooth by the
   bracket's part number.
3. Click a row or a bracket in the 3D view to see that tooth's details.
4. **Download Excel sheet** saves the results.

To measure a different patient, open **Original and reference brackets** and
use **Load a different case**; it replaces the saved one. **Forget saved case**
removes it from the browser. The saved case belongs to that browser on that
computer: another browser, another device or a private window starts empty,
and clearing the site data removes it.

The 3D view, zip import and Excel export load libraries from a CDN, so they
need an internet connection.

## How the deviation is computed

1. **Bracket axes.** Each original bracket (X mesiodistal along the slot, Y
   occlusogingival, Z buccolingual with the pad at −Z) is fitted onto its
   reference bracket. That gives the planned bracket's own axes and origin.
   This is done when the case is loaded.
2. **Placed vs reference.** Each placed bracket is fitted onto its reference:
   directly from matching vertices when both files list the same triangles in
   the same order, otherwise by surface matching (ICP), started from several
   poses. The fit error is shown per tooth.
3. **Clinical directions.** The deviation of the chosen point (bracket origin
   by default) and the rotation are expressed along the planned bracket's
   axes, then signed anatomically:
   - buccal is +Z (away from the pad);
   - mesial is the bracket axis pointing toward the neighbouring tooth nearer
     the midline, so it is right on both sides of the arch;
   - occlusal is ±(mesial × buccal), + in quadrants 1 and 3, − in 2 and 4.
   Torque is rotation about the mesiodistal axis (occlusal edge toward buccal
   is +), tip about the buccolingual axis (occlusal edge toward mesial is +),
   rotation about the occlusogingival axis (mesial side toward lingual is +).

For the 779/780 brackets this agrees with their geometry: the hooks on the
canines and premolars are gingival (−Y), and +X is mesial on the left-side
(779) brackets and distal on the right-side (780) ones.

## Development

```
npm test        # registration, STL, case and sign-convention tests (Node 18+)
npm run case    # optional, local only: fit case/original onto case/reference into case/manifest.json
```

| File | Purpose |
| --- | --- |
| `src/registration.js` | Rigid fit, ICP, k-d tree, Euler angles, deviation |
| `src/case.js` | File names, tooth matching, anatomical directions, Table 1 signs |
| `src/stl.js` | STL reader and writer |
| `src/worker.js` | Background matching |
| `src/viewer.js` | three.js arch view |
| `src/app.js` | Page logic and Excel export |
| `src/sample.js` | Generated bracket used by the tests |

`case/` is ignored by git, so patient and manufacturer bracket files stay on
your computer. If it holds a `manifest.json` (from `npm run case`) and the app
is served from the repository folder (e.g. `python3 -m http.server`), the app
loads that case when nothing is saved in the browser, and `npm test` checks
its signs against the bracket geometry.
