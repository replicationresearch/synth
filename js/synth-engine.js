(function (root) {
  'use strict';

  var PRNG = (typeof module !== 'undefined' && module.exports && (!root.R2Synth || !root.R2Synth.PRNG))
    ? require('./prng.js')
    : root.R2Synth.PRNG;

  function isNullish(v) {
    return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
  }

  function isNumericType(t) {
    return t === 'continuous' || t === 'integer';
  }

  function encodeColumnValue(val, isNum) {
    if (isNullish(val)) return isNum ? NaN : '__MISSING__';
    return isNum ? Number(val) : String(val);
  }

  function columnStats(values) {
    var nums = [];
    for (var i = 0; i < values.length; i++) {
      if (!isNullish(values[i])) nums.push(Number(values[i]));
    }
    if (!nums.length) return { min: 0, max: 0, mean: 0, sd: 0 };
    var min = nums[0], max = nums[0], sum = 0;
    for (var j = 0; j < nums.length; j++) {
      var x = nums[j];
      if (x < min) min = x;
      if (x > max) max = x;
      sum += x;
    }
    var mean = sum / nums.length;
    var ss = 0;
    for (var k = 0; k < nums.length; k++) {
      var d = nums[k] - mean;
      ss += d * d;
    }
    var sd = nums.length > 1 ? Math.sqrt(ss / (nums.length - 1)) : 0;
    return { min: min, max: max, mean: mean, sd: sd };
  }

  function postProcessValue(val, varType, stats, smoothPct, clamp, rng) {
    if (isNullish(val)) return null;
    if (varType === 'categorical') return String(val);
    if (varType === 'binary') {
      return typeof val === 'number' ? val : String(val);
    }
    var num = Number(val);
    if (varType === 'continuous' && smoothPct > 0 && stats.sd > 0) {
      num += rng.normal(0, (smoothPct / 100) * stats.sd);
    }
    if (clamp) {
      if (num < stats.min) num = stats.min;
      if (num > stats.max) num = stats.max;
    }
    if (varType === 'integer') {
      num = Math.round(num);
      if (clamp) {
        if (num < stats.min) num = stats.min;
        if (num > stats.max) num = stats.max;
      }
    }
    return num;
  }

  // -------------------------------------------------------------------------
  // Sequential CART (synthpop / Reiter 2005 style)
  // -------------------------------------------------------------------------

  function computeNumericSSE(indices, targetArr) {
    var n = indices.length;
    if (n <= 1) return 0;
    var sum = 0, sumSq = 0;
    for (var i = 0; i < n; i++) {
      var y = targetArr[indices[i]];
      sum += y;
      sumSq += y * y;
    }
    return Math.max(0, sumSq - (sum * sum) / n);
  }

  function computeGini(indices, targetArr) {
    var n = indices.length;
    if (n <= 1) return 0;
    var counts = Object.create(null);
    for (var i = 0; i < n; i++) {
      var c = String(targetArr[indices[i]]);
      counts[c] = (counts[c] || 0) + 1;
    }
    var sumSq = 0;
    var keys = Object.keys(counts);
    for (var k = 0; k < keys.length; k++) {
      var p = counts[keys[k]] / n;
      sumSq += p * p;
    }
    return (1 - sumSq) * n;
  }

  function isTargetPure(indices, targetArr, targetIsCat) {
    if (indices.length <= 1) return true;
    var first = targetArr[indices[0]];
    for (var i = 1; i < indices.length; i++) {
      if (targetIsCat) {
        if (String(targetArr[indices[i]]) !== String(first)) return false;
      } else {
        if (Math.abs(targetArr[indices[i]] - first) > 1e-12) return false;
      }
    }
    return true;
  }

  function findBestSplit(nodeIdx, predEncoded, predIsNum, targetArr, targetIsCat, minBucket) {
    var n = nodeIdx.length;
    var baseImpurity = targetIsCat
      ? computeGini(nodeIdx, targetArr)
      : computeNumericSSE(nodeIdx, targetArr);
    if (baseImpurity <= 1e-12) return null;

    var best = null;
    var bestGain = 1e-12;

    for (var p = 0; p < predEncoded.length; p++) {
      var pArr = predEncoded[p];
      if (predIsNum[p]) {
        // Numeric predictor split
        var valid = [];
        var missing = [];
        for (var i = 0; i < n; i++) {
          var rowId = nodeIdx[i];
          var pv = pArr[rowId];
          if (Number.isNaN(pv)) missing.push(rowId);
          else valid.push(rowId);
        }
        if (valid.length < minBucket) continue;

        valid.sort(function (a, b) { return pArr[a] - pArr[b]; });

        // Collect boundary indices where predictor changes
        var boundaries = [];
        for (var v = 0; v < valid.length - 1; v++) {
          if (pArr[valid[v + 1]] - pArr[valid[v]] > 1e-12) {
            boundaries.push(v);
          }
        }
        if (!boundaries.length) continue;

        // Subsample up to 32 candidate boundaries evenly for fast interactive execution
        var step = boundaries.length > 32 ? Math.floor(boundaries.length / 32) : 1;
        var missLen = missing.length;

        if (!targetIsCat) {
          var totalSum = 0, totalSq = 0;
          var missSum = 0, missSq = 0;
          for (var m = 0; m < missLen; m++) {
            var ym = targetArr[missing[m]];
            missSum += ym;
            missSq += ym * ym;
          }
          for (var vv = 0; vv < valid.length; vv++) {
            var yv = targetArr[valid[vv]];
            totalSum += yv;
            totalSq += yv * yv;
          }
          var prefSum = new Float64Array(valid.length);
          var prefSq = new Float64Array(valid.length);
          var rs = 0, rsq = 0;
          for (var vv2 = 0; vv2 < valid.length; vv2++) {
            var yv2 = targetArr[valid[vv2]];
            rs += yv2;
            rsq += yv2 * yv2;
            prefSum[vv2] = rs;
            prefSq[vv2] = rsq;
          }

          for (var bi = 0; bi < boundaries.length; bi += step) {
            var pos = boundaries[bi];
            var leftValidN = pos + 1;
            var rightValidN = valid.length - leftValidN;
            var nanGoesLeft = leftValidN >= rightValidN;
            var lN = leftValidN + (nanGoesLeft ? missLen : 0);
            var rN = rightValidN + (nanGoesLeft ? 0 : missLen);
            if (lN < minBucket || rN < minBucket) continue;

            var lSum = prefSum[pos] + (nanGoesLeft ? missSum : 0);
            var lSq = prefSq[pos] + (nanGoesLeft ? missSq : 0);
            var rSum = (totalSum - prefSum[pos]) + (nanGoesLeft ? 0 : missSum);
            var rSq = (totalSq - prefSq[pos]) + (nanGoesLeft ? 0 : missSq);

            var sseL = Math.max(0, lSq - (lSum * lSum) / lN);
            var sseR = Math.max(0, rSq - (rSum * rSum) / rN);
            var gain = baseImpurity - (sseL + sseR);
            if (gain > bestGain) {
              bestGain = gain;
              best = {
                predIdx: p,
                kind: 'num',
                threshold: 0.5 * (pArr[valid[pos]] + pArr[valid[pos + 1]]),
                nanGoesLeft: nanGoesLeft
              };
            }
          }
        } else {
          // Categorical target with numeric predictor
          var totalCounts = Object.create(null);
          var missCounts = Object.create(null);
          for (var m2 = 0; m2 < missLen; m2++) {
            var cm = String(targetArr[missing[m2]]);
            missCounts[cm] = (missCounts[cm] || 0) + 1;
          }
          for (var u = 0; u < valid.length; u++) {
            var cu = String(targetArr[valid[u]]);
            totalCounts[cu] = (totalCounts[cu] || 0) + 1;
          }
          var classes = Object.keys(Object.assign({}, totalCounts, missCounts));
          var leftCounts = Object.create(null);
          var bPtr = 0;

          for (var u2 = 0; u2 < valid.length - 1; u2++) {
            var cu2 = String(targetArr[valid[u2]]);
            leftCounts[cu2] = (leftCounts[cu2] || 0) + 1;
            if (bPtr < boundaries.length && u2 === boundaries[bPtr]) {
              bPtr++;
              if (bPtr % step !== 1 && step > 1) continue;
              var lValN = u2 + 1;
              var rValN = valid.length - lValN;
              var nanLeft = lValN >= rValN;
              var lN2 = lValN + (nanLeft ? missLen : 0);
              var rN2 = rValN + (nanLeft ? 0 : missLen);
              if (lN2 < minBucket || rN2 < minBucket) continue;

              var lSqSum = 0, rSqSum = 0;
              for (var ci = 0; ci < classes.length; ci++) {
                var cls = classes[ci];
                var lCnt = (leftCounts[cls] || 0) + (nanLeft ? (missCounts[cls] || 0) : 0);
                var rCnt = ((totalCounts[cls] || 0) - (leftCounts[cls] || 0)) + (nanLeft ? 0 : (missCounts[cls] || 0));
                if (lCnt > 0) lSqSum += (lCnt / lN2) * (lCnt / lN2);
                if (rCnt > 0) rSqSum += (rCnt / rN2) * (rCnt / rN2);
              }
              var giniBoth = (1 - lSqSum) * lN2 + (1 - rSqSum) * rN2;
              var gainCat = baseImpurity - giniBoth;
              if (gainCat > bestGain) {
                bestGain = gainCat;
                best = {
                  predIdx: p,
                  kind: 'num',
                  threshold: 0.5 * (pArr[valid[u2]] + pArr[valid[u2 + 1]]),
                  nanGoesLeft: nanLeft
                };
              }
            }
          }
        }
      } else {
        // Categorical predictor split (one-vs-rest level equality)
        var groups = Object.create(null);
        for (var j = 0; j < n; j++) {
          var rId = nodeIdx[j];
          var gKey = String(pArr[rId]);
          if (!groups[gKey]) groups[gKey] = [];
          groups[gKey].push(rId);
        }
        var levels = Object.keys(groups);
        if (levels.length <= 1 || levels.length > 32) continue;

        for (var li = 0; li < levels.length; li++) {
          var lvl = levels[li];
          var leftIdx = groups[lvl];
          if (leftIdx.length < minBucket || (n - leftIdx.length) < minBucket) continue;
          var rightIdx = [];
          for (var j2 = 0; j2 < n; j2++) {
            if (String(pArr[nodeIdx[j2]]) !== lvl) rightIdx.push(nodeIdx[j2]);
          }
          var impL = targetIsCat ? computeGini(leftIdx, targetArr) : computeNumericSSE(leftIdx, targetArr);
          var impR = targetIsCat ? computeGini(rightIdx, targetArr) : computeNumericSSE(rightIdx, targetArr);
          var gainLvl = baseImpurity - (impL + impR);
          if (gainLvl > bestGain) {
            bestGain = gainLvl;
            best = { predIdx: p, kind: 'cat', level: lvl };
          }
        }
      }
    }
    return best;
  }

  function fitCartTree(allIndices, predEncoded, predIsNum, targetArr, targetIsCat, minBucket, maxDepth) {
    var effMinBucket = Math.max(2, minBucket || 5);
    var effMaxDepth = Math.max(1, maxDepth || 6);

    function build(nodeIdx, depth) {
      if (depth >= effMaxDepth || nodeIdx.length < 2 * effMinBucket || isTargetPure(nodeIdx, targetArr, targetIsCat)) {
        return { isLeaf: true, donors: nodeIdx };
      }
      var split = findBestSplit(nodeIdx, predEncoded, predIsNum, targetArr, targetIsCat, effMinBucket);
      if (!split) {
        return { isLeaf: true, donors: nodeIdx };
      }
      var left = [], right = [];
      var pArr = predEncoded[split.predIdx];
      for (var i = 0; i < nodeIdx.length; i++) {
        var idx = nodeIdx[i];
        var pv = pArr[idx];
        var goLeft;
        if (split.kind === 'num') {
          goLeft = Number.isNaN(pv) ? split.nanGoesLeft : (pv <= split.threshold);
        } else {
          goLeft = String(pv) === split.level;
        }
        if (goLeft) left.push(idx);
        else right.push(idx);
      }
      if (!left.length || !right.length) {
        return { isLeaf: true, donors: nodeIdx };
      }
      return {
        isLeaf: false,
        split: split,
        left: build(left, depth + 1),
        right: build(right, depth + 1)
      };
    }

    return build(allIndices, 0);
  }

  function sampleFromTree(tree, synRowPredictors, rng) {
    var node = tree;
    while (!node.isLeaf) {
      var sp = node.split;
      var pv = synRowPredictors[sp.predIdx];
      var goLeft;
      if (sp.kind === 'num') {
        goLeft = Number.isNaN(pv) ? sp.nanGoesLeft : (pv <= sp.threshold);
      } else {
        goLeft = String(pv) === sp.level;
      }
      node = goLeft ? node.left : node.right;
    }
    return rng.choice(node.donors);
  }

  function synthesizeSequentialCART(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng) {
    var p = activeCols.length;
    var synRawCols = new Array(p);
    var origPredEncoded = [];
    var synPredEncoded = [];
    var predIsNum = [];

    for (var j = 0; j < p; j++) {
      var colMeta = activeCols[j];
      var rawOrig = rawCols[j];
      var isNum = isNumericType(colMeta.varType);
      var synCol = new Array(nSyn);

      if (j === 0 || origPredEncoded.length === 0) {
        for (var i = 0; i < nSyn; i++) {
          var donor = rawOrig[rng.int(0, nOrig - 1)];
          synCol[i] = postProcessValue(donor, colMeta.varType, statsList[j], opts.smoothPct, opts.clamp, rng);
        }
      } else {
        // 1. Missingness model (conditional CART if at least 2 missing and 2 observed)
        var missArr = new Array(nOrig);
        var obsIdx = [];
        var missCount = 0;
        var allRowIdx = new Array(nOrig);
        for (var r = 0; r < nOrig; r++) {
          allRowIdx[r] = r;
          var isMiss = isNullish(rawOrig[r]);
          missArr[r] = isMiss ? '1' : '0';
          if (isMiss) missCount++;
          else obsIdx.push(r);
        }

        var synMissing = new Array(nSyn).fill(false);
        if (missCount >= 2 && obsIdx.length >= 2) {
          var missTree = fitCartTree(
            allRowIdx, origPredEncoded, predIsNum, missArr, true,
            Math.max(2, opts.minBucket), Math.min(4, opts.maxDepth)
          );
          for (var i2 = 0; i2 < nSyn; i2++) {
            var synPredRow = new Array(origPredEncoded.length);
            for (var pk = 0; pk < synPredEncoded.length; pk++) synPredRow[pk] = synPredEncoded[pk][i2];
            var mDonor = sampleFromTree(missTree, synPredRow, rng);
            synMissing[i2] = missArr[mDonor] === '1';
          }
        } else if (missCount > 0) {
          var missProb = missCount / nOrig;
          for (var i3 = 0; i3 < nSyn; i3++) {
            synMissing[i3] = rng.next() < missProb;
          }
        }

        // 2. Observed value conditional CART
        if (!obsIdx.length) {
          synCol.fill(null);
        } else {
          var targetIsCat = !isNum;
          var targetArr = new Array(nOrig);
          for (var r2 = 0; r2 < nOrig; r2++) {
            targetArr[r2] = encodeColumnValue(rawOrig[r2], isNum);
          }
          var valTree = fitCartTree(
            obsIdx, origPredEncoded, predIsNum, targetArr, targetIsCat,
            opts.minBucket, opts.maxDepth
          );
          for (var i4 = 0; i4 < nSyn; i4++) {
            if (synMissing[i4]) {
              synCol[i4] = null;
            } else {
              var synPredRow2 = new Array(origPredEncoded.length);
              for (var pk2 = 0; pk2 < synPredEncoded.length; pk2++) synPredRow2[pk2] = synPredEncoded[pk2][i4];
              var donorIdx = sampleFromTree(valTree, synPredRow2, rng);
              synCol[i4] = postProcessValue(rawOrig[donorIdx], colMeta.varType, statsList[j], opts.smoothPct, opts.clamp, rng);
            }
          }
        }
      }

      synRawCols[j] = synCol;

      // Append encoded predictor for subsequent variables
      var origEnc = new Array(nOrig);
      var synEnc = new Array(nSyn);
      for (var r3 = 0; r3 < nOrig; r3++) origEnc[r3] = encodeColumnValue(rawOrig[r3], isNum);
      for (var r4 = 0; r4 < nSyn; r4++) synEnc[r4] = encodeColumnValue(synCol[r4], isNum);
      origPredEncoded.push(origEnc);
      synPredEncoded.push(synEnc);
      predIsNum.push(isNum);
    }

    return synRawCols;
  }

  // -------------------------------------------------------------------------
  // Gaussian Copula
  // -------------------------------------------------------------------------

  function tryCholesky(matrix) {
    var p = matrix.length;
    var L = [];
    for (var i = 0; i < p; i++) L.push(new Float64Array(p));
    for (var r = 0; r < p; r++) {
      for (var c = 0; c <= r; c++) {
        var sum = matrix[r][c];
        for (var k = 0; k < c; k++) sum -= L[r][k] * L[c][k];
        if (r === c) {
          if (sum <= 1e-8) return null;
          L[r][c] = Math.sqrt(sum);
        } else {
          L[r][c] = sum / L[c][c];
        }
      }
    }
    return L;
  }

  function choleskyPSD(R) {
    var p = R.length;
    var lambdas = [0, 1e-4, 1e-3, 5e-3, 0.02, 0.05, 0.1, 0.25, 0.5, 0.85, 1.0];
    for (var li = 0; li < lambdas.length; li++) {
      var lam = lambdas[li];
      var reg = [];
      for (var i = 0; i < p; i++) {
        var row = new Float64Array(p);
        for (var j = 0; j < p; j++) {
          row[j] = i === j ? 1.0 : (1 - lam) * R[i][j];
        }
        reg.push(row);
      }
      var L = tryCholesky(reg);
      if (L) return L;
    }
    // Identity fallback (cannot fail)
    var eye = [];
    for (var a = 0; a < p; a++) {
      var erow = new Float64Array(p);
      erow[a] = 1.0;
      eye.push(erow);
    }
    return eye;
  }

  function synthesizeGaussianCopula(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng) {
    var p = activeCols.length;
    var missRates = new Array(p);
    var catEncodings = new Array(p);
    var numSorted = new Array(p);
    var zCols = new Array(p);

    for (var j = 0; j < p; j++) {
      var raw = rawCols[j];
      var isNum = isNumericType(activeCols[j].varType);
      var missCount = 0;
      var obs = [];
      for (var r = 0; r < nOrig; r++) {
        if (isNullish(raw[r])) missCount++;
        else obs.push({ r: r, v: isNum ? Number(raw[r]) : String(raw[r]) });
      }
      missRates[j] = nOrig > 0 ? missCount / nOrig : 0;

      var zVec = new Float64Array(nOrig);
      for (var r0 = 0; r0 < nOrig; r0++) zVec[r0] = NaN;

      if (obs.length > 0) {
        if (isNum) {
          obs.sort(function (a, b) { return a.v - b.v; });
          numSorted[j] = obs.map(function (o) { return o.v; });
          var idx = 0;
          while (idx < obs.length) {
            var end = idx;
            while (end + 1 < obs.length && obs[end + 1].v === obs[idx].v) end++;
            for (var t = idx; t <= end; t++) {
              // Random jitter within tie block preserves rank while keeping continuous Z variation
              var rankPos = idx + rng.next() * (end - idx + 1);
              var u = Math.min(Math.max(rankPos / obs.length, 0.5 / (obs.length + 1)), 1 - 0.5 / (obs.length + 1));
              zVec[obs[t].r] = PRNG.normInv(u);
            }
            idx = end + 1;
          }
        } else {
          // Order categories alphabetically / numerically so binary 0/1 & ordinal labels align cleanly
          var counts = Object.create(null);
          for (var c0 = 0; c0 < obs.length; c0++) {
            counts[obs[c0].v] = (counts[obs[c0].v] || 0) + 1;
          }
          var levels = Object.keys(counts).sort();
          var cum = [];
          var acc = 0;
          for (var li = 0; li < levels.length; li++) {
            var low = acc / obs.length;
            acc += counts[levels[li]];
            var high = acc / obs.length;
            cum.push({ level: levels[li], low: low, high: high });
          }
          catEncodings[j] = cum;
          var levelBounds = Object.create(null);
          for (var li2 = 0; li2 < cum.length; li2++) levelBounds[cum[li2].level] = cum[li2];
          for (var c1 = 0; c1 < obs.length; c1++) {
            var b = levelBounds[obs[c1].v];
            var uCat = b.low + (0.05 + 0.9 * rng.next()) * (b.high - b.low);
            uCat = Math.min(Math.max(uCat, 1e-4), 1 - 1e-4);
            zVec[obs[c1].r] = PRNG.normInv(uCat);
          }
        }
      }
      zCols[j] = zVec;
    }

    // Pairwise normal-score correlation matrix
    var R = [];
    for (var a = 0; a < p; a++) {
      var rRow = new Float64Array(p);
      for (var b = 0; b < p; b++) {
        if (a === b) {
          rRow[b] = 1.0;
        } else if (b < a) {
          rRow[b] = R[b][a];
        } else {
          var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, nPair = 0;
          var za = zCols[a], zb = zCols[b];
          for (var r2 = 0; r2 < nOrig; r2++) {
            if (!Number.isNaN(za[r2]) && !Number.isNaN(zb[r2])) {
              var vx = za[r2], vy = zb[r2];
              sx += vx; sy += vy;
              sxx += vx * vx; syy += vy * vy;
              sxy += vx * vy;
              nPair++;
            }
          }
          var corr = 0;
          if (nPair >= 3) {
            var mx = sx / nPair, my = sy / nPair;
            var num = sxy - nPair * mx * my;
            var den = Math.sqrt(Math.max(0, (sxx - nPair * mx * mx) * (syy - nPair * my * my)));
            if (den > 1e-12) corr = Math.max(-0.999, Math.min(0.999, num / den));
          }
          rRow[b] = corr;
        }
      }
      R.push(rRow);
    }

    var L = choleskyPSD(R);
    var synCols = new Array(p);
    for (var jc = 0; jc < p; jc++) synCols[jc] = new Array(nSyn);

    for (var i = 0; i < nSyn; i++) {
      var ind = new Float64Array(p);
      for (var k = 0; k < p; k++) ind[k] = rng.normal(0, 1);
      for (var j2 = 0; j2 < p; j2++) {
        if (rng.next() < missRates[j2]) {
          synCols[j2][i] = null;
          continue;
        }
        var zOut = 0;
        for (var k2 = 0; k2 <= j2; k2++) zOut += L[j2][k2] * ind[k2];
        var uOut = PRNG.normCdf(zOut);

        if (isNumericType(activeCols[j2].varType)) {
          var sArr = numSorted[j2];
          if (!sArr || !sArr.length) {
            synCols[j2][i] = null;
          } else if (activeCols[j2].varType === 'integer') {
            var pos = Math.min(sArr.length - 1, Math.max(0, Math.floor(uOut * sArr.length)));
            synCols[j2][i] = postProcessValue(sArr[pos], 'integer', statsList[j2], opts.smoothPct, opts.clamp, rng);
          } else {
            var fpos = uOut * (sArr.length - 1);
            var lo = Math.floor(fpos);
            var hi = Math.min(sArr.length - 1, lo + 1);
            var frac = fpos - lo;
            var interp = sArr[lo] * (1 - frac) + sArr[hi] * frac;
            synCols[j2][i] = postProcessValue(interp, 'continuous', statsList[j2], opts.smoothPct, opts.clamp, rng);
          }
        } else {
          var bins = catEncodings[j2];
          if (!bins || !bins.length) {
            synCols[j2][i] = null;
          } else {
            var chosen = bins[bins.length - 1].level;
            for (var bi = 0; bi < bins.length; bi++) {
              if (uOut <= bins[bi].high) {
                chosen = bins[bi].level;
                break;
              }
            }
            synCols[j2][i] = chosen;
          }
        }
      }
    }

    return synCols;
  }

  // -------------------------------------------------------------------------
  // Independent Marginals
  // -------------------------------------------------------------------------

  function synthesizeIndependent(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng) {
    return activeCols.map(function (colMeta, j) {
      var raw = rawCols[j];
      var out = new Array(nSyn);
      for (var i = 0; i < nSyn; i++) {
        var donor = raw[rng.int(0, nOrig - 1)];
        out[i] = postProcessValue(donor, colMeta.varType, statsList[j], opts.smoothPct, opts.clamp, rng);
      }
      return out;
    });
  }

  // -------------------------------------------------------------------------
  // Public entry point
  // -------------------------------------------------------------------------

  function synthesize(config) {
    var headers = config.headers || [];
    var rows = config.rows || [];
    var schema = config.schema || [];
    var opts = Object.assign({
      method: 'cart',
      seed: 2026,
      nSyn: rows.length,
      minBucket: 5,
      maxDepth: 6,
      smoothPct: 0,
      clamp: true
    }, config.options || {});

    var nOrig = rows.length;
    var nSyn = Math.max(1, Math.min(50000, Math.round(Number(opts.nSyn) || nOrig)));
    var rng = PRNG.createPRNG(opts.seed);

    var activeCols = [];
    var synIdCols = [];
    var droppedCols = [];

    for (var s = 0; s < schema.length; s++) {
      var item = schema[s];
      if (item.action === 'drop') {
        droppedCols.push(item.name);
      } else if (item.action === 'syn_id') {
        synIdCols.push(item);
      } else {
        activeCols.push(item);
      }
    }

    var outHeaders = [];
    for (var s2 = 0; s2 < schema.length; s2++) {
      if (schema[s2].action !== 'drop') outHeaders.push(schema[s2].name);
    }

    var rawCols = activeCols.map(function (colMeta) {
      var idx = colMeta.index;
      var arr = new Array(nOrig);
      for (var r = 0; r < nOrig; r++) arr[r] = rows[r][idx];
      return arr;
    });
    var statsList = rawCols.map(columnStats);

    var synActiveCols = [];
    if (activeCols.length > 0 && nOrig > 0) {
      if (opts.method === 'copula') {
        synActiveCols = synthesizeGaussianCopula(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng);
      } else if (opts.method === 'sample') {
        synActiveCols = synthesizeIndependent(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng);
      } else {
        synActiveCols = synthesizeSequentialCART(activeCols, rawCols, statsList, nOrig, nSyn, opts, rng);
      }
    }

    // Reassemble output rows preserving original column ordering (minus dropped columns)
    var activeMap = Object.create(null);
    for (var a = 0; a < activeCols.length; a++) {
      activeMap[activeCols[a].name] = synActiveCols[a];
    }
    var synIdSet = Object.create(null);
    for (var idIdx = 0; idIdx < synIdCols.length; idIdx++) {
      synIdSet[synIdCols[idIdx].name] = true;
    }

    var padWidth = Math.max(3, String(nSyn).length);
    var outRows = new Array(nSyn);
    for (var i = 0; i < nSyn; i++) {
      var outRow = new Array(outHeaders.length);
      for (var h = 0; h < outHeaders.length; h++) {
        var colName = outHeaders[h];
        if (synIdSet[colName]) {
          outRow[h] = 'SYN_' + String(i + 1).padStart(padWidth, '0');
        } else {
          outRow[h] = activeMap[colName][i];
        }
      }
      outRows[i] = outRow;
    }

    return {
      headers: outHeaders,
      rows: outRows,
      meta: {
        method: opts.method,
        seed: opts.seed,
        nOrig: nOrig,
        nSyn: nSyn,
        minBucket: opts.minBucket,
        maxDepth: opts.maxDepth,
        smoothPct: opts.smoothPct,
        clamp: opts.clamp,
        droppedCols: droppedCols,
        synIdCols: synIdCols.map(function (c) { return c.name; }),
        synthesizedCols: activeCols.map(function (c) { return c.name; })
      }
    };
  }

  var api = {
    synthesize: synthesize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.Engine = api;
})(typeof window !== 'undefined' ? window : globalThis);
