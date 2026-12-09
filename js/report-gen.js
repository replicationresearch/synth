(function (root) {
  'use strict';

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNum(v, dp) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    return Number(v).toFixed(dp === undefined ? 2 : dp);
  }

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  /**
   * Serialize headers and rows to RFC-4180 CSV text.
   */
  function toCSV(headers, rows) {
    var lines = [headers.map(csvCell).join(',')];
    for (var r = 0; r < rows.length; r++) {
      var cells = new Array(headers.length);
      for (var c = 0; c < headers.length; c++) {
        cells[c] = csvCell(rows[r][c]);
      }
      lines.push(cells.join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  function topLevelsSummary(catStats) {
    var levels = catStats.levels.slice(0, 3);
    if (!levels.length) return 'No observed values';
    return levels.map(function (lvl) {
      return lvl + ' (' + ((catStats.props[lvl] || 0) * 100).toFixed(1) + '%)';
    }).join(', ') + (catStats.levels.length > 3 ? ' (+' + (catStats.levels.length - 3) + ')' : '');
  }

  function methodLabel(metaOrMethod) {
    var m = typeof metaOrMethod === 'string' ? metaOrMethod : (metaOrMethod && metaOrMethod.method);
    var eng = (metaOrMethod && typeof metaOrMethod === 'object' && metaOrMethod.engine === 'webr-synthpop')
      ? 'R synthpop via WebR — '
      : '';
    if (m === 'cart') return eng + 'Sequential CART (synthpop classification & regression trees)';
    if (m === 'copula' || m === 'parametric') return eng + (eng ? 'Parametric (synthpop default models)' : 'Gaussian Copula (rank-correlation preserving)');
    return eng + 'Independent Marginals (per-column bootstrap; cross-variable associations broken)';
  }

  /**
   * Build a self-contained R2-styled HTML verification report containing ONLY
   * aggregate statistics and zero original participant rows or PII values.
   */
  function buildHtmlReport(evalResult, meta) {
    var timestamp = new Date().toISOString().slice(0, 10);
    var disc = evalResult.disclosure;
    var corrs = evalResult.correlations;

    var statusCls = {
      MATCH: 'status-green',
      CLOSE: 'status-amber',
      CHECK: 'status-red'
    };

    var uniRows = evalResult.univariate.map(function (u) {
      var origStr, synStr;
      if (u.kind === 'numeric') {
        origStr = 'M = ' + formatNum(u.orig.mean) + ', SD = ' + formatNum(u.orig.sd) +
          ' [' + formatNum(u.orig.min) + '..' + formatNum(u.orig.max) + '], Miss ' + formatNum(u.orig.missPct, 1) + '%';
        synStr = 'M = ' + formatNum(u.syn.mean) + ', SD = ' + formatNum(u.syn.sd) +
          ' [' + formatNum(u.syn.min) + '..' + formatNum(u.syn.max) + '], Miss ' + formatNum(u.syn.missPct, 1) + '%';
      } else {
        origStr = topLevelsSummary(u.orig) + ' · Miss ' + formatNum(u.orig.missPct, 1) + '%';
        synStr = topLevelsSummary(u.syn) + ' · Miss ' + formatNum(u.syn.missPct, 1) + '%';
      }
      return '<tr><td>' + escHtml(u.name) + '</td><td>' + escHtml(u.varType) + '</td>' +
        '<td>' + escHtml(origStr) + '</td><td>' + escHtml(synStr) + '</td>' +
        '<td><span class="status ' + (statusCls[u.status] || 'status-gray') + '">' + escHtml(u.status) + '</span></td></tr>';
    }).join('');

    var pairRows = corrs.pairs.slice(0, 20).map(function (p) {
      return '<tr><td>' + escHtml(p.varA + ' × ' + p.varB) + '</td>' +
        '<td class="num">' + formatNum(p.origR, 3) + '</td>' +
        '<td class="num">' + formatNum(p.synR, 3) + '</td>' +
        '<td class="num">' + formatNum(p.absDiff, 3) + '</td></tr>';
    }).join('');

    var corrBlock = corrs.pairCount > 0
      ? '<p>Across <strong>' + corrs.pairCount + '</strong> variable pair(s), mean |Δr| = <strong>' +
        formatNum(corrs.meanAbsDiff, 3) + '</strong>, max |Δr| = <strong>' + formatNum(corrs.maxAbsDiff, 3) + '</strong>.</p>' +
        '<table><thead><tr><th>Variable pair</th><th class="num">Original r</th><th class="num">Synthetic r</th><th class="num">|Δr|</th></tr></thead>' +
        '<tbody>' + pairRows + '</tbody></table>'
      : '<p>Fewer than two numeric/binary synthesized columns were active, so pairwise correlations were not computed.</p>';

    return '<!doctype html>\n' +
      '<html lang="en"><head><meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>Synthetic Data Verification Report — ' + escHtml(meta.sourceName || 'dataset') + '</title>\n' +
      '<style>\n' +
      ':root{--accent:#e83e8c;--accent-dark:#ad1c63;--accent-soft:#fcebf3;--ink:#1c2733;--ink-soft:#4a5866;--rule:#f2c6dc;--bg:#fff;--bg-alt:#f6f8fa;--green:#1b7f4b;--green-soft:#e5f4ea;--amber:#a86a00;--amber-soft:#fdf3e0;--red:#b3352b;--red-soft:#fbe9e7;--gray:#5b6570;}\n' +
      '*{box-sizing:border-box}body{font-family:"Carlito","Calibri","Segoe UI",Arial,sans-serif;max-width:980px;margin:0 auto;padding:1.25rem 1rem 3rem;color:var(--ink);line-height:1.55;background:var(--bg);}\n' +
      'h1{font-size:1.55rem;margin:.2rem 0 .4rem}h2{font-size:1.2rem;border-bottom:2px solid var(--accent);padding-bottom:.3rem;margin:2rem 0 .7rem}\n' +
      '.banner{background:var(--amber-soft);border:1px solid #ebd29b;border-left:4px solid var(--amber);padding:.85rem 1rem;border-radius:5px;margin:1rem 0}\n' +
      '.meta{background:var(--bg-alt);border:1px solid var(--rule);border-radius:5px;padding:.75rem 1rem;font-size:.92rem}\n' +
      'table{border-collapse:collapse;width:100%;margin:.8rem 0;font-size:.88rem}th,td{border:1px solid var(--rule);padding:.45rem .65rem;text-align:left;vertical-align:top}\n' +
      'th{background:var(--accent-soft);color:var(--accent-dark);border-bottom:2px solid var(--accent)}.num{text-align:right;font-variant-numeric:tabular-nums}\n' +
      '.status{display:inline-block;padding:.12rem .5rem;border-radius:.3rem;font-size:.76rem;font-weight:700;color:#fff}\n' +
      '.status-green{background:var(--green)}.status-amber{background:var(--amber)}.status-red{background:var(--red)}.status-gray{background:var(--gray)}\n' +
      '</style></head><body>\n' +
      '<h1>Synthetic dataset — generation &amp; verification report</h1>\n' +
      '<div class="banner"><strong>THIS IS A SYNTHETIC DATASET — CONTAINS NO REAL PARTICIPANT DATA.</strong><br>' +
      'Intended solely for verification of statistical analysis scripts and reproducibility pipelines. Do not pool synthetic records as real participant observations in empirical syntheses or meta-analyses. This report contains only aggregate statistics and zero individual records.</div>\n' +
      '<div class="meta">' +
      '<strong>Source dataset label:</strong> ' + escHtml(meta.sourceName || 'dataset') + ' &nbsp;·&nbsp; ' +
      '<strong>Generated:</strong> ' + escHtml(timestamp) + '<br>' +
      '<strong>Method:</strong> ' + escHtml(methodLabel(meta)) + ' &nbsp;·&nbsp; ' +
      '<strong>Seed:</strong> <code>' + escHtml(meta.seed) + '</code> &nbsp;·&nbsp; ' +
      '<strong>Rows:</strong> ' + escHtml(meta.nSyn) + ' synthetic (from ' + escHtml(meta.nOrig) + ' original)<br>' +
      '<strong>Dropped columns (excluded before synthesis):</strong> ' + escHtml(meta.droppedCols.length ? meta.droppedCols.join(', ') : 'None') + '<br>' +
      '<strong>Anonymized ID columns:</strong> ' + escHtml(meta.synIdCols.length ? meta.synIdCols.join(', ') : 'None') +
      '</div>\n' +
      '<h2>1. Privacy &amp; disclosure check</h2>\n' +
      '<ul>' +
      '<li><strong>Replicated uniques:</strong> ' + disc.replicatedUniques + ' synthetic row(s) match one of the ' + disc.origUniqueRows + ' unique original combinations across ' + disc.nColsChecked + ' synthesized variables.</li>' +
      '<li><strong>Exact row matches:</strong> ' + disc.exactRowMatches + ' / ' + meta.nSyn + ' synthetic row(s).</li>' +
      (disc.dcrMedian !== null ? '<li><strong>Distance to Closest Record (standardized Euclidean):</strong> median = ' + formatNum(disc.dcrMedian, 3) + ', min = ' + formatNum(disc.dcrMin, 3) + '.</li>' : '') +
      '</ul>\n' +
      '<h2>2. Univariate distribution fidelity</h2>\n' +
      '<table><thead><tr><th>Variable</th><th>Type</th><th>Original</th><th>Synthetic</th><th>Status</th></tr></thead>' +
      '<tbody>' + uniRows + '</tbody></table>\n' +
      '<h2>3. Correlation structure preservation</h2>\n' +
      corrBlock + '\n' +
      '<h2>4. Methodological attribution</h2>\n' +
      '<p>Generated locally with the <a href="https://www.replicationresearch.org/synth/">R2 Synthetic Data Generator</a> (100% client-side, zero upload' +
      (meta.engine === 'webr-synthpop' ? '; executed via R <code>synthpop</code> on WebR WebAssembly' : '; offline built-in engine') +
      '), implementing sequential CART synthesis principles from Reiter (2005) and <code>synthpop</code> (Nowok, Raab, &amp; Dibben, 2016, <em>Journal of Statistical Software</em>, doi:10.18637/jss.v074.i11).</p>\n' +
      '</body></html>\n';
  }

  /**
   * Generate a ready-to-share Zenodo / OSF README companion markdown file.
   */
  function buildReadmeMd(evalResult, meta) {
    var disc = evalResult.disclosure;
    var corrs = evalResult.correlations;
    var lines = [
      '# SYNTHETIC DATASET — CONTAINS NO REAL PARTICIPANT DATA',
      '',
      '## Purpose & Warning',
      'This synthetic companion dataset was created solely to let peer reviewers, editors, and readers inspect data structure and run analysis scripts without accessing confidential participant records.',
      '',
      '- **Zero real participant records** are included or disclosed.',
      '- **Do NOT pool these synthetic rows as empirical observations** in meta-analyses, systematic reviews, or secondary hypothesis testing.',
      '',
      '## Generation Provenance',
      '- **Source filename:** `' + (meta.sourceName || 'dataset') + '`',
      '- **Generator:** R2 Synthetic Data Generator (`https://www.replicationresearch.org/synth/`, ' + (meta.engine === 'webr-synthpop' ? 'R `synthpop` via WebR locally in browser)' : 'local browser-only execution)'),
      '- **Method:** `' + meta.method + '` (' + methodLabel(meta) + ')',
      '- **Random seed:** `' + meta.seed + '`',
      '- **Dimensions:** ' + meta.nSyn + ' synthetic rows (from ' + meta.nOrig + ' original rows) x ' + (meta.synIdCols.length + meta.synthesizedCols.length) + ' output columns',
      '- **Dropped PII / free-text columns:** ' + (meta.droppedCols.length ? meta.droppedCols.join(', ') : 'None'),
      '- **Replaced sequential synthetic IDs:** ' + (meta.synIdCols.length ? meta.synIdCols.join(', ') + ' (`SYN_001`...)' : 'None'),
      '',
      '## Disclosure & Utility Summary',
      '- **Replicated unique combinations:** ' + disc.replicatedUniques + ' / ' + meta.nSyn + ' synthetic rows matched one of ' + disc.origUniqueRows + ' unique original records.',
      '- **Exact row matches:** ' + disc.exactRowMatches + ' / ' + meta.nSyn + '.',
      corrs.pairCount > 0
        ? ('- **Correlation preservation (' + corrs.pairCount + ' numeric/binary pairs):** mean |Delta r| = ' + formatNum(corrs.meanAbsDiff, 3) + ', max |Delta r| = ' + formatNum(corrs.maxAbsDiff, 3) + '.')
        : '- **Correlation preservation:** N/A (fewer than two numeric/binary variables).',
      '',
      '## Variable Codebook',
      '| Variable | Type | Original Summary | Synthetic Summary | Status |',
      '|---|---|---|---|---|'
    ];

    evalResult.univariate.forEach(function (u) {
      var oTxt = u.kind === 'numeric'
        ? ('M=' + formatNum(u.orig.mean) + ', SD=' + formatNum(u.orig.sd) + ', miss=' + formatNum(u.orig.missPct, 1) + '%')
        : (topLevelsSummary(u.orig) + ', miss=' + formatNum(u.orig.missPct, 1) + '%');
      var sTxt = u.kind === 'numeric'
        ? ('M=' + formatNum(u.syn.mean) + ', SD=' + formatNum(u.syn.sd) + ', miss=' + formatNum(u.syn.missPct, 1) + '%')
        : (topLevelsSummary(u.syn) + ', miss=' + formatNum(u.syn.missPct, 1) + '%');
      lines.push('| `' + u.name + '` | ' + u.varType + ' | ' + oTxt + ' | ' + sTxt + ' | ' + u.status + ' |');
    });

    lines.push('');
    lines.push('## Suggested Data Availability Statement');
    lines.push('> Participant-level data cannot be publicly shared due to [ethical / consent / legal restrictions]. To support code and computational pipeline verification, an explicitly labeled synthetic companion dataset generated locally via the R2 Synthetic Data Generator (implementing sequential CART synthesis following Nowok, Raab, & Dibben, 2016) is archived alongside the analysis scripts.');
    lines.push('');
    lines.push('## Method Credits');
    lines.push('- Nowok, B., Raab, G. M., & Dibben, C. (2016). *synthpop*: Bespoke creation of synthetic data in R. *Journal of Statistical Software*, 74(11), 1–26. https://doi.org/10.18637/jss.v074.i11');
    lines.push('- Quintana, D. S. (2020). A synthetic dataset primer for the biobehavioural sciences to promote reproducibility and hypothesis generation. *eLife*, 9, e53275. https://doi.org/10.7554/eLife.53275');
    lines.push('- Reiter, J. P. (2005). Using CART to generate partially synthetic, public use microdata. *Journal of Official Statistics*, 21(3), 441–462.');
    lines.push('');

    return lines.join('\n');
  }

  var api = {
    toCSV: toCSV,
    buildHtmlReport: buildHtmlReport,
    buildReadmeMd: buildReadmeMd
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.ReportGen = api;
})(typeof window !== 'undefined' ? window : globalThis);
