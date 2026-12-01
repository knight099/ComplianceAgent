# Expo posters

Three A1 portrait posters (594 × 841 mm). Print the PDFs; the PNGs are previews.

| File | Message |
| --- | --- |
| `poster-1-audit.pdf` | The five-minute audit: one leaver found in four systems, fixed by two people, proven by a fresh check |
| `poster-2-privacy.pdf` | Your data stays yours: relay in your network, keys in your vault, counts not values, AI sees aliases |
| `poster-3-connect.pdf` | Connects to what you already run, and the frameworks it maps to, with DPDP Rules 2025 |

Printing: full bleed is not needed (the dark background runs to the edge; ask the printer for 3 mm bleed if they want it, or print on matt vinyl or photo paper). Screens in the posters are captured from the presentation workspace at 3× resolution.

To change a poster, edit the HTML, then run `node docs/expo/render.cjs` (needs Playwright's Chromium) to regenerate the PDFs and previews. To re-capture the screens, run the presentation (`npm run demo:mock`) and repeat the capture.
