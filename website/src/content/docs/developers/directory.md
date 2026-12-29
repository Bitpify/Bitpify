---
title: Get listed in the directory
description: How to have your app or theme listed on bitpify.com and in every shop's admin, what is looked at, and how to keep a directory of your own.
---

The directory is a free list of apps and themes. It is on [bitpify.com](https://bitpify.com/themes) and in the admin of every shop. Shops can add an app or a theme that isn't listed too, with its address or its file.

## Ask to be listed

Open an issue on GitHub. It takes a few minutes.

- [Add an app](https://github.com/Bitpify/Bitpify/issues/new?template=directory-app.yml). Have the address of its manifest ready, and one sentence on why it needs each right.
- [Add a theme](https://github.com/Bitpify/Bitpify/issues/new?template=directory-theme.yml). Have the theme file, a picture of its home page and its license ready.

Issues are public. Don't put a password or a token in one.

## What is looked at in an app

- It does what it says, and asks for no more than that needs.
- It says why it needs each right.
- Its privacy policy names what it keeps, where and for how long.
- It checks signatures, keeps tokens encrypted, and stops when a shop removes it.
- Someone answers at its support address.

## What is looked at in a theme

- It opens without errors on a phone and on a computer, and its text is easy to read.
- Shops may use and change it for free, with its pictures and fonts.
- It copies no other brand's design, name or logo, and holds no real shop's details.
- Custom code is short, readable and loads nothing from elsewhere.

## After you are listed

- **When your app asks for more,** tell us before you publish the new version. Until it was looked at, shops read that it asks for something else than when it was reviewed.
- **When you change a theme,** send the new file. Shops only take the very file that was looked at.
- **When you stop,** ask to be taken out.

An entry is taken out when it breaks one of these points or stops working. Shops that use the app are told once, with the reason. The app isn't switched off for them.

## Keep a directory of your own

A directory is one JSON file at an `https://` address. If you run shops for clients, you can list your own apps and themes, and set `DIRECTORY_URL` in their `wrangler.toml`. The format is in [docs/directory.md](https://github.com/Bitpify/Bitpify/blob/main/docs/directory.md#the-format).
