# Theme files

A theme file holds a whole theme: its settings, colors and sections, the pictures and fonts it uses, and the pages you choose. Use it to keep a copy, to move your look to another shop, or to share it.

## Save, download, add, use

- **Save:** *Online store → Themes → Save this theme*. It keeps the draft, or the live theme when there is no draft. A shop can keep 30.
- **Download:** on the theme's page, *Download file*. You get `<name>.bitpify-theme.json`.
- **Add:** *Add a theme*, from a file or from a link, or pick one from the [directory](directory.md). The theme goes into *Your themes*. The draft and the live store stay as they are.
- **Use:** on the theme's page, *Load into draft*, then publish as usual.

All of it needs the *Theme* permission. Making or replacing pages needs *Pages, blog and policies* too.

## What is in the file

| Part | In the file |
| --- | --- |
| Settings, color schemes, sections, page templates | Always |
| Pictures and uploaded fonts the theme and its pages use | Always: up to 40, 10 MB together |
| Pages | The visible ones you tick, up to 20: title, text, description and template |
| Logo, favicon, social links; products, collections, blogs, custom fields and content types chosen in sections; pictures that belong to your deployment (`/site/…`) | Only when you untick *Take out what belongs to your shop* |
| Custom CSS and Custom HTML sections | Only when the owner ticks it |
| Translations of the theme's texts | No. The new shop translates them again |

The page of a saved theme tells you when its texts hold an email address or your shop's name. It does not find other private details: read the texts before you share.

## What happens to a file you add

A file can come from anyone, so nothing in it is taken as it is. That goes for a link and for the directory too.

- The theme goes through the same check as one from the editor. Unknown sections and settings, unsafe links and wrong values are dropped. Sections this version does not have are named.
- Each picture and font is recognized by its first bytes, stored under a new name, and counted in your storage. If one is wrong, nothing is added.
- Its page lists the other sites it links to, its pages and its custom code.
- **Custom code stays out** of the preview and of the draft, unless the owner ticks *Take its custom code along*. Custom HTML is cleaned on every page view as always; custom CSS can still move, hide or restyle anything.
- Its pages are made only when you tick them, and are live at once. Existing ones change only when you tick that too, and that is live at once.

Files are up to 15 MB. Deleting a theme leaves its pictures in your picture library, because your draft or another version may use them.

## For programs

JSON: `format` is `bitpify-theme`, `version` is `1`, then `name`, `about`, `author`, `made_with`, `theme`, `pages` and `assets` (storage key → base64). A file with a higher `version` is refused. `src/theme/files.ts` reads and checks it, `src/lib/themeLibrary.ts` stores it in `theme_library` (`migrations/0100_theme_library.sql`).
