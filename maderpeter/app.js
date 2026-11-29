(() => {
  'use strict';

  // ============================================================
  // Configuration & Shared State
  // ============================================================
  const GRID_N = 44; // 45 x 45 vertices = 2,025 verts, 3,872 triangles
  const VERTS_PER_ROW = GRID_N + 1;
  const VERT_COUNT = VERTS_PER_ROW * VERTS_PER_ROW;

  const state = {
    mode: 'pet', // 'pet' | 'squish' | 'boop'
    wireframe: false,
    soundEnabled: false,
    hoverPet: true,
    blushEnabled: true,
    softnessScale: 1.0,
    pressureScale: 1.0,
    bounceScale: 1.0,

    // Viewport & face quad layout in CSS pixels
    viewW: window.innerWidth,
    viewH: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    faceCx: window.innerWidth * 0.5,
    faceCy: window.innerHeight * 0.49,
    faceSize: Math.min(window.innerWidth, window.innerHeight) * 0.64,

    // Pointer & articulated hand state
    pointer: {
      inside: false,
      overUI: false,
      down: false,
      x: window.innerWidth * 0.5,
      y: window.innerHeight * 0.5,
      smoothX: window.innerWidth * 0.5,
      smoothY: window.innerHeight * 0.5,
      prevX: window.innerWidth * 0.5,
      prevY: window.innerHeight * 0.5,
      vx: 0,
      vy: 0,
      speed: 0,
      angle: 0,
      pressure: 0,
      touchingFace: false,
      uvX: 0.5,
      uvY: 0.5,
      grabAnchorDx: 0,
      grabAnchorDy: 0,
    },

    // Comfort / bliss tracking
    bliss: 0, // 0..100
    petDistanceAccum: 0,
    petCount: 0,
    lastSparkleTime: 0,
    time: 0,
  };

  // DOM References
  const stageEl = document.getElementById('stage');
  const faceCanvas = document.getElementById('faceCanvas');
  const fxCanvas = document.getElementById('fxCanvas');
  const fxCtx = fxCanvas.getContext('2d');
  const handCursor = document.getElementById('handCursor');
  const handPivot = document.getElementById('handPivot');
  const studioGlow = document.getElementById('studioGlow');
  const headGroundShadow = document.getElementById('headGroundShadow');

  const moodEmojiEl = document.getElementById('moodEmoji');
  const moodLabelEl = document.getElementById('moodLabel');
  const moodFillEl = document.getElementById('moodFill');
  const petCountEl = document.getElementById('petCount');

  const settingsPanel = document.getElementById('settingsPanel');
  const btnSettings = document.getElementById('btnSettings');
  const btnWireframe = document.getElementById('btnWireframe');
  const btnSound = document.getElementById('btnSound');
  const soundIconEl = document.getElementById('soundIcon');
  const btnReset = document.getElementById('btnReset');
  const fileInput = document.getElementById('fileInput');
  const modeButtons = Array.from(document.querySelectorAll('[data-mode]'));

  const optSoftness = document.getElementById('optSoftness');
  const optPressure = document.getElementById('optPressure');
  const optBounce = document.getElementById('optBounce');
  const optHoverPet = document.getElementById('optHoverPet');
  const optBlush = document.getElementById('optBlush');
  const valSoftness = document.getElementById('valSoftness');
  const valPressure = document.getElementById('valPressure');
  const valBounce = document.getElementById('valBounce');

  // ============================================================
  // Smart Image Preprocessor (Pads Canvas + Flood-Fill BG Removal)
  // ============================================================
  function preprocessFaceImage(img) {
    const texSize = 512;
    const padRatio = 0.095; // safe margin so deformations never clip
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    ctx.clearRect(0, 0, texSize, texSize);

    // Draw image centered with aspect fit inside padded region
    const avail = texSize * (1 - padRatio * 2);
    const scale = Math.min(avail / img.width, avail / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const drawX = (texSize - drawW) * 0.5;
    const drawY = (texSize - drawH) * 0.5;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, drawX, drawY, drawW, drawH);

    const imgData = ctx.getImageData(0, 0, texSize, texSize);
    const data = imgData.data;

    // Detect if the source image itself has a solid near-white background at its corners
    const sampleCorner = (px, py) => {
      const ix = Math.max(0, Math.min(texSize - 1, Math.round(px)));
      const iy = Math.max(0, Math.min(texSize - 1, Math.round(py)));
      const idx = (iy * texSize + ix) * 4;
      return { r: data[idx], g: data[idx + 1], b: data[idx + 2], a: data[idx + 3] };
    };

    const corners = [
      sampleCorner(drawX + 3, drawY + 3),
      sampleCorner(drawX + drawW - 4, drawY + 3),
      sampleCorner(drawX + 3, drawY + drawH - 4),
      sampleCorner(drawX + drawW - 4, drawY + drawH - 4),
    ];

    const whiteCorners = corners.filter(
      (c) => c.a > 220 && c.r > 232 && c.g > 232 && c.b > 232
    ).length;

    if (whiteCorners >= 3) {
      // Flood-fill from outer border of the texture through near-white / transparent pixels
      const total = texSize * texSize;
      const visited = new Uint8Array(total);
      const isBg = new Uint8Array(total);
      const queue = new Int32Array(total);
      let head = 0;
      let tail = 0;

      const isNearWhiteOrEmpty = (p) => {
        const i = p * 4;
        const a = data[i + 3];
        if (a < 20) return true;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const minC = Math.min(r, g, b);
        const maxC = Math.max(r, g, b);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // High brightness + low chroma => white background
        return lum > 224 && (maxC - minC) < 28 && minC > 205;
      };

      const push = (p) => {
        if (!visited[p] && isNearWhiteOrEmpty(p)) {
          visited[p] = 1;
          isBg[p] = 1;
          queue[tail++] = p;
        }
      };

      for (let x = 0; x < texSize; x++) {
        push(x);
        push((texSize - 1) * texSize + x);
      }
      for (let y = 0; y < texSize; y++) {
        push(y * texSize);
        push(y * texSize + (texSize - 1));
      }

      while (head < tail) {
        const p = queue[head++];
        const x = p % texSize;
        const y = (p - x) / texSize;
        if (x > 0) push(p - 1);
        if (x < texSize - 1) push(p + 1);
        if (y > 0) push(p - texSize);
        if (y < texSize - 1) push(p + texSize);
      }

      // Clear background pixels & apply soft 2px anti-aliased feather + white halo decontamination
      for (let p = 0; p < total; p++) {
        if (isBg[p]) {
          data[p * 4 + 3] = 0;
        }
      }

      // Compute distance-1 and distance-2 fringe pixels bordering background
      const alphaCopy = new Uint8Array(total);
      for (let p = 0; p < total; p++) alphaCopy[p] = data[p * 4 + 3];

      for (let y = 1; y < texSize - 1; y++) {
        for (let x = 1; x < texSize - 1; x++) {
          const p = y * texSize + x;
          if (isBg[p]) continue;
          let bgNeighbors = 0;
          if (isBg[p - 1]) bgNeighbors++;
          if (isBg[p + 1]) bgNeighbors++;
          if (isBg[p - texSize]) bgNeighbors++;
          if (isBg[p + texSize]) bgNeighbors++;
          if (isBg[p - texSize - 1]) bgNeighbors++;
          if (isBg[p - texSize + 1]) bgNeighbors++;
          if (isBg[p + texSize - 1]) bgNeighbors++;
          if (isBg[p + texSize + 1]) bgNeighbors++;

          if (bgNeighbors > 0) {
            const idx = p * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

            // Soften bright fringe pixels and decontaminate white matte
            const feather = Math.max(0.0, 1.0 - (bgNeighbors / 8) * 0.72);
            const whiteFade = lum > 0.72 ? Math.max(0.08, 1.0 - (lum - 0.72) * 3.1) : 1.0;
            const newAlpha = Math.round(alphaCopy[p] * feather * whiteFade);
            data[idx + 3] = newAlpha;

            // Slight darkening of bright white edge bleed
            if (lum > 0.65) {
              const pull = (lum - 0.65) * 0.45;
              data[idx] = Math.max(0, Math.round(r * (1 - pull)));
              data[idx + 1] = Math.max(0, Math.round(g * (1 - pull)));
              data[idx + 2] = Math.max(0, Math.round(b * (1 - pull)));
            }
          }
        }
      }

      ctx.putImageData(imgData, 0, 0);
    }

    // Build normalized alpha mask & bounding box for physics & hit testing
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    let sumX = 0, sumY = 0, massCount = 0;
    const mask = new Float32Array(VERT_COUNT);

    for (let j = 0; j < VERTS_PER_ROW; j++) {
      const v = j / GRID_N;
      const py = Math.min(texSize - 1, Math.round(v * (texSize - 1)));
      for (let i = 0; i < VERTS_PER_ROW; i++) {
        const u = i / GRID_N;
        const px = Math.min(texSize - 1, Math.round(u * (texSize - 1)));
        // Sample 3x3 neighborhood average alpha for smooth contact detection
        let aSum = 0;
        let samples = 0;
        for (let oy = -2; oy <= 2; oy += 2) {
          for (let ox = -2; ox <= 2; ox += 2) {
            const sx = Math.max(0, Math.min(texSize - 1, px + ox));
            const sy = Math.max(0, Math.min(texSize - 1, py + oy));
            aSum += data[(sy * texSize + sx) * 4 + 3] / 255;
            samples++;
          }
        }
        const aAvg = aSum / samples;
        mask[j * VERTS_PER_ROW + i] = aAvg;

        if (aAvg > 0.25) {
          if (u < minX) minX = u;
          if (u > maxX) maxX = u;
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
          sumX += u * aAvg;
          sumY += v * aAvg;
          massCount += aAvg;
        }
      }
    }

    const bounds = massCount > 0
      ? {
          minX,
          maxX,
          minY,
          maxY,
          cx: sumX / massCount,
          cy: sumY / massCount,
          w: Math.max(0.2, maxX - minX),
          h: Math.max(0.2, maxY - minY),
        }
      : { minX: 0.15, maxX: 0.85, minY: 0.1, maxY: 0.9, cx: 0.5, cy: 0.5, w: 0.7, h: 0.8 };

    return { canvas, mask, bounds };
  }

  // ============================================================
  // Soft-Body Face Physics Engine (2-Layer: Whole-Head + Local Skin Mesh)
  // ============================================================
  class FacePhysics {
    constructor() {
      this.restX = new Float32Array(VERT_COUNT); // -1..1 local quad space
      this.restY = new Float32Array(VERT_COUNT); // -1..1 (Y up for WebGL)
      this.uvX = new Float32Array(VERT_COUNT);
      this.uvY = new Float32Array(VERT_COUNT);

      this.baseZ = new Float32Array(VERT_COUNT); // anatomical 2.5D head relief
      this.softness = new Float32Array(VERT_COUNT); // anatomical skin compliance
      this.alphaMask = new Float32Array(VERT_COUNT);

      // Dynamic local displacement relative to rest pose
      this.dx = new Float32Array(VERT_COUNT);
      this.dy = new Float32Array(VERT_COUNT);
      this.dz = new Float32Array(VERT_COUNT);

      this.vx = new Float32Array(VERT_COUNT);
      this.vy = new Float32Array(VERT_COUNT);
      this.vz = new Float32Array(VERT_COUNT);

      // Scratch arrays for neighbor Laplacian forces
      this.fx = new Float32Array(VERT_COUNT);
      this.fy = new Float32Array(VERT_COUNT);
      this.fz = new Float32Array(VERT_COUNT);

      // Output buffers for WebGL
      this.positions = new Float32Array(VERT_COUNT * 3);
      this.normals = new Float32Array(VERT_COUNT * 3);
      this.strains = new Float32Array(VERT_COUNT);

      // Whole-head elastic rig (headpat squish, tilt, bob, lean)
      this.rig = {
        tx: 0, ty: 0, vtx: 0, vty: 0,
        rot: 0, vrot: 0,
        squash: 0, vsquash: 0,
        yaw: 0, vyaw: 0,
        pitch: 0, vpitch: 0,
      };

      this.bounds = { minX: 0.15, maxX: 0.85, minY: 0.1, maxY: 0.9, cx: 0.5, cy: 0.5, w: 0.7, h: 0.8 };

      this.initRestGrid();
    }

    initRestGrid() {
      for (let j = 0; j < VERTS_PER_ROW; j++) {
        const v = j / GRID_N; // 0 (top) -> 1 (bottom)
        for (let i = 0; i < VERTS_PER_ROW; i++) {
          const u = i / GRID_N; // 0 (left) -> 1 (right)
          const idx = j * VERTS_PER_ROW + i;
          this.uvX[idx] = u;
          this.uvY[idx] = v;
          this.restX[idx] = u * 2 - 1;
          this.restY[idx] = 1 - v * 2; // WebGL Y+ is up
          this.alphaMask[idx] = 1;
        }
      }
      this.buildAnatomicalMaps();
    }

    setMaskAndBounds(mask, bounds) {
      this.alphaMask.set(mask);
      this.bounds = bounds;
      this.buildAnatomicalMaps();
      this.reset();
    }

    buildAnatomicalMaps() {
      const b = this.bounds;
      const gauss = (x, y, cx, cy, rx, ry) => {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        return Math.exp(-(dx * dx + dy * dy));
      };

      for (let idx = 0; idx < VERT_COUNT; idx++) {
        const u = this.uvX[idx];
        const v = this.uvY[idx];

        // Normalized face-relative coordinates (-1..1 across detected head)
        const nx = (u - b.cx) / (b.w * 0.5);
        const ny = (v - b.cy) / (b.h * 0.5);

        // Base 3D head dome relief
        const r2 = nx * nx * 0.92 + ny * ny * 0.88;
        let z = Math.sqrt(Math.max(0, 1 - r2)) * 0.24;

        // Nose ridge prominence
        z += gauss(nx, ny, 0.0, 0.06, 0.15, 0.24) * 0.095;
        // Cheekbone volume
        z += gauss(nx, ny, -0.44, 0.14, 0.28, 0.24) * 0.045;
        z += gauss(nx, ny, 0.44, 0.14, 0.28, 0.24) * 0.045;
        // Forehead dome
        z += gauss(nx, ny, 0.0, -0.48, 0.48, 0.28) * 0.035;
        // Chin contour
        z += gauss(nx, ny, 0.0, 0.72, 0.30, 0.22) * 0.04;
        // Slight eye socket recess
        z -= gauss(nx, ny, -0.32, -0.17, 0.17, 0.11) * 0.032;
        z -= gauss(nx, ny, 0.32, -0.17, 0.17, 0.11) * 0.032;

        this.baseZ[idx] = z;

        // Anatomical bone vs. soft-tissue map:
        // Cranium, forehead, brow & nasal bridge sit over solid bone (very low local deform);
        // Cheeks, mouth corners, lower jaw, nose tip & ears carry real soft tissue / cartilage give.
        let soft = 0.20;
        // Soft buccal cheeks (primary soft tissue on a human face)
        soft += gauss(nx, ny, -0.46, 0.22, 0.27, 0.27) * 0.78;
        soft += gauss(nx, ny, 0.46, 0.22, 0.27, 0.27) * 0.78;
        // Lower cheeks / mouth-corner muscle compliance
        soft += gauss(nx, ny, -0.28, 0.42, 0.22, 0.18) * 0.34;
        soft += gauss(nx, ny, 0.28, 0.42, 0.22, 0.18) * 0.34;
        // Chin pad & lower jaw skin
        soft += gauss(nx, ny, 0.0, 0.70, 0.34, 0.20) * 0.38;
        // Flexible nose tip cartilage (bridge above stays bony)
        soft += gauss(nx, ny, 0.0, 0.11, 0.13, 0.12) * 0.42;
        // Ear cartilage on flanks
        soft += gauss(nx, ny, -0.90, 0.16, 0.18, 0.24) * 0.56;
        soft += gauss(nx, ny, 0.90, 0.16, 0.18, 0.24) * 0.56;
        // Subtle brow/scalp skin glide (tight over frontal bone)
        soft += gauss(nx, ny, 0.0, -0.44, 0.46, 0.24) * 0.06;
        // Protect orbital area & upper nasal bridge so eyes never melt or smear
        soft *= 1.0 - gauss(nx, ny, -0.32, -0.17, 0.17, 0.11) * 0.58;
        soft *= 1.0 - gauss(nx, ny, 0.32, -0.17, 0.17, 0.11) * 0.58;
        soft *= 1.0 - gauss(nx, ny, 0.0, -0.08, 0.11, 0.14) * 0.45;

        this.softness[idx] = Math.max(0.14, Math.min(1.05, soft));
      }
    }

    reset() {
      this.dx.fill(0);
      this.dy.fill(0);
      this.dz.fill(0);
      this.vx.fill(0);
      this.vy.fill(0);
      this.vz.fill(0);
      Object.keys(this.rig).forEach((k) => {
        this.rig[k] = 0;
      });
    }

    sampleAlphaAtUV(u, v) {
      if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
      const gx = u * GRID_N;
      const gy = v * GRID_N;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const x1 = Math.min(GRID_N, x0 + 1);
      const y1 = Math.min(GRID_N, y0 + 1);
      const fx = gx - x0;
      const fy = gy - y0;

      const a00 = this.alphaMask[y0 * VERTS_PER_ROW + x0];
      const a10 = this.alphaMask[y0 * VERTS_PER_ROW + x1];
      const a01 = this.alphaMask[y1 * VERTS_PER_ROW + x0];
      const a11 = this.alphaMask[y1 * VERTS_PER_ROW + x1];
      return (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
    }

    // Apply localized fingertip boop impulse on click in 'boop' mode
    triggerBoopImpulse(localX, localY, strength = 1.0) {
      const radius = 0.18;
      const inv2R2 = 1 / (2 * radius * radius);
      for (let idx = 0; idx < VERT_COUNT; idx++) {
        const rx = this.restX[idx] - localX;
        const ry = this.restY[idx] - localY;
        const d2 = rx * rx + ry * ry;
        if (d2 > radius * radius * 5.0) continue;
        const w = Math.exp(-d2 * inv2R2) * this.softness[idx] * state.softnessScale;
        const dist = Math.sqrt(d2) + 1e-4;
        // Crisp localized skin/cartilage indent without jelly ringing
        this.vz[idx] -= 1.65 * w * strength;
        const ring = Math.exp(-Math.pow((dist - radius * 0.65) / (radius * 0.45), 2));
        this.vx[idx] += (rx / dist) * ring * 0.36 * strength * this.softness[idx];
        this.vy[idx] += (ry / dist) * ring * 0.36 * strength * this.softness[idx];
      }
      // Subtle realistic head recoil on neck
      this.rig.vty += localY * 0.18 * strength;
      this.rig.vtx -= localX * 0.16 * strength;
      this.rig.vpitch -= localY * 0.28 * strength;
      this.rig.vyaw -= localX * 0.28 * strength;
    }

    step(dt, contact) {
      const substeps = 3;
      const h = Math.min(dt, 0.033) / substeps;

      // Firm, critically-damped human facial tissue biomechanics
      const bounce = state.bounceScale;
      const softMult = state.softnessScale;
      const pressMult = state.pressureScale;

      const kHomeXY = (165 + 45 * bounce) / (0.35 + 0.65 * softMult);
      const kHomeZ = (210 + 50 * bounce) / (0.40 + 0.60 * softMult);
      const kNeighborXY = 360 / (0.50 + 0.50 * softMult);
      const kNeighborZ = 280 / (0.50 + 0.50 * softMult);
      // Near-critical viscoelastic damping (eliminates gelatinous jello wobble)
      const dampingXY = Math.max(14.0, 26.5 - (bounce - 1.0) * 6.5);
      const dampingZ = Math.max(15.0, 28.5 - (bounce - 1.0) * 6.5);

      // Build contact pads for multi-finger / palm tactile realism
      const pads = [];
      if (contact.active) {
        const cosA = Math.cos(contact.angleRad);
        const sinA = Math.sin(contact.angleRad);
        const toPad = (ox, oy, rad, weight) => ({
          x: contact.localX + ox * cosA - oy * sinA,
          y: contact.localY + ox * sinA + oy * cosA,
          r: rad,
          inv2R2: 1 / (2 * rad * rad),
          w: weight,
        });

        if (state.mode === 'pet') {
          // Broad natural palm + 4 fingertip pads (blended smoothly, capped at 1.0)
          pads.push(toPad(0.0, -0.05, 0.24, 0.68));
          pads.push(toPad(-0.10, 0.10, 0.11, 0.42));
          pads.push(toPad(-0.03, 0.13, 0.11, 0.46));
          pads.push(toPad(0.05, 0.12, 0.11, 0.44));
          pads.push(toPad(0.11, 0.07, 0.10, 0.36));
        } else if (state.mode === 'squish') {
          // Focused cupping palm for controlled cheek kneading
          pads.push(toPad(0.0, 0.0, 0.24, 1.0));
        } else {
          // Boop fingertip
          pads.push(toPad(0.0, 0.0, 0.14, 1.0));
        }
      }

      for (let s = 0; s < substeps; s++) {
        this.fx.fill(0);
        this.fy.fill(0);
        this.fz.fill(0);

        // 1. Structural & Neighbor Elastic Coupling (cohesive collagen-backed skin membrane)
        for (let j = 0; j < VERTS_PER_ROW; j++) {
          const row = j * VERTS_PER_ROW;
          for (let i = 0; i < VERTS_PER_ROW; i++) {
            const idx = row + i;
            const dxi = this.dx[idx];
            const dyi = this.dy[idx];
            const dzi = this.dz[idx];

            // Hyperelastic collagen stiffening: glides smoothly at small strain, resists hard past physiological limit
            const stretch2 = dxi * dxi + dyi * dyi;
            const hyper = 1 + stretch2 * 185.0;
            // Bony zones anchor much tighter to the underlying skull
            const boneAnchor = 1.65 - 0.72 * Math.min(1.0, this.softness[idx]);
            let fxi = -dxi * kHomeXY * boneAnchor * hyper;
            let fyi = -dyi * kHomeXY * boneAnchor * hyper;
            let fzi = -dzi * kHomeZ * boneAnchor * (1 + dzi * dzi * 140.0);

            // 4-neighbor Laplacian coupling
            let lapX = 0, lapY = 0, lapZ = 0;
            let nCount = 0;
            if (i > 0) {
              const n = idx - 1;
              lapX += this.dx[n] - dxi;
              lapY += this.dy[n] - dyi;
              lapZ += this.dz[n] - dzi;
              nCount++;
            }
            if (i < GRID_N) {
              const n = idx + 1;
              lapX += this.dx[n] - dxi;
              lapY += this.dy[n] - dyi;
              lapZ += this.dz[n] - dzi;
              nCount++;
            }
            if (j > 0) {
              const n = idx - VERTS_PER_ROW;
              lapX += this.dx[n] - dxi;
              lapY += this.dy[n] - dyi;
              lapZ += this.dz[n] - dzi;
              nCount++;
            }
            if (j < GRID_N) {
              const n = idx + VERTS_PER_ROW;
              lapX += this.dx[n] - dxi;
              lapY += this.dy[n] - dyi;
              lapZ += this.dz[n] - dzi;
              nCount++;
            }

            const invN = 1 / nCount;
            fxi += lapX * invN * kNeighborXY;
            fyi += lapY * invN * kNeighborXY;
            fzi += lapZ * invN * kNeighborZ;

            this.fx[idx] = fxi;
            this.fy[idx] = fyi;
            this.fz[idx] = fzi;
          }
        }

        // 2. Hand-Skin Interaction Forces
        if (contact.active && pads.length > 0) {
          const pForce = contact.pressure * pressMult;
          const vLocalX = contact.velLocalX;
          const vLocalY = contact.velLocalY;

          for (let idx = 0; idx < VERT_COUNT; idx++) {
            const soft = this.softness[idx] * softMult;
            const px = this.restX[idx] + this.dx[idx];
            const py = this.restY[idx] + this.dy[idx];

            if (state.mode === 'pet') {
              let invUnion = 1.0;
              let bulgeX = 0;
              let bulgeY = 0;

              for (let k = 0; k < pads.length; k++) {
                const pad = pads[k];
                const rx = px - pad.x;
                const ry = py - pad.y;
                const d2 = rx * rx + ry * ry;
                if (d2 > pad.r * pad.r * 4.8) continue;
                const g = Math.exp(-d2 * pad.inv2R2) * pad.w;
                invUnion *= (1.0 - Math.min(0.95, g));

                // Very subtle tissue displacement rim right under firm palm pressure
                const dist = Math.sqrt(d2) + 1e-4;
                const rim = (dist / pad.r) * g * 0.45;
                bulgeX += (rx / dist) * rim;
                bulgeY += (ry / dist) * rim;
              }

              const contactW = 1.0 - invUnion;
              if (contactW > 0.004) {
                // Realistic skin friction dragging soft tissue smoothly in stroke direction
                const dragGain = (9.5 + 11.5 * pForce) * soft;
                this.fx[idx] += vLocalX * contactW * dragGain;
                this.fy[idx] += vLocalY * contactW * dragGain;

                // Subtle rim spread under firm touch (never crater-like)
                const bulgeGain = 0.65 * pForce * soft;
                this.fx[idx] += bulgeX * bulgeGain;
                this.fy[idx] += bulgeY * bulgeGain;

                // Millimeter-scale realistic tissue indentation beneath palm/fingers
                const targetIndent = -0.036 * contactW * pForce * soft;
                this.fz[idx] += (targetIndent - this.dz[idx]) * 48.0;
              }
            } else if (state.mode === 'squish') {
              const pad = pads[0];
              const rx = px - pad.x;
              const ry = py - pad.y;
              const d2 = rx * rx + ry * ry;
              if (d2 < pad.r * pad.r * 5.2) {
                const g = Math.exp(-d2 * pad.inv2R2);
                const dist = Math.sqrt(d2) + 1e-4;

                // Controlled cheek pinch / massage respecting bone underneath
                const pinchStrength = (contact.down ? 8.2 : 1.5) * pForce * soft;
                this.fx[idx] -= (rx / dist) * (dist / pad.r) * g * pinchStrength;
                this.fy[idx] -= (ry / dist) * (dist / pad.r) * g * pinchStrength;

                // Firm skin grab/pull with hand motion
                const grabGain = (contact.down ? 25.0 : 8.0) * pForce * soft;
                this.fx[idx] += vLocalX * g * grabGain;
                this.fy[idx] += vLocalY * g * grabGain;

                // Subtle tissue puff between fingers when pinching
                const zSquish = (contact.down ? 0.032 : -0.016) * g * pForce * soft;
                this.fz[idx] += (zSquish - this.dz[idx]) * 42.0;
              }
            } else if (state.mode === 'boop') {
              const pad = pads[0];
              const rx = px - pad.x;
              const ry = py - pad.y;
              const d2 = rx * rx + ry * ry;
              if (d2 < pad.r * pad.r * 5.2) {
                const g = Math.exp(-d2 * pad.inv2R2);
                const dist = Math.sqrt(d2) + 1e-4;
                const pushGain = 3.2 * pForce * soft;
                this.fx[idx] += (rx / dist) * (dist / pad.r) * g * pushGain + vLocalX * g * 9.5 * soft;
                this.fy[idx] += (ry / dist) * (dist / pad.r) * g * pushGain + vLocalY * g * 9.5 * soft;
                const targetZ = -0.062 * g * pForce * soft;
                this.fz[idx] += (targetZ - this.dz[idx]) * 56.0;
              }
            }
          }

          // 3. Natural Rigid-Skull + Neck Kinematics (No cartoon skull-ballooning!)
          const b = this.bounds;
          const headCxLocal = b.cx * 2 - 1;
          const headCyLocal = 1 - b.cy * 2;
          const relX = contact.localX - headCxLocal;
          const relY = contact.localY - headCyLocal;

          // Pressing the crown dips the head gently on the neck (tiny cushion squash, mostly rigid yield)
          const crownFactor = Math.max(0, Math.min(1, (relY + 0.10) / 0.72));
          const downwardStroke = Math.max(0, -contact.velLocalY);
          const subtleCushion = (crownFactor * pForce * 0.42 + downwardStroke * crownFactor * 0.25);
          this.rig.vsquash += subtleCushion * h * 2.2;

          // Gentle head translation/yield on the neck
          const swayGain = state.mode === 'squish' && contact.down ? 1.15 : 0.72;
          this.rig.vtx += (contact.velLocalX * swayGain - relX * (contact.down ? 0.22 : 0.04)) * pForce * h * 1.1;
          this.rig.vty += (contact.velLocalY * swayGain - crownFactor * (contact.down ? 0.55 : 0.14)) * pForce * h * 1.05;

          // Natural head tilt torque (stroking right on crown tilts head clockwise)
          const torque =
            -contact.velLocalX * relY * 1.15 * pForce -
            relX * pForce * (contact.down ? 0.52 : 0.12);
          this.rig.vrot += torque * h * 2.2;

          // Subtle lifelike 3D head turn (yaw/pitch) yielding slightly under palm pressure
          this.rig.vyaw += (contact.velLocalX * 0.42 - relX * pForce * (contact.down ? 0.32 : 0.08)) * h * 1.8;
          this.rig.vpitch += (contact.velLocalY * 0.36 - relY * pForce * (contact.down ? 0.26 : 0.06)) * h * 1.8;
        }

        // 4. Integrate Per-Vertex Mesh Dynamics
        const dampXYFactor = Math.max(0.65, 1 - dampingXY * h);
        const dampZFactor = Math.max(0.65, 1 - dampingZ * h);

        for (let idx = 0; idx < VERT_COUNT; idx++) {
          this.vx[idx] = (this.vx[idx] + this.fx[idx] * h) * dampXYFactor;
          this.vy[idx] = (this.vy[idx] + this.fy[idx] * h) * dampXYFactor;
          this.vz[idx] = (this.vz[idx] + this.fz[idx] * h) * dampZFactor;

          let ndx = this.dx[idx] + this.vx[idx] * h;
          let ndy = this.dy[idx] + this.vy[idx] * h;
          let ndz = this.dz[idx] + this.vz[idx] * h;

          // Physiological displacement envelope (bone areas stay crisp, soft cheeks give naturally)
          const softFactor = 0.28 + 0.72 * this.softness[idx];
          const maxXY = 0.095 * softFactor * Math.min(1.5, softMult);
          const magXY = Math.hypot(ndx, ndy);
          if (magXY > maxXY) {
            const sClamp = maxXY / magXY;
            ndx *= sClamp;
            ndy *= sClamp;
          }
          const maxZIn = -0.068 * softFactor * Math.min(1.5, softMult);
          const maxZOut = 0.036 * softFactor * Math.min(1.5, softMult);
          ndz = Math.max(maxZIn, Math.min(maxZOut, ndz));

          this.dx[idx] = ndx;
          this.dy[idx] = ndy;
          this.dz[idx] = ndz;
        }

        // 5. Integrate Whole-Head Spring-Damper Rig (realistic head mass + critically damped neck)
        const rigSpring = 44 * (0.75 + 0.25 * bounce);
        const rigDamp = Math.max(9.5, 13.0 - (bounce - 1.0) * 2.4);
        const stepSpring = (valKey, velKey, k, d, clampMin, clampMax) => {
          const acc = -this.rig[valKey] * k - this.rig[velKey] * d;
          this.rig[velKey] += acc * h;
          this.rig[valKey] = Math.max(clampMin, Math.min(clampMax, this.rig[valKey] + this.rig[velKey] * h));
        };

        stepSpring('tx', 'vtx', rigSpring, rigDamp, -0.075, 0.075);
        stepSpring('ty', 'vty', rigSpring, rigDamp, -0.075, 0.060);
        stepSpring('rot', 'vrot', rigSpring * 0.9, rigDamp * 0.98, -0.11, 0.11);
        stepSpring('squash', 'vsquash', rigSpring * 1.6, rigDamp * 1.15, -0.012, 0.024);
        stepSpring('yaw', 'vyaw', rigSpring * 0.85, rigDamp, -0.12, 0.12);
        stepSpring('pitch', 'vpitch', rigSpring * 0.85, rigDamp, -0.11, 0.11);
      }

      this.buildRenderGeometry();
    }

    buildRenderGeometry() {
      const r = this.rig;
      // Subtle organic idle breathing
      const breath = Math.sin(state.time * 1.75) * 0.0022;
      const squash = r.squash - breath;
      const scaleY = 1.0 - squash;
      const scaleX = 1.0 + squash * 0.18; // skull stays rigid, no balloon widening!
      const cosR = Math.cos(r.rot);
      const sinR = Math.sin(r.rot);
      const pivotY = -0.68; // head pivots naturally from the neck base

      for (let idx = 0; idx < VERT_COUNT; idx++) {
        // Local deformed coordinates
        let lx = this.restX[idx] + this.dx[idx];
        let ly = this.restY[idx] + this.dy[idx];
        let lz = this.baseZ[idx] + this.dz[idx];

        // Apply subtle cushion scale around neck pivot
        lx *= scaleX;
        ly = (ly - pivotY) * scaleY + pivotY;

        // Subtle 3D yaw/pitch perspective foreshortening
        const px = lx + lz * r.yaw * 0.52;
        const py = ly + lz * r.pitch * 0.44;
        const pz = lz - lx * r.yaw * 0.22 - ly * r.pitch * 0.20;

        // Apply whole-head rotation & translation
        const rx = px * cosR - py * sinR + r.tx;
        const ry = px * sinR + py * cosR + r.ty;

        const p3 = idx * 3;
        this.positions[p3] = rx;
        this.positions[p3 + 1] = ry;
        this.positions[p3 + 2] = pz;

        // Strain metric for subtle highlight / wireframe heatmap
        this.strains[idx] = Math.min(
          1.0,
          Math.hypot(this.dx[idx], this.dy[idx]) * 11.5 + Math.abs(this.dz[idx]) * 12.0
        );
      }

      // Compute smooth per-vertex normals from deformed neighbors (central differences)
      for (let j = 0; j < VERTS_PER_ROW; j++) {
        const jPrev = Math.max(0, j - 1);
        const jNext = Math.min(GRID_N, j + 1);
        for (let i = 0; i < VERTS_PER_ROW; i++) {
          const iPrev = Math.max(0, i - 1);
          const iNext = Math.min(GRID_N, i + 1);

          const pL = (j * VERTS_PER_ROW + iPrev) * 3;
          const pR = (j * VERTS_PER_ROW + iNext) * 3;
          const pU = (jPrev * VERTS_PER_ROW + i) * 3;
          const pD = (jNext * VERTS_PER_ROW + i) * 3;

          const tx = this.positions[pR] - this.positions[pL];
          const ty = this.positions[pR + 1] - this.positions[pL + 1];
          const tz = (this.positions[pR + 2] - this.positions[pL + 2]) * 1.9;

          // Note: j increases downward (Y decreases), so U -> D points in -Y; invert for +Y tangent
          const bx = this.positions[pU] - this.positions[pD];
          const by = this.positions[pU + 1] - this.positions[pD + 1];
          const bz = (this.positions[pU + 2] - this.positions[pD + 2]) * 1.9;

          // Cross product T x B gives outward +Z normal
          let nx = ty * bz - tz * by;
          let ny = tz * bx - tx * bz;
          let nz = tx * by - ty * bx;
          const len = Math.hypot(nx, ny, nz) || 1;

          const p3 = (j * VERTS_PER_ROW + i) * 3;
          this.normals[p3] = nx / len;
          this.normals[p3 + 1] = ny / len;
          this.normals[p3 + 2] = nz / len;
        }
      }
    }
  }

  // ============================================================
  // WebGL Renderer (Soft-Body Face + Dynamic Shading + Wireframe)
  // ============================================================
  class FaceRenderer {
    constructor(canvas, physics) {
      this.canvas = canvas;
      this.physics = physics;
      this.gl = canvas.getContext('webgl', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
      });

      if (!this.gl) {
        throw new Error('WebGL nie jest dostępny w tej przeglądarce.');
      }

      this.initShaders();
      this.initBuffers();
      this.texture = this.gl.createTexture();
    }

    compileShader(type, source) {
      const gl = this.gl;
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error('Shader error: ' + log);
      }
      return shader;
    }

    createProgram(vsSrc, fsSrc) {
      const gl = this.gl;
      const vs = this.compileShader(gl.VERTEX_SHADER, vsSrc);
      const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSrc);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error('Program link error: ' + gl.getProgramInfoLog(prog));
      }
      return prog;
    }

    initShaders() {
      const faceVS = `
        precision mediump float;
        attribute vec3 aPos;
        attribute vec3 aNormal;
        attribute vec2 aUV;
        attribute float aStrain;

        uniform vec2 uScale;
        uniform vec2 uOffset;

        varying vec2 vUV;
        varying vec3 vNormal;
        varying vec3 vLocalPos;
        varying float vStrain;

        void main() {
          vUV = aUV;
          vNormal = normalize(aNormal);
          vLocalPos = aPos;
          vStrain = aStrain;

          // Subtle perspective depth projection
          float persp = 1.0 / (1.0 - aPos.z * 0.24);
          vec2 screenPos = aPos.xy * persp * uScale + uOffset;
          gl_Position = vec4(screenPos, -aPos.z * 0.2, 1.0);
        }
      `;

      const faceFS = `
        precision mediump float;
        uniform sampler2D uTex;
        uniform vec2 uHandPos;
        uniform float uHandPressure;
        uniform float uBlush;
        uniform vec2 uFaceCenter;
        uniform vec2 uFaceSize;

        varying vec2 vUV;
        varying vec3 vNormal;
        varying vec3 vLocalPos;
        varying float vStrain;

        void main() {
          vec4 texColor = texture2D(uTex, vUV);
          if (texColor.a < 0.015) discard;

          vec3 N = normalize(vNormal);
          // Warm key light from top-left-front + subtle rim light
          vec3 L = normalize(vec3(-0.32, 0.45, 0.84));
          vec3 V = vec3(0.0, 0.0, 1.0);
          vec3 H = normalize(L + V);

          float diff = dot(N, L);
          // Subtle photorealistic normal shading (no plastic dent look)
          float lighting = 0.90 + 0.16 * diff;

          // Gentle skin sheen that tracks micro-deformations naturally
          float spec = pow(max(dot(N, H), 0.0), 24.0) * 0.055;

          // Subtle ambient occlusion in pressed skin folds
          float creaseAO = 1.0 - clamp(-vLocalPos.z * 0.18 + vStrain * 0.045, 0.0, 0.09);

          vec3 color = texColor.rgb * lighting * creaseAO + vec3(1.0, 0.95, 0.9) * spec;

          // Soft realistic contact shadow cast by the hand onto the face contour
          if (uHandPressure > 0.01) {
            float dHand = length(vLocalPos.xy - uHandPos);
            float shadowRadius = mix(0.40, 0.27, clamp(uHandPressure, 0.0, 1.0));
            float shadowMask = exp(-(dHand * dHand) / (2.0 * shadowRadius * shadowRadius));
            float shadowStrength = clamp(uHandPressure, 0.0, 1.1) * 0.13;
            color *= (1.0 - shadowMask * shadowStrength);
          }

          // Warm rosy cheek blush as bliss rises
          if (uBlush > 0.005) {
            vec2 rel = (vUV - uFaceCenter) / max(uFaceSize * 0.5, vec2(0.1));
            float cheekL = exp(-(pow((rel.x + 0.44) / 0.27, 2.0) + pow((rel.y - 0.16) / 0.21, 2.0)));
            float cheekR = exp(-(pow((rel.x - 0.44) / 0.27, 2.0) + pow((rel.y - 0.16) / 0.21, 2.0)));
            float noseTip = exp(-(pow(rel.x / 0.15, 2.0) + pow((rel.y - 0.09) / 0.12, 2.0))) * 0.35;
            float blushMask = clamp(cheekL + cheekR + noseTip, 0.0, 1.0) * uBlush * 0.30;
            color = mix(color, vec3(0.95, 0.44, 0.42), blushMask);
          }

          gl_FragColor = vec4(color, texColor.a);
        }
      `;

      const wireVS = `
        precision mediump float;
        attribute vec3 aPos;
        attribute float aStrain;
        uniform vec2 uScale;
        uniform vec2 uOffset;
        varying float vStrain;
        void main() {
          vStrain = aStrain;
          float persp = 1.0 / (1.0 - aPos.z * 0.24);
          vec2 screenPos = aPos.xy * persp * uScale + uOffset;
          gl_Position = vec4(screenPos, -aPos.z * 0.2 - 0.01, 1.0);
        }
      `;

      const wireFS = `
        precision mediump float;
        varying float vStrain;
        void main() {
          vec3 restCol = vec3(1.0, 0.96, 0.90);
          vec3 hotCol = vec3(0.95, 0.36, 0.22);
          vec3 col = mix(restCol, hotCol, clamp(vStrain * 1.4, 0.0, 1.0));
          float alpha = mix(0.24, 0.85, clamp(vStrain * 1.5, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
        }
      `;

      this.faceProg = this.createProgram(faceVS, faceFS);
      this.wireProg = this.createProgram(wireVS, wireFS);

      const gl = this.gl;
      this.locFace = {
        aPos: gl.getAttribLocation(this.faceProg, 'aPos'),
        aNormal: gl.getAttribLocation(this.faceProg, 'aNormal'),
        aUV: gl.getAttribLocation(this.faceProg, 'aUV'),
        aStrain: gl.getAttribLocation(this.faceProg, 'aStrain'),
        uScale: gl.getUniformLocation(this.faceProg, 'uScale'),
        uOffset: gl.getUniformLocation(this.faceProg, 'uOffset'),
        uTex: gl.getUniformLocation(this.faceProg, 'uTex'),
        uHandPos: gl.getUniformLocation(this.faceProg, 'uHandPos'),
        uHandPressure: gl.getUniformLocation(this.faceProg, 'uHandPressure'),
        uBlush: gl.getUniformLocation(this.faceProg, 'uBlush'),
        uFaceCenter: gl.getUniformLocation(this.faceProg, 'uFaceCenter'),
        uFaceSize: gl.getUniformLocation(this.faceProg, 'uFaceSize'),
      };

      this.locWire = {
        aPos: gl.getAttribLocation(this.wireProg, 'aPos'),
        aStrain: gl.getAttribLocation(this.wireProg, 'aStrain'),
        uScale: gl.getUniformLocation(this.wireProg, 'uScale'),
        uOffset: gl.getUniformLocation(this.wireProg, 'uOffset'),
      };
    }

    initBuffers() {
      const gl = this.gl;

      // Static UVs
      const uvs = new Float32Array(VERT_COUNT * 2);
      for (let i = 0; i < VERT_COUNT; i++) {
        uvs[i * 2] = this.physics.uvX[i];
        uvs[i * 2 + 1] = this.physics.uvY[i];
      }

      // Triangle indices
      const triIndices = new Uint16Array(GRID_N * GRID_N * 6);
      let t = 0;
      for (let j = 0; j < GRID_N; j++) {
        for (let i = 0; i < GRID_N; i++) {
          const a = j * VERTS_PER_ROW + i;
          const b = a + 1;
          const c = a + VERTS_PER_ROW;
          const d = c + 1;
          triIndices[t++] = a;
          triIndices[t++] = c;
          triIndices[t++] = b;
          triIndices[t++] = b;
          triIndices[t++] = c;
          triIndices[t++] = d;
        }
      }
      this.triCount = triIndices.length;

      // Wireframe line indices (every 2nd grid line for a super clean, legible 3D mesh!)
      const wireList = [];
      const step = 2;
      for (let j = 0; j <= GRID_N; j += step) {
        for (let i = 0; i < GRID_N; i++) {
          const a = j * VERTS_PER_ROW + i;
          wireList.push(a, a + 1);
        }
      }
      for (let i = 0; i <= GRID_N; i += step) {
        for (let j = 0; j < GRID_N; j++) {
          const a = j * VERTS_PER_ROW + i;
          wireList.push(a, a + VERTS_PER_ROW);
        }
      }
      const wireIndices = new Uint16Array(wireList);
      this.wireCount = wireIndices.length;

      this.posBuf = gl.createBuffer();
      this.normBuf = gl.createBuffer();
      this.strainBuf = gl.createBuffer();

      this.uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

      this.triIdxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triIdxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triIndices, gl.STATIC_DRAW);

      this.wireIdxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.wireIdxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIndices, gl.STATIC_DRAW);
    }

    uploadTexture(sourceCanvas) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      this.hasTexture = true;
    }

    resize() {
      const w = Math.round(state.viewW * state.dpr);
      const h = Math.round(state.viewH * state.dpr);
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this.gl.viewport(0, 0, w, h);
    }

    render(handLocalX, handLocalY, handPressure) {
      const gl = this.gl;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!this.hasTexture) return;

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      // Upload dynamic vertex attributes
      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.physics.positions, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.physics.normals, gl.DYNAMIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.strainBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.physics.strains, gl.DYNAMIC_DRAW);

      // Compute NDC scale & offset for the centered face quad
      const scaleX = state.faceSize / state.viewW;
      const scaleY = state.faceSize / state.viewH;
      const offsetX = (state.faceCx / state.viewW) * 2 - 1;
      const offsetY = 1 - (state.faceCy / state.viewH) * 2;

      // Pass 1: Textured Deformable Face
      gl.useProgram(this.faceProg);
      gl.uniform2f(this.locFace.uScale, scaleX, scaleY);
      gl.uniform2f(this.locFace.uOffset, offsetX, offsetY);
      gl.uniform2f(this.locFace.uHandPos, handLocalX, handLocalY);
      gl.uniform1f(this.locFace.uHandPressure, handPressure);
      gl.uniform1f(
        this.locFace.uBlush,
        state.blushEnabled ? Math.min(1.0, state.bliss / 85) : 0.0
      );
      gl.uniform2f(this.locFace.uFaceCenter, this.physics.bounds.cx, this.physics.bounds.cy);
      gl.uniform2f(this.locFace.uFaceSize, this.physics.bounds.w, this.physics.bounds.h);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform1i(this.locFace.uTex, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.enableVertexAttribArray(this.locFace.aPos);
      gl.vertexAttribPointer(this.locFace.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuf);
      gl.enableVertexAttribArray(this.locFace.aNormal);
      gl.vertexAttribPointer(this.locFace.aNormal, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
      gl.enableVertexAttribArray(this.locFace.aUV);
      gl.vertexAttribPointer(this.locFace.aUV, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.strainBuf);
      gl.enableVertexAttribArray(this.locFace.aStrain);
      gl.vertexAttribPointer(this.locFace.aStrain, 1, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triIdxBuf);
      gl.drawElements(gl.TRIANGLES, this.triCount, gl.UNSIGNED_SHORT, 0);

      // Pass 2: Live 3D Deformed Geometry Wireframe (optional toggle)
      if (state.wireframe) {
        gl.useProgram(this.wireProg);
        gl.uniform2f(this.locWire.uScale, scaleX, scaleY);
        gl.uniform2f(this.locWire.uOffset, offsetX, offsetY);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
        gl.enableVertexAttribArray(this.locWire.aPos);
        gl.vertexAttribPointer(this.locWire.aPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.strainBuf);
        gl.enableVertexAttribArray(this.locWire.aStrain);
        gl.vertexAttribPointer(this.locWire.aStrain, 1, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.wireIdxBuf);
        gl.drawElements(gl.LINES, this.wireCount, gl.UNSIGNED_SHORT, 0);
      }
    }
  }

  // ============================================================
  // Soft Procedural Web Audio (Gentle Brush / Boop Feedback)
  // ============================================================
  class TactileAudio {
    constructor() {
      this.ctx = null;
      this.noiseGain = null;
      this.filter = null;
      this.initialized = false;
    }

    init() {
      if (this.initialized) return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      // Create soft pink-ish noise buffer for subtle petting brush sound
      const bufferSize = this.ctx.sampleRate * 2;
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const output = buffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        output[i] = (b0 + b1 + b2 + white * 0.018) * 0.65;
      }

      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      this.filter = this.ctx.createBiquadFilter();
      this.filter.type = 'bandpass';
      this.filter.frequency.value = 520;
      this.filter.Q.value = 1.1;

      this.noiseGain = this.ctx.createGain();
      this.noiseGain.gain.value = 0;

      source.connect(this.filter);
      this.filter.connect(this.noiseGain);
      this.noiseGain.connect(this.ctx.destination);
      source.start();

      this.initialized = true;
    }

    updateStroke(speed, pressure, active) {
      if (!state.soundEnabled || !this.initialized || !this.ctx) return;
      if (this.ctx.state === 'suspended') this.ctx.resume();

      const now = this.ctx.currentTime;
      const targetGain = active
        ? Math.min(0.11, (speed / 1200) * 0.095 * (0.45 + pressure * 0.65))
        : 0;
      const targetFreq = 340 + Math.min(720, speed * 0.52);

      this.noiseGain.gain.setTargetAtTime(targetGain, now, 0.045);
      this.filter.frequency.setTargetAtTime(targetFreq, now, 0.05);
    }

    playBoop() {
      if (!state.soundEnabled || !this.initialized || !this.ctx) return;
      if (this.ctx.state === 'suspended') this.ctx.resume();

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.065);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.16);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.19);
    }

    silence() {
      if (this.noiseGain && this.ctx) {
        this.noiseGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      }
    }
  }

  // ============================================================
  // 2D Overlay FX (Dynamic Floor Shadow + Comfort Sparkles/Hearts)
  // ============================================================
  const particles = [];

  function spawnComfortParticle(x, y, kind = 'sparkle') {
    if (particles.length > 36) return;
    particles.push({
      x: x + (Math.random() - 0.5) * 44,
      y: y + (Math.random() - 0.5) * 28,
      vx: (Math.random() - 0.5) * 28,
      vy: -32 - Math.random() * 44,
      life: 0,
      maxLife: 0.95 + Math.random() * 0.55,
      size: kind === 'heart' ? 9 + Math.random() * 6 : 4 + Math.random() * 4,
      kind,
      rot: (Math.random() - 0.5) * 0.5,
    });
  }

  function renderFxLayer(dt, physics) {
    const w = Math.round(state.viewW * state.dpr);
    const h = Math.round(state.viewH * state.dpr);
    if (fxCanvas.width !== w || fxCanvas.height !== h) {
      fxCanvas.width = w;
      fxCanvas.height = h;
    }

    fxCtx.save();
    fxCtx.scale(state.dpr, state.dpr);
    fxCtx.clearRect(0, 0, state.viewW, state.viewH);

    // 1. Update dynamic ground shadow behind the floating head
    const rig = physics.rig;
    const shadowX = state.faceCx + rig.tx * state.faceSize * 0.45;
    const shadowY = state.faceCy + state.faceSize * 0.44 - rig.ty * state.faceSize * 0.16;
    const shadowScaleX = (state.faceSize / 500) * (1.0 + rig.squash * 1.15);
    const shadowScaleY = (state.faceSize / 500) * Math.max(0.55, 1.0 - rig.squash * 0.65);
    headGroundShadow.style.transform = `translate3d(${(shadowX - 150).toFixed(1)}px, ${(shadowY - 27).toFixed(1)}px, 0) scale(${shadowScaleX.toFixed(3)}, ${shadowScaleY.toFixed(3)})`;
    headGroundShadow.style.left = '0px';
    headGroundShadow.style.top = '0px';
    headGroundShadow.style.opacity = Math.min(1, 0.78 + rig.squash * 1.4).toFixed(2);

    // 2. Subtle warm comfort particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy -= 8 * dt;

      const t = p.life / p.maxLife;
      const alpha = Math.sin(t * Math.PI) * 0.85;
      const scale = 0.65 + Math.sin(t * Math.PI) * 0.45;

      fxCtx.save();
      fxCtx.translate(p.x, p.y);
      fxCtx.rotate(p.rot);
      fxCtx.scale(scale, scale);
      fxCtx.globalAlpha = alpha;

      if (p.kind === 'heart') {
        const s = p.size * 0.5;
        fxCtx.fillStyle = '#e66767';
        fxCtx.beginPath();
        fxCtx.moveTo(0, s * 0.6);
        fxCtx.bezierCurveTo(-s * 1.4, -s * 0.5, -s * 0.8, -s * 1.6, 0, -s * 0.6);
        fxCtx.bezierCurveTo(s * 0.8, -s * 1.6, s * 1.4, -s * 0.5, 0, s * 0.6);
        fxCtx.fill();
      } else {
        const s = p.size;
        fxCtx.fillStyle = '#f2a266';
        fxCtx.beginPath();
        fxCtx.moveTo(0, -s);
        fxCtx.quadraticCurveTo(s * 0.2, -s * 0.2, s, 0);
        fxCtx.quadraticCurveTo(s * 0.2, s * 0.2, 0, s);
        fxCtx.quadraticCurveTo(-s * 0.2, s * 0.2, -s, 0);
        fxCtx.quadraticCurveTo(-s * 0.2, -s * 0.2, 0, -s);
        fxCtx.fill();
      }
      fxCtx.restore();
    }

    fxCtx.restore();
  }

  // ============================================================
  // Mood / Comfort HUD Updater
  // ============================================================
  const MOODS = [
    { min: 0, emoji: '🙂', label: 'Spokojny' },
    { min: 18, emoji: '😌', label: 'Przyjemnie' },
    { min: 42, emoji: '😊', label: 'Rozluźniony' },
    { min: 68, emoji: '🥰', label: 'Błogość' },
    { min: 88, emoji: '✨', label: 'Wniebowzięty' },
  ];

  let lastMoodIndex = -1;
  function updateMoodUI() {
    const b = Math.max(0, Math.min(100, state.bliss));
    moodFillEl.style.width = `${b.toFixed(1)}%`;

    let idx = 0;
    for (let i = MOODS.length - 1; i >= 0; i--) {
      if (b >= MOODS[i].min) {
        idx = i;
        break;
      }
    }
    if (idx !== lastMoodIndex) {
      lastMoodIndex = idx;
      moodEmojiEl.textContent = MOODS[idx].emoji;
      moodLabelEl.textContent = MOODS[idx].label;
      moodEmojiEl.style.transform = 'scale(1.26)';
      setTimeout(() => {
        moodEmojiEl.style.transform = 'scale(1)';
      }, 180);
    }

    const n = state.petCount;
    const suffix = n === 1 ? 'głask' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'głaski' : 'głasków');
    petCountEl.textContent = `${n} ${suffix}`;

    // Subtle warm glow intensification as bliss grows
    studioGlow.style.opacity = (0.78 + (b / 100) * 0.28).toFixed(2);
  }

  // ============================================================
  // Coordinate Helpers & Hand Articulation
  // ============================================================
  function screenToFaceUV(clientX, clientY) {
    const half = state.faceSize * 0.5;
    const u = (clientX - (state.faceCx - half)) / state.faceSize;
    const v = (clientY - (state.faceCy - half)) / state.faceSize;
    return { u, v };
  }

  function uvToLocal(u, v) {
    return {
      x: u * 2 - 1,
      y: 1 - v * 2,
    };
  }

  function updateHandVisuals(dt, physics) {
    const p = state.pointer;

    // Hide custom hand over HUD controls or when pointer leaves window
    const shouldShow = p.inside && !p.overUI;
    handCursor.classList.toggle('is-hidden', !shouldShow);
    stageEl.style.cursor = p.overUI ? 'default' : 'none';

    if (!shouldShow) return;

    // Silky low-latency spring follow
    const follow = 1 - Math.exp(-32 * dt);
    p.smoothX += (p.x - p.smoothX) * follow;
    p.smoothY += (p.y - p.smoothY) * follow;

    // Compute natural hand angle based on position around the face + motion sway
    const dxCenter = (p.smoothX - state.faceCx) / (state.faceSize * 0.5);
    const dyCenter = (p.smoothY - state.faceCy) / (state.faceSize * 0.5);

    let targetAngleDeg = 0;
    if (state.mode === 'pet') {
      // Cupping angle adapts organically to left cheek, right cheek, or top-of-head pats
      const posTilt = dxCenter * 24;
      const topArch = dyCenter < -0.3 ? -12 * Math.sign(dxCenter || 1) : 0;
      const velSway = Math.max(-22, Math.min(22, p.vx * 0.018));
      targetAngleDeg = posTilt + topArch * 0.35 + velSway;
    } else if (state.mode === 'squish') {
      targetAngleDeg = dxCenter * 18 + Math.max(-18, Math.min(18, p.vx * 0.016)) - 10;
    } else {
      targetAngleDeg = dxCenter * 14 + Math.max(-15, Math.min(15, p.vx * 0.012)) - 8;
    }

    const angleLerp = 1 - Math.exp(-16 * dt);
    p.angle += (targetAngleDeg - p.angle) * angleLerp;

    // Hotspot offset so the palm center (or fingertip in boop mode) aligns right at cursor
    const handW = handCursor.offsetWidth || 148;
    const handH = handCursor.offsetHeight || 164;
    const hotspotX = handW * 0.5;
    const hotspotY = state.mode === 'boop' ? handH * 0.17 : handH * 0.44;

    const x = p.smoothX - hotspotX;
    const y = p.smoothY - hotspotY;
    handCursor.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;

    // Perspective depth scale: hand gets slightly closer (smaller) as it presses into the face
    const depthScale = p.down && p.touchingFace
      ? 0.88
      : p.touchingFace
        ? 0.96
        : 1.04;

    const pressDipY = p.down && p.touchingFace ? 5 : (p.touchingFace ? 2 : 0);
    handPivot.style.transform = `translate3d(0, ${pressDipY}px, 0) rotate(${p.angle.toFixed(2)}deg) scale(${depthScale.toFixed(3)})`;

    handCursor.dataset.mode = state.mode;
    handCursor.classList.toggle('is-touching', p.touchingFace);
    handCursor.classList.toggle('is-pressing', p.down && p.touchingFace);
  }

  // ============================================================
  // Main Initialization & Loop
  // ============================================================
  const physics = new FacePhysics();
  const renderer = new FaceRenderer(faceCanvas, physics);
  const audio = new TactileAudio();

  function updateLayout() {
    state.viewW = window.innerWidth;
    state.viewH = window.innerHeight;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.faceCx = state.viewW * 0.5;
    state.faceCy = state.viewH * 0.485;
    state.faceSize = Math.min(state.viewW * 0.82, state.viewH * 0.72, 540);
    renderer.resize();
  }

  function loadFaceFromSource(src) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const processed = preprocessFaceImage(img);
      physics.setMaskAndBounds(processed.mask, processed.bounds);
      renderer.uploadTexture(processed.canvas);
    };
    img.onerror = () => {
      // Fallback to relative asset path if needed
      if (src !== 'assets/face.png') {
        loadFaceFromSource('assets/face.png');
      }
    };
    img.src = src;
  }

  // ============================================================
  // Event Listeners (Pointer, Mode Dock, Physics Sliders, Hotkeys)
  // ============================================================
  function isUIElement(target) {
    if (!target || !target.closest) return false;
    return Boolean(target.closest('.hud-top, .dock, .settings-panel'));
  }

  function handlePointerMove(e) {
    const p = state.pointer;
    p.inside = true;
    p.overUI = isUIElement(e.target);
    p.x = e.clientX;
    p.y = e.clientY;
  }

  function handlePointerDown(e) {
    if (isUIElement(e.target)) return;
    const p = state.pointer;
    p.inside = true;
    p.overUI = false;
    p.down = true;
    p.x = e.clientX;
    p.y = e.clientY;

    if (state.soundEnabled) audio.init();

    // Check if clicking on face for boop impulse
    const { u, v } = screenToFaceUV(e.clientX, e.clientY);
    const alpha = physics.sampleAlphaAtUV(u, v);
    if (alpha > 0.12 && state.mode === 'boop') {
      const local = uvToLocal(u, v);
      physics.triggerBoopImpulse(local.x, local.y, state.pressureScale);
      audio.playBoop();
      state.bliss = Math.min(100, state.bliss + 3.5);
      state.petCount++;
      spawnComfortParticle(e.clientX, e.clientY, 'sparkle');
      updateMoodUI();
    }
  }

  function handlePointerUp() {
    state.pointer.down = false;
  }

  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  window.addEventListener('pointerdown', handlePointerDown);
  window.addEventListener('pointerup', handlePointerUp);
  window.addEventListener('pointercancel', handlePointerUp);
  document.addEventListener('mouseleave', () => {
    state.pointer.inside = false;
    state.pointer.down = false;
  });
  window.addEventListener('resize', updateLayout);

  // Mode Switcher
  function setMode(mode) {
    state.mode = mode;
    modeButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === mode);
    });
    handCursor.dataset.mode = mode;
  }

  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  // Wireframe Toggle
  btnWireframe.addEventListener('click', () => {
    state.wireframe = !state.wireframe;
    btnWireframe.classList.toggle('is-active', state.wireframe);
  });

  // Sound Toggle
  btnSound.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    btnSound.classList.toggle('is-active', state.soundEnabled);
    soundIconEl.textContent = state.soundEnabled ? '🔊' : '🔇';
    if (state.soundEnabled) {
      audio.init();
    } else {
      audio.silence();
    }
  });

  // Settings Popover
  btnSettings.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = settingsPanel.hasAttribute('hidden');
    if (isHidden) {
      settingsPanel.removeAttribute('hidden');
      btnSettings.classList.add('is-active');
    } else {
      settingsPanel.setAttribute('hidden', '');
      btnSettings.classList.remove('is-active');
    }
  });

  document.addEventListener('click', (e) => {
    if (!settingsPanel.hasAttribute('hidden') && !e.target.closest('#settingsPanel, #btnSettings')) {
      settingsPanel.setAttribute('hidden', '');
      btnSettings.classList.remove('is-active');
    }
  });

  // Sliders & Checkboxes
  optSoftness.addEventListener('input', () => {
    state.softnessScale = Number(optSoftness.value) / 100;
    valSoftness.textContent = `${optSoftness.value}%`;
  });
  optPressure.addEventListener('input', () => {
    state.pressureScale = Number(optPressure.value) / 100;
    valPressure.textContent = `${optPressure.value}%`;
  });
  optBounce.addEventListener('input', () => {
    state.bounceScale = Number(optBounce.value) / 100;
    valBounce.textContent = `${optBounce.value}%`;
  });
  optHoverPet.addEventListener('change', () => {
    state.hoverPet = optHoverPet.checked;
  });
  optBlush.addEventListener('change', () => {
    state.blushEnabled = optBlush.checked;
  });

  // Custom Photo Upload
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        loadFaceFromSource(reader.result);
      }
    };
    reader.readAsDataURL(file);
  });

  // Reset Geometry
  btnReset.addEventListener('click', () => {
    physics.reset();
    state.bliss = 0;
    state.petCount = 0;
    state.petDistanceAccum = 0;
    updateMoodUI();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.key === '1') setMode('pet');
    else if (e.key === '2') setMode('squish');
    else if (e.key === '3') setMode('boop');
    else if (e.key.toLowerCase() === 'm') btnWireframe.click();
    else if (e.key.toLowerCase() === 's') btnSound.click();
    else if (e.key.toLowerCase() === 'r') btnReset.click();
  });

  // ============================================================
  // Animation Loop
  // ============================================================
  let lastTs = performance.now();

  function tick(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    state.time += dt;

    const p = state.pointer;

    // Velocity estimation (screen px/s)
    const rawVx = (p.x - p.prevX) / dt;
    const rawVy = (p.y - p.prevY) / dt;
    const velSmooth = 1 - Math.exp(-20 * dt);
    p.vx += (rawVx - p.vx) * velSmooth;
    p.vy += (rawVy - p.vy) * velSmooth;
    p.prevX = p.x;
    p.prevY = p.y;
    p.speed = Math.hypot(p.vx, p.vy);

    // Map cursor to face space
    const { u, v } = screenToFaceUV(p.x, p.y);
    p.uvX = u;
    p.uvY = v;
    const local = uvToLocal(u, v);

    // Sample face mask in a small palm neighborhood so stroking the edges/ears feels natural
    const aCenter = physics.sampleAlphaAtUV(u, v);
    const aNear = Math.max(
      aCenter,
      physics.sampleAlphaAtUV(u - 0.05, v) * 0.85,
      physics.sampleAlphaAtUV(u + 0.05, v) * 0.85,
      physics.sampleAlphaAtUV(u, v - 0.05) * 0.85,
      physics.sampleAlphaAtUV(u, v + 0.05) * 0.85
    );

    const isTouching = p.inside && !p.overUI && aNear > 0.14;
    p.touchingFace = isTouching;

    // Determine contact pressure (light natural hover stroke, firmer palm press on LPM)
    let targetPressure = 0;
    if (isTouching) {
      if (p.down) {
        targetPressure = 0.95;
      } else if (state.hoverPet && state.mode !== 'boop') {
        const moveBoost = Math.min(0.28, p.speed / 1200);
        targetPressure = 0.22 + moveBoost;
      } else if (state.hoverPet && state.mode === 'boop') {
        targetPressure = 0.14;
      }
    }

    const pSmooth = 1 - Math.exp(-16 * dt);
    p.pressure += (targetPressure - p.pressure) * pSmooth;

    // Convert pointer velocity to normalized face-local units/s
    const invHalf = 2 / Math.max(1, state.faceSize);
    const velLocalX = Math.max(-3.6, Math.min(3.6, p.vx * invHalf));
    const velLocalY = Math.max(-3.6, Math.min(3.6, -p.vy * invHalf)); // Y-up in local space

    const contact = {
      active: p.pressure > 0.02,
      down: p.down,
      localX: local.x,
      localY: local.y,
      velLocalX,
      velLocalY,
      pressure: p.pressure,
      angleRad: (-p.angle * Math.PI) / 180,
    };

    // Advance soft-body geometry physics
    physics.step(dt, contact);

    // Track stroking comfort / bliss & spawn occasional joyful sparkles
    if (isTouching && p.speed > 45 && (p.down || state.hoverPet)) {
      const strokeDist = Math.min(1800, p.speed) * dt;
      state.petDistanceAccum += strokeDist;
      state.bliss = Math.min(100, state.bliss + strokeDist * (p.down ? 0.015 : 0.010));

      if (state.petDistanceAccum >= 180) {
        state.petDistanceAccum -= 180;
        state.petCount++;
      }

      if (state.bliss > 22 && state.time - state.lastSparkleTime > (state.bliss > 70 ? 0.28 : 0.6)) {
        state.lastSparkleTime = state.time;
        spawnComfortParticle(p.x, p.y, state.bliss > 62 && Math.random() > 0.45 ? 'heart' : 'sparkle');
      }
      updateMoodUI();
    } else if (state.bliss > 0) {
      // Very slow natural relaxation decay when idle
      state.bliss = Math.max(0, state.bliss - dt * 1.15);
      updateMoodUI();
    }

    // Update tactile sound
    audio.updateStroke(p.speed, p.pressure, isTouching && (p.down || state.hoverPet));

    // Render WebGL soft-body face, 2D FX & articulated hand
    renderer.render(local.x, local.y, isTouching ? p.pressure : 0);
    renderFxLayer(dt, physics);
    updateHandVisuals(dt, physics);

    requestAnimationFrame(tick);
  }

  // Boot
  updateLayout();
  updateMoodUI();
  loadFaceFromSource(window.DEFAULT_FACE_DATA_URL || 'assets/face.png');
  requestAnimationFrame(tick);
})();
