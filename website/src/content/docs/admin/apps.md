---
title: Apps
description: Let programs by other developers work with your shop, see what they can do, and pause or remove them.
---

An app is a program by another developer that works with your shop. It can print labels, keep your books or watch your stock. It runs on its developer's own server, and none of its code runs in your shop. You decide what it may read and change.

Only an owner can add, change or remove apps.

## Add an app

1. Open **Settings → Apps**.
2. Paste the address the developer gave you, and select **See what it asks for**. Nothing is connected yet.
3. Read who made the app, where it runs, and what it gets. Look twice at the rights that stand first: they can change prices or orders, or show who your buyers are.
4. Enter your password, and the code of your authenticator app if you use one. Select **Let it in**.

An app gets all it asks for, or nothing. Every owner is told when an app is added, by email when email is set up.

## Find an app

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/app-add-still.webp" />
<img src="/media/app-add.webp" alt="An app is picked in the directory, its rights are read, and it is let in with the password." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>From the directory to a connected app. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Apps**, and select **Browse the directory**. It is free.
2. Read what each app does and who made it. **Look twice** names the rights that can change orders or show who your buyers are.
3. Select **See what it asks for**. Nothing is connected until you enter your password.

Before you let an app in, the page says whether it was reviewed and whether it still asks for the same. You can add an app that isn't in the directory with its address.

If an app you use is taken out of the directory, you get an alert and see the reason on its page. It keeps working until you pause or remove it.

## Use an app

Select **Open** next to the app. Some apps also add a button to each order or product, under **Apps**. It opens the app in a new tab.

## When an app adds to your checkout

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/app-checkout-words-still.webp" />
<img src="/media/app-checkout-words.webp" alt="An app wants to add a tick box to checkout. The owner reads it and says yes." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>What an app wants to show waits for your yes. The pictures use example data.</figcaption>
</figure>

An app with that right can suggest a text, a question, a tick box or a rule for your checkout. Nothing shows until you say yes: go to **Settings → Checkout questions and rules**, read it, and choose **Use it at checkout** or **No**. See [Checkout questions and rules](/admin/checkout-questions/).

## Pause or remove an app

Open the app under **Settings → Apps**.

- **Pause** stops it for now. It can read and change nothing, and hears of no events, until you select **Let it go on**.
- **Remove** ends its access at once. What it has read by then stays with its developer, so ask them to delete it if you want that.

## Approve a new version

Select **Look for a new version**. If it asks for something new, you see what that is and approve it with your password. Until then the version you have goes on. An app can't give itself more rights.

## See what an app did

The app's page shows its last 50 requests and the last 20 events it was told about. Changes it made are also in the **Activity log**. Each buyer it looked up is in the **Data access log** under **Settings → Privacy & data**.

## What an app can never do

It can't reach settings, staff, keys, customer accounts, store credit or gift cards. It can't refund, or mark an order as paid.

## Watch out for

- Only apps in the directory were looked at, and an app can change what it does on its own server later. Add ones from developers you trust.
- If an app reads your buyers' details, name its developer in your privacy policy.
- **API access** is for your own programs. Turning it off does not stop apps.
- An app stops when the owner who let it in is removed or no longer an owner. Another owner selects **Connect again**.
- An app says **Not connected** when its server did not answer. Select **Connect again**, or ask its developer.

To build an app, see [Build an app](/developers/apps/).
