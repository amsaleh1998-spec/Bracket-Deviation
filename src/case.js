/*
 * A case: one bracket per tooth (FDI numbering), each with its original
 * library file (the bracket in its own coordinates), the reference (planned)
 * position and, once imported, the placed position.
 *
 * Also turns a deviation along the bracket's own X, Y, Z axes into the
 * clinical directions of Table 1 (Angle Orthodontist 2022;92(3)):
 *   mesiodistal      + mesial translation        − distal
 *   buccolingual     + buccal translation        − lingual
 *   occlusogingival  + occlusal translation      − gingival
 *   torque           + buccal crown torque       − lingual crown torque
 *   tip              + mesial crown tip          − distal crown tip
 *   rotation         + mesial-in                 − mesial-out
 *
 * Bracket files use X mesiodistal, Y occlusogingival and Z buccolingual with
 * the pad at −Z, so +Z is buccal. Whether +X is mesial or distal (and so
 * whether +Y is occlusal or gingival) depends on the tooth: it is worked out
 * from the arch, by looking toward the neighbouring tooth nearer the midline.
 *
 * Works in the browser (global `BracketCase`) and in Node (require).
 */
(function (root, factory) {
  const api = factory(root.BracketMath || (typeof require === 'function' ? require('./registration.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BracketCase = api;
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';

  // ---------------------------------------------------------------------------
  // File names
  // ---------------------------------------------------------------------------

  // "11 - 780-0101.stl" (original), "780-0101r.stl" (reference), "780-0101p.stl" (placed)
  function parseFileName(fileName) {
    const name = fileName.split(/[\\/]/).pop();
    const part = (name.match(/(\d{3}-\d{4})/) || [])[1] || null;
    const toothMatch = name.match(/^\s*(\d{2})(?!\d)/);
    const tooth = toothMatch && isTooth(+toothMatch[1]) ? +toothMatch[1] : null;
    const suffix = (name.match(/\d{3}-\d{4}\s*([a-z])?\s*\.stl$/i) || [])[1];
    let kind = null;
    if (suffix && suffix.toLowerCase() === 'r') kind = 'reference';
    else if (suffix && suffix.toLowerCase() === 'p') kind = 'placed';
    else if (tooth) kind = 'original';
    return { name, part, tooth, kind };
  }

  function isTooth(n) {
    const q = Math.floor(n / 10), p = n % 10;
    return q >= 1 && q <= 8 && p >= 1 && p <= 8 && !(q >= 5 && p > 5);
  }

  // Upper right, upper left, lower left, lower right (permanent 1–4, primary 5–8).
  function quadrantOf(tooth) {
    return Math.floor(tooth / 10);
  }

  function contralateral(q) {
    return { 1: 2, 2: 1, 3: 4, 4: 3, 5: 6, 6: 5, 7: 8, 8: 7 }[q];
  }

  // Dental chart order: 18 … 11, 21 … 28, then 48 … 41, 31 … 38 (primary teeth likewise).
  function archOrder(tooth) {
    const q = quadrantOf(tooth), p = tooth % 10;
    const [row, rightSide] = { 1: [0, true], 2: [0, false], 5: [1, true], 6: [1, false], 4: [2, true], 3: [2, false], 8: [3, true], 7: [3, false] }[q];
    return row * 100 + (rightSide ? 9 - p : 10 + p);
  }

  // Which placed file belongs to which tooth: by part number, else by tooth number.
  function matchPlacedFiles(fileNames, teeth) {
    const byPart = new Map(teeth.filter((t) => t.part).map((t) => [t.part, t.tooth]));
    const known = new Set(teeth.map((t) => t.tooth));
    const matched = new Map(); // tooth -> file name
    const unmatched = [];
    const duplicates = [];
    for (const fileName of fileNames) {
      const info = parseFileName(fileName);
      let tooth = info.part && byPart.has(info.part) ? byPart.get(info.part) : null;
      if (tooth == null && info.tooth && known.has(info.tooth)) tooth = info.tooth;
      if (tooth == null) unmatched.push(info.name);
      else if (matched.has(tooth)) duplicates.push(info.name);
      else matched.set(tooth, fileName);
    }
    return { matched, unmatched, duplicates };
  }

  // Pair original and reference files into teeth.
  function pairCaseFiles(fileNames) {
    const originals = [], references = [];
    for (const f of fileNames) {
      const info = parseFileName(f);
      if (info.kind === 'original') originals.push({ file: f, info });
      else if (info.kind === 'reference') references.push({ file: f, info });
    }
    const teeth = [], problems = [];
    for (const o of originals) {
      const ref = references.find((r) => r.info.part && r.info.part === o.info.part);
      if (ref) teeth.push({ tooth: o.info.tooth, part: o.info.part, original: o.file, reference: ref.file });
      else problems.push(`No reference file for tooth ${o.info.tooth} (${o.info.name}).`);
    }
    for (const r of references) {
      if (!originals.some((o) => o.info.part === r.info.part)) problems.push(`No original file for ${r.info.name}.`);
    }
    teeth.sort((a, b) => archOrder(a.tooth) - archOrder(b.tooth));
    return { teeth, problems };
  }

  // ---------------------------------------------------------------------------
  // Anatomical directions per tooth
  // ---------------------------------------------------------------------------

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const column = (R, k) => [R[0][k], R[1][k], R[2][k]];

  // A vector pointing mesially from this tooth, from the positions of its
  // neighbours, or null if there are none.
  function mesialVector(tooth, origins) {
    const q = quadrantOf(tooth), p = tooth % 10;
    const here = origins.get(tooth);
    for (let k = p - 1; k >= 1; k--) {
      if (origins.has(q * 10 + k)) return sub(origins.get(q * 10 + k), here);
    }
    const cq = contralateral(q);
    for (let k = 1; k <= 8; k++) {
      if (origins.has(cq * 10 + k)) return sub(origins.get(cq * 10 + k), here);
    }
    for (let k = p + 1; k <= 8; k++) {
      if (origins.has(q * 10 + k)) return sub(here, origins.get(q * 10 + k));
    }
    return null;
  }

  // frames: Map tooth -> { R, t } with software = R · bracket + t.
  // Returns Map tooth -> { sx, sy, sz, warnings }: +1 when the bracket's +X is
  // mesial, +Y occlusal, +Z buccal; −1 when it is the opposite direction.
  function anatomicalSigns(frames) {
    const origins = new Map([...frames].map(([tooth, f]) => [tooth, f.t]));
    const centroid = [0, 1, 2].map((k) => [...origins.values()].reduce((s, o) => s + o[k], 0) / origins.size);
    const out = new Map();
    for (const [tooth, frame] of frames) {
      const warnings = [];
      const X = column(frame.R, 0), Z = column(frame.R, 2);
      const mesial = mesialVector(tooth, origins);
      let sx = 1;
      if (!mesial) {
        warnings.push('No neighbouring bracket to tell mesial from distal; assumed the bracket file\'s +X is mesial.');
      } else {
        const len = Math.hypot(...mesial);
        const c = dot(X, mesial) / len;
        sx = c >= 0 ? 1 : -1;
        if (Math.abs(c) < 0.25) warnings.push('The bracket\'s mesiodistal axis is far from the direction of its neighbour; check the mesial/distal sign.');
      }
      const sz = 1; // pad at −Z
      if (origins.size >= 3 && dot(Z, sub(frame.t, centroid)) < 0) {
        warnings.push('The bracket\'s buccal side points into the arch; check that the files are labelled with the right teeth.');
      }
      // occlusal = ±(mesial × buccal): + in quadrants 1, 3, 5, 7 and − in 2, 4, 6, 8.
      const s = quadrantOf(tooth) % 2 === 1 ? 1 : -1;
      const sy = -s * sx * sz;
      out.set(tooth, { sx, sy, sz, warnings });
    }
    return out;
  }

  // Deviation along the bracket's own axes (from computeDeviationInFrame) to
  // Table 1 directions.
  function clinicalDeviation(dev, signs) {
    const { sx, sy, sz } = signs;
    return {
      mesiodistal: sx * dev.delta[0],
      buccolingual: sz * dev.delta[2],
      occlusogingival: sy * dev.delta[1],
      torque: sy * sz * dev.rotation.x, // about the mesiodistal axis, occlusal toward buccal
      tip: -sy * sx * dev.rotation.z, // about the buccolingual axis, occlusal toward mesial
      rotation: sz * sx * dev.rotation.y, // about the long axis, mesial toward lingual
      distance: dev.distance,
      angle: dev.angle,
    };
  }

  // Bracket axes in software coordinates, turned to point mesial, occlusal, buccal.
  function anatomicalAxes(frame, signs) {
    return [
      column(frame.R, 0).map((v) => v * signs.sx),
      column(frame.R, 1).map((v) => v * signs.sy),
      column(frame.R, 2).map((v) => v * signs.sz),
    ];
  }

  // ---------------------------------------------------------------------------
  // One tooth's deviation
  // ---------------------------------------------------------------------------

  // pointMode: 'origin' (bracket origin), 'centroid' or 'bbox' of the reference bracket.
  function measureTooth(tooth, placedPositions, pointMode) {
    const reg = M.register(tooth.reference, placedPositions);
    return Object.assign({ registration: reg }, deviationFor(tooth, reg, pointMode));
  }

  function deviationFor(tooth, reg, pointMode) {
    const point =
      pointMode === 'centroid'
        ? M.surfaceCentroid(tooth.reference)
        : pointMode === 'bbox'
        ? M.boundingBox(tooth.reference).center
        : tooth.frame.t.slice();
    const local = M.computeDeviationInFrame(reg.R, reg.t, point, tooth.frame);
    const global = M.computeDeviation(reg.R, reg.t, point);
    return { point, local, global, clinical: clinicalDeviation(local, tooth.signs) };
  }

  return {
    parseFileName,
    isTooth,
    quadrantOf,
    archOrder,
    matchPlacedFiles,
    pairCaseFiles,
    mesialVector,
    anatomicalSigns,
    clinicalDeviation,
    anatomicalAxes,
    measureTooth,
    deviationFor,
  };
});
