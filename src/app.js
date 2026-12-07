/* Page wiring: the case, placed-bracket import, results table, Excel export and 3D view. */
(function () {
  'use strict';

  const M = window.BracketMath;
  const C = window.BracketCase;
  const $ = (id) => document.getElementById(id);

  const MEASURES = [
    { key: 'mesiodistal', label: 'Mesiodistal', unit: 'mm', digits: 3, positive: 'mesial', negative: 'distal' },
    { key: 'buccolingual', label: 'Buccolingual', unit: 'mm', digits: 3, positive: 'buccal', negative: 'lingual' },
    { key: 'occlusogingival', label: 'Occlusogingival', unit: 'mm', digits: 3, positive: 'occlusal', negative: 'gingival' },
    { key: 'torque', label: 'Torque', unit: '°', digits: 2, positive: 'buccal crown', negative: 'lingual crown' },
    { key: 'tip', label: 'Tip', unit: '°', digits: 2, positive: 'mesial crown', negative: 'distal crown' },
    { key: 'rotation', label: 'Rotation', unit: '°', digits: 2, positive: 'mesial-in', negative: 'mesial-out' },
  ];
  const POINT_LABELS = { origin: 'bracket origin', centroid: 'bracket centroid', bbox: 'bounding-box center' };

  const state = {
    teeth: [], // { tooth, part, originalName, referenceName, reference, frame, signs }
    caseLabel: '',
    results: new Map(), // tooth -> { placedName, placed, registration, deviation, error }
    selected: null,
    busy: false,
    caseSaved: false, // the case is stored in this browser
    caseReady: null, // resolves once the startup case has loaded (or failed to)
  };

  const viewer = window.BracketViewer.createViewer($('viewer'), (key) => select(key));
  if (!viewer) $('viewer-offline').hidden = false;

  // ---------------------------------------------------------------------------
  // Background matching (falls back to this page when workers are unavailable)
  // ---------------------------------------------------------------------------

  const pool = {
    workers: null,
    queue: [],
    jobs: new Map(),
    nextId: 1,
    start() {
      if (this.workers) return;
      this.workers = [];
      try {
        const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
        for (let i = 0; i < n; i++) {
          const w = new Worker('src/worker.js');
          w.onmessage = (e) => this.finish(w, e.data);
          w.onerror = (e) => {
            e.preventDefault();
            this.fail(w);
          };
          this.workers.push(w);
        }
      } catch (err) {
        this.workers = [];
      }
    },
    run(a, b) {
      this.start();
      return new Promise((resolve, reject) => {
        this.queue.push({ id: this.nextId++, a, b, resolve, reject });
        this.pump();
      });
    },
    pump() {
      if (!this.workers.length) {
        // no workers: one job at a time on the page, yielding so it can repaint
        if (this.mainBusy || !this.queue.length) return;
        this.mainBusy = true;
        const job = this.queue.shift();
        setTimeout(() => {
          try {
            job.resolve(M.register(job.a, job.b));
          } catch (err) {
            job.reject(err);
          }
          this.mainBusy = false;
          this.pump();
        }, 20);
        return;
      }
      for (const w of this.workers) {
        if (w.job || !this.queue.length) continue;
        w.job = this.queue.shift();
        w.postMessage({ id: w.job.id, a: w.job.a, b: w.job.b });
      }
    },
    finish(w, data) {
      const job = w.job;
      w.job = null;
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.result);
      this.pump();
    },
    fail(w) {
      // a worker that cannot start (e.g. the page was opened as a file): use the page instead
      this.workers = this.workers.filter((x) => x !== w);
      if (w.job) this.queue.unshift(w.job);
      w.job = null;
      w.terminate();
      this.pump();
    },
  };

  // ---------------------------------------------------------------------------
  // Reading files (STL files, or STL files inside .zip archives)
  // ---------------------------------------------------------------------------

  async function readEntries(fileList) {
    const entries = [], skipped = [];
    for (const file of fileList) {
      if (/\.zip$/i.test(file.name)) {
        if (!window.JSZip) {
          skipped.push(`${file.name}: zip files need an internet connection to open. Unzip it and choose the STL files instead.`);
          continue;
        }
        const zip = await window.JSZip.loadAsync(file);
        for (const entry of Object.values(zip.files)) {
          if (entry.dir || !/\.stl$/i.test(entry.name) || /(^|\/)(__MACOSX|\.)/.test(entry.name)) continue;
          entries.push({ name: entry.name.split('/').pop(), buffer: await entry.async('arraybuffer') });
        }
      } else if (/\.stl$/i.test(file.name)) {
        entries.push({ name: file.name, buffer: await file.arrayBuffer() });
      } else {
        skipped.push(`${file.name}: not an STL or zip file.`);
      }
    }
    return { entries, skipped };
  }

  function setupDrop(zoneId, inputId, handler) {
    const zone = $(zoneId), input = $(inputId);
    input.addEventListener('change', () => {
      if (input.files.length) handler([...input.files]);
      input.value = '';
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('dragging');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('dragging');
      if (e.dataTransfer.files.length) handler([...e.dataTransfer.files]);
    });
  }

  function setStatus(text, kind) {
    const el = $('status');
    el.textContent = text || '';
    el.hidden = !text;
    el.dataset.kind = kind || '';
  }

  // ---------------------------------------------------------------------------
  // The case (original + reference brackets)
  // ---------------------------------------------------------------------------

  const basename = (p) => p.split('/').pop();

  // The case is saved in this browser (IndexedDB), so it only has to be loaded once.
  const saved = {
    open() {
      return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('this browser cannot store files'));
        const req = indexedDB.open('bracket-deviation', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('case');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('storage unavailable'));
      });
    },
    async request(mode, fn) {
      const db = await this.open();
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction('case', mode);
          const req = fn(tx.objectStore('case'));
          tx.oncomplete = () => resolve(req.result);
          tx.onerror = tx.onabort = () => reject(tx.error || new Error('storage failed'));
        });
      } finally {
        db.close();
      }
    },
    get() {
      return this.request('readonly', (store) => store.get('current'));
    },
    put(value) {
      return this.request('readwrite', (store) => store.put(value, 'current'));
    },
    clear() {
      return this.request('readwrite', (store) => store.delete('current'));
    },
  };

  const dateLabel = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

  // On start: the case saved in this browser, else a case served next to the
  // app (case/manifest.json, for local use), else ask for the case files.
  async function loadStartupCase() {
    setStatus('Loading the saved case…');
    try {
      const stored = await saved.get();
      if (stored && stored.teeth && stored.teeth.length) {
        setCase(stored.teeth, `Saved case (loaded ${dateLabel(stored.savedAt)})`, true);
        setStatus('');
        return;
      }
    } catch (err) {
      // storage blocked (e.g. a private window): carry on without it
    }
    try {
      const res = await fetch('case/manifest.json');
      if (res.ok) {
        const manifest = await res.json();
        const teeth = await Promise.all(
          manifest.teeth.map(async (t) => {
            const r = await fetch('case/' + t.reference.split('/').map(encodeURIComponent).join('/'));
            if (!r.ok) throw new Error(`${t.reference}: HTTP ${r.status}`);
            return {
              tooth: t.tooth,
              part: t.part,
              originalName: basename(t.original),
              referenceName: basename(t.reference),
              reference: window.BracketSTL.parseSTL(await r.arrayBuffer()).positions,
              frame: t.frame,
            };
          })
        );
        setCase(teeth, 'Case from the app folder', false);
        setStatus('');
        return;
      }
    } catch (err) {
      // no case next to the app (the usual case), or the page was opened as a file
    }
    setCase([], '', false);
    $('case-details').open = true;
    setStatus('First load the case: the original and reference brackets, under "Load the case" above. You only need to do this once in this browser.');
  }

  async function forgetCase() {
    if (!window.confirm('Forget the case saved in this browser? You will need to load the original and reference brackets again.')) return;
    try {
      await saved.clear();
    } catch (err) {
      // nothing saved
    }
    setCase([], '', false);
    $('case-details').open = true;
    setStatus('The saved case was removed from this browser. Load the original and reference brackets to measure again.');
  }

  async function loadCaseFiles(files) {
    if (state.busy) {
      setStatus('Wait until the current files have been processed, then load the case again.', 'warning');
      return;
    }
    state.busy = true;
    try {
      setStatus('Reading the case files…');
      const { entries, skipped } = await readEntries(files);
      const byName = new Map(entries.map((e) => [e.name, e]));
      const { teeth, problems } = C.pairCaseFiles([...byName.keys()]);
      if (!teeth.length) {
        setStatus(
          'No teeth found. Original files are named with the tooth number and part number ("11 - 780-0101.stl"), ' +
            'reference files with the part number and r ("780-0101r.stl").',
          'error'
        );
        return;
      }
      let done = 0;
      setStatus(`Fitting the original brackets onto the references: 0 of ${teeth.length}…`);
      const loaded = await Promise.all(
        teeth.map(async (t) => {
          const original = window.BracketSTL.parseSTL(byName.get(t.original).buffer).positions;
          const reference = window.BracketSTL.parseSTL(byName.get(t.reference).buffer).positions;
          const frame = await pool.run(original, reference);
          setStatus(`Fitting the original brackets onto the references: ${++done} of ${teeth.length}…`);
          return { tooth: t.tooth, part: t.part, originalName: t.original, referenceName: t.reference, reference, frame };
        })
      );
      const savedAt = Date.now();
      let isSaved = true;
      try {
        await saved.put({ savedAt, teeth: loaded.map(({ tooth, part, originalName, referenceName, reference, frame }) => ({ tooth, part, originalName, referenceName, reference, frame })) });
      } catch (err) {
        isSaved = false;
      }
      setCase(loaded, isSaved ? `Saved case (loaded ${dateLabel(savedAt)})` : 'Loaded case', isSaved);
      const notes = problems.concat(skipped);
      if (!isSaved) notes.push('This browser did not allow saving the case, so it will have to be loaded again next time.');
      setStatus(notes.length ? notes.join(' ') : '', notes.length ? 'warning' : '');
    } catch (err) {
      setStatus(`The case files could not be read: ${err.message}`, 'error');
    } finally {
      state.busy = false;
    }
  }

  function setCase(teeth, label, isSaved) {
    const signs = C.anatomicalSigns(new Map(teeth.map((t) => [t.tooth, t.frame])));
    teeth.forEach((t) => (t.signs = signs.get(t.tooth)));
    teeth.sort((a, b) => C.archOrder(a.tooth) - C.archOrder(b.tooth));
    state.teeth = teeth;
    state.caseLabel = label;
    state.caseSaved = !!isSaved;
    state.results = new Map();
    state.selected = null;
    renderCase();
    renderTable();
    drawViewer(true);
  }

  function renderCase() {
    const n = state.teeth.length;
    $('case-summary').textContent = n
      ? `${state.caseLabel}: ${n} brackets, teeth ${state.teeth.map((t) => t.tooth).join(', ')}`
      : 'No case loaded yet';
    $('case-zone-title').textContent = n ? 'Load a different case' : 'Load the case';
    $('forget-case').hidden = !state.caseSaved;
    $('case-list').replaceChildren(
      ...state.teeth.map((t) => {
        const li = document.createElement('li');
        li.innerHTML = '<span class="tooth"></span><span class="files"></span>';
        li.querySelector('.tooth').textContent = t.tooth;
        li.querySelector('.files').textContent = `${t.originalName} · ${t.referenceName}`;
        return li;
      })
    );
    $('placed-zone').classList.toggle('disabled', !n);
  }

  // ---------------------------------------------------------------------------
  // Placed brackets
  // ---------------------------------------------------------------------------

  async function importPlaced(files) {
    await state.caseReady; // files dropped while the case is still loading
    if (state.busy) {
      setStatus('Wait until the current files have been processed, then import again.', 'warning');
      return;
    }
    if (!state.teeth.length) {
      $('case-details').open = true;
      setStatus('Load the case first: the original and reference brackets, under "Load the case" above.', 'error');
      return;
    }
    state.busy = true;
    try {
      setStatus('Reading the placed brackets…');
      const { entries, skipped } = await readEntries(files);
      const byName = new Map(entries.map((e) => [e.name, e]));
      const { matched, unmatched, duplicates } = C.matchPlacedFiles([...byName.keys()], state.teeth);
      const notes = skipped.slice();
      if (unmatched.length) notes.push(`Not matched to any tooth: ${unmatched.join(', ')}.`);
      if (duplicates.length) notes.push(`Ignored, a file for the same tooth came first: ${duplicates.join(', ')}.`);
      if (!matched.size) {
        setStatus(notes.join(' ') || 'No placed bracket files found.', 'error');
        return;
      }
      const jobs = [...matched].map(([tooth, name]) => ({ tooth: state.teeth.find((t) => t.tooth === tooth), name }));
      jobs.forEach(({ tooth, name }) => state.results.set(tooth.tooth, { placedName: name, pending: true }));
      renderTable();
      let done = 0;
      setStatus(`Matching the placed brackets: 0 of ${jobs.length}…`);
      await Promise.all(
        jobs.map(async ({ tooth, name }) => {
          const result = { placedName: name };
          try {
            result.placed = window.BracketSTL.parseSTL(byName.get(name).buffer).positions;
            result.registration = await pool.run(tooth.reference, result.placed);
            result.deviation = C.deviationFor(tooth, result.registration, pointMode());
          } catch (err) {
            result.error = err.message;
          }
          state.results.set(tooth.tooth, result);
          setStatus(`Matching the placed brackets: ${++done} of ${jobs.length}…`);
          renderTable();
          drawViewer(false);
        })
      );
      const missing = state.teeth.filter((t) => !state.results.has(t.tooth)).map((t) => t.tooth);
      if (missing.length) notes.push(`No placed file for tooth ${missing.join(', ')}.`);
      setStatus(notes.length ? notes.join(' ') : `Done: ${matched.size} brackets measured.`, notes.length ? 'warning' : 'ok');
      if (state.selected == null) select(state.teeth.find((t) => state.results.get(t.tooth)?.deviation)?.tooth ?? null);
      else select(state.selected);
    } catch (err) {
      setStatus(`The placed brackets could not be read: ${err.message}`, 'error');
    } finally {
      state.busy = false;
    }
  }

  const pointMode = () => document.querySelector('input[name="point"]:checked').value;

  function remeasure() {
    for (const t of state.teeth) {
      const r = state.results.get(t.tooth);
      if (r && r.registration) r.deviation = C.deviationFor(t, r.registration, pointMode());
    }
    renderTable();
    select(state.selected);
  }

  // ---------------------------------------------------------------------------
  // Results table
  // ---------------------------------------------------------------------------

  const fmt = (v, digits) => {
    const s = (Math.abs(v) < 0.5 * Math.pow(10, -digits) ? 0 : v).toFixed(digits);
    if (s === (0).toFixed(digits)) return s;
    return v > 0 ? '+' + s : '−' + s.slice(1);
  };

  function thresholds() {
    return { mm: parseFloat($('limit-mm').value) || Infinity, deg: parseFloat($('limit-deg').value) || Infinity };
  }

  function summary(values) {
    const n = values.length;
    if (!n) return null;
    const mean = values.reduce((s, v) => s + v, 0) / n;
    const sd = n > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;
    const abs = values.map(Math.abs);
    return { n, mean, sd, meanAbs: abs.reduce((s, v) => s + v, 0) / n, maxAbs: Math.max(...abs) };
  }

  // 3D distance and total rotation are never negative: mean, SD and max only.
  function unsignedStat(values, key) {
    const s = summary(values);
    return s && key !== 'meanAbs' ? s[key] : null;
  }

  function measuredRows() {
    return state.teeth.map((t) => ({ t, r: state.results.get(t.tooth) })).filter(({ r }) => r && r.deviation);
  }

  function cell(tag, text, cls) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }

  function renderTable() {
    const body = $('results-body');
    const limit = thresholds();
    body.replaceChildren(
      ...state.teeth.map((t) => {
        const r = state.results.get(t.tooth);
        const tr = document.createElement('tr');
        tr.dataset.tooth = t.tooth;
        tr.tabIndex = 0;
        tr.classList.toggle('selected', state.selected === t.tooth);
        tr.append(cell('th', t.tooth, 'tooth'), cell('td', t.part || '', 'part'));
        if (r && r.deviation) {
          const c = r.deviation.clinical;
          for (const m of MEASURES) {
            const over = Math.abs(c[m.key]) > (m.unit === 'mm' ? limit.mm : limit.deg);
            tr.append(cell('td', fmt(c[m.key], m.digits), 'num' + (over ? ' over' : '')));
          }
          tr.append(cell('td', c.distance.toFixed(3), 'num muted'), cell('td', c.angle.toFixed(2), 'num muted'));
          const warn = r.registration.warnings.length || t.signs.warnings.length;
          tr.append(cell('td', warn ? 'Check' : 'OK', 'state ' + (warn ? 'warn' : 'ok')));
        } else {
          const text = !r ? 'No placed file' : r.pending ? 'Matching…' : `Error: ${r.error}`;
          const td = cell('td', text, 'empty-row' + (r && r.error ? ' error' : ''));
          td.colSpan = MEASURES.length + 3;
          tr.append(td);
        }
        return tr;
      })
    );

    const rows = measuredRows();
    const foot = $('results-foot');
    const stats = [['Mean', 'mean'], ['SD', 'sd'], ['Mean absolute', 'meanAbs'], ['Max absolute', 'maxAbs']];
    foot.replaceChildren(
      ...stats.map(([label, key]) => {
        const tr = document.createElement('tr');
        const th = cell('th', label, 'stat');
        th.colSpan = 2;
        tr.append(th);
        for (const m of MEASURES) {
          const s = summary(rows.map(({ r }) => r.deviation.clinical[m.key]));
          const v = s ? s[key] : null;
          tr.append(cell('td', v == null ? '—' : key === 'mean' ? fmt(v, m.digits) : v.toFixed(m.digits), 'num'));
        }
        for (const [k, d] of [['distance', 3], ['angle', 2]]) {
          const v = unsignedStat(rows.map(({ r }) => r.deviation.clinical[k]), key);
          tr.append(cell('td', v == null ? (rows.length ? '' : '—') : v.toFixed(d), 'num muted'));
        }
        tr.append(cell('td', ''));
        return tr;
      })
    );
    $('results-count').textContent = rows.length
      ? `${rows.length} of ${state.teeth.length} brackets measured at the ${POINT_LABELS[pointMode()]}`
      : 'Import the placed brackets to see their deviations.';
    $('download').disabled = !rows.length;
  }

  // ---------------------------------------------------------------------------
  // Selected tooth: details and 3D view
  // ---------------------------------------------------------------------------

  function select(tooth) {
    state.selected = state.teeth.some((t) => t.tooth === tooth) ? tooth : null;
    document.querySelectorAll('#results-body tr').forEach((tr) => tr.classList.toggle('selected', +tr.dataset.tooth === state.selected));
    renderDetail();
    if (viewer) {
      viewer.setSelected(state.selected);
      viewer.setGuide(guideFor(state.selected));
    }
  }

  function renderDetail() {
    const t = state.teeth.find((x) => x.tooth === state.selected);
    $('detail').hidden = !t;
    if (!t) return;
    const r = state.results.get(t.tooth);
    $('detail-title').textContent = `Tooth ${t.tooth}${t.part ? ' · ' + t.part : ''}`;
    const facts = [
      ['Original', t.originalName],
      ['Reference', t.referenceName],
      ['Placed', r ? r.placedName : 'not imported'],
    ];
    if (r && r.registration) {
      const reg = r.registration;
      const mm = (v) => (v < 0.0001 ? '< 0.0001' : v.toFixed(4));
      facts.push(['Fit', `${mm(reg.rms)} mm RMS, ${mm(reg.maxError)} mm max (${reg.method === 'vertex' ? 'by vertices' : 'by surface'})`]);
      facts.push(['Measured at', `${POINT_LABELS[pointMode()]}, ${r.deviation.point.map((v) => v.toFixed(3)).join(', ')} (software coordinates)`]);
    }
    $('detail-facts').replaceChildren(...facts.flatMap(([k, v]) => [cell('dt', k), cell('dd', v)]));
    const warnings = t.signs.warnings.concat(r && r.registration ? r.registration.warnings : []);
    $('detail-warnings').replaceChildren(...warnings.map((w) => cell('li', w)));
  }

  function guideFor(tooth) {
    const t = state.teeth.find((x) => x.tooth === tooth);
    if (!t) return null;
    const r = state.results.get(tooth);
    const from = r && r.deviation ? r.deviation.global.from : t.frame.t;
    return {
      from,
      to: r && r.deviation ? r.deviation.global.to : null,
      axes: C.anatomicalAxes(t.frame, t.signs),
      size: M.boundingBox(t.reference).diagonal * 0.6,
    };
  }

  function token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function viewerColors() {
    return {
      reference: token('--ref'),
      placed: token('--placed'),
      ink: token('--ink'),
      x: token('--axis-x'),
      y: token('--axis-y'),
      z: token('--axis-z'),
    };
  }

  function archBox() {
    const pts = state.teeth.map((t) => M.boundingBox(t.reference)).flatMap((b) => [...b.min, ...b.max]);
    return pts.length ? M.boundingBox(Float64Array.from(pts)) : null;
  }

  function drawViewer(reframe) {
    if (!viewer) return;
    viewer.setBrackets(
      state.teeth.map((t) => ({ key: t.tooth, reference: t.reference, placed: state.results.get(t.tooth)?.placed || null })),
      viewerColors()
    );
    if (reframe) showWholeArch();
  }

  // Face the arch: look from the buccal side of the front teeth, occlusal edges down for the upper arch.
  function showWholeArch() {
    const box = archBox();
    if (!viewer || !box) return;
    const n = state.teeth.length;
    const avg = (k) => [0, 1, 2].map((i) => state.teeth.reduce((s, t) => s + C.anatomicalAxes(t.frame, t.signs)[k][i], 0) / n);
    const occlusal = avg(1), buccal = avg(2);
    const upper = state.teeth.filter((t) => [1, 2, 5, 6].includes(C.quadrantOf(t.tooth))).length >= n / 2;
    viewer.frame(box, { toward: buccal.map((v, i) => v - 0.6 * occlusal[i]), up: occlusal.map((v) => (upper ? -v : v)), distance: 1.3 });
  }

  function focusSelected() {
    const t = state.teeth.find((x) => x.tooth === state.selected);
    if (!viewer || !t) return;
    const [, o, b] = C.anatomicalAxes(t.frame, t.signs);
    const upper = [1, 2, 5, 6].includes(C.quadrantOf(t.tooth));
    viewer.frame(M.boundingBox(t.reference), { toward: b.map((v, i) => v - 0.3 * o[i]), up: o.map((v) => (upper ? -v : v)), distance: 3.2 });
  }

  // ---------------------------------------------------------------------------
  // Excel export
  // ---------------------------------------------------------------------------

  function downloadExcel() {
    const XLSX = window.XLSX;
    if (!XLSX) {
      setStatus('The Excel export needs an internet connection to load. Reconnect and reload the page.', 'error');
      return;
    }
    const point = POINT_LABELS[pointMode()];
    const header = ['Tooth', 'Bracket', 'Placed file', ...MEASURES.map((m) => `${m.label} (${m.unit === 'mm' ? 'mm' : 'deg'})`), '3D distance (mm)', 'Total rotation (deg)'];
    const meaning = ['', '', '', ...MEASURES.map((m) => `+ ${m.positive} / − ${m.negative}`), '', ''];
    const aoa = [
      ['Bracket deviation: placed relative to reference (planned)'],
      [`Measured at the ${point}. Signs as in Table 1, Angle Orthodontist 2022;92(3) (see the "Sign conventions" sheet).`],
      [],
      header,
      meaning,
    ];
    const firstRow = aoa.length;
    for (const t of state.teeth) {
      const r = state.results.get(t.tooth);
      if (r && r.deviation) {
        const c = r.deviation.clinical;
        const clean = (v) => (Math.abs(v) < 5e-7 ? 0 : v); // no "−0.00" for rounding noise
        aoa.push([t.tooth, t.part || '', r.placedName, ...MEASURES.map((m) => clean(c[m.key])), clean(c.distance), clean(c.angle)]);
      } else {
        aoa.push([t.tooth, t.part || '', r ? `${r.placedName} (${r.error || 'not measured'})` : 'no placed file']);
      }
    }
    aoa.push([]);
    const rows = measuredRows();
    for (const [label, key] of [['Mean', 'mean'], ['SD', 'sd'], ['Mean absolute', 'meanAbs'], ['Max absolute', 'maxAbs']]) {
      aoa.push([
        label, '', `n = ${rows.length}`,
        ...MEASURES.map((m) => summary(rows.map(({ r }) => r.deviation.clinical[m.key]))[key]),
        ...['distance', 'angle'].map((k) => unsignedStat(rows.map(({ r }) => r.deviation.clinical[k]), key) ?? ''),
      ]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let R = firstRow; R <= range.e.r; R++) {
      for (let col = 3; col < 3 + MEASURES.length + 2; col++) {
        const c = ws[XLSX.utils.encode_cell({ r: R, c: col })];
        if (c && c.t === 'n') {
          const idx = col - 3;
          const mm = idx < MEASURES.length ? MEASURES[idx].unit === 'mm' : idx === MEASURES.length;
          c.z = mm ? '0.000' : '0.00';
        }
      }
    }
    ws['!cols'] = [{ wch: 13 }, { wch: 10 }, { wch: 22 }, ...MEASURES.map(() => ({ wch: 17 })), { wch: 16 }, { wch: 19 }];
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 8 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } }];

    const conventions = XLSX.utils.aoa_to_sheet([
      ['Dimension', 'Measure type', 'Positive (+)', 'Negative (−)'],
      ['Mesiodistal', 'Linear (mm)', 'Mesial translation', 'Distal translation'],
      ['Buccolingual', 'Linear (mm)', 'Buccal translation', 'Lingual translation'],
      ['Occlusogingival', 'Linear (mm)', 'Occlusal translation', 'Gingival translation'],
      ['Torque', 'Angular (°)', 'Buccal crown torque', 'Lingual crown torque'],
      ['Tip', 'Angular (°)', 'Mesial crown tip', 'Distal crown tip'],
      ['Rotation', 'Angular (°)', 'Mesial-in', 'Mesial-out'],
      [],
      ['Source: Table 1, Directionality of Bonding Error, Angle Orthodontist 2022;92(3).'],
      ['Values are the placed bracket relative to the reference (planned) bracket, along the planned bracket\'s own axes.'],
      ['Mesial is toward the neighbouring tooth nearer the midline, buccal is the side away from the bracket pad, occlusal follows from those two and the quadrant.'],
      ['Angles are split into torque, then rotation, then tip (rotations about the mesiodistal, occlusogingival and buccolingual axes).'],
    ]);
    conventions['!cols'] = [{ wch: 18 }, { wch: 14 }, { wch: 22 }, { wch: 22 }];

    const details = XLSX.utils.aoa_to_sheet([
      ['Tooth', 'Bracket', 'Original file', 'Reference file', 'Placed file', 'Fit RMS (mm)', 'Fit max (mm)', 'Matching',
        'Point X', 'Point Y', 'Point Z', 'Warnings'],
      ...state.teeth.map((t) => {
        const r = state.results.get(t.tooth);
        const reg = r && r.registration;
        const warn = t.signs.warnings.concat(reg ? reg.warnings : []).join(' ');
        return [t.tooth, t.part || '', t.originalName, t.referenceName, r ? r.placedName : '',
          reg ? reg.rms : '', reg ? reg.maxError : '', reg ? (reg.method === 'vertex' ? 'vertices' : 'surface (ICP)') : '',
          ...(r && r.deviation ? r.deviation.point : ['', '', '']), warn];
      }),
    ]);
    for (let R = 1; R <= state.teeth.length; R++) {
      for (const col of [5, 6]) {
        const c = details[XLSX.utils.encode_cell({ r: R, c: col })];
        if (c && c.t === 'n') c.z = '0.000000';
      }
    }
    details['!cols'] = [{ wch: 7 }, { wch: 10 }, { wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 13 }, { wch: 13 }, { wch: 13 },
      { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 60 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Deviations');
    XLSX.utils.book_append_sheet(wb, conventions, 'Sign conventions');
    XLSX.utils.book_append_sheet(wb, details, 'Details');
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    XLSX.writeFile(wb, `bracket-deviation-${stamp}.xlsx`);
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------

  // a file dropped outside the drop zones should not make the browser open it instead of the app
  ['dragover', 'drop'].forEach((type) => window.addEventListener(type, (e) => e.preventDefault()));
  setupDrop('placed-zone', 'placed-files', importPlaced);
  setupDrop('case-zone', 'case-files', loadCaseFiles);
  document.querySelectorAll('input[name="point"]').forEach((r) => r.addEventListener('change', remeasure));
  ['limit-mm', 'limit-deg'].forEach((id) => $(id).addEventListener('input', renderTable));
  $('results-body').addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (tr) select(+tr.dataset.tooth);
  });
  $('results-body').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr');
    if (tr && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      select(+tr.dataset.tooth);
    }
  });
  $('download').addEventListener('click', downloadExcel);
  $('forget-case').addEventListener('click', forgetCase);
  $('view-arch').addEventListener('click', showWholeArch);
  $('view-tooth').addEventListener('click', focusSelected);
  ['reference', 'placed'].forEach((g) =>
    $(`show-${g}`).addEventListener('change', (e) => viewer && viewer.setVisible(g, e.target.checked))
  );
  const recolor = () => viewer && (viewer.setColors(viewerColors()), viewer.setGuide(guideFor(state.selected)));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolor);
  new MutationObserver(recolor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  state.caseReady = loadStartupCase();
})();
