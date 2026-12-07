// Builds case/manifest.json from the bracket files in case/original
// ("11 - 780-0101.stl": tooth number and part number) and case/reference
// ("780-0101r.stl"). Each original is fitted onto its reference once here,
// so the app does not have to at start-up.
const fs = require('fs');
const path = require('path');
const M = require('../src/registration.js');
const C = require('../src/case.js');
const { parseSTL } = require('../src/stl.js');

const dir = path.join(__dirname, '..', 'case');
const load = (rel) => {
  const b = fs.readFileSync(path.join(dir, rel));
  return parseSTL(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)).positions;
};
const files = ['original', 'reference'].flatMap((sub) => fs.readdirSync(path.join(dir, sub)).map((f) => `${sub}/${f}`));
const { teeth, problems } = C.pairCaseFiles(files);
problems.forEach((p) => console.warn('Warning:', p));

const round = (v) => +v.toFixed(9);
const out = teeth.map((t) => {
  const fit = M.register(load(t.original), load(t.reference));
  fit.warnings.forEach((w) => console.warn(`Tooth ${t.tooth}:`, w));
  console.log(`Tooth ${t.tooth} (${t.part}): fit ${fit.rms.toExponential(1)} mm RMS by ${fit.method}`);
  return {
    tooth: t.tooth,
    part: t.part,
    original: t.original,
    reference: t.reference,
    frame: { R: fit.R.map((row) => row.map(round)), t: fit.t.map(round), rms: fit.rms, method: fit.method },
  };
});
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ teeth: out }, null, 1) + '\n');
console.log(`Wrote case/manifest.json with ${out.length} teeth.`);
