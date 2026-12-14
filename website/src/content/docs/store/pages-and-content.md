---
title: Pages and content
description: How to publish pages, blog posts and policies, group posts into blogs, and redirect old addresses on your Bitpify storefront.
---

Pages, blog posts and policies are the written content of your storefront. You add them under **Online store** and link them from the theme's menus. Each one has its own address on the shop.

## Add a page

1. Open **Online store**, then **Pages**.
2. Select **Add page**.
3. Type a **Title**, for example "About us" or "FAQ".
4. Write the text. Use the **Write** and **Preview** tabs to check it.
5. Set **URL name**. It becomes `/pages/` followed by the name, and it cannot be changed later.
6. Choose **Visible** or **Hidden**, then save.

Hidden pages do not appear on the shop.

## Add a blog post

1. Open **Blog posts** and select **Create blog post**. Blogs group posts. Each blog has its own page and feed, and you can add blogs under **Blogs**.
2. Type the **Title**, an **Excerpt** if you want one, and pick the **Blog**.
3. Add an **Author** and **Tags**. Shoppers can filter posts by tag.
4. Choose **Visible** or **Hidden**. A future **Publish date** schedules the post, using the store's time zone.

## Policies

Policies are the store's terms, such as refund or privacy text. Each policy with text gets a page at `/policies/`. It also gets a link at the bottom of the checkout and the store. Edit them on the **Policies** page, which you reach from **Settings**.

## Redirects

When you rename or remove a page that other sites link to, add a redirect so those links still work.

1. Open **Online store**, then **Redirects**.
2. Type the **Old URL**, starting with `/`.
3. Type the **New URL**, a path on this shop or an `https://` address.
4. Choose **Permanent (301)** when the page moved for good, or **Temporary (302)**.
5. Select **Add redirect**.

## Watch out for

- A redirect applies only when the old URL is not a page that still exists.
- The shop refuses a redirect that would send visitors back and forth between two addresses.
- Deleting a redirect shows the old address as **Not found** again.
- Pages have no draft, so a change to a page's text or title is live once it is saved.
- The **URL name** cannot be changed later. To move a page, create a new one and add a redirect from the old address.

Pages can also be translated. See [Languages](/store/languages/). For titles and descriptions that search engines read, see [Search engines and speed](/store/search-engines-and-speed/).
