'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var PRNG = require('../js/prng.js');
var Parser = require('../js/parser.js');
var Engine = require('../js/synth-engine.js');
var Stats = require('../js/stats.js');
var CodeGen = require('../js/code-gen.js');
var ReportGen = require('../js/report-gen.js');
var Zip = require('../js/zip.js');
var Examples = require('../js/examples.js');
var WebRRunner = require('../js/webr-runner.js');

var ROOT = path.resolve(__dirname, '..');

function runTest(name, fn) {
  fn();
  console.log('PASS:', name);
}

runTest('PRNG determinism and normal quantile accuracy', function () {
  var a = PRNG.createPRNG(2026);
  var b = PRNG.createPRNG(2026);
  for (var i = 0; i < 25; i++) {
    assert.strictEqual(a.next(), b.next());
  }
  assert.ok(Math.abs(PRNG.normCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(PRNG.normInv(0.5)) < 1e-8);
  assert.ok(Math.abs(PRNG.normCdf(PRNG.normInv(0.8413447)) - 0.8413447) < 1e-6);
});

runTest('Parser handles quotes, newlines, BOM, TSV, semicolon decimal commas, and JSON', function () {
  var csv = '\uFEFFid,group,score,note\r\n"1","ctrl, A",4.5,"line 1\nline 2"\r\n2,"treat ""B""",NA,"ok"\r\n';
  var res = Parser.parseDatasetText(csv, 'test.csv');
  assert.deepStrictEqual(res.headers, ['id', 'group', 'score', 'note']);
  assert.strictEqual(res.rows.length, 2);
  assert.strictEqual(res.rows[0][1], 'ctrl, A');
  assert.strictEqual(res.rows[0][2], 4.5);
  assert.strictEqual(res.rows[0][3], 'line 1\nline 2');
  assert.strictEqual(res.rows[1][1], 'treat "B"');
  assert.strictEqual(res.rows[1][2], null);

  var semiCsv = 'vp_id;condition;rt_sec\nS1;A;1,25\nS2;B;2,75\n';
  var semiRes = Parser.parseDatasetText(semiCsv, 'eu.csv');
  assert.strictEqual(semiRes.delimiter, ';');
  assert.strictEqual(semiRes.rows[0][2], 1.25);
  assert.strictEqual(semiRes.rows[1][2], 2.75);

  var tsv = 'a\tb\n10\t20\n30\t.\n';
  var tsvRes = Parser.parseDatasetText(tsv, 'data.tsv');
  assert.strictEqual(tsvRes.delimiter, '\t');
  assert.strictEqual(tsvRes.rows[1][1], null);

  var jsonStr = JSON.stringify([{ participant_id: 'P1', val: 3 }, { participant_id: 'P2', val: 5 }]);
  var jsonRes = Parser.parseDatasetText(jsonStr, 'data.json');
  assert.strictEqual(jsonRes.format, 'json');
  assert.strictEqual(jsonRes.rows[1][1], 5);

  assert.strictEqual(Parser.detectBinaryFormat('survey.SAV').format, 'sav');
  assert.strictEqual(Parser.detectBinaryFormat('panel.dta').format, 'dta');
  assert.strictEqual(Parser.detectBinaryFormat('sheet.xlsx').format, 'xlsx');
  assert.strictEqual(Parser.detectBinaryFormat('data.rds').format, 'rds');
  assert.strictEqual(Parser.detectBinaryFormat('plain.csv'), null);
});

runTest('Schema inference & privacy auto-detection on example dataset', function () {
  var parsed = Parser.parseDatasetText(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
  assert.strictEqual(parsed.rows.length, 60);
  var schema = Parser.inferSchema(parsed.headers, parsed.rows);
  var byName = {};
  schema.forEach(function (c) { byName[c.name] = c; });

  assert.strictEqual(byName.participant_id.action, 'syn_id');
  assert.strictEqual(byName.contact_email.action, 'drop');
  assert.strictEqual(byName.session_notes.action, 'drop');
  assert.strictEqual(byName.condition.action, 'synthesize');
  assert.strictEqual(byName.condition.varType, 'binary');
  assert.strictEqual(byName.likert_engagement.varType, 'integer');
  assert.strictEqual(byName.aqs_sociability.varType, 'continuous');
  assert.strictEqual(byName.passed_check.varType, 'binary');
});

runTest('Sequential CART synthesis is deterministic, preserves Likert bounds, correlations, and excludes PII', function () {
  var parsed = Parser.parseDatasetText(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
  var schema = Parser.inferSchema(parsed.headers, parsed.rows);

  var r1 = Engine.synthesize({ headers: parsed.headers, rows: parsed.rows, schema: schema, options: { method: 'cart', seed: 2026, nSyn: 60, minBucket: 5, smoothPct: 0, clamp: true } });
  var r2 = Engine.synthesize({ headers: parsed.headers, rows: parsed.rows, schema: schema, options: { method: 'cart', seed: 2026, nSyn: 60, minBucket: 5, smoothPct: 0, clamp: true } });

  assert.strictEqual(ReportGen.toCSV(r1.headers, r1.rows), ReportGen.toCSV(r2.headers, r2.rows));
  assert.strictEqual(r1.headers.indexOf('contact_email'), -1);
  assert.strictEqual(r1.headers.indexOf('session_notes'), -1);
  assert.strictEqual(r1.rows[0][0], 'SYN_001');

  var likIdx = r1.headers.indexOf('likert_engagement');
  r1.rows.forEach(function (row) {
    var v = row[likIdx];
    assert.ok(v === null || (Number.isInteger(v) && v >= 1 && v <= 5), 'Likert integer out of bounds: ' + v);
  });

  var evalRes = Stats.evaluateSynthesis(parsed, r1, schema);
  assert.ok(evalRes.correlations.meanAbsDiff < 0.20, 'Expected low mean |Delta r| for CART, got ' + evalRes.correlations.meanAbsDiff);

  var socPair = evalRes.correlations.pairs.find(function (p) {
    return (p.varA === 'aqs_sociability' && p.varB === 'aqs_proximity') || (p.varB === 'aqs_sociability' && p.varA === 'aqs_proximity');
  });
  assert.ok(socPair && socPair.synR < -0.15, 'Expected negative correlation between sociability & proximity preserved, got ' + (socPair && socPair.synR));
});

runTest('Gaussian Copula & Independent Marginals behave correctly (including collinear edge case)', function () {
  var parsed = Parser.parseDatasetText(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
  var schema = Parser.inferSchema(parsed.headers, parsed.rows);

  var cop = Engine.synthesize({ headers: parsed.headers, rows: parsed.rows, schema: schema, options: { method: 'copula', seed: 2026, nSyn: 120, clamp: true } });
  var evalCop = Stats.evaluateSynthesis(parsed, cop, schema);
  assert.ok(evalCop.correlations.meanAbsDiff < 0.20, 'Copula mean |Delta r| should be < 0.20, got ' + evalCop.correlations.meanAbsDiff);

  // Collinear edge case for Cholesky PSD fallback
  var dupCsv = 'x,y\n1,1\n2,2\n3,3\n4,4\n5,5\n6,6\n';
  var dupParsed = Parser.parseDatasetText(dupCsv, 'dup.csv');
  var dupSchema = Parser.inferSchema(dupParsed.headers, dupParsed.rows);
  var dupCop = Engine.synthesize({ headers: dupParsed.headers, rows: dupParsed.rows, schema: dupSchema, options: { method: 'copula', seed: 7, nSyn: 20 } });
  dupCop.rows.forEach(function (r) {
    assert.ok(Number.isFinite(r[0]) && Number.isFinite(r[1]));
  });

  // Independent Marginals breaks strong correlations
  var samp = Engine.synthesize({ headers: parsed.headers, rows: parsed.rows, schema: schema, options: { method: 'sample', seed: 2026, nSyn: 120 } });
  var evalSamp = Stats.evaluateSynthesis(parsed, samp, schema);
  var strongest = evalSamp.correlations.pairs[0];
  assert.ok(Math.abs(strongest.synR) < Math.abs(strongest.origR) - 0.25, 'Independent marginals should attenuate strong correlations');
});

runTest('Disclosure check detects exact row duplicates cleanly', function () {
  var orig = [[1, 'A'], [2, 'B'], [3, 'C'], [3, 'C']];
  var synWithMatch = [[1, 'A'], [9, 'Z'], [3, 'C']];
  var disc = Stats.computeDisclosure(orig, [0, 1], synWithMatch, [0, 1], [{ origIdx: 0, synIdx: 0 }]);
  assert.strictEqual(disc.origUniqueRows, 2);
  assert.strictEqual(disc.replicatedUniques, 1);
  assert.strictEqual(disc.exactRowMatches, 2);
  assert.strictEqual(disc.dcrMin, 0);
});

runTest('CodeGen produces valid R and Python scripts across formats and variable states', function () {
  ['sav', 'dta', 'xlsx', 'csv', 'tsv', 'rds', 'rdata'].forEach(function (fmt) {
    var rCode = CodeGen.generateRCode({
      filename: 'data_file.' + (fmt === 'rdata' ? 'RData' : fmt),
      format: fmt,
      method: 'cart',
      seed: 123,
      nSyn: 50,
      variables: [
        { name: 'participant_id', role: 'syn_id' },
        { name: 'email', role: 'drop' },
        { name: 'score', role: 'synthesize' }
      ]
    });
    assert.ok(rCode.indexOf('synthpop::syn(') !== -1);
    assert.ok(rCode.indexOf('SYN_%03d') !== -1);
    assert.ok(rCode.indexOf('replicated.uniques') !== -1);

    var pyCode = CodeGen.generatePythonCode({
      filename: 'C:\\Users\\researcher\\data_file.' + (fmt === 'rdata' ? 'RData' : fmt),
      format: fmt,
      method: 'cart',
      seed: 123,
      variables: []
    });
    assert.ok(pyCode.indexOf('\\Users') === -1, 'Windows backslash in Python docstring would trigger unicodeescape');
    assert.ok(pyCode.indexOf('DecisionTreeRegressor') !== -1);
    assert.ok(pyCode.indexOf('replicated_uniques') !== -1);
  });
});

runTest('HTML report & README contain zero raw PII or participant records', function () {
  var parsed = Parser.parseDatasetText(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
  var schema = Parser.inferSchema(parsed.headers, parsed.rows);
  var syn = Engine.synthesize({ headers: parsed.headers, rows: parsed.rows, schema: schema, options: { method: 'cart', seed: 2026 } });
  syn.meta.sourceName = Examples.EXAMPLE_FILENAME;
  var evalRes = Stats.evaluateSynthesis(parsed, syn, schema);

  var htmlReport = ReportGen.buildHtmlReport(evalRes, syn.meta);
  var readmeMd = ReportGen.buildReadmeMd(evalRes, syn.meta);

  assert.ok(htmlReport.indexOf('THIS IS A SYNTHETIC DATASET') !== -1);
  assert.ok(htmlReport.indexOf('@example.invalid') === -1, 'Dropped email leaked into HTML report!');
  assert.ok(htmlReport.indexOf('P_1001') === -1, 'Raw participant ID leaked into HTML report!');
  assert.ok(readmeMd.indexOf('SYNTHETIC DATASET') !== -1);
  assert.ok(readmeMd.indexOf('Nowok, B., Raab, G. M., & Dibben, C. (2016)') !== -1);
});

runTest('WebRRunner generates valid R scripts for binary import & synthpop synthesis', function () {
  ['sav', 'dta', 'xlsx', 'rds', 'rdata'].forEach(function (ext) {
    var b = WebRRunner.buildBinaryParseScript(ext, '/tmp/in.' + ext, '/tmp/out.csv');
    assert.ok(b.script.indexOf('write.csv') !== -1);
    assert.ok(b.script.indexOf('tryCatch') !== -1);
  });

  var parsed = Parser.parseDatasetText(Examples.EXAMPLE_DATASET_CSV, Examples.EXAMPLE_FILENAME);
  var schema = Parser.inferSchema(parsed.headers, parsed.rows);
  var activeCols = schema.filter(function (c) { return c.action === 'synthesize'; });
  var synScript = WebRRunner.buildSynthpopScript(activeCols, {
    method: 'cart',
    seed: 2026,
    nSyn: 60,
    minBucket: 5,
    smoothPct: 5,
    clamp: true
  }, '/tmp/in.csv', '/tmp/out.csv');

  assert.ok(synScript.indexOf('synthpop::syn(') !== -1);
  assert.ok(synScript.indexOf('synthpop::replicated.uniques(') !== -1);
  assert.ok(synScript.indexOf('make.names(') !== -1);
});

runTest('Zip.createZipBytes produces valid archive headers and CRC', function () {
  var entries = [
    { name: 'synthetic_demo.csv', content: 'a,b\r\n1,2\r\n' },
    { name: 'SYNTHETIC_DATA_REPORT.html', content: '<html><body>ok</body></html>' },
    { name: 'README_SYNTHETIC_DATA.md', content: '# Synth README\n' },
    { name: 'synthesize_demo.R', content: 'library(synthpop)\n' }
  ];
  var bytes = Zip.createZipBytes(entries);
  assert.ok(bytes instanceof Uint8Array && bytes.length > 100);
  // PK\x03\x04 local header magic at byte 0, PK\x05\x06 EOCD magic at len - 22
  assert.strictEqual(bytes[0], 0x50);
  assert.strictEqual(bytes[1], 0x4b);
  assert.strictEqual(bytes[2], 0x03);
  assert.strictEqual(bytes[3], 0x04);
  var eocd = bytes.length - 22;
  assert.strictEqual(bytes[eocd], 0x50);
  assert.strictEqual(bytes[eocd + 1], 0x4b);
  assert.strictEqual(bytes[eocd + 2], 0x05);
  assert.strictEqual(bytes[eocd + 3], 0x06);
});

runTest('Offline standalone HTML bundle is self-contained and syntactically valid', function () {
  var offPath = path.join(ROOT, 'r2-synthetic-data-generator-offline.html');
  assert.ok(fs.existsSync(offPath), 'r2-synthetic-data-generator-offline.html missing');
  var offHtml = fs.readFileSync(offPath, 'utf8');
  assert.ok(offHtml.indexOf("connect-src 'none'") !== -1, 'Offline bundle must enforce connect-src none');
  assert.ok(offHtml.indexOf('data:image/png;base64,') !== -1, 'Offline bundle must inline PNG images');
  assert.ok(offHtml.indexOf('Standalone offline edition') !== -1);
  assert.ok(!/<(?:script|link)[^>]+https?:\/\//i.test(offHtml), 'Offline bundle must not load remote script/link');
  assert.ok(!/<script[^>]+src=/i.test(offHtml), 'Offline bundle must inline all scripts');

  var reScript = /<script>([\s\S]*?)<\/script>/g;
  var m;
  var scriptCount = 0;
  while ((m = reScript.exec(offHtml)) !== null) {
    scriptCount++;
    new vm.Script(m[1], { filename: 'offline-script-' + scriptCount + '.js' });
  }
  assert.strictEqual(scriptCount, 9, 'Expected 9 inlined script blocks in offline HTML');
});

runTest('No floating points, em-dashes, pills, or initialcheck links remain across site files', function () {
  var forbiddenRe = /(&mdash;|&middot;|&bull;|\u2014|\u00b7|\u2022|initialcheck)/;
  var filesToCheck = [
    'index.html',
    'r2-synthetic-data-generator-offline.html',
    'README.md',
    'style.css',
    'js/app.js',
    'js/code-gen.js',
    'js/report-gen.js',
    'js/webr-runner.js'
  ];
  filesToCheck.forEach(function (rel) {
    var txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    var m = txt.match(forbiddenRe);
    assert.ok(!m, 'Forbidden token ' + (m && JSON.stringify(m[0])) + ' found in ' + rel);
  });

  var indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/class="[^"]*\bpill\b/.test(indexHtml), 'Header/body pills must be removed from index.html');
  assert.ok(indexHtml.indexOf('id="btn-download-offline"') !== -1);
  assert.ok(indexHtml.indexOf('id="btn-dl-all"') !== -1);
  // Check footer has Replication Research + GitHub links
  var footerMatch = indexHtml.match(/<footer class="r2-footer">([\s\S]*?)<\/footer>/);
  assert.ok(footerMatch && footerMatch[1].indexOf('replicationresearch.org/') !== -1);
  assert.ok(footerMatch && footerMatch[1].indexOf('github.com/replicationresearch/synth') !== -1);
});

runTest('index.html strict WebR CSP, zero inline JS, and DOM ID parity with js/app.js', function () {
  var html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  var appJs = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

  assert.ok(html.indexOf("form-action 'none'") !== -1, 'CSP form-action none missing');
  assert.ok(html.indexOf("connect-src 'self' https://webr.r-wasm.org https://repo.r-wasm.org") !== -1, 'Scoped WebR connect-src CSP missing');
  assert.ok(html.indexOf('js/webr-runner.js') !== -1, 'webr-runner.js script tag missing');
  assert.ok(html.indexOf('js/zip.js') !== -1, 'zip.js script tag missing');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/i.test(html), 'Inline script detected in index.html');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'Inline event handler detected in index.html');
  assert.ok(!/<(?:script|link)[^>]+https?:\/\//i.test(html), 'External script or stylesheet CDN URL found in index.html');

  // Every el('...') in app.js must exist in index.html
  var idRe = /\bel\(\s*'([^']+)'\s*\)/g;
  var match;
  var checked = {};
  while ((match = idRe.exec(appJs)) !== null) {
    var id = match[1];
    if (!checked[id]) {
      checked[id] = true;
      assert.ok(
        html.indexOf('id="' + id + '"') !== -1,
        'app.js references element id "' + id + '" missing from index.html'
      );
    }
  }
});

console.log('\nAll tests passed.');
