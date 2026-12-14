# EBCDIC code page tables

Generated from the ICU mapping files below; do not edit by hand.

Source: ICU character set mapping files from https://github.com/unicode-org/icu-data,
folder `charset/data/ucm`, revision `6eac2f4d349d9f4a0825103bb41845d8e5ab7add`. License: Unicode License V3 (see `LICENSE-ICU-DATA.txt`).
Only mappings valid for decoding are included (round-trip `|0` and decode-only `|3`).

| CCSID | Table | ICU file | 1-byte mappings | 2-byte mappings |
|---|---|---|---|---|
| 37 | `ebcdic-037.js` | `ibm-37_P100-1999.ucm` | 256 | 0 |
| 273 | `ebcdic-273.js` | `ibm-273_P100-1999.ucm` | 256 | 0 |
| 277 | `ebcdic-277.js` | `ibm-277_P100-1999.ucm` | 256 | 0 |
| 278 | `ebcdic-278.js` | `ibm-278_P100-1999.ucm` | 256 | 0 |
| 280 | `ebcdic-280.js` | `ibm-280_P100-1999.ucm` | 256 | 0 |
| 284 | `ebcdic-284.js` | `ibm-284_P100-1999.ucm` | 256 | 0 |
| 285 | `ebcdic-285.js` | `ibm-285_P100-1999.ucm` | 256 | 0 |
| 297 | `ebcdic-297.js` | `ibm-297_P100-1999.ucm` | 256 | 0 |
| 500 | `ebcdic-500.js` | `ibm-500_P100-1999.ucm` | 256 | 0 |
| 871 | `ebcdic-871.js` | `ibm-871_P100-1999.ucm` | 256 | 0 |
| 1047 | `ebcdic-1047.js` | `ibm-1047_P100-1995.ucm` | 256 | 0 |
| 1140 | `ebcdic-1140.js` | `ibm-1140_P100-1997.ucm` | 256 | 0 |
| 1141 | `ebcdic-1141.js` | `ibm-1141_P100-1997.ucm` | 256 | 0 |
| 1142 | `ebcdic-1142.js` | `ibm-1142_P100-1997.ucm` | 256 | 0 |
| 1143 | `ebcdic-1143.js` | `ibm-1143_P100-1997.ucm` | 256 | 0 |
| 1144 | `ebcdic-1144.js` | `ibm-1144_P100-1997.ucm` | 256 | 0 |
| 1145 | `ebcdic-1145.js` | `ibm-1145_P100-1997.ucm` | 256 | 0 |
| 1146 | `ebcdic-1146.js` | `ibm-1146_P100-1997.ucm` | 256 | 0 |
| 1147 | `ebcdic-1147.js` | `ibm-1147_P100-1997.ucm` | 256 | 0 |
| 1148 | `ebcdic-1148.js` | `ibm-1148_P100-1997.ucm` | 256 | 0 |
| 1149 | `ebcdic-1149.js` | `ibm-1149_P100-1997.ucm` | 256 | 0 |
| 300 | `ebcdic-300.js` | `ibm-300_P120-2006.ucm` | 0 | 11635 |
| 930 | `ebcdic-930.js` | `ibm-930_P120-1999.ucm` | 226 | 11635 |
| 939 | `ebcdic-939.js` | `ibm-939_P120-1999.ucm` | 226 | 11635 |
| 1390 | `ebcdic-1390.js` | `ibm-1390_P110-2003.ucm` | 227 | 22102 |
| 1399 | `ebcdic-1399.js` | `ibm-1399_P110-2003.ucm` | 227 | 22102 |
| 935 | `ebcdic-935.js` | `ibm-935_P110-1999.ucm` | 163 | 9356 |
| 1388 | `ebcdic-1388.js` | `ibm-1388_P103-2001.ucm` | 163 | 32405 |

## IBM Japanese PC code pages (Shift-JIS based)

`ibm-942.js` and `ibm-943.js` are made by `tools/generate-ibm-sjis.mjs` from ICU mapping files of the
same revision (Unicode License V3), the IBM variants with X'5C' yen and X'7E' overline. Decoding uses
`|0` and `|3`; the canonical encoding uses `|0`, else the encode-only fallback `|1`.

| CCSID | Table | ICU file | 1-byte mappings | 2-byte mappings |
|---|---|---|---|---|
| 932 | `ibm-932.js` | `ibm-942_P120-1999.ucm` without X'80', X'A0', X'FD'–X'FF' (single-byte code page 897) | 191 | 9145 |
| 942 | `ibm-942.js` | `ibm-942_P120-1999.ucm` | 196 | 9145 |
| 943 | `ibm-943.js` | `ibm-943_P130-1999.ucm` | 191 | 9604 |
