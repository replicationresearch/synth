(function (root) {
  'use strict';

  var MISSING_TOKENS = {
    '': true,
    'NA': true,
    'na': true,
    'N/A': true,
    'n/a': true,
    'NaN': true,
    'nan': true,
    'NULL': true,
    'null': true,
    '.': true
  };

  var BINARY_FORMATS = {
    sav: { format: 'sav', label: 'SPSS (.sav)' },
    zsav: { format: 'sav', label: 'SPSS compressed (.zsav)' },
    por: { format: 'sav', label: 'SPSS portable (.por)' },
    dta: { format: 'dta', label: 'Stata (.dta)' },
    xlsx: { format: 'xlsx', label: 'Excel (.xlsx)' },
    xls: { format: 'xlsx', label: 'Excel (.xls)' },
    rds: { format: 'rds', label: 'R data file (.rds)' },
    rdata: { format: 'rdata', label: 'R workspace (.RData)' },
    rda: { format: 'rdata', label: 'R workspace (.rda)' }
  };

  function detectBinaryFormat(filename) {
    var name = String(filename || '').trim().toLowerCase();
    var m = name.match(/\.([a-z0-9]+)$/);
    if (!m) return null;
    return BINARY_FORMATS[m[1]] || null;
  }

  function isMissingToken(v) {
    if (v === null || v === undefined) return true;
    var s = String(v).trim();
    return Boolean(MISSING_TOKENS[s]);
  }

  function detectDelimiter(text, filename) {
    var lower = String(filename || '').toLowerCase();
    if (lower.endsWith('.tsv') || lower.endsWith('.tab')) {
      if (text.indexOf('\t') !== -1) return '\t';
    }
    var lines = [];
    var inQuotes = false;
    var current = '';
    for (var i = 0; i < text.length && lines.length < 8; i++) {
      var ch = text[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
        current += ch;
      } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        if (current.trim().length > 0) lines.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim().length > 0 && lines.length < 8) lines.push(current);
    if (!lines.length) return ',';

    var candidates = [',', ';', '\t'];
    var bestDelim = ',';
    var bestScore = -1;

    for (var c = 0; c < candidates.length; c++) {
      var d = candidates[c];
      var counts = [];
      for (var r = 0; r < lines.length; r++) {
        var cnt = 0;
        var q = false;
        var ln = lines[r];
        for (var k = 0; k < ln.length; k++) {
          if (ln[k] === '"') q = !q;
          else if (!q && ln[k] === d) cnt++;
        }
        counts.push(cnt);
      }
      if (counts[0] === 0) continue;
      var consistent = true;
      for (var r2 = 1; r2 < counts.length; r2++) {
        if (counts[r2] !== counts[0]) {
          consistent = false;
          break;
        }
      }
      var score = counts[0] * (consistent ? 10 : 1);
      if (score > bestScore) {
        bestScore = score;
        bestDelim = d;
      }
    }
    return bestDelim;
  }

  /**
   * Parse RFC-4180 CSV/TSV text cleanly with quote and escaped-quote handling.
   */
  function parseDelimitedText(text, delimiter) {
    var clean = String(text || '').replace(/^\uFEFF/, '');
    var delim = delimiter || ',';
    var records = [];
    var row = [];
    var field = '';
    var inQuotes = false;

    for (var i = 0; i < clean.length; i++) {
      var ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(field);
          field = '';
        } else if (ch === '\r') {
          if (clean[i + 1] === '\n') i++;
          row.push(field);
          records.push(row);
          row = [];
          field = '';
        } else if (ch === '\n') {
          row.push(field);
          records.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      records.push(row);
    }

    // Filter trailing blank lines
    var nonEmpty = records.filter(function (r) {
      return r.some(function (cell) { return String(cell).trim() !== ''; });
    });
    if (!nonEmpty.length) {
      throw new Error('The file does not contain any readable rows.');
    }

    var rawHeaders = nonEmpty[0].map(function (h, idx) {
      var t = String(h || '').trim();
      return t || ('col_' + (idx + 1));
    });

    // Deduplicate empty or repeated headers deterministically
    var seen = {};
    var headers = rawHeaders.map(function (h) {
      if (!seen[h]) {
        seen[h] = 1;
        return h;
      }
      var k = seen[h]++;
      return h + '_' + (k + 1);
    });

    var rows = [];
    for (var rIdx = 1; rIdx < nonEmpty.length; rIdx++) {
      var rawRow = nonEmpty[rIdx];
      var padded = new Array(headers.length);
      for (var cIdx = 0; cIdx < headers.length; cIdx++) {
        var cell = cIdx < rawRow.length ? rawRow[cIdx] : '';
        var trimmed = String(cell == null ? '' : cell).trim();
        padded[cIdx] = isMissingToken(trimmed) ? null : trimmed;
      }
      rows.push(padded);
    }

    if (!rows.length) {
      throw new Error('The file contains headers but zero data rows.');
    }

    return { headers: headers, rows: rows, delimiter: delim, format: delim === '\t' ? 'tsv' : 'csv' };
  }

  /**
   * Parse a JSON array of flat objects into { headers, rows }.
   */
  function parseJsonDataset(text) {
    var clean = String(text || '').replace(/^\uFEFF/, '');
    var parsed = JSON.parse(clean);
    if (!Array.isArray(parsed) || !parsed.length) {
      throw new Error('JSON files must contain a non-empty array of row objects.');
    }
    var headers = [];
    var headerSet = {};
    for (var i = 0; i < parsed.length; i++) {
      var item = parsed[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('Each item in the JSON array must be an object mapping variable names to values.');
      }
      var keys = Object.keys(item);
      for (var k = 0; k < keys.length; k++) {
        if (!headerSet[keys[k]]) {
          headerSet[keys[k]] = true;
          headers.push(keys[k]);
        }
      }
    }
    var rows = parsed.map(function (obj) {
      return headers.map(function (h) {
        var val = obj[h];
        if (val === undefined || val === null) return null;
        if (typeof val === 'number') return Number.isFinite(val) ? val : null;
        if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
        var s = typeof val === 'object' ? JSON.stringify(val) : String(val).trim();
        return isMissingToken(s) ? null : s;
      });
    });
    return { headers: headers, rows: rows, delimiter: null, format: 'json' };
  }

  function parseNumericCandidate(val, allowCommaDecimal) {
    if (val === null || val === undefined) return NaN;
    if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
    var s = String(val).trim();
    if (!s || isMissingToken(s)) return NaN;
    if (allowCommaDecimal && /^[+-]?(?:\d+,\d*|\d*,\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
      s = s.replace(',', '.');
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return NaN;
    var n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  /**
   * Normalize numeric columns in-place after parsing (including European decimal comma support on ';'-CSV).
   */
  function parseDatasetText(text, filename) {
    var clean = String(text || '').replace(/^\uFEFF/, '');
    var lower = String(filename || '').toLowerCase();
    var res;
    if (lower.endsWith('.json') || clean.trim().charAt(0) === '[') {
      res = parseJsonDataset(clean);
    } else {
      var delim = detectDelimiter(clean, filename);
      res = parseDelimitedText(clean, delim);
    }

    var allowCommaDecimal = res.delimiter === ';';
    var colNumeric = new Array(res.headers.length).fill(false);

    for (var c = 0; c < res.headers.length; c++) {
      var nonMissing = 0;
      var numericOk = 0;
      for (var r = 0; r < res.rows.length; r++) {
        var v = res.rows[r][c];
        if (v === null) continue;
        nonMissing++;
        if (!Number.isNaN(parseNumericCandidate(v, allowCommaDecimal))) {
          numericOk++;
        }
      }
      if (nonMissing > 0 && numericOk === nonMissing) {
        colNumeric[c] = true;
        for (var r2 = 0; r2 < res.rows.length; r2++) {
          var rawVal = res.rows[r2][c];
          if (rawVal !== null) {
            res.rows[r2][c] = parseNumericCandidate(rawVal, allowCommaDecimal);
          }
        }
      }
    }

    return res;
  }

  function detectPrivacyRisk(name, values, varType, uniqueCount, nonMissingCount) {
    var lower = String(name || '').trim().toLowerCase();
    var uniqueRatio = nonMissingCount > 0 ? uniqueCount / nonMissingCount : 0;

    var piiRe = /^(e[-_]?mail|email_?addr.*|first_?name|last_?name|full_?name|surname|given_?name|name|phone|mobile|tel|telephone|address|street|zip|postal|postcode|ip|ip_?addr.*|ssn|dob|birth_?date|date_of_birth|comment|comments|note|notes|session_?notes|experimenter_?notes|remark|remarks|feedback|open_?ended|verbatim|transcript|free_?text)$/i;
    var piiSubRe = /(^|_)(email|mail|phone|mobile|address|street|ip_addr|comment|comments|note|notes|feedback|verbatim|transcript)(_|$)/i;

    if (piiRe.test(lower) || piiSubRe.test(lower)) {
      return { action: 'drop', reason: 'Direct identifier or free-text PII risk' };
    }

    var idRe = /^(id|pid|sid|rid|uid|subj|subject|participant|respondent|prolific|mturk|sona)$/i;
    var idAffixRe = /(^|_)(id|pid|sid|uid|prolific_id|mturk_id|sona_id)$|^(participant|subject|subj|respondent|case|prolific|mturk|sona)_(id|code|nr|num|number)$/i;
    if (idRe.test(lower) || idAffixRe.test(lower)) {
      if (uniqueRatio >= 0.65 || varType === 'categorical' || varType === 'integer') {
        return { action: 'syn_id', reason: 'Participant / record identifier' };
      }
    }

    if ((varType === 'categorical') && nonMissingCount >= 10) {
      var totalLen = 0;
      for (var i = 0; i < values.length; i++) {
        if (values[i] !== null) totalLen += String(values[i]).length;
      }
      var avgLen = totalLen / nonMissingCount;
      if (uniqueRatio >= 0.85 && uniqueCount >= 10) {
        return { action: 'drop', reason: 'High-uniqueness text (>85% unique)' };
      }
      if (avgLen > 35) {
        return { action: 'drop', reason: 'Long free-text responses' };
      }
    }

    return { action: 'synthesize', reason: '' };
  }

  /**
   * Infer per-column schema types, summary preview, and privacy defaults.
   */
  function inferSchema(headers, rows) {
    return headers.map(function (name, colIdx) {
      var values = new Array(rows.length);
      var nonMissing = [];
      var distinctMap = {};
      var distinctOrder = [];
      var missingCount = 0;
      var allNumeric = true;
      var allInteger = true;

      for (var r = 0; r < rows.length; r++) {
        var v = rows[r][colIdx];
        values[r] = v;
        if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) {
          missingCount++;
        } else {
          nonMissing.push(v);
          var key = String(v);
          if (!distinctMap[key]) {
            distinctMap[key] = 1;
            distinctOrder.push(v);
          } else {
            distinctMap[key]++;
          }
          if (typeof v !== 'number') {
            allNumeric = false;
            allInteger = false;
          } else if (!Number.isInteger(v)) {
            allInteger = false;
          }
        }
      }

      var uniqueCount = distinctOrder.length;
      var varType = 'categorical';
      var preview = '';
      var min = null;
      var max = null;

      if (!nonMissing.length) {
        varType = 'categorical';
        preview = 'All missing';
      } else if (allNumeric) {
        min = nonMissing[0];
        max = nonMissing[0];
        for (var i = 1; i < nonMissing.length; i++) {
          if (nonMissing[i] < min) min = nonMissing[i];
          if (nonMissing[i] > max) max = nonMissing[i];
        }
        if (uniqueCount <= 2 && allInteger && (min === 0 || min === 1) && (max === 0 || max === 1)) {
          varType = 'binary';
        } else if (allInteger) {
          varType = 'integer';
        } else {
          varType = 'continuous';
        }
        preview = min + ' .. ' + max;
      } else {
        varType = uniqueCount <= 2 ? 'binary' : 'categorical';
        var topLevels = Object.keys(distinctMap).sort(function (a, b) {
          return distinctMap[b] - distinctMap[a];
        }).slice(0, 3);
        preview = topLevels.join(', ') + (uniqueCount > 3 ? ' (+' + (uniqueCount - 3) + ')' : '');
      }

      var risk = detectPrivacyRisk(name, values, varType, uniqueCount, nonMissing.length);

      return {
        index: colIdx,
        name: name,
        varType: varType,
        action: risk.action,
        reason: risk.reason,
        missingCount: missingCount,
        uniqueCount: uniqueCount,
        min: min,
        max: max,
        preview: preview
      };
    });
  }

  var api = {
    detectBinaryFormat: detectBinaryFormat,
    isMissingToken: isMissingToken,
    detectDelimiter: detectDelimiter,
    parseDelimitedText: parseDelimitedText,
    parseJsonDataset: parseJsonDataset,
    parseDatasetText: parseDatasetText,
    detectPrivacyRisk: detectPrivacyRisk,
    inferSchema: inferSchema
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.Parser = api;
})(typeof window !== 'undefined' ? window : globalThis);
