import { describe, expect, it } from "vitest";
import { CitationParser } from "../src/core/CitationParser";

const parser = new CitationParser();
const block = (raw: string) => ({ raw, fragments: [] });

describe("CitationParser", () => {
  it("omits the final coauthor and publication year from an unquoted title", () => {
    expect(parser.parse(block("[8] A. Lee, K. Price, and J. Kim. Learning object motion from video, 2021.")))
      .toMatchObject({ firstAuthor: "lee", title: "Learning object motion from video", year: 2021 });
  });

  it("skips four-digit page spans when finding a publication year", () => {
    const result = parser.parse(block("Mina E. Park, Jane Stone, and Tom Young. Object tracking in dense scenes. J. Vision 15(2):1929–1958, 2014."));
    expect(result).toMatchObject({ firstAuthor: "park", year: 2014 });
  });

  it("reads a wrapped preprint ID but ignores a numeric substring of a journal DOI", () => {
    expect(parser.parse(block("A. Lee. Tracking objects. https://arxiv.org/abs/2310. 12345v2")).arxiv).toBe("2310.12345");
    expect(parser.parse(block("A. Lee. Tracking objects. doi:10.9999/j.2023.12345")).arxiv).toBeUndefined();
  });

  it("keeps title-internal commas between an initials list and a proceedings boundary", () => {
    const result = parser.parse(block("[2] I. Martínez García et al., “Robots under stress,” in Proceedings of ICRA, 2022."));
    expect(result.firstAuthor).toBe("garcia");
    const comma = parser.parse(block("4. J. Wu, M. Park, Control across robots, sensors, and tasks, in: Proceedings of ICRA, 2024."));
    expect(comma.title).toBe("Control across robots, sensors, and tasks");
  });

  it("recognizes a single author with multiple surname particles before the date", () => {
    const result = parser.parse(block("Peter van den Berg. 2020. Control with a learned cost function. In Proceedings of ICRA."));
    expect(result).toMatchObject({ firstAuthor: "berg", title: "Control with a learned cost function" });
  });

  it("separates a question title from the following venue", () => {
    const result = parser.parse(block("Nguyen M (2022) Can a robot infer its current state? Robotics Reports 12:90–101"));
    expect(result).toMatchObject({ firstAuthor: "nguyen", year: 2022, title: "Can a robot infer its current state?" });
  });

  it("reads surname particles and hyphenated initials before a colon-delimited title", () => {
    const result = parser.parse(block("1. van der Meer, J., Kim, J.-H.: Perception under occlusion. In: Proceedings of ICRA. pp. 2–9 (2023)."));
    expect(result).toMatchObject({ firstAuthor: "meer", year: 2023, title: "Perception under occlusion", itemTypeHint: "conferencePaper" });
  });

  it("keeps the family name when a full name includes a particle", () => {
    const result = parser.parse(block("[1] Eva de Vries, Min Kim, and Sun Lee. 2022. Visual sensing for manipulators. Journal of Robotics."));
    expect(result.firstAuthor).toBe("vries");
  });

  it("does not turn a paper title into a year-last journal name", () => {
    const result = parser.parse(block("1. S. García López, et al., Learning from noisy labels. Journal of Vision 5, 45–58 (2021)."));
    expect(result).toMatchObject({ firstAuthor: "lopez", title: "Learning from noisy labels", year: 2021 });
  });

  it("reads a titleless chemistry article and a proceedings locator", () => {
    expect(parser.parse(block("1 E. Brown, J. Chem. Phys., 2020, 12, 100–110."))).toMatchObject({
      firstAuthor: "brown", title: undefined, containerTitle: "J. Chem. Phys", volume: "12", pages: "100–110"
    });
    expect(parser.parse(block("[6] J. Kim, in Proceedings of the Robotics Conference, Vol. 7 (Press, 2021), pp. 12–19."))).toMatchObject({
      firstAuthor: "kim", title: undefined, volume: "7", pages: "12–19", itemTypeHint: "conferencePaper"
    });
  });

  it("preserves a real paper title before a proceedings locator", () => {
    const result = parser.parse(block("[6] J. Kim, Safe operation of mobile robots, in Proceedings of the Robotics Conference, Vol. 7 (Press, 2021), pp. 12–19."));
    expect(result.title).toBe("Safe operation of mobile robots");
  });

  it("extracts DOI, year, author, and title", () => {
    const result = parser.parse(block('[12] Vaswani, A. et al. (2017). Attention Is All You Need. NeurIPS. doi:10.5555/1234.5678'));
    expect(result.doi).toBe("10.5555/1234.5678");
    expect(result.year).toBe(2017);
    expect(result.firstAuthor).toBe("vaswani");
    expect(result.normalizedTitle).toBe("attention is all you need");
  });

  it("normalizes versioned arXiv IDs", () => {
    expect(parser.parse(block("Smith, J. (2024). A useful paper. arXiv:2401.12345v3")).arxiv).toBe("2401.12345");
  });

  it("extracts a title when an IEEE-style year appears at the end", () => {
    const result = parser.parse(block("[7] T. N. Kipf and M. Welling. Semi-Supervised Classification with Graph Convolutional Networks. In ICLR, 2017."));
    expect(result.normalizedTitle).toBe("semi supervised classification with graph convolutional networks");
    expect(result.year).toBe(2017);
    expect(result.firstAuthor).toBe("kipf");
  });

  it("does not confuse an IEEE venue with a single author", () => {
    const result = parser.parse(block("[9] J. Smith. A Reliable Paper Title. Journal of Testing, vol. 5, 2024."));
    expect(result.firstAuthor).toBe("smith");
    expect(result.normalizedTitle).toBe("a reliable paper title");
  });

  it("extracts book-section container metadata", () => {
    const result = parser.parse(block('Kim, H. (2022). "A Shared Chapter Title." In Collected Research Methods, pp. 10-24. Academic Press.'));
    expect(result.normalizedTitle).toBe("a shared chapter title");
    expect(result.normalizedContainerTitle).toBe("collected research methods");
    expect(result.itemTypeHint).toBe("bookSection");
  });

  it("classifies an abbreviated proceedings citation as a conference paper", () => {
    const result = parser.parse(block('[194] J. Choi, K. Yi et al., “Vab-al: Incorporating class imbalance and difficulty with variational bayes for active learning,” in Proc. of CVPR, 2021, pp. 6749–6758.'));
    expect(result.normalizedTitle).toBe("vab al incorporating class imbalance and difficulty with variational bayes for active learning");
    expect(result.firstAuthor).toBe("choi");
    expect(result.year).toBe(2021);
    expect(result.normalizedContainerTitle).toBe("proc of cvpr");
    expect(result.itemTypeHint).toBe("conferencePaper");
  });

  it("does not infer a book section from quotes and page numbers alone", () => {
    const result = parser.parse(block('J. Smith, “A paper with numbered pages,” in Collected Research, pp. 10–20, 2022.'));
    expect(result.itemTypeHint).toBeUndefined();
  });

  it("recognizes a bare conference acronym after In", () => {
    const result = parser.parse(block('A. Author, “A useful method for testing,” in ICML, 2024.'));
    expect(result.itemTypeHint).toBe("conferencePaper");
  });

  it("parses a BibTeX-style citation key with full given names", () => {
    const result = parser.parse(block("[BCV13] Yoshua Bengio, Aaron Courville, and Pascal Vincent. Representation learning: A review and new perspectives. 2013."));
    expect(result.firstAuthor).toBe("bengio");
    expect(result.normalizedTitle).toBe("representation learning a review and new perspectives");
    expect(result.year).toBe(2013);
  });

  it("separates an ICML-style author list from an unquoted title", () => {
    const result = parser.parse(block("Achanta, R., Shaji, A., Smith, K., Lucchi, A., Fua, P., and Süsstrunk, S. Slic superpixels compared to state-of-the-art superpixel methods. IEEE Transactions on Pattern Analysis and Machine Intelligence, 34(11):2274–2282, 2012."));
    expect(result.firstAuthor).toBe("achanta");
    expect(result.normalizedTitle).toBe("slic superpixels compared to state of the art superpixel methods");
    expect(result.year).toBe(2012);
  });

  it("parses a multiword surname", () => {
    const result = parser.parse(block("Vanden Bergh, M., Boix, X., and Van Gool, L. Seeds: Superpixels extracted via energy-driven sampling. In Computer Vision–ECCV 2012, 2012."));
    expect(result.firstAuthor).toBe("bergh");
    expect(result.normalizedTitle).toBe("seeds superpixels extracted via energy driven sampling");
    expect(result.itemTypeHint).toBe("conferencePaper");
  });

  it("stops an unquoted title before lowercase arXiv metadata", () => {
    const result = parser.parse(block("Liu, S., Zeng, Z., Ren, T., et al. Grounding dino: Marrying dino with grounded pre-training for open-set object detection. arXiv preprint arXiv:2303.05499, 2023."));
    expect(result.normalizedTitle).toBe("grounding dino marrying dino with grounded pre training for open set object detection");
    expect(result.arxiv).toBe("2303.05499");
  });

  it("parses a labeled single author written with a full given name", () => {
    const result = parser.parse(block("[Dev86] Luc Devroye. Sample-based non-uniform random variate generation. In Proceedings of the Winter Simulation Conference, 1986."));
    expect(result.firstAuthor).toBe("devroye");
    expect(result.normalizedTitle).toBe("sample based non uniform random variate generation");
  });

  it("parses a spaced citation key and full names with a middle initial", () => {
    const result = parser.parse(block("[VLL + 10] Pascal Vincent, Hugo Larochelle, Isabelle Lajoie, Yoshua Bengio, and Pierre-Antoine Manzagol. Stacked denoising autoencoders: Learning useful representations in a deep network. 2010."));
    expect(result.firstAuthor).toBe("vincent");
    expect(result.normalizedTitle).toBe("stacked denoising autoencoders learning useful representations in a deep network");
  });

  it("does not treat a middle initial in a full-name author list as the title boundary", () => {
    const result = parser.parse(block("[17] Minchul Kim, Anil K. Jain, and Xiaoming Liu. AdaFace: Quality adaptive margin for face recognition. In CVPR, 2022. 2, 4, 6"));
    expect(result.firstAuthor).toBe("kim");
    expect(result.year).toBe(2022);
    expect(result.normalizedTitle).toBe("adaface quality adaptive margin for face recognition");
  });

  it("accepts a short but distinctive two-word title", () => {
    const result = parser.parse(block("Kirillov, A., Mintun, E., Ravi, N., and Girshick, R. Segment anything. In Proceedings of the IEEE/CVF International Conference on Computer Vision, 2023."));
    expect(result.normalizedTitle).toBe("segment anything");
  });

  it("repairs detached PDF diacritics in an author surname", () => {
    const result = parser.parse(block("M¨ uller, N. M. and Markert, K. Identifying mislabeled instances in classification datasets. In IJCNN, 2019."));
    expect(result.firstAuthor).toBe("muller");
    expect(result.normalizedTitle).toBe("identifying mislabeled instances in classification datasets");
  });

  it("parses a title-less A&A astronomy reference", () => {
    const result = parser.parse(block("Krumholz, M. R., & Thompson, T. A. 2007, ApJ, 669, 289"));
    expect(result).toMatchObject({
      firstAuthor: "krumholz",
      year: 2007,
      title: undefined,
      normalizedContainerTitle: "astrophysical journal",
      volume: "669",
      pages: "289"
    });
  });

  it("parses an astronomy article number", () => {
    const result = parser.parse(block("Planck Collaboration XIII. 2016, A&A, 594, A13"));
    expect(result).toMatchObject({
      firstAuthor: "collaboration",
      normalizedContainerTitle: "astronomy astrophysics",
      volume: "594",
      articleNumber: "A13"
    });
  });

  it("parses a title-less physics reference with the year last", () => {
    const result = parser.parse(block("[1] A. Einstein, Ann. Phys. 17, 891 (1905)."));
    expect(result).toMatchObject({
      firstAuthor: "einstein",
      year: 1905,
      title: undefined,
      normalizedContainerTitle: "annalen physik",
      volume: "17",
      pages: "891"
    });
  });

  it("parses a bare superscript-style AIP citation marker", () => {
    const result = parser.parse(block("12 E. A. Cohen, “Some effects of inharmonic partials on interval perception,” Music Percept. 1, 323–349 (1984)."));
    expect(result.firstAuthor).toBe("cohen");
    expect(result.year).toBe(1984);
    expect(result.normalizedTitle).toBe("some effects of inharmonic partials on interval perception");
  });

  it("reads an AIP author immediately after a superscript", () => {
    expect(parser.parse(block("⁹A. Galembo, A. Askenfelt, “Perceptual relevance of inharmonicity and spectral envelope in the piano bass range,” Acta Acust. Acust. 90, 528–536 (2004).")))
      .toMatchObject({ firstAuthor: "galembo", year: 2004, normalizedTitle: "perceptual relevance of inharmonicity and spectral envelope in the piano bass range" });
  });

  it("separates a JASA book title from its publisher and page range", () => {
    expect(parser.parse(block("Golub, G. H., and Van Loan, C. F. (1996). Matrix Computations (Johns Hopkins University Press, Baltimore, MD), pp. 1–694.")))
      .toMatchObject({ firstAuthor: "golub", year: 1996, title: "Matrix Computations" });
  });

  it("parses a comma-delimited mathematics title", () => {
    const result = parser.parse(block("[2] T. Tao, A quantitative ergodic theory proof of Szemeredi's theorem, Electron. J. Combin. 13 (2006), R99."));
    expect(result.firstAuthor).toBe("tao");
    expect(result.normalizedTitle).toBe("a quantitative ergodic theory proof of szemeredi s theorem");
    expect(result.year).toBe(2006);
  });

  it("keeps a roman-numbered subtitle as part of an MDPI reference title", () => {
    const result = parser.parse(block("1. Mead, D.J. Wave Propagation and Natural Modes in Periodic Systems: II. Multi-Coupled Systems, With and Without Damping. J. Sound Vib. 1975, 40, 19–39."));
    expect(result.normalizedTitle).toBe("wave propagation and natural modes in periodic systems ii multi coupled systems with and without damping");
    expect(result.firstAuthor).toBe("mead");
    expect(result.year).toBe(1975);
  });

  it("parses a Vancouver biomedical reference", () => {
    const result = parser.parse(block("Smith JA, Doe B. Biomarkers improve early disease detection in adults. J Med. 2020;12(3):100-110."));
    expect(result.firstAuthor).toBe("smith");
    expect(result.normalizedTitle).toBe("biomarkers improve early disease detection in adults");
    expect(result.year).toBe(2020);
  });

  it("keeps the title after a single Vancouver author even when the initial is not punctuated separately", () => {
    expect(parser.parse(block("20. Felson DT. The sources of pain in knee osteoarthritis. Curr Opin Rheumatol 2005;17:624–8.")))
      .toMatchObject({ firstAuthor: "felson", year: 2005, title: "The sources of pain in knee osteoarthritis" });
  });
});
