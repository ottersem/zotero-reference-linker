# Reference Linker benchmarks

The **CSL regression suite** uses synthetic references that anyone can run offline. The [PDF evaluation](#pdf-evaluation-for-100) measures extraction and matching on a private library. The plugin uses PDF structure and text at runtime. It does not download citation styles or ship either dataset.

## Run the CSL suite offline

```sh
npm run benchmark
node benchmark/run.mjs --json > results.json
```

The checked-in `corpus.json` contains synthetic citations rendered by Zotero's citeproc in en-US plain text. It covers 42 independent styles from Zotero and the [CSL styles repository](https://github.com/citation-style-language/styles), with three dependent aliases. Identical output on both sets counts once in the **distinct** totals. The **independent** totals count each independent style once. Matching samples do not establish equivalence for other item types or locales.

`papers.json` contains two sets of ten synthetic papers each. Each row gives the family name, given name, author count, and title. Further authors come from the next rows. The first half of each set are journal articles and the rest are conference papers. All identifiers are omitted to expose title and bibliographic matching errors.

| Layout | Input |
| --- | --- |
| clean | Standard set with one reference per line |
| wrapped | Complex surnames and initials, wrapped at 45 characters |
| columns | Complex set in two interleaved columns with hanging indents and discretionary hyphens |

Each group runs through the PDF text extractor, citation parser, and library matcher. Expected item IDs follow citeproc's bibliography order. A rendered entry can only earn credit once. The test also runs against a library containing the same titles, dates, and venues with conflicting first authors.

| Metric | Meaning |
| --- | --- |
| total, blocks | Expected entries and extracted blocks |
| exact | Complete entry text recovered after whitespace normalization |
| linked | Exact entry and the correct mock library ID |
| oracle | Correct ID when the parser receives the already separated reference |
| wrong | Complete entry matched to a different item |
| partial | A match on a fragment, merged block, or duplicate |
| falseLinks | Matches in the library with conflicting first authors |

`npm test` checks the frozen results. Each layout contains 420 examples when counting all 42 independent styles, or 400 when counting each distinct output once. The layouts reuse the same papers. These cases informed development and measure regressions on synthetic PDF.js text items.

## Collect and render styles

Generation requires Node 20+, `unzip`, and a trusted local Zotero installation. The default paths use macOS. Use `--omni` for another Zotero application archive. The generator reads style XML and the bundled citeproc and locale files. It never reads the Zotero item database or changes installed styles.

```sh
npm run benchmark:generate
npm run benchmark -- --corpus tmp/csl-corpus.json

# Include additional styles from a local checkout, keeping the first copy of each ID.
npm run benchmark:generate -- --styles "$HOME/Zotero/styles" --styles /path/to/csl-styles --out tmp/all.json
npm run benchmark -- --corpus tmp/all.json

# Repeat the snapshot's selection with a second set of names and titles.
npm run benchmark:generate -- --styles "$HOME/Zotero/styles" --styles /path/to/csl-styles \
  --snapshot --papers benchmark/challenge.json --out tmp/challenge.json
npm run benchmark -- --corpus tmp/challenge.json
```

Directories are scanned recursively. Dependent styles are associated with the group of their independent parent. The JSON lists missing parents, styles without complete bibliographies, and rendering errors under `skipped`. Check this list before comparing runs. For a deliberate fixture refresh, pass `--snapshot` with the original papers, inspect the generated output, then replace `corpus.json`. Changes to Zotero or the source styles may change the rendered text.

## PDF evaluation for 1.0.0

We replayed cached PDF.js text and outline data from 156 distinct PDFs against the same 159 library records. We assigned source papers to development (97), validation (30) and evaluation (29) by hashing their normalized titles. A cited work can appear in more than one group.

We used PDF citation destinations, printed labels, line spacing and indentation to identify reference boundaries. We checked selected boundaries and disputed matches manually. Target labels came from identifiers, titles and author data, with journal and page details for titleless entries. Of 11,437 references, 517 had confirmed targets. The other 10,920 remain unlabelled and cannot be assumed to be true negatives.

### Results

| Source PDFs | Parser stage | Split recall | Split precision | Split F1 | Match recall | Wrong target | Correct target with boundary error |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 29 held out | Before changes | 62.84% | 90.48% | 74.17% | 57 / 86 | 0 / 58 | 1 / 58 |
| 29 held out | First evaluation | 93.50% | 96.89% | 95.16% | 79 / 86 | 0 / 80 | 1 / 80 |
| Same 29 | After reviewing errors | 98.91% | 98.96% | 98.93% | 85 / 86 | 0 / 85 | 0 / 85 |
| All 156 | Before changes | 64.14% | 92.28% | 75.68% | 323 / 517 | 0 / 340 | 17 / 340 |
| All 156 | After reviewing errors | 98.84% | 98.92% | 98.88% | 511 / 517 | 0 / 511 | 0 / 511 |

Use the **first evaluation** to estimate performance on unseen source PDFs. We inspected the failures on those 29 PDFs before making the final changes. The later rows show how many known cases the changes fixed. The baseline is the local parser at the start of this evaluation.

- **Split recall and precision** count one-to-one matches of complete reference text within each document, normalized for case, punctuation, whitespace and diacritics. Recall uses the number of labelled references as its denominator. Precision uses the number of extracted blocks. F1 is their harmonic mean.
- **Match recall** requires both a complete reference and the correct library item. The denominator is the number of references with confirmed targets.
- **Wrong target** and **boundary error** use the number of proposed links, excluding links to the source item itself. On the first evaluation, one reference included a running header even though the matcher selected the correct item.

In a separate check, we removed each confirmed target and its same-title or same-DOI copies from the candidate set and passed the already separated reference to the matcher. It selected another item in **0 of 517 trials**. This tests whether the matcher abstains when a known target is missing.

The source PDFs, text caches and item records remain private. The public CSL command cannot reproduce these counts. The labels are semi-automated, and a single library cannot establish an error rate for other collections. Neither benchmark measures highlight placement or click behavior in Zotero Reader.
