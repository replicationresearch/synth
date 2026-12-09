(function () {
  'use strict';

  var R2 = window.R2Synth;
  var Parser = R2.Parser;
  var Engine = R2.Engine;
  var Stats = R2.Stats;
  var CodeGen = R2.CodeGen;
  var ReportGen = R2.ReportGen;
  var Examples = R2.Examples;
  var WebRRunner = R2.WebRRunner;
  var Zip = R2.Zip;

  var state = {
    activeMode: 'browser',
    sourceName: '',
    origData: null,
    schema: [],
    synResult: null,
    evalResult: null,
    codeLang: 'r',
    codeVars: [],
    manualFormatOverride: false
  };

  function el(id) {
    return document.getElementById(id);
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function makeCell(text, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function formatNum(v, dp) {
    if (v === null || v === undefined || Number.isNaN(v)) return 'N/A';
    return Number(v).toFixed(dp === undefined ? 2 : dp);
  }

  function downloadBlob(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function copyText(text, feedbackBtn, defaultLabel) {
    function showCopied() {
      if (!feedbackBtn) return;
      feedbackBtn.textContent = 'Copied!';
      setTimeout(function () { feedbackBtn.textContent = defaultLabel; }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(showCopied).catch(function () {
        fallbackCopy(text);
        showCopied();
      });
    } else {
      fallbackCopy(text);
      showCopied();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  // -------------------------------------------------------------------------
  // Mode Switching
  // -------------------------------------------------------------------------

  function setMode(mode, scrollTargetId) {
    state.activeMode = mode === 'code' ? 'code' : 'browser';
    var isBrowser = state.activeMode === 'browser';

    el('mode-panel-browser').hidden = !isBrowser;
    el('mode-panel-code').hidden = isBrowser;

    el('mode-btn-browser').classList.toggle('is-active', isBrowser);
    el('mode-btn-browser').setAttribute('aria-selected', isBrowser ? 'true' : 'false');
    el('mode-btn-code').classList.toggle('is-active', !isBrowser);
    el('mode-btn-code').setAttribute('aria-selected', !isBrowser ? 'true' : 'false');

    if (scrollTargetId && el(scrollTargetId)) {
      el(scrollTargetId).scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // -------------------------------------------------------------------------
  // Path A: Browser Synthesizer
  // -------------------------------------------------------------------------

  function showError(msg, offerJsFallback) {
    el('parse-error-msg').textContent = msg;
    el('parse-error-banner').hidden = !msg;
    el('fallback-js-row').hidden = !(msg && offerJsFallback);
  }

  function showWebRStatus(msg) {
    if (!msg) {
      el('webr-status-banner').hidden = true;
      el('webr-status-msg').textContent = '';
      return;
    }
    el('webr-status-msg').textContent = msg;
    el('webr-status-banner').hidden = false;
  }

  function showBinaryBridge(filename, binInfo, extraError) {
    var wrap = el('binary-bridge-msg');
    clearChildren(wrap);
    var strong = document.createElement('strong');
    strong.textContent = binInfo.label + ' detected (' + filename + '): ';
    wrap.appendChild(strong);
    wrap.appendChild(document.createTextNode(
      (extraError ? ('Could not read locally via WebR (' + extraError + '). ') : '') +
      'We have pre-filled the local R synthpop script for "' + filename + '" so you can run it directly in R / RStudio.'
    ));
    el('binary-bridge-banner').hidden = false;

    el('cg-filename').value = filename;
    el('cg-format').value = binInfo.format;
    state.manualFormatOverride = true;
    renderCodeGenOutput();
  }

  function hideBanners() {
    el('binary-bridge-banner').hidden = true;
    el('parse-error-banner').hidden = true;
    el('fallback-js-row').hidden = true;
    showWebRStatus('');
  }

  function clearBrowserData() {
    state.sourceName = '';
    state.origData = null;
    state.schema = [];
    state.synResult = null;
    state.evalResult = null;
    el('file-input').value = '';
    el('browser-loaded-area').hidden = true;
    el('synth-results-area').hidden = true;
    el('btn-clear-data').hidden = true;
    hideBanners();
  }

  function loadRawTextDataset(text, filename) {
    hideBanners();
    try {
      var parsed = Parser.parseDatasetText(text, filename);
      state.sourceName = filename || 'dataset.csv';
      state.origData = parsed;
      state.schema = Parser.inferSchema(parsed.headers, parsed.rows);
      state.synResult = null;
      state.evalResult = null;

      el('dataset-badge-name').textContent = state.sourceName;
      el('dataset-badge-dims').textContent = parsed.rows.length + ' rows x ' + parsed.headers.length + ' cols';
      var binMeta = Parser.detectBinaryFormat(state.sourceName);
      el('dataset-badge-delim').textContent = binMeta
        ? (binMeta.label + ' via R')
        : (parsed.format === 'json'
          ? 'JSON'
          : (parsed.delimiter === ';' ? 'CSV (semicolon)' : (parsed.delimiter === '\t' ? 'TSV' : 'CSV')));

      // Sync binary filename/format pre-fill for Path B & R download button
      if (binMeta) {
        el('cg-filename').value = state.sourceName;
        el('cg-format').value = binMeta.format;
        renderCodeGenOutput();
      }

      var flaggedCount = state.schema.filter(function (c) { return c.action !== 'synthesize'; }).length;
      el('dataset-badge-privacy').textContent = flaggedCount > 0
        ? (flaggedCount + ' identifier/PII col(s) auto-protected')
        : 'No obvious PII columns detected';

      el('synth-n').value = String(parsed.rows.length);
      renderSchemaTable();
      el('browser-loaded-area').hidden = false;
      el('synth-results-area').hidden = true;
      el('btn-clear-data').hidden = false;
    } catch (err) {
      showError('Could not read "' + filename + '": ' + (err && err.message ? err.message : String(err)));
    }
  }

  function handleSelectedFile(file) {
    if (!file) return;
    hideBanners();
    var binInfo = Parser.detectBinaryFormat(file.name);
    if (binInfo) {
      if (window.location.protocol === 'file:' || !WebRRunner) {
        showBinaryBridge(file.name, binInfo);
        return;
      }
      var binReader = new FileReader();
      binReader.onload = async function (ev) {
        try {
          showWebRStatus('Loading R (' + (binInfo.format === 'sav' || binInfo.format === 'dta' ? 'haven' : (binInfo.format === 'xlsx' ? 'readxl' : 'base R')) + ') locally in your browser to read "' + file.name + '"...');
          var csvText = await WebRRunner.parseBinaryWithWebR(file.name, new Uint8Array(ev.target.result), showWebRStatus);
          showWebRStatus('');
          loadRawTextDataset(csvText, file.name);
        } catch (err) {
          showWebRStatus('');
          showBinaryBridge(file.name, binInfo, err && err.message ? err.message : String(err));
        }
      };
      binReader.onerror = function () {
        showBinaryBridge(file.name, binInfo, 'FileReader error');
      };
      binReader.readAsArrayBuffer(file);
      return;
    }
    var reader = new FileReader();
    reader.onload = function (ev) {
      loadRawTextDataset(ev.target.result, file.name);
    };
    reader.onerror = function () {
      showError('Could not read local file "' + file.name + '".');
    };
    reader.readAsText(file);
  }

  function renderSchemaTable() {
    var tbody = el('schema-tbody');
    clearChildren(tbody);

    state.schema.forEach(function (colMeta, idx) {
      var tr = document.createElement('tr');

      var tdName = document.createElement('td');
      var strongName = document.createElement('strong');
      strongName.textContent = colMeta.name;
      tdName.appendChild(strongName);
      if (colMeta.reason) {
        var reasonSpan = document.createElement('span');
        reasonSpan.className = 'badge-reason';
        reasonSpan.textContent = '(' + colMeta.reason + ')';
        tdName.appendChild(reasonSpan);
      }
      tr.appendChild(tdName);

      // Action select
      var tdAction = document.createElement('td');
      var selAction = document.createElement('select');
      selAction.className = 'table-input';
      selAction.setAttribute('aria-label', 'Action for ' + colMeta.name);
      [
        ['synthesize', 'Synthesize'],
        ['syn_id', 'Replace with synthetic ID'],
        ['drop', 'Drop (exclude PII/text)']
      ].forEach(function (opt) {
        var o = document.createElement('option');
        o.value = opt[0];
        o.textContent = opt[1];
        if (colMeta.action === opt[0]) o.selected = true;
        selAction.appendChild(o);
      });
      selAction.addEventListener('change', function () {
        state.schema[idx].action = selAction.value;
      });
      tdAction.appendChild(selAction);
      tr.appendChild(tdAction);

      // Type select
      var tdType = document.createElement('td');
      var selType = document.createElement('select');
      selType.className = 'table-input';
      selType.setAttribute('aria-label', 'Variable type for ' + colMeta.name);
      [
        ['continuous', 'Continuous numeric'],
        ['integer', 'Integer / Likert'],
        ['binary', 'Binary (2 levels)'],
        ['categorical', 'Categorical / text']
      ].forEach(function (opt) {
        var o = document.createElement('option');
        o.value = opt[0];
        o.textContent = opt[1];
        if (colMeta.varType === opt[0]) o.selected = true;
        selType.appendChild(o);
      });
      selType.addEventListener('change', function () {
        state.schema[idx].varType = selType.value;
      });
      tdType.appendChild(selType);
      tr.appendChild(tdType);

      tr.appendChild(makeCell(String(colMeta.missingCount), 'num'));
      tr.appendChild(makeCell(colMeta.preview));
      tbody.appendChild(tr);
    });
  }

  async function runBrowserSynthesis(forceEngine) {
    if (!state.origData) return;
    showError('');
    showWebRStatus('');

    var activeCount = state.schema.filter(function (c) { return c.action === 'synthesize'; }).length;
    var idCount = state.schema.filter(function (c) { return c.action === 'syn_id'; }).length;
    if (activeCount === 0 && idCount === 0) {
      showError('At least one column must be set to "Synthesize" or "Replace with synthetic ID".');
      return;
    }

    var engineChoice = forceEngine || (el('synth-engine') ? el('synth-engine').value : 'webr');
    if (window.location.protocol === 'file:' && engineChoice === 'webr' && !forceEngine) {
      engineChoice = 'js';
      el('synth-engine').value = 'js';
    }

    var opts = {
      method: el('synth-method').value,
      seed: Number(el('synth-seed').value) || 2026,
      nSyn: Number(el('synth-n').value) || state.origData.rows.length,
      minBucket: Number(el('synth-min-bucket').value) || 5,
      maxDepth: 6,
      smoothPct: Number(el('synth-smooth').value) || 0,
      clamp: Boolean(el('synth-clamp').checked)
    };

    var runBtn = el('btn-run-synth');
    var prevBtnText = runBtn.textContent;
    runBtn.disabled = true;

    try {
      var synRes;
      if (engineChoice === 'webr' && WebRRunner) {
        runBtn.textContent = 'Running R synthpop in browser...';
        synRes = await WebRRunner.synthesizeWithWebR({
          headers: state.origData.headers,
          rows: state.origData.rows,
          schema: state.schema,
          options: opts,
          onStatus: showWebRStatus
        });
        showWebRStatus('');
      } else {
        synRes = Engine.synthesize({
          headers: state.origData.headers,
          rows: state.origData.rows,
          schema: state.schema,
          options: opts
        });
        synRes.meta.engine = 'js-offline';
      }

      synRes.meta.sourceName = state.sourceName;
      var evalRes = Stats.evaluateSynthesis(state.origData, synRes, state.schema);
      state.synResult = synRes;
      state.evalResult = evalRes;

      renderSynthesisResults(synRes, evalRes);
      el('synth-results-area').hidden = false;
    } catch (err) {
      showWebRStatus('');
      showError(
        'R synthpop (WebR) could not run in this browser session: ' +
        (err && err.message ? err.message : String(err)) +
        '. You can switch immediately to the offline built-in engine below or copy the R script in Path B.',
        true
      );
    } finally {
      runBtn.disabled = false;
      runBtn.textContent = prevBtnText;
    }
  }

  function addMetricCard(parent, label, value, sub) {
    var card = document.createElement('div');
    card.className = 'metric-card';
    var lEl = document.createElement('div');
    lEl.className = 'metric-label';
    lEl.textContent = label;
    var vEl = document.createElement('div');
    vEl.className = 'metric-val';
    vEl.textContent = value;
    var sEl = document.createElement('div');
    sEl.className = 'metric-sub';
    sEl.textContent = sub;
    card.appendChild(lEl);
    card.appendChild(vEl);
    card.appendChild(sEl);
    parent.appendChild(card);
  }

  function renderSynthesisResults(synRes, evalRes) {
    var disc = evalRes.disclosure;
    var corrs = evalRes.correlations;
    var discBanner = el('disclosure-callout');
    clearChildren(discBanner);

    var strong = document.createElement('strong');
    if (disc.replicatedUniques === 0) {
      discBanner.className = 'callout green';
      strong.textContent = 'Disclosure check passed (0 replicated uniques): ';
      discBanner.appendChild(strong);
      discBanner.appendChild(document.createTextNode(
        'None of the ' + synRes.meta.nSyn + ' synthetic rows reproduce a unique original combination across the ' +
        disc.nColsChecked + ' synthesized variables. ' +
        (synRes.meta.droppedCols.length ? ('Dropped before synthesis: ' + synRes.meta.droppedCols.join(', ') + '. ') : '') +
        (synRes.meta.synIdCols.length ? ('Replaced with sequential synthetic IDs: ' + synRes.meta.synIdCols.join(', ') + '.') : '')
      ));
    } else {
      discBanner.className = 'callout amber';
      strong.textContent = 'Disclosure caution (' + disc.replicatedUniques + ' replicated unique(s)): ';
      discBanner.appendChild(strong);
      discBanner.appendChild(document.createTextNode(
        disc.replicatedUniques + ' synthetic row(s) match a unique original combination (common when all columns are low-cardinality categoricals/integers). Consider increasing CART min leaf size or enabling 5%-10% continuous smoothing if individual risk is sensitive.'
      ));
    }

    var grid = el('metric-grid-wrap');
    clearChildren(grid);
    var engineBadge = synRes.meta.engine === 'webr-synthpop' ? 'R synthpop (WebR)' : 'Built-in JS engine';
    addMetricCard(grid, 'Output (' + engineBadge + ')', synRes.meta.nSyn + ' x ' + synRes.headers.length,
      synRes.meta.droppedCols.length + ' col(s) dropped');
    addMetricCard(grid, 'Replicated uniques', String(disc.replicatedUniques),
      'of ' + disc.origUniqueRows + ' unique orig rows');
    addMetricCard(grid, 'Correlation error',
      corrs.meanAbsDiff !== null ? formatNum(corrs.meanAbsDiff, 3) : 'N/A',
      corrs.pairCount ? ('Mean |Δr| (' + corrs.pairCount + ' pairs)') : 'Fewer than 2 numeric vars');
    addMetricCard(grid, 'Nearest record (DCR)',
      disc.dcrMedian !== null ? formatNum(disc.dcrMedian, 2) : 'N/A',
      disc.dcrMin !== null ? ('Min std dist: ' + formatNum(disc.dcrMin, 2)) : 'No numeric cols');

    // Univariate table
    var uniBody = el('uni-tbody');
    clearChildren(uniBody);
    evalRes.univariate.forEach(function (u) {
      var tr = document.createElement('tr');
      tr.appendChild(makeCell(u.name));
      tr.appendChild(makeCell(u.varType));

      var oStr, sStr;
      if (u.kind === 'numeric') {
        oStr = 'M=' + formatNum(u.orig.mean) + ', SD=' + formatNum(u.orig.sd) + ' [' + formatNum(u.orig.min) + '..' + formatNum(u.orig.max) + '], miss ' + formatNum(u.orig.missPct, 1) + '%';
        sStr = 'M=' + formatNum(u.syn.mean) + ', SD=' + formatNum(u.syn.sd) + ' [' + formatNum(u.syn.min) + '..' + formatNum(u.syn.max) + '], miss ' + formatNum(u.syn.missPct, 1) + '%';
      } else {
        oStr = u.orig.levels.slice(0, 3).map(function (l) {
          return l + ' (' + ((u.orig.props[l] || 0) * 100).toFixed(1) + '%)';
        }).join(', ') + ', missing ' + formatNum(u.orig.missPct, 1) + '%';
        sStr = u.syn.levels.slice(0, 3).map(function (l) {
          return l + ' (' + ((u.syn.props[l] || 0) * 100).toFixed(1) + '%)';
        }).join(', ') + ', missing ' + formatNum(u.syn.missPct, 1) + '%';
      }
      tr.appendChild(makeCell(oStr));
      tr.appendChild(makeCell(sStr));

      var tdSt = document.createElement('td');
      var badge = document.createElement('span');
      badge.className = 'status ' + (u.status === 'MATCH' ? 'status-green' : (u.status === 'CLOSE' ? 'status-amber' : 'status-red'));
      badge.textContent = u.status;
      tdSt.appendChild(badge);
      tr.appendChild(tdSt);
      uniBody.appendChild(tr);
    });

    // Correlations table
    var corrBody = el('corr-tbody');
    clearChildren(corrBody);
    if (corrs.pairCount > 0) {
      el('corr-summary-text').textContent =
        'Comparing pairwise Pearson correlations across ' + corrs.pairCount +
        ' pair(s): Mean |Δr| = ' + formatNum(corrs.meanAbsDiff, 3) +
        ', Max |Δr| = ' + formatNum(corrs.maxAbsDiff, 3) + '.';
      corrs.pairs.slice(0, 20).forEach(function (p) {
        var tr = document.createElement('tr');
        tr.appendChild(makeCell(p.varA + ' × ' + p.varB));
        tr.appendChild(makeCell(formatNum(p.origR, 3), 'num'));
        tr.appendChild(makeCell(formatNum(p.synR, 3), 'num'));
        tr.appendChild(makeCell(formatNum(p.absDiff, 3), 'num'));
        corrBody.appendChild(tr);
      });
    } else {
      el('corr-summary-text').textContent = 'Fewer than two numeric/binary variables active for pairwise correlations.';
    }

    // Preview table (first 10 rows)
    var thead = el('preview-thead');
    var tbody = el('preview-tbody');
    clearChildren(thead);
    clearChildren(tbody);
    var headTr = document.createElement('tr');
    synRes.headers.forEach(function (h) {
      var th = document.createElement('th');
      th.textContent = h;
      headTr.appendChild(th);
    });
    thead.appendChild(headTr);

    synRes.rows.slice(0, 10).forEach(function (row) {
      var tr = document.createElement('tr');
      row.forEach(function (cell) {
        tr.appendChild(makeCell(cell === null || cell === undefined ? 'NA' : String(cell)));
      });
      tbody.appendChild(tr);
    });
  }

  // -------------------------------------------------------------------------
  // Path B: Local Code Generator
  // -------------------------------------------------------------------------

  function renderCodeGenVarsTable() {
    var wrap = el('cg-vars-table-wrap');
    var tbody = el('cg-vars-tbody');
    clearChildren(tbody);

    if (!state.codeVars.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;

    state.codeVars.forEach(function (v, idx) {
      var tr = document.createElement('tr');
      tr.appendChild(makeCell(v.name));

      var tdRole = document.createElement('td');
      var sel = document.createElement('select');
      sel.className = 'table-input';
      sel.setAttribute('aria-label', 'Role for ' + v.name);
      [
        ['synthesize', 'Synthesize'],
        ['syn_id', 'Replace with synthetic ID (SYN_001...)'],
        ['drop', 'Drop (direct identifier / free text)']
      ].forEach(function (opt) {
        var o = document.createElement('option');
        o.value = opt[0];
        o.textContent = opt[1];
        if (v.role === opt[0]) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', function () {
        state.codeVars[idx].role = sel.value;
        renderCodeGenOutput();
      });
      tdRole.appendChild(sel);
      tr.appendChild(tdRole);
      tbody.appendChild(tr);
    });
  }

  function syncCodeVarsFromTextarea() {
    var prevRoles = Object.create(null);
    state.codeVars.forEach(function (v) { prevRoles[v.name] = v.role; });
    var parsed = CodeGen.parseVariableInput(el('cg-vars-text').value);
    state.codeVars = parsed.map(function (v) {
      return { name: v.name, role: prevRoles[v.name] || v.role };
    });
    renderCodeGenVarsTable();
    renderCodeGenOutput();
  }

  function getCodeGenConfig() {
    return {
      filename: el('cg-filename').value.trim() || 'study_data.sav',
      format: el('cg-format').value,
      method: el('cg-method').value,
      seed: Number(el('cg-seed').value) || 2026,
      nSyn: el('cg-n').value ? Number(el('cg-n').value) : null,
      minBucket: Number(el('cg-min-bucket').value) || 5,
      includeDisclosure: Boolean(el('cg-disclosure').checked),
      includeReadme: Boolean(el('cg-readme').checked),
      variables: state.codeVars
    };
  }

  function renderCodeGenOutput() {
    var cfg = getCodeGenConfig();
    var code = state.codeLang === 'py' ? CodeGen.generatePythonCode(cfg) : CodeGen.generateRCode(cfg);
    el('cg-code-preview').textContent = code;
    el('cg-code-lang-label').textContent = state.codeLang === 'py'
      ? 'Ready-to-run Python script (pandas + scikit-learn sequential CART)'
      : 'Ready-to-run R script using synthpop';
  }

  function applyPreset(presetKey) {
    var p = Examples.CODE_PRESETS[presetKey];
    if (!p) return;
    el('cg-filename').value = p.filename;
    el('cg-format').value = p.format;
    el('cg-n').value = p.nSyn;
    el('cg-seed').value = String(p.seed);
    el('cg-vars-text').value = p.variables;
    state.codeVars = CodeGen.parseVariableInput(p.variables);
    renderCodeGenVarsTable();
    renderCodeGenOutput();
  }

  // -------------------------------------------------------------------------
  // Event Wiring (zero inline handlers: strict CSP safe)
  // -------------------------------------------------------------------------

  function init() {
    // Mode cards + TOC navigation
    el('mode-btn-browser').addEventListener('click', function () { setMode('browser'); });
    el('mode-btn-code').addEventListener('click', function () { setMode('code'); });
    el('toc-browser').addEventListener('click', function (ev) {
      ev.preventDefault();
      setMode('browser', 'mode-panel-browser');
    });
    el('toc-code').addEventListener('click', function (ev) {
      ev.preventDefault();
      setMode('code', 'mode-panel-code');
    });

    // Dropzone & file input
    var dz = el('dropzone');
    dz.addEventListener('dragover', function (ev) {
      ev.preventDefault();
      dz.classList.add('is-dragover');
    });
    dz.addEventListener('dragleave', function () {
      dz.classList.remove('is-dragover');
    });
    dz.addEventListener('drop', function (ev) {
      ev.preventDefault();
      dz.classList.remove('is-dragover');
      if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]) {
        handleSelectedFile(ev.dataTransfer.files[0]);
      }
    });

    el('btn-browse-file').addEventListener('click', function () {
      el('file-input').click();
    });
    el('file-input').addEventListener('change', function (ev) {
      if (ev.target.files && ev.target.files[0]) {
        handleSelectedFile(ev.target.files[0]);
      }
    });
    el('btn-load-example').addEventListener('click', function () {
      loadRawTextDataset(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
    });
    el('btn-clear-data').addEventListener('click', clearBrowserData);
    el('btn-switch-to-codegen').addEventListener('click', function () {
      setMode('code', 'mode-panel-code');
    });
    el('btn-auto-detect-roles').addEventListener('click', function () {
      if (!state.origData) return;
      state.schema = Parser.inferSchema(state.origData.headers, state.origData.rows);
      renderSchemaTable();
    });
    el('btn-run-synth').addEventListener('click', function () {
      runBrowserSynthesis();
    });
    el('btn-fallback-js-synth').addEventListener('click', function () {
      el('synth-engine').value = 'js';
      runBrowserSynthesis('js');
    });

    // Browser downloads
    function buildActiveRScript() {
      var fname = state.sourceName || 'dataset.csv';
      var detectedFmt = CodeGen.detectFormatFromFilename(fname) || (state.origData && state.origData.format) || 'csv';
      var rMethod = el('synth-method').value === 'copula' ? 'parametric' : el('synth-method').value;
      return CodeGen.generateRCode({
        filename: fname,
        format: detectedFmt,
        method: rMethod,
        seed: Number(el('synth-seed').value) || 2026,
        nSyn: el('synth-n').value ? Number(el('synth-n').value) : null,
        minBucket: Number(el('synth-min-bucket').value) || 5,
        includeDisclosure: true,
        includeReadme: true,
        variables: state.schema.map(function (c) { return { name: c.name, role: c.action }; })
      });
    }

    el('btn-dl-all').addEventListener('click', function () {
      if (!state.synResult || !state.evalResult || !Zip) return;
      var stem = CodeGen.stemFilename(state.sourceName || 'dataset');
      var entries = [
        { name: 'synthetic_' + stem + '.csv', content: ReportGen.toCSV(state.synResult.headers, state.synResult.rows) },
        { name: 'SYNTHETIC_DATA_REPORT.html', content: ReportGen.buildHtmlReport(state.evalResult, state.synResult.meta) },
        { name: 'README_SYNTHETIC_DATA.md', content: ReportGen.buildReadmeMd(state.evalResult, state.synResult.meta) },
        { name: 'synthesize_' + stem + '.R', content: buildActiveRScript() }
      ];
      var zipBytes = Zip.createZipBytes(entries);
      downloadBlob('synthetic_' + stem + '_all.zip', zipBytes, 'application/zip');
    });
    el('btn-dl-csv').addEventListener('click', function () {
      if (!state.synResult) return;
      var stem = CodeGen.stemFilename(state.sourceName || 'dataset');
      downloadBlob('synthetic_' + stem + '.csv', ReportGen.toCSV(state.synResult.headers, state.synResult.rows), 'text/csv;charset=utf-8');
    });
    el('btn-dl-report').addEventListener('click', function () {
      if (!state.synResult || !state.evalResult) return;
      downloadBlob('SYNTHETIC_DATA_REPORT.html', ReportGen.buildHtmlReport(state.evalResult, state.synResult.meta), 'text/html;charset=utf-8');
    });
    el('btn-dl-readme').addEventListener('click', function () {
      if (!state.synResult || !state.evalResult) return;
      downloadBlob('README_SYNTHETIC_DATA.md', ReportGen.buildReadmeMd(state.evalResult, state.synResult.meta), 'text/markdown;charset=utf-8');
    });
    el('btn-dl-r-script').addEventListener('click', function () {
      var stem = CodeGen.stemFilename(state.sourceName || 'dataset');
      downloadBlob('synthesize_' + stem + '.R', buildActiveRScript(), 'text/plain;charset=utf-8');
    });

    // Local Code Generator controls
    el('cg-filename').addEventListener('input', function () {
      var detected = CodeGen.detectFormatFromFilename(el('cg-filename').value);
      if (detected) el('cg-format').value = detected;
      renderCodeGenOutput();
    });
    ['cg-format', 'cg-method', 'cg-seed', 'cg-n', 'cg-min-bucket', 'cg-disclosure', 'cg-readme'].forEach(function (id) {
      el(id).addEventListener('change', renderCodeGenOutput);
      el(id).addEventListener('input', renderCodeGenOutput);
    });
    el('cg-vars-text').addEventListener('input', syncCodeVarsFromTextarea);

    el('preset-spss').addEventListener('click', function () { applyPreset('spss_survey'); });
    el('preset-csv').addEventListener('click', function () { applyPreset('behavioral_csv'); });
    el('preset-stata').addEventListener('click', function () { applyPreset('stata_panel'); });
    el('preset-clear-vars').addEventListener('click', function () {
      el('cg-vars-text').value = '';
      state.codeVars = [];
      renderCodeGenVarsTable();
      renderCodeGenOutput();
    });

    el('lang-btn-r').addEventListener('click', function () {
      state.codeLang = 'r';
      el('lang-btn-r').classList.add('is-active');
      el('lang-btn-py').classList.remove('is-active');
      renderCodeGenOutput();
    });
    el('lang-btn-py').addEventListener('click', function () {
      state.codeLang = 'py';
      el('lang-btn-py').classList.add('is-active');
      el('lang-btn-r').classList.remove('is-active');
      renderCodeGenOutput();
    });

    el('btn-copy-code').addEventListener('click', function () {
      copyText(el('cg-code-preview').textContent, el('btn-copy-code'), 'Copy script');
    });
    el('btn-dl-code').addEventListener('click', function () {
      var stem = CodeGen.stemFilename(el('cg-filename').value || 'dataset');
      var ext = state.codeLang === 'py' ? 'py' : 'R';
      downloadBlob('synthesize_' + stem + '.' + ext, el('cg-code-preview').textContent, 'text/plain;charset=utf-8');
    });

    // Credits citations copy buttons
    el('btn-copy-apa').addEventListener('click', function () {
      copyText(Examples.CITATIONS.apa, el('btn-copy-apa'), 'Copy APA references');
      el('citation-feedback').textContent = 'APA references copied to clipboard.';
    });
    el('btn-copy-bibtex').addEventListener('click', function () {
      copyText(Examples.CITATIONS.bibtex, el('btn-copy-bibtex'), 'Copy BibTeX');
      el('citation-feedback').textContent = 'BibTeX entries copied to clipboard.';
    });

    // Default to JS engine when running offline via file:// or standalone offline bundle
    if ((window.location.protocol === 'file:' || !WebRRunner) && el('synth-engine')) {
      el('synth-engine').value = 'js';
    }

    // Initialize Code Generator output immediately
    renderCodeGenOutput();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
