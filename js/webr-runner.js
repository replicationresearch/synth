(function (root) {
  'use strict';

  var Parser = (typeof module !== 'undefined' && module.exports && (!root.R2Synth || !root.R2Synth.Parser))
    ? require('./parser.js')
    : root.R2Synth.Parser;
  var ReportGen = (typeof module !== 'undefined' && module.exports && (!root.R2Synth || !root.R2Synth.ReportGen))
    ? require('./report-gen.js')
    : root.R2Synth.ReportGen;

  var WEBR_BASE_URL = 'https://webr.r-wasm.org/v0.4.2/';
  var WEBR_MJS_URL = WEBR_BASE_URL + 'webr.mjs';

  var cachedWebR = null;
  var initPromise = null;
  var installedPackages = Object.create(null);

  function rStringLiteral(s) {
    return '"' + String(s == null ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n') + '"';
  }

  function buildRVector(items) {
    return 'c(' + items.map(rStringLiteral).join(', ') + ')';
  }

  function binaryReaderExpr(ext, tmpPathLiteral) {
    if (ext === 'sav' || ext === 'zsav' || ext === 'por') {
      return { pkg: 'haven', expr: 'haven::read_sav(' + tmpPathLiteral + ', user_na = FALSE)' };
    }
    if (ext === 'dta') {
      return { pkg: 'haven', expr: 'haven::read_dta(' + tmpPathLiteral + ')' };
    }
    if (ext === 'xlsx' || ext === 'xls') {
      return { pkg: 'readxl', expr: 'readxl::read_excel(' + tmpPathLiteral + ', sheet = 1)' };
    }
    if (ext === 'rds') {
      return { pkg: null, expr: 'readRDS(' + tmpPathLiteral + ')' };
    }
    if (ext === 'rdata' || ext === 'rda') {
      return {
        pkg: null,
        expr: '(function() { e <- new.env(); nms <- load(' + tmpPathLiteral + ', envir = e); e[[nms[1]]] })()'
      };
    }
    return null;
  }

  function buildBinaryParseScript(ext, tmpInPath, tmpOutCsv) {
    var spec = binaryReaderExpr(ext, rStringLiteral(tmpInPath));
    if (!spec) {
      throw new Error('Unsupported binary file extension: .' + ext);
    }
    var lines = [
      'tryCatch({',
      spec.pkg ? ('  suppressPackageStartupMessages(library(' + spec.pkg + '))') : '  # base R reader',
      '  df <- ' + spec.expr,
      spec.pkg === 'haven'
        ? '  df <- haven::as_factor(df, only_labelled = TRUE)'
        : '  # keep non-haven columns',
      '  df <- as.data.frame(df, stringsAsFactors = FALSE, check.names = FALSE)',
      '  for (nm in names(df)) {',
      '    col <- df[[nm]]',
      '    if (inherits(col, "POSIXt") || inherits(col, "Date") || is.list(col)) {',
      '      df[[nm]] <- as.character(col)',
      '    }',
      '  }',
      '  utils::write.csv(df, ' + rStringLiteral(tmpOutCsv) + ', row.names = FALSE, na = "", fileEncoding = "UTF-8")',
      '  paste0("OK|", nrow(df), "|", ncol(df))',
      '}, error = function(e) {',
      '  paste0("ERR|", conditionMessage(e))',
      '})'
    ];
    return { pkg: spec.pkg, script: lines.join('\n') };
  }

  function buildSynthpopScript(activeCols, options, tmpInCsv, tmpOutCsv) {
    var colNames = activeCols.map(function (c) { return c.name; });
    var colTypes = activeCols.map(function (c) { return c.varType; });
    var rMethod = options.method === 'sample'
      ? 'sample'
      : ((options.method === 'copula' || options.method === 'parametric') ? 'parametric' : 'cart');
    var seed = Number.isFinite(Number(options.seed)) ? Math.round(Number(options.seed)) : 2026;
    var nSyn = Math.max(1, Math.min(50000, Math.round(Number(options.nSyn) || 1)));
    var minBucket = Math.max(2, Math.round(Number(options.minBucket) || 5));
    var smoothPct = Number(options.smoothPct) || 0;
    var clamp = options.clamp !== false;

    var lines = [
      'tryCatch({',
      '  suppressPackageStartupMessages(library(synthpop))',
      '  df_in <- utils::read.csv(' + rStringLiteral(tmpInCsv) + ', check.names = FALSE, stringsAsFactors = FALSE, na.strings = c("", "NA", "NaN"), fileEncoding = "UTF-8")',
      '  orig_col_names <- names(df_in)',
      '  safe_names <- make.names(orig_col_names, unique = TRUE)',
      '  name_map <- stats::setNames(orig_col_names, safe_names)',
      '  names(df_in) <- safe_names',
      '  expected_names <- ' + buildRVector(colNames),
      '  expected_types <- ' + buildRVector(colTypes),
      '  names(expected_types) <- safe_names[match(orig_col_names, expected_names)]',
      '  all_na_cols <- safe_names[vapply(df_in, function(x) all(is.na(x)), logical(1))]',
      '  work_cols <- setdiff(safe_names, all_na_cols)',
      '  df_work <- df_in[, work_cols, drop = FALSE]',
      '  syn_methods <- rep(' + rStringLiteral(rMethod) + ', ncol(df_work))',
      '  names(syn_methods) <- work_cols',
      '  orig_ranges <- list()',
      '  for (nm in work_cols) {',
      '    vtype <- expected_types[[nm]]',
      '    if (identical(vtype, "integer")) {',
      '      df_work[[nm]] <- suppressWarnings(as.integer(round(as.numeric(df_work[[nm]]))))',
      '    } else if (identical(vtype, "continuous")) {',
      '      df_work[[nm]] <- suppressWarnings(as.numeric(df_work[[nm]]))',
      '    } else {',
      '      df_work[[nm]] <- factor(as.character(df_work[[nm]]))',
      '    }',
      '    non_na <- df_work[[nm]][!is.na(df_work[[nm]])]',
      '    if (length(unique(non_na)) <= 1L) {',
      '      syn_methods[[nm]] <- "sample"',
      '    }',
      '    if (is.numeric(df_work[[nm]]) && length(non_na) > 0L) {',
      '      orig_ranges[[nm]] <- c(min(non_na), max(non_na), stats::sd(non_na))',
      '    }',
      '  }',
      '  min_b <- max(2L, min(' + minBucket + 'L, max(2L, as.integer(floor(nrow(df_work) / 3)))))',
      '  if (ncol(df_work) > 0L) {',
      '    syn_obj <- suppressMessages(suppressWarnings(synthpop::syn(',
      '      data = df_work,',
      '      method = syn_methods,',
      '      k = ' + nSyn + 'L,',
      '      seed = ' + seed + 'L,',
      '      cart.minbucket = min_b,',
      '      maxfaclevels = 60L,',
      '      print.flag = FALSE',
      '    )))',
      '    syn_work <- syn_obj$syn',
      '    rep_n <- tryCatch({',
      '      ru <- synthpop::replicated.uniques(syn_obj, df_work)',
      '      if (!is.null(ru$no.replications)) as.integer(ru$no.replications) else if (!is.null(ru$replications)) sum(ru$replications) else -1L',
      '    }, error = function(e) -1L)',
      '  } else {',
      '    syn_work <- data.frame(row.names = seq_len(' + nSyn + 'L))',
      '    rep_n <- 0L',
      '  }',
      '  set.seed(' + (seed + 17) + 'L)',
      '  for (nm in work_cols) {',
      '    vtype <- expected_types[[nm]]',
      '    if (identical(vtype, "continuous") || identical(vtype, "integer")) {',
      '      vec <- suppressWarnings(as.numeric(as.character(syn_work[[nm]])))',
      '      rng_info <- orig_ranges[[nm]]',
      '      if (!is.null(rng_info)) {',
      '        if (identical(vtype, "continuous") && ' + smoothPct + ' > 0 && !is.na(rng_info[3]) && rng_info[3] > 0) {',
      '          ok_idx <- !is.na(vec)',
      '          vec[ok_idx] <- vec[ok_idx] + stats::rnorm(sum(ok_idx), mean = 0, sd = (' + smoothPct + ' / 100) * rng_info[3])',
      '        }',
      '        if (' + (clamp ? 'TRUE' : 'FALSE') + ') {',
      '          vec[!is.na(vec) & vec < rng_info[1]] <- rng_info[1]',
      '          vec[!is.na(vec) & vec > rng_info[2]] <- rng_info[2]',
      '        }',
      '      }',
      '      if (identical(vtype, "integer")) {',
      '        vec <- as.integer(round(vec))',
      '      }',
      '      syn_work[[nm]] <- vec',
      '    } else {',
      '      syn_work[[nm]] <- as.character(syn_work[[nm]])',
      '    }',
      '  }',
      '  syn_out <- as.data.frame(stats::setNames(lapply(safe_names, function(nm) {',
      '    if (nm %in% all_na_cols) rep(NA, ' + nSyn + 'L) else syn_work[[nm]]',
      '  }), orig_col_names), check.names = FALSE, stringsAsFactors = FALSE)',
      '  utils::write.csv(syn_out, ' + rStringLiteral(tmpOutCsv) + ', row.names = FALSE, na = "", fileEncoding = "UTF-8")',
      '  paste0("OK|", rep_n)',
      '}, error = function(e) {',
      '  paste0("ERR|", conditionMessage(e))',
      '})'
    ];
    return lines.join('\n');
  }

  async function ensureWebR(onStatus) {
    if (cachedWebR) return cachedWebR;
    if (initPromise) return initPromise;

    initPromise = (async function () {
      if (typeof onStatus === 'function') {
        onStatus('Downloading WebR runtime (R WebAssembly in browser, ~15 MB first load)...');
      }
      var mod = await import(WEBR_MJS_URL);
      var webR = new mod.WebR({
        baseUrl: WEBR_BASE_URL,
        channelType: 3
      });
      await webR.init();
      cachedWebR = webR;
      return webR;
    })();

    try {
      return await initPromise;
    } catch (err) {
      initPromise = null;
      throw err;
    }
  }

  async function ensurePackages(webR, pkgs, onStatus) {
    for (var i = 0; i < pkgs.length; i++) {
      var pkg = pkgs[i];
      if (!pkg || installedPackages[pkg]) continue;
      if (typeof onStatus === 'function') {
        onStatus('Installing R package "' + pkg + '" inside local browser WebAssembly (cached for this session)...');
      }
      await webR.installPackages([pkg], { quiet: true, mount: true });
      installedPackages[pkg] = true;
    }
  }

  async function parseBinaryWithWebR(fileName, uint8Array, onStatus) {
    var m = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    var ext = m ? m[1] : '';
    var tmpIn = '/tmp/r2_upload.' + ext;
    var tmpOut = '/tmp/r2_parsed.csv';
    var built = buildBinaryParseScript(ext, tmpIn, tmpOut);

    var webR = await ensureWebR(onStatus);
    if (built.pkg) {
      await ensurePackages(webR, [built.pkg], onStatus);
    }

    if (typeof onStatus === 'function') {
      onStatus('Reading "' + fileName + '" locally in R...');
    }

    try {
      await webR.FS.writeFile(tmpIn, uint8Array);
      var resStr = await webR.evalRString(built.script);
      if (String(resStr).indexOf('ERR|') === 0) {
        throw new Error(String(resStr).slice(4));
      }
      var csvBytes = await webR.FS.readFile(tmpOut);
      return new TextDecoder('utf-8').decode(csvBytes);
    } finally {
      try { await webR.FS.unlink(tmpIn); } catch (e1) { /* ignore */ }
      try { await webR.FS.unlink(tmpOut); } catch (e2) { /* ignore */ }
    }
  }

  async function synthesizeWithWebR(config) {
    var rows = config.rows || [];
    var schema = config.schema || [];
    var onStatus = config.onStatus;
    var opts = Object.assign({
      method: 'cart',
      seed: 2026,
      nSyn: rows.length,
      minBucket: 5,
      smoothPct: 0,
      clamp: true
    }, config.options || {});

    var nOrig = rows.length;
    var nSyn = Math.max(1, Math.min(50000, Math.round(Number(opts.nSyn) || nOrig)));

    var activeCols = [];
    var synIdCols = [];
    var droppedCols = [];
    var outHeaders = [];

    for (var s = 0; s < schema.length; s++) {
      var item = schema[s];
      if (item.action === 'drop') {
        droppedCols.push(item.name);
      } else {
        outHeaders.push(item.name);
        if (item.action === 'syn_id') synIdCols.push(item);
        else activeCols.push(item);
      }
    }

    var synByCol = Object.create(null);
    var repUniques = null;

    if (activeCols.length > 0 && nOrig > 0) {
      var webR = await ensureWebR(onStatus);
      await ensurePackages(webR, ['synthpop'], onStatus);

      if (typeof onStatus === 'function') {
        onStatus('Running R synthpop::syn() locally on your browser CPU...');
      }

      var inHeaders = activeCols.map(function (c) { return c.name; });
      var inRows = rows.map(function (row) {
        return activeCols.map(function (c) { return row[c.index]; });
      });
      var inCsv = ReportGen.toCSV(inHeaders, inRows);
      var inBytes = new TextEncoder().encode(inCsv);

      var tmpIn = '/tmp/r2_syn_in.csv';
      var tmpOut = '/tmp/r2_syn_out.csv';
      var script = buildSynthpopScript(activeCols, Object.assign({}, opts, { nSyn: nSyn }), tmpIn, tmpOut);

      try {
        await webR.FS.writeFile(tmpIn, inBytes);
        var resStr = await webR.evalRString(script);
        if (String(resStr).indexOf('ERR|') === 0) {
          throw new Error(String(resStr).slice(4));
        }
        if (String(resStr).indexOf('OK|') === 0) {
          var parsedRep = parseInt(String(resStr).slice(3), 10);
          if (!Number.isNaN(parsedRep) && parsedRep >= 0) repUniques = parsedRep;
        }
        var outBytes = await webR.FS.readFile(tmpOut);
        var outCsvText = new TextDecoder('utf-8').decode(outBytes);
        var parsedOut = Parser.parseDelimitedText(outCsvText, ',');

        for (var cIdx = 0; cIdx < activeCols.length; cIdx++) {
          var metaCol = activeCols[cIdx];
          var isNum = metaCol.varType === 'continuous' || metaCol.varType === 'integer';
          var colArr = new Array(parsedOut.rows.length);
          for (var rIdx = 0; rIdx < parsedOut.rows.length; rIdx++) {
            var val = parsedOut.rows[rIdx][cIdx];
            if (val === null) {
              colArr[rIdx] = null;
            } else if (isNum) {
              var num = Number(val);
              colArr[rIdx] = Number.isFinite(num) ? (metaCol.varType === 'integer' ? Math.round(num) : num) : null;
            } else if (metaCol.varType === 'binary' && metaCol.min !== null && (val === '0' || val === '1')) {
              colArr[rIdx] = Number(val);
            } else {
              colArr[rIdx] = val;
            }
          }
          synByCol[metaCol.name] = colArr;
        }
      } finally {
        try { await webR.FS.unlink(tmpIn); } catch (e1) { /* ignore */ }
        try { await webR.FS.unlink(tmpOut); } catch (e2) { /* ignore */ }
      }
    }

    var synIdSet = Object.create(null);
    synIdCols.forEach(function (c) { synIdSet[c.name] = true; });
    var padWidth = Math.max(3, String(nSyn).length);
    var outRows = new Array(nSyn);

    for (var i = 0; i < nSyn; i++) {
      var outRow = new Array(outHeaders.length);
      for (var h = 0; h < outHeaders.length; h++) {
        var name = outHeaders[h];
        if (synIdSet[name]) {
          outRow[h] = 'SYN_' + String(i + 1).padStart(padWidth, '0');
        } else {
          outRow[h] = synByCol[name] ? synByCol[name][i] : null;
        }
      }
      outRows[i] = outRow;
    }

    return {
      headers: outHeaders,
      rows: outRows,
      meta: {
        engine: 'webr-synthpop',
        method: opts.method,
        seed: opts.seed,
        nOrig: nOrig,
        nSyn: nSyn,
        minBucket: opts.minBucket,
        smoothPct: opts.smoothPct,
        clamp: opts.clamp,
        droppedCols: droppedCols,
        synIdCols: synIdCols.map(function (c) { return c.name; }),
        synthesizedCols: activeCols.map(function (c) { return c.name; }),
        synthpopRepUniques: repUniques
      }
    };
  }

  var api = {
    WEBR_BASE_URL: WEBR_BASE_URL,
    buildBinaryParseScript: buildBinaryParseScript,
    buildSynthpopScript: buildSynthpopScript,
    parseBinaryWithWebR: parseBinaryWithWebR,
    synthesizeWithWebR: synthesizeWithWebR
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.WebRRunner = api;
})(typeof window !== 'undefined' ? window : globalThis);
