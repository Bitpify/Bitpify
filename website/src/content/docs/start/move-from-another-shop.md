---
title: Move from another shop
description: How to bring products, photos, customers and redirects from another shop into Bitpify with CSV files, and what can't be moved.
---

If your old shop can export CSV files, Bitpify can read its products, customers and redirects. Only the owner can do this. Nothing is saved until you have seen a preview.

Work in this order: products, customers, redirects. Try a file with a few rows first.

## 1. Products

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/import-products-still.webp" />
<img src="/media/import-products.webp" alt="A CSV file is chosen, the preview lists three products, the currency is confirmed and the products are imported as drafts." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Importing three products. The pictures use example data.</figcaption>
</figure>

1. Export your products from the old shop as a CSV file.
2. In Bitpify, open **Products** and choose **Import from another shop**.
3. Choose the file and press **Preview**. If the columns are not recognised, you say which is which.
4. Tick that the prices are in your shop's currency. Nothing is converted.
5. Read the list. It says what will be added, changed or skipped, and why.
6. Press **Import**. A large file goes in small steps, so keep the page open.

New products start as **drafts**. Check them, then set them to Active. To publish at once, tick **Publish new products that are active in the file**.

### Photos

After the products, the import page links to **Images waiting to be copied**. Bitpify copies them from your old shop, up to 12 per product. Do this before you close the old shop.

## 2. Customers

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/import-customers-still.webp" />
<img src="/media/import-customers.webp" alt="A customers file is chosen, the preview is read and three customers are imported." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Importing customers. No email is sent. The pictures use example data.</figcaption>
</figure>

1. On the same page, choose your customers file and press **Preview**.
2. Check the rows, then import.

- Passwords can't be moved. Each customer picks a new one with **Forgot password** on the sign-in page.
- The import sends no email, so tell your customers yourself.
- Only a `yes` in the consent column subscribes someone to your newsletter. They are subscribed at once, with no confirmation email, so import it only if they really agreed and you can show it. Someone who already unsubscribed stays unsubscribed.

## 3. Redirects

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/import-redirects-still.webp" />
<img src="/media/import-redirects.webp" alt="A redirects file is chosen, the preview shows old and new addresses and three redirects are added." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Keeping old links working. The pictures use example data.</figcaption>
</figure>

A product import already sends the old `/products/name` addresses to the new `/shop/name` ones. For your other addresses, import a file with the columns `Redirect from` and `Redirect to`.

Collections, pages and blog posts have the same kind of address here. Create them with the same URL name and their old links keep working. See [Pages and content](/store/pages-and-content/).

## If the import stops

Press **Continue**. If you closed the page, upload the same file again: what is already in the shop is skipped.

## Limits

| | Per file |
|---|---|
| Size | 3 MB and 10,000 rows |
| Products | 2,000 |
| Customers | 5,000 |
| Redirects | 1,000, and 1,000 in the whole shop |

Files must be UTF-8. Split larger ones, and keep all rows of one product in the same file.

## What is not moved

- Orders and passwords.
- Gift cards, collections, custom fields and tax settings.
- Products with more than 500 variants or 100 values per option. They are skipped, with the reason.
- Different weights per variant. The first one is used.

## Watch out for

- Redirects work only once your domain points to the new shop.
- An empty cell never clears a field on a product you already have.
- Updating existing products removes variants that are not in the file. The preview says how many.
- To edit the products of this shop in a spreadsheet, use [Products → Import](/sell/products/#import-and-export) instead.
