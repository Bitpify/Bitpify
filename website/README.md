# Bitpify docs site

The help center and developer docs (Astro Starlight). Pages are in `src/content/docs/`; the menu is in `astro.config.mjs`.

```bash
npm ci
npm run dev      # preview while you write
npm run build    # static site in dist/
npm run deploy   # to your Cloudflare account (static files, no route set)
```

## Animated pictures

Each one is a pair in `public/media/`: `<name>.webp` (animated) and `<name>-still.webp` (shown to visitors who prefer reduced motion). Copy an existing `<figure class="walkthrough">` block and describe the steps in its `alt`. `public/walkthrough.js` adds the *Pause animation* and *Enlarge* buttons. Record them on the demo shop (`npm run demo`) only: never a real shop, order, key or name.
