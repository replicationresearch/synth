'use strict';

/**
 * Assemble a single self-contained offline HTML file (`r2-synthetic-data-generator-offline.html`)
 * from `index.html`, `style.css`, `logo.png`, `favicon.png`, and offline JS modules.
 *
 * Notice:
 *  - Excludes `js/webr-runner.js` and keeps strict `connect-src 'none'` CSP so the
 *    downloaded offline file runs cleanly from `file:///` with zero network access.
 */

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var OUT_PATH = path.join(ROOT, 'r2-synthetic-data-generator-offline.html');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function readBase64DataUrl(relPath) {
  var buf = fs.readFileSync(path.join(ROOT, relPath));
  return 'data:image/png;base64,' + buf.toString('base64');
}

function escapeScriptClose(jsSource) {
  return jsSource.replace(/<\/script>/gi, '<\\/script>');
}

function buildOfflineHtml() {
  var html = readText('index.html');
  var css = readText('style.css');
  var logoDataUrl = readBase64DataUrl('logo.png');
  var faviconDataUrl = readBase64DataUrl('favicon.png');

  var scriptFiles = [
    'js/prng.js',
    'js/parser.js',
    'js/synth-engine.js',
    'js/stats.js',
    'js/code-gen.js',
    'js/report-gen.js',
    'js/zip.js',
    'js/examples.js',
    'js/app.js'
  ];

  var bundledScripts = scriptFiles.map(function (rel) {
    return '<script>\n' + escapeScriptClose(readText(rel)) + '\n</script>';
  }).join('\n  ');

  // Strict zero-network CSP for offline standalone use
  html = html.replace(
    /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; form-action \'none\'; base-uri \'none\';">'
  );

  // Replace external favicon & stylesheet links with inline data URI + style tag
  html = html.replace(
    '<link rel="icon" type="image/png" href="favicon.png">',
    '<link rel="icon" type="image/png" href="' + faviconDataUrl + '">'
  );
  html = html.replace(
    '<link rel="stylesheet" href="style.css">',
    '<style>\n' + css + '\n  </style>'
  );

  // Replace deferred external script block with bundled inline scripts
  html = html.replace(
    /\s*<script defer src="js\/prng\.js"><\/script>[\s\S]*?<script defer src="js\/app\.js"><\/script>/,
    '\n  ' + bundledScripts
  );

  // Replace logo image src
  html = html.replace(
    '<img src="logo.png" alt="Replication Research (R2)" class="r2-logo">',
    '<img src="' + logoDataUrl + '" alt="Replication Research (R2)" class="r2-logo">'
  );

  // Replace the "Download offline version" button row inside the standalone file itself
  html = html.replace(
    /<div class="btn-row" id="offline-download-row">[\s\S]*?<\/div>/,
    '<p class="note" id="offline-download-row"><strong>Standalone offline edition:</strong> saved for local use with zero internet connection required.</p>'
  );

  // Fix LICENSE link in standalone offline file so it points to CC BY 4.0 rather than a missing local relative file
  html = html.replace(
    '<a href="LICENSE" target="_blank">CC BY 4.0 (LICENSE)</a>',
    '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>'
  );

  fs.writeFileSync(OUT_PATH, html, 'utf8');
  return OUT_PATH;
}

if (require.main === module) {
  var out = buildOfflineHtml();
  var sizeKb = (fs.statSync(out).size / 1024).toFixed(1);
  console.log('Built offline bundle:', out, '(' + sizeKb + ' KB)');
}

module.exports = { buildOfflineHtml: buildOfflineHtml };
