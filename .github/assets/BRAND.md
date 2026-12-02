# Bitpify brand assets

Bitpify has one logo: **Receipt Coin**. A torn paper slip in Bitcoin orange with a coin stamped on it, the Bitcoin B in the coin, and a printed dotted line. It says one thing: a Bitcoin sale, paid and settled.

Use it everywhere the product appears: the admin header and sign-in page, the browser-tab icon, the "Powered by Bitpify" badge, the README, social previews, app icons and avatars.

## Files

All files are vector SVG, in this folder. The wordmark is Poppins SemiBold drawn as outlines, so no font is needed to show it.

| File | Use |
|---|---|
| `bitpify-receipt-logo-dark.svg` | Logo with wordmark, cream text, for dark backgrounds |
| `bitpify-receipt-logo-light.svg` | Logo with wordmark, near-black text, for light backgrounds |
| `bitpify-receipt-mark.svg` | The slip on its own, for dark backgrounds |
| `bitpify-receipt-mark-light.svg` | The slip on its own, for light backgrounds (cream coin) |
| `bitpify-receipt-mark-mono-black.svg`, `bitpify-receipt-mark-mono-white.svg` | One-colour jobs: print, stamps, engraving. The coin is cut out, so the ground shows through |
| `bitpify-receipt-mark-small.svg` | Small-size variant: three teeth, a bigger coin, no dotted line. Use at 48 px and below |
| `bitpify-receipt-tile-dark.svg`, `bitpify-receipt-tile-orange.svg` | App-icon tiles |
| `bitpify-receipt-favicon.svg` | Favicon: the small variant on an orange tile |
| `social-preview.png` | GitHub social preview (1280×640). Upload it under Settings → General → Social preview |

The admin uses the same artwork inline from `src/views/brand.ts`. Each is plain paths and rectangles, with no masks or ids, so it can appear several times on a page.

## Colors

| Color | Hex | Use |
|---|---|---|
| Bitcoin orange | `#F7931A` | Primary: the slip, the B, tiles, links on dark |
| Near-black | `#111111` | Dark ground, the coin on dark |
| Cream | `#FBF5E9` | Light ground, the coin on light, text on dark |
| Mono white | `#FFFFFF` | One-colour white |
| Mono black | `#000000` | One-colour black |

Flat colours only: no gradients, glows, shadows or outlines on the logo.

## Typeface

The wordmark is Poppins SemiBold (600), outlined in the logo files. Supporting text can use Poppins Regular and Medium. Poppins is licensed under the SIL Open Font License 1.1 (free, including commercial use), © 2020 The Poppins Project Authors.

## The Bitcoin B

Draw the B as a B with two short vertical strokes through the top and the bottom. Never use one long line through it (that reads as a dollar sign), and never swap it for a plain letter B. Always use the supplied files.

## Clear space and minimum sizes

- **Clear space:** half the height of the icon, on every side. Nothing enters it.
- **Logo with wordmark:** at least 24 px high (12 mm in print).
- **Icon alone:** 32 px preferred. Below 48 px use `bitpify-receipt-mark-small.svg`, never a scaled-down copy of the large mark. At 16 px that is the only version that stays clear.

## Do

- Pick the file for the ground: dark, light, or one of the mono files.
- Keep orange `#F7931A`, near-black `#111111` and cream `#FBF5E9`.
- Use the mono files for one-colour print and stamps.
- Keep Bitpify its own brand: no mascots, and no marks or voice borrowed from other projects.

## Don't

- Stretch, squash, rotate or tilt the logo.
- Recolour it, or put orange on orange.
- Use the single-line B.
- Add shadows or outlines, or redraw the wordmark in another font.
- Put it on a busy photo.
- Use thin orange shapes on cream at small sizes: use the near-black or mono version there.

## Rights

The logo and the name are covered by [TRADEMARKS.md](../../TRADEMARKS.md), which is a draft pending legal review. Until that is final, ask before using the logo to promote anything other than Bitpify itself.

The Bitcoin B is free for anyone to use, so on its own it does not make a logo distinctive. What belongs to Bitpify is the whole mark: the slip, the coin, the colours and the name together.

## Before going public

Run a trademark and name search for "Bitpify" and for the Receipt Coin mark (EUIPO, WIPO Global Brand Database, USPTO). Receipt and shop shapes are common in commerce branding, so ask a professional how far the mark can be protected.
