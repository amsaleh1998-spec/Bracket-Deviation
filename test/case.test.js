const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const M = require('../src/registration.js');
const C = require('../src/case.js');
const { makeSampleBracket } = require('../src/sample.js');

function near(actual, expected, tol, label) {
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: expected ${expected}, got ${actual}`);
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => v.map((x) => x / Math.hypot(...v));
const scale = (v, s) => v.map((x) => x * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (...vs) => [0, 1, 2].map((k) => vs.reduce((s, v) => s + v[k], 0));

// Rotation by `deg` about unit axis `a` (Rodrigues).
function axisRotation(a, deg) {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), C1 = 1 - c;
  const [x, y, z] = a;
  return [
    [c + x * x * C1, x * y * C1 - z * s, x * z * C1 + y * s],
    [y * x * C1 + z * s, c + y * y * C1, y * z * C1 - x * s],
    [z * x * C1 - y * s, z * y * C1 + x * s, c + z * z * C1],
  ];
}

// A synthetic arch in "software" coordinates: +x patient left, +y up, +z anterior.
// Upper teeth 11–15, 21–25 and lower 31–33, 41–43. Each tooth gets its true
// mesial, occlusal and buccal directions and a bracket frame. Like the real
// files, left-side brackets have +X mesial and right-side ones +X distal.
function syntheticArch() {
  const teeth = [];
  for (const q of [1, 2, 3, 4]) {
    const upper = q <= 2, left = q === 2 || q === 3;
    for (let p = 1; p <= (upper ? 5 : 3); p++) {
      const s = (left ? 1 : -1) * (p - 0.5) * 0.28; // angle along the arch
      const origin = [22 * Math.sin(s), upper ? 0 : -8, 30 * Math.cos(s)];
      const buccal = norm([Math.sin(s) * 30, 0, Math.cos(s) * 22]);
      const occlusal = upper ? [0, -1, 0] : [0, 1, 0];
      let mesial = cross(occlusal, buccal); // perpendicular to both; fix its sign below
      if (mesial[0] * (left ? -1 : 1) < 0) mesial = scale(mesial, -1);
      const X = left ? mesial : scale(mesial, -1);
      const Z = buccal;
      const Y = cross(Z, X);
      const R = [[X[0], Y[0], Z[0]], [X[1], Y[1], Z[1]], [X[2], Y[2], Z[2]]];
      teeth.push({ tooth: q * 10 + p, origin, mesial, occlusal, buccal, R });
    }
  }
  return teeth;
}

// Move a bracket by a clinical error, built only from the true directions.
function applyClinicalError(positions, t, e) {
  const { mesial: m, occlusal: o, buccal: b } = t;
  // Crown torque: occlusal toward buccal. Tip: occlusal toward mesial. Rotation: mesial toward lingual.
  let R = M.identity3();
  if (e.torque) R = M.matMul(axisRotation(norm(cross(o, b)), e.torque), R);
  if (e.tip) R = M.matMul(axisRotation(norm(cross(o, m)), e.tip), R);
  if (e.rotation) R = M.matMul(axisRotation(norm(cross(b, m)), e.rotation), R);
  const shift = add(scale(m, e.mesiodistal || 0), scale(b, e.buccolingual || 0), scale(o, e.occlusogingival || 0));
  const Rc = M.matVec(R, t.origin);
  return M.applyTransform(R, add(t.origin, scale(Rc, -1), shift), positions);
}

function buildCase() {
  const model = makeSampleBracket();
  const teeth = syntheticArch().map((t) => {
    const reference = M.applyTransform(t.R, t.origin, model);
    return Object.assign(t, { model, reference, frame: M.register(model, reference) });
  });
  const signs = C.anatomicalSigns(new Map(teeth.map((t) => [t.tooth, t.frame])));
  teeth.forEach((t) => (t.signs = signs.get(t.tooth)));
  return teeth;
}

const KEYS = ['mesiodistal', 'buccolingual', 'occlusogingival', 'torque', 'tip', 'rotation'];

test('file names: originals, references and placed brackets', () => {
  assert.deepEqual(C.parseFileName('11 - 780-0101.stl'), { name: '11 - 780-0101.stl', part: '780-0101', tooth: 11, kind: 'original' });
  assert.deepEqual(C.parseFileName('Reference_Brackets/779-0301r.stl'), { name: '779-0301r.stl', part: '779-0301', tooth: null, kind: 'reference' });
  assert.equal(C.parseFileName('779-0301P.STL').kind, 'placed');
  assert.equal(C.parseFileName('notes.txt').part, null);
  assert.equal(C.parseFileName('19 - 780-0101.stl').tooth, null, '19 is not a tooth');
});

test('pairing case files and matching placed files', () => {
  const { teeth, problems } = C.pairCaseFiles([
    '21 - 779-0101.stl', '11 - 780-0101.stl', '780-0101r.stl', '779-0101r.stl', '12 - 780-0201.stl', '779-0999r.stl',
  ]);
  assert.deepEqual(teeth.map((t) => t.tooth), [11, 21], 'chart order');
  assert.equal(teeth[0].reference, '780-0101r.stl');
  assert.equal(problems.length, 2);

  const r = C.matchPlacedFiles(['780-0101p.stl', 'x/779-0101p.stl', '779-0101 copy p.stl', '555-0000p.stl', '21 - placed.stl'], teeth);
  assert.equal(r.matched.get(11), '780-0101p.stl');
  assert.equal(r.matched.get(21), 'x/779-0101p.stl');
  assert.deepEqual(r.unmatched, ['555-0000p.stl']);
  assert.deepEqual(r.duplicates, ['779-0101 copy p.stl', '21 - placed.stl']);
});

test('chart order runs 18…11, 21…28, 48…41, 31…38', () => {
  const order = [21, 11, 48, 31, 18, 28, 41, 38, 12].sort((a, b) => C.archOrder(a) - C.archOrder(b));
  assert.deepEqual(order, [18, 12, 11, 21, 28, 48, 41, 31, 38]);
});

test('anatomical signs follow each tooth, on both sides and both arches', () => {
  for (const t of buildCase()) {
    const X = [t.frame.R[0][0], t.frame.R[1][0], t.frame.R[2][0]];
    const Y = [t.frame.R[0][1], t.frame.R[1][1], t.frame.R[2][1]];
    near(t.signs.sx, Math.sign(dot(X, t.mesial)), 0, `tooth ${t.tooth} sx`);
    near(t.signs.sy, Math.sign(dot(Y, t.occlusal)), 0, `tooth ${t.tooth} sy`);
    assert.equal(t.signs.sz, 1);
    assert.deepEqual(t.signs.warnings, [], `tooth ${t.tooth}`);
  }
});

test('each clinical error is reported with the sign of Table 1, on every tooth', () => {
  const errors = [
    { mesiodistal: 0.3 }, { mesiodistal: -0.2 },
    { buccolingual: 0.25 }, { buccolingual: -0.15 },
    { occlusogingival: 0.4 }, { occlusogingival: -0.1 },
    { torque: 6 }, { torque: -4 },
    { tip: 5 }, { tip: -3 },
    { rotation: 7 }, { rotation: -2 },
  ];
  for (const t of buildCase()) {
    for (const e of errors) {
      const placed = applyClinicalError(t.reference, t, e);
      const { clinical } = C.measureTooth(t, placed, 'origin');
      for (const k of KEYS) near(clinical[k], e[k] || 0, 1e-6, `tooth ${t.tooth}, ${JSON.stringify(e)}, ${k}`);
    }
  }
});

test('combined small errors are recovered on every tooth', () => {
  const e = { mesiodistal: 0.12, buccolingual: -0.08, occlusogingival: 0.2, torque: 2, tip: -1.5, rotation: 1 };
  for (const t of buildCase()) {
    const { clinical } = C.measureTooth(t, applyClinicalError(t.reference, t, e), 'origin');
    for (const k of KEYS.slice(0, 3)) near(clinical[k], e[k], 1e-6, `tooth ${t.tooth} ${k}`);
    for (const k of KEYS.slice(3)) near(clinical[k], e[k], 0.05, `tooth ${t.tooth} ${k}`); // Euler cross-talk only
  }
});

test('a lone bracket warns that mesial cannot be told from distal', () => {
  const frame = { R: M.identity3(), t: [0, 0, 0] };
  const signs = C.anatomicalSigns(new Map([[21, frame]]));
  assert.equal(signs.get(21).warnings.length, 1);
});

// The case shipped with the app: left brackets (779) have +X mesial, right
// ones (780) +X distal, and +Y occlusal (the hooks are gingival, at −Y).
const manifestPath = path.join(__dirname, '..', 'case', 'manifest.json');
test('local case files (if present): signs match the bracket geometry', { skip: !fs.existsSync(manifestPath) }, () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const signs = C.anatomicalSigns(new Map(manifest.teeth.map((t) => [t.tooth, t.frame])));
  for (const t of manifest.teeth) {
    const s = signs.get(t.tooth);
    assert.equal(s.sx, t.part.startsWith('779') ? 1 : -1, `tooth ${t.tooth} sx`);
    assert.equal(s.sy, 1, `tooth ${t.tooth} sy`);
    assert.deepEqual(s.warnings, [], `tooth ${t.tooth}`);
  }
});
