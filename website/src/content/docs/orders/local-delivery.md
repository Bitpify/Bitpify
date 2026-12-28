---
title: Local delivery
description: How to deliver orders yourself with Bitpify - set your postal codes and delivery times, let buyers pick a time, and print the route of the day.
---

Bring orders to buyers near you yourself. Only buyers at the postal codes you choose can pick it, with a delivery time if you like.

## Set it up

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/local-setup-still.webp" />
<img src="/media/local-setup.webp" alt="A zone for Germany is added with a rate set to Local delivery, two postal code entries and two delivery times, and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A local delivery rate for part of Berlin. The pictures use example data.</figcaption>
</figure>

1. Go to **Settings → Shipping** and open the zone of your country, or add one.
2. Under **Rates**, enter a name and a price, for example "We bring it" and 5.00.
3. Change **Ship to an address** to **Local delivery**. More fields appear.
4. Enter the **Postal codes you deliver to**, one per line:
   - `10115` is one postal code.
   - `101*` is every postal code that begins with 101.
   - `10115 to 10119` is a range.
5. Enter your **Delivery times**, one per line, or leave them empty if you agree the time with the buyer yourself:
   - `Mon-Fri 17:00-20:00`
   - `Sat 10:00-14:00 max 5` closes this time after 5 orders on the same day.
   - `daily 9-12` is every day.
6. **Hours of notice** is how early a buyer has to order. **Days ahead** is how far ahead they can choose.
7. Under **Days without delivery**, enter the dates you are closed, like `2027-12-24`.
8. Save the zone.

## What your buyers see

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/local-checkout-still.webp" />
<img src="/media/local-checkout.webp" alt="At checkout a postal code is typed in, the local delivery rate appears and a delivery time is picked." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>The same rate at checkout. The pictures use example data.</figcaption>
</figure>

At checkout, the rate appears once the buyer has entered a postal code that you deliver to. If you offer times, they pick one from a list. A time that is full isn't on it.

The delivery time is on the order page and in the emails.

Local delivery isn't offered for subscriptions.

## Deliver the orders

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/local-route-still.webp" />
<img src="/media/local-route.webp" alt="Local deliveries lists the orders by day, the route is shown for printing, and an order goes out for delivery and is marked as delivered." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>From the list to the delivered order. The pictures use example data.</figcaption>
</figure>

1. Go to **Orders** and choose **Local deliveries**. You see what is not delivered yet, by day.
2. Choose **Print route** for a page with the addresses, notes and items of that day, or **Packing slips** for one slip per order.
3. When you leave, open the order and choose **Out for delivery**. Leave **Email the buyer that it is on its way** ticked to tell them.
4. When it has arrived, choose **Mark as delivered**.

## Change a delivery time

Open the order, choose **Change the time**, enter the new day and time and choose **Save time**. The buyer gets an email unless you untick it. You can choose any time, also one that is full. Once the order is out for delivery, the time can't change.
