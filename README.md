# DJ TV Guide for the web

A TV guide for [Tunarr](https://tunarr.com) channels in any browser: guide grid, live preview, full screen,
favorites, channel numbers and "last channel". Same look as the DJ TV Guide app for Fire TV / Google TV
([download the app](https://github.com/dezzrap/dj-tv-guide/releases/latest)).

## Why it runs next to Tunarr

Tunarr is a plain-`http` server on your home network. Browsers won't let a page from the internet (like GitHub
Pages) read it, so this page is served from your own server by a small proxy that also passes Tunarr through.
It works on your home network, like Tunarr itself.

## Install on ZimaOS (or any Docker host)

1. ZimaOS → App Store → **Custom app** → paste [`deploy/docker-compose.yml`](deploy/docker-compose.yml).
2. Change `TUNARR_URL` to your Tunarr address (e.g. `http://192.168.1.20:8000`), then install.
3. Open `http://<your server>:8095`.

It downloads the newest version of this page from GitHub each time it starts; restart the app to update.

## Using it

| Where | Key / mouse | Does |
|---|---|---|
| Guide | ▲▼◀▶ or mouse | Move around the guide |
| Guide | Enter or click | Play in the preview; again for full screen |
| Guide | Right-click or M | Favorites / hide a channel |
| Full screen | ▲ ▼ | Change channel |
| Full screen | ◀ | Last channel |
| Full screen | ▶ or Enter | What's on now and next |
| Full screen | Esc | Back to the guide |
| Anywhere | Number keys | Go to that channel |
| Anywhere | F | Full screen |

Favorites and settings are kept in each browser.
