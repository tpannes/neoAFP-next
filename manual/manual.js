/**
 * The manual (specs/005-manual). The pages are plain HTML that also reads well without this script;
 * it adds what comes from the program itself, so that it is never out of date: the version and the
 * icons of the buttons. It also marks the chapter being read in the table of contents, and lets the
 * link to the other language open the same chapter there.
 */

import { VERSION } from '../src/version.js';
import { icon } from '../src/viewer/icons.js';

/** Shows the version, the logo of a theme chosen in neoAFP and the icons (`data-icon`, names as in icons.js). */
function fill() {
  const { theme } = document.documentElement.dataset;
  if (theme) document.querySelector('.top source').media = theme === 'dark' ? 'all' : 'not all';
  document.querySelector('.version').textContent = `Version ${VERSION}`;
  for (const place of document.querySelectorAll('[data-icon]')) place.append(icon(place.dataset.icon));
}

/**
 * Finds the section being read: the last one that begins above the upper third of the window.
 * @param {HTMLElement[]} sections Sections with an id, in the order of the page.
 * @returns {HTMLElement|null} Section, or null above the first one.
 */
function sectionInView(sections) {
  const line = window.innerHeight / 3;
  return sections.findLast((s) => s.getBoundingClientRect().top <= line) ?? null;
}

/** Marks the section being read in the table of contents and in the link to the other language. */
function follow() {
  const section = sectionInView(sections);
  if (section === shown) return;
  shown = section;
  for (const link of links) {
    if (section && link.hash === `#${section.id}`) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
  const current = document.querySelector('.contents [aria-current]');
  // Only the table of contents scrolls; scrollIntoView could move the page too.
  if (current && (current.offsetTop < contents.scrollTop || current.offsetTop + current.offsetHeight > contents.scrollTop + contents.clientHeight)) {
    contents.scrollTop = current.offsetTop - contents.clientHeight / 3;
  }
  other.hash = section ? section.id : '';
}

const contents = document.querySelector('.contents');
const links = [...contents.querySelectorAll('a')];
const sections = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
const other = document.querySelector('.top a[hreflang]');
let shown = null;

fill();
follow();
window.addEventListener('scroll', follow, { passive: true });
window.addEventListener('resize', follow);
