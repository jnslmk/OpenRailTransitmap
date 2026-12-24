# Type specimens for Twin bends

The [comparison](../type.html) loads these files locally. The app does not import them; it ships the full IBM Plex Sans files instead.
The three alternatives are variable WOFF2 subsets of upright fonts from Google Fonts.
Each file keeps weights 400–700 and the copyright and licence records. The accompanying
OFL files come from the same directories as the fonts.

| Source family | Google Fonts file | Upstream revision from METADATA.pb | Width axis | Subset | Bytes |
| --- | --- | --- | --- | --- | ---: |
| IBM Plex Sans | [IBMPlexSans[wdth,wght].ttf](https://github.com/google/fonts/tree/main/ofl/ibmplexsans) | [3e31289](https://github.com/googlefonts/plex/tree/3e312890b3b9e47378b30dedfe4196a42151243c) | 100 | [industrial](industrial-OFL.txt) | 48,912 |
| Atkinson Hyperlegible Next | [AtkinsonHyperlegibleNext[wght].ttf](https://github.com/google/fonts/tree/main/ofl/atkinsonhyperlegiblenext) | [7925f50](https://github.com/googlefonts/atkinson-hyperlegible-next/tree/7925f50f649b3813257faf2f4c0b381011f434f1) | Default | [atkinson](atkinson-OFL.txt) | 23,056 |
| Archivo | [Archivo[wdth,wght].ttf](https://github.com/google/fonts/tree/main/ofl/archivo) | [b5d6398](https://github.com/googlefonts/Archivo/tree/b5d63988ce19d044d3e10362de730af00526b672) | 85 | [archivo](archivo-OFL.txt) | 43,724 |

The IBM licence reserves “Plex”. The modified font uses “Study Industrial” internally.
The comparison names the original family so readers can identify its source.

## Reproducing the comparison

Use FontTools 4.69.1 to instantiate each width and restrict the weight axis before
subsetting. Save and reopen the intermediate font. For the IBM file, replace the
family and PostScript names with Study Industrial and StudyIndustrial in the name
records. Keep the default layout features plus tnum and the default name IDs plus
13 and 14. Request U+0000–01FF, U+2000–20FF, U+1E9E and U+2192, then export WOFF2.
Only glyphs present in each source survive. Atkinson lacks the right arrow. Use the
existing UI icons or allow fallback for it.

The [Fira Sans study](../taktlos.html) uses the same subset settings to measure
three static files. The full TTFs in the repository supply the reference specimens.

Check German letters ÄÖÜäöüßẞ and shape 0123456789 with tabular figures at 400,
500 and 700. All digits within each weight have the same advance. Archivo changes
advance between weights, so use one weight throughout a time column.
