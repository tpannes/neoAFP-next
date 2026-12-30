<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/viewer/assets/logos/neoafp-logo-dark.svg">
    <img src="src/viewer/assets/logos/neoafp-logo.svg" alt="neoAFP" width="400">
  </picture>
</h1>

A modern, web-based viewer for AFP (Advanced Function Presentation, MO:DCA) documents and their
resources: AFP files, page segments, overlays and fonts. Everything runs in the browser; files
never leave your device — there is no server component, no upload and no request to other sites.

**Open neoAFP in your browser: [neoafp.com](https://neoafp.com)**

![neoAFP start screen: the welcome page with the drop area and the feature list, page thumbnails on the left and the details panel on the right](docs/screenshots/startscreen.jpg)

## How neoAFP was built

neoAFP was created 100 % by AI: all code, tests and documentation were written by Claude Opus
(Anthropic), guided by me. After a fair amount of vibe coding, it is my first project built
with spec-driven development (SDD), using GitHub Spec Kit.

In spec-driven development the specification comes first and stays the reference for everything
else: requirements are written down and clarified before any code exists, then turned into a
technical plan and a list of small, ordered tasks that the AI implements one by one. Compared
with vibe coding, this has the following advantages:

- **A shared source of truth.** Requirements are numbered and precise, so the AI and I always
  mean the same thing, and every change can be traced from requirement to code and test.
- **Consistency across many sessions.** A large project outlives any single conversation; the
  spec, the plan and the task list carry the decisions from one session to the next.
- **Fewer repeated mistakes.** Every bug fix and design decision is written into the task list,
  so a later change or a fresh implementation does not fall into the same trap again.
- **Tests that follow the spec.** Expectations are derived from the requirements and the
  published AFP references, not from what the code happens to do.
- **Scope under control.** What is in, what is out and what is blocked is decided in the spec,
  not discovered halfway through the code.

How much code was written, how many tokens it took and what it cost up to version 1.0:
[neoAFP in Numbers](https://tpannes.github.io/neoAFP/docs/neoAFP%20in%20Numbers.html).

## Features

- **Open AFP data your way.** Drop files or a whole folder onto the window, or use the Open
  buttons. When you open a folder, neoAFP finds the fonts, overlays, page segments and form
  definitions the documents need by itself, even in 240, 300 and 600 dpi copies, and tells you
  at once which resources are missing. Add them later and the pages are redrawn. Files of
  several hundred megabytes open quickly; only the pages you look at are drawn.
- **See the pages as they will be printed.** Text, fonts, images, graphics, bar codes, overlays
  and embedded PDFs appear as on paper. Duplex sheets show front and back side by side, N-up
  sheets show all their pages, or you switch to one page after another. Scroll through the
  whole document, jump to a page, use the thumbnails (resized steplessly with the grip at
  their edge), and zoom to the page, to its width or to 100 %.
- **Measure positions.** A millimetre grid lays graph paper over the pages; while it is on, the
  pointer position is shown in millimetres from the top left corner of the sheet.
- **Know what is on a page.** The Details panel shows the file at a glance (documents, page
  groups, form definition, missing resources) and everything about the current page: size,
  sheet and side, print settings such as bins and copies, fonts, overlays, page segments,
  objects and index values.
- **Find text.** Search the text of all pages; neoAFP finds every word that contains the search
  term, ignores case and accents, and highlights every match on the page.
- **Copy text.** Mark text on a page with the mouse, as in a document (double click for a word,
  triple click for a line), and copy it with Ctrl+C or ⌘C; Ctrl+A or ⌘A marks the whole page.
- **Trace any element to its source.** Click text, an image or a line on the page and the
  structure view opens on the structured field that drew it, even when it comes from an overlay
  or page segment in another file. The other way round, any field can show you where it lands
  on the page.
- **Pick colors.** Point the color picker at text, a line, graphics, an image or the paper,
  on the page or in a resource preview, to see the color as the file gives it (OCA name, RGB,
  CMYK or CIELab values) next to the color on screen. Images that neoAFP decodes itself (IOCA,
  IM) give their exact pixel values. Step through stacked elements with Tab, and click to copy
  the color.
- **Look inside the data stream.** The structure view shows every structured field and triplet
  as a tree, with decoded parameters and the raw bytes in hex. Find fields by name or
  identifier, or by the text the tree shows (TLE names and values, NOP texts, names of pages,
  page groups and resources), jump to a byte offset, group long runs of like items, and choose
  the code page for text where the file does not say.
- **Work with index values and comments.** TLEs appear as a table with one row per page group
  and one column per index name; NOPs as a list with their page, encoding and text. Columns
  fit their content and keep the width you drag them to. Sort, filter, hide columns or ISIS
  Papyrus tagging records, and export both as JSON or CSV.
- **Edit AFP files.** Turn on editing in the settings menu (three lines at the top right).
  Edits are always saved as a new file, which opens right away; the original is never changed.
  One file is edited at a time: save or discard its changes before you edit the next. Every
  change can be undone until you save.
  - *Index values:* change, delete or add TLEs in the TLE browser, for single page groups or
    thousands at once, also with a plain-text search and replace with preview.
  - *Comments:* change, delete or add NOPs in the NOP browser.
  - *Pages and documents:* tick pages in the thumbnails, or open *Documents and pages* in the
    edit bar to remove whole documents and page ranges; resources only they used can be left out
    of the copy.
  - *Page content:* open *Page content* in the edit bar to see what prints on the page; delete
    an element, or deactivate it, which turns its fields into NOPs of the same length.
  - *Text on the page:* double-click text to correct it in place. The new text keeps its
    position, font and color; characters the font lacks are refused, and overlapping other text
    or leaving the page is pointed out.

  A document index in the file and the pointers of AFP Tagging are adjusted to the copy. Before
  saving, neoAFP lists the references it cannot adjust, such as links and tagging pointers to
  removed or deleted elements, and an index kept in a separate file.
- **Compare two AFP files.** AFP Compare pairs the pages of two open files by their content, so
  that an added or missing page does not shift all the others, and compares them in the
  background while you already look at the results.
  - *Pages:* side by side or laid over each other, with the differences marked and the changed
    words listed. A slider sets the shift that is no difference, from exact to 2 mm.
  - *Areas left out:* draw rectangles over print dates or page counters; their content does not
    count, on all pages, only on the first or only on the following pages of a document. Areas
    are kept in named templates in your browser.
  - *Structure:* added, removed and changed structured fields, with both values of every changed
    parameter, triplet and text control sequence; one click opens the field in the structure view.
  - *Report:* save the result as HTML, with images of the differing pages if you like, or as
    Markdown.
- **Read the metadata.** XMP properties of Metadata Objects (uncompressed, GZIP- or
  EXI-compressed) and of embedded images and PDFs, and the document structure of AFP Tagging
  (headings, paragraphs, tables, figures with their alternate text), with each tagged element
  shown on the page.
- **Explore resources.** The Resource Explorer shows every font, overlay, page segment, image,
  form definition and color profile of the open files as previews or as a list. Filter by type,
  content, size, resolution, font or encoding, look at character sets and code page tables, see
  each medium map of a form definition as a diagram, and download any resource with its exact
  original bytes, a preview as PNG or TIFF, or the whole list as CSV.
- **Take pages with you.** Export the whole file or a page range as PDF, with searchable text,
  embedded fonts and sharp graphics, on request as PDF/A-2b for archiving. Or save the current
  page as a PNG or TIFF image, or as plain text in reading order.
- **Use it in your language.** The interface speaks English, German, French, Spanish, Italian,
  Dutch, Simplified Chinese and Japanese, follows your browser's language, and has a light and
  a dark theme; the settings menu changes both.

## Install as an app

In Chrome, Edge and Brave on the desktop, neoAFP can be installed as an app: open
[neoafp.com](https://neoafp.com) and choose **Install neoAFP** in the browser menu (in Chrome
under *Cast, save and share*) or click the install icon in the address bar. neoAFP then has its
own window and appears among your programs. Double-click an `.afp`, `.ovl`, `.psg` or `.pseg`
file, or use *Open with → neoAFP*, and it opens in a new neoAFP window; the browser asks once
whether neoAFP may open these files. A file with a single resource opens straight in the
Resource-Explorer's preview. The files are read on your device as before, and the app always
loads the current version of neoAFP. Safari and Firefox cannot associate file types with web
apps; there, drop the files onto the window or use the Open buttons.

## Supported formats

| Area | Supported |
|---|---|
| Data stream | MO:DCA-P documents and resource files (with or without record separators); inline and external resource groups; resources found by file name or by the name in their Begin field, by resolution (240/300/600 dpi copies); encrypted objects and text are not decoded but shown with their alternate (outline, icon, alternate text) |
| Text | PTOCA presentation text (also overstrike); raster, Type 1 and CID-keyed font character sets; TrueType/OpenType fonts as files or embedded in object containers, with vertical writing, font linking and glyph runs (glyph IDs drawn from the font outlines); EBCDIC (Latin, Japanese, Simplified Chinese), ASCII/ANSI and Unicode code pages |
| Images | IOCA (uncompressed, IBM MMR, RL4, G3 MH/MR, G4 MMR, TIFF algorithm 2, TIFF LZW (also with predictor), TIFF PackBits, JPEG, JBIG2; tiles, transparency masks, color spaces), IM images, JPEG, JPEG 2000, PNG, GIF, TIFF, DIB (BMP) and PCX in object containers |
| Graphics | GOCA for AFP (lines with line types, ends and joins, boxes, arcs, curves, areas with fill patterns, custom patterns, linear and radial gradients and boundary lines, markers, character strings in AFP fonts with angle and direction, images) |
| Bar codes | BCOCA: Code 39, Code 93, Code 128 (with GS1 HRI), Codabar, MSI, Industrial/Matrix/Interleaved 2-of-5, UPC/EAN with supplements, POSTNET/PLANET, RM4SCC/KIX, Intelligent Mail, Japan Post, Australia Post, Royal Mail Mailmark, GS1 DataBar (all variants), Data Matrix, QR Code (also with image), PDF417 (also Macro PDF417), MaxiCode, Aztec, Han Xin |
| Embedded objects | PDF pages (pdf.js, bundled; it also decodes the JPEG 2000 and JBIG2 images), SVG graphics (AFPC SVG Subset, also gzip-compressed), images and fonts in object containers |
| Print control | Form definitions (medium maps, duplex, N-up, medium overlays, copies, bins, media types) |
| Metadata | TLE, NOP; XMP (Metadata Objects, uncompressed, GZIP- or EXI-compressed, and XMP embedded in JPEG, PNG, TIFF, PDF); AFP Tagging document structure; Color Management Resources and ICC profiles are read by the library |

## Known gaps

| Gap | Reason |
|---|---|
| Line data, mixed-mode data and page definitions | **Out of scope.** They are not part of MO:DCA: they are defined in IBM's line data reference, and page definitions are usually built with PPFA. Such files are listed as not supported. |
| Object containers other than PDF, JPEG, JPEG 2000, PNG, GIF, TIFF, DIB, PCX, SVG and TrueType/OpenType fonts (e.g. EPS, PCL) | **Out of scope.** Each would need a full PostScript or PCL interpreter in the browser. |
| Further copies of a copy group, N-up partition origins, Include Page between pages | **Out of scope.** neoAFP shows each sheet once as the document lays it out; it does not simulate a print run with repeated copies or inserted pages. N-up page positions are taken as positions on the sheet, and an Include Page between pages is reported. |
| Mixing rules, conditional page overlays and links (Link Logical Element) | **Out of scope.** They depend on the printer or on interaction outside a static page view; the viewer draws objects in order over each other and shows the fields in the structure view. |
| Retired Color Attribute Table fields and line-data page definition fields are shown raw in the structure view | **Out of scope.** The Color Attribute Table is retired in MO:DCA, and page definitions belong to line data (see above). |
| IOCA ABIC and concatenated ABIC images (X'08', X'0A') | **Spec not available.** The IOCA Reference does not define the algorithm; it points to an IBM research paper from 1988 that is not available. A decoder written without it could draw wrong images unnoticed. |
| IOCA OS/2 Image Support color compression (X'0B') | **Spec not available.** It is based on an early, unpublished draft of JPEG that differs from the JPEG standard, so browsers cannot decode it either. |
| Royal Mail RED TAG bar codes | **Spec not available.** BCOCA only lists the data fields and the symbol size; Royal Mail never published the bar encoding, and the symbology is deprecated. |
| TIFF LZW with predictor for bilevel images | **Not defined.** The predictor works on 8-bit samples; the IOCA and TIFF specifications do not say how it applies to 1-bit images (libtiff refuses them as well). |
| IOCA nColor images, image subsampling (e.g. YCbCr) and Include Tile | **Not yet implemented.** Rarely used IOCA features that neoAFP does not draw yet. |
| EXI-compressed metadata written with an XML schema | **Schema not in the file.** Such a stream can only be read with the schema it was encoded with, which the AFP file does not carry; schema-less EXI is decoded. The Metadata Object is listed with its header. |
| JBIG2 in tiled IOCA images and JBIG2 files in random-access organization | **No samples.** Single JBIG2 images are drawn; these rarer forms would need extra handling that could not be tested against real files. |
| Color management resources and ICC profiles (also as stand-alone files) are not applied to colors | **Design decision.** They are listed as resources with their details; colors are shown as defined in the document, so the view does not depend on profile handling. |

## Sample files

The folder [`samples/`](samples/) holds AFP files to try the viewer with. All names, addresses,
numbers and companies in them are made up. Open them with **Open files**, or drag them onto
the window.

| File | What it shows |
|---|---|
| `neoAFP-Geschaeftsbrief.afp` | A 5-page business letter with letterhead overlay, signature page segment, table, bar and donut charts, a color image, QR code, DataMatrix and Code 128, followed by a 2-page PDF form embedded in an object container |
| `neoAFP-Kampagne-FR27.afp` | A marketing campaign: 5,000 personalized mailings (10,000 pages) in three variants, with 55,000 TLEs and 10,001 NOPs – good for testing large files and the TLE and NOP tables |
| `neoAFP-Energy-Jahresabrechnungen-2026.afp` | 100 annual electricity bills of 5 pages each (one document per customer) with charts, tables, a picture and TLEs, using embedded TrueType fonts |
| `neoAFP-Energy-Outline-Duplex-2026.afp` | The same bills with AFP Type 1 outline fonts (font character sets, code page, coded fonts) and a form definition for duplex printing from two input bins |
| `neoAFP-Wandkalender-2027.afp` | A wall calendar with holidays and moon phases, A5 pages printed 2-up on A4 landscape with a medium overlay of cut marks |
| `neoAFP-DeepBlue-Kasparow-1997-Partie6.afp` | Game 6 of Deep Blue vs. Garry Kasparov (1997), one board per move, chess pieces as Unicode symbols |
| `neoAFP-Ode-an-die-Freude.afp` | Sheet music of Beethoven's "Ode an die Freude" with lyrics; all notation drawn as GOCA vector graphics |

The fonts embedded in the samples and their licenses are listed in `THIRD-PARTY-NOTICES.md`.

## Third-party code

- [pdf.js](https://mozilla.github.io/pdf.js/) (Apache License 2.0), bundled in `vendor/pdfjs/`
  for embedded PDF pages, with its decoders and fonts under their own licenses.
- Code page tables generated from ICU data (Unicode License V3), see
  `src/lib/codepages/tables/SOURCE.md`.
- Bar code tables derived from BWIPP (MIT License), noted in the files that use them.
- GS1 DataBar, Han Xin and Royal Mail Mailmark encoders ported from Zint (BSD 3-Clause
  License), noted in the files that use them.

Details and license texts: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

Copyright (C) 2026 Timo Pannes

neoAFP is free software: you can redistribute it and/or modify it under the terms of the GNU
Affero General Public License as published by the Free Software Foundation, either version 3
of the License, or (at your option) any later version. It is distributed in the hope that it
will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

If you run a modified version of neoAFP for others over a network (for example on a web
server), the license requires you to offer those users the source code of your version
(section 13).
