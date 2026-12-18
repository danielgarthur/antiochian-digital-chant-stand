# Antiochian Digital Chant Stand

A touch-friendly website for using the service texts and sheet music of the Antiochian Orthodox Christian Archdiocese of North America at the chant stand.

- Browse services by date and switch between **Notes** and **Music**.
- Tap a music link in the service notes to jump to that hymn and setting. The browser remembers your reading position for each PDF.
- Open the pitch pipe with the tuning-fork button to play a reference tone from C3 to B4.

## Quick start

From the repository root, use Python 3.10 or newer and Node.js 24, the version used in CI.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python pipeline/build_local.py --start 2026-09-05 --end 2026-09-07
npm run dev
```

Open [http://localhost:8000](http://localhost:8000). The date range is inclusive. The local builder fetches available service PDFs and their linked music from the Archdiocese's website. The development server refreshes frontend asset versions and serves editable files without caching.

## Build and maintain the library

Use `--today` to build today's services.

```sh
.venv/bin/python pipeline/build_local.py --today
```

To check for updated downloads on a build, add `--refresh-services` for service PDFs or `--refresh-music` for music PDFs.

### Add service and music PDFs

- Put local service PDFs in `pipeline/input/`. These PDFs are ignored by Git.
- Put parish-specific service PDFs in [`pipeline/special-input/`](pipeline/special-input/) to include them in deployed builds. Commit accompanying music under [`special-music/`](special-music/) and use the music files' GitHub URLs in the service PDF.
- Name dated service files like `Sep 06 2026 ORTHROS.pdf` or `Sep 24 2026 VIGIL.pdf`. Files without a recognized date appear as undated entries.

Run the library builder without date arguments to use local and committed service PDFs.

```sh
.venv/bin/python pipeline/build_library.py
```

When you supply a date range, the build includes in-range and undated manual inputs and gives the API's PDF precedence when the date and service type match.

### Validate and test

Run site validation after generating the library. The Playwright tests use fixture data and can run independently of the library build.

```sh
.venv/bin/python pipeline/validate_site.py
.venv/bin/python -m unittest discover -s pipeline -p 'test_*.py'
npm ci
npx playwright install chromium
npm run test:ui
```

## Deploy to GitHub Pages

1. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**.
2. Add `ANTIOCHIAN_CLIENT_SECRET` as a GitHub Actions repository secret.

The deployment workflow runs on pushes to `master` and on Saturdays at 11:17 a.m. Central time. You can also run it manually with an optional date range. By default it builds nine days, from the most recent Saturday through the following weekend's Sunday. A failed or empty build leaves the last successful deployment online. [Deployment workflow](.github/workflows/deploy-pages.yml)

The service watcher checks the live site daily for upcoming weekend dates with no services. If the Archdiocese has posted PDFs for those dates, it triggers a rebuild of the deployed date range. [Service watcher workflow](.github/workflows/watch-services.yml)

## Repository layout

| Path | Contents |
| --- | --- |
| [`docs/`](docs/) | Static site source and the directory published to GitHub Pages |
| [`pipeline/`](pipeline/) | Library builder, PDF processing, site validation, and unit tests |
| [`tests/`](tests/) | Playwright UI tests and fixtures |

The build generates `docs/data/music.json`, `docs/data/build-report.json`, service PDFs in `docs/services/`, music PDFs in `docs/pdfs/`, and PDF.js in `docs/vendor/pdfjs/`. Git ignores these outputs and the local download caches under `pipeline/`.

Maintainer references include the [pitch pipe](docs/js/pitch-pipe.js), [music link parser](pipeline/extract_music_links.py), and [PDF optimizer](pipeline/optimize_pdfs.py).

## License

The project code is available under the [MIT License](LICENSE).
