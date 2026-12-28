---
title: VAT and taxes
description: How to charge VAT by country, use reduced rates, sell to EU businesses without VAT, and read the tax report.
---

Bitpify works out VAT from the rates you enter. It is not tax advice: check your rates and settings with an accountant.

## Set your VAT rates

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/vat-rates-still.webp" />
<img src="/media/vat-rates.webp" alt="Prices include VAT is chosen and saved, then rates for Germany and France are added." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Choosing how VAT works and adding two rates. The pictures use example data.</figcaption>
</figure>

1. Open **Settings → Taxes and duties**.
2. Choose how prices and VAT work, then save:
   - **Don't charge VAT**: no VAT is worked out or shown. Your rates are kept.
   - **Prices include VAT**: your listed prices already contain it. Receipts show the part that is VAT.
   - **Add VAT at checkout**: your listed prices are without VAT, and it is added for the buyer's country.
3. Under **VAT rates**, pick a country, enter the rate and choose **Add rate**. Repeat for each country.

The country the order is shipped to decides the rate. A country without a rate is not taxed. A change applies to new orders only. An order keeps the terms it was placed with, except one placed while VAT was off: it gets the settings of the day you invoice it.

At the [point of sale](/sell/point-of-sale/), the country of the counter decides.

## Reduced and zero rates

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/tax-class-still.webp" />
<img src="/media/tax-class.webp" alt="A tax class called Reduced is added with a rate for Germany, then picked on a product page." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A reduced rate for a book. The pictures use example data.</figcaption>
</figure>

Use a tax class for products with another rate, such as books.

1. Under **Tax classes**, type a name and choose **Add class**. Leave the rate for other countries empty to use their standard rate there.
2. Add the class's rate for each country.
3. Open a product, pick the class under **Tax class** and choose **Save tax class**.

An order with several rates shows each of them on the receipt. Shipping is split over the rates by what the goods at each rate cost.

## Sell to EU businesses without VAT

This is called reverse charge: the buyer's company accounts for the VAT. It is off until you turn it on.

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/business-vat-still.webp" />
<img src="/media/business-vat.webp" alt="Buying for a business is ticked, the shop's own VAT number is entered and saved." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Turning reverse charge on. The pictures use example data.</figcaption>
</figure>

1. Under **Business buyers**, tick **Offer "Buying for a business" at checkout**.
2. Enter **Your own VAT number** with its country letters.
3. Save.

This is what the buyer sees:

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/business-checkout-still.webp" />
<img src="/media/business-checkout.webp" alt="At checkout a buyer in France ticks Buying for a business, enters a company and VAT number, and the VAT comes off the total." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>A business in France buys from a shop in Germany. The VAT numbers are invented. The pictures use example data.</figcaption>
</figure>

An order is sold without VAT only when all of this is true:

- You have entered your own VAT number.
- The order is delivered to another EU country, not picked up.
- The buyer's VAT number is from that country.
- The EU's VIES service confirms the number at that moment.

In every other case VAT is charged as usual, and the buyer is told. That includes the times VIES does not answer. The order still goes ahead.

## Read the tax report

<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/tax-report-still.webp" />
<img src="/media/tax-report.webp" alt="The tax report is opened, the dates are changed and the VAT by country and rate is shown." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>VAT by country and rate for a period. The pictures use example data.</figcaption>
</figure>

1. On **Taxes and duties**, choose **Report**.
2. Pick the dates and choose **Show**. An order counts on the day it was paid.
3. Choose **Export** for a CSV file.

The report needs access to both **Store settings** and **Orders**. The export also needs **Export customer data**.

## Watch out for

- Orders on [payment terms](/sell/business-customers/#let-a-company-pay-later) that were not paid in the period are listed apart, with their VAT. Ask your accountant when that VAT is due.
- Refunds and returns are not taken off in the report. Work out the correction with your accountant.
- Company names and VAT numbers are erased with the buyer's other details. Export each period before then. See [Privacy and data](/admin/privacy-and-data/).
- Northern Ireland VAT numbers (XI) and US-style sales tax by state are not supported.
- No VAT is charged when a gift card is sold. It applies to what the buyer later spends it on.
