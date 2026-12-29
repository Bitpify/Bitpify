# Local delivery

Orders you bring yourself: buyers at the postal codes you deliver to can pick it at checkout, with a delivery time if you offer times. Off until you add such a rate.

Code: `src/core/localDelivery.ts`, `src/lib/localDelivery.ts`, `src/routes/admin/deliveries.tsx`, migration `0094`. Tests: `test/local-delivery.test.ts` and *Local delivery* in `test/run.mjs`.

## Set it up

*Settings → Shipping → a zone → Rates*: give the rate a name and a price, and choose **Local delivery**. The limits by order value and weight work as for any rate.

| Field | What to enter |
|---|---|
| **Postal codes you deliver to** | One per line or separated by commas: `10115` for one, `101*` for all that begin with 101, `10115 to 10119` for a range. Spaces, dashes and small letters make no difference. |
| **Delivery times** | One per line, in your shop's time zone: `Mon-Fri 17:00-20:00`, `Sat 10:00-14:00 max 5`, `daily 9-12`. `max 5` closes a time after 5 orders on that day. Empty: buyers pick no time. |
| **Hours of notice** | How long before the delivery begins a buyer can still pick it. 24 unless you change it, 0 for none. |
| **Days ahead** | How far ahead buyers can pick a time, up to 60 days. 14 unless you change it. |
| **Days without delivery** | Dates such as `2027-12-24`. |

## What the buyer sees

- The rate shows once the postal code is entered and is one of yours. When it is the zone's only rate, the checkout asks for the postal code first, or says that you don't deliver there.
- With delivery times, the buyer picks one of the free ones. A time with no place left isn't offered. When two buyers want the last place, the second is asked to pick another time.
- The order page and the emails name the time. It is never picked for a buyer who chose nothing, and it isn't offered for subscriptions.
- An order holds its place from the moment it is placed. A cancelled or expired order gives it back.

## Deliver

1. *Orders → Local deliveries* lists what is not delivered yet, by day and time. **Print route** gives one page for the day with the names, addresses, notes and items; **Packing slips** prints one slip per order.
2. On the order, choose **Out for delivery**. The buyer can get an email. The order counts as shipped.
3. When it is there, choose **Mark as delivered**.

**Change the time** on the order moves it to any day and time, also one that is full, and can email the buyer. Once the order is out for delivery, its time stays. You can also ship such an order with a carrier instead.

A change of the postal codes or times counts for new orders. Orders that were placed keep theirs, also when you delete the rate.

## For programs

- Send `country` and `postalCode` to `POST /api/cms/discounts/preview`. `shipping.asksPostal` is `true` when the rates depend on the postal code. A local rate has `local`, the free times: `[{"on": "2027-01-07", "from": "17:00", "to": "20:00"}]`, or an empty list when no time is asked.
- Send the one picked as `delivery` with the order, next to `shippingRate`. Without it the order is refused with `400`, field `delivery`. When it was taken meanwhile: `409 delivery_changed`, with the free `times`.
- In the [Admin API](api.md#orders-read-only), such an order has `local_delivery`.
