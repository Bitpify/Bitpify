# Content types

*Content → Content types.* Some text belongs to many products: a size guide, a maker, a material, a list of questions. Write it once as an **entry**, and show it wherever it belongs. When you change it, it changes everywhere.

## Set it up

1. *Content → Content types*: start from an example (size guides, makers, materials, questions) or add your own type. A type has a name and up to 20 fields.
2. Add its entries. Every entry has a title and a picture; the fields say the rest.
3. The owner adds a [custom field](selling.md#custom-fields) under *Settings → Custom fields*, with the type under *Entries of a content type*.
4. On each product or collection, pick the entries. One field can hold up to 20.

| Field type | Holds |
|---|---|
| Text, long text | Up to 200 or 5,000 characters |
| Formatted text | Markdown like a page: headings, lists, links, your own pictures |
| Table | Cells pasted from a spreadsheet, or with `|` between them. The first line has the column names. Up to 100 lines, that one included, and 12 columns |
| Number, yes/no, date, web address | As in custom fields |

A field keeps its type once it is saved. Renaming it keeps its values; removing it hides them, and they are gone the next time an entry is saved.

## Where it shows

- **On the product.** An entry of a type without pages opens in place: *Size guide: Rings*. An entry with a page is a link to it.
- **On a page of its own**, when the type has *Give every entry a page of its own*: `/info/<type>/<entry>`, with the products it is picked on. `/info/<type>` lists the entries.
- **In your theme.** The section *Content* shows the entries of one type as cards with a picture, or as rows that open. Good for questions and answers.
- **Also:** store search (the 1,000 entries changed last) and the sitemap (entries with a page), and the link suggestions of the theme editor.

A hidden entry shows nowhere. It stays picked on its products, and comes back when you make it visible.

## Good to know

- The last part of an address can't be changed later. It is the entry's name in files and programs.
- In the product CSV a field holds the names with commas between them: `ann-example, bob`. A name that doesn't exist is refused. In the [Admin API](api.md) it is a list.
- Deleting an entry takes it off its products. A type can't be deleted while a custom field points to it.
- With more languages on, *Translate* on a type or an entry translates its texts. Each text is translated once for the whole shop.
- Limits: 50 types, 500 entries of each.
- Staff need the *Pages, blog and policies* permission. Everything in an entry is public once it is visible.

## For programs

`content_types`, `content_entries` and `custom_field_defs.content_type` (`migrations/0099_content_types.sql`). `src/core/contentTypes.ts` reads and checks everything; a custom field stores the names with commas between them.
