---
title: Shipping labels and live prices
description: How to make carrier labels from an order and let a carrier set the shipping price at checkout, with your own FedEx, UPS, DHL Express, DHL Parcel Germany, InPost or Nova Poshta account.
---

With your own carrier account you can make shipping labels from a paid order, and let a shipping rate take its price from the carrier at checkout. The carrier bills your account. Both are off until you set a carrier up.

:::caution
This is a beta. It was built from the carriers' documentation and has not been tried on a live account. Start in test mode where there is one, or make one label first.
:::

You don't need any of this to ship. You can type a tracking number for any carrier by hand. See [Orders](/orders/orders/#ship-an-order).

## What each carrier can do

| Carrier | Ships | Live prices | Cancel a label |
|---|---|---|---|
| FedEx | from your address to any country | when FedEx answers in your currency | until FedEx has the parcel |
| UPS | from your address to any country | when your UPS account is in your currency | while UPS allows it |
| DHL Express | from your address to any country | when DHL gives a price in your currency | not possible: tell DHL Express, and close the label here |
| DHL Parcel Germany | from Germany, to any country | no | until DHL's day end |
| InPost | inside Poland | in a shop that sells in PLN | only before InPost confirms it |
| Nova Poshta | inside Ukraine | in a shop that sells in UAH | while Nova Poshta allows it |

## Set a carrier up

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/label-setup-still.webp" />
<img src="/media/label-setup.webp" alt="The usual parcel and the sender's address are typed in, FedEx is turned on in test mode and the page is saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting FedEx up in test mode. The pictures use example data.</figcaption>
</figure>

1. Get the keys from your carrier. FedEx, UPS and DHL have developer sites for this. InPost and Nova Poshta show a key in your business account.
2. The owner pastes them in **Settings → Notifications**, under **Integration keys**. They are stored encrypted and never shown again.
3. Open **Settings → Shipping and delivery** and choose **set up carriers**, under **Carriers you ship with**.
4. Fill in **Usual parcel** and the sender. For FedEx, UPS and both DHL carriers, write the address in Latin letters.
5. Tick your carrier and enter its account number. Keep **Test mode** on at first.
6. Save.

A test label is marked as a test. It never marks an order as shipped and sends no email.

## Set up DHL Parcel Germany

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/dhl-parcel-still.webp" />
<img src="/media/dhl-parcel.webp" alt="DHL Parcel Germany is ticked in test mode and saved. On a paid order its label form opens with the Packstation and the Postnummer filled in." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Test mode, and a label for a Packstation. The pictures use example data.</figcaption>
</figure>

This is for business customers of DHL Paket who send from Germany.

1. At developer.dhl.com, create an app with the API **Parcel DE Shipping (Post & Parcel Germany)**. Copy its API key and secret.
2. The owner pastes both in **Settings → Notifications**, under **Integration keys → DHL Parcel Germany**.
3. In **Settings → Shipping and delivery**, choose **set up carriers**. Fill in the sender with your address in Germany.
4. Under **DHL Parcel Germany**, tick **Use DHL Parcel Germany** and **Test mode**, and save. In test mode DHL's own test account is used.
5. Make a test label from a paid order.
6. For real labels, add the user name and password of your DHL business customer portal to the keys. Enter your **Customer number (EKP)**, turn **Test mode** off and save.

The **Participation** numbers are the last two characters of your billing numbers in DHL's portal. They are usually 01.

To send to a Packstation, write **Packstation 118** as the address and the buyer's post number (Postnummer) in the second address line. If the buyer typed it that way at checkout, it is filled in for you.

## Make a label

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/label-create-still.webp" />
<img src="/media/label-create.webp" alt="On a paid order the FedEx label form is opened, the parcel and the address are checked and Create label is shown." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>The label form of a paid order. The pictures use example data.</figcaption>
</figure>

1. Open a paid order and find **Shipping labels**.
2. Pick the carrier or service.
3. Check the items, the weight, the size and the address.
4. Choose **Create label**, then print it.

A real label marks the parcel as shipped and emails the buyer the tracking number. To send only some of the items, lower the quantities. The rest gets its own label.

If the carrier gave no clear answer, the label shows **Check needed**. Look in your carrier account before you make another one, because the first may exist.

## Use live prices at checkout

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/rate-live-still.webp" />
<img src="/media/rate-live.webp" alt="In a shipping zone a rate is set to take its price from FedEx, its own price is kept and the zone is saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A rate that asks FedEx for the price. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Shipping and delivery** and edit a zone.
2. On a rate, choose **Price from** and the carrier's service.
3. Add an extra percentage or amount if you want to cover packing.
4. Keep a price of your own on the rate. It is charged when the carrier gives none, or answers in another currency.
5. Save the zone.

The buyer always pays the price they saw. Bitpify never converts currencies.

## Parcels that cross a customs border

- Add an **HS code** and the **country of origin** to each product, in its **Customs** card. The card shows once FedEx, UPS or a DHL carrier is set up. Buyers never see it.
- The label form asks for the reason, a description in English and the value of each item.
- Print the customs papers, sign them and hand them over with the parcel.
- The shop does not work out or collect import duties. Tell your buyers who pays them.

## Watch out for

- FedEx and both DHL carriers give the label file only once or for a short time. The shop keeps it encrypted for up to 30 days, so print it soon.
- For DHL Parcel Germany, enter a buyer's email address only if they agreed that DHL gets it.
- To the USA, DHL Parcel Germany needs an HS code of 8 or 10 digits, and you pay the import duties.
- **Close here only** does not tell the carrier. Use it only when you cancelled in the carrier's own account.
- Carriers receive the buyer's name, address and phone for a label. Say so in your privacy policy.
- Compare the first real prices and labels with your carrier account.

The [full reference](https://github.com/Bitpify/Bitpify/blob/main/docs/carriers.md) has every rule for each carrier.
