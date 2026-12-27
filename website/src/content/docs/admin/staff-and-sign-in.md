---
title: Staff and sign-in
description: Add staff, choose what they can open and protect every sign-in.
---

Each person has their own sign-in. The owner can do everything. Staff open only the areas the owner gives them. Manage this under **Settings → Users and permissions** (the page is titled **Staff**).

## Add a staff member


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/staff-add-still.webp" />
<img src="/media/staff-add.webp" alt="A staff member is added with a name, email, temporary password and chosen areas." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Adding a staff member. The pictures use example data.</figcaption>
</figure>
1. Enter their **Name**, **Email** and a **Temporary password** of at least 12 characters.
2. Under **What they can open**, choose the areas. New staff start with **Orders** and **Products and stock**.
3. Choose **Add staff member**.
4. Give them the password privately. They must choose their own at first sign-in.

If Cloudflare Access protects your admin, also allow their email in the Access application.

To change their access, choose **Edit access**, then **Save access**.

## Areas you can give

Orders, Customers, Products and stock, Discounts, Pages, blog and policies, Shipping, Newsletter and Store settings can be **View only** or **Can edit**.

Point of sale, Store credit and gift cards, Export customer data, Cost per item, Theme and Analytics are tick boxes. Someone with only **Point of sale** can use [the till](/sell/point-of-sale/#give-a-cashier-access) and nothing else. An export needs both **Export customer data** and the matching area.

These stay with the owner: managing staff, refunds, **Mark as paid**, changing the items of a paid order, erasing and deleting customer data, adding store credit, the payment connection and terms, integration keys, API access, webhooks, the activity log and custom CSS.

## Two-step sign-in


<figure class="walkthrough">
<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="/media/two-step-still.webp" />
<img src="/media/two-step.webp" alt="The authenticator setup page shows a code to scan, then the six digits and the password are asked for." width="1200" height="808" loading="lazy" decoding="async" />
</picture>
<figcaption>Setting up an authenticator app. The code belongs to a throwaway shop. The pictures use example data.</figcaption>
</figure>
With a passkey or an authenticator app, a password alone no longer signs you in.

- **Passkey:** under **Your passkeys**, choose **Add a passkey**. Add two devices if you can.
- **Authenticator app:** choose **Set up an authenticator app**, scan the code and choose **Turn on**. Save the 10 recovery codes. Each works once.

The owner can tick **Every staff member needs a passkey or an authenticator app** to require it. Shops made with the deploy button require it and cannot switch it off.

## Sessions and limits

- A session ends after 2 hours without use, and after 12 hours at most.
- **Where you're signed in** lists your browsers. Use **Sign out** or **Sign out everywhere else**.
- You get an email when your account signs in from a new browser.
- Repeated wrong passwords or codes block sign-in for 15 minutes.
- Sensitive changes ask for your password again.

## If someone is locked out

| Problem | What to do |
|---|---|
| Forgot password | **Forgot your password?** on the sign-in page. The link lasts 1 hour. |
| Staff member cannot get in | Owner chooses **Send reset link**. It lasts 24 hours. |
| Staff member lost their device | Owner chooses **Reset two-step**. |
| Person has left | Owner chooses **Remove**. |

A password reset by email removes passkeys and signs the person out everywhere. The authenticator app and recovery codes stay. Reset links need [email set up](/start/first-steps/).

### The owner lost the authenticator app and recovery codes

No one can fix this inside the admin. Someone with access to your Cloudflare account must remove the factors in the database:

```bash
npx wrangler d1 execute bitpify --remote --command "DELETE FROM cms_admin_totp WHERE owner_id = (SELECT id FROM cms_admins WHERE role = 'owner'); DELETE FROM cms_admin_recovery WHERE owner_id = (SELECT id FROM cms_admins WHERE role = 'owner'); DELETE FROM cms_admin_passkeys WHERE admin_id = (SELECT id FROM cms_admins WHERE role = 'owner')"
```

Then sign in with your password and add new factors at once.

:::caution
Never share an account. The access and activity logs are only useful when each person signs in as themselves.
:::
