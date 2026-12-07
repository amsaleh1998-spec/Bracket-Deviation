/*
 * 3D view of the arch: reference (planned) and placed brackets for every
 * tooth, with the selected tooth's mesial, occlusal and buccal directions
 * (three.js r128, global THREE). Returns null when three.js could not be
 * loaded; the numbers still work.
 */
(function (root) {
  'use strict';

  function createViewer(container, onPick) {
    const THREE = root.THREE;
    if (!THREE || !THREE.OrbitControls) return null;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(root.devicePixelRatio || 1);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 0.75));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.6);
    camera.add(keyLight);
    keyLight.position.set(1, 2, 3);
    scene.add(camera);

    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.addEventListener('change', render);

    const groups = { reference: new THREE.Group(), placed: new THREE.Group(), guides: new THREE.Group() };
    Object.values(groups).forEach((g) => scene.add(g));
    const meshes = new Map(); // key -> { reference, placed, referenceSrc, placedSrc }
    let colors = {};
    let selected = null;

    function render() {
      renderer.render(scene, camera);
    }

    function resize() {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    }
    new ResizeObserver(resize).observe(container);

    function dispose(obj) {
      obj.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }

    function geometry(positions) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
      g.computeVertexNormals();
      return g;
    }

    function styleMeshes() {
      for (const [key, entry] of meshes) {
        const dim = selected != null && key !== selected;
        for (const kind of ['reference', 'placed']) {
          const mesh = entry[kind];
          if (!mesh) continue;
          mesh.material.color.set(colors[kind] || '#888888');
          mesh.material.opacity = dim ? 0.15 : kind === 'reference' ? 0.5 : 0.7;
        }
      }
    }

    // list: [{ key, reference, placed }]; meshes are rebuilt only when their positions change.
    function setBrackets(list, newColors) {
      colors = newColors;
      const keys = new Set(list.map((b) => b.key));
      for (const [key, entry] of meshes) {
        if (keys.has(key)) continue;
        ['reference', 'placed'].forEach((kind) => entry[kind] && (groups[kind].remove(entry[kind]), dispose(entry[kind])));
        meshes.delete(key);
      }
      for (const b of list) {
        const entry = meshes.get(b.key) || {};
        for (const kind of ['reference', 'placed']) {
          if (entry[kind + 'Src'] === b[kind]) continue;
          if (entry[kind]) {
            groups[kind].remove(entry[kind]);
            dispose(entry[kind]);
            entry[kind] = null;
          }
          if (b[kind]) {
            const mesh = new THREE.Mesh(
              geometry(b[kind]),
              new THREE.MeshPhongMaterial({ shininess: 60, transparent: true, depthWrite: false, side: THREE.DoubleSide })
            );
            mesh.userData.key = b.key;
            groups[kind].add(mesh);
            entry[kind] = mesh;
          }
          entry[kind + 'Src'] = b[kind];
        }
        meshes.set(b.key, entry);
      }
      styleMeshes();
      render();
    }

    function setSelected(key) {
      selected = key;
      styleMeshes();
      render();
    }

    // guide: { from, to, axes: [mesial, occlusal, buccal], size } in software coordinates
    function setGuide(guide) {
      groups.guides.children.slice().forEach((c) => (groups.guides.remove(c), dispose(c)));
      if (guide) {
        const origin = new THREE.Vector3(...guide.from);
        const size = guide.size;
        [colors.x, colors.y, colors.z].forEach((c, k) => {
          const dir = new THREE.Vector3(...guide.axes[k]);
          groups.guides.add(new THREE.ArrowHelper(dir, origin, size * 0.9, new THREE.Color(c).getHex(), size * 0.18, size * 0.09));
        });
        const marker = (p, c) => {
          const m = new THREE.Mesh(new THREE.SphereGeometry(size * 0.04, 16, 12), new THREE.MeshBasicMaterial({ color: c }));
          m.position.set(p[0], p[1], p[2]);
          return m;
        };
        groups.guides.add(marker(guide.from, colors.reference));
        if (guide.to) {
          groups.guides.add(marker(guide.to, colors.placed));
          const line = new THREE.BufferGeometry().setFromPoints([origin, new THREE.Vector3(...guide.to)]);
          groups.guides.add(new THREE.Line(line, new THREE.LineBasicMaterial({ color: colors.ink })));
        }
      }
      render();
    }

    // Look at a box from in front of it, with up taken from the occlusal
    // direction when one is given.
    function frame(bbox, view) {
      const c = new THREE.Vector3(...bbox.center);
      const d = bbox.diagonal || 1;
      const dir = view && view.toward ? new THREE.Vector3(...view.toward) : new THREE.Vector3(0.15, -0.35, 1);
      controls.target.copy(c);
      camera.position.copy(c).add(dir.normalize().multiplyScalar(d * (view && view.distance ? view.distance : 1.6)));
      camera.up.set(...(view && view.up ? view.up : [0, 1, 0]));
      camera.near = d / 200;
      camera.far = d * 100;
      camera.updateProjectionMatrix();
      camera.lookAt(c);
      controls.update();
      render();
    }

    // Click (not drag) on a bracket to select it.
    const down = { x: 0, y: 0 };
    renderer.domElement.addEventListener('pointerdown', (e) => Object.assign(down, { x: e.clientX, y: e.clientY }));
    renderer.domElement.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || !onPick) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      const targets = [groups.reference, groups.placed].filter((g) => g.visible).flatMap((g) => g.children);
      const hit = ray.intersectObjects(targets)[0];
      onPick(hit ? hit.object.userData.key : null);
    });

    return {
      setBrackets,
      setSelected,
      setGuide,
      frame,
      setColors(newColors) {
        colors = newColors;
        styleMeshes();
        render();
      },
      setVisible(name, visible) {
        groups[name].visible = visible;
        render();
      },
    };
  }

  root.BracketViewer = { createViewer };
})(typeof self !== 'undefined' ? self : this);
