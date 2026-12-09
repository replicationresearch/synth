(function (root) {
  'use strict';

  function detectFormatFromFilename(filename) {
    var name = String(filename || '').trim().toLowerCase();
    if (name.endsWith('.sav') || name.endsWith('.zsav') || name.endsWith('.por')) return 'sav';
    if (name.endsWith('.dta')) return 'dta';
    if (name.endsWith('.xlsx') || name.endsWith('.xls')) return 'xlsx';
    if (name.endsWith('.tsv') || name.endsWith('.tab')) return 'tsv';
    if (name.endsWith('.rds')) return 'rds';
    if (name.endsWith('.rdata') || name.endsWith('.rda')) return 'rdata';
    if (name.endsWith('.csv')) return 'csv';
    return null;
  }

  function suggestVariableRole(name) {
    var lower = String(name || '').trim().toLowerCase();
    var piiRe = /^(e[-_]?mail|email_?addr.*|first_?name|last_?name|full_?name|surname|given_?name|name|phone|mobile|tel|telephone|address|street|zip|postal|postcode|ip|ip_?addr.*|ssn|dob|birth_?date|date_of_birth|comment|comments|note|notes|session_?notes|experimenter_?notes|remark|remarks|feedback|open_?ended|verbatim|transcript|free_?text)$/i;
    var piiSubRe = /(^|_)(email|mail|phone|mobile|address|street|ip_addr|comment|comments|note|notes|feedback|verbatim|transcript)(_|$)/i;
    if (piiRe.test(lower) || piiSubRe.test(lower)) return 'drop';

    var idRe = /^(id|pid|sid|rid|uid|subj|subject|participant|respondent|prolific|mturk|sona)$/i;
    var idAffixRe = /(^|_)(id|pid|sid|uid|prolific_id|mturk_id|sona_id)$|^(participant|subject|subj|respondent|case|prolific|mturk|sona)_(id|code|nr|num|number)$/i;
    if (idRe.test(lower) || idAffixRe.test(lower)) return 'syn_id';
    return 'synthesize';
  }

  function parseVariableInput(rawText) {
    var text = String(rawText || '').trim();
    if (!text) return [];
    var parts = text.split(/[\r\n,;\t]+/);
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var clean = parts[i].trim().replace(/^["'`]|["'`]$/g, '');
      if (clean && !seen[clean]) {
        seen[clean] = true;
        out.push({ name: clean, role: suggestVariableRole(clean) });
      }
    }
    return out;
  }

  function stemFilename(filename) {
    var base = String(filename || 'dataset').trim().split(/[\\/]/).pop() || 'dataset';
    return base.replace(/\.[^.]+$/, '') || 'dataset';
  }

  function escapeSingleQuoted(s) {
    return String(s || '').replace(/\\/g, '/').replace(/'/g, "\\'");
  }

  function formatRVector(items) {
    return 'c(' + items.map(function (v) { return '"' + String(v).replace(/"/g, '\\"') + '"'; }).join(', ') + ')';
  }

  function formatPyList(items) {
    return '[' + items.map(function (v) { return '"' + String(v).replace(/"/g, '\\"') + '"'; }).join(', ') + ']';
  }

  function buildRReadSnippet(filename, format) {
    var pathLit = '"' + escapeSingleQuoted(filename) + '"';
    if (format === 'sav') {
      return [
        '# Load SPSS (.sav) file cleanly without user-defined value attributes breaking synthpop',
        'library(haven)',
        'raw_df <- haven::read_sav(' + pathLit + ')',
        'raw_df <- as.data.frame(haven::as_factor(raw_df, only_labelled = TRUE))'
      ].join('\n');
    }
    if (format === 'dta') {
      return [
        '# Load Stata (.dta) file',
        'library(haven)',
        'raw_df <- haven::read_dta(' + pathLit + ')',
        'raw_df <- as.data.frame(haven::as_factor(raw_df, only_labelled = TRUE))'
      ].join('\n');
    }
    if (format === 'xlsx') {
      return [
        '# Load Excel (.xlsx / .xls) file',
        'library(readxl)',
        'raw_df <- as.data.frame(readxl::read_excel(' + pathLit + ', sheet = 1))'
      ].join('\n');
    }
    if (format === 'tsv') {
      return [
        '# Load tab-separated (.tsv) file',
        'raw_df <- utils::read.delim(' + pathLit + ', stringsAsFactors = FALSE, na.strings = c("", "NA", "NaN", "."))'
      ].join('\n');
    }
    if (format === 'rds') {
      return [
        '# Load R serialized data frame (.rds)',
        'raw_df <- as.data.frame(readRDS(' + pathLit + '))'
      ].join('\n');
    }
    if (format === 'rdata') {
      return [
        '# Load R workspace (.RData / .rda) — adjust object name if needed',
        'env_in <- new.env()',
        'loaded_names <- load(' + pathLit + ', envir = env_in)',
        'raw_df <- as.data.frame(env_in[[loaded_names[1]]])'
      ].join('\n');
    }
    return [
      '# Load CSV file (use read.csv2 if your file is semicolon-delimited)',
      'raw_df <- utils::read.csv(' + pathLit + ', stringsAsFactors = FALSE, na.strings = c("", "NA", "NaN", "."))'
    ].join('\n');
  }

  function generateRCode(cfg) {
    var filename = (cfg && cfg.filename) ? cfg.filename.trim() : 'study_data.sav';
    var format = (cfg && cfg.format) || detectFormatFromFilename(filename) || 'sav';
    var stem = stemFilename(filename);
    var seed = Number.isFinite(Number(cfg && cfg.seed)) ? Math.round(Number(cfg.seed)) : 2026;
    var nSyn = (cfg && cfg.nSyn && Number(cfg.nSyn) > 0) ? Math.round(Number(cfg.nSyn)) : null;
    var method = (cfg && cfg.method) || 'cart';
    var minBucket = Math.max(2, Math.round(Number(cfg && cfg.minBucket) || 5));
    var includeDisclosure = cfg && cfg.includeDisclosure !== false;
    var includeReadme = cfg && cfg.includeReadme !== false;
    var vars = Array.isArray(cfg && cfg.variables) ? cfg.variables : [];

    var synCols = vars.filter(function (v) { return v.role === 'synthesize'; }).map(function (v) { return v.name; });
    var idCols = vars.filter(function (v) { return v.role === 'syn_id'; }).map(function (v) { return v.name; });
    var dropCols = vars.filter(function (v) { return v.role === 'drop'; }).map(function (v) { return v.name; });

    var pkgNote = format === 'sav' || format === 'dta' ? ', "haven"' : (format === 'xlsx' ? ', "readxl"' : '');
    var kArg = nSyn ? String(nSyn) : 'nrow(df_for_syn)';

    var lines = [
      '# ============================================================================',
      '# R2 Synthetic Data Generator — Local Reproducible R Script (synthpop)',
      '# Generated for: ' + filename + ' (https://www.replicationresearch.org/synth/)',
      '#',
      '# Method credit: Nowok, B., Raab, G. M., & Dibben, C. (2016).',
      '# synthpop: Bespoke Creation of Synthetic Data in R. JSS, 74(11), 1-26.',
      '# https://doi.org/10.18637/jss.v074.i11',
      '# ============================================================================',
      '',
      '# One-time package install (uncomment if needed):',
      '# install.packages(c("synthpop"' + pkgNote + '))',
      '',
      'library(synthpop)',
      '',
      buildRReadSnippet(filename, format),
      ''
    ];

    if (vars.length > 0) {
      lines.push('# 1. Configure variable roles specified in the R2 Synth interface');
      lines.push('drop_cols <- ' + (dropCols.length ? formatRVector(dropCols) : 'character(0)'));
      lines.push('id_cols   <- ' + (idCols.length ? formatRVector(idCols) : 'character(0)'));
      if (synCols.length > 0) {
        lines.push('keep_cols <- ' + formatRVector(synCols));
        lines.push('missing_vars <- setdiff(c(keep_cols, id_cols, drop_cols), names(raw_df))');
        lines.push('if (length(missing_vars) > 0) warning("Variables not found in dataset: ", paste(missing_vars, collapse = ", "))');
        lines.push('df_for_syn <- raw_df[, intersect(keep_cols, names(raw_df)), drop = FALSE]');
      } else {
        lines.push('df_for_syn <- raw_df[, setdiff(names(raw_df), c(drop_cols, id_cols)), drop = FALSE]');
      }
      lines.push('');
    } else {
      lines.push('# 1. Screen out direct identifiers / high-cardinality free text before synthesis');
      lines.push('id_or_pii_pattern <- "^(id|pid|uid|participant_id|subject_id|subj_id|name|email|phone|notes?|comments?)$"');
      lines.push('auto_id_cols <- names(raw_df)[grepl(id_or_pii_pattern, tolower(names(raw_df)))]');
      lines.push('high_uniq_char <- names(raw_df)[vapply(raw_df, function(x) {');
      lines.push('  is.character(x) && length(unique(x[!is.na(x)])) >= 10 && length(unique(x[!is.na(x)])) / sum(!is.na(x)) > 0.85');
      lines.push('}, logical(1))]');
      lines.push('drop_or_id_cols <- unique(c(auto_id_cols, high_uniq_char))');
      lines.push('if (length(drop_or_id_cols) > 0) {');
      lines.push('  message("Excluding potential identifier/free-text columns (add SYN IDs after): ", paste(drop_or_id_cols, collapse = ", "))');
      lines.push('}');
      lines.push('df_for_syn <- raw_df[, setdiff(names(raw_df), drop_or_id_cols), drop = FALSE]');
      lines.push('id_cols <- intersect(auto_id_cols, names(raw_df))');
      lines.push('');
    }

    lines.push('# Convert remaining character columns with manageable levels to factors for synthpop');
    lines.push('is_char <- vapply(df_for_syn, is.character, logical(1))');
    lines.push('df_for_syn[is_char] <- lapply(df_for_syn[is_char], factor)');
    lines.push('');

    var synMethodArg = method === 'parametric' ? '"parametric"' : (method === 'sample' ? '"sample"' : '"cart"');
    lines.push('# 2. Run reproducible synthetic data generation');
    lines.push('syn_obj <- synthpop::syn(');
    lines.push('  data = df_for_syn,');
    lines.push('  method = ' + synMethodArg + ',');
    lines.push('  k = ' + kArg + ',');
    lines.push('  seed = ' + seed + ',');
    if (method === 'cart') {
      lines.push('  cart.minbucket = ' + minBucket + ',');
    }
    lines.push('  maxfaclevels = 60,');
    lines.push('  print.flag = TRUE');
    lines.push(')');
    lines.push('');
    lines.push('syn_df <- syn_obj$syn');
    lines.push('');
    lines.push('# Re-attach clean sequential synthetic IDs (zero link to real IDs)');
    lines.push('for (id_name in id_cols) {');
    lines.push('  syn_df[[id_name]] <- sprintf("SYN_%03d", seq_len(nrow(syn_df)))');
    lines.push('}');
    lines.push('');

    if (includeDisclosure) {
      lines.push('# 3. Compare utility & check replicated uniques disclosure risk');
      lines.push('print(synthpop::compare(syn_obj, df_for_syn, stat = "percents"))');
      lines.push('rep_uniques <- synthpop::replicated.uniques(syn_obj, df_for_syn)');
      lines.push('print(rep_uniques)');
      lines.push('');
    }

    lines.push('# 4. Export explicitly labeled synthetic CSV (never overwrite raw data)');
    lines.push('out_csv <- "synthetic_' + stem + '.csv"');
    lines.push('utils::write.csv(syn_df, out_csv, row.names = FALSE)');
    lines.push('message("Saved synthetic dataset: ", out_csv, " (", nrow(syn_df), " rows x ", ncol(syn_df), " cols)")');

    if (includeReadme) {
      lines.push('');
      lines.push('readme_lines <- c(');
      lines.push('  "# SYNTHETIC DATASET - CONTAINS NO REAL PARTICIPANT DATA",');
      lines.push('  "",');
      lines.push('  paste0("Generated locally with R synthpop (seed = ' + seed + ', method = ' + method + ')."),');
      lines.push('  "Intended solely to verify code/pipeline execution without disclosing real records.",');
      lines.push('  "Do NOT pool these synthetic rows as empirical observations in meta-analyses."');
      lines.push(')');
      lines.push('writeLines(readme_lines, "README_SYNTHETIC_DATA.md")');
    }

    return lines.join('\n');
  }

  function buildPythonReadSnippet(filename, format) {
    var pathLit = '"' + escapeSingleQuoted(filename) + '"';
    if (format === 'sav') {
      return [
        '# Load SPSS (.sav) file using pyreadstat (or pandas.read_spss)',
        'import pyreadstat',
        'raw_df, meta = pyreadstat.read_sav(' + pathLit + ', apply_value_formats=True)'
      ].join('\n');
    }
    if (format === 'dta') {
      return 'raw_df = pd.read_stata(' + pathLit + ')';
    }
    if (format === 'xlsx') {
      return 'raw_df = pd.read_excel(' + pathLit + ', sheet_name=0)';
    }
    if (format === 'tsv') {
      return 'raw_df = pd.read_csv(' + pathLit + ', sep="\\t", na_values=["", "NA", "NaN", "."])';
    }
    if (format === 'rds' || format === 'rdata') {
      return [
        '# Load R data file using pyreadr (pip install pyreadr)',
        'import pyreadr',
        'res = pyreadr.read_r(' + pathLit + ')',
        'raw_df = next(iter(res.values())).copy()'
      ].join('\n');
    }
    return [
      '# Load CSV file (auto-handles comma or semicolon delimiter)',
      'raw_df = pd.read_csv(' + pathLit + ', sep=None, engine="python", na_values=["", "NA", "NaN", "."])'
    ].join('\n');
  }

  function generatePythonCode(cfg) {
    var filename = (cfg && cfg.filename) ? cfg.filename.trim() : 'study_data.sav';
    var format = (cfg && cfg.format) || detectFormatFromFilename(filename) || 'sav';
    var stem = stemFilename(filename);
    var seed = Number.isFinite(Number(cfg && cfg.seed)) ? Math.round(Number(cfg.seed)) : 2026;
    var nSyn = (cfg && cfg.nSyn && Number(cfg.nSyn) > 0) ? Math.round(Number(cfg.nSyn)) : null;
    var method = (cfg && cfg.method) || 'cart';
    var pyMethod = method === 'sample' ? 'sample' : 'cart';
    var minBucket = Math.max(2, Math.round(Number(cfg && cfg.minBucket) || 5));
    var includeDisclosure = cfg && cfg.includeDisclosure !== false;
    var includeReadme = cfg && cfg.includeReadme !== false;
    var vars = Array.isArray(cfg && cfg.variables) ? cfg.variables : [];

    var synCols = vars.filter(function (v) { return v.role === 'synthesize'; }).map(function (v) { return v.name; });
    var idCols = vars.filter(function (v) { return v.role === 'syn_id'; }).map(function (v) { return v.name; });
    var dropCols = vars.filter(function (v) { return v.role === 'drop'; }).map(function (v) { return v.name; });

    var extraPkg = format === 'sav' ? ' pyreadstat' : (format === 'xlsx' ? ' openpyxl' : (format === 'rds' || format === 'rdata' ? ' pyreadr' : ''));
    var lines = [
      '"""',
      'R2 Synthetic Data Generator — Python Fallback Script (Sequential CART)',
      'Generated for: ' + escapeSingleQuoted(filename) + ' (https://www.replicationresearch.org/synth/)',
      '',
      'TIP: When R is available, prefer the R synthpop script (https://doi.org/10.18637/jss.v074.i11).',
      'This Python fallback implements Reiter (2005) sequential CART synthesis with leaf',
      'donor sampling using pandas + scikit-learn.',
      'One-time install: pip install numpy pandas scikit-learn' + extraPkg,
      '"""',
      'import re',
      'from pathlib import Path',
      'import numpy as np',
      'import pandas as pd',
      'from sklearn.tree import DecisionTreeRegressor, DecisionTreeClassifier',
      '',
      buildPythonReadSnippet(filename, format),
      'SEED = ' + seed,
      'N_SYN = ' + (nSyn ? String(nSyn) : 'len(raw_df)'),
      'MIN_BUCKET = ' + minBucket,
      'METHOD = "' + pyMethod + '"  # "cart" (sequential trees) or "sample" (independent marginals)',
      ''
    ];

    if (vars.length > 0) {
      lines.push('DROP_COLS = ' + formatPyList(dropCols));
      lines.push('ID_COLS = ' + formatPyList(idCols));
      if (synCols.length > 0) {
        lines.push('KEEP_COLS = [c for c in ' + formatPyList(synCols) + ' if c in raw_df.columns]');
        lines.push('df_for_syn = raw_df[KEEP_COLS].copy()');
      } else {
        lines.push('exclude = set(DROP_COLS + ID_COLS)');
        lines.push('df_for_syn = raw_df[[c for c in raw_df.columns if c not in exclude]].copy()');
      }
    } else {
      lines.push('id_pat = re.compile(r"^(id|pid|uid|participant_id|subject_id|subj_id|name|email|phone|notes?|comments?)$", re.I)');
      lines.push('ID_COLS = [c for c in raw_df.columns if id_pat.match(str(c))]');
      lines.push('free_text_cols = [');
      lines.push('    c for c in raw_df.columns');
      lines.push('    if c not in ID_COLS and not pd.api.types.is_numeric_dtype(raw_df[c])');
      lines.push('    and raw_df[c].dropna().nunique() >= 10');
      lines.push('    and (raw_df[c].dropna().nunique() / max(len(raw_df[c].dropna()), 1)) > 0.85');
      lines.push(']');
      lines.push('exclude = set(ID_COLS + free_text_cols)');
      lines.push('df_for_syn = raw_df[[c for c in raw_df.columns if c not in exclude]].copy()');
    }

    lines.push('');
    lines.push('def encode_predictors(df_pred):');
    lines.push('    parts = []');
    lines.push('    for col in df_pred.columns:');
    lines.push('        s = df_pred[col]');
    lines.push('        if pd.api.types.is_numeric_dtype(s) and not pd.api.types.is_bool_dtype(s):');
    lines.push('            med = s.median()');
    lines.push('            parts.append(s.fillna(0.0 if pd.isna(med) else med).astype(float).rename(col))');
    lines.push('            if s.isna().any():');
    lines.push('                parts.append(s.isna().astype(float).rename(f"{col}__isna"))');
    lines.push('        else:');
    lines.push('            dummies = pd.get_dummies(s.astype(object).fillna("__MISSING__").astype(str), prefix=str(col), dtype=float)');
    lines.push('            parts.append(dummies)');
    lines.push('    return pd.concat(parts, axis=1) if parts else pd.DataFrame(index=df_pred.index)');
    lines.push('');
    lines.push('def synthesize_dataframe(df, method="cart", n_syn=None, seed=2026, min_bucket=5):');
    lines.push('    rng = np.random.default_rng(seed)');
    lines.push('    n_syn = len(df) if n_syn is None else int(n_syn)');
    lines.push('    syn = pd.DataFrame(index=range(n_syn))');
    lines.push('    cols = list(df.columns)');
    lines.push('    for j, col in enumerate(cols):');
    lines.push('        orig_s = df[col]');
    lines.push('        is_num = pd.api.types.is_numeric_dtype(orig_s) and not pd.api.types.is_bool_dtype(orig_s)');
    lines.push('        if j == 0 or method == "sample":');
    lines.push('            idx = rng.integers(0, len(orig_s), size=n_syn)');
    lines.push('            syn[col] = orig_s.iloc[idx].to_numpy()');
    lines.push('            continue');
    lines.push('        pred_cols = cols[:j]');
    lines.push('        both_enc = encode_predictors(pd.concat([df[pred_cols], syn[pred_cols]], ignore_index=True))');
    lines.push('        X_tr = both_enc.iloc[:len(df)].to_numpy()');
    lines.push('        X_te = both_enc.iloc[len(df):].to_numpy()');
    lines.push('        is_miss = orig_s.isna().to_numpy()');
    lines.push('        if is_miss.sum() >= 2 and (~is_miss).sum() >= 2:');
    lines.push('            m_clf = DecisionTreeClassifier(min_samples_leaf=max(2, min_bucket), max_depth=4, random_state=seed + j)');
    lines.push('            m_clf.fit(X_tr, is_miss.astype(int))');
    lines.push('            tr_m_leaves = m_clf.apply(X_tr)');
    lines.push('            te_m_leaves = m_clf.apply(X_te)');
    lines.push('            syn_miss = np.array([bool(rng.choice(is_miss[tr_m_leaves == lf])) for lf in te_m_leaves])');
    lines.push('        else:');
    lines.push('            syn_miss = rng.random(n_syn) < float(is_miss.mean())');
    lines.push('        obs_mask = ~is_miss');
    lines.push('        out_vals = np.empty(n_syn, dtype=object)');
    lines.push('        out_vals[syn_miss] = None');
    lines.push('        if (~syn_miss).any() and obs_mask.any():');
    lines.push('            y_obs = orig_s.iloc[obs_mask].to_numpy()');
    lines.push('            X_obs = X_tr[obs_mask]');
    lines.push('            if is_num:');
    lines.push('                tree = DecisionTreeRegressor(min_samples_leaf=max(2, min_bucket), max_depth=6, random_state=seed + 100 + j)');
    lines.push('                tree.fit(X_obs, y_obs.astype(float))');
    lines.push('            else:');
    lines.push('                tree = DecisionTreeClassifier(min_samples_leaf=max(2, min_bucket), max_depth=6, random_state=seed + 100 + j)');
    lines.push('                tree.fit(X_obs, y_obs.astype(str))');
    lines.push('            tr_leaves = tree.apply(X_obs)');
    lines.push('            te_leaves = tree.apply(X_te[~syn_miss])');
    lines.push('            pool = {lf: y_obs[tr_leaves == lf] for lf in np.unique(tr_leaves)}');
    lines.push('            out_vals[~syn_miss] = [rng.choice(pool[lf]) for lf in te_leaves]');
    lines.push('        syn[col] = pd.to_numeric(pd.Series(out_vals), errors="coerce") if is_num else pd.Series(out_vals)');
    lines.push('    return syn');
    lines.push('');
    lines.push('syn_df = synthesize_dataframe(df_for_syn, method=METHOD, n_syn=N_SYN, seed=SEED, min_bucket=MIN_BUCKET)');
    lines.push('');
    lines.push('for id_col in ID_COLS:');
    lines.push('    if id_col in raw_df.columns:');
    lines.push('        syn_df.insert(0, id_col, [f"SYN_{i + 1:03d}" for i in range(len(syn_df))])');
    lines.push('');

    if (includeDisclosure) {
      lines.push('# Replicated-uniques disclosure check on synthesized columns');
      lines.push('check_cols = [c for c in df_for_syn.columns]');
      lines.push('orig_keys = df_for_syn[check_cols].round(3).astype(str).agg("|".join, axis=1)');
      lines.push('syn_keys = syn_df[check_cols].round(3).astype(str).agg("|".join, axis=1)');
      lines.push('unique_orig = set(orig_keys[orig_keys.map(orig_keys.value_counts()) == 1])');
      lines.push('replicated_uniques = int(syn_keys.isin(unique_orig).sum())');
      lines.push('print(f"Replicated unique original rows: {replicated_uniques} / {len(syn_df)}")');
      lines.push('');
      lines.push('# Quick univariate summary comparison');
      lines.push('num_cols = df_for_syn.select_dtypes(include=[np.number]).columns');
      lines.push('if len(num_cols):');
      lines.push('    comp = pd.DataFrame({');
      lines.push('        "orig_mean": df_for_syn[num_cols].mean(),');
      lines.push('        "syn_mean": syn_df[num_cols].mean(),');
      lines.push('        "orig_sd": df_for_syn[num_cols].std(),');
      lines.push('        "syn_sd": syn_df[num_cols].std(),');
      lines.push('    }).round(3)');
      lines.push('    print(comp)');
      lines.push('');
    }

    lines.push('out_path = Path("synthetic_' + stem + '.csv")');
    lines.push('syn_df.to_csv(out_path, index=False)');
    lines.push('print(f"Saved {out_path} ({syn_df.shape[0]} rows x {syn_df.shape[1]} cols)")');

    if (includeReadme) {
      lines.push('');
      lines.push('Path("README_SYNTHETIC_DATA.md").write_text(');
      lines.push('    "# SYNTHETIC DATASET - CONTAINS NO REAL PARTICIPANT DATA\\n\\n"');
      lines.push('    f"Generated locally in Python (seed={SEED}, method={METHOD}).\\n"');
      lines.push('    "Intended solely for code and pipeline verification; do not pool in meta-analyses.\\n",');
      lines.push('    encoding="utf-8"');
      lines.push(')');
    }

    return lines.join('\n');
  }

  var api = {
    detectFormatFromFilename: detectFormatFromFilename,
    suggestVariableRole: suggestVariableRole,
    parseVariableInput: parseVariableInput,
    stemFilename: stemFilename,
    generateRCode: generateRCode,
    generatePythonCode: generatePythonCode
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.CodeGen = api;
})(typeof window !== 'undefined' ? window : globalThis);
