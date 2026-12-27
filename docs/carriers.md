# Shipping labels and live carrier prices

Two optional features, both off until you set a carrier up under **Settings → Shipping → Carriers**:

- **Labels.** Make a label from a paid order, print it, and the order is marked as shipped with its tracking number.
- **Live prices.** A shipping rate can take its price from the carrier at checkout.

The carrier bills **your own account** with it. The shop only sends the requests: it never handles that money.

| Carrier | Where | Labels | Live prices | Cancel |
|---|---|---|---|---|
| Nova Poshta | inside Ukraine | to a branch, to the door | in a shop that sells in UAH | while Nova Poshta still allows it |
| InPost | inside Poland | parcel locker, courier | in a shop that sells in PLN | only before InPost confirms it, so rarely |

Tracking works as before and needs none of this: see *Parcel tracking* in the README.

## Set a carrier up

1. **Key** (owner only): *Settings → Notifications & integrations → Integration keys*. Keys are stored encrypted and never shown again.
   - **Nova Poshta API key:** in your business account at new.novaposhta.ua, *Settings → Security → Create key*. It is the same key as for tracking.
   - **InPost ShipX token:** in InPost Manager (manager.paczkomaty.pl), *My account → API*. The **organization id** is on the same tab.
2. **Sender and usual parcel** (*Shipping* permission): *Settings → Shipping → Carriers*. The weight you enter there stands in for products that have none. It is not used for the weight limits of a rate, where such a product still counts as 0 g.
   - Nova Poshta: the city (in Ukrainian) and number of the branch you send from, and your phone. Saving looks up the rest in your account and refuses to guess when several places or senders match.
   - InPost: your organization id and address. For live locker prices also enter any locker id: InPost asks for one, and the price depends on the parcel.

## Labels

On a paid order, pick a service under **Shipping labels**, check the details and press **Create label**. The usual permission for orders is enough. You can put only some items in the parcel; the rest gets its own label later. The buyer gets the same email as when you type a tracking number.

- **Pressing twice buys one label.** An order has at most one unfinished label.
- **No clear answer from the carrier:** the label is marked *Check needed* and blocks another one, because it may exist. For Nova Poshta, look in your account for the client order number shown, then enter the waybill number. For InPost, press *Check again*: it searches by reference. If it was never made, press *Close here only*.
- **One sender.** A label always uses the sender under *Carriers*. When an order's stock is in several locations, the label form shows where each item is: make a label for each parcel, or bring the items together first.
- **InPost numbers can take a moment.** The label then waits; press *Check again*.
- **Cancel label** asks the carrier and takes the parcel off the order. **Close here only** does not tell the carrier: use it when you cancelled in the carrier's own account. On an order that was already delivered, returned, exchanged or erased, both close only the label: the order and its parcel stay as they are.
- **Printing** fetches the file from the carrier each time. It is never stored, because it shows the buyer's address. Delete it from your computer when you are done.

## Live prices

In a zone that holds only the carrier's country, set a rate to *Price from …*, with an optional extra percentage and amount.

- **The rate's own price is required.** It is charged when the carrier gives no price within 3 seconds, when the shop's currency is not the carrier's, and for everything that is not a checkout: subscription renewals and orders you make in the admin. Set it to what a delivery usually costs.
- **The buyer pays the price they saw.** An answer is kept for 10 minutes. If the price is different when the order is sent, the order is refused with the new price and the buyer sends it again. A storefront of your own must send the price it showed as `shippingCents` next to `shippingRate`.
- **Currency.** The shop has no exchange rate it could justify for UAH or PLN, so it does not convert: in any other currency only labels are offered.
- Free-shipping discounts still make the rate 0.
- **Check the first prices against your contract.** InPost's documentation does not say whether its prices include VAT, and gives none for some postpaid accounts; the rate's own price is then charged.

## What is sent to the carrier

| When | Nova Poshta | InPost |
|---|---|---|
| A price at checkout | the buyer's city, weight, size, value of the goods | weight, size, value (courier). Your own address, nothing about the buyer |
| A label | name, phone, and the branch or the address; your description of the contents; weight, size, value; a label number | name, phone, email, and the locker or the address; weight, size, value; the order id |

Say this in your privacy policy. The shop keeps the label's number, price, weight and items, no buyer details. Erasing an order does not erase it at the carrier.

## Not covered

- Nova Poshta parcel lockers (поштомат), cash on delivery, pickup by a Nova Poshta courier, and parcels abroad.
- InPost shipments with several parcels, collection orders and other services.
- An order whose buyer details were erased, or that the buyer picks up.
