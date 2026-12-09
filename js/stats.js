(function (root) {
  'use strict';

  function isNullish(v) {
    return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
  }

  function quantileSorted(sorted, q) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return sorted[0];
    var pos = q * (sorted.length - 1);
    var lo = Math.floor(pos);
    var hi = Math.min(sorted.length - 1, lo + 1);
    var frac = pos - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  }

  function summarizeNumeric(values, totalN) {
    var nums = [];
    var miss = 0;
    for (var i = 0; i < values.length; i++) {
      if (isNullish(values[i])) miss++;
      else nums.push(Number(values[i]));
    }
    var missPct = totalN > 0 ? (miss / totalN) * 100 : 0;
    if (!nums.length) {
      return { n: 0, miss: miss, missPct: missPct, mean: null, sd: null, median: null, q1: null, q3: null, min: null, max: null };
    }
    var sorted = nums.slice().sort(function (a, b) { return a - b; });
    var sum = 0;
    for (var j = 0; j < nums.length; j++) sum += nums[j];
    var mean = sum / nums.length;
    var ss = 0;
    for (var k = 0; k < nums.length; k++) {
      var d = nums[k] - mean;
      ss += d * d;
    }
    var sd = nums.length > 1 ? Math.sqrt(ss / (nums.length - 1)) : 0;
    return {
      n: nums.length,
      miss: miss,
      missPct: missPct,
      mean: mean,
      sd: sd,
      median: quantileSorted(sorted, 0.5),
      q1: quantileSorted(sorted, 0.25),
      q3: quantileSorted(sorted, 0.75),
      min: sorted[0],
      max: sorted[sorted.length - 1]
    };
  }

  function summarizeCategorical(values, totalN) {
    var counts = Object.create(null);
    var n = 0;
    var miss = 0;
    for (var i = 0; i < values.length; i++) {
      if (isNullish(values[i])) {
        miss++;
      } else {
        var key = String(values[i]);
        counts[key] = (counts[key] || 0) + 1;
        n++;
      }
    }
    var missPct = totalN > 0 ? (miss / totalN) * 100 : 0;
    var levels = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    var props = Object.create(null);
    for (var li = 0; li < levels.length; li++) {
      props[levels[li]] = n > 0 ? counts[levels[li]] / n : 0;
    }
    return {
      n: n,
      miss: miss,
      missPct: missPct,
      levels: levels,
      counts: counts,
      props: props
    };
  }

  function pearsonCorrelation(arrA, arrB) {
    var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, n = 0;
    for (var i = 0; i < arrA.length && i < arrB.length; i++) {
      var xa = arrA[i], yb = arrB[i];
      if (!isNullish(xa) && !isNullish(yb) && typeof xa === 'number' && typeof yb === 'number' && !Number.isNaN(xa) && !Number.isNaN(yb)) {
        sx += xa; sy += yb;
        sxx += xa * xa; syy += yb * yb;
        sxy += xa * yb;
        n++;
      }
    }
    if (n < 3) return null;
    var mx = sx / n, my = sy / n;
    var num = sxy - n * mx * my;
    var den = Math.sqrt(Math.max(0, (sxx - n * mx * mx) * (syy - n * my * my)));
    if (den <= 1e-12) return null;
    return Math.max(-1, Math.min(1, num / den));
  }

  function encodeForCorrelation(colMeta, colVals) {
    if (colMeta.varType === 'continuous' || colMeta.varType === 'integer') {
      return colVals.map(function (v) { return isNullish(v) ? null : Number(v); });
    }
    if (colMeta.varType === 'binary') {
      var levels = [];
      var seen = Object.create(null);
      for (var i = 0; i < colVals.length; i++) {
        if (!isNullish(colVals[i])) {
          var s = String(colVals[i]);
          if (!seen[s]) {
            seen[s] = true;
            levels.push(s);
          }
        }
      }
      if (levels.length === 2) {
        levels.sort();
        return colVals.map(function (v) {
          if (isNullish(v)) return null;
          if (typeof v === 'number') return v;
          return String(v) === levels[1] ? 1 : 0;
        });
      }
    }
    return null;
  }

  function serializeRowKey(row, indices, roundDecimals) {
    var parts = new Array(indices.length);
    for (var k = 0; k < indices.length; k++) {
      var val = row[indices[k]];
      if (isNullish(val)) {
        parts[k] = '<<NA>>';
      } else if (typeof val === 'number') {
        parts[k] = Number.isInteger(val) ? String(val) : val.toFixed(roundDecimals);
      } else {
        parts[k] = String(val);
      }
    }
    return parts.join('\u001F');
  }

  function computeDisclosure(origRows, origColIndices, synRows, synColIndices, numericPairList) {
    var origCounts = Object.create(null);
    var origAllSet = Object.create(null);
    for (var r = 0; r < origRows.length; r++) {
      var key = serializeRowKey(origRows[r], origColIndices, 3);
      origAllSet[key] = true;
      origCounts[key] = (origCounts[key] || 0) + 1;
    }
    var origUniqueSet = Object.create(null);
    var origUniqueRows = 0;
    var allKeys = Object.keys(origCounts);
    for (var k = 0; k < allKeys.length; k++) {
      if (origCounts[allKeys[k]] === 1) {
        origUniqueSet[allKeys[k]] = true;
        origUniqueRows++;
      }
    }

    var replicatedUniques = 0;
    var exactRowMatches = 0;
    for (var sr = 0; sr < synRows.length; sr++) {
      var skey = serializeRowKey(synRows[sr], synColIndices, 3);
      if (origAllSet[skey]) exactRowMatches++;
      if (origUniqueSet[skey]) replicatedUniques++;
    }

    // Nearest-neighbor standardized Euclidean Distance to Closest Record (DCR) on numeric columns
    var dcrMin = null;
    var dcrMedian = null;
    if (numericPairList.length > 0 && origRows.length > 0 && synRows.length > 0) {
      var means = [];
      var sds = [];
      for (var p = 0; p < numericPairList.length; p++) {
        var oIdx = numericPairList[p].origIdx;
        var colVals = [];
        for (var r2 = 0; r2 < origRows.length; r2++) colVals.push(origRows[r2][oIdx]);
        var st = summarizeNumeric(colVals, origRows.length);
        means.push(st.mean || 0);
        sds.push(st.sd && st.sd > 1e-9 ? st.sd : 1);
      }

      var maxOrigCheck = Math.min(origRows.length, 500);
      var maxSynCheck = Math.min(synRows.length, 500);
      var minDists = [];

      for (var s = 0; s < maxSynCheck; s++) {
        var bestDist = Infinity;
        for (var o = 0; o < maxOrigCheck; o++) {
          var sq = 0;
          var dims = 0;
          for (var p2 = 0; p2 < numericPairList.length; p2++) {
            var sv = synRows[s][numericPairList[p2].synIdx];
            var ov = origRows[o][numericPairList[p2].origIdx];
            if (!isNullish(sv) && !isNullish(ov)) {
              var dz = (Number(sv) - Number(ov)) / sds[p2];
              sq += dz * dz;
              dims++;
            }
          }
          if (dims > 0) {
            var dist = Math.sqrt(sq / dims);
            if (dist < bestDist) bestDist = dist;
          }
        }
        if (Number.isFinite(bestDist)) minDists.push(bestDist);
      }
      if (minDists.length > 0) {
        minDists.sort(function (a, b) { return a - b; });
        dcrMin = minDists[0];
        dcrMedian = quantileSorted(minDists, 0.5);
      }
    }

    return {
      nColsChecked: origColIndices.length,
      origUniqueRows: origUniqueRows,
      replicatedUniques: replicatedUniques,
      exactRowMatches: exactRowMatches,
      dcrMin: dcrMin,
      dcrMedian: dcrMedian
    };
  }

  function evaluateSynthesis(origTable, synTable, schema) {
    var synHeaderIdx = Object.create(null);
    for (var h = 0; h < synTable.headers.length; h++) {
      synHeaderIdx[synTable.headers[h]] = h;
    }

    var univariate = [];
    var corrCols = [];
    var disclosureOrigIdx = [];
    var disclosureSynIdx = [];
    var numericPairList = [];

    for (var s = 0; s < schema.length; s++) {
      var colMeta = schema[s];
      if (colMeta.action !== 'synthesize') continue;
      var oIdx = colMeta.index;
      var sIdx = synHeaderIdx[colMeta.name];
      if (sIdx === undefined) continue;

      disclosureOrigIdx.push(oIdx);
      disclosureSynIdx.push(sIdx);

      var origVals = origTable.rows.map(function (r) { return r[oIdx]; });
      var synVals = synTable.rows.map(function (r) { return r[sIdx]; });

      if (colMeta.varType === 'continuous' || colMeta.varType === 'integer') {
        numericPairList.push({ origIdx: oIdx, synIdx: sIdx });
        var os = summarizeNumeric(origVals, origTable.rows.length);
        var ss = summarizeNumeric(synVals, synTable.rows.length);
        var smd = (os.sd && os.sd > 1e-9 && os.mean !== null && ss.mean !== null)
          ? Math.abs(ss.mean - os.mean) / os.sd
          : 0;
        var sdRatio = (os.sd && os.sd > 1e-9 && ss.sd !== null) ? (ss.sd / os.sd) : 1;
        var status = (smd <= 0.12 && sdRatio >= 0.85 && sdRatio <= 1.15)
          ? 'MATCH'
          : ((smd <= 0.25 && sdRatio >= 0.70 && sdRatio <= 1.35) ? 'CLOSE' : 'CHECK');
        univariate.push({
          name: colMeta.name,
          varType: colMeta.varType,
          kind: 'numeric',
          orig: os,
          syn: ss,
          smd: smd,
          sdRatio: sdRatio,
          status: status
        });
      } else {
        var oc = summarizeCategorical(origVals, origTable.rows.length);
        var sc = summarizeCategorical(synVals, synTable.rows.length);
        var levelSet = Object.create(null);
        oc.levels.forEach(function (l) { levelSet[l] = true; });
        sc.levels.forEach(function (l) { levelSet[l] = true; });
        var maxPropDiff = 0;
        Object.keys(levelSet).forEach(function (l) {
          var diff = Math.abs((sc.props[l] || 0) - (oc.props[l] || 0));
          if (diff > maxPropDiff) maxPropDiff = diff;
        });
        var cStatus = maxPropDiff <= 0.06 ? 'MATCH' : (maxPropDiff <= 0.14 ? 'CLOSE' : 'CHECK');
        univariate.push({
          name: colMeta.name,
          varType: colMeta.varType,
          kind: 'categorical',
          orig: oc,
          syn: sc,
          maxPropDiff: maxPropDiff,
          status: cStatus
        });
      }

      var encO = encodeForCorrelation(colMeta, origVals);
      var encS = encodeForCorrelation(colMeta, synVals);
      if (encO && encS) {
        corrCols.push({ name: colMeta.name, orig: encO, syn: encS });
      }
    }

    var pairs = [];
    for (var i = 0; i < corrCols.length; i++) {
      for (var j = i + 1; j < corrCols.length; j++) {
        var ro = pearsonCorrelation(corrCols[i].orig, corrCols[j].orig);
        var rs = pearsonCorrelation(corrCols[i].syn, corrCols[j].syn);
        if (ro !== null && rs !== null) {
          pairs.push({
            varA: corrCols[i].name,
            varB: corrCols[j].name,
            origR: ro,
            synR: rs,
            absDiff: Math.abs(ro - rs)
          });
        }
      }
    }
    pairs.sort(function (a, b) { return Math.abs(b.origR) - Math.abs(a.origR); });

    var meanAbsCorrDiff = null;
    var maxAbsCorrDiff = null;
    var rmseCorrDiff = null;
    if (pairs.length > 0) {
      var sumDiff = 0, sumSqDiff = 0, maxD = 0;
      for (var p = 0; p < pairs.length; p++) {
        var d = pairs[p].absDiff;
        sumDiff += d;
        sumSqDiff += d * d;
        if (d > maxD) maxD = d;
      }
      meanAbsCorrDiff = sumDiff / pairs.length;
      maxAbsCorrDiff = maxD;
      rmseCorrDiff = Math.sqrt(sumSqDiff / pairs.length);
    }

    var disclosure = computeDisclosure(
      origTable.rows,
      disclosureOrigIdx,
      synTable.rows,
      disclosureSynIdx,
      numericPairList
    );

    return {
      univariate: univariate,
      correlations: {
        pairCount: pairs.length,
        meanAbsDiff: meanAbsCorrDiff,
        maxAbsDiff: maxAbsCorrDiff,
        rmseDiff: rmseCorrDiff,
        pairs: pairs
      },
      disclosure: disclosure
    };
  }

  var api = {
    summarizeNumeric: summarizeNumeric,
    summarizeCategorical: summarizeCategorical,
    pearsonCorrelation: pearsonCorrelation,
    computeDisclosure: computeDisclosure,
    evaluateSynthesis: evaluateSynthesis
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.Stats = api;
})(typeof window !== 'undefined' ? window : globalThis);
