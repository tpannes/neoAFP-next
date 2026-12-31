/*
 * manual/index.html: opens the manual in the language chosen in neoAFP, else in the language of the
 * browser: German, or English for all others.
 */
(function () {
  var language = navigator.language;
  try {
    language = JSON.parse(localStorage.getItem('neoafp.prefs') || '{}').language || language;
  } catch (e) {
    // Storage unavailable: the language of the browser decides.
  }
  location.replace((/^de\b/i.test(language) ? 'de' : 'en') + '.html' + location.hash);
})();
