# Ember & Rye: a finished Tailor demo

**One jazz supper club, invented from the street address to the band, and built whole on Tailor.** Built by John
Hiemstra Creative between November 29 and December 2, from John's first ask to a site that sells tickets and shirts,
with every decision written down along the way.

> Ember & Rye is a fictional supper club, built as a Tailor demo. Checkout runs in test mode; no card is ever charged.

**Everything here is synthetic, built from our own test cases, and that includes the images.** The site grew out of
Tailor's client test fixtures and the showcase seed the team uses to fill a site end to end. Every business, person,
band, night, review, order and email-list sign-up is invented, and checkout runs only against the Authorize.net
sandbox. No picture shows Ember & Rye, because there is no Ember & Rye: each one is an illustration generated for the
demo, a shirt drawing made for it, or a stock photograph from Wikimedia Commons standing in for a room that doesn't
exist. **Start with the walkthrough below.** This repo is the depth behind it: the copy, the pictures, the credits and
the decisions.

| ▶ Watch | ● Use | ☰ Read |
|---|---|---|
| **[The walkthrough, 1:18](https://www.youtube.com/watch?v=u3kpFPpndlM)** | **[ember-rye.apps.johnhiemstra.com](https://ember-rye.apps.johnhiemstra.com)** | [**What's invented, and what's real**](#2-whats-invented-and-whats-real) |
| One visit, from the story to a seat | Buy a seat with the sandbox test card | The fiction, the pictures and the one real video |

[![The Our Story page of Ember & Rye, from the walkthrough](content/video/walkthrough-still.jpg)](https://www.youtube.com/watch?v=u3kpFPpndlM)

---

## Contents

1. [Start here: the happy path](#1-start-here-the-happy-path)
2. [What's invented, and what's real](#2-whats-invented-and-whats-real)
3. [The map of this repo](#3-the-map-of-this-repo)
4. [How we built it](#4-how-we-built-it)
5. [What the reviews caught](#5-what-the-reviews-caught)
6. [What the build added to Tailor](#6-what-the-build-added-to-tailor)
7. [The walkthrough, and Henry](#7-the-walkthrough-and-henry)
8. [Credits](#8-credits)
9. [License](#9-license)

---

## 1. Start here: the happy path

The path has seven stops on [the live site](https://ember-rye.apps.johnhiemstra.com), and each works on a phone or
a laptop.

```mermaid
flowchart LR
    H["Home<br/>the room, the kitchen,<br/>the next night"]
    N["December night<br/>Winter Solstice Session"]
    T["Ticket<br/>sandbox test card"]
    B["Blog<br/>filtered to hard bop"]
    S["Shirt<br/>black, long sleeve, L"]
    HB["The House Band<br/>six invented players"]
    F["Footer<br/>the fictional notice"]
    H --> N --> T --> B --> S --> HB --> F
```

| | Stop | What you see |
|---|---|---|
| **1** | **Home** | The dining room over Grand Traverse Bay, the wood fire, the music, and a card for the next night on the calendar |
| **2** | **December night** | Five nights through New Year's Eve, each an event with a date, a time and a price per seat: $35, dinner ordered at the table; New Year's Eve is $125 with four courses |
| **3** | **Ticket** | Buy now opens checkout in a drawer with the night still in view. Tickets skip the shipping step and carry no tax. At the payment step the page names the test card, **4111 1111 1111 1111**, with any future expiry and any CVV. That is Authorize.net's sandbox card: the sandbox accepts it, and no money moves. The order is confirmed on screen, and no receipt is emailed to you |
| **4** | **The blog, filtered by music** | Six past nights from September to November, each tagged with a music style and a kitchen theme, beside the kitchen's own posts. Choose Hard bop and two nights remain |
| **5** | **Shirt** | Three designs in white or black, short or long sleeve, S to XXL. Choose black, long sleeve, size L, and the price moves from $30 to $36. Shirts carry Michigan's 6% sales tax |
| **6** | **The House Band** | Six made-up players, each pictured by their instrument and hands. The page is custom code running inside the same Tailor site |
| **7** | **The footer** | Every page carries the same notice, word for word, and a link to the photo credits |

---

## 2. What's invented, and what's real

### Invented

- **The club.** Ember & Rye, at 84 Bellows Street, Traverse City MI 49684, on a street made up for the demo. Its phone
  number sits in the 555 range set aside for fiction. The only working address is
  hello@ember-rye.apps.johnhiemstra.com, on a domain JHC controls.
- **The people.** Mike and Stacy Haverkamp, who own it; their children, Josie and Ben; the six players in the house
  band; every visiting singer and band, Cats Be Wild among them; and every guest quoted in a review. No real
  musician, band or venue is named anywhere in the fiction.
- **The nights.** Five in December (Hollis Brand Quartet, Mae Corrigan Trio, the Winter Solstice Session, the Low
  Brass Holiday Revue and the New Year's Eve Bash) and six past nights on the blog.
- **The shop.** Seats, three shirt designs and every order. Orders run through the Authorize.net sandbox. Email-list
  sign-ups land on a sandbox list that records them and sends nothing.

### Real, and labeled

- **The places.** Traverse City, Grand Traverse Bay, Old Mission Peninsula and Front Street set the scene.
  Interlochen appears only as where an invented player studied or teaches; the copy claims nothing about the school.
- **The stock photographs.** Real photographs, in the public domain, released CC0 or under a Creative Commons license, and credited in
  [the credits file](content/images/credits.csv). None was taken at Ember & Rye or shows anyone connected with the
  fiction, and none shows a face: people appear only as hands, backs, silhouettes or a blur.
- **One video.** The blog post "How two players fill a room" embeds Chick Corea and Gary Burton's Tiny Desk Concert from NPR Music on YouTube
  (2016). Its caption reads: "Chick Corea and Gary Burton live at NPR Music's Tiny Desk Concert, 2016. Video from NPR
  Music on YouTube. Not an Ember & Rye night." It is the one real performance on the site.

### The pictures, counted

This repo carries every picture the site shows, 58 in all, each listed in [the credits file](content/images/credits.csv):

| Kind | Count | License |
|---|---|---|
| Stock photographs from Wikimedia Commons | **30** | 27 CC0, one public domain, one CC BY 2.0, one CC BY-SA 4.0 |
| Illustrations generated with Google Gemini | **16** | Generated for this demo, and labeled as illustrations |
| Shirt drawings, three designs in four styles | **12** | Made for this demo |

Each row carries the source, author, license, credit line, alt text and a note on what the frame shows. Every file is
web-sized (1600 pixels on the long edge) and stripped of camera, location, serial and software data; the credit line
is the one field left inside it. The prompts behind the illustrations are in
[`content/gemini-prompts.md`](content/gemini-prompts.md).

**The exceptions.** The illustrations of the harvest quintet (on the Harvest Saturday post) and the Mae Corrigan Trio
show generated faces, small and soft in low light. John judged both pictures good and kept them as the only exceptions
to the no-face rule. The faces are generated, so no real person appears. Two more illustrations, the Hollis Brand
Quartet's bandstand and the kitchen hearth, each carry one partial or blurred face at the edge of the frame: a
generated figure, not a real person.

---

## 3. The map of this repo

This repo carries the whole site: the code a client gets, running on their own server, and everything written and
gathered for it.

| If you want to see | Open | What's inside |
|---|---|---|
| The code a client gets | [`site/`](site) | The live site's full source, Tailor 1.1.10: the FastAPI backend, the React frontend, the Docker Compose stack, the Caddy edge and the scripts that deploy, back up and restore it. [`site/tailor.json`](site/tailor.json) names the Tailor commit it came from |
| Every word on the site | [`content/copy.md`](content/copy.md) | The five December nights, the six past nights, Our Story, the House Band lines, the shirts, every page and the footer |
| The same words as data | [`content/seed-copy.json`](content/seed-copy.json) | Keyed by slug; the seed loads the site's copy from it |
| The pictures | [`content/images/`](content/images) | Web-sized copies, each carrying its credit line |
| Who made each picture | [`content/images/credits.csv`](content/images/credits.csv) | Source, author, license, credit line and alt text for all 58 images, with a face check on each |
| How the illustrations were asked for | [`content/gemini-prompts.md`](content/gemini-prompts.md) | The Gemini prompts and the house line each one ends with |

---

## 4. How we built it

John led a team of AI agents, each with one role and one set of written rules: Angela as product owner, Anne as
scrum master, Roy on the backend, Jim on the frontend, George on tests, Toby as technical director, Orly on security,
Control on design, Connie on agent readability, Nicola, Marcus, Zara, Robert and Lisa in the studio for the words, and
Henry for video. Nothing starts without an approved plan, and nothing ships without a green gate. Production deploys
wait on John's go.

```mermaid
timeline
    title From the first ask to a finished site
    Nov 29 : John asks for a public Tailor demo
    Nov 30 : Rounds 1 to 3 answered : Plan approved with 16 work items
    Dec 1 : Studio copy written and gated : Seed built in a Tailor lane : Photos credited, shirts drawn : Cold review and security pass : Walkthrough rehearsed : Rounds 4 to 13 answered
    Dec 2 : Design walk and a second set of illustrations : Rounds 14 to 18 answered
```

### Decisions, in rounds

John answered questions in rounds, three to five at a time, each with the team's recommendation beside it. The
answers became the team's rules.

| Round | The question | John's call |
|---|---|---|
| 1 | What does the public repo carry? | Content, the seed's copy, a README and a live link; Tailor's code stays private |
| 1 | Who are the musicians? | All synthetic. Every artist name is made up, with no tribute nights, and no musician shows a face |
| 1 | How does a visitor know it's fiction? | The footer notice on every page, word for word |
| 2 | Where is the club? | Traverse City, on a made-up street; the room seats about fifty, the back room forty |
| 2 | What sells? | Five December nights at $35 a seat, New Year's Eve at $125 with dinner, and three shirts |
| 3 | What fills Sessions on film? | A YouTube jazz club video, read as Creative Commons clips with no performer identifiable. None passed, so Round 4 changed the rule |
| 4 | Tax | Tickets untaxed; shirts at Michigan's 6% |
| 4 | Sessions on film, again | One real, recognizable performance from a channel with the rights, captioned as the real artist and event |
| 5 | Buyer email | None. The order is confirmed on screen, and order notices go only to JHC, so the demo can't be used to send mail |
| 6 | Which video? | Chick Corea and Gary Burton's Tiny Desk Concert, from NPR Music |
| 7 | Walkthrough sound | Silent, with captions (later: hard bop music under captions, John's call on the first cut) |
| 8 | The generated images | The sunset dining room is the home hero; the harvest quintet is the first face exception |
| 9 | The brand | Dusk blue and Michigan sunset orange, charcoal text on warm paper, IM Fell with IBM Plex Sans |
| 10 | The public repo, again | Copy and data only; the seed script stays in Tailor |
| 12 | The content pass | A site that reads as a place worth going: menu prices, house facts, sample reviews labeled as samples |
| 14 | The design walk | About ten new illustrations, so no picture repeats on a page and each hero belongs to one page |
| 16 | The second set | All twelve generated; the Mae Corrigan Trio becomes the second face exception |
| 18 | What the repo shows of the images | Every picture the site shows, web-sized and credited, with the Gemini prompts; spares and full-size originals stay private |
| 19 | The public repo, a third time | All of it: the site a client pays for runs this code on their own server, so the repo shows every line of it. This replaces Rounds 1 and 10 |

When the search for Creative Commons jazz clips came back empty, the team wrote down the five nearest misses and why
each failed (a real festival, a named club, faces on screen) rather than stretch the rule.

### The gates the work passed

- **Ready to create.** Nicola wrote the brief: a small-business owner clicking through on a phone, who should believe
  the club is real enough to want one like it.
- **Ready to publish.** Lisa checked every string in the copy by script, then read each in context: no dash used as
  punctuation, no sentence ending on a preposition, no hedge, no real musician or business named, and the footer
  matching Round 1 word for word.
- **Security.** Orly set the conditions for going public: publish from a new, clean repo with web-sized images
  stripped of camera serials; sandbox keys only on the server; a generated admin password with no seed defaults;
  the test card shown at checkout; and seed runs reaching the server only over https or an SSH tunnel.
- **Cold review.** Toby reviewed the Tailor changes without having written them.

---

## 5. What the reviews caught

Each row was found by a review or a rehearsal, fixed, and checked again.

| What was wrong | Who caught it | What changed |
|---|---|---|
| Two past nights in the seed borrowed famous players' first names, and an old line-up named a band after one | The Round 1 rule and George's name list | Renamed to The Blue Bottle Night and The After Hours Session; every invented name checked against the list |
| Two addresses for one club: the Visit page said 148 Cedar Lane, the contact record said Bellows Street | Seed review | Bellows Street on every page |
| The contact address sat on a domain that could belong to a real business | Angela | hello@ember-rye.apps.johnhiemstra.com, on a domain JHC controls |
| Event copy named weekdays, dates and a year. The nights roll forward a year after New Year's Eve, so the words would drift wrong | Angela | The date lives only in the event's date field; the words name the season, never the calendar |
| The reserve card's "Check availability" button answered "A few tables left" without reading any data | Copy review | Removed as dishonest. The card states the reservation policy and links to Visit |
| The Visit page said its videos came "straight from our channel", claiming a YouTube channel for a club that doesn't exist | Angela | The feed is gone from Visit; the duo post's captioned Tiny Desk film carries the point |
| Checkout recorded a buyer's consent to words the buyer was never shown | George's earlier Tailor ticket; fixed on Lisa's call | The consent words now show on the email step. They are versioned, each order records the version the buyer saw, and an order is refused if the words never reached the screen |
| The email step promised a receipt the demo never sends | Henry, in rehearsal | The line under the email field follows the site's receipt setting: "We use this to find your order." |
| After any visit to the blog, the House Band page stayed on its loading skeletons | Henry, in rehearsal | Fixed in Tailor for every site: a code page's script now runs after in-app navigation |
| Checkout had no test-card notice, though Orly's gate required one | Henry, in rehearsal | Sandbox checkout names the test card above the card fields; production shows nothing |
| Dashes in Tailor's own interface: the filtered blog heading, the consent bar, the quantity labels and the card field messages | Henry and the team | "Blog: Hard bop", plain sentences, and a test that fails on any dash a buyer can read |
| Shop photos sat letterboxed in grey squares, the Flame Mark Tee showed a fireplace, and the blog's drop cap split "W hat" | Henry, for Control | Square crops for scene photos, a drawing for every shirt style, and no drop cap on index pages |
| The upright bass photo's source page named the real bassist | Photo review | Swapped for a photo that names nobody |
| About fifteen photos carried the whole site, and booking was missing from the nav | Control's sign-off walk | A second set of illustrations, one hero per page, and booking in the nav |
| House Band member without a photo took someone else's initials | Toby's cold review | Each falls back to their own initials card |
| Seed tools ran with default passwords and accepted plain http | Orly | No defaults; plain http refused unless the target is the local machine |

---

## 6. What the build added to Tailor

Tailor is the house platform, so a fix that helps every site lands in Tailor rather than in one site. The
capabilities, each now in [`site/`](site):

- **Page scripts for code pages.** Custom-code pages like the House Band run their script on a full load and after
  in-app navigation alike.
- **The providers module behind the House Band.** The band is data: six providers with portraits, lines and alt
  text from the media library. The page shows a skeleton in the cards' own shape, an empty state and an error state,
  and measured zero layout shift at four widths from 320 to 1440 pixels.
- **Versioned checkout consent.** The consent words come from the shop's config, show at checkout, and each order
  records the version the buyer saw. Older orders keep meaning the words they were given.
- **Sandbox email list.** Checkout still requires a customer list, and a demo meets that with a sandbox list set
  the way Authorize.net's sandbox is: sign-ups are recorded, and nothing is sent. It is never a default.
- **Buyer receipts, switchable.** Each site chooses whether buyers get a receipt; the order notice to the shop goes
  either way, and the checkout copy follows the setting.
- **Sandbox checkout names its test card.** Any sandbox instance shows the test card at the payment step.
- **A hero scrim per site.** A full wash or a gradient, with a strength and a contrast floor, so the sunset keeps its
  color.
- **Content right under the hero.** A per-site switch drops the in-column title and spacer under an image hero.
- **Date roll-forward.** Once New Year's Eve has passed, a script moves the season forward by whole years, on the
  seed or on a live site, with a dry run first.
- **Image credits that travel.** Each picture's credit is written into the file, carried on its media library item,
  and listed on a Photo Credits page.

---

## 7. The walkthrough, and Henry

**[Watch the walkthrough on YouTube](https://www.youtube.com/watch?v=u3kpFPpndlM)**, 1:18, with captions and music.

Henry is the team's video editor. Nobody screen-records the walkthrough. Henry wrote a script that drives a browser
through a guest's visit in the order a guest decides: the home page and Our Story, the menu, Visit, the December
nights, a seat bought with the sandbox card, then the blog's past nights (with a click into First Snow), The People
and the shop. Each beat asserts what should be on screen, so a broken page fails the take instead of reaching the film.

The first cut ran three minutes, silent, and spent too long in the blog and the shop. John sent it back: the story,
the menu and the schedule come before a purchase, at twice the pace, with music. Robert, Zara and Lena rebuilt the
beat sheet with Henry, and the final cut runs 1:18, each beat cut to whole bars of the track. Henry's first
rehearsal, on a preview, caught more than any other review; section 5 credits each find.

---

## 8. Credits

**Photographs**, all via Wikimedia Commons, each with its source in [the credits file](content/images/credits.csv).
Each is resized and re-encoded for the web; nothing else is changed.

- "Sunset on Grand Traverse Bay, Big Sun" by Deb Nystrom, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0),
  via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Sunset_on_Grand_Traverse_Bay,_Big_Sun.jpg).
- "Wiki loves Music - Hamburg-5519" by Wuselig, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0), via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Wiki_loves_Music_-_Hamburg-5519.jpg). The resized copy
  here is shared under the same license.
- Public domain, by Mara Koenig, U.S. Fish and Wildlife Service.
- CC0, by Gabriel Barletta, Beboplu, Brooke Cagle, Marc-Antoine Dépelteau, Eaters Collective, Peter Forster,
  freestocks.org, Sarah Götze, Claus Grünstäudl, Scott Gruber, Isaac Ibbott, Adam Jaime, Eduardo Roda Lopes, aiden
  marples, Tadas Mikuckis, Hannu-Pekka Peuranen, Priscilla Du Preez, Mariusz Prusaczyk, Jamille Queiroz, Kate Remmer,
  Patrick Schöpflin, Sweet Ice Cream Photography, Patrick Tomasso, Greg Weaver and Žiga.

**Illustrations:** sixteen, generated for this demo with Google Gemini, labeled as illustrations on the site.
**Shirt drawings:** made for this demo.
**Video:** "Tiny Desk Concert" by Chick Corea and Gary Burton, NPR Music, 2016, embedded from YouTube.
**Walkthrough music:** "Off to Osaka" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution
4.0 License, http://creativecommons.org/licenses/by/4.0/
**Payments:** the Authorize.net sandbox.

---

## 9. License

All rights reserved, the code in `site/` included. This repo is shown as a portfolio piece. Third-party photographs keep their own licenses, listed
in [the credits file](content/images/credits.csv), and the Tiny Desk video belongs to NPR Music.

---

<sub>John Hiemstra Creative · Product engineering · [johnhiemstra.com](https://johnhiemstra.com)</sub>
