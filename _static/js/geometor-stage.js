/**
 * GEOMETOR Stage & Native Animator (geometor-stage.js)
 * Single Source of Truth — owned by geometor/explorer
 *
 * Zero-dependency, multi-instance geometric SVG rendering, pan/zoom,
 * Liang-Barsky infinite-line clipping, 8-slot anti-crowding label layout,
 * proof/equality/coincidence highlighting, and native WAAPI/CSS step animation.
 *
 * Dual-Mode Architecture:
 *   1. Model Mode: `stage.loadModel(modelDict)` renders `geometor.explorer.serialize.to_browser_dict`
 *      JSON in Y-up Cartesian math space (explicit -y) with canonical Explorer 5-layer paint order:
 *      graphics -> highlights -> elements -> points -> labels.
 *   2. Adopt Mode: `stage.adoptSvg(svgEl)` enhances any existing inline `.geometor-svg` or
 *      `.euclid-graphic` SVG (math-space OR calibrated archival/print pixel-space).
 */
(function (globalScope) {
  'use strict';

  if (globalScope.GeometorStage) {
    return;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  let stageCounter = 0;

  /* -----------------------------------------------------------------------
     Shared Geometry & Parsing Utilities
     ----------------------------------------------------------------------- */
  function fmtNum(v) {
    if (!Number.isFinite(v)) return '0';
    if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
    return Number(v.toFixed(4)).toString();
  }

  function parseViewBoxStr(raw) {
    if (!raw) return null;
    const parts = String(raw)
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
      return parts;
    }
    return null;
  }

  /**
   * Analytical Liang-Barsky clipping of infinite line P(t) = (x0, y0) + t*(ux, uy)
   * against rectangle [xmin, xmax] x [ymin, ymax].
   */
  function clipInfiniteLineToBox(x0, y0, ux, uy, xmin, ymin, xmax, ymax) {
    let tMin = -Infinity;
    let tMax = Infinity;
    const eps = 1e-12;

    if (Math.abs(ux) < eps) {
      if (x0 < xmin || x0 > xmax) return null;
    } else {
      let t1 = (xmin - x0) / ux;
      let t2 = (xmax - x0) / ux;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
    }

    if (Math.abs(uy) < eps) {
      if (y0 < ymin || y0 > ymax) return null;
    } else {
      let t1 = (ymin - y0) / uy;
      let t2 = (ymax - y0) / uy;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
    }

    if (tMin > tMax || !Number.isFinite(tMin) || !Number.isFinite(tMax)) {
      return null;
    }
    return [x0 + tMin * ux, y0 + tMin * uy, x0 + tMax * ux, y0 + tMax * uy];
  }

  /**
   * Convert a closed wedge path "M vx vy L x1 y1 A rx ry rot laf sf x2 y2 Z"
   * into an open 3-vertex midpoint arc path for equality tick marks.
   */
  function wedgeToMidArcPath(d) {
    const m = (d || '')
      .trim()
      .match(
        /^M\s*([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)\s*L\s*([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)\s*A\s*([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([01])\s*[,\s]\s*([01])\s+([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)\s*[Zz]$/
      );
    if (!m) return null;
    const vx = parseFloat(m[1]);
    const vy = parseFloat(m[2]);
    const x1 = parseFloat(m[3]);
    const y1 = parseFloat(m[4]);
    const rx = parseFloat(m[5]);
    const sf = parseInt(m[9], 10);
    const x2 = parseFloat(m[10]);
    const y2 = parseFloat(m[11]);

    const theta1 = Math.atan2(y1 - vy, x1 - vx);
    const theta2 = Math.atan2(y2 - vy, x2 - vx);
    const twoPi = 2 * Math.PI;
    const dtheta =
      sf === 1
        ? (((theta2 - theta1) % twoPi) + twoPi) % twoPi
        : -((((theta1 - theta2) % twoPi) + twoPi) % twoPi);
    const thetaMid = theta1 + dtheta / 2;
    const r = rx > 0 ? rx : (Math.hypot(x1 - vx, y1 - vy) + Math.hypot(x2 - vx, y2 - vy)) / 2;
    const mx = vx + r * Math.cos(thetaMid);
    const my = vy + r * Math.sin(thetaMid);
    const rStr = fmtNum(r);
    return `M ${fmtNum(x1)} ${fmtNum(y1)} A ${rStr} ${rStr} 0 0 ${sf} ${fmtNum(mx)} ${fmtNum(my)} A ${rStr} ${rStr} 0 0 ${sf} ${fmtNum(x2)} ${fmtNum(y2)}`;
  }

  /**
   * Populate `<text>` with clean subscript `<tspan>` when ID contains `_` (e.g. `A_1` -> A₁).
   */
  function populateLabelText(textEl, rawId) {
    while (textEl.firstChild) textEl.removeChild(textEl.firstChild);
    const str = String(rawId || '');
    const doc = textEl.ownerDocument;
    const idx = str.indexOf('_');
    if (idx > 0 && idx < str.length - 1) {
      const base = doc.createTextNode(str.slice(0, idx));
      const sub = doc.createElementNS(SVG_NS, 'tspan');
      sub.setAttribute('dy', '0.28em');
      sub.setAttribute('font-size', '0.72em');
      sub.textContent = str.slice(idx + 1).replace(/^\{|\}$/g, '');
      textEl.appendChild(base);
      textEl.appendChild(sub);
    } else {
      textEl.textContent = str;
    }
  }

  /**
   * Parse any GEOMETOR reference token (optionally prefixed with `<folio>.<gid>:`)
   * into normalized canonical lookup keys + constituent point keys.
   */
  function parseGeometorRef(rawStr, defaultGraphicId) {
    let str = String(rawStr || '').trim();
    if (!str) return null;

    let graphicId = String(defaultGraphicId || 'g1').trim() || 'g1';
    const colonIdx = str.indexOf(':');
    if (colonIdx !== -1) {
      const prefix = str.slice(0, colonIdx).trim();
      str = str.slice(colonIdx + 1).trim();
      if (prefix) graphicId = prefix;
    }
    if (!str) return null;

    const extractPts = (inner) => {
      const tokens = inner
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean);
      if (tokens.length === 1 && /^[A-Z]{2,}$/.test(tokens[0])) {
        return tokens[0].split('');
      }
      return tokens;
    };

    const makeScoped = (expr) => `${graphicId}:${expr}`;
    const keys = new Set();
    let points = [];
    let type = 'unknown';

    const fullWedgeMatch = str.match(/^\(([^)]+)\)\s*<([^>]+)>$/);
    const shortWedgeMatch = !fullWedgeMatch && str.match(/^<([^)]+)\)$/);
    const lineMatch = str.match(/^\[([^\]]+)\]$/);
    const segMatch = str.match(/^\/([^/]+)\/$/) || str.match(/^\}([^{]+)\{$/);
    const circleMatch = !fullWedgeMatch && str.match(/^\(([^)]+)\)$/);
    const polyMatch = !fullWedgeMatch && !shortWedgeMatch && str.match(/^<([^>]+)>$/);
    const braceMatch = str.match(/^\{\s*([\d,\s]+)\s*\}$/);

    if (fullWedgeMatch) {
      type = 'wedge';
      const cPts = extractPts(fullWedgeMatch[1]);
      const aPts = extractPts(fullWedgeMatch[2]);
      points = Array.from(new Set([...cPts, ...aPts]));
      const cPart = `( ${cPts.join(' ')} )`;
      keys.add(makeScoped(`${cPart}< ${aPts.join(' ')} >`));
      keys.add(makeScoped(`< ${aPts.join(' ')} )`));
      if (aPts.length === 3) {
        const revA = [aPts[2], aPts[1], aPts[0]];
        keys.add(makeScoped(`${cPart}< ${revA.join(' ')} >`));
        keys.add(makeScoped(`< ${revA.join(' ')} )`));
      }
    } else if (shortWedgeMatch) {
      type = 'wedge';
      points = extractPts(shortWedgeMatch[1]);
      keys.add(makeScoped(`< ${points.join(' ')} )`));
      if (points.length === 3) {
        keys.add(makeScoped(`< ${[points[2], points[1], points[0]].join(' ')} )`));
      } else if (points.length === 2) {
        keys.add(makeScoped(`< ${[points[1], points[0]].join(' ')} )`));
      }
    } else if (lineMatch) {
      type = 'line';
      points = extractPts(lineMatch[1]);
      keys.add(makeScoped(`[ ${points.join(' ')} ]`));
      keys.add(makeScoped(`[ ${[...points].reverse().join(' ')} ]`));
    } else if (segMatch) {
      points = extractPts(segMatch[1]);
      type = points.length >= 3 ? 'section' : 'segment';
      keys.add(makeScoped(`/ ${points.join(' ')} /`));
      keys.add(makeScoped(`/ ${[...points].reverse().join(' ')} /`));
    } else if (circleMatch) {
      type = 'circle';
      points = extractPts(circleMatch[1]);
      if (points.length === 2) {
        keys.add(makeScoped(`( ${points.join(' ')} )`));
      } else if (points.length === 3) {
        const [a, b, c] = points;
        [
          [a, b, c],
          [a, c, b],
          [b, a, c],
          [b, c, a],
          [c, a, b],
          [c, b, a],
        ].forEach((p) => keys.add(makeScoped(`( ${p.join(' ')} )`)));
      } else {
        keys.add(makeScoped(`( ${points.join(' ')} )`));
        keys.add(makeScoped(`( ${[...points].reverse().join(' ')} )`));
      }
    } else if (polyMatch) {
      type = 'polygon';
      points = extractPts(polyMatch[1]);
      if (points.length === 3) {
        const [a, b, c] = points;
        [
          [a, b, c],
          [a, c, b],
          [b, a, c],
          [b, c, a],
          [c, a, b],
          [c, b, a],
        ].forEach((p) => keys.add(makeScoped(`< ${p.join(' ')} >`)));
      } else if (points.length > 3) {
        const n = points.length;
        for (let i = 0; i < n; i++) {
          const rot = [...points.slice(i), ...points.slice(0, i)];
          keys.add(makeScoped(`< ${rot.join(' ')} >`));
          keys.add(makeScoped(`< ${[...rot].reverse().join(' ')} >`));
        }
      } else {
        keys.add(makeScoped(`< ${points.join(' ')} >`));
        keys.add(makeScoped(`< ${[...points].reverse().join(' ')} >`));
      }
    } else if (braceMatch) {
      type = 'central_line';
      const nums = Array.from(
        new Set(
          braceMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      ).sort((a, b) => Number(a) - Number(b));
      points = nums.map((n) => `X_${n}`);
      keys.add(makeScoped(`{ ${nums.join(', ')} }`));
      if (nums.length >= 2) {
        keys.add(makeScoped(`cl:${nums.join(',')}`));
      }
    } else {
      // Point (supporting A, M1, A_1, X_1, X(1), P')
      const xMatch = str.match(/^X(?:_|\()(\d+)\)?$/);
      if (xMatch) {
        type = 'point';
        const canon = `X_${xMatch[1]}`;
        points = [canon];
        keys.add(makeScoped(canon));
        keys.add(makeScoped(`X(${xMatch[1]})`));
      } else if (/^[A-Za-z][A-Za-z0-9_']*$/.test(str) && (str.length === 1 || /[_0-9']/.test(str))) {
        type = 'point';
        points = [str];
        keys.add(makeScoped(str));
      } else {
        const clean = str.replace(/[^A-Za-z0-9_']/g, '').trim();
        if (!clean) return null;
        if (clean.length === 1 || /^[A-Za-z]\d+$/.test(clean) || clean.includes('_')) {
          type = 'point';
          points = [clean];
          keys.add(makeScoped(clean));
        } else if (clean.length === 2) {
          type = 'legacy2';
          points = [clean[0], clean[1]];
          keys.add(makeScoped(clean));
          keys.add(makeScoped(clean[1] + clean[0]));
          keys.add(makeScoped(`/ ${clean[0]} ${clean[1]} /`));
          keys.add(makeScoped(`/ ${clean[1]} ${clean[0]} /`));
        } else if (clean.length === 3) {
          type = 'legacy3';
          points = clean.split('');
          const [a, b, c] = points;
          [a + b + c, a + c + b, b + a + c, b + c + a, c + a + b, c + b + a].forEach((p) =>
            keys.add(makeScoped(p))
          );
        } else {
          type = 'legacyN';
          points = clean.split('');
          keys.add(makeScoped(clean));
        }
      }
    }

    return {
      graphicId,
      type,
      points,
      keys: Array.from(keys),
      pointKeys: points.map((pt) => makeScoped(pt)),
    };
  }

  function evaluatePolynomial(coeffs, x) {
    let result = 0;
    const numericCoeffs = coeffs.map((c) => {
      if (typeof c === 'number') return c;
      const s = String(c).trim();
      const sqrtM = s.match(/^([+-]?\d*\.?\d*)?\*?sqrt\((\d+(?:\.\d+)?)\)$/);
      if (sqrtM) {
        const mult = sqrtM[1] === '-' ? -1 : sqrtM[1] && sqrtM[1] !== '+' ? parseFloat(sqrtM[1]) : 1;
        return mult * Math.sqrt(parseFloat(sqrtM[2]));
      }
      const fracM = s.match(/^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/);
      if (fracM) {
        return parseFloat(fracM[1]) / parseFloat(fracM[2]);
      }
      return parseFloat(s);
    });
    for (let i = 0; i < numericCoeffs.length; i++) {
      const coef = Number.isFinite(numericCoeffs[i]) ? numericCoeffs[i] : 0;
      result += coef * Math.pow(x, numericCoeffs.length - 1 - i);
    }
    return result;
  }

  function flattenAncestors(ancestors) {
    if (!ancestors || typeof ancestors !== 'object') return [];
    const out = [];
    const seen = new Set();
    function walk(obj) {
      if (!obj || typeof obj !== 'object') return;
      Object.keys(obj).forEach((id) => {
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
        if (obj[id]) walk(obj[id]);
      });
    }
    walk(ancestors);
    return out;
  }

  /* -----------------------------------------------------------------------
     Zero-Dependency Native Animator (JS + CSS / Web Animations API)
     ----------------------------------------------------------------------- */
  class GeometorAnimator {
    constructor(stage, options = {}) {
      this.stage = stage;
      this.mode = options.mode || 'instant'; // 'instant' | 'draw'
      this.stepDurationMs = options.stepDurationMs || 500;
      this.steps = []; // Array<{ id?, elements: SVGElement[], labels: SVGElement[], onEnter? }>
      this.currentStep = 0; // 0 .. steps.length (steps.length === complete/all)
      this.isPlaying = false;
      this.timer = null;
      this.listeners = new Set();
    }

    onUpdate(cb) {
      if (typeof cb === 'function') this.listeners.add(cb);
      return () => this.listeners.delete(cb);
    }

    emitUpdate() {
      const payload = {
        step: this.currentStep,
        total: this.steps.length,
        progress: this.getProgress(),
        isPlaying: this.isPlaying,
      };
      this.listeners.forEach((cb) => {
        try {
          cb(payload);
        } catch (_) {}
      });
    }

    setSteps(steps, options = {}) {
      this.pause();
      this.steps = Array.isArray(steps) ? steps : [];
      const initialStep =
        options.initialStep !== undefined ? options.initialStep : this.steps.length;
      this.setStep(initialStep, { animate: false, silentHighlight: options.silentHighlight !== false });
    }

    getTotalSteps() {
      return this.steps.length;
    }

    getCurrentStep() {
      return this.currentStep;
    }

    getProgress() {
      if (this.steps.length === 0) return 1;
      return Math.max(0, Math.min(1, this.currentStep / this.steps.length));
    }

    seekProgress(progress) {
      this.pause();
      if (this.steps.length === 0) return;
      const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
      const target = Math.round(clamped * this.steps.length);
      this.setStep(target, { animate: false });
    }

    animateRevealElement(el) {
      if (!el || this.mode !== 'draw' || typeof el.animate !== 'function') return;
      const tag = (el.tagName || '').toLowerCase();
      const dur = Math.max(180, Math.min(480, Math.round(this.stepDurationMs * 0.78)));

      if (tag === 'line' || tag === 'path' || tag === 'polyline' || tag === 'circle' || tag === 'polygon') {
        if (tag === 'circle' && el.classList.contains('point')) {
          el.animate(
            [
              { opacity: 0, transform: 'scale(2.2)' },
              { opacity: 1, transform: 'scale(1)' },
            ],
            { duration: Math.round(dur * 0.65), easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          );
          return;
        }
        if (typeof el.getTotalLength === 'function') {
          try {
            const len = el.getTotalLength();
            if (Number.isFinite(len) && len > 0 && len < 1e6) {
              el.animate(
                [
                  { strokeDasharray: `${len} ${len}`, strokeDashoffset: len, opacity: 0.75 },
                  { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0, opacity: 1 },
                ],
                { duration: dur, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' }
              );
              return;
            }
          } catch (_) {}
        }
      }
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(dur * 0.6), easing: 'ease-out' });
    }

    setStep(stepIndex, options = {}) {
      const total = this.steps.length;
      const clamped = Math.max(0, Math.min(total, Math.floor(stepIndex)));
      const prevStep = this.currentStep;
      this.currentStep = clamped;

      const animateForward =
        options.animate !== false && this.mode === 'draw' && clamped === prevStep + 1;

      // Clear previous step highlight before applying visibility
      if (this.stage) {
        this.stage.clearStepHighlights();
      }

      this.steps.forEach((stepObj, idx) => {
        const visible = idx < clamped;
        const els = stepObj.elements || [];
        const lbls = stepObj.labels || [];
        els.forEach((el) => {
          if (!el) return;
          el.classList.toggle('geom-step-hidden', !visible);
          if (visible && animateForward && idx === clamped - 1) {
            this.animateRevealElement(el);
          }
        });
        lbls.forEach((lbl) => {
          if (!lbl) return;
          lbl.classList.toggle('geom-step-hidden', !visible);
        });
      });

      if (clamped > 0 && clamped <= total && !options.silentHighlight) {
        const activeStep = this.steps[clamped - 1];
        if (activeStep && typeof activeStep.onEnter === 'function') {
          activeStep.onEnter(clamped - 1, activeStep);
        } else if (activeStep && activeStep.id && this.stage) {
          this.stage.setElementHover(activeStep.id, true, { fromStep: true });
        }
      }

      this.emitUpdate();
    }

    stepForward() {
      this.pause();
      if (this.currentStep < this.steps.length) {
        this.setStep(this.currentStep + 1, { animate: true });
      }
    }

    stepBackward() {
      this.pause();
      if (this.currentStep > 0) {
        this.setStep(this.currentStep - 1, { animate: false });
      }
    }

    toStart() {
      this.pause();
      this.setStep(0, { animate: false });
    }

    toEnd() {
      this.pause();
      this.setStep(this.steps.length, { animate: false, silentHighlight: true });
    }

    play() {
      if (this.isPlaying || this.steps.length === 0) return;
      if (this.currentStep >= this.steps.length) {
        this.setStep(0, { animate: false, silentHighlight: true });
      }
      this.isPlaying = true;
      this.emitUpdate();

      const advance = () => {
        if (!this.isPlaying) return;
        if (this.currentStep < this.steps.length) {
          this.setStep(this.currentStep + 1, { animate: true });
          if (this.currentStep >= this.steps.length) {
            this.pause();
            if (this.stage) this.stage.clearStepHighlights();
            return;
          }
          this.timer = globalScope.setTimeout(advance, this.stepDurationMs);
        } else {
          this.pause();
        }
      };

      this.timer = globalScope.setTimeout(advance, Math.min(200, this.stepDurationMs));
    }

    pause() {
      if (this.timer !== null) {
        globalScope.clearTimeout(this.timer);
        this.timer = null;
      }
      if (this.isPlaying) {
        this.isPlaying = false;
        this.emitUpdate();
      }
    }

    togglePlay() {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.play();
      }
    }

    destroy() {
      this.pause();
      this.listeners.clear();
    }
  }

  /* -----------------------------------------------------------------------
     Unified Dual-Mode GeometorStage Controller
     ----------------------------------------------------------------------- */
  class GeometorStage {
    constructor(target, options = {}) {
      this.uid = `gs${++stageCounter}`;
      this.options = Object.assign(
        {
          graphicId: null,
          theme: null,
          useLegacyIds: false,
          preserveAspectRatio: 'xMidYMid meet',
          coordMode: 'auto', // 'auto' | 'math' | 'pixel'
          interactivePanZoom: true,
          smartLabels: true,
          showToolbar: false,
          animationMode: 'instant', // 'instant' | 'draw'
          stepDurationMs: 500,
          headless: false,
          wheelRequiresModifier: false,
          delegateHover: true,
          onHover: null,
          onHoverEnd: null,
          onPointClick: null,
          onElementClick: null,
          onViewBoxChange: null,
        },
        options
      );

      this.container = null;
      this.svg = null;
      this.defs = null;
      this.layers = {};
      this.modelData = null;
      this.coordMode = 'math';
      this.graphicId = this.options.graphicId || `${this.uid}.g1`;
      this.initialViewBox = [-2, -2, 4, 4];
      this.currentViewBox = [-2, -2, 4, 4];

      // O(1) per-instance indexes (zero global getElementById collisions)
      this.elById = new Map();
      this.dataById = new Map();
      this.labelById = new Map();
      this.highlightById = new Map();
      this.refIndex = new Map(); // canonicalScopedKey -> Set<SVGElement>
      this.infiniteLines = []; // { el, x0, y0, ux, uy }
      this.polynomials = []; // { el, data }

      // Interaction & visibility states
      this.ancestorsOnHover = false;
      this.activeHoverIds = new Set();
      this.activeStepIds = new Set();
      this.activeProofEls = new Set();
      this.selectedPointIds = new Set();
      this.rafPending = false;
      this.isPanning = false;
      this.didDrag = false;
      this.resizeObserver = null;
      this.toolbarEl = null;

      this.animator = new GeometorAnimator(this, {
        mode: this.options.animationMode,
        stepDurationMs: this.options.stepDurationMs,
      });

      this._boundDocMouseMove = null;
      this._boundDocMouseUp = null;
      this._boundWindowResize = null;
      this._boundFullscreenChange = null;

      if (target) {
        const tag = (target.tagName || '').toLowerCase();
        if (tag === 'svg') {
          this.adoptSvg(target);
        } else {
          this.container = target;
          this.container.classList.add('geometor-stage');
          this._createSvgRoot();
          if (this.options.showToolbar) {
            this.ensureToolbar();
          }
          this._bindViewportEvents();
        }
      }
    }

    markerUrl(name) {
      return `url(#${this.uid}-${name})`;
    }

    _ensureDefs() {
      const doc = this.svg.ownerDocument;
      let defs = this.svg.querySelector('defs');
      if (!defs) {
        defs = doc.createElementNS(SVG_NS, 'defs');
        this.svg.insertBefore(defs, this.svg.firstChild);
      }
      this.defs = defs;

      const dotMarkers = [
        { id: `${this.uid}-marker`, fill: 'var(--geom-polygon-stroke, #36c9)' },
        { id: `${this.uid}-marker-section-dim`, fill: 'rgba(51, 102, 204, 0.25)' },
        { id: `${this.uid}-marker-section`, fill: 'var(--geom-section-active, #36c9)' },
        { id: `${this.uid}-marker-gold-dim`, fill: 'rgba(255, 215, 0, 0.25)' },
        { id: `${this.uid}-marker-gold`, fill: 'var(--geom-golden, gold)' },
        { id: `${this.uid}-marker-gold-light`, fill: '#cc6' },
        { id: `${this.uid}-marker-segment`, fill: 'var(--geom-segment, #90ee90)' },
        { id: `${this.uid}-marker-select`, fill: 'var(--geom-select, #0ff)' },
      ];

      dotMarkers.forEach((spec) => {
        if (defs.querySelector(`#${CSS.escape(spec.id)}`)) return;
        const marker = doc.createElementNS(SVG_NS, 'marker');
        marker.setAttribute('id', spec.id);
        marker.setAttribute('viewBox', '0 0 6 6');
        marker.setAttribute('refX', '3');
        marker.setAttribute('refY', '3');
        marker.setAttribute('markerWidth', '0.08');
        marker.setAttribute('markerHeight', '0.08');
        marker.setAttribute('markerUnits', 'userSpaceOnUse');
        marker.setAttribute('orient', 'auto-start-reverse');
        marker.setAttribute('data-geom-dot-marker', '1');
        const c = doc.createElementNS(SVG_NS, 'circle');
        c.setAttribute('cx', '3');
        c.setAttribute('cy', '3');
        c.setAttribute('r', '3');
        c.setAttribute('fill', spec.fill);
        marker.appendChild(c);
        defs.appendChild(marker);
      });

      this.ensureTickInfrastructure();
    }

    /**
     * Ensure equality tick markers (#{uid}-tick-1..3 + #geom-tick-1..3 fallback),
     * 3-vertex midpoint segment paths, and open 3-vertex angle arc paths exist.
     */
    ensureTickInfrastructure() {
      if (!this.svg) return;
      this.defs = ensureTickInfrastructure(this.svg, { markerPrefixes: [this.uid, 'geom'] });
    }

    _createSvgRoot() {
      const doc = this.container.ownerDocument;
      const svg = doc.createElementNS(SVG_NS, 'svg');
      svg.classList.add('geometor-svg');
      if (this.options.useLegacyIds) {
        svg.id = 'drawing';
      }
      svg.setAttribute('xmlns', SVG_NS);
      svg.setAttribute('viewBox', '-2 -2 4 4');
      svg.setAttribute('preserveAspectRatio', this.options.preserveAspectRatio);
      svg.setAttribute('data-coord-space', 'math');
      svg.setAttribute('data-graphic-id', this.graphicId);
      if (this.options.theme) {
        svg.setAttribute('data-geom-theme', this.options.theme);
      }

      this.svg = svg;
      this._ensureDefs();

      // Canonical Explorer 5-Layer Paint Order (bottom -> top)
      const layerNames = ['graphics', 'highlights', 'elements', 'points', 'labels'];
      layerNames.forEach((name) => {
        const g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('data-layer', name);
        if (this.options.useLegacyIds) {
          g.id = name;
        }
        svg.appendChild(g);
        this.layers[name] = g;
      });

      this.container.appendChild(svg);
    }

    /**
     * Adopt an existing inline `<svg>` element (math-space OR archival pixel-space).
     */
    adoptSvg(svgEl) {
      this.svg = svgEl;
      this.svg._geometorStage = this;

      if (!this.container) {
        const parent = svgEl.parentElement;
        if (parent && parent.classList.contains('geometor-stage')) {
          this.container = parent;
        } else {
          this.container = parent || svgEl;
        }
      }

      this.graphicId =
        this.options.graphicId ||
        svgEl.getAttribute('data-graphic-id') ||
        svgEl.closest('[data-full-graphic-id]')?.getAttribute('data-full-graphic-id') ||
        `${this.uid}.g1`;
      svgEl.setAttribute('data-graphic-id', this.graphicId);

      if (this.options.theme) {
        svgEl.setAttribute('data-geom-theme', this.options.theme);
      }

      // Bind existing layers (supporting both Explorer & legacy euclid-graphic DOM order)
      const layerNames = ['graphics', 'highlights', 'elements', 'points', 'labels'];
      layerNames.forEach((name) => {
        const found = svgEl.querySelector(`[data-layer="${name}"], #${name}`);
        if (found) {
          found.setAttribute('data-layer', name);
          this.layers[name] = found;
        }
      });

      const vb =
        parseViewBoxStr(svgEl.getAttribute('data-initial-viewbox')) ||
        parseViewBoxStr(svgEl.getAttribute('viewBox'));
      if (vb) {
        this.initialViewBox = [...vb];
        this.currentViewBox = [...vb];
        svgEl.setAttribute('data-initial-viewbox', vb.join(' '));
      }

      // Detect coordinate mode BEFORE adding `.geometor-svg` so archival pixel-space
      // plates never flash math-space constructive CSS rules.
      if (this.options.coordMode !== 'auto') {
        this.coordMode = this.options.coordMode;
      } else {
        const explicit = (svgEl.getAttribute('data-coord-space') || '').toLowerCase();
        const maxDim = Math.max(this.initialViewBox[2] || 0, this.initialViewBox[3] || 0);
        if (
          explicit === 'math' ||
          svgEl.classList.contains('geometor-etc-drawing') ||
          svgEl.id === 'drawing' ||
          (maxDim > 0 && maxDim < 120)
        ) {
          this.coordMode = 'math';
        } else {
          this.coordMode = 'pixel';
        }
      }
      svgEl.setAttribute('data-coord-space', this.coordMode);
      this.svg.classList.add('geometor-svg');

      this._ensureDefs();
      this._indexAdoptedSvg();
      if (this.options.showToolbar && this.container !== this.svg) {
        this.container.classList.add('geometor-stage');
        this.ensureToolbar();
      }
      this._bindViewportEvents();
      this.scheduleRender();
    }

    _indexAdoptedSvg() {
      this.elById.clear();
      this.labelById.clear();
      this.highlightById.clear();
      this.refIndex.clear();
      this.infiniteLines = [];

      const skipIds = new Set([
        'drawing',
        'graphics',
        'highlights',
        'elements',
        'points',
        'labels',
        'construction',
        'geometry',
      ]);

      this.svg.querySelectorAll('[data-ref], [data-id], [id]').forEach((el) => {
        if (el.closest('defs')) return;
        const tag = (el.tagName || '').toLowerCase();
        if (tag === 'g' && !el.hasAttribute('data-ref')) return;

        const elId = (el.getAttribute('data-id') || el.getAttribute('id') || '').trim();
        const ptId = (el.getAttribute('data-point-id') || '').trim();
        const hlFor = (el.getAttribute('data-highlight-for') || '').trim();

        if (ptId && tag === 'text') {
          this.labelById.set(ptId, el);
        } else if (elId.startsWith('label-')) {
          this.labelById.set(elId.slice(6), el);
        } else if (hlFor) {
          this.highlightById.set(hlFor, el);
        } else if (elId.startsWith('highlight-')) {
          this.highlightById.set(elId.slice(10), el);
        } else if (elId && !skipIds.has(elId)) {
          if (!this.elById.has(elId)) this.elById.set(elId, el);
        }

        // Track infinite lines for Liang-Barsky clipping
        const p0Raw = el.getAttribute('data-line-p0');
        const dirRaw = el.getAttribute('data-line-dir');
        if (p0Raw && dirRaw) {
          const [x0, y0] = p0Raw.split(',').map(Number);
          const [ux, uy] = dirRaw.split(',').map(Number);
          if ([x0, y0, ux, uy].every(Number.isFinite)) {
            this.infiniteLines.push({ el, x0, y0, ux, uy });
          }
        }

        // Index canonical refs + aliases
        const rawRef = (el.getAttribute('data-ref') || elId).trim();
        if (!rawRef || skipIds.has(rawRef)) return;
        const refs = [rawRef];
        const aliases = (el.getAttribute('data-aliases') || '').trim();
        if (aliases) {
          aliases
            .split(/[|;]/)
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((a) => refs.push(a));
        }
        refs.forEach((r) => {
          const parsed = parseGeometorRef(r, this.graphicId);
          if (parsed) {
            parsed.keys.forEach((k) => this._registerRef(k, el));
          }
        });
      });

      // Ensure label anchors exist for math-space adopted SVGs
      if (this.coordMode === 'math' && this.layers.labels) {
        this.layers.labels.querySelectorAll('text').forEach((lbl) => {
          if (!lbl.hasAttribute('data-anchor-x')) {
            const ptId = lbl.getAttribute('data-point-id') || (lbl.id.startsWith('label-') ? lbl.id.slice(6) : '');
            const ptEl = ptId ? this.elById.get(ptId) : null;
            if (ptEl && ptEl.hasAttribute('cx')) {
              lbl.setAttribute('data-anchor-x', ptEl.getAttribute('cx'));
              lbl.setAttribute('data-anchor-y', ptEl.getAttribute('cy'));
            }
          }
        });
      }
    }

    _registerRef(key, el) {
      if (!this.refIndex.has(key)) {
        this.refIndex.set(key, new Set());
      }
      this.refIndex.get(key).add(el);
    }

    /* -----------------------------------------------------------------------
       Model JSON Rendering (Canonical Explorer 5-Layer Stack)
       ----------------------------------------------------------------------- */
    loadModel(modelData, options = {}) {
      this.modelData = modelData || { name: '', elements: [] };
      this.coordMode = 'math';
      if (this.svg) this.svg.setAttribute('data-coord-space', 'math');

      // Clear layers & indexes
      Object.values(this.layers).forEach((layer) => {
        if (layer) layer.innerHTML = '';
      });
      this.elById.clear();
      this.dataById.clear();
      this.labelById.clear();
      this.highlightById.clear();
      this.refIndex.clear();
      this.infiniteLines = [];
      this.polynomials = [];
      this.activeHoverIds.clear();
      this.activeStepIds.clear();

      const elements = Array.isArray(this.modelData.elements) ? this.modelData.elements : [];
      const pointsMap = {};
      elements.forEach((el) => {
        this.dataById.set(el.ID, el);
        if (el.type === 'point') {
          pointsMap[el.ID] = el;
        }
      });

      const animSteps = [];
      elements.forEach((el, idx) => {
        let domEl = null;
        let lblEl = null;
        if (el.type === 'point') {
          const res = this._renderPoint(el, idx);
          domEl = res.pointEl;
          lblEl = res.labelEl;
        } else {
          domEl = this._renderElement(el, pointsMap, idx);
        }
        if (domEl) {
          animSteps.push({
            id: el.ID,
            index: idx,
            data: el,
            elements: [domEl],
            labels: lblEl ? [lblEl] : [],
          });
        }
      });

      // Re-apply point selections
      this.selectedPointIds.forEach((ptId) => {
        const ptEl = this.elById.get(ptId);
        if (ptEl) ptEl.classList.add('selected');
      });

      this.animator.setSteps(animSteps, {
        initialStep: options.animateToStart ? 0 : animSteps.length,
        silentHighlight: true,
      });

      if (options.fit) {
        this.fit();
      } else {
        this.renderNow();
      }
    }

    _applyElementMetadata(svgEl, el, stepIndex) {
      svgEl.setAttribute('data-id', el.ID);
      svgEl.setAttribute('data-ref', el.ID);
      svgEl.setAttribute('data-type', el.type);
      svgEl.setAttribute('data-step-index', String(stepIndex));
      if (this.options.useLegacyIds) {
        svgEl.id = el.ID;
      }
      svgEl.classList.add(el.type);
      if (Array.isArray(el.classes)) {
        el.classes.forEach((c) => {
          if (c) svgEl.classList.add(c);
        });
      }
      if (el.guide) {
        svgEl.classList.add('guide');
      }
      this.elById.set(el.ID, svgEl);
      const parsed = parseGeometorRef(el.ID, this.graphicId);
      if (parsed) {
        parsed.keys.forEach((k) => this._registerRef(k, svgEl));
      }
    }

    _renderHighlight(el, points) {
      const doc = this.svg.ownerDocument;
      if (el.type === 'point') {
        const ring = doc.createElementNS(SVG_NS, 'circle');
        if (this.options.useLegacyIds) ring.id = `highlight-${el.ID}`;
        ring.setAttribute('data-highlight-for', el.ID);
        ring.setAttribute('cx', fmtNum(el.x));
        ring.setAttribute('cy', fmtNum(-el.y));
        ring.setAttribute('r', '0.04');
        ring.classList.add('highlight-point');
        ring.style.display = 'none';
        this.layers.highlights.appendChild(ring);
        this.highlightById.set(el.ID, ring);
        return;
      }

      let pt1 = null;
      let pt2 = null;
      if (el.type === 'line') {
        pt1 = points[el.pt1];
        pt2 = points[el.pt2];
      } else if (el.type === 'circle') {
        pt1 = points[el.center];
        pt2 = points[el.radius_pt];
      } else {
        return;
      }
      if (!pt1 || !pt2) return;

      const hl = doc.createElementNS(SVG_NS, 'polyline');
      if (this.options.useLegacyIds) hl.id = `highlight-${el.ID}`;
      hl.setAttribute('data-highlight-for', el.ID);
      hl.setAttribute('points', `${fmtNum(pt1.x)},${fmtNum(-pt1.y)} ${fmtNum(pt2.x)},${fmtNum(-pt2.y)}`);
      hl.classList.add('highlight-segment');
      hl.setAttribute('marker-start', this.markerUrl('marker-select'));
      hl.setAttribute('marker-end', this.markerUrl('marker-select'));
      hl.style.display = 'none';
      this.layers.highlights.appendChild(hl);
      this.highlightById.set(el.ID, hl);
    }

    _renderPoint(el, stepIndex) {
      const doc = this.svg.ownerDocument;
      const circle = doc.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', fmtNum(el.x));
      circle.setAttribute('cy', fmtNum(-el.y));
      circle.setAttribute('r', '0.02');
      circle.dataset.category = 'points';
      this._applyElementMetadata(circle, el, stepIndex);
      this.layers.points.appendChild(circle);
      this._renderHighlight(el);

      let label = null;
      if (this.layers.labels) {
        label = doc.createElementNS(SVG_NS, 'text');
        if (this.options.useLegacyIds) label.id = `label-${el.ID}`;
        label.setAttribute('data-point-id', el.ID);
        label.setAttribute('data-ref', el.ID);
        label.setAttribute('data-anchor-x', String(el.x));
        label.setAttribute('data-anchor-y', String(-el.y));
        label.setAttribute('x', fmtNum(el.x));
        label.setAttribute('y', fmtNum(-el.y));
        label.classList.add('point-label');
        if (el.guide) {
          label.classList.add('guide-label');
        } else if (Array.isArray(el.classes) && el.classes.includes('given')) {
          label.classList.add('given-label');
        }
        populateLabelText(label, el.ID);
        this.layers.labels.appendChild(label);
        this.labelById.set(el.ID, label);
        const parsed = parseGeometorRef(el.ID, this.graphicId);
        if (parsed) {
          parsed.keys.forEach((k) => this._registerRef(k, label));
        }
      }
      return { pointEl: circle, labelEl: label };
    }

    _applyGraphicMarkers(svgEl, el, isHovered = false) {
      const isGolden = Array.isArray(el.classes) && el.classes.includes('golden');
      const isLight =
        this.svg.classList.contains('light-theme') ||
        this.svg.getAttribute('data-geom-theme') === 'light';

      let markerName = null;
      if (el.type === 'polygon') {
        markerName = isHovered ? 'marker-select' : 'marker';
      } else if (el.type === 'segment') {
        markerName = isHovered ? 'marker-select' : 'marker-segment';
      } else if (el.type === 'section') {
        if (isGolden) {
          markerName = isHovered ? (isLight ? 'marker-gold-light' : 'marker-gold') : 'marker-gold-dim';
        } else {
          markerName = isHovered ? 'marker-section' : 'marker-section-dim';
        }
      } else if (el.type === 'chain') {
        markerName = isHovered ? 'marker-select' : 'marker';
      }

      if (markerName) {
        const u = this.markerUrl(markerName);
        svgEl.setAttribute('marker-start', u);
        svgEl.setAttribute('marker-mid', u);
        svgEl.setAttribute('marker-end', u);
      }
    }

    _renderElement(el, points, stepIndex) {
      const doc = this.svg.ownerDocument;
      let svgEl = null;

      switch (el.type) {
        case 'line': {
          const pt1 = points[el.pt1];
          const pt2 = points[el.pt2];
          if (!pt1 || !pt2) return null;
          const dx = pt2.x - pt1.x;
          const dy = -(pt2.y - pt1.y); // SVG Y-down direction
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          svgEl = doc.createElementNS(SVG_NS, 'line');
          svgEl.setAttribute('data-line-p0', `${pt1.x},${-pt1.y}`);
          svgEl.setAttribute('data-line-dir', `${ux},${uy}`);
          svgEl.setAttribute('x1', fmtNum(pt1.x - 10 * ux));
          svgEl.setAttribute('y1', fmtNum(-pt1.y - 10 * uy));
          svgEl.setAttribute('x2', fmtNum(pt1.x + 10 * ux));
          svgEl.setAttribute('y2', fmtNum(-pt1.y + 10 * uy));
          this.infiniteLines.push({ el: svgEl, x0: pt1.x, y0: -pt1.y, ux, uy });
          this._renderHighlight(el, points);
          break;
        }
        case 'circle': {
          const center = points[el.center];
          if (!center) return null;
          svgEl = doc.createElementNS(SVG_NS, 'circle');
          svgEl.setAttribute('cx', fmtNum(center.x));
          svgEl.setAttribute('cy', fmtNum(-center.y));
          svgEl.setAttribute('r', fmtNum(el.radius));
          svgEl.setAttribute('fill', 'none');
          this._renderHighlight(el, points);
          break;
        }
        case 'polygon': {
          svgEl = doc.createElementNS(SVG_NS, 'polygon');
          const ptsStr = (el.points || [])
            .map((pid) => points[pid])
            .filter(Boolean)
            .map((p) => `${fmtNum(p.x)},${fmtNum(-p.y)}`)
            .join(' ');
          svgEl.setAttribute('points', ptsStr);
          this._applyGraphicMarkers(svgEl, el, false);
          break;
        }
        case 'segment': {
          // 3-vertex midpoint <path> so marker-mid equality ticks work seamlessly
          const p1 = points[el.pt1 || (el.points && el.points[0])];
          const p2 = points[el.pt2 || (el.points && el.points[1])];
          if (!p1 || !p2) return null;
          const mx = (p1.x + p2.x) / 2;
          const my = (-p1.y + -p2.y) / 2;
          svgEl = doc.createElementNS(SVG_NS, 'path');
          svgEl.setAttribute(
            'd',
            `M ${fmtNum(p1.x)} ${fmtNum(-p1.y)} L ${fmtNum(mx)} ${fmtNum(my)} L ${fmtNum(p2.x)} ${fmtNum(-p2.y)}`
          );
          svgEl.setAttribute('fill', 'none');
          const u = this.markerUrl('marker-segment');
          svgEl.setAttribute('marker-start', u);
          svgEl.setAttribute('marker-end', u);
          break;
        }
        case 'section':
        case 'chain': {
          svgEl = doc.createElementNS(SVG_NS, 'polyline');
          const ptsStr = (el.points || [])
            .map((pid) => points[pid])
            .filter(Boolean)
            .map((p) => `${fmtNum(p.x)},${fmtNum(-p.y)}`)
            .join(' ');
          svgEl.setAttribute('points', ptsStr);
          this._applyGraphicMarkers(svgEl, el, false);
          break;
        }
        case 'wedge': {
          const c = points[el.center];
          const pStart = points[el.start_ray_pt];
          const pEnd = points[el.end_ray_pt];
          if (!c || !pStart || !pEnd) return null;
          const r = Number.isFinite(el.radius) && el.radius > 0 ? el.radius : Math.hypot(pStart.x - c.x, pStart.y - c.y);
          const a1 = Math.atan2(-(pStart.y - c.y), pStart.x - c.x);
          const a2 = Math.atan2(-(pEnd.y - c.y), pEnd.x - c.x);
          const x1 = c.x + r * Math.cos(a1);
          const y1 = -c.y + r * Math.sin(a1);
          const x2 = c.x + r * Math.cos(a2);
          const y2 = -c.y + r * Math.sin(a2);
          const rad = Number.isFinite(el.radians) ? el.radians : 0;
          const laf = rad > Math.PI ? 1 : 0;
          const sf = 0; // CCW math sweep == clockwise-negative (sf=0) in SVG Y-down
          const d = `M ${fmtNum(c.x)} ${fmtNum(-c.y)} L ${fmtNum(x1)} ${fmtNum(y1)} A ${fmtNum(r)} ${fmtNum(r)} 0 ${laf} ${sf} ${fmtNum(x2)} ${fmtNum(y2)} Z`;
          svgEl = doc.createElementNS(SVG_NS, 'path');
          svgEl.setAttribute('d', d);
          // Companion open 3-vertex angle arc for equality ticks
          const arcD = wedgeToMidArcPath(d);
          if (arcD && this.layers.highlights) {
            const arcEl = doc.createElementNS(SVG_NS, 'path');
            arcEl.setAttribute('d', arcD);
            arcEl.setAttribute('data-ref', el.ID);
            arcEl.setAttribute('class', 'geom-ang-arc geom-overlay');
            this.layers.highlights.appendChild(arcEl);
            const parsed = parseGeometorRef(el.ID, this.graphicId);
            if (parsed) parsed.keys.forEach((k) => this._registerRef(k, arcEl));
          }
          break;
        }
        case 'polynomial': {
          svgEl = doc.createElementNS(SVG_NS, 'polyline');
          svgEl.setAttribute('fill', 'none');
          svgEl.setAttribute('points', this._buildPolynomialPoints(el));
          this.polynomials.push({ el: svgEl, data: el });
          break;
        }
        default:
          return null;
      }

      if (!svgEl) return null;
      this._applyElementMetadata(svgEl, el, stepIndex);

      if (['polygon', 'segment', 'section', 'chain', 'wedge'].includes(el.type)) {
        svgEl.dataset.category = 'graphics';
        this.layers.graphics.appendChild(svgEl);
      } else {
        svgEl.dataset.category = 'elements';
        this.layers.elements.appendChild(svgEl);
      }
      return svgEl;
    }

    _buildPolynomialPoints(elData) {
      const vb = this.currentViewBox;
      const minX = vb[0];
      const maxX = vb[0] + vb[2];
      const rect = this.svg.getBoundingClientRect();
      const pxW = Math.max(120, Math.round(rect.width || 600));
      const step = vb[2] / pxW;
      const pts = [];
      for (let x = minX; x <= maxX; x += step) {
        const y = evaluatePolynomial(elData.coeffs || [], x);
        if (Number.isFinite(y)) {
          pts.push(`${fmtNum(x)},${fmtNum(-y)}`);
        }
      }
      return pts.join(' ');
    }

    /* -----------------------------------------------------------------------
       Viewport Metrics, Liang-Barsky Clipping, Scaling & 8-Slot Label Layout
       ----------------------------------------------------------------------- */
    getUnitsPerPixel() {
      if (!this.svg) return 1;
      const rect = this.svg.getBoundingClientRect();
      const w = rect.width || 800;
      const h = rect.height || 600;
      const vb = this.currentViewBox;
      const par = (this.svg.getAttribute('preserveAspectRatio') || '').toLowerCase();
      return par.includes('slice') ? Math.min(vb[2] / w, vb[3] / h) : Math.max(vb[2] / w, vb[3] / h);
    }

    clientToSvg(clientX, clientY) {
      const rect = this.svg.getBoundingClientRect();
      const vb = this.currentViewBox;
      if (rect.width <= 0 || rect.height <= 0) {
        return { x: vb[0] + vb[2] / 2, y: vb[1] + vb[3] / 2 };
      }
      const upp = this.getUnitsPerPixel();
      const renderedW = vb[2] / upp;
      const renderedH = vb[3] / upp;
      const offsetX = rect.left + (rect.width - renderedW) * 0.5;
      const offsetY = rect.top + (rect.height - renderedH) * 0.5;
      const relX = (clientX - offsetX) / renderedW;
      const relY = (clientY - offsetY) / renderedH;
      return {
        x: vb[0] + relX * vb[2],
        y: vb[1] + relY * vb[3],
        relX,
        relY,
      };
    }

    setViewBox(vb, { emit = true } = {}) {
      if (!Array.isArray(vb) || vb.length !== 4 || !vb.every(Number.isFinite)) return;
      this.currentViewBox = [...vb];
      this.svg.setAttribute(
        'viewBox',
        `${vb[0].toFixed(6)} ${vb[1].toFixed(6)} ${vb[2].toFixed(6)} ${vb[3].toFixed(6)}`
      );
      this.scheduleRender();
      if (emit && typeof this.options.onViewBoxChange === 'function') {
        this.options.onViewBoxChange([...vb]);
      }
    }

    scheduleRender() {
      if (this.rafPending || !this.svg) return;
      this.rafPending = true;
      globalScope.requestAnimationFrame(() => {
        this.rafPending = false;
        this.renderNow();
      });
    }

    renderNow() {
      if (!this.svg) return;
      this.clipInfiniteLines();
      this.updatePolynomials();
      this.scaleViewElements();
    }

    clipInfiniteLines() {
      if (this.infiniteLines.length === 0) return;
      const [vx, vy, vw, vh] = this.currentViewBox;
      const marginX = vw * 0.6;
      const marginY = vh * 0.6;
      const xmin = vx - marginX;
      const xmax = vx + vw + marginX;
      const ymin = vy - marginY;
      const ymax = vy + vh + marginY;

      this.infiniteLines.forEach((item) => {
        const seg = clipInfiniteLineToBox(item.x0, item.y0, item.ux, item.uy, xmin, ymin, xmax, ymax);
        if (seg) {
          item.el.setAttribute('x1', seg[0].toFixed(5));
          item.el.setAttribute('y1', seg[1].toFixed(5));
          item.el.setAttribute('x2', seg[2].toFixed(5));
          item.el.setAttribute('y2', seg[3].toFixed(5));
        }
      });
    }

    updatePolynomials() {
      if (this.polynomials.length === 0) return;
      this.polynomials.forEach((item) => {
        item.el.setAttribute('points', this._buildPolynomialPoints(item.data));
      });
    }

    scaleViewElements() {
      if (!this.svg) return;
      const rect = this.svg.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const upp = this.getUnitsPerPixel();

      // Always keep math-space primitives & markers screen-constant;
      // for pixel-space calibrated archival plates, only rescale markers/points if explicitly opted-in.
      if (this.coordMode !== 'math') {
        // Support levels-style data-base-r / data-base-font even in pixel space
        this.svg.querySelectorAll('circle[data-base-r]').forEach((pt) => {
          const baseR = parseFloat(pt.getAttribute('data-base-r') || '5');
          pt.setAttribute('r', (baseR * upp).toFixed(4));
        });
        this.svg.querySelectorAll('text[data-base-font]').forEach((lbl) => {
          const ay = parseFloat(lbl.getAttribute('data-anchor-y') || '0');
          const oy = parseFloat(lbl.getAttribute('data-offset-y') || '-12');
          const baseF = parseFloat(lbl.getAttribute('data-base-font') || '16');
          lbl.setAttribute('y', (ay + oy * upp).toFixed(4));
          lbl.setAttribute('font-size', (baseF * upp).toFixed(4));
        });
        return;
      }

      const desiredRadiusPx = 5.0;
      if (this.layers.points) {
        this.layers.points.querySelectorAll('circle').forEach((c) => {
          const customR = parseFloat(c.getAttribute('data-target-r-px') || '');
          const rPx = Number.isFinite(customR) ? customR : desiredRadiusPx;
          c.setAttribute('r', (rPx * upp).toFixed(6));
        });
      }

      if (this.layers.highlights) {
        const ringR = (9.5 * upp).toFixed(6);
        this.layers.highlights.querySelectorAll('circle.highlight-point').forEach((ring) => {
          ring.setAttribute('r', ringR);
        });
      }

      if (this.defs) {
        const markerSize = (19 * upp).toFixed(6);
        this.defs.querySelectorAll('marker[data-geom-dot-marker]').forEach((m) => {
          m.setAttribute('markerWidth', markerSize);
          m.setAttribute('markerHeight', markerSize);
        });
        const tickSize = (14 * upp).toFixed(6);
        this.defs.querySelectorAll('marker[data-geom-tick-marker]').forEach((m) => {
          m.setAttribute('markerWidth', tickSize);
          m.setAttribute('markerHeight', tickSize);
        });
      }

      this.layoutLabels(upp);
    }

    /**
     * 8-Slot Anti-Crowding Label Placement & Zoom Rescaling (Math-Space).
     */
    layoutLabels(upp) {
      if (!this.layers.labels) return;
      const labels = Array.from(this.layers.labels.querySelectorAll('text[data-anchor-x]'));
      if (labels.length === 0) return;

      const fontSize = 16 * upp;
      const guideFontSize = 14 * upp;

      if (!this.options.smartLabels || labels.length <= 1) {
        const ox = 11 * upp;
        const oy = -10 * upp;
        labels.forEach((lbl) => {
          const ax = parseFloat(lbl.getAttribute('data-anchor-x') || '0');
          const ay = parseFloat(lbl.getAttribute('data-anchor-y') || '0');
          const isGuide = lbl.classList.contains('guide-label');
          lbl.setAttribute('x', (ax + ox).toFixed(6));
          lbl.setAttribute('y', (ay + oy).toFixed(6));
          lbl.setAttribute('text-anchor', 'start');
          lbl.setAttribute('font-size', (isGuide ? guideFontSize : fontSize).toFixed(6));
          lbl.classList.remove('dense-label');
        });
        return;
      }

      // Collect visible anchor coordinates in screen-px-normalized space
      const anchors = labels.map((lbl) => ({
        lbl,
        ax: parseFloat(lbl.getAttribute('data-anchor-x') || '0'),
        ay: parseFloat(lbl.getAttribute('data-anchor-y') || '0'),
        isGuide: lbl.classList.contains('guide-label'),
        isPriority:
          lbl.classList.contains('given-label') ||
          lbl.classList.contains('target-label') ||
          lbl.classList.contains('hover-label'),
        chars: Math.max(1, (lbl.textContent || '').trim().length),
      }));

      // Priority labels (given/target) get placed first
      const ordered = [...anchors].sort((a, b) => Number(b.isPriority) - Number(a.isPriority));

      const slots = [
        { dx: 11, dy: -10, anchor: 'start' }, // NE (Explorer default)
        { dx: 13, dy: 5, anchor: 'start' }, // E
        { dx: 11, dy: 18, anchor: 'start' }, // SE
        { dx: -11, dy: -10, anchor: 'end' }, // NW
        { dx: -13, dy: 5, anchor: 'end' }, // W
        { dx: -11, dy: 18, anchor: 'end' }, // SW
        { dx: 0, dy: -14, anchor: 'middle' }, // N
        { dx: 0, dy: 21, anchor: 'middle' }, // S
      ];

      const placedBoxes = []; // { x1, y1, x2, y2 } in SVG units
      const dotPad = 9 * upp;

      ordered.forEach((item) => {
        const fs = item.isGuide ? guideFontSize : fontSize;
        const boxW = item.chars * fs * 0.64;
        const boxH = fs * 1.1;

        let bestSlot = slots[0];
        let bestPenalty = Infinity;

        for (let sIdx = 0; sIdx < slots.length; sIdx++) {
          const sl = slots[sIdx];
          const lx = item.ax + sl.dx * upp;
          const ly = item.ay + sl.dy * upp;
          let bx1 = lx;
          if (sl.anchor === 'end') bx1 = lx - boxW;
          else if (sl.anchor === 'middle') bx1 = lx - boxW / 2;
          const bx2 = bx1 + boxW;
          const by1 = ly - boxH * 0.82;
          const by2 = ly + boxH * 0.18;

          let penalty = sIdx * 0.25; // mild preference for NE

          // Penalize overlapping other point dots
          for (let j = 0; j < anchors.length; j++) {
            const other = anchors[j];
            if (other.lbl === item.lbl) continue;
            if (
              other.ax >= bx1 - dotPad &&
              other.ax <= bx2 + dotPad &&
              other.ay >= by1 - dotPad &&
              other.ay <= by2 + dotPad
            ) {
              penalty += 45;
            }
          }

          // Penalize overlapping already-placed labels
          for (let k = 0; k < placedBoxes.length; k++) {
            const pb = placedBoxes[k];
            const ox = Math.min(bx2, pb.x2) - Math.max(bx1, pb.x1);
            const oy = Math.min(by2, pb.y2) - Math.max(by1, pb.y1);
            if (ox > 0 && oy > 0) {
              penalty += 120;
            }
          }

          if (penalty < bestPenalty) {
            bestPenalty = penalty;
            bestSlot = sl;
            if (penalty < 1) break;
          }
        }

        const fx = item.ax + bestSlot.dx * upp;
        const fy = item.ay + bestSlot.dy * upp;
        let bx1 = fx;
        if (bestSlot.anchor === 'end') bx1 = fx - boxW;
        else if (bestSlot.anchor === 'middle') bx1 = fx - boxW / 2;

        item.lbl.setAttribute('x', fx.toFixed(6));
        item.lbl.setAttribute('y', fy.toFixed(6));
        item.lbl.setAttribute('text-anchor', bestSlot.anchor);
        item.lbl.setAttribute('font-size', fs.toFixed(6));

        const tooCrowded = !item.isPriority && bestPenalty >= 120;
        item.lbl.classList.toggle('dense-label', tooCrowded);
        if (!tooCrowded) {
          placedBoxes.push({ x1: bx1, y1: fy - boxH * 0.82, x2: bx1 + boxW, y2: fy + boxH * 0.18 });
        }
      });
    }

    fit(padding = 0.12) {
      if (this.coordMode === 'pixel') {
        this.resetView();
        return;
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      if (this.modelData && Array.isArray(this.modelData.elements)) {
        const ptsById = {};
        this.modelData.elements.forEach((el) => {
          if (el.type === 'point') {
            ptsById[el.ID] = el;
            minX = Math.min(minX, el.x);
            maxX = Math.max(maxX, el.x);
            minY = Math.min(minY, el.y);
            maxY = Math.max(maxY, el.y);
          }
        });
        this.modelData.elements.forEach((el) => {
          if (el.type === 'circle' && ptsById[el.center]) {
            const c = ptsById[el.center];
            minX = Math.min(minX, c.x - el.radius);
            maxX = Math.max(maxX, c.x + el.radius);
            minY = Math.min(minY, c.y - el.radius);
            maxY = Math.max(maxY, c.y + el.radius);
          }
        });
      }

      if (!Number.isFinite(minX)) {
        this.resetView();
        return;
      }

      const rawW = Math.max(maxX - minX, 0.25);
      const rawH = Math.max(maxY - minY, 0.25);
      const paddedW = rawW * (1 + padding * 2);
      const paddedH = rawH * (1 + padding * 2);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      const rect = this.svg.getBoundingClientRect();
      const aspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 4 / 3;
      let vbW;
      let vbH;
      if (aspect > paddedW / paddedH) {
        vbH = paddedH;
        vbW = paddedH * aspect;
      } else {
        vbW = paddedW;
        vbH = paddedW / aspect;
      }

      const nextVb = [cx - vbW / 2, -cy - vbH / 2, vbW, vbH];
      this.initialViewBox = [...nextVb];
      this.setViewBox(nextVb);
    }

    zoomTo(ids, options = {}) {
      if (!Array.isArray(ids) || ids.length === 0) {
        this.resetView();
        return;
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let hasCircle = false;

      ids.forEach((id) => {
        const el = this.elById.get(id) || this.getElementsForRef(id).primary[0];
        if (!el) return;
        const tag = (el.tagName || '').toLowerCase();
        if (tag === 'circle') {
          const cx = parseFloat(el.getAttribute('cx') || '0');
          const cy = parseFloat(el.getAttribute('cy') || '0');
          const r = el.classList.contains('point') ? 0 : parseFloat(el.getAttribute('r') || '0');
          if (r > 0) hasCircle = true;
          minX = Math.min(minX, cx - r);
          maxX = Math.max(maxX, cx + r);
          minY = Math.min(minY, cy - r);
          maxY = Math.max(maxY, cy + r);
        } else if (typeof el.getBBox === 'function') {
          try {
            const b = el.getBBox();
            minX = Math.min(minX, b.x);
            maxX = Math.max(maxX, b.x + b.width);
            minY = Math.min(minY, b.y);
            maxY = Math.max(maxY, b.y + b.height);
          } catch (_) {}
        }
      });

      if (!Number.isFinite(minX)) return;
      const padFactor = options.padFactor || (hasCircle ? 1.24 : 1.48);
      const spanX = Math.max(maxX - minX, options.minSpanX || 0.21) * padFactor;
      const spanY = Math.max(maxY - minY, options.minSpanY || 0.16) * padFactor;
      const aspect = options.aspect || (this.initialViewBox[2] / Math.max(1e-6, this.initialViewBox[3]));
      let vbW = spanX;
      let vbH = spanY;
      if (vbW / vbH < aspect) vbW = vbH * aspect;
      else vbH = vbW / aspect;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      this.setViewBox([cx - vbW / 2, cy - vbH / 2, vbW, vbH]);
    }

    zoomBy(factor, clientX, clientY) {
      const [x, y, w, h] = this.currentViewBox;
      const baseW = Math.max(this.initialViewBox[2] || 1, 0.2);
      const nextW = Math.min(Math.max(w * factor, baseW * 0.005), baseW * 30);
      const nextH = (nextW / w) * h;

      let relX = 0.5;
      let relY = 0.5;
      if (clientX !== undefined && clientY !== undefined) {
        const pt = this.clientToSvg(clientX, clientY);
        relX = pt.relX;
        relY = pt.relY;
      }
      this.setViewBox([x + (w - nextW) * relX, y + (h - nextH) * relY, nextW, nextH]);
    }

    resetView() {
      this.setViewBox([...this.initialViewBox]);
    }

    /* -----------------------------------------------------------------------
       Bidirectional Hover, Proof Highlights, Equality Ticks & Ancestor DAG
       ----------------------------------------------------------------------- */
    getElementsForRef(rawRef) {
      const parsed = parseGeometorRef(rawRef, this.graphicId);
      if (!parsed) return { primary: [], secondary: [], parsed: null };

      const rawMatches = [];
      parsed.keys.forEach((k) => {
        if (this.refIndex.has(k)) {
          this.refIndex.get(k).forEach((el) => rawMatches.push(el));
        }
      });

      const hasVisiblePrimary = rawMatches.some(
        (el) => !el.closest('[data-layer="highlights"], #highlights') && !el.classList.contains('geom-overlay')
      );
      const primary = new Set();
      rawMatches.forEach((el) => {
        if (
          hasVisiblePrimary &&
          (el.closest('[data-layer="highlights"], #highlights') || el.classList.contains('geom-overlay'))
        ) {
          const tag = (el.tagName || '').toLowerCase();
          const keep =
            tag === 'polygon' ||
            el.classList.contains('wedge') ||
            el.classList.contains('angle') ||
            el.classList.contains('geom-ang-arc') ||
            el.classList.contains('geom-polygon');
          if (!keep) return;
        }
        primary.add(el);
      });

      const secondary = new Set();
      if (parsed.type !== 'point' && parsed.pointKeys.length > 0) {
        parsed.pointKeys.forEach((pk) => {
          if (this.refIndex.has(pk)) {
            this.refIndex.get(pk).forEach((el) => {
              if (!primary.has(el) && !el.closest('[data-layer="highlights"], #highlights')) {
                secondary.add(el);
              }
            });
          }
        });
      }

      return {
        primary: Array.from(primary),
        secondary: Array.from(secondary),
        parsed,
      };
    }

    setAncestorsOnHover(enabled) {
      this.ancestorsOnHover = Boolean(enabled);
      if (!this.ancestorsOnHover) {
        this._clearAncestorDim();
      }
    }

    _clearAncestorDim() {
      this.svg.querySelectorAll('.geom-ancestor-dim').forEach((el) => {
        el.classList.remove('geom-ancestor-dim');
      });
    }

    setElementHover(id, hoverState, { fromStep = false } = {}) {
      const elData = this.dataById.get(id);
      const svgEl = this.elById.get(id);
      const action = hoverState ? 'add' : 'remove';

      if (fromStep) {
        if (hoverState) this.activeStepIds.add(id);
        else this.activeStepIds.delete(id);
      } else {
        if (hoverState) this.activeHoverIds.add(id);
        else this.activeHoverIds.delete(id);
      }

      if (this.ancestorsOnHover && elData) {
        if (hoverState) {
          const keep = new Set(flattenAncestors(elData.ancestors));
          keep.add(id);
          this.elById.forEach((node, nodeId) => {
            node.classList.toggle('geom-ancestor-dim', !keep.has(nodeId));
          });
          this.labelById.forEach((lbl, ptId) => {
            lbl.classList.toggle('geom-ancestor-dim', !keep.has(ptId));
          });
        } else {
          this._clearAncestorDim();
        }
      }

      if (svgEl) {
        svgEl.classList[action]('hover');
        svgEl.classList[action]('hover-target');
        if (elData && ['polygon', 'segment', 'section', 'chain'].includes(elData.type)) {
          this._applyGraphicMarkers(svgEl, elData, hoverState);
        }
      }

      const hl = this.highlightById.get(id);
      if (hl) {
        hl.style.display = hoverState ? 'inline' : 'none';
      }

      const isGolden = Boolean(elData && Array.isArray(elData.classes) && elData.classes.includes('golden'));
      const setLabel = (ptId) => {
        const lbl = this.labelById.get(ptId);
        if (!lbl) return;
        lbl.classList[action]('hover-label');
        if (hoverState && isGolden) lbl.classList.add('golden-label');
        else if (!hoverState) lbl.classList.remove('golden-label');
      };
      const setRing = (ptId, variant = '') => {
        const ring = this.highlightById.get(ptId);
        if (!ring) return;
        ring.classList.remove('golden', 'section-ring', 'segment-ring');
        if (hoverState) {
          if (variant) ring.classList.add(variant);
          ring.style.display = 'inline';
        } else {
          ring.style.display = 'none';
        }
      };

      if (elData && elData.type === 'point') {
        setLabel(id);
        setRing(id, isGolden ? 'golden' : '');
      }

      let relatedPoints = [];
      if (elData) {
        if (elData.type === 'line') relatedPoints = [elData.pt1, elData.pt2];
        else if (elData.type === 'circle') relatedPoints = [elData.center, elData.radius_pt];
        else if (['section', 'segment', 'polygon', 'chain'].includes(elData.type) && Array.isArray(elData.points)) {
          relatedPoints = elData.points;
        } else if (elData.type === 'wedge') {
          relatedPoints = [elData.center, elData.radius_pt, elData.start_ray_pt, elData.end_ray_pt];
        }
      }

      const ringVariant = isGolden
        ? 'golden'
        : elData && elData.type === 'section'
          ? 'section-ring'
          : elData && elData.type === 'segment'
            ? 'segment-ring'
            : '';

      relatedPoints.forEach((ptId) => {
        if (!ptId) return;
        setLabel(ptId);
        if (!this.ancestorsOnHover && elData && ['line', 'circle'].includes(elData.type)) {
          this.setElementHover(ptId, hoverState, { fromStep });
        } else {
          setRing(ptId, ringVariant);
          if (!this.ancestorsOnHover) {
            const ptEl = this.elById.get(ptId);
            if (ptEl) {
              ptEl.classList[action]('hover');
              ptEl.classList[action]('hover-target');
            }
          }
        }
      });
    }

    clearStepHighlights() {
      Array.from(this.activeStepIds).forEach((id) => {
        this.setElementHover(id, false, { fromStep: true });
      });
      this.activeStepIds.clear();
    }

    highlightProofRefs(refs, { assert = false, coincide = false, tickNumber = 0 } = {}) {
      const list = Array.isArray(refs) ? refs : [refs];
      const hlLayer = this.layers.highlights || this.svg;
      const doc = this.svg.ownerDocument;
      const ringed = new Set();

      list.forEach((ref) => {
        const { primary, secondary } = this.getElementsForRef(ref);
        primary.forEach((el) => {
          if (assert || coincide) {
            el.classList.add('geom-assert-active');
            if (coincide) el.classList.add('geom-coincide-active');
          } else {
            if (el.classList.contains('geom-ang-arc')) return;
            el.classList.add('geom-highlight-active');
          }
          if (tickNumber >= 1 && tickNumber <= 3 && (el.tagName || '').toLowerCase() === 'path') {
            el.setAttribute('marker-mid', this.markerUrl(`tick-${tickNumber}`));
            el.setAttribute('data-geom-tick-applied', '1');
          }
          if (coincide && (el.tagName || '').toLowerCase() === 'circle' && !ringed.has(el)) {
            ringed.add(el);
            const ring = doc.createElementNS(SVG_NS, 'circle');
            const r = parseFloat(el.getAttribute('r') || '3.5');
            ring.setAttribute('cx', el.getAttribute('cx') || '0');
            ring.setAttribute('cy', el.getAttribute('cy') || '0');
            ring.setAttribute('r', fmtNum(r + (this.coordMode === 'math' ? 4 * this.getUnitsPerPixel() : 4)));
            ring.setAttribute('class', 'geom-coincide-ring geom-coincide-ring-inner');
            hlLayer.appendChild(ring);
          }
          this.activeProofEls.add(el);
        });
        secondary.forEach((el) => {
          el.classList.add(assert || coincide ? 'geom-assert-secondary' : 'geom-highlight-secondary');
          if (coincide) el.classList.add('geom-coincide-secondary');
          this.activeProofEls.add(el);
        });
      });
    }

    clearProofHighlights() {
      this.activeProofEls.forEach((el) => {
        el.classList.remove(
          'geom-highlight-active',
          'geom-highlight-secondary',
          'geom-assert-active',
          'geom-assert-secondary',
          'geom-coincide-active',
          'geom-coincide-secondary'
        );
        if (el.hasAttribute('data-geom-tick-applied')) {
          el.removeAttribute('marker-mid');
          el.removeAttribute('data-geom-tick-applied');
        }
      });
      this.activeProofEls.clear();
      this.svg.querySelectorAll('.geom-coincide-ring').forEach((r) => r.remove());
    }

    /* -----------------------------------------------------------------------
       Visibility, Theme & Optional Toolbar Chrome
       ----------------------------------------------------------------------- */
    setTheme(theme) {
      if (!this.svg) return;
      if (theme) {
        this.svg.setAttribute('data-geom-theme', theme);
      } else {
        this.svg.removeAttribute('data-geom-theme');
      }
      this.svg.classList.toggle('light-theme', theme === 'light');
      // Refresh golden markers when theme flips
      if (this.modelData && Array.isArray(this.modelData.elements)) {
        this.modelData.elements.forEach((el) => {
          if (['polygon', 'segment', 'section', 'chain'].includes(el.type)) {
            const node = this.elById.get(el.ID);
            if (node) this._applyGraphicMarkers(node, el, node.classList.contains('hover'));
          }
        });
      }
    }

    setLabelsVisible(visible) {
      this.svg.classList.toggle('hide-labels', !visible);
      this._syncToolbarState();
    }

    setGuidesVisible(visible) {
      this.svg.classList.toggle('hide-guides', !visible);
      this._syncToolbarState();
    }

    setCategoryHidden(category, hidden) {
      this.svg.classList.toggle(`hide-${category}`, Boolean(hidden));
    }

    setSelectedPoints(pointIds) {
      this.selectedPointIds = new Set(pointIds || []);
      if (this.layers.points) {
        this.layers.points.querySelectorAll('circle').forEach((pt) => {
          const id = pt.getAttribute('data-id') || pt.id;
          pt.classList.toggle('selected', this.selectedPointIds.has(id));
        });
      }
    }

    ensureToolbar() {
      if (!this.container || this.container === this.svg || this.toolbarEl) return;
      const doc = this.container.ownerDocument;
      const bar = doc.createElement('div');
      bar.className = 'geometor-stage-toolbar';
      const buttons = [
        { act: 'zoom-in', label: '+', title: 'Zoom In' },
        { act: 'zoom-out', label: '−', title: 'Zoom Out' },
        { act: 'fit', label: '⟲ Fit', title: 'Reset / Fit View (f)' },
        { act: 'labels', label: 'Labels', title: 'Toggle Labels (L)' },
        { act: 'fullscreen', label: '⛶', title: 'Fullscreen (F)' },
      ];
      buttons.forEach((b) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'geometor-stage-btn';
        btn.dataset.action = b.act;
        btn.textContent = b.label;
        btn.title = b.title;
        bar.appendChild(btn);
      });
      bar.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const act = btn.dataset.action;
        if (act === 'zoom-in') this.zoomBy(1 / 1.25);
        else if (act === 'zoom-out') this.zoomBy(1.25);
        else if (act === 'fit') this.fit();
        else if (act === 'labels') this.setLabelsVisible(this.svg.classList.contains('hide-labels'));
        else if (act === 'fullscreen') this.toggleFullscreen();
      });
      this.container.appendChild(bar);
      this.toolbarEl = bar;
      this._syncToolbarState();
    }

    isFullscreen() {
      return Boolean(
        this.container &&
          (document.fullscreenElement === this.container ||
            this.container.classList.contains('is-fullscreen'))
      );
    }

    _syncToolbarState() {
      if (!this.toolbarEl || !this.svg) return;
      const lblBtn = this.toolbarEl.querySelector('[data-action="labels"]');
      if (lblBtn) lblBtn.classList.toggle('is-active', !this.svg.classList.contains('hide-labels'));
      const fsBtn = this.toolbarEl.querySelector('[data-action="fullscreen"]');
      if (fsBtn) {
        const isFs = this.isFullscreen();
        fsBtn.classList.toggle('is-active', isFs);
        fsBtn.textContent = isFs ? '✕' : '⛶';
      }
    }

    async toggleFullscreen() {
      if (!this.container || this.container === this.svg) return;
      if (document.fullscreenElement === this.container) {
        await document.exitFullscreen();
        this.container.classList.remove('is-fullscreen');
      } else if (typeof this.container.requestFullscreen === 'function') {
        try {
          await this.container.requestFullscreen();
        } catch (_) {
          this.container.classList.toggle('is-fullscreen');
        }
      } else {
        this.container.classList.toggle('is-fullscreen');
      }
      this._syncToolbarState();
      this.scheduleRender();
    }

    /* -----------------------------------------------------------------------
       Pointer, Wheel & Canvas Interaction Events
       ----------------------------------------------------------------------- */
    _bindViewportEvents() {
      if (!this.svg || this.options.headless) return;

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
        this.resizeObserver.observe(this.svg);
      }

      this._boundWindowResize = () => this.scheduleRender();
      globalScope.addEventListener('resize', this._boundWindowResize);
      this._boundFullscreenChange = () => {
        this._syncToolbarState();
        this.scheduleRender();
      };
      document.addEventListener('fullscreenchange', this._boundFullscreenChange);

      if (this.options.interactivePanZoom) {
        this.svg.addEventListener(
          'wheel',
          (ev) => {
            if (
              this.options.wheelRequiresModifier &&
              !ev.ctrlKey &&
              !ev.metaKey &&
              !this.isFullscreen()
            ) {
              return;
            }
            ev.preventDefault();
            const factor = ev.deltaY > 0 ? 1.12 : 1 / 1.12;
            this.zoomBy(factor, ev.clientX, ev.clientY);
          },
          { passive: false }
        );

        let startX = 0;
        let startY = 0;
        let startVb = null;
        let capturedId = null;

        this.svg.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0) return;
          this.isPanning = true;
          this.didDrag = false;
          startX = ev.clientX;
          startY = ev.clientY;
          startVb = [...this.currentViewBox];
          capturedId = null;
        });

        this.svg.addEventListener('pointermove', (ev) => {
          if (!this.isPanning || !startVb) return;
          const dxPx = ev.clientX - startX;
          const dyPx = ev.clientY - startY;
          if (!this.didDrag && Math.hypot(dxPx, dyPx) > 3) {
            this.didDrag = true;
            this.svg.classList.add('is-panning');
            if (typeof this.svg.setPointerCapture === 'function') {
              try {
                this.svg.setPointerCapture(ev.pointerId);
                capturedId = ev.pointerId;
              } catch (_) {}
            }
          }
          if (!this.didDrag) return;
          const upp = this.getUnitsPerPixel();
          this.setViewBox([startVb[0] - dxPx * upp, startVb[1] - dyPx * upp, startVb[2], startVb[3]]);
        });

        const endPan = (ev) => {
          if (!this.isPanning) return;
          this.isPanning = false;
          startVb = null;
          this.svg.classList.remove('is-panning');
          if (
            capturedId !== null &&
            ev &&
            typeof this.svg.hasPointerCapture === 'function' &&
            this.svg.hasPointerCapture(capturedId)
          ) {
            try {
              this.svg.releasePointerCapture(capturedId);
            } catch (_) {}
          }
          capturedId = null;
        };
        this.svg.addEventListener('pointerup', endPan);
        this.svg.addEventListener('pointercancel', endPan);
      }

      if (this.options.delegateHover) {
        // Scoped hover & click delegation inside THIS SVG instance
        this.svg.addEventListener('mouseover', (ev) => {
          const target = ev.target;
          if (!target || target.namespaceURI !== SVG_NS) return;
          const tag = (target.tagName || '').toLowerCase();
          if (!['circle', 'line', 'polyline', 'polygon', 'path'].includes(tag)) return;
          const id = target.getAttribute('data-id') || target.id;
          if (!id || !this.elById.has(id)) return;

          if (target.parentElement && target.parentElement.lastChild !== target) {
            target.parentElement.appendChild(target);
          }
          this.setElementHover(id, true);
          if (typeof this.options.onHover === 'function') {
            this.options.onHover(id, this.dataById.get(id) || null, target, ev);
          }
        });

        this.svg.addEventListener('mouseout', (ev) => {
          const target = ev.target;
          if (!target || target.namespaceURI !== SVG_NS) return;
          const id = target.getAttribute('data-id') || target.id;
          if (!id || !this.elById.has(id)) return;
          this.setElementHover(id, false);
          if (typeof this.options.onHoverEnd === 'function') {
            this.options.onHoverEnd(id, this.dataById.get(id) || null, target, ev);
          }
        });
      }

      this.svg.addEventListener('click', (ev) => {
        if (this.didDrag) {
          this.didDrag = false;
          return;
        }
        const target = ev.target;
        if (!target || target.namespaceURI !== SVG_NS) return;
        const id = target.getAttribute('data-id') || target.id;
        if (!id || !this.elById.has(id)) return;
        if (target.classList.contains('point') && typeof this.options.onPointClick === 'function') {
          this.options.onPointClick(id, this.dataById.get(id) || null, target, ev);
        }
        if (typeof this.options.onElementClick === 'function') {
          this.options.onElementClick(id, this.dataById.get(id) || null, target, ev);
        }
      });
    }

    /* -----------------------------------------------------------------------
       Clean Standalone Export (SVG / Print HTML / Animated SVG)
       ----------------------------------------------------------------------- */
    async _fetchSvgStylesheetText() {
      let css = '';
      const links = document.querySelectorAll('link[rel="stylesheet"]');
      for (const link of links) {
        if (link.href && (link.href.includes('geometor-svg.css') || link.href.includes('svg.css'))) {
          try {
            const resp = await fetch(link.href);
            if (resp.ok) css += `\n/* ${link.href} */\n` + (await resp.text());
          } catch (_) {}
        }
      }
      return css;
    }

    async buildExportContent(options = {}) {
      const cloned = this.svg.cloneNode(true);
      const doc = this.svg.ownerDocument;
      let cssContent = await this._fetchSvgStylesheetText();

      // Fix: read theme from SVG element, not document.body
      const activeTheme =
        options.theme ||
        this.svg.getAttribute('data-geom-theme') ||
        (this.svg.classList.contains('light-theme') ? 'light' : 'dark');

      cloned.setAttribute('data-geom-theme', activeTheme);
      cloned.classList.toggle('light-theme', activeTheme === 'light');

      if (options.output === 'print') {
        const vb = parseViewBoxStr(this.svg.getAttribute('viewBox')) || this.currentViewBox;
        const strokeWidth = vb[2] / 800;

        if (options.format !== 'html' && options.sheet_size) {
          const [w, h] = options.sheet_size.split('x').map(Number);
          cloned.setAttribute('width', `${w}in`);
          cloned.setAttribute('height', `${h}in`);
          const sheetRatio = w / h;
          const curRatio = vb[2] / vb[3];
          let nW = vb[2];
          let nH = vb[3];
          let nX = vb[0];
          let nY = vb[1];
          if (curRatio > sheetRatio) {
            nH = vb[2] / sheetRatio;
            nY = vb[1] - (nH - vb[3]) / 2;
          } else {
            nW = vb[3] * sheetRatio;
            nX = vb[0] - (nW - vb[2]) / 2;
          }
          cloned.setAttribute('viewBox', `${nX} ${nY} ${nW} ${nH}`);
        }

        const printCss = `
          * { vector-effect: none !important; }
          line, circle, polyline, path, polygon { stroke-width: ${strokeWidth}px !important; }
          [data-layer="points"] circle, #points circle { r: ${strokeWidth * 3}px !important; stroke-width: ${strokeWidth}px !important; }
        `;
        cssContent += `\n@media print { ${printCss} }\n${options.format === 'svg' ? printCss : ''}`;
      }

      if (options.animated) {
        cssContent += `
          [data-layer="points"] > *, [data-layer="elements"] > *, [data-layer="graphics"] > *, [data-layer="labels"] > * {
            opacity: 0;
            transition: opacity 0.35s ease;
          }
        `;
      }

      // Fix: use SVG_NS for <style> and <script> inside SVG XML
      const styleEl = doc.createElementNS(SVG_NS, 'style');
      styleEl.textContent = cssContent;
      cloned.insertBefore(styleEl, cloned.firstChild);

      if (options.animated) {
        const seq = (this.modelData && Array.isArray(this.modelData.elements)
          ? this.modelData.elements.map((e) => e.ID)
          : Array.from(this.elById.keys()));

        const scriptEl = doc.createElementNS(SVG_NS, 'script');
        scriptEl.textContent = `
          (function() {
            const seq = ${JSON.stringify(seq)};
            const svg = document.currentScript ? document.currentScript.closest('svg') : document.querySelector('svg');
            let idx = 0, playing = true, timer = null;
            function findById(id) {
              return svg.querySelector('[data-id="' + CSS.escape(id) + '"]') || document.getElementById(id);
            }
            function findLabel(id) {
              return svg.querySelector('[data-point-id="' + CSS.escape(id) + '"]') || document.getElementById('label-' + id);
            }
            function reset() {
              seq.forEach((id) => {
                const el = findById(id); if (el) el.style.opacity = '0';
                const lb = findLabel(id); if (lb) lb.style.opacity = '0';
              });
            }
            function step() {
              if (!playing) return;
              if (idx < seq.length) {
                const id = seq[idx++];
                const el = findById(id); if (el) el.style.opacity = '1';
                const lb = findLabel(id); if (lb) lb.style.opacity = '1';
                timer = setTimeout(step, 260);
              } else {
                playing = false;
              }
            }
            reset();
            svg.addEventListener('click', () => {
              playing = !playing;
              if (playing) {
                if (idx >= seq.length) { idx = 0; reset(); }
                step();
              } else {
                clearTimeout(timer);
              }
            });
            setTimeout(step, 600);
          })();
        `;
        cloned.appendChild(scriptEl);
      }

      const serializer = new XMLSerializer();
      let svgString = serializer.serializeToString(cloned);

      if (options.format === 'html') {
        let pageCss = `
          body { margin: 0; padding: 0; background-color: ${activeTheme === 'dark' ? '#121212' : '#ffffff'}; }
          svg { display: block; width: 100%; height: 100vh; overflow: visible; }
        `;
        if (options.sheet_size) {
          const [w, h] = options.sheet_size.split('x');
          pageCss += `
            @page { size: ${w}in ${h}in; margin: 0; }
            body { width: ${w}in; height: ${h}in; }
            svg { height: 100%; }
          `;
        }
        return {
          ext: 'html',
          mime: 'text/html',
          content: `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n<title>GEOMETOR Export</title>\n<style>${pageCss}</style>\n</head>\n<body>\n${svgString}\n</body>\n</html>`,
        };
      }

      if (!svgString.startsWith('<?xml')) {
        svgString = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n' + svgString;
      }
      return { ext: 'svg', mime: 'image/svg+xml', content: svgString };
    }

    async downloadExport(options = {}, baseName = 'model') {
      const { ext, mime, content } = await this.buildExportContent(options);
      let name = String(baseName || 'model').replace(/\.[^.]+$/, '');
      if (options.animated) name += '-animated';
      if (options.output === 'print') name += '-print';
      if (options.theme === 'light') name += '-light';
      name += `.${ext}`;

      const blob = new Blob([content], { type: `${mime};charset=utf-8` });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      globalScope.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    destroy() {
      this.animator.destroy();
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this._boundWindowResize) globalScope.removeEventListener('resize', this._boundWindowResize);
      if (this._boundFullscreenChange) {
        document.removeEventListener('fullscreenchange', this._boundFullscreenChange);
      }
    }
  }

  /**
   * Ensure equality tick markers, 3-vertex midpoint segment paths, and open
   * 3-vertex `.geom-ang-arc` overlays exist inside an arbitrary SVG element.
   */
  function ensureTickInfrastructure(svg, { markerPrefixes = ['geom'] } = {}) {
    if (!svg) return null;
    const doc = svg.ownerDocument;
    let defs = svg.querySelector('defs');
    if (!defs) {
      defs = doc.createElementNS(SVG_NS, 'defs');
      const styleEl = svg.querySelector('style');
      if (styleEl && styleEl.nextSibling) {
        svg.insertBefore(defs, styleEl.nextSibling);
      } else {
        svg.insertBefore(defs, svg.firstChild);
      }
    }

    const tickSpecs = [
      { num: 1, xs: [0] },
      { num: 2, xs: [-1.8, 1.8] },
      { num: 3, xs: [-3.2, 0, 3.2] },
    ];
    const prefixes = Array.from(new Set(markerPrefixes.filter(Boolean)));
    prefixes.forEach((prefix) => {
      tickSpecs.forEach((spec) => {
        const id = `${prefix}-tick-${spec.num}`;
        if (!defs.querySelector(`#${CSS.escape(id)}`)) {
          const marker = doc.createElementNS(SVG_NS, 'marker');
          marker.setAttribute('id', id);
          marker.setAttribute('viewBox', '-6 -6 12 12');
          marker.setAttribute('refX', '0');
          marker.setAttribute('refY', '0');
          marker.setAttribute('markerWidth', '12');
          marker.setAttribute('markerHeight', '12');
          marker.setAttribute('markerUnits', 'userSpaceOnUse');
          marker.setAttribute('orient', 'auto');
          marker.setAttribute('data-geom-tick-marker', '1');
          spec.xs.forEach((xVal) => {
            const line = doc.createElementNS(SVG_NS, 'line');
            line.setAttribute('x1', String(xVal));
            line.setAttribute('y1', '-4.5');
            line.setAttribute('x2', String(xVal));
            line.setAttribute('y2', '4.5');
            line.setAttribute('class', 'geom-tick-mark');
            marker.appendChild(line);
          });
          defs.appendChild(marker);
        }
      });
    });

    // Convert non-infinite <line> elements outside <defs> into 3-vertex <path> elements
    Array.from(svg.querySelectorAll('line')).forEach((lineEl) => {
      if (lineEl.closest('defs')) return;
      if (lineEl.hasAttribute('data-line-p0') || lineEl.classList.contains('line')) return;
      const x1 = parseFloat(lineEl.getAttribute('x1') || '0');
      const y1 = parseFloat(lineEl.getAttribute('y1') || '0');
      const x2 = parseFloat(lineEl.getAttribute('x2') || '0');
      const y2 = parseFloat(lineEl.getAttribute('y2') || '0');
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const pathEl = doc.createElementNS(SVG_NS, 'path');
      Array.from(lineEl.attributes).forEach((attr) => {
        if (!['x1', 'y1', 'x2', 'y2'].includes(attr.name)) {
          pathEl.setAttribute(attr.name, attr.value);
        }
      });
      pathEl.setAttribute(
        'd',
        `M ${fmtNum(x1)} ${fmtNum(y1)} L ${fmtNum(mx)} ${fmtNum(my)} L ${fmtNum(x2)} ${fmtNum(y2)}`
      );
      lineEl.replaceWith(pathEl);
    });

    // Upgrade 2-vertex straight <path d="M x1 y1 L x2 y2"> into 3-vertex midpoint path
    Array.from(svg.querySelectorAll('path')).forEach((pEl) => {
      if (pEl.closest('defs')) return;
      const d = (pEl.getAttribute('d') || '').trim();
      const m = d.match(
        /^M\s*([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)\s*L\s*([+-]?\d+(?:\.\d+)?)\s*[,\s]\s*([+-]?\d+(?:\.\d+)?)$/
      );
      if (m) {
        const x1 = parseFloat(m[1]);
        const y1 = parseFloat(m[2]);
        const x2 = parseFloat(m[3]);
        const y2 = parseFloat(m[4]);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        pEl.setAttribute(
          'd',
          `M ${fmtNum(x1)} ${fmtNum(y1)} L ${fmtNum(mx)} ${fmtNum(my)} L ${fmtNum(x2)} ${fmtNum(y2)}`
        );
      }
    });

    // Synthesize companion .geom-ang-arc paths for closed angle wedges
    const hlLayer =
      svg.querySelector('[data-layer="highlights"], #highlights') ||
      svg.querySelector('[data-layer="graphics"], #graphics') ||
      svg;
    const existingArcRefs = new Set(
      Array.from(svg.querySelectorAll('path.geom-ang-arc')).map((el) =>
        (el.getAttribute('data-ref') || '').trim()
      )
    );
    Array.from(svg.querySelectorAll('path.wedge, path.angle')).forEach((wEl) => {
      const ref = (wEl.getAttribute('data-ref') || '').trim();
      if (!ref || existingArcRefs.has(ref)) return;
      const arcD = wedgeToMidArcPath(wEl.getAttribute('d') || '');
      if (!arcD) return;
      const arcEl = doc.createElementNS(SVG_NS, 'path');
      const wId = wEl.getAttribute('id') || '';
      if (wId) arcEl.setAttribute('id', wId.replace(/^(el|hl)-ang-/, 'hl-arc-'));
      arcEl.setAttribute('data-ref', ref);
      const aliases = wEl.getAttribute('data-aliases');
      if (aliases) arcEl.setAttribute('data-aliases', aliases);
      arcEl.setAttribute('d', arcD);
      arcEl.setAttribute('class', 'geom-ang-arc geom-overlay');
      hlLayer.appendChild(arcEl);
      existingArcRefs.add(ref);
    });

    return defs;
  }

  /**
   * Spawn a concentric coincidence ring around a point `<circle>` element.
   */
  function addCoincideRing(ptCircle, { coordMode = 'pixel', unitsPerPixel = 1 } = {}) {
    if (!ptCircle || !ptCircle.ownerSVGElement) return null;
    const svg = ptCircle.ownerSVGElement;
    const cx = ptCircle.getAttribute('cx');
    const cy = ptCircle.getAttribute('cy');
    if (cx === null || cy === null) return null;
    const baseR = parseFloat(ptCircle.getAttribute('r') || '3.5');
    const offset = coordMode === 'math' ? 4.0 * unitsPerPixel : 4.0;
    const parent =
      svg.querySelector('[data-layer="highlights"], #highlights') ||
      svg.querySelector('[data-layer="graphics"], #graphics') ||
      svg;
    const ring = svg.ownerDocument.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('cx', cx);
    ring.setAttribute('cy', cy);
    ring.setAttribute('r', fmtNum(baseR + offset));
    ring.setAttribute('class', 'geom-coincide-ring geom-coincide-ring-inner');
    parent.appendChild(ring);
    return ring;
  }

  function clearCoincideRings(root) {
    if (!root) return;
    root.querySelectorAll('.geom-coincide-ring').forEach((r) => r.remove());
  }

  globalScope.GeometorStage = GeometorStage;
  globalScope.GeometorAnimator = GeometorAnimator;
  globalScope.GeometorStageUtils = {
    SVG_NS,
    fmtNum,
    parseViewBoxStr,
    clipInfiniteLineToBox,
    wedgeToMidArcPath,
    populateLabelText,
    parseGeometorRef,
    evaluatePolynomial,
    flattenAncestors,
    ensureTickInfrastructure,
    addCoincideRing,
    clearCoincideRings,
  };
})(typeof window !== 'undefined' ? window : globalThis);
