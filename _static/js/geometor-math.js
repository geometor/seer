/**
 * GEOMETOR Canonical MathJax v4 Configuration & Dynamic Typeset Helper
 *
 * Mirrors photon-platform/publish `global_conf.py` (`mathjax4_config`) so every
 * persistent equation across Explorer, Sphinx Book Codices, Folio Review, ETC,
 * and Levels provides uniform Click-to-Zoom (200%), collapsible expressions,
 * and clean inline/display linebreaks.
 */
(function (globalScope) {
  'use strict';

  if (globalScope.GeometorMath) {
    return;
  }

  const MATHJAX_CDN_URL = 'https://cdn.jsdelivr.net/npm/mathjax@4/tex-mml-chtml.js';

  const GEOMETOR_MATHJAX_CONFIG = {
    tex: {
      inlineMath: [
        ['\\(', '\\)'],
        ['$', '$'],
      ],
      displayMath: [
        ['\\[', '\\]'],
        ['$$', '$$'],
      ],
    },
    options: {
      ignoreHtmlClass: '.*|etc-lazy-math',
      processHtmlClass: 'math|arithmatex',
      enableComplexity: true,
      makeCollapsible: true,
      menuOptions: {
        settings: {
          zoom: 'Click',
          zscale: '200%',
          collapsible: true,
          enrich: true,
          speech: false,
          braille: false,
          assistiveMml: false,
        },
      },
    },
    output: {
      displayOverflow: 'linebreak',
      linebreaks: {
        inline: true,
      },
    },
  };

  let loadPromise = null;
  let typesetQueue = Promise.resolve();

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function applyDefaultMathJaxConfig() {
    if (!globalScope.MathJax) {
      globalScope.MathJax = JSON.parse(JSON.stringify(GEOMETOR_MATHJAX_CONFIG));
      return;
    }
    // If MathJax is only a pre-boot config object (not yet loaded), ensure zoom settings are present.
    if (typeof globalScope.MathJax.typesetPromise !== 'function') {
      globalScope.MathJax.tex = Object.assign(
        {},
        GEOMETOR_MATHJAX_CONFIG.tex,
        globalScope.MathJax.tex || {}
      );
      const existingOpts = globalScope.MathJax.options || {};
      const existingMenu = existingOpts.menuOptions || {};
      const existingSettings = existingMenu.settings || {};
      globalScope.MathJax.options = Object.assign({}, GEOMETOR_MATHJAX_CONFIG.options, existingOpts, {
        menuOptions: Object.assign({}, GEOMETOR_MATHJAX_CONFIG.options.menuOptions, existingMenu, {
          settings: Object.assign(
            {},
            GEOMETOR_MATHJAX_CONFIG.options.menuOptions.settings,
            existingSettings
          ),
        }),
      });
      globalScope.MathJax.output = Object.assign(
        {},
        GEOMETOR_MATHJAX_CONFIG.output,
        globalScope.MathJax.output || {}
      );
    }
  }

  function ensureMathJax() {
    if (globalScope.MathJax && typeof globalScope.MathJax.typesetPromise === 'function') {
      const startup = globalScope.MathJax.startup && globalScope.MathJax.startup.promise;
      return startup ? Promise.resolve(startup) : Promise.resolve();
    }
    if (loadPromise) return loadPromise;

    applyDefaultMathJaxConfig();

    const doc = globalScope.document;
    if (!doc) return Promise.resolve();

    const existingScript = doc.querySelector('script[src*="mathjax"]');
    if (existingScript) {
      loadPromise = new Promise((resolve) => {
        let attempts = 0;
        const poll = () => {
          attempts += 1;
          if (globalScope.MathJax && typeof globalScope.MathJax.typesetPromise === 'function') {
            const startup = globalScope.MathJax.startup && globalScope.MathJax.startup.promise;
            Promise.resolve(startup).then(resolve, resolve);
          } else if (attempts > 120) {
            resolve();
          } else {
            globalScope.setTimeout(poll, 50);
          }
        };
        poll();
      });
      return loadPromise;
    }

    loadPromise = new Promise((resolve) => {
      const script = doc.createElement('script');
      script.src = MATHJAX_CDN_URL;
      script.async = true;
      script.onload = () => {
        const startup = globalScope.MathJax && globalScope.MathJax.startup && globalScope.MathJax.startup.promise;
        Promise.resolve(startup).then(resolve, resolve);
      };
      script.onerror = () => resolve();
      doc.head.appendChild(script);
    });
    return loadPromise;
  }

  /**
   * Format a LaTeX expression as a Sphinx/MathJax-compatible inline span.
   */
  function formatTexInline(latex) {
    if (latex == null || latex === '') return '';
    return `<span class="math notranslate nohighlight">\\(${escapeHtml(latex)}\\)</span>`;
  }

  /**
   * Format a LaTeX expression as a display math block.
   */
  function formatTexDisplay(latex) {
    if (latex == null || latex === '') return '';
    return `<div class="math notranslate nohighlight">\\[${escapeHtml(latex)}\\]</div>`;
  }

  /**
   * Populate an element with inline LaTeX markup (call typesetMath afterwards).
   */
  function setTexInline(el, latex) {
    if (!el) return;
    el.classList.add('math', 'notranslate', 'nohighlight');
    el.textContent = latex ? `\\(${latex}\\)` : '';
  }

  /**
   * Serialize MathJax v4 typesetPromise calls so rapid DOM mutations never race.
   */
  function typesetMath(elements) {
    const list = Array.isArray(elements)
      ? elements.filter((el) => el && el.isConnected)
      : elements && elements.isConnected
        ? [elements]
        : [];
    if (list.length === 0) return Promise.resolve();

    typesetQueue = typesetQueue
      .then(() => ensureMathJax())
      .then(() => {
        const live = list.filter((el) => el && el.isConnected);
        if (live.length === 0) return;
        const mj = globalScope.MathJax;
        if (!mj || typeof mj.typesetPromise !== 'function') return;
        if (typeof mj.typesetClear === 'function') {
          try {
            mj.typesetClear(live);
          } catch (_) {}
        }
        return mj.typesetPromise(live);
      })
      .catch((err) => {
        if (globalScope.console && typeof globalScope.console.warn === 'function') {
          globalScope.console.warn('GeometorMath typeset error:', err);
        }
      });

    return typesetQueue;
  }

  // Configure window.MathJax immediately when loaded before MathJax CDN script.
  applyDefaultMathJaxConfig();

  globalScope.GeometorMath = {
    MATHJAX_CDN_URL,
    GEOMETOR_MATHJAX_CONFIG,
    applyDefaultMathJaxConfig,
    ensureMathJax,
    formatTexInline,
    formatTexDisplay,
    setTexInline,
    typesetMath,
  };
})(typeof window !== 'undefined' ? window : globalThis);
