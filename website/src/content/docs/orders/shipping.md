---
title: Shipping
description: How to set up shipping zones, rates, pickup and lockers in the Bitpify admin, and how the buyer's rate reaches the invoice.
---

Shipping is set up in **Settings**, under **Shipping and delivery**. You group countries into zones, and each zone has its own rates. At checkout the buyer picks one rate. That rate fills in the shipping cost on the invoice, and you can still change it for each order.

## Set up a zone

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/shipping-zone-still.webp" />
<img src="/media/shipping-zone.webp" alt="A zone is named, two countries are ticked, two rates are entered and the zone is saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A zone with a paid rate and a free one. The pictures use example data.</figcaption>
</figure>

1. Open **Settings**, then **Shipping and delivery**.
2. Select **Add zone**.
3. Give the zone a name. Only you see it.
4. Choose **Specific countries** and tick the countries, or choose **Rest of the world** for every country that no other zone covers.
5. Choose the phone rule for the zone. It can ask for less than your store setting, never more.
6. Add at least one rate, then select **Save zone**.

A country can be in one zone only. Countries that are already in another zone are greyed out in the list.

## Set the rates

Each zone holds up to 10 rates. For each rate you set:

- **Name**, up to 80 characters, for example "Standard".
- **Price** in the store currency. Enter 0 for free.
- **From order value** and **Up to** to limit the rate to an order value after discounts, for example "free over 300".
- **From weight (g)** and **Up to** to limit it to a weight range in whole grams. Products without a weight count as 0 g.

## Choose a delivery type

- **Ship to an address** asks the buyer for a street address.
- **Pickup** asks for no address. Before payment the buyer sees only the area. After payment they see the pickup address, your instructions and a pickup code on their order page and in the payment email.
- **Locker or parcel shop** asks the buyer for a locker or parcel shop id instead of a street address.
- **Local delivery** is for orders you bring yourself, to the postal codes you choose. See [Local delivery](/orders/local-delivery/).

A pickup needs an area of up to 80 characters, an address of up to 300 characters, and optional instructions of up to 500 characters. The area cannot be the same as the address.

Pickup and locker rates appear only when the buyer picks them, and they are not offered for subscriptions.

## Choose your carriers

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/carriers-choose-still.webp" />
<img src="/media/carriers-choose.webp" alt="Carriers are searched and ticked, and they come first in the list on an order." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Picking the carriers you use. The pictures use example data.</figcaption>
</figure>

Under **Settings → Shipping and delivery**, select **Choose carriers**. They come first when you mark an order shipped. Every other carrier in the built-in list can still be picked there, below yours.

- Search the built-in list by carrier name or country, and tick the ones you use.
- Set the **Order** numbers to change the order they appear in.
- For a carrier that is not listed, use **Another carrier**: give its name and an `https` tracking address with `{n}` where the tracking number goes.

Until you save a choice, the shop offers the default list from `store.config.ts`. An order keeps the name and link of its carrier even if you stop offering it. A few carriers have no link that takes the tracking number; buyers then see the number and, where there is one, a link to the carrier's tracking page.

## Watch out for

- Only countries in a zone can check out. A zone with no rates blocks its buyers.
- If you delete a zone, its countries cannot check out until they are in another zone.
- Check a carrier's tracking link with a real number once. Carriers change their sites.
- The buyer's rate fills in the invoice, but you can change it for each order before you send the invoice.
- Tracking numbers are entered by hand when you ship. Live tracking works only for carriers that support it.

To let a carrier set the price, or to print labels, see [Labels and live prices](/orders/labels-and-live-prices/). Orders that use these rates are described in [Orders](/orders/orders/). Settings for the whole store are in [Settings](/admin/settings/).
