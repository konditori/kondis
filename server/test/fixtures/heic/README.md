# HEIC photos

HEVC-coded HEIC files as phones make them, for `test/medium/specs/image-processor.spec.ts`. They are drawings made for these tests: four squares, red and green above blue and yellow, 320×240 unless noted. They show no person or place and hold no such metadata.

| File                    | What it is                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `portrait.heic`         | Turned a quarter clockwise by the file, and marked as turned in EXIF as well, as phones do                  |
| `mirrored.heic`         | Mirrored by the file and in EXIF                                                                            |
| `tiled.heic`            | 1200×900, stored in tiles of 512×512, as phones store every photo                                           |
| `display-p3-10-bit.heic` | 10 bits, with a Display P3 profile                                                                          |
| `transparent.heic`      | Blue on the left, transparent on the right                                                                  |
| `several.heic`          | Two pictures. The main one is the second                                                                    |

Made with Sharp and `heif-enc` from libheif 1.23.7:

- The squares are an SVG that Sharp saves as PNG, or as JPEG `.withMetadata({ orientation })` for the turned and mirrored ones, or `.toColourspace('rgb16').withIccProfile('p3')` for the 10-bit one.
- `heif-enc -q 50 -p preset=slow` makes the HEIC, with `--cut-tiles 512` for the tiled one and `-b 10` for the 10-bit one.
- `several.heic` is `heif-enc -q 50 -p preset=slow magenta.png squares.png`, with the item number in its `pitm` box changed from 1 to 2.
