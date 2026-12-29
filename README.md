# Zotero Reference Linker

Open a cited paper directly from the bibliography of the PDF you’re reading. Reference Linker highlights citations that match items in the same Zotero library. Click a yellow highlight to open the attached PDF or select the item in Zotero.

**Zotero 9 and 10** · [Download the latest release](https://github.com/ottersem/zotero-reference-linker/releases/latest) · [Report a problem](https://github.com/ottersem/zotero-reference-linker/issues/new/choose)

<img src="./demo/demo.gif" alt="Opening a cited paper from a highlighted reference in Zotero Reader" width="600">

## Install

1. Download the `.xpi` file from [GitHub Releases](https://github.com/ottersem/zotero-reference-linker/releases/latest).
2. In Zotero, open **Tools → Plugins**.
3. Open the gear menu and choose **Install Plugin From File…**.
4. Select the downloaded file and restart Zotero.

## Use it in the PDF reader

Open a PDF and scroll to its bibliography. The plugin scans automatically and draws highlights as Zotero renders each page. If you add a paper or correct its metadata, click **Ref ↗** in the reader toolbar to rescan the PDF and refresh the library index.

| What you see | What happens when you click |
| --- | --- |
| Yellow highlight with **↗ PDF** | Opens the matching PDF in Zotero Reader. |
| Yellow highlight with **↗ Item** | Selects the matching library item when it has no PDF attachment. |
| Gray highlight | Offers **Search** and **Copy title**, plus **Open DOI** when a DOI is available. If the title is missing, search and copy use the full reference. |

Hover over a yellow badge to see the matched title and matching method. Gray entries include citations with multiple plausible matches.

**Privacy.** Extraction and matching run locally. Highlights are temporary reader overlays. The plugin leaves your PDF, annotations and library records unchanged. Choosing **Search** sends the title or reference text to Google Scholar. **Open DOI** opens the identifier at doi.org.

### Read the scan summary

| Count | Meaning |
| --- | --- |
| `scanned` | Bibliography entries the parser separated. |
| `matched` | Entries that resolved to a library item. |
| `linked` | Clickable badges on pages the reader currently has rendered. |
| `ambiguous` | Entries with competing matches that the plugin could not distinguish. |
| `unmatched` | Entries with no reliable match. |

**Why can `matched` be higher than `linked`?** Zotero renders only nearby pages. Scroll to the references and let the page load. The plugin also skips links to the paper you’re reading and entries it cannot locate reliably in the text layer.

Click **×** to dismiss the summary. Uncheck **Show after automatic scans** to hide future automatic summaries while keeping highlights enabled. Click **Ref ↗** to see the summary again or change that preference.

## What changed in 1.0.0

- **Reference boundaries.** The parser uses column positions, hanging indents and author patterns to separate wrapped entries. It can resume a numbered list after a missing label and filter out running titles and review line numbers.
- **Library matching.** The matcher reads arXiv IDs from more Zotero fields and handles some changes in author order between preprints and published papers. A reordered author requires a unique, sufficiently long title, the same year and a matching name in the creator list.
- **Reader feedback.** The summary distinguishes library matches from visible links. Manual scans refresh cached results and explain when the PDF is still loading or no references could be separated.

### How matching works

The parser looks for a bibliography in the PDF outline, then checks headings and patterns in the text. It recognizes numbered entries such as `[1]`, `1.` and `(1)`, superscripts, bracketed citation keys and unnumbered author lists. You don’t need to select a citation style.

The matcher checks DOI and arXiv identifiers first. For entries without a title, it can combine the first author and year with journal, volume, page or article number. For titled entries, it tries a normalized title and then a conservative fuzzy match with supporting metadata. If several candidates remain equally plausible, the entry stays gray.

## Evaluation

We tested the parser and matcher on 156 distinct PDFs from one library. The first row below is the better estimate for unseen papers. We used errors from that evaluation to improve the parser before rerunning it on the full collection.

| Evaluation | Complete references recovered | Correct library matches | Wrong items selected |
| --- | ---: | ---: | ---: |
| First run on 29 held-out PDFs | 1,711 / 1,830 (93.50%) | 79 / 86 (91.86%) | 0 / 80 |
| Full collection after fixes | 11,304 / 11,437 (98.84%) | 511 / 517 (98.84%) | 0 / 511 |

A correct match requires both the complete reference and the right library item. One of the 80 initial matches included a page header, so only 79 passed both checks. After the fixes, every reference was separated correctly in **89 of 156 PDFs**.

The reference labels were generated from PDF structure and checked selectively. Only 517 references had confirmed library targets. These tests measure extraction and item selection. They do not measure on-screen highlight placement or click behavior. See the [benchmark guide](benchmark/README.md) for scoring details and the separate, reproducible 42-style CSL test.

## Troubleshooting

- **No reference section found.** Check whether you can select text in the bibliography. Image-only scans need OCR. Once the PDF has loaded, click **Ref ↗**.
- **References are merged or split.** Figure labels, tables, damaged text layers and unusual column layouts can interrupt a citation.
- **A paper you own stays gray.** Check that it belongs to the same library and that the DOI, title, author and year are accurate. Rescan after editing the record.

If the problem persists, [open an issue](https://github.com/ottersem/zotero-reference-linker/issues/new/choose) with the Zotero and plugin versions, citation style, page number, one failing reference and a public paper link if available.

## Development

Use Node.js 20 or newer and the `zip` command.

```sh
npm ci
npm run verify
npm run benchmark
```

`npm run verify` type-checks the code, runs the tests and builds the unpacked plugin in `build/` and the installable `zotero-reference-linker-1.0.0.xpi` in the repository root. The benchmark prints results by citation style and page layout.

For a development install, create a text file named `extensions/zotero-reference-linker@ottersem.github.io` in the active Zotero profile. Put the absolute path to your `build/` directory on its own line, then restart Zotero. The [npm package](https://www.npmjs.com/package/zotero-reference-linker) also contains the unpacked build.

## License

[MIT](LICENSE)
