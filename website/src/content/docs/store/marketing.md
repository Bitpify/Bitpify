---
title: Marketing and email
description: How to send email campaigns, run automatic emails, manage newsletter subscribers and target segments with Bitpify Email, and read your analytics.
---

Email to your customers is sent from **Marketing** in the admin. The page is titled **Bitpify Email**. It has three tabs: **Campaigns**, **Automations** and **Subscribers**. Campaigns are sent through your own Resend account.

## Send a campaign

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/campaign-still.webp" />
<img src="/media/campaign.webp" alt="A campaign is made from a template, its subject is typed in and the sending options are shown." width="1280" height="848" loading="lazy" decoding="async" />
</picture>
<figcaption>Preparing a campaign. The pictures use example data.</figcaption>
</figure>

1. Open **Marketing** and select **Create campaign**.
2. Pick a starting point from the templates. You can change every block afterwards.
3. Add your text and products, and choose the audience. **All confirmed subscribers** is the default. Or pick a segment you saved under **Customers**.
4. Send it now or schedule it. The campaign shows its status and how many people it reached.

Only confirmed subscribers receive campaigns. People [imported from another shop](/start/move-from-another-shop/#2-customers) with their consent count as confirmed.

## Run automatic emails

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/automation-still.webp" />
<img src="/media/automation.webp" alt="The abandoned checkout email is opened, checked and turned on." width="1280" height="848" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning an automatic email on. The pictures use example data.</figcaption>
</figure>

The **Automations** tab holds three emails. Each one shows **Off** until you turn it on.

- **Welcome new subscribers** is sent once, right after someone confirms their subscription.
- **Win back past customers** is sent once to a subscribed customer whose last order was a while ago. You set how many days.
- **Abandoned checkout** is sent once, a set number of hours (1 to 72, 10 by default) after a shopper leaves checkout without sending the order. It carries their cart and a link back. You choose whether it goes to everyone who left an email or only to subscribers.

Turning an automation on asks you to confirm. From then on it applies to new people only.

### Follow up one abandoned checkout by hand

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/abandoned-still.webp" />
<img src="/media/abandoned.webp" alt="The list of abandoned checkouts is opened, then one checkout with its cart and the button that sends a recovery email." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Writing to one shopper. The pictures use example data.</figcaption>
</figure>

1. Open **Orders**, then **Abandoned checkouts**. A checkout shows here an hour after the shopper left it.
2. Open one to see the cart.
3. Choose **Send a cart recovery email**. It holds a link that puts the items back in their cart.

## Subscribers

The **Subscribers** tab lists people by status: **subscribed**, **pending** or **unsubscribed**. To add someone, type their email. They receive an opt-in email and are subscribed once they confirm.

Sign-ups made on the password page are tagged `password-page`, so you can find them.

## Segments

**Segments** are saved groups of customers, such as repeat buyers. You make them under **Customers**. See [Customers](/orders/customers/).

## See how the shop is doing

**Analytics** shows visitors, page views, order requests, sales, the average order value and the funnel from visit to payment, for a range you pick. Visits are counted without cookies and without storing IP addresses, and a visitor counts once per day.

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/analytics-still.webp" />
<img src="/media/analytics.webp" alt="The analytics page is switched between date ranges and scrolled through its charts, funnel and product table." width="1120" height="700" loading="lazy" decoding="async" />
</picture>
<figcaption>Reading the analytics page. The pictures use example data.</figcaption>
</figure>

For sales by product, country or channel, see [Reports](/store/reports/).

## Watch out for

- A draft campaign that uses a segment blocks the segment's deletion.
- If a segment is deleted, the campaigns that used it go to **All confirmed subscribers**.
- Send email only to people who asked to hear from you. Check that before you import or add anyone.

For search and link previews, see [Search engines and speed](/store/search-engines-and-speed/).
