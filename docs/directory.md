# The directory of apps and themes

A free list of apps and themes for Bitpify, at [bitpify.com/apps](https://bitpify.com/apps) and [bitpify.com/themes](https://bitpify.com/themes), and inside every shop's admin. Each entry was looked at before it was listed. You never need it: an app is added with its address and a theme from a file or a link, listed or not.

Code: `src/core/directory.ts` (pure), `src/lib/directory.ts`, `src/lib/fetchCapped.ts`, `src/routes/admin/apps.tsx`, `src/routes/admin/themeLibrary.tsx`, migration `0104`. Tests: `test/directory.test.ts` and *Directory of apps and themes* in `test/run.mjs`.

## In your shop

- **Apps:** *Settings → Apps → Browse the directory* (owner). *See what it asks for* opens the same page as when you paste an address, and nothing is connected before your password.
- **Themes:** *Online store → Themes → Browse the directory*. *Add to your themes* puts it in your library. Your draft and your live store stay as they are, and custom code stays out unless the owner takes it along. See [theme files](theme-files.md).
- **Themes by link:** *Online store → Themes → Add a theme → From a link*. Your shop downloads the file once.

### What "reviewed" tells you

Before you let an app in, its page says where it stands:

| It says | Meaning |
|---|---|
| Reviewed, with a date | It is listed at this address, and asks for nothing else than it did when it was looked at |
| It asks for something else than when it was reviewed | You see what changed. Wait, or ask its developer |
| This is not the app of that name in the directory | One with the same id is listed at another address. Look twice |
| This app was taken out of the directory | And why |
| The directory can't be reached | So nothing can be said. Come back in a few minutes |
| Nobody at Bitpify has checked this app | It is not listed. Most apps made for one shop are not |

A review looks at an app on one day. It runs on its developer's server and can change what it does there at any time, so it is no promise about tomorrow. What it can't do is give itself more rights: that always takes your yes.

A theme is a file, so it can't change. Your shop takes it only when it is byte for byte the one that was looked at.

### When an app is taken out

Your shop looks once a day, only when it has apps. If one you use was taken out, you get an alert once, and its page shows why. **Nothing is paused or removed for you.** Whoever keeps the directory has no say over your shop.

### What it learns about you

Your shop's server asks for the list when someone opens it in the admin, and once a day when you have apps. The request holds no cookie and nothing about your shop or about you. **Cloudflare adds the domain of your shop to it** (the header `CF-Worker`), as to every request a Worker sends, so whoever keeps the directory can see which shops ask. bitpify.com serves the list as a plain file and keeps no record of who asked. Pictures come through your shop too, so your browser asks the directory for nothing. The list is kept for ten minutes.

Turn it off with the variable `DIRECTORY_URL = "off"`, or give the address of another directory.

## Getting your app or theme listed

Open an issue: [app](https://github.com/Bitpify/Bitpify/issues/new?template=directory-app.yml) or [theme](https://github.com/Bitpify/Bitpify/issues/new?template=directory-theme.yml). It is free. You need nothing but the address of the app's [manifest](apps.md), or the [theme file](theme-files.md) and a picture.

### What is looked at

**Apps**

- It does what it says, tried with a test shop.
- It asks for no more than that needs, and says why for each right.
- Its privacy policy names what it keeps, where and for how long. Removing it from a shop ends that.
- It checks signatures, keeps tokens encrypted, and stops asking when a shop removed it.
- Someone answers at its support address.
- Texts it puts at [checkout](checkout-blocks.md) ask for no payment, password or key.

**Themes**

- It opens without errors, on a phone and on a computer, and its text can be read (contrast).
- Shops may use and change it for free, its pictures and fonts too.
- It copies no other brand's design, name or logo.
- It holds no real shop's name, address or contact.
- Custom code is short, readable, and loads nothing from elsewhere. Without any, there is less to look at.

An app that asks for more is looked at again. An entry goes when it breaks one of these, when it stops working, or when its maker asks.

## The format

One JSON file. You can keep a directory of your own, for a group of shops or for your clients: put the file on an `https://` address and set `DIRECTORY_URL` in their shops.

```json
{
  "format": "bitpify-directory",
  "version": 1,
  "name": "Bitpify",
  "site": "https://bitpify.com/apps",
  "apps": [{ "url": "https://app.example.com/bitpify-app.json", "reviewed": "2027-01-10", "manifest": { "format": "bitpify-app", "…": "as it was when it was looked at" } }],
  "themes": [{
    "id": "calm", "name": "Calm", "about": "A quiet theme for a small shop.", "author": "Example", "website": "https://example.com", "license": "CC BY 4.0",
    "url": "https://bitpify.com/directory/files/calm.bitpify-theme.json", "sha256": "…", "bytes": 48213, "picture": "https://bitpify.com/directory/files/calm.webp", "code": false, "reviewed": "2027-01-10"
  }],
  "withdrawn": [{ "id": "order-counter", "host": "app.example.com", "reason": "It kept more than it said.", "at": "2027-02-01" }]
}
```

- Theme files, pictures and `site` are on the same host as the file itself. Others are left out.
- `sha256` is of the theme file. With another hash the shop adds nothing.
- `id` of an app is the one in its manifest; one of each. `host` in `withdrawn` keeps an app of the same name elsewhere apart.
- `code`: the theme has custom code. Dates are days.
- Up to 500 of each and 3 MB. An entry that does not fit is left out; an app that needs a newer Bitpify is counted.
