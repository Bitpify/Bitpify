# Shipping labels and live carrier prices

Two optional features, both off until you set a carrier up under **Settings → Shipping → Carriers**:

- **Labels.** Make a label from a paid order, print it, and the order is marked as shipped with its tracking number.
- **Live prices.** A shipping rate can take its price from the carrier at checkout.

The carrier bills **your own account** with it. The shop only sends the requests: it never handles that money.

| Carrier | Where | Labels | Live prices | Cancel |
|---|---|---|---|---|
| Nova Poshta | inside Ukraine | to a branch, to the door | in a shop that sells in UAH | while Nova Poshta still allows it |
| InPost | inside Poland | parcel locker, courier | in a shop that sells in PLN | only before InPost confirms it, so rarely |
| FedEx | from your address to any country | to the door | when FedEx answers in the shop's currency (Bitpify asks for it) | until FedEx has the parcel |
| UPS | from your address to any country | to the door | when your UPS account is in the shop's currency | while UPS still allows it |
| DHL Express | from your address to any country | to the door | when DHL gives a price in the shop's currency | not possible: tell DHL Express customer service, and close the label here |

| DHL Parcel Germany | from an address in Germany, inside Germany and abroad | address, Packstation, post office | never: DHL's interface for it has no prices | until DHL's day end |

The last four are called *worldwide carriers* below. DHL Parcel Germany has a [section of its own](#dhl-parcel-germany). Their code follows the carriers' published API files and has not been run with a real account: start in test mode, then compare the first real label and price with your account.

Tracking a number you typed by hand works without the set-up below. FedEx, UPS and DHL Express need only their keys for it. DHL Express parcels are looked up with the *DHL API key* when there is no MyDHL API user name and password.

## Set a carrier up

1. **Key** (owner only): *Settings → Notifications & integrations → Integration keys*. Keys are stored encrypted and never shown again.
   - **Nova Poshta API key:** in your business account at new.novaposhta.ua, *Settings → Security → Create key*. It is the same key as for tracking.
   - **InPost ShipX token:** in InPost Manager (manager.paczkomaty.pl), *My account → API*. The **organization id** is on the same tab.
   - **FedEx:** a project at developer.fedex.com with the Rates, Ship and Track APIs. Copy its API key and secret key. The test key and the production key are different.
   - **UPS:** an app at developer.ups.com for your account, with Authorization, Rating, Shipping and Tracking. Copy its client id and client secret.
   - **DHL Express:** an app for *DHL Express - MyDHL API* at developer.dhl.com. DHL gives you a user name and password, and approves the live ones first.
   - **DHL Parcel Germany:** an app for *Parcel DE Shipping (Post & Parcel Germany)* at developer.dhl.com: its API key and secret. For live labels also a user name and password of the Post & DHL business customer portal; best make a user for the shop alone.
2. **Sender and usual parcel** (*Shipping* permission): *Settings → Shipping → Carriers*. The weight you enter there stands in for products that have none. It is not used for the weight limits of a rate, where such a product still counts as 0 g.
   - Nova Poshta: the city (in Ukrainian) and number of the branch you send from, and your phone. Saving looks up the rest in your account and refuses to guess when several places or senders match.
   - InPost: your organization id and address. For live locker prices also enter any locker id: InPost asks for one, and the price depends on the parcel.
   - Worldwide carriers: one sender address for all of them, in Latin letters, and your account number with each.
3. **Test mode** (worldwide carriers): a switch on each. The carrier's test environment is used, with its own keys for FedEx. A test label is marked *Test, not a real label*, never marks the order as shipped, sends no email, and is not a price either: checkout charges the rate's own price. A label stays a test label after you switch to live. UPS's test environment gives the label as a GIF.

## Labels

On a paid order, pick a service under **Shipping labels**, check the details and press **Create label**. The usual permission for orders is enough. You can put only some items in the parcel; the rest gets its own label later. The buyer gets the same email as when you type a tracking number.

- **Pressing twice buys one label.** An order has at most one unfinished label.
- **No clear answer from the carrier:** the label is marked *Check needed* and blocks another one, because it may exist. For Nova Poshta, look in your account for the client order number shown, then enter the waybill number. For DHL Parcel Germany, look in the business customer portal for the reference shown, then enter the shipment number. For InPost, press *Check again*: it searches by reference. If it was never made, press *Close here only*.
- **One sender.** A label always uses the sender under *Carriers*. When an order's stock is in several locations, the label form shows where each item is: make a label for each parcel, or bring the items together first.
- **InPost numbers can take a moment.** The label then waits; press *Check again*.
- **Cancel label** asks the carrier and takes the parcel off the order. **Close here only** does not tell the carrier: use it when you cancelled in the carrier's own account. On an order that was already delivered, returned, exchanged or erased, both close only the label: the order and its parcel stay as they are.
- **Printing.** Nova Poshta, InPost and UPS give the PDF each time you ask. FedEx and DHL Express give it once, in the answer that makes the label, and DHL Parcel Germany only until its day end, so the shop keeps that file, encrypted like the buyer's other details. The same goes for customs invoices, and for the GIF that UPS gives with a new label. They are deleted after 30 days, when you cancel or close the label, and when the order's details are erased. Delete the copy on your computer when you are done.
- **A FedEx or DHL Express answer that got lost** takes the file with it. *Check again* can find the label, but it can't be printed: cancel it (FedEx) or close it and tell DHL, then make a new one. DHL may not show a new shipment before it is handed over, so look in MyDHL+ too.
- **Address.** A worldwide label goes to the country of the order. Up to three lines of 35 characters (DHL Express: 45; DHL Parcel Germany: two of 50); a longer one is refused, never cut. For the US, Canada and Puerto Rico enter the state or province code, which checkout does not ask for. FedEx takes only Latin letters: accents are taken off, and other scripts are refused.

## DHL Parcel Germany

For business customers of DHL Paket who send from Germany. The sender's address under *Carriers* has to be in Germany.

- **Your account:** enter the customer number (EKP, 10 digits). The billing number of a product is that number, two digits for the product and your participation (Teilnahme), usually `01`. If the portal shows other last characters for a product, enter them.
- **Test mode** uses DHL's public test account. It needs only the API key and secret.
- **DHL Paket** goes inside Germany and, as DHL Paket International, abroad. **Premium** is the faster way abroad where DHL has it. **DHL Kleinpaket** goes inside Germany, up to 1 kg and 35 × 25 × 8 cm. **Warenpost International** goes abroad, up to 1 kg. Each has to be in your contract.
- **Packstation:** write `Packstation 118` as the address and the recipient's post number (Postnummer) in the second line, with the postal code and city of the Packstation. **Post office:** `Postfiliale 518`, with the post number or an email address. What a buyer typed that way is recognised. To offer it at checkout, add a rate with the delivery *Locker / parcel shop* and name it, for example, "DHL Packstation (number, postal code, city, Postnummer)".
- **Email and phone:** DHL wants the buyer's consent before it gets their email address, so the field starts empty. A phone number is sent only abroad.
- **What DHL remarks** about an address it made a label for, for example that it could not be encoded, is shown once, after the label is made. DHL may charge extra for such a parcel.
- **Customs:** DHL returns the declaration (CN23). DHL makes no commercial invoice, so the shop makes one as a PDF from what is on the label form. Print both. The shipping price the buyer paid is on them.
- **To the USA** DHL wants the invoice beforehand, which the shop sends by itself, an HS code of 8 or 10 digits, and import duties paid by you (DDP). DDP has to be in your contract.
- **Tracking** uses the DHL key for *Shipment Tracking – Unified*.
- **Not covered:** cash on delivery, return labels, age checks, bulky goods, extra insurance, GoGreen Plus, and the paperless customs service.

Code: `src/lib/parcels/dhlpaket.ts`, `src/lib/parcels/invoicePdf.ts`, migration `0097`. Tests: `test/dhl-parcel.test.ts`.

## Customs

A parcel that crosses a customs border needs papers. Between two EU countries it doesn't, except to and from places like the Canary Islands. The label form then asks for the reason (sale, gift, sample), a description in English, and the value of one item: filled in with what the buyer paid, after discounts and without VAT the price contained.

- **HS code and country of origin** are on the product page, in the *Customs* card, once a worldwide carrier is set up. They are never shown in the shop. If one is missing, no label is made and the message names the product. Bitpify doesn't check that a code is right: you are responsible for it.
- **A bundle** goes on the papers as one item, with the bundle's own code.
- **Import duties and taxes:** the buyer pays on delivery (DAP), or you do (DDP). With FedEx they are always billed to you, because FedEx bills a recipient only by their own FedEx account number. The shop does not work out or collect duties, so tell your buyers.
- **Commercial invoice:** the carrier returns one as a PDF (for DHL Parcel Germany the shop makes it). Print it, sign it and hand it over with the parcel. The carriers' paperless services are not used. Tax numbers such as IOSS or EORI are not sent; add them by hand or make that label in the carrier's account.

## Live prices

In a zone that holds only the carrier's country (worldwide carriers: any zone), set a rate to *Price from …*, with an optional extra percentage and amount. A worldwide carrier is asked once the buyer has entered a city and postal code. Pick a service that the carrier offers to every country in the zone.

- **The rate's own price is required.** It is charged when the carrier gives no price within 3 seconds, when the shop's currency is not the carrier's, and for everything that is not a checkout: subscription renewals and orders you make in the admin. Set it to what a delivery usually costs.
- **The buyer pays the price they saw.** An answer is kept for 10 minutes. If the price is different when the order is sent, the order is refused with the new price and the buyer sends it again. A storefront of your own must send the price it showed as `shippingCents` next to `shippingRate`.
- **Currency.** The shop has no exchange rate it could justify, so it never converts. A price in another currency than the shop's is not used, and the rate's own price is charged. FedEx is asked for the shop's currency. UPS answers in your account's currency. DHL Express gives several, and the one in the shop's currency is used if it is there.
- **Places without a postal code** get the rate's own price.
- Free-shipping discounts still make the rate 0.
- **Check the first prices against your contract.** See whether they hold VAT and all surcharges: InPost's documentation does not say so for VAT. InPost gives no price for some postpaid accounts; the rate's own price is then charged.

## What is sent to the carrier

| When | Nova Poshta | InPost | FedEx, UPS, DHL Express |
|---|---|---|---|
| A price at checkout | the buyer's city, weight, size, value of the goods | weight, size, value (courier). Your own address, nothing about the buyer | the buyer's country, city and postal code; your address; weight, size, value. No name, street, phone or email |
| A label | name, phone, and the branch or the address; your description of the contents; weight, size, value; a label number | name, phone, email, and the locker or the address; weight, size, value; the order id | name, phone, email if given, and the address; weight, size, the order id; abroad also each item with its value, HS code and origin. DHL Parcel Germany: the email only if you typed it, the phone only abroad |

Say this in your privacy policy. The shop keeps the label's number, price, weight and items. The only buyer details it keeps are in the encrypted files described under *Printing*. The access tokens of FedEx, UPS and DHL Parcel Germany stay in memory and are never written to the database. Erasing an order does not erase it at the carrier.

## Not covered

- Nova Poshta parcel lockers (поштомат), cash on delivery, pickup by a Nova Poshta courier, and parcels abroad.
- InPost shipments with several parcels, collection orders and other services.
- Worldwide carriers: several parcels in one shipment, insurance, courier pickup, returns, access points, dangerous goods, and paperless customs.
- HS codes and origins in the product CSV.
- An order whose buyer details were erased, or that the buyer picks up.
