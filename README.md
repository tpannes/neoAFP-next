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

Manual: [English](https://tpannes.github.io/neoAFP/manual/en.html) ·
[Deutsch](https://tpannes.github.io/neoAFP/manual/de.html), also in the menu of neoAFP

![neoAFP start screen: the welcome page with the drop area and the feature list, page thumbnails on the left and the details panel on the right](assets/screenshots/startscreen.jpg)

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
  embedded fonts and sharp graphics, on request as PDF/A-2b for archiving. Pages of embedded PDFs
  keep their text and lines where possible. Or save the current page as a PNG or TIFF image, or as
  plain text in reading order.
- **Use it in your language.** The interface speaks English, German, French, Spanish, Italian,
  Dutch, Simplified Chinese and Japanese, follows your browser's language, and has a light and
  a dark theme; the settings menu changes both.

## Screenshots

Click a picture to see it in full size. All names, numbers and companies in the pictures are
invented sample data.

### Viewing pages

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/pages-duplex.webp"><img src="assets/screenshots/pages-duplex.webp" alt="The Pages view with an electricity bill: front and back of the first sheet side by side, page thumbnails on the left, the Details panel with documents, pages, form definition and print job on the right"></a>
      <br><b>Pages as they will be printed.</b> Duplex sheets show front and back side by side, with thumbnails on the left and the facts about the file on the right.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/pages-n-up.webp"><img src="assets/screenshots/pages-n-up.webp" alt="A wall calendar printed 2-up: the cover and January on one landscape sheet, and the Page tab of the Details panel with page size, position on the sheet, print settings, fonts and objects"></a>
      <br><b>N-up and page details.</b> Two A5 calendar pages on one A4 sheet, placed by the form definition. The Page tab lists size, print settings, fonts, overlays and objects of the current page.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/text-search.webp"><img src="assets/screenshots/text-search.webp" alt="The search field with the words green power, the counter 1 of 59, and the matches highlighted on the first page of the bill"></a>
      <br><b>Text search.</b> Every match in the document is counted and highlighted on the page, and the arrows step from hit to hit.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/grid-and-color-picker.webp"><img src="assets/screenshots/grid-and-color-picker.webp" alt="A bar chart under a millimetre grid with rulers in centimetres; the color picker points at a bar and shows RGB 10 121 87 and the hex value"></a>
      <br><b>Millimetre grid and color picker.</b> Graph paper over the page to read distances and sizes, and the color of any element as the file gives it.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/barcodes.webp"><img src="assets/screenshots/barcodes.webp" alt="A sampler page with fifteen bar codes, among them QR Code, Data Matrix, Aztec, PDF417, MaxiCode, Code 128, GS1-128, EAN-13 and RM4SCC"></a>
      <br><b>Bar codes.</b> neoAFP draws them from the data in the file, from QR Code and Data Matrix to EAN, Code 128 and postal codes.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/dark-theme.webp"><img src="assets/screenshots/dark-theme.webp" alt="neoAFP in the dark theme with the open menu: the switch for editing, eight languages, and the themes System, Light and Dark"></a>
      <br><b>Dark theme and eight languages.</b> The menu changes both, and it is where editing is turned on.
    </td>
  </tr>
</table>

### Looking inside a file

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/inspect-element.webp"><img src="assets/screenshots/inspect-element.webp" alt="The green summary box of the bill is outlined on the page; a small window names it as Graphics and gives the pointer position in millimetres and page units"></a>
      <br><b>Inspect page elements.</b> Point at anything on the page to see what it is and where it lies. A click opens the field that drew it.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/structure.webp"><img src="assets/screenshots/structure.webp" alt="The Structure view: the tree of a document down to the selected Graphics Data field, next to it the identifier, offset, length and location of the field and its bytes in hexadecimal"></a>
      <br><b>Structure view.</b> Every structured field as a tree, with its decoded parameters, its place in the file and the raw bytes in hex.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/metadata-and-tagging.webp"><img src="assets/screenshots/metadata-and-tagging.webp" alt="The Details panel with the XMP properties of the document and its structure from AFP Tagging; the table with the bill amount is marked on the page"></a>
      <br><b>Metadata and AFP Tagging.</b> XMP properties and the document structure with alternate texts. “Show” marks the tagged element on the page.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/missing-resources.webp"><img src="assets/screenshots/missing-resources.webp" alt="The back of a sheet with a hatched placeholder for the missing overlay O1NEONXT, and the Log Viewer with two warnings about missing resources"></a>
      <br><b>Missing resources.</b> Placeholders on the page and messages in the Log Viewer name what is missing. Add the files later and the pages are redrawn.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/tle-browser.webp"><img src="assets/screenshots/tle-browser.webp" alt="The TLE view: a table with twelve page groups and columns such as customer, account, name, city, tariff, meter and amount"></a>
      <br><b>TLE browser.</b> The index values as a table, one row per page group. Sort, filter, hide columns, and export as JSON or CSV.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/nop-browser.webp"><img src="assets/screenshots/nop-browser.webp" alt="The NOP view: a list of 24 comments with their offset, encoding and text"></a>
      <br><b>NOP browser.</b> All comments of the file with offset, encoding and text, searchable and ready to export.
    </td>
  </tr>
</table>

### Editing

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-find-and-replace.webp"><img src="assets/screenshots/edit-find-and-replace.webp" alt="The Find and replace dialog for the TLE Tariff: Green Power becomes Wind &amp; Solar, and the preview lists eight values before and after"></a>
      <br><b>Find and replace in index values.</b> Changes TLEs of many page groups at once, with a preview of every value before and after.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-tle.webp"><img src="assets/screenshots/edit-tle.webp" alt="The TLE table after the replacement: eight changed tariffs are marked in yellow, and the edit bar offers Undo, Discard changes and Save copy"></a>
      <br><b>Changes stay visible.</b> Changed values are marked until you save, and every step can be undone. The original file is never changed.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-documents-and-pages.webp"><img src="assets/screenshots/edit-documents-and-pages.webp" alt="The editor for documents and pages: three of twelve documents are marked as removed, two pages are ticked, and page 4 is shown as a preview"></a>
      <br><b>Remove documents and pages.</b> Tick single entries or enter ranges, and check them in the preview first.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-page-content.webp"><img src="assets/screenshots/edit-page-content.webp" alt="The editor for page content: the page with outlined elements next to the list of its objects; the bar code is deleted, a paragraph is deactivated, and the headline is ticked"></a>
      <br><b>Edit page content.</b> Delete elements of a page, or deactivate them, which turns their fields into NOPs of the same length.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-text.webp"><img src="assets/screenshots/edit-text.webp" alt="The headline of the bill in an input field on the page, changed to Your green electricity bill for 2026"></a>
      <br><b>Correct text on the page.</b> Double-click a text and type. The new text keeps its position, font and color.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/edit-save-copy.webp"><img src="assets/screenshots/edit-save-copy.webp" alt="The dialog Save an edited copy with the new file name and a ticked option to leave out the page segment S1NEOLND"></a>
      <br><b>Save a copy.</b> Edits always go into a new file. Resources that only removed pages used can be left out.
    </td>
  </tr>
</table>

### Comparing and exporting

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/compare-pages.webp"><img src="assets/screenshots/compare-pages.webp" alt="AFP Compare with two versions of a bill side by side: differing amounts and a reworded sentence are framed, the changed words are listed on the right, the list on the left shows only the pages that differ"></a>
      <br><b>Two runs side by side.</b> AFP Compare pairs the pages by their content, frames the differences and lists the changed words. Five pages that only one file has do not shift the others.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/compare-overlay.webp"><img src="assets/screenshots/compare-overlay.webp" alt="Overlay of two versions of a page with the calculation of a bill: the page is gray, differing digits are red, blue or orange and framed, with a legend above"></a>
      <br><b>Laid over each other.</b> Unchanged content turns gray; what only one of the two files prints stands out in color.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/compare-excluded-areas.webp"><img src="assets/screenshots/compare-excluded-areas.webp" alt="AFP Compare with a hatched excluded area over the bill date on both pages; the panel on the right shows its position and size in millimeters and the pages it applies to"></a>
      <br><b>Leave out what may differ.</b> Draw an area over a print date and it no longer counts. Areas are kept in named templates; the slider sets the shift that is no difference.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/compare-structure.webp"><img src="assets/screenshots/compare-structure.webp" alt="Structure comparison: differences listed page by page with field name and both values, and the selected PTX field with the old and the new sentence in a table"></a>
      <br><b>Compare the structure.</b> Every added, removed and changed structured field, with both values down to the text control sequence.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/compare-report.webp"><img src="assets/screenshots/compare-report.webp" alt="HTML report opened in the browser: a table with the changed words of page 21 and below it both versions of the page with framed differences and a hatched excluded area"></a>
      <br><b>Hand over the result.</b> The report as an HTML file with images of the differing pages, or as Markdown for a ticket.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/export-pdf.webp"><img src="assets/screenshots/export-pdf.webp" alt="Dialog Export as PDF with the page range 1-10, 26-30 and PDF/A-2b ticked"></a>
      <br><b>Export as PDF.</b> The whole file or a page range, with searchable text and embedded fonts, on request as PDF/A-2b for archiving.
    </td>
  </tr>
</table>

### Exploring resources

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/resource-explorer.webp"><img src="assets/screenshots/resource-explorer.webp" alt="The Resource Explorer: a grid of previews with fonts, form definitions, overlays, embedded PDF forms and an image"></a>
      <br><b>Resource Explorer.</b> Fonts, form definitions, overlays, page segments and images of all open files as previews.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/resource-list.webp"><img src="assets/screenshots/resource-list.webp" alt="The resources as a list with type, dimensions, file size, encoding and source; the open Type filter offers coded fonts, code pages, overlays and more"></a>
      <br><b>List and filters.</b> The same resources as a sortable list. Filter them by type, content, size, resolution, font or encoding.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="assets/screenshots/font-preview.webp"><img src="assets/screenshots/font-preview.webp" alt="The preview of the font Noto Sans Bold with a large sample, the first of its 399 characters, and its properties"></a>
      <br><b>Fonts.</b> A sample and every character of a font. Each resource can be saved with its original bytes or as an image.
    </td>
    <td width="50%" valign="top">
      <a href="assets/screenshots/form-definition.webp"><img src="assets/screenshots/form-definition.webp" alt="The form definition F1NEODPX with its two medium maps M1FIRST and M2NEXT: diagrams of front and back, and the print settings of each"></a>
      <br><b>Form definitions.</b> Each medium map as a diagram of the sheet, with its trays, copies and page positions.
    </td>
  </tr>
</table>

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
