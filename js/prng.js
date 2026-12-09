(function (root) {
  'use strict';

  /**
   * Hash an integer or arbitrary string seed into a non-zero 32-bit unsigned integer.
   */
  function fnv1a(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) {
      return (Math.floor(seed) >>> 0) || 1;
    }
    var s = String(seed == null ? '2026' : seed);
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  /**
   * Create a deterministic seeded PRNG (Mulberry32).
   */
  function createPRNG(seed) {
    var state = fnv1a(seed);

    function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    function int(minInclusive, maxInclusive) {
      if (maxInclusive <= minInclusive) return minInclusive;
      return minInclusive + Math.floor(next() * (maxInclusive - minInclusive + 1));
    }

    function choice(arr) {
      if (!arr || !arr.length) return undefined;
      return arr[Math.floor(next() * arr.length)];
    }

    function shuffle(arr) {
      var copy = arr.slice();
      for (var i = copy.length - 1; i > 0; i--) {
        var j = Math.floor(next() * (i + 1));
        var tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
      return copy;
    }

    var spare = null;
    function normal(mean, sd) {
      var m = mean === undefined ? 0 : mean;
      var s = sd === undefined ? 1 : sd;
      if (spare !== null) {
        var val = spare;
        spare = null;
        return m + s * val;
      }
      var u1 = Math.max(next(), 1e-12);
      var u2 = next();
      var mag = Math.sqrt(-2.0 * Math.log(u1));
      var z0 = mag * Math.cos(2.0 * Math.PI * u2);
      spare = mag * Math.sin(2.0 * Math.PI * u2);
      return m + s * z0;
    }

    return {
      seed: state,
      next: next,
      int: int,
      choice: choice,
      shuffle: shuffle,
      normal: normal
    };
  }

  /**
   * Standard normal cumulative distribution function (Abramowitz & Stegun 7.1.26).
   */
  function normCdf(z) {
    var sign = z < 0 ? -1 : 1;
    var x = Math.abs(z) / Math.SQRT2;
    var t = 1.0 / (1.0 + 0.3275911 * x);
    var poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    var erf = 1.0 - poly * Math.exp(-x * x);
    return 0.5 * (1.0 + sign * erf);
  }

  /**
   * Inverse standard normal CDF (Acklam's rational approximation).
   */
  function normInv(p) {
    var clamped = Math.min(Math.max(p, 1e-12), 1 - 1e-12);
    var a1 = -39.69683028665376, a2 = 220.9460984245205, a3 = -275.9285104469687;
    var a4 = 138.3577518672690, a5 = -30.66479806614716, a6 = 2.506628277459239;
    var b1 = -54.47609879822406, b2 = 161.5858368580409, b3 = -155.6989798598866;
    var b4 = 66.80131188771972, b5 = -13.28068155288572;
    var c1 = -0.007784894002430293, c2 = -0.3223964580411365, c3 = -2.400758277161838;
    var c4 = -2.549732539343734, c5 = 4.374664141464968, c6 = 2.938163982698783;
    var d1 = 0.007784695709041462, d2 = 0.3224671290700398, d3 = 2.445134137142996;
    var d4 = 3.754408661907416;

    var pLow = 0.02425;
    var pHigh = 1 - pLow;
    var q, r;

    if (clamped < pLow) {
      q = Math.sqrt(-2 * Math.log(clamped));
      return (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
             ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
    }
    if (clamped <= pHigh) {
      q = clamped - 0.5;
      r = q * q;
      return (((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q /
             (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
    }
    q = Math.sqrt(-2 * Math.log(1 - clamped));
    return -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
             ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }

  var api = {
    fnv1a: fnv1a,
    createPRNG: createPRNG,
    normCdf: normCdf,
    normInv: normInv
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.PRNG = api;
})(typeof window !== 'undefined' ? window : globalThis);
