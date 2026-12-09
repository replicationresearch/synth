# R2 Synthetic Data Generator

**Live tool:** <https://www.replicationresearch.org/synth/>  
Built for [Replication Research (R2)](https://www.replicationresearch.org/). Everything works locally in your browser or on your own computer, and no data are uploaded or stored online.

---

## Two Workflows

1. **Path A: Synthesize directly in your browser with R `synthpop` (zero upload)**
   - Runs the real **R `synthpop`** package locally inside your browser via **WebR** (WebAssembly), with an instant offline JS fallback when opened directly from disk (`r2-synthetic-data-generator-offline.html` or `index.html`).
   - Supports `.csv` (comma- and semicolon-delimited), `.tsv`, and `.json` files, plus `.sav` (SPSS), `.dta` (Stata), `.xlsx` (Excel), and `.rds` / `.RData` read locally inside WebR (`haven` / `readxl`), and includes an embedded 60-participant example dataset.
   - Enforces a browser Content Security Policy restricting network connections strictly to read-only WebR binaries and packages on `webr.r-wasm.org` and `repo.r-wasm.org` (`form-action 'none'`), so no user dataset is ever uploaded anywhere.
   - Exports all four companion outputs individually or together as one ZIP archive:
     - `synthetic_<name>.csv`
     - `SYNTHETIC_DATA_REPORT.html` (aggregate verification & disclosure metrics only; zero raw records)
     - `README_SYNTHETIC_DATA.md` (codebook + meta-analysis safeguard notice + Data Availability Statement snippet)
     - `synthesize_<name>.R` (matching reproducible R `synthpop` script)

2. **Path B: Generate local R script (`synthpop`, no data opened in browser)**
   - For `.sav` (SPSS), `.dta` (Stata), `.xlsx` (Excel), `.rds` / `.RData` (R), or institutional datasets governed by strict policy against browser loading.
   - Enter filename, format, optional sample size, seed, and optional pasted variable names (`Synthesize`, `Replace with synthetic ID`, `Drop`).
   - Generates reproducible **R (`synthpop`)** scripts by default with disclosure checks (`replicated.uniques`) and `README_SYNTHETIC_DATA.md` export (plus an optional Python fallback tab if R is unavailable).

---

## Running Offline or Locally

Download [`r2-synthetic-data-generator-offline.html`](r2-synthetic-data-generator-offline.html) (or click **Download offline version** on the website) to run a single self-contained HTML file locally in any browser without internet access (`connect-src 'none'`).

Rebuild the standalone offline HTML after editing sources with:

```bash
node tools/build_offline.js
```

Run the unit test suite with Node.js:

```bash
node tests/test_synth.js
```

---

## Credits & Methodological Attribution

This tool builds on existing methods and open-source packages from the synthetic data and metascience communities:

- **Nowok, B., Raab, G. M., & Dibben, C. (2016).** *synthpop*: Bespoke creation of synthetic data in R. *Journal of Statistical Software*, 74(11), 1-26. <https://doi.org/10.18637/jss.v074.i11>
- **Stagg, G., Henry, L., et al. (2024).** *webR*: R in the Web Browser via WebAssembly. Posit Software, PBC. <https://docs.r-wasm.org/webr/> (<https://github.com/r-wasm/webr>)
- **Quintana, D. S. (2020).** A synthetic dataset primer for the biobehavioural sciences to promote reproducibility and hypothesis generation. *eLife*, 9, e53275. <https://doi.org/10.7554/eLife.53275>
- **Reiter, J. P. (2005).** Using CART to generate partially synthetic, public use microdata. *Journal of Official Statistics*, 21(3), 441-462.
- **Drechsler, J. (2011).** *Synthetic Datasets for Statistical Disclosure Control*. Springer. <https://doi.org/10.1007/978-1-4614-0326-5> (building on Rubin, 1993, and Little, 1993).
- **`metasyn`**: ODISSEI SoDa Team (van Kesteren & De Bruin): <https://github.com/sodascience/metasyn>
- **Synthetic Data Vault (`SDV`)**: Patki, Wedge, & Veeramachaneni (2016): <https://doi.org/10.1109/DSAA.2016.49>
- **`faux`**: Lisa M. DeBruine: <https://doi.org/10.5281/zenodo.2669586>
- **`SPRITE`**: Heathers, Anaya, van der Zee, & Brown (2018): <https://doi.org/10.7287/peerj.preprints.26968v1> and **`CORVIDS`** (Wilner & Wood) for summary-statistic reconstruction when raw data are absent.
- **R / Python reader & ML dependencies used in generated scripts:** `haven`, `readxl`, `pandas`, `scikit-learn` (Pedregosa et al., 2011), `pyreadstat`.

Licensed under [CC BY 4.0](LICENSE).
