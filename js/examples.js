(function (root) {
  'use strict';

  var PRNG = (typeof module !== 'undefined' && module.exports && (!root.R2Synth || !root.R2Synth.PRNG))
    ? require('./prng.js')
    : root.R2Synth.PRNG;

  /**
   * Build a deterministic 60-participant realistic behavioral study CSV in memory
   * so "Try Example Dataset" works 100% offline with CSP connect-src 'none'.
   */
  function generateExampleCSV() {
    var rng = PRNG.createPRNG(42026);
    var headers = [
      'participant_id',
      'contact_email',
      'condition',
      'age_months',
      'delay_object_sec',
      'delay_person_sec',
      'aqs_sociability',
      'aqs_proximity',
      'likert_engagement',
      'passed_check',
      'session_notes'
    ];
    var notesPool = [
      'Calm and attentive throughout both trial blocks',
      'Brief fuss before trial 3; caregiver comforted',
      'Strong orientation toward toy props',
      'Alert and responsive after nap',
      'Distracted briefly by hallway noise'
    ];
    var rows = [headers.join(',')];
    for (var i = 0; i < 60; i++) {
      var pid = 'P_' + String(1001 + i);
      var email = 'parent' + (i + 1) + '@example.invalid';
      var cond = (i % 2 === 0) ? 'person_first' : 'object_first';
      var condShift = cond === 'object_first' ? 1.5 : 0.0;
      var age = Math.max(10.5, Math.min(15.0, +(12.5 + rng.normal(0, 0.85)).toFixed(1)));
      var zLatent = rng.normal(0, 1);
      var zSoc = 0.72 * zLatent + Math.sqrt(1 - 0.72 * 0.72) * rng.normal(0, 1);
      var zProx = -0.62 * zLatent + Math.sqrt(1 - 0.62 * 0.62) * rng.normal(0, 1);

      var delayObj = Math.max(0, Math.round(8.5 + 3.8 * zLatent + condShift + rng.normal(0, 2.5)));
      var delayPers = Math.max(0, Math.round(3.2 + 1.1 * zLatent + rng.normal(0, 1.8)));
      var soc = Math.max(1.0, Math.min(9.0, +(4.1 + 1.05 * zSoc).toFixed(2)));
      var prox = Math.max(1.0, Math.min(9.0, +(5.4 + 0.85 * zProx).toFixed(2)));
      var likert = Math.max(1, Math.min(5, Math.round(3.3 + 0.9 * zSoc + rng.normal(0, 0.5))));
      var passed = (zLatent + rng.normal(0, 0.6)) > -0.8 ? 1 : 0;
      var note = notesPool[i % notesPool.length] + ' (session #' + (i + 1) + ')';

      // Inject realistic sparse missingness on optional scales
      var socCell = (i === 9 || i === 34) ? 'NA' : soc.toFixed(2);
      var proxCell = (i === 18) ? 'NA' : prox.toFixed(2);

      rows.push([
        pid,
        email,
        cond,
        age.toFixed(1),
        String(delayObj),
        String(delayPers),
        socCell,
        proxCell,
        String(likert),
        String(passed),
        '"' + note + '"'
      ].join(','));
    }
    return rows.join('\n');
  }

  var CODE_PRESETS = {
    spss_survey: {
      filename: 'survey_responses_2026.sav',
      format: 'sav',
      nSyn: '',
      seed: 2026,
      variables: 'participant_id, contact_email, age, gender, condition, q1_trust, q2_openness, composite_score, feedback_notes'
    },
    behavioral_csv: {
      filename: 'experiment_trials.csv',
      format: 'csv',
      nSyn: '',
      seed: 2026,
      variables: 'subject_id, prolific_id, group, rt_ms, accuracy, confidence_1_7, debrief_comment'
    },
    stata_panel: {
      filename: 'longitudinal_panel.dta',
      format: 'dta',
      nSyn: '250',
      seed: 2026,
      variables: 'respondent_id, zip_code, wave, income_log, satisfaction_score, attrition_flag'
    }
  };

  var CITATIONS = {
    apa: [
      'Nowok, B., Raab, G. M., & Dibben, C. (2016). synthpop: Bespoke creation of synthetic data in R. Journal of Statistical Software, 74(11), 1-26. https://doi.org/10.18637/jss.v074.i11',
      'Stagg, G., Henry, L., et al. (2024). webR: R in the Web Browser via WebAssembly. Posit Software, PBC. https://docs.r-wasm.org/webr/',
      'Quintana, D. S. (2020). A synthetic dataset primer for the biobehavioural sciences to promote reproducibility and hypothesis generation. eLife, 9, e53275. https://doi.org/10.7554/eLife.53275',
      'Reiter, J. P. (2005). Using CART to generate partially synthetic, public use microdata. Journal of Official Statistics, 21(3), 441-462.',
      'Patki, N., Wedge, R., & Veeramachaneni, K. (2016). The Synthetic Data Vault. IEEE International Conference on Data Science and Advanced Analytics (DSAA), 399-410. https://doi.org/10.1109/DSAA.2016.49',
      'van Kesteren, E.-J., & De Bruin, J. (2024). metasyn: Transparent metadata-based synthetic data generation. ODISSEI SoDa Team. https://github.com/sodascience/metasyn',
      'DeBruine, L. M. (2021). faux: Simulation for factorial designs. Zenodo. https://doi.org/10.5281/zenodo.2669586',
      'Heathers, J. A. J., Anaya, J., van der Zee, T., & Brown, N. J. L. (2018). Recovering data from summary statistics: Sample Parameter Reconstruction via Iterative TEchniques (SPRITE). PeerJ Preprints, 6, e26968v1. https://doi.org/10.7287/peerj.preprints.26968v1',
      'Muller, M., Roseler, L., & Wallrich, L. (2026). Initial Editorial Assessment Form (Version 1.01). Zenodo. https://doi.org/10.5281/zenodo.18229852'
    ].join('\n\n'),
    bibtex: [
      '@article{nowok2016synthpop,',
      '  author = {Nowok, Beata and Raab, Gillian M. and Dibben, Chris},',
      '  title = {synthpop: Bespoke Creation of Synthetic Data in R},',
      '  journal = {Journal of Statistical Software},',
      '  year = {2016},',
      '  volume = {74},',
      '  number = {11},',
      '  pages = {1--26},',
      '  doi = {10.18637/jss.v074.i11}',
      '}',
      '',
      '@article{quintana2020synthetic,',
      '  author = {Quintana, Daniel S.},',
      '  title = {A synthetic dataset primer for the biobehavioural sciences to promote reproducibility and hypothesis generation},',
      '  journal = {eLife},',
      '  year = {2020},',
      '  volume = {9},',
      '  pages = {e53275},',
      '  doi = {10.7554/eLife.53275}',
      '}',
      '',
      '@article{reiter2005cart,',
      '  author = {Reiter, Jerome P.},',
      '  title = {Using CART to Generate Partially Synthetic, Public Use Microdata},',
      '  journal = {Journal of Official Statistics},',
      '  year = {2005},',
      '  volume = {21},',
      '  number = {3},',
      '  pages = {441--462}',
      '}',
      '',
      '@inproceedings{patki2016sdv,',
      '  author = {Patki, Neha and Wedge, Roy and Veeramachaneni, Kalyan},',
      '  title = {The Synthetic Data Vault},',
      '  booktitle = {IEEE International Conference on Data Science and Advanced Analytics (DSAA)},',
      '  year = {2016},',
      '  pages = {399--410},',
      '  doi = {10.1109/DSAA.2016.49}',
      '}'
    ].join('\n')
  };

  var api = {
    EXAMPLE_FILENAME: 'r2_example_behavioral_study.csv',
    EXAMPLE_DATASET_CSV: generateExampleCSV(),
    CODE_PRESETS: CODE_PRESETS,
    CITATIONS: CITATIONS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.R2Synth = root.R2Synth || {};
  root.R2Synth.Examples = api;
})(typeof window !== 'undefined' ? window : globalThis);
