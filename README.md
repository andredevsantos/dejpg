# JPG+RAW Pairing Deleter

A CLI tool that finds JPG files with matching RAW counterparts and lets you delete or back them up. Built with [Bun](https://bun.com) and [@clack/prompts](https://github.com/natemoo-re/clack).

## Install

```bash
bun install
```

## Usage

```bash
bun run index.ts
```

The tool will walk you through an interactive flow:

1. **Folder path** — enter the directory to scan (defaults to current directory)
2. **Recursive** — optionally search subfolders
3. **Cross-folder matching** — if recursive, optionally match JPGs and RAWs across different folders (verified via EXIF date taken)
4. **Scan report** — shows total JPGs, RAWs, and how many JPGs have a matching RAW
5. **Action** — choose to delete the paired JPGs permanently, back them up to a timestamped folder, or cancel
6. **Loop** — after each operation, the tool asks for another folder. Press Ctrl+C or Esc to exit.

## Matching logic

### Same-folder (default)

Two files match when they share the **same directory and same base filename** (case-insensitive), where one has a JPG extension and the other has a RAW extension.

```
photos/DSC_1234.JPG  +  photos/DSC_1234.NEF  →  match
```

### Cross-folder (opt-in, recursive only)

When enabled, files can match across different directories if they share the **same base filename AND the same EXIF date taken** (`DateTimeOriginal`). This handles folder structures like Lightroom's where RAWs and JPGs live in separate subdirectories.

```
photos/_DSF5422.RAF        (date: 2021:02:14 17:46:50)
photos/jpgs/_DSF5422.JPG   (date: 2021:02:14 17:46:50)  →  match
```

Files with no readable EXIF date are skipped in cross-folder mode to avoid false matches.

## Supported formats

### RAW extensions

| Extension | Camera brand              |
| --------- | ------------------------- |
| `.arw`    | Sony                      |
| `.cr2`    | Canon (older)             |
| `.cr3`    | Canon (newer / CRAW)      |
| `.dng`    | Adobe / Leica / others    |
| `.nef`    | Nikon                     |
| `.nrw`    | Nikon (compact)           |
| `.orf`    | Olympus / OM System       |
| `.pef`    | Pentax                    |
| `.raf`    | Fujifilm                  |
| `.rw2`    | Panasonic / Lumix         |
| `.srw`    | Samsung                   |
| `.3fr`    | Hasselblad                |
| `.iiq`    | Phase One                 |
| `.x3f`    | Sigma                     |

### JPG extensions

`.jpg`, `.jpeg`

## EXIF reading

EXIF metadata is read using [ExifReader](https://github.com/nicolo-ribaudo/exif-reader). Only the first 256KB of each file is read for speed.

For proprietary RAW formats that ExifReader can't parse directly (e.g. Fujifilm RAF), the tool scans the file header for an embedded JPEG or TIFF segment and parses EXIF from there. EXIF dates are cached and read in parallel batches for performance.

## Project structure

```
index.ts      TUI orchestration (prompts, spinner, progress bar)
scanner.ts    Processing logic (scanning, pairing, EXIF, file ops)
```
