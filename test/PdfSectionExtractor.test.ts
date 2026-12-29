import { describe, expect, it } from "vitest";
import { PdfSectionExtractor, type PdfDocument } from "../src/core/PdfSectionExtractor";

function pdf(pages: string[], outline: unknown = null): PdfDocument {
  return {
    numPages: pages.length,
    async getOutline2() { return outline as never; },
    async getPage(pageNumber) {
      return {
        async getTextContent() {
          return { items: pages[pageNumber - 1]!.split("\n").map(str => ({ str, hasEOL: true })) };
        }
      };
    }
  };
}

describe("PdfSectionExtractor", () => {
  it("prefers a restarted list when an issue scan starts with the previous article", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "References\n[1] A. Smith. Earlier article citation. 2004.\n[2] B. Jones. A second citation. 2005.",
      "Body of the actual paper.",
      "References\n[1] C. Lee. A study of motion. 2018.\n[2] D. Kim. Another study of motion. 2019."
    ]));
    expect(section?.startPage).toBe(2);
    expect(section?.references.map(ref => ref.index)).toEqual([1, 2]);
    expect(section?.references[0]?.raw).toContain("C. Lee");
  });

  it("uses a visible bibliography heading even when the outline says References", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "Acknowledgments\nThanks to everyone.\nBibliography\n[1] A. Smith. An interesting new study. 2024.",
      "Preprint\n[2] B. Jones. Another interesting paper. 2025.\nAuthors and Affiliations\nPage footer"
    ], [{ title: "References", location: { position: { pageIndex: 0 } } }]));
    expect(section?.source).toBe("zotero-structure");
    expect(section?.references).toHaveLength(2);
    expect(section?.references[0]?.raw).not.toContain("Preprint");
    expect(section?.references[1]?.raw).not.toContain("Affiliations");
  });

  it("rejects an apparent heading in a table of contents", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "Contents\nMethods 17\nConclusion 20\nBibliography 21",
      "1. Smith, J. Example in the body. 2010.\n2. Lee, R. Another example. 2011.\nAppendix",
      "References\n[1] J. Lee. The actual article. 2019."
    ]));
    expect(section?.startPage).toBe(2);
  });

  it("ignores margin numbers stored as their own text column", async () => {
    const lines = ["References", "Lee, J. A study of sample quality.",
      "Workshop on learning, 2021.", "Chen, A. A new robot arm.",
      "Journal of Robotics, 2022.", "Stone, D. Recent work on learning.",
      "Vision Conference, 2023.", "Appendix"];
    const items = [26, 55].flatMap(x => lines.map((text, i) => ({
      str: x === 26 ? String(490 + i) : text, hasEOL: true, transform: [10, 0, 0, 10, x, 715 - 12 * i]
    })));
    const section = await new PdfSectionExtractor().extract({
      numPages: 1, async getPage() { return { async getTextContent() { return { items }; } }; }
    });
    expect(section?.references.map(r => r.firstAuthorHint)).toEqual(["lee", "chen", "stone"]);
    expect(section?.references.map(r => r.raw).join(" ")).not.toMatch(/49\d/);
  });

  it("keeps a wrapped page number with its paper and resumes after a missing label", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "References\n[1] A. Stone. Learning from examples. 2020, pp. 1101–\n1114.\n" +
      "[2] B. Chen. A second paper. 2021.\n[4] D. Wang. A fourth study. 2022.\n" +
      "[5] E. Gray. The final paper. 2024.\n1. Table of Contents\nSupplementary figures."
    ]));
    expect(section?.references.map(ref => ref.index)).toEqual([1, 2, 4, 5]);
    expect(section?.references[0]?.raw).toMatch(/1114\.$/);
    expect(section?.references.at(-1)?.raw).not.toContain("Contents");
  });

  it("recognizes bracketed author-date keys without splitting online locators", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "10: References\n[Moore and Rodríguez, 1998] Moore, S. and Rodríguez, T. (1998). Planning.\n" +
      "[Online] Available at example.org\n[Adams et al., 2001] Adams, R. et al. (2001). Sensing."
    ]));
    expect(section?.references).toHaveLength(2);
    expect(section?.references[0]?.raw).toContain("[Online]");
  });

  it("orders unnumbered year-last papers in a right column and keeps wrapped initials", async () => {
    const row = (str: string, x: number, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
    const items = [
      row("Some text in the left column.", 50, 600), row("Acknowledgments", 50, 568),
      row("Thanks for the data.", 50, 557), row("References", 310, 610),
      row("Janet Smith, Paul James, and Irving Rose.", 310, 600),
      row("A. Deep structured learning for adaptable", 320, 589),
      row("systems. J. Examples, 2020.", 320, 578),
      row("Alma Carter and Dee Young. Policy learning.", 310, 565),
      row("Conference on Learning, 2021.", 320, 554), row("3", 300, 35)
    ];
    const section = await new PdfSectionExtractor().extract({
      numPages: 1, async getPage() { return { async getTextContent() { return { items }; } }; }
    });
    expect(section?.references.map(r => r.firstAuthorHint)).toEqual(["smith", "carter"]);
    expect(section?.references[0]?.raw).toContain("A. Deep structured");
    expect(section?.references[1]?.raw).toMatch(/2021\.$/);
  });

  it("skips running titles but preserves different arXiv locators at the same page edge", async () => {
    const section = await new PdfSectionExtractor().extract(pdf([
      "A Survey of New Methods\nBody text",
      "References\n[1] A. Author. A first paper, 2021.\narXiv:2103.12345",
      "A Survey of New Methods\n[2] B. Writer. A second paper, 2022.\narXiv:2204.54321"
    ]));
    expect(section?.references).toHaveLength(2);
    expect(section?.references[1]?.raw).toContain("2204.54321");
  });

  it("allows a single labeled reference with supporting author and date evidence", async () => {
    const result = await new PdfSectionExtractor().extract(pdf(["References\n(1) Smith, A. How robots learn. Journal 2022, 3, 1–12."]));
    expect(result?.references.map(r => r.index)).toEqual([1]);
    const prose = await new PdfSectionExtractor().extract(pdf(["References\n(1) Check the dataset before 2023."]));
    expect(prose?.references).toEqual([]);
  });

  it("keeps consecutive parenthesized labels separate from issue numbers and years", async () => {
    const refs = (await new PdfSectionExtractor().extract(pdf([
      "References\n(1)\nGarcía López, S. Research on mobile sensors. Journal 2020, 8\n(2), 5–10.\n" +
      "(2) de Vries, E. Studies of robot hands. Journal 2021, 12 (1), 17–23."
    ])))!.references;
    expect(refs.map(r => r.index)).toEqual([1, 2]);
    expect(refs[0]?.raw).toContain("(2), 5–10.");
  });

  it("does not switch numbering families for a parenthetical continuation", async () => {
    const refs = (await new PdfSectionExtractor().extract(pdf([
      "References\n[1] A. Brown. A paper in two parts.\n(2) Further observations. Journal of Testing, 2019.\n" +
      "[2] B. Kim. A second paper on the subject. Journal of Testing, 2020."
    ])))!.references;
    expect(refs.map(r => r.index)).toEqual([1, 2]);
    expect(refs[1]?.raw).toMatch(/^\[2\]/);
  });

  it("skips wrapped coauthors without requiring position data", async () => {
    const refs = (await new PdfSectionExtractor().extract(pdf([
      "References\nde Vries, E., Nguyen, M., García\nLópez, S., & Lee, J. (2023). Robot motion in low light.\n" +
      "Nguyen, M., & Lee, J. (2024). Safe motions in dense scenes."
    ])))!.references;
    expect(refs.map(r => r.firstAuthorHint)).toEqual(["vries", "nguyen"]);
    expect(refs[0]?.raw).toContain("López, S.");
  });

  it("keeps a wrapped publisher line with a full-name entry", async () => {
    const refs = (await new PdfSectionExtractor().extract(pdf([
      "Works Cited\nJane Miller and Adam Lake. 2021. A perspective on language. London.\n" +
      "Example Press.\nMinh Nguyen. 2022. A theory of learning. London."
    ])))!.references;
    expect(refs.map(r => r.firstAuthorHint)).toEqual(["miller", "nguyen"]);
    expect(refs[0]?.raw).toContain("Example Press.");
  });

  it("keeps two columns of body prose above a centered bibliography heading", async () => {
    const item = (str: string, x: number, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
    const items = [
      item("The last lines of the main text con-", 50, 280),
      item("tinue on the right.", 320, 280),
      item("References", 270, 230),
      item("Bell, E. 2003, ApJ, 586, 794", 50, 215),
      item("Nguyen, M. 2004, ApJ, 587, 310", 320, 215),
      item("Park, J. 2005, ApJ, 589, 323", 320, 205)
    ];
    const refs = (await new PdfSectionExtractor().extract({
      numPages: 1, async getPage() { return { async getTextContent() { return { items }; } }; }
    }))!.references;
    expect(refs.map(r => r.firstAuthorHint)).toEqual(["bell", "nguyen", "park"]);
    expect(refs[0]?.raw).toBe("Bell, E. 2003, ApJ, 586, 794");
  });

  it("does not join a hyphenated line to the heading or the next label", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "Body text cut off mid-word at a column bound-\nReferences\n" +
      "1. A. Brown. A truncated web address. 2021. https://example.org/a-\n" +
      "2. B. Kim. A second journal article. 2022."
    ]));
    expect(result?.references.map(r => r.index)).toEqual([1, 2]);
  });

  it("preserves years outside a run of margin numbers", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "Some text 220\nA second line 221\nMore details 222\nClosing text 223\nReferences\n" +
      "Miller, L. A study of mobile manipulation. Journal 2021\nLee, J. A study of camera position. Journal 2023"
    ]));
    expect(result?.references.map(r => r.raw.slice(-4))).toEqual(["2021", "2023"]);
  });

  // #8-A (10.1136/ard.2009.118182). The text layer can emit the number
  // column first and then concatenate multiple Vancouver entries.
  it("recovers a detached column and mixed Vancouver labels without including the article footer", async () => {
    const document = pdf([
      "REFERENCES 1 2. 3.\n1154 Smith JA, Baker EB, et al. First study of knee pain. J Med 2001;134:541–9. " +
      "Torres L, Reed AA. The second clinical study. J Med 2006;14:1033–40.\n" +
      "Hunter DJ, Long K. Third clinical report. J Med 2003;139:330–6. 4. Jones DE. Fourth study of loading. J Med 2002;61:617–22.\n" +
      "5 Lee GD, Gray E. Fifth study of a knee. J Med 2009;11:R11. Ann Rheum Dis 2010;69:1151–1154.\ndoi:10.1136/ard.2009.118182"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references.map(r => r.raw.split(" ")[0])).toEqual(["Smith", "Torres", "Hunter", "4.", "5"]);
    expect(result?.references.at(-1)?.raw).not.toContain("ard.2009");
  });

  it("keeps bare Vancouver labels, including split and indented markers", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "References 1 Smith AB, Young CD. Effects of exercise. J Med 2001;13:11–15.\n" +
      "2.\nTorres L, Smith AB. Effects of diet. J Med 2002;12:13–21.\n3 Lee ED. Third journal report. J Med 2011;13:102."
    ]));
    expect(result?.references.map(r => r.index)).toEqual([1, 2, 3]);
  });

  it("recovers Vancouver entries when only the first two numbers start a line", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "References\n1. Smith JA. One study of knee pain. J Med 2001;134:541–9.\n" +
      "2. Torres L. A second clinical study. J Med 2006;14:1033–40. " +
      "3 Brown JW. Third clinical report. J Med 2009;11:R11. Ann Rheum Dis 2010;69:1151–1154.\ndoi:10.1136/ard.2009.118182"
    ]));
    expect(result?.references.map(r => r.index)).toEqual([1, 2, 3]);
    expect(result?.references.at(-1)?.raw).toMatch(/R11\.$/);
  });

  it("discards a vertical column of detached numbers before a Vancouver list", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "REFERENCES\n1.\n2.\n3.\n1154 Smith AB. First clinical study. J Med 2001;134:541–9. " +
      "Torres L. Second clinical study. J Med 2006;14:1033–40. Brown JW. Third clinical study. J Med 2009;11:R11."
    ]));
    expect(result?.references.map(ref => ref.raw.split(" ")[0])).toEqual(["Smith", "Torres", "Brown"]);
  });

  // #8-B (10.1121/1.4973534). No References heading follows the appendix.
  it("detects a headingless author-year bibliography after an appendix, across pages", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "Brown, A. (2001). A citation in a paragraph.\nDiscussion",
      "APPENDIX\nEquation (A5)\nAllemang, R. J., and Brown, D. L. (1994). “Experimental modal analysis,” in Handbook.\n" +
      "Arabyan, A., and Wu, F. (1998). “A method for constrained\nmechanical systems,” Journal 2, 49–69.",
      "Blajer, W. (2002). “Numerical constraints in simulation,” Journal 7, 265–284.\n" +
      "Press, W. H., and Flannery, B. P.\n(2007). A long numerical methods book. Press, New York."
    ]));
    expect(result?.startPage).toBe(1);
    expect(result?.references.map(r => r.firstAuthorHint)).toEqual(["allemang", "arabyan", "blajer", "press"]);
    expect(result?.startHeading).toBeUndefined();
  });

  it("does not interpret occasional author mentions or a numbered list as a bibliography", async () => {
    expect(await new PdfSectionExtractor().extract(pdf([
      "Smith, A. (2001). A citation in prose.\nLee, B. (2002). Another mention.\n" +
      "1. Assemble the test apparatus.\n2. Calibrate the sensors.\n3. Start recording.\n4. Take measurements.\n5. Stop recording."
    ]))).toBeUndefined();
  });

  it("retries a stale, empty outline with an actual reference heading", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "Bibliography\nAppendix", "Works cited\n1. J. Smith, The first reference. 2020.\n2. A. Butler, The other reference. 2022."
    ], [{ title: "References", location: { position: { pageIndex: 0 } } }]));
    expect(result?.startPage).toBe(1);
    expect(result?.references).toHaveLength(2);
    expect(result?.startHeading).toBe("Works cited");
  });

  it("uses Zotero's structured outline without relying on document position", async () => {
    const document = pdf([
      "Introduction",
      "Appendix with many pages",
      "References\n[1] A. Author. A useful paper title. Journal, 2020.\n[2] B. Author. Another useful paper. 2021.",
      "Supplement"
    ], [
      { title: "Introduction", location: { position: { pageIndex: 0 } } },
      { title: "References", location: { position: { pageIndex: 2 } } },
      { title: "Supplement", location: { position: { pageIndex: 3 } } }
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.source).toBe("zotero-structure");
    expect(result?.startPage).toBe(2);
    expect(result?.references).toHaveLength(2);
  });

  it("scans headings across the whole document and stops at Appendix", async () => {
    const document = pdf([
      "Body",
      "REFERENCES\n[1] A. Author. A useful paper title. Journal, 2020.",
      "[2] B. Author. Another useful paper. 2021.\nAppendix\nExtra material",
      "More appendix"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.source).toBe("heading-scan");
    expect(result?.references).toHaveLength(2);
    expect(result?.references[1]?.raw).not.toContain("Extra material");
    expect(result?.endHeading?.toLowerCase()).toBe("appendix");
  });

  it("splits unnumbered author-year references with long author lists", async () => {
    const document = pdf([
      "Body",
      "References\nAchanta, R., Shaji, A., Smith, K., Lucchi, A., Fua, P., and Süsstrunk, S. SLIC superpixels compared to state-of-the-art superpixel methods. IEEE Transactions on Pattern Analysis and Machine Intelligence, 34(11):2274–2282, 2012.\nKim, H., Hwang, S., Kwak, S., and Ok, J. Active Label Correction for Semantic Segmentation with Foundation Models. In Forty-first International Conference on Machine Learning, 2024."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[1]?.raw).toContain("Active Label Correction");
  });

  it("stops at an Appendix omitted from the PDF outline", async () => {
    const document = pdf([
      "Body",
      "References\nKim, H., and Ok, J. A useful reference title. Journal, 2024.",
      "Appendix A\nKim, H., and Ok, J. This is appendix prose, not a reference."
    ], [{ title: "References", location: { position: { pageIndex: 1 } } }]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.endPage).toBe(2);
    expect(result?.references).toHaveLength(1);
    expect(result?.references[0]?.raw).not.toContain("appendix prose");
  });

  it("splits alphanumeric citation keys and joins discretionary line breaks", async () => {
    const document = pdf([
      "Body",
      "References\n[BCV13] Yoshua Bengio, Aaron Courville, and Pascal Vincent. Representation learn-\ning: A review and new perspectives. 2013.\n[BJP12] David M Blei, Michael I Jordan, and John W Paisley. Variational Bayesian inference with Stochastic Search. 2012.\n[BTL13] Yoshua Bengio and Eric Thibodeau-Laufer. Deep generative stochastic networks trainable by backprop. arXiv:1306.1091, 2013.\n[Online] Available: https://arxiv.org/abs/1306.1091\n[VLL + 10] Pascal Vincent, Hugo Larochelle, and Yoshua Bengio. Stacked denoising autoencoders for useful representations. 2010.\nA Visualisations\nAppendix content"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(4);
    expect(result?.references[0]?.index).toBeUndefined();
    expect(result?.references[0]?.raw).toContain("Representation learning");
    expect(result?.references[2]?.raw).toContain("[Online]");
    expect(result?.references[3]?.raw).toContain("VLL + 10");
    expect(result?.references[3]?.raw).not.toContain("Appendix content");
  });

  it("recognizes multiword surnames in unnumbered references", async () => {
    const document = pdf([
      "References\nSong, H., Kim, M., and Lee, J. Learning from noisy labels with deep neural networks. 2022.\nVanden Bergh, M., Boix, X., and Van Gool, L. Seeds: Superpixels extracted via energy-driven sampling. 2012."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[1]?.raw).toContain("Vanden Bergh");
  });

  it("does not treat a wrapped publication year as a numbered reference", async () => {
    const document = pdf([
      "References\nAchanta, R., and Foo, C. A complete paper title for testing. Journal Name,\n2012.\nChen, L.-C., and Adam, H. Another complete paper title for testing. Conference Name,\n2018."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[0]?.raw).toContain("2012");
    expect(result?.references[1]?.raw).toContain("Chen, L.-C.");
  });

  it("splits numbered MDPI references when PDF extraction omits the space after the marker", async () => {
    const document = pdf([
      "Body",
      "References\n1.Mead, D. J. Wave Propagation and Natural Modes in Periodic Systems. J. Sound Vib. 1975, 40, 19-39.\n2.Sepahvand, K.; Marburg, S. Numerical solution of one-dimensional wave equation. J. Comput. Acoust. 2007, 15, 579-593."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2]);
  });

  it("does not split a hanging-indent continuation author into a new reference", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, 0] });
        return { async getTextContent() { return { items: [
          item("References", 55),
          item("Jha, D., Smedsrud, P. H., Riegler, M. A., Halvorsen, P.,", 55),
          item("de Lange, T., Johansen, D., and Johansen, H. D. Kvasir-seg: A segmented polyp dataset. 2020.", 65),
          item("Joshi, A. J., Porikli, F., and Papanikolopoulos, N. Multi-class active learning for image classification. 2009.", 55)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[0]?.raw).toContain("de Lange");
    expect(result?.references[1]?.raw).toContain("Joshi");
  });

  it("orders two-column references by column before splitting", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
        return { async getTextContent() { return { items: [
          item("Bell, E. F. 2003, ApJ, 586, 794", 55, 90),
          item("References", 180, 110),
          item("Black, J. H. 2000, ApJ, 500, 100", 55, 70),
          item("Elmegreen, B. G. 1994, ApJ, 425, L73", 330, 100),
          item("Flower, D. R. 2006, A&A, 456, 215", 330, 80)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references.map(reference => reference.raw.split(",")[0])).toEqual(["Bell", "Black", "Elmegreen", "Flower"]);
  });

  it("keeps right-aligned one- and two-digit labels in the same column", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
        const reference = (number: number, x: number, y: number) => item(
          `[${number}] A. Author, Useful reference title number ${number}. Journal ${number} (2024) ${number}-${number + 1}.`, x, y
        );
        return { async getTextContent() { return { items: [
          item("References", 40, 760),
          ...Array.from({ length: 11 }, (_, index) => reference(index + 1, index < 9 ? 44 : 40, 740 - index * 20)),
          reference(12, 330, 740),
          reference(13, 330, 720)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references.map(reference => reference.index)).toEqual(Array.from({ length: 13 }, (_, index) => index + 1));
  });

  it("finds a headingless AIP list with bare superscript-style numbers", async () => {
    const document = pdf([
      "Article body without a references heading.\n1 T. Rossing, The Science of String Instruments (Springer, New York, 2016).\n2 N. Fletcher, The Physics of Musical Instruments (Springer, New York, 1998).\n3 R. Young, A useful paper title, Journal 24, 267-273 (1952).",
      "4 H. Fletcher, Another useful paper title, Journal 34, 749-761 (1962).\n5 B. Anderson, A third useful paper title, Journal 117, 3268-3272 (2005)."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.startPage).toBe(0);
    expect(result?.references).toHaveLength(5);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2, 3, 4, 5]);
  });

  // #8-C (10.1121/10.0039660). PDF.js can put each superscript on
  // its own line, then append the figure captions and article DOI.
  it("separates detached AIP superscripts across pages and excludes the article's own DOI", async () => {
    const result = await new PdfSectionExtractor().extract(pdf([
      "[1] A previous in-text citation.\nConclusion\n¹\nT. Rossing, The Science of String Instruments (Springer, New York, 2016).\n" +
      "²N. Fletcher, “Instrument tuning in practice,” Journal 23, 774–779 (1998).\n" +
      "3\nR. Young, “String vibration measurements,” Journal 24, 267–273 (1952).\n" +
      "FIG. 9. A diagram of the instrument.\nJ. Acoust. Soc. Am. 158 (4), October 2025\nhttps://doi.org/10.1121/10.0039660",
      "⁴ H. Fletcher, “Quality of piano tones,” Journal 34, 749–761 (1962).\n" +
      "⁵\nB. Anderson, “Another study of piano tones,” Journal 117, 3268–3272 (2005).\n" +
      "3202 J. Acoust. Soc. Am. 158 (4), October 2025\nhttps://doi.org/10.1121/10.0039660"
    ]));
    expect(result?.references.map(r => r.index)).toEqual([1, 2, 3, 4, 5]);
    expect(result?.references[0]?.raw).toMatch(/^1\s+T\. Rossing/);
    expect(result?.references[2]?.raw).toMatch(/\(1952\)\.$/);
    expect(result?.references[4]?.raw).toMatch(/\(2005\)\.$/);
  });

  it("does not mistake an indented pre-reference metadata block for a second column", async () => {
    const document: PdfDocument = {
      numPages: 2,
      async getPage(pageNumber) {
        const item = (str: string, x: number, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, x, y] });
        const pages = [
          [
            item("Funding: This research received no external funding.", 166, 760),
            item("Data Availability Statement: All data are included.", 166, 741),
            item("Acknowledgments: The authors thank their institution.", 166, 709),
            item("References", 36, 651),
            item("1. Mead, D. J. A useful paper title. Journal, 1975.", 36, 635),
            item("2. Sepahvand, K. Another useful paper title. Journal, 2007.", 36, 610)
          ],
          [item("3. Gu, M. A third useful paper title. Journal, 2009.", 36, 760)]
        ];
        return { async getTextContent() { return { items: pages[pageNumber - 1]! }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(3);
    expect(result?.endPage).toBe(1);
  });

  it("removes sequential PDF margin line numbers", async () => {
    const document = pdf([
      "References 212\nDries, R., et al. Giotto: a toolbox for spatial analysis 213\nand visualization. Genome Biol 2021;22(1):78. 214\nHao, Y., et al. Dictionary learning for single-cell analysis. 215\nNat Biotechnol 2024;42(2):293-304. 216"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[0]?.raw).toMatch(/spatial analysis\s+and visualization/);
    expect(result?.references[0]?.raw).not.toMatch(/\b21[3-6]\b/);
  });

  it("carries the previous author into an em-dash astronomy reference", async () => {
    const document = pdf([
      "References\nKennicutt, R. C. 1998a, ARA&A, 36, 189\n—. 1998b, ApJ, 498, 541"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references[1]?.firstAuthorHint).toBe("kennicutt");
  });

  it("splits a reference heading joined to the first numbered entry", async () => {
    const document = pdf([
      "Body",
      "REFERENCES [1] A. Author. A useful paper title. 2020.\n[2] B. Author. Another useful paper title. 2021."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2]);
  });

  it("supports common surname-first and initials-first author styles", async () => {
    const document = pdf([
      "References\nAjay A, Du Y and Gupta A (2022) Conditional generative modeling for decision-making. Journal 10: 1-10.\nM. Ahn, A. Brohan, and N. Brown. Grounding language in robotic affordances. 2022.\nAmit, T.; Nachmani, E.; and Wolf, L. 2021. Image segmentation with diffusion models.\nCao D, Leong B and Curcio CA (2021) Optical coherence tomography progression indicators. Journal 20: 2-12."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(4);
    expect(result?.references.map(reference => reference.firstAuthorHint)).toEqual(["ajay", "ahn", "amit", "cao"]);
  });

  it("recovers line boundaries from PDF coordinates when hasEOL is missing", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y] });
        return { async getTextContent() { return { items: [
          item("References", 50, 700),
          item("Amit, T.; Nachmani, E.; and Wolf, L. 2021. A complete reference title.", 50, 680),
          item("Baid, U.; Mohan, S.; and Bilello, M. 2021. Another complete reference title.", 50, 660)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
  });

  it("does not select non-sequential prose numbers as numbered references", async () => {
    const document = pdf([
      "References\nAmit, T.; and Wolf, L. A complete reference title. 2021.\n3. Dataset cohort details are reported separately.\nBaid, U.; and Mohan, S. Another complete reference title. 2022.\n9. Evaluation details are reported separately."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references.map(reference => reference.firstAuthorHint)).toEqual(["amit", "baid"]);
  });

  it("repairs small-caps headings split into separate PDF text glyph runs", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number, y: number, hasEOL = false) => ({ str, hasEOL, transform: [1, 0, 0, 1, x, y] });
        return { async getTextContent() { return { items: [
          item("R", 180, 300),
          item("EFERENCES", 188, 300, true),
          item("[1] A. Brohan, N. Brown, and C. Finn. A useful robotics paper. 2023.", 50, 280, true),
          item("[2] M. Ahn, A. Author, and B. Writer. Another useful robotics paper. 2022.", 50, 260, true)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2]);
  });

  it("keeps the consecutive numbered run when unrelated lines look like labels", async () => {
    const document = pdf([
      "R EFERENCES\n[1] A. Author. A useful paper title. 2020.\n[2] B. Author. Another useful paper title. 2021.\n893. A page artifact that is not a reference.\n[3] C. Author. A third useful paper title. 2022.\n[2] An in-text citation from content after the references."
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(3);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2, 3]);
    expect(result?.references[2]?.raw).not.toContain("in-text citation");
  });

  it("orders a split small-caps reference heading before a right-column bibliography", async () => {
    const document: PdfDocument = {
      numPages: 1,
      async getPage() {
        const item = (str: string, x: number, y: number, hasEOL = true) => ({ str, hasEOL, transform: [1, 0, 0, 1, x, y] });
        return { async getTextContent() { return { items: [
          item("Body text in the left column.", 50, 320),
          item("More body text in the left column.", 50, 280),
          item("R", 410, 300, false),
          item("EFERENCES", 418, 300),
          item("[1] A. Author. A useful paper title. 2020.", 320, 280),
          item("[2] B. Author. Another useful paper title. 2021.", 320, 260)
        ] }; } };
      }
    };
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(2);
    expect(result?.references.map(reference => reference.index)).toEqual([1, 2]);
  });

  it("continues after a pre-reference acknowledgement is reordered behind the first reference page", async () => {
    const document = pdf([
      "R EFERENCES\n[1] A. Author. A useful paper title. 2020.\n[2] B. Author. Another useful paper title. 2021.\nA CKNOWLEDGEMENT\nThis section was physically before the right-column bibliography.",
      "[3] C. Author. A third useful paper title. 2022.\n[4] D. Author. A fourth useful paper title. 2023.",
      "A. APPENDIX DETAILS\nAppendix text"
    ]);
    const result = await new PdfSectionExtractor().extract(document);
    expect(result?.references).toHaveLength(4);
    expect(result?.references[1]?.raw).not.toContain("physically before");
  });
});
