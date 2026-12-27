# Moving from another shop

**Admin → Import** (`/admin/import`, owner only) takes a CSV exported from another shop: products, customers or URL redirects. It is also linked from Products, Redirects and Customers → Import. To edit the products you already have, keep using Products → Import with this shop's own file.

Do it in this order: products, then customers, then redirects. Try it on a few rows first.

## How it works

1. Upload the file. Its column names say what it is. If they are not recognised, you choose what the file holds and which column is which.
2. Read the preview: what will be added, changed or skipped, and why, row by row. Nothing has been saved yet. The first 300 rows are listed (changes and additions first); the counts cover all of them.
3. Press Import. A large file is written in small steps and the page continues by itself; keep it open. If it stops, press Continue. If you closed it, upload the same file again: what is already in the shop is skipped.

The file is not stored. It travels with each step inside the page you have open.

Limits per file: UTF-8, comma, semicolon or tab separated, 3 MB, 10,000 rows, and 2,000 products, 5,000 customers or 1,000 redirects. The shop keeps at most 1,000 redirects in total, including those made for imported products. Split larger files (for products, keep all rows of one product in the same file).

## Products

Recognised columns, older and newer names: `Handle` / `URL handle`, `Title`, `Body (HTML)` / `Description`, `Vendor`, `Type`, `Tags`, `Published` / `Published on online store`, `Status`, `Option1 Name` and `Option1 Value` (up to 3), `Variant SKU` / `SKU`, `Variant Barcode` / `Barcode` / `Barcodes`, `Variant Price` / `Price`, `Variant Compare At Price` / `Compare-at price`, `Cost per item`, `Variant Inventory Tracker` / `Inventory tracker`, `Variant Inventory Qty` / `Inventory quantity`, `Variant Grams` / `Weight value (grams)`, `Image Src` / `Product image URL`, `Image Position`, `Variant Image` / `Variant image URL`, `SEO Title`, `SEO Description`, `Gift Card`. Other columns are listed in the preview and ignored.

- **Currency.** The file does not name one. Prices are read as your shop currency and you must tick that this is right. Nothing is converted.
- **Drafts.** New products are drafts unless you tick “Publish new products that are active in the file”.
- **Products already in the shop** (same URL name) are skipped unless you tick “Change products that are already in the shop”. Then only what the file has a value for is changed; an empty cell never clears a field; stock is left alone unless you also tick the stock box; a variant that is not in the file is removed (the preview says how many).
- **Descriptions** in HTML become the shop's Markdown. Scripts, styles, frames and pictures inside them are dropped; links to web and mail addresses stay. Tables and special layout are flattened. At most 5,000 characters.
- **Not carried over:** gift cards, more variants or option values than the shop allows (the product is skipped with the reason), a SKU on a product without options, different weights per variant (the first is used), untracked stock (starts at 0), “continue selling when out of stock” (set a backorder date), collections, metafields, tax settings, several markets' prices, image descriptions. Downloads and license keys are added on the product page.

## Images

Image addresses in the file are copied after the import on **Admin → Import → Images waiting to be copied**, three per step. Only `https://` addresses of public host names are asked for (also after a redirect); files are checked by content, must be within the photo size limit and count towards the storage limit, and each product takes at most 12. Photo uploads must be set up (an R2 bucket bound as `MEDIA`). Failures are listed with the reason and can be tried again. Copy them before you close the old shop.

## Customers

Recognised columns: `Email`, `First Name`, `Last Name`, `Phone`, `Accepts Email Marketing`, `Default Address Company`, `Address1`, `Address2`, `City`, `Province Code`, `Country Code`, `Zip`, `Phone`, `Tags`, `Note`. A row without an email address is skipped.

- **Passwords can't be moved.** Each imported customer chooses one with “Forgot password” on the sign-in page, which also confirms their email address. **The import sends no email**, so tell your customers yourself.
- **Newsletter.** Only a `yes` in the consent column subscribes someone, and you can turn that off. Someone who already unsubscribed stays unsubscribed. Import consent only if it was really given.
- **Existing accounts** are skipped unless you tick “Change customers who already have an account”. Then name and phone are updated, tags are added, a note is appended and an address is added if they have none. Email and password never change.
- Data is stored sealed, like any customer data. Order history is not imported.

## URLs and redirects

Visitors and search engines follow old links through redirects (Online store → Redirects).

- Collections, pages and blog posts have the same kind of address here (`/collections/x`, `/pages/x`, `/blogs/blog/post`): create them with the same URL name and old links keep working.
- Products move from `/products/x` to `/shop/x`. A product import adds these redirects for you (untick to skip). A draft product answers “Not found” until you publish it.
- A redirects file (`Redirect from`, `Redirect to`) is added to what you have: an existing redirect is never changed, a page that exists is never covered, loops are refused, and targets on other sites are skipped (add those by hand). Targets under `/products/` are rewritten to `/shop/`.
- Redirects work only once your domain points to this shop.
