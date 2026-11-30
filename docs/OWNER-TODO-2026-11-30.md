# Owner to-do list (2026-11-30)

This list is for you, the owner. Each item says what to do, why it matters, how to tell it worked,
and what to send Claude afterwards. Nothing here needs you to build or deploy anything yourself.

Two rules hold for every item:

- **Production runs on the Hostinger VPS** (Ubuntu 26.04, user `deploy`, folder `/srv/drawesome`).
  Its settings file is **`/srv/drawesome/.env` on the VPS**. The old copy on the home machine is
  retired (it is now `.env.retired`). Do not edit that one.
- **Images are never built on the VPS.** Claude builds them on the home machine, ships them and
  restarts the app. So for any setting, you either send the value to Claude in chat (only for values
  that are not secret), or you add the line to `/srv/drawesome/.env` yourself and ask Claude to
  restart or deploy.

A restart alone (for settings the server reads when it starts, like `EMAIL_ENABLED` or
`GAM_ADS_TXT_PUBLISHER_ID`) is:

```bash
cd /srv/drawesome && docker compose up -d --no-deps app
```

Or just ask Claude to do it.

---

## Do these first

- [ ] 1. **Gift test purchase** (buy two real 1-month gifts: unwrap one, refund both)
- [ ] 2. **DMARC record + switch email on** (one DNS record, then Claude flips the switch)
- [ ] 3. **Rotate the Resend key** (the old one was pasted in chat)
- [ ] 4. **AdSense application** (the long one, below)
- [ ] 5. **Operator details + lawyer** (the privacy page needs them before ads)
- [ ] 6. **Three spectating answers** (yes/no questions)
- [ ] 7. Later or optional items (tools sprint and older open questions)

---

## 1. Gift test purchase

**Why:** Gift Jam Pass is on sale now. Nobody has bought one with a real card yet. One real purchase,
unwrap and refund proves the whole path: Stripe, the webhook, the code, the pass, and the refund that
cancels the code.

**What is set up:** product `prod_VidURaNTLUJ6B9`, prices `price_1UhCDDEsm46ug8uS2NrbI5ME`
($2.99, one month) and `price_1UhCDDEsm46ug8uSrIeYHynL` ($15, one year). The webhook
`we_1UeTMPEsm46ug8uS5SA3mygQ` listens for the 21 events.

**Important: this takes two gifts, not one.** The code works like this on purpose:

- A refund **before** unwrapping cancels the code. The card says "Canceled: refunded".
- A refund **after** unwrapping does **not** cancel anything. The person who unwrapped it keeps the
  time. The buyer card keeps saying "Unwrapped on ...". The admin card counts it under "Refunded or
  disputed after unwrapping".

So gift A tests unwrapping, and gift B tests the refund that cancels a code. Both get refunded.
Stripe usually keeps its small card fee on a refund (a few tens of cents each).

**Steps: gift A (unwrap)**

1. On your own account, open https://drawesome.art/gift/buy.
2. Pick the **1-month** gift ($2.99). Tick "I am an adult and authorize this purchase". Pay with a
   real card.
3. You land on the gift page with a gift link. Copy the link.
4. In a different browser (or a private window), sign in with a **second account**. Not the buyer.
5. Open the gift link there and press unwrap. It may ask that account to confirm an adult is there.
6. On the second account, check that Jam Pass shows **"until"** a date about one month from today.
   (No ads run anywhere yet, so "no ads" proves nothing today. Skip that check.)
7. On the buyer account, open **My studio**. Under "Gifts you've given" the gift shows **"Unwrapped
   on"** today's date.
8. In Stripe, open **Payments**, click the payment, and copy the id that starts with `pi_`.
9. Open https://drawesome.art/admin, find the **Jam Pass gifts** card and **"Check a payment before
   refunding"**. Paste the `pi_` id. It should say the gift was unwrapped and that a refund keeps the
   time it gave.
10. In Stripe: **Payments > the payment > Refund**. Refund the full amount.
11. Wait a minute. The second account still has its month. On `/admin`, "Refunded or disputed after
    unwrapping" shows **1**.

**Steps: gift B (refund cancels the code)**

12. On the buyer account, buy a second **1-month** gift. Copy its link. **Do not unwrap it.**
13. Copy its `pi_` id from Stripe and check it in `/admin` the same way. It should say the gift is
    waiting.
14. In Stripe, refund it in full.
15. Wait a minute. In My studio the gift card shows **"Canceled: refunded"**.
16. Open gift B's link on the second account and try to unwrap. It must be **refused**.
17. Optional: the **Jam Pass gifts** card on `/admin` should say **ready** (its badge says "On sale").

**How you know it worked**

- The second account got a month of Jam Pass from gift A.
- My studio listed both gifts.
- Gift A's refund left the time in place and was counted on `/admin`.
- Gift B's card says "Canceled: refunded" and its code no longer works.

**What to send Claude**

- "Gift test done, all fine", or the step number that went wrong and what you saw (a screenshot
  helps). Do not send card details. The `pi_` id is fine to send if something went wrong.

---

## 2. DMARC record and switching email on

**Why:** Email is built but off (`EMAIL_ENABLED` is not set; the Resend key is set). Gmail and Yahoo
want a DMARC record before they trust mail from a domain. Without it, welcome emails may land in
spam or be refused. Senders: **hello@drawesome.art** (welcome email) and **admin@drawesome.art**
(anything you send from `/admin`, and the test email).

**Steps**

0. In Resend, open **Domains**. drawesome.art should say **Verified**. If not, follow
   `docs/EMAIL_SETUP.md` steps 2 and 3 first.
1. Sign in to Cloudflare. Open **drawesome.art > DNS > Records**.
2. Look for an existing record named `_dmarc`. If one exists, keep it and skip to step 4.
3. Press **Add record**:
   - Type: **TXT**
   - Name: `_dmarc` (Cloudflare adds `.drawesome.art` itself)
   - Content: `v=DMARC1; p=none;`
   - Proxy status: **DNS only** (TXT records are always DNS only)
   - Save.
4. In Resend, open **Domains > drawesome.art** and its settings (Configuration). Turn **Open
   tracking** and **Click tracking** both **off**. The Privacy page promises families no tracking
   pixels and no tracked links, so this must be off before any email goes out.
5. Tell Claude: "DMARC added, tracking off." Claude sets `EMAIL_ENABLED=true` in
   `/srv/drawesome/.env` on the VPS and restarts the app.
6. When Claude says it is done, open https://drawesome.art/admin > **Email**.
   - The pill next to "Email" should say **On**. If it says Off, the line under it says why.
7. Under **Send a test email to me**, press **Send test email**. It goes to the server's contact
   email (`CONTACT_EMAIL`), or type another address in the box first.
8. Check that inbox **and its spam folder**.
9. Open the email and look at the **From** line. It should say `Drawesome <admin@drawesome.art>`.

**How you know it worked**

- The test email arrived in the inbox (not spam), from admin@drawesome.art.
- The Email card says On and shows one email sent today.

**What to send Claude**

- "DMARC added, tracking off" (step 5), then after the test: "Test email arrived in inbox" or
  "landed in spam" or "did not arrive", plus what the Email card says.

Tip: you can do item 3 (rotate the key) before step 5 here. Then email starts with the new key.

---

## 3. Rotate the Resend key

**Why:** The current Resend key was pasted in a chat. Treat it as seen. A sending-only key can only
send mail as drawesome.art, but someone with it could still send mail in your name. A new key costs
nothing.

**Steps**

1. In Resend, open **API Keys** and press **Create API Key**.
2. Name: `drawesome-server`. Permission: **Sending access**. Domain: **drawesome.art**. Press **Add**.
3. Resend shows the key **once** (it starts with `re_`). Copy it.
4. Put it in production. Pick one:
   - **Better:** sign in to the VPS yourself, open `/srv/drawesome/.env`, find the line that starts
     with `RESEND_API_KEY=`, replace the old value with the new key, save. Then run
     `cd /srv/drawesome && docker compose up -d --no-deps app`, or ask Claude to restart.
   - **Or:** paste the key to Claude once more and ask Claude to put it in and restart. (It is then in
     a chat again, but only until you rotate it next time.)
5. Check it works: if email is on, send the test email from `/admin > Email` again. If email is still
   off, the Email card should not say the key is missing.
6. Back in Resend **API Keys**, **delete the old key** (the one that is not `drawesome-server`, or the
   older one if both have that name).

**How you know it worked**

- A test email still goes out after the restart.
- Resend's API Keys list shows only the new key.

**What to send Claude**

- "Key rotated, I edited the .env" (Claude restarts if you did not), or the new key itself if you
  chose that route. Then "old key deleted".

---

## 4. AdSense: turning on the one ad box

This is the long one. Read it once before you start. It takes 3 to 6 weeks end to end, and most of
that is waiting for Google and for the lawyer (item 5).

Each step cites the Google help page it comes from. Steps Google's help pages did not confirm are
marked **(could not confirm in Google's help pages; look for it)**. Google changes its screens
often. If a button has a slightly different name, use the closest one.

### 4.0 What is built today

- **One ad box**: a fixed 300 x 250 box with the word "Advertisements" above it, at the bottom of the
  advent calendar (`/advent`) and at the bottom of each opened day page (`/advent/7` and so on).
  Nowhere else. No ads in rooms, studios, chat, or account pages.
- **Every ad request is marked child-directed** (`data-tag-for-age-treatment="1"`), non-personalized,
  and with restricted data processing. This is already in the code.
- **Who never sees it:** Jam Pass holders; visitors in the EU, EEA, UK and Switzerland; visitors whose
  country is unknown; signed-in people whose sign-in the server cannot check right then; the
  installed app window; printed pages.
- **Safety net:** if Google ever places an ad by itself (Auto ads, an anchor at the bottom, a
  full-screen vignette), that tab switches ads off and reloads without them.
- **Today the site loads no Google ad code at all**, because the two ids are not set. Nothing shows.
- The spot is **dormant**. It wakes up when Claude deploys a build with your two ids.

### 4.1 Expected money: little

Say this to yourself before you start, so you are not disappointed:

- Child-directed ads turn off personalized ads and remarketing, and block many advertisers. Fewer
  ads fill the box, and each pays less.
- There is no ad in Europe, the UK or Switzerland.
- It is one box, on the advent pages only, and the advent calendar ends on Dec 25 (the box stays on
  the pages after that, but visits drop).
- Jam Pass holders never see it.
- New sites often get blank boxes for the first days or weeks.

Jam Pass will very likely earn more than ads. The ad mostly makes the "paint ad-free" perk mean
something. If AdSense takes longer than December, that is fine: the same box can go on a daily page
later (see item 7).

### 4.2 Before you apply: prerequisites

Do not apply until all of these are true. A rejection costs weeks.

1. **An adult's Google account.** You must be 18 or older. Use an account you will keep for years:
   payments, tax forms and the PIN all hang off it.
   Source: https://support.google.com/adsense/answer/9724
2. **Your payee name must match your bank.** For an individual account, enter your full name exactly
   as your bank has it (first and last name; no initials, no first name alone, no "and").
   Source: https://support.google.com/adsense/answer/47333
3. **Pick the account type carefully. You cannot change it later.** There are two: **Individual**
   and **Organization** (Google also says "business"). Payments go to your payee name (individual)
   or the company name (organization). To switch later you must close the account and open a new
   one.
   Source: https://support.google.com/adsense/answer/10163
   - Choose **Organization** only if Steady Steps Parenting (or another entity) is a registered
     business **with its own bank account and documents in that name**, because identity
     verification will ask for a document showing the organization's name.
   - If it is not a registered business, choose **Individual**.
   - This is a question for the lawyer in item 5 too. Settle it before you sign up.
4. **A postal address that gets mail.** Google mails a PIN there later. Choose the payment country
   where you live and can receive the PIN. **The country cannot be changed later.**
   Sources: https://support.google.com/adsense/answer/7402253 and
   https://support.google.com/adsense/answer/47333
5. **A government photo ID** in the payee name. Since June 2026, Google may ask you to verify your
   identity **before** the account can show ads. You get 45 days. A video selfie may be asked for.
   Sources: https://support.google.com/adsense/answer/7402256 and
   https://support.google.com/adsense/answer/4354737
6. **The site must be reachable** by Google's crawler: live, HTTPS with a real certificate, no login
   wall, and robots.txt not blocking the AdSense crawler. drawesome.art meets this today (robots.txt
   allows everything except admin, API, join, watch, plan, print and gift pages).
   Source: https://support.google.com/adsense/answer/12176698
7. **The privacy page must say the right things about Google's ad cookies.** AdSense's "Required
   content" page says your privacy policy must disclose that third-party vendors, including Google,
   use cookies to serve ads based on prior visits, that Google's advertising cookies let it and its
   partners serve ads, and that people can opt out of personalized ads at Ads Settings.
   Source: https://support.google.com/adsense/answer/1348695
   - **Today the Privacy page does not meet this.** It has one line that says free spaces "may
     request ads from Google Ad Manager". It names the wrong product and has none of the required
     cookie wording.
   - Drawesome's ads are non-personalized, so the lawyer should decide how to word this (the ads
     plan suggests keeping Google's sentences and adding "On Drawesome this is turned off").
   - This is part of item 5. **Do not apply until the new privacy page is live.** Claude can draft
     it; the lawyer approves it.
8. **Content policy risks you should know about.**
   - About 930 of the coloring sheets show third-party characters or real people (big film studios,
     toy brands, celebrities). Google bars ads next to unlicensed copyrighted material, and Google
     reviews the whole site, not just the advent pages. You decided the sheets stay. The ad box sits
     only on the advent pages, which are your own pictures. It is still a risk at review time.
   - Google says a site needs enough valuable, original content to be approved. Much of Drawesome is
     a drawing app, not text. A reviewer may see thin pages. See 4.9 if this happens.
   Sources: https://support.google.com/adsense/answer/9724 and
   https://support.google.com/adsense/answer/12176698
9. **Chat check live.** Reported live since 2026-11-27. Glance at `/admin` before applying to confirm
   it still says the AI check is running. (Google holds the site responsible for user content on a
   page with ads.)

### 4.3 Create the account

1. Go to https://adsense.google.com/start/ and press **Get started**.
2. Sign in with the adult Google account from 4.2.
3. Enter your site: `drawesome.art` (the plain domain, no `https://`, no path).
4. Choose whether AdSense may send you tips. Either is fine.
5. Choose your **payment country or territory** (where you live and get mail). It cannot be changed.
6. Read and accept the AdSense Terms and Conditions.
7. Press **Start using AdSense**.

Source: https://support.google.com/adsense/answer/7402253

**Choose plain AdSense. Do not sign up for Google Ad Manager.** Leave every `VITE_GAM_...` setting
empty.

You have **6 months** to finish setup, or the account is deactivated.
Source: https://support.google.com/adsense/answer/7402256

### 4.4 Finish the setup tasks (payments, phone, identity, tax)

The AdSense home page shows setup cards. Do them in any order, but do **payments first**: review can
stall without it.
Sources: https://support.google.com/adsense/answer/7402256 and
https://support.google.com/adsense/answer/12170222

1. **Payments card.** Fill in **Account type**, **Name**, **Address** and **Phone number**, then press
   **Submit**. Name and type as decided in 4.2.
   Source: https://support.google.com/adsense/answer/47333
2. **Verify your phone number card.** Enter the number with the country code (`+1` for the US). Pick
   text or voice call, press **Get verification code**, type the 6 digits, press **Submit**. The
   phone's country code must match the payment country.
   Source: https://support.google.com/adsense/answer/47333
3. **Identity verification**, if asked. Upload a current government photo ID. The name (and
   ideally the address) must match the account exactly. You have 45 days. Most people finish in 5 to
   10 minutes; manual review takes 2 to 3 business days.
   Sources: https://support.google.com/adsense/answer/7402256 and
   https://support.google.com/adsense/answer/4354737
4. **US tax info (W-9).** Go to **Payments > Payments info > Manage settings**, find **United States
   tax info** under the payments profile, and open **Manage tax info**. A guide picks the form. A US
   person or US business gets a **W-9**. Submit before the 20th of a month to be paid that month.
   If the business is a single-member LLC (a "disregarded entity"), the W-9 name line is the owner
   who files the tax return, not the LLC.
   Sources: https://support.google.com/adsense/answer/2490070 and
   https://support.google.com/adsense/answer/4646662
   - What happens if you never submit it: ask your tax adviser. **(could not confirm in Google's help
     pages; look for it)**
5. **Bank account.** You can choose a payment method once your balance reaches $10. You do not need
   it to apply.
   Source: https://support.google.com/adsense/answer/1709871

### 4.5 Add the site

If you typed drawesome.art at sign-up, the site is already listed. Skip to 4.6. If not:

1. Click **Sites**.
2. Click **+ New site**.
3. Enter `drawesome.art` and click **Save**.
4. It appears with the status **Requires review**.

Source: https://support.google.com/adsense/answer/12169212

Your **publisher id** is shown under **Account > Settings > Account information** ("Publisher ID").
It looks like `pub-` followed by 16 digits. In ad code it appears as `ca-pub-` plus the same 16
digits. The publisher id is public (it is printed in every page that shows an ad). It is fine to send
to Claude in chat.
Source: https://support.google.com/adsense/answer/105516

### 4.6 Connect the site (ads.txt is the way we use)

Google offers three ways to prove the site is yours. Source:
https://support.google.com/adsense/answer/12169212

| Method | What it needs | For Drawesome |
|---|---|---|
| **Ads.txt snippet** | One line at `drawesome.art/ads.txt` | **Use this.** The server already serves the file. It needs one setting and a restart, no build. |
| **AdSense code snippet** | Google's script in the `<head>` of the pages | Not today. The site loads no AdSense code until the ids are set, and then only on the advent pages. Claude would have to add it, which means a new build. |
| **Meta tag** | A `<meta name="google-adsense-account" ...>` tag in the `<head>` | A good backup if ads.txt fails. Claude would add it to the site's head and deploy a new build. Just ask. |

Google also says that if the ad code check fails, you can verify site ownership in **Google Search
Console** instead. You will set up Search Console in 4.8 anyway.
Source: https://support.google.com/adsense/answer/12176698

**Steps (ads.txt)**

1. In AdSense, click **Sites**, then click `drawesome.art`.
2. Choose **Ads.txt snippet**. Press **Copy**. The line looks like this, with your 16 digits:

   ```
   google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0
   ```

   Source: https://support.google.com/adsense/answer/7532444
   (The zeros stand for your own digits. The last part, `f08c47fec0942fa0`, is the same for
   everyone.)
3. Get the publisher id into production. Pick one:
   - Send Claude your publisher id in chat (`pub-` plus 16 digits; not secret), and ask Claude to set
     it and restart. **Or**
   - Add this line to `/srv/drawesome/.env` on the VPS yourself:

     ```
     GAM_ADS_TXT_PUBLISHER_ID=pub-<your 16 digits>
     ```

     (The `ca-pub-` form works too.) Then restart:
     `cd /srv/drawesome && docker compose up -d --no-deps app`, or ask Claude. **No rebuild is
     needed** for this one; the server reads it at start.
4. Open https://drawesome.art/ads.txt in a browser. It must show **exactly one line**, the same as the
   line you copied from AdSense. If it shows "Not found", the setting is missing or mistyped.
5. Back in AdSense, tick the box that says you finished the setup and click **Verify**.
   If it fails: make sure the page is live and that Google's crawlers (`Mediapartners-Google`,
   `Google-Display-Ads-Bot`) can reach it, or try another method.
   Source: https://support.google.com/adsense/answer/12169212
   Also look in Cloudflare under **Security > Events** for blocked or challenged Google crawlers. If
   you see any, tell Claude before you change a Cloudflare setting. **(could not confirm in Google's
   help pages; look for it)**
6. When it verifies, click **Request review**.
   Source: https://support.google.com/adsense/answer/12169212
7. Google may then offer a **consent management platform (CMP)** choice. It is optional. See 4.10:
   skip it.

**The ads.txt status** shows on the Sites page. It can take a few days, and **up to a month** on a
site that makes few ad requests (ours makes none yet). Statuses:
Source: https://support.google.com/adsense/answer/12170222

- **Not found**: Google did not find the file on its last crawl. Check https://drawesome.art/ads.txt.
- **Unauthorized**: the file is there but your id is not in it. Check the digits.
- **Authorized**: good. Ads may take up to an hour to appear after this.
  Source: https://support.google.com/adsense/answer/12171612
- To recheck: **Sites**, click the site, **Check for updates**.
  Source: https://support.google.com/adsense/answer/12171612

### 4.7 Review: statuses and timing

Find your status under **Sites**. Source: https://support.google.com/adsense/answer/12170222

| Status | Meaning | What you do |
|---|---|---|
| **Requires review** | Not checked yet. | Finish setup, then **Request review**. |
| **Getting ready** | Google is checking. Usually a few days, sometimes 2 to 4 weeks. | Wait. Finish payment setup if not done. **Do not remove and re-add the site**: that delays it. |
| **Needs attention** | Something must be fixed first. | See 4.9. |
| **Ready** | The site can show ads. | Go to 4.11. |

### 4.8 Child-directed treatment

Drawesome is for children, so Google must treat its ads as child-directed. That turns off
interest-based ads and remarketing. There are two layers, and we use both.

1. **On every ad request (done).** The code puts `data-tag-for-age-treatment="1"` on the ad unit.
   Google says this tag wins over any site-level setting.
   Source: https://support.google.com/adsense/answer/3248194
2. **The whole site, in Search Console (you do this).** Google's AdSense page names Search Console as
   the way to tag a site. The tool still exists (Google's help page is current).
   Sources: https://support.google.com/adsense/answer/3248194 and
   https://support.google.com/webmasters/answer/3221080
   1. Go to https://search.google.com/search-console and add `drawesome.art`. A **Domain** property
      is best; Search Console gives you a TXT record to add in Cloudflare DNS. (Adding the record is
      your step; Claude can walk you through it but will not touch Cloudflare.)
   2. Submit the sitemap: `https://drawesome.art/sitemap.xml`.
   3. Open https://search.google.com/search-console/coppa ("Tag for Child Directed Treatment").
   4. Tag the **whole domain** `drawesome.art`. Pages under it are covered.
   5. Google says it "may take some time" to apply. It does not change search ranking.
3. **An AdSense account setting for child-directed treatment:** Google's help pages describe no such
   switch in AdSense. If you see one under **Account > Settings**, turn it on. **(could not confirm
   in Google's help pages; look for it)**

The lawyer (item 5) must still answer: is Drawesome **child-directed** or **mixed audience**? The
code takes the safe side (child-directed). If the lawyer says mixed audience, Claude changes the
tags and the site's age wording so they all agree.

### 4.9 If review says "Needs attention" (common rejection reasons)

Google's reasons, and what to do. Source: https://support.google.com/adsense/answer/12176698

- **"Your ad code is missing or incomplete"**: this happens when Google expects its script in the
  page head. Verify the site in Search Console (4.8) so AdSense keeps checking, or ask Claude to add
  the meta tag (4.6) and deploy.
- **"Your site is unreachable"** (site down): check https://drawesome.art opens, that the URL in
  AdSense is right, and that nothing was down that day. If the URL is wrong, remove the site and add
  it again with the right URL (only in this case).
- **"Your site doesn't have enough unique content or provide a good user experience"** (often called
  "low value content"): Drawesome is mostly an app. Ask Claude for the "better odds" items from
  `docs/ads-readiness-2026-11-26.md`: real text on /privacy, /about, /faq, /safety, /parents and
  /contact without JavaScript; curated coloring collection pages with written intros; real 404 pages.
  Then request review again.
- **"Your site has policy violations"**: open **Policy center**, read the issue, fix it, then request
  review. The third-party coloring sheets are the most likely cause. If Google names them, talk to
  Claude about hiding them from crawlers or from the site.

To request review again: **Sites**, click the site, confirm setup, **Next**, **Request review**.
Review again takes a few days to 2 to 4 weeks.
Source: https://support.google.com/adsense/answer/12176698

Whether Google's reviewer runs JavaScript is not documented. **(could not confirm in Google's help
pages; look for it)**

### 4.10 Europe: the consent (Privacy & messaging) prompt

- Google's CMP is set up under **Privacy & messaging** (European regulations message).
  Source: https://support.google.com/adsense/answer/10960768
- After you press **Request review**, Google may offer a CMP choice. The step is **optional**.
  Google's page lists two options: **Google's CMP** (it makes a European regulations message for
  this site and future sites) and **a certified third-party CMP**.
  Source: https://support.google.com/adsense/answer/12169212
- **Skip this step. Pick neither option.** Drawesome shows **no ad at all** in the EEA, UK and
  Switzerland (the server checks the visitor's country, and unknown countries get no ad either).
  Children there cannot consent to ad cookies, and there is no consent tool on the site.
- **Never pick "certified third-party CMP".** Drawesome has none, so that would be a false claim.
- If the screen will not let you go on without a choice, pick **Google's CMP**. Its message is
  served with the ad code, which never loads in those countries, so no one should see it. Tell
  Claude so the privacy page can say so. **(could not confirm in Google's help pages; look for it)**
- Without a certified CMP, Google serves no personalized ads in those countries anyway (we serve
  none there at all).
  Source: https://support.google.com/adsense/answer/13554116

### 4.11 After "Ready": turn off everything automatic

Google likes to add ads on its own. On a kids' page, ads that float, cover content or appear next to
tap targets break Drawesome's rules and Google's own placement rules. Turn all of it off.

1. **Auto ads off.** **Ads**, then **Edit** next to drawesome.art. Under **Ad settings**, switch
   **Auto ads** off. Press **Apply to site**, **Apply now**, **Save**.
   Source: https://support.google.com/adsense/answer/9261307
   (Google's page describes turning it on in this place; the off switch should be the same
   control. **(could not confirm in Google's help pages; look for it)**)
2. **Overlay formats off** (anchor, side rail, vignette). Same screen, **Overlay formats**, turn each
   off, **Apply to site**, **Apply now**, **Save**.
   Source: https://support.google.com/adsense/answer/9261307
   Google's page names the three formats **anchor ads**, **side rail ads** and **vignette ads**.
   (The exact toggle labels: **(could not confirm in Google's help pages; look for it)**)
3. **Ad intents off.** Same screen, **Intent-driven formats**, untick **Ad intents**, **Apply to
   site**.
   Source: https://support.google.com/adsense/answer/9305577
4. **Auto optimize off.** It is **on by default for new sites**, with "Auto-apply experiment winner"
   ticked, and it can switch on Auto ads formats by itself. **Ads**, **Edit** next to the site, the
   **Auto optimize** tab, switch the **Auto optimize** toggle off, untick **Auto-apply experiment
   winner**, **Apply to site**, **Apply now**, **Save**.
   Sources: https://support.google.com/adsense/answer/15878459 and
   https://support.google.com/adsense/answer/15876143
   (Google's page describes turning it on; off is the same toggle. **(could not confirm in Google's
   help pages; look for it)**)
5. Check the **Ads** page table: the **Auto optimize** column should say off for drawesome.art.
   Source: https://support.google.com/adsense/answer/15878459
6. **"Fill empty in-page ads"** or any setting that fills or optimizes unfilled units: turn it off if
   you see it. **(could not confirm in Google's help pages; look for it)**
7. **Limited ads** setting: set it as the lawyer advises. **(could not confirm in Google's help pages;
   look for it)**

If you miss one, the site's safety net switches ads off in any tab where Google adds an ad by
itself. If ads seem missing everywhere, come back here and check.

### 4.12 Blocking controls (what ads may show to kids)

Path: **Brand safety > Content > Blocking controls**. Changes save by themselves.
Source: https://support.google.com/adsense/answer/164131

1. **Sensitive categories:** click **Manage Sensitive categories** and **block every one**. Today's
   list: Birth control; Astrology & esoteric; Cosmetic procedures & body modification; Consumer
   Loans; Dating; Downloadable Utilities; Drugs & supplements; Get rich quick; Politics; Reference to
   sex; Religion; Sensationalism; Sexual and reproductive health; Social Casino Games; Weight loss.
   (Some apply to certain languages only. Block them anyway.)
   "Significant skin exposure" may still be listed, marked **Deprecated**. Blocking it no longer
   does anything (since 30 September 2025). Google says to block **Reference to sex**, **Sexual and
   reproductive health** and **Dating** instead, plus **Swimwear** and **Underwear** under general
   categories (step 2).
   The restricted categories, **Gambling & Betting (18+)** and **Alcohol**, are blocked by default.
   Leave them blocked.
   Sources: https://support.google.com/adsense/answer/164131 and
   https://support.google.com/adsense/answer/16435326
2. **General categories:** click **Manage General categories**. You can block up to 200. Block:
   **Apparel > Swimwear** and **Apparel > Underwear** (Google's own suggestion above), plus anything
   you would not want next to a child's coloring page. Good candidates: dating, finance and loans,
   insurance, legal services, real estate, vehicles, online gaming and casino-like games (Google
   moved "Video Games (Casual & Online)" out of sensitive categories into general Games categories).
   Sources: https://support.google.com/adsense/answer/186376 and
   https://support.google.com/adsense/answer/15966365
   (Google gives no list for children's sites. The candidates above are a suggestion, not Google's
   advice. **(could not confirm in Google's help pages; look for it)**)
3. Optional: **Preview ads** opens the Ad review center, where you can see and block single ads.
   Source: https://support.google.com/adsense/answer/164131

Child-directed treatment already removes many ad types. Google says category blocking is a best
effort, not a guarantee. Blocking more also means fewer ads fill the box.

### 4.13 Make the one ad unit and find the slot id

1. **Ads > By ad unit > Display ads.**
2. Name: `advent`.
3. **Ad size: Fixed** (not Responsive). Width **300**, height **250**.
4. Press **Save and get code**.
5. Google shows code. You **do not paste it anywhere**: the site already has its own copy. Just read
   two values from it:
   - `data-ad-client="ca-pub-..."`: your client id (`ca-pub-` plus 16 digits).
   - `data-ad-slot="..."`: the **slot id**, digits only (often 10).
6. Press **Done**.

Sources: https://support.google.com/adsense/answer/9274025 and
https://support.google.com/adsense/answer/9183243

To see the code again later: **Ads > By ad unit**, find `advent` in **Existing ad units**, and use
**Get code**.
Source: https://support.google.com/adsense/answer/9274019

### 4.14 Send the two ids to Claude

Both ids are public (every page with an ad shows them). Send them in chat:

```
VITE_ADSENSE_CLIENT=ca-pub-<your 16 digits>
VITE_ADSENSE_SLOT_SITE=<the slot digits>
```

Or add those two lines to `/srv/drawesome/.env` yourself and tell Claude "ids are in, deploy".
Leave `VITE_ADSENSE_SLOT_ROOM` and every `VITE_GAM_...` empty.

**Important: `docs/ADS_SETUP.md` step 8 is out of date.** It says to run
`docker compose up -d --build app`. **Do not do that on the VPS.** Images are never built there. These
two are build values (they are baked into the page), so they need a new image.

### 4.15 How Claude deploys it

1. Claude's deploy script reads only the public `VITE_*` lines from `/srv/drawesome/.env` on the VPS
   (or uses the ids you sent and adds them there).
2. Claude builds the new image on the home machine with those values.
3. Claude ships the image to the VPS and restarts the app.
4. Claude checks that `/advent` loads the ad code and that `/ads.txt` still shows your line.

You do nothing in this step except wait for Claude to say it is done.

### 4.16 Check it works

1. From a **US connection** (not a VPN to Europe), open https://drawesome.art/api/ads/eligibility.
   It should say `{"ads":true,"reason":"ok"}`. If not, it gives the reason (`region` or
   `unknown_region`). Opening it in the address bar never sends your sign-in, so it checks only your
   country. It never says `jam_pass` here; step 4 checks that.
2. Open https://drawesome.art/advent and scroll to the bottom. You should see **"Advertisements"** and
   an ad.
3. **The box may be blank or vanish at first.** That is normal for a new site: Google has no ad yet,
   or the ads.txt status is not "Authorized" yet. Give it days.
4. Signed in with a Jam Pass: no box. Good.
5. **Do not click the ad.** Not once, not to test it. See 4.19.

### 4.17 Address PIN and identity

- Once your earnings reach **$10** (Google's address verification threshold), Google mails a 6-digit **PIN** to
  your payment address. It takes about 3 weeks. No tracking.
  Sources: https://support.google.com/adsense/answer/157667 and
  https://support.google.com/adsense/answer/1709871
- Enter it under **Payments > Verification check**.
  Source: https://support.google.com/adsense/answer/7497307
- You have **4 months** from when the PIN was made. Miss it and **ads stop showing**. Three wrong
  entries also stop ads.
  Source: https://support.google.com/adsense/answer/157667
- No PIN after 3 weeks? Request a replacement (you can ask again after 3 more weeks).
  Source: https://support.google.com/adsense/answer/1348257

### 4.18 Getting paid

- Google pays when your balance reaches **$100** (US dollars).
  Source: https://support.google.com/adsense/answer/1709871
- You can add a bank account once the balance reaches $10.
  Source: https://support.google.com/adsense/answer/1709871
- With one child-directed box, reaching $100 may take months. That is expected (4.1).

### 4.19 Invalid traffic: the rule that can close the account

- **Never click your own ads.** Not to test, not once, not ever.
- **Never ask anyone to click or view the ads.** No "support us by clicking", no arrows pointing at
  the box, no rewards for clicks. That includes family, friends and the bots.
- Do not reload the advent pages over and over to "see an ad".
- No bots, scripts or paid traffic aimed at the ad pages.
Sources: https://support.google.com/adsense/answer/48182 and
https://support.google.com/adsense/answer/16737

Google holds you responsible even if someone else causes bad traffic. If you suspect it (a sudden
jump in clicks you cannot explain), tell Claude and use **Contact us** in AdSense help.
Source: https://support.google.com/adsense/answer/16737
(A dedicated invalid-activity report form: **(could not confirm in Google's help pages; look for
it)**)

### 4.20 Policy center and warnings

- Look at **Policy center** in AdSense **once a week**. It lists anything Google thinks is wrong.
  Source: https://support.google.com/adsense/answer/9485926
- Check the ads.txt status on **Sites** at the same time (4.6). "Unauthorized" or "Not found" means
  lost ads; tell Claude.
  Source: https://support.google.com/adsense/answer/12170222

**If you get a policy warning:**

1. Do not panic and do not delete the site.
2. Open **Policy center** and read exactly which page and which policy.
3. Send Claude a screenshot or the text. Claude finds and fixes the cause, or you decide to switch
   the ad off.
4. After the fix: **Policy center**, click **Fix** next to the site, and request a review. Google
   usually answers within a week. The button goes grey if the site was rejected several times
   recently, so fix it properly before asking.
   Source: https://support.google.com/adsense/answer/7003627
5. An **ad serving limit** (often about invalid traffic) lifts by itself as Google keeps watching.
   There is nothing to request; keep traffic clean.
   Source: https://support.google.com/adsense/answer/9437976

**To switch the ad off quickly:** ask Claude. Claude removes the two `VITE_ADSENSE_*` values and
deploys a build without them. There is no instant switch in `/admin` yet.

### 4.21 AdSense: what to send Claude, all in one place

| When | Send |
|---|---|
| Account made, site added | Your publisher id (`pub-` + 16 digits), for ads.txt |
| You want the meta tag method instead | "Add the AdSense meta tag", with the `ca-pub-` id |
| Status changes | "Getting ready", "Needs attention" (with Google's reason) or "Ready" |
| Ad unit made | `VITE_ADSENSE_CLIENT=ca-pub-...` and `VITE_ADSENSE_SLOT_SITE=...` |
| After deploy | What `/api/ads/eligibility` said, and whether the box showed |
| Any warning | A screenshot of Policy center |

---

## 5. Operator details and the lawyer

**Why:** The privacy page must name who runs Drawesome before ads go on (COPPA's notice rules, and
AdSense's own privacy rules in 4.2). Gift Jam Pass is already on sale, so the gift terms need a look
too. There is **no Terms page** yet.

**Steps**

1. Gather the operator details for the privacy page:
   - The **exact legal name** of Steady Steps Parenting (or whichever entity runs Drawesome), as it is
     registered.
   - A **postal address** to publish. A PO box or a registered agent's address is fine if the lawyer
     agrees.
   - A **phone number** to publish.
   - The **email** to publish for privacy and parent requests.
2. Find a children's-privacy lawyer (or an FTC-approved COPPA Safe Harbor program).
3. Ask them to review the **privacy page** (Claude drafts it with your details), especially:
   - the COPPA notice (who collects what, why, who it is shared with);
   - Google ads and cookies (the AdSense wording in 4.2, with non-personalized ads);
   - how long data is kept (a written schedule with deletion times);
   - parents' rights (see, delete, refuse more collection).
4. Ask them to review the **gift terms**: no cash value; no expiry; refund within 14 days for gifts
   not yet unwrapped; and the **California rule on cashing out balances under $10** (does it apply
   to a gift pass?). Ask whether you need a **Terms page** and what goes in it.
5. Ask them to decide: is Drawesome **child-directed** or **mixed audience** under COPPA? (It changes
   the ad tags and the site's age wording.)
6. Ask them about the **AdSense account type** (individual or organization; 4.2 step 3).

**How you know it worked**

- You have the four operator details written down exactly.
- The lawyer has signed off on the privacy page and the gift terms, or sent changes.
- You have one written answer: child-directed or mixed audience.

**What to send Claude**

- The four operator details (they will be published, so they are fine to send).
- The lawyer's changes or "approved as drafted", and the audience answer. Claude updates the privacy
  page, adds a Terms page if asked, and matches the ad tags to the answer.

---

## 6. Three spectating questions

From `docs/research-2026-11-29-spectating-and-finding-friends.md`. Each needs only a yes or no.

1. **Chat to anonymous watchers.** The `/live` watch page hides chat, but the server still sends
   public-room chat (with names) to every anonymous watcher. Anyone with browser tools can read it.
   No screen uses it. **Keep sending it, or stop?** Suggested default: **stop** until a screen needs
   it.
2. **Parent approval of friend requests.** Today a child accepts friend requests alone, even on a
   parent-made account. **Should a grown-up approve friend requests on parent-made accounts?**
   Suggested default: **yes**, before any "your friend is painting" feature.
3. **Watch seats per visitor.** Each room has 40 watch seats, but one visitor can take them all.
   **Add a per-visitor cap?** Suggested default: **yes** (for example a few seats per visitor).

**How you know it worked:** Claude has your three answers and turns them into a plan.

**What to send Claude:** three answers, for example "1 stop, 2 yes, 3 yes".

---

## 7. Later or optional

None of these block anything this week.

1. **Tools sprint start date.** `docs/retention-tools-2026-11-29.md` proposes about a week:
   steady hand + Shift snapping; tap-to-color on coloring sheets; "Keep going" + "Today's page" on
   the home screen (a daily page all year, which is also the best future ad spot). Send Claude a
   start date.
2. **Older open questions** (answer when you can):
   - Social handles on profiles: on or off?
   - People planning their own events: on or off?
   - A **DMCA designated agent**: register one with the US Copyright Office (protects you for user
     uploads; it does not cover the coloring library).
   - The ~930 third-party character sheets: keep, hide from crawlers, or retire.
   - Wet Wash darker edge: still paused. Resume or drop?
   - AI chat check: approve a short paid eval for the prompt fix for lines like "is anyone else home
     with u rn?"
   - Sketchbook (built, off): add `SKETCHBOOK_CHECK_OPENROUTER_API_KEY=<your OpenRouter key>` to
     `/srv/drawesome/.env` yourself (it is a secret; better not in chat), and approve Claude's short
     paid eval. Only after that eval does Claude set `SKETCHBOOK_ENABLED=true` and restart.
3. **Cloudflare tunnel check.** In Cloudflare Zero Trust, open the tunnel and check there is
   **exactly one connector**, from the VPS address **2.24.121.228**. If you see a second one (the home
   machine), tell Claude.
4. **After 2026-12-06:** the home machine can stop being the fallback. Archive its old production
   folder (Claude can walk you through it).

---

## What is live now

As of 2026-11-30 05:40 UTC, on the VPS:

- **Advent calendar**: 25 pages, the bots' snow day; each door opens at local midnight, Dec 1 to 25.
- **Gift Jam Pass: on sale** ($2.99 a month, $15 a year).
- **Holiday decorations**; the season ends on Dec 31 (local time). Inktober is removed.
- **Built but off:** email (item 2), sketchbook (item 7), the advent ad box (item 4, needs the ids).
- **Backups:** VPS snapshots at 02:15 and 14:15 UTC; the home machine pulls copies at 08:45 and 20:45
  CST into `~/Backups/drawesome` (keeps 14).
- **Home machine:** a stopped fallback until 2026-12-06.

## Where things are

Setup guides:

- `docs/ADS_SETUP.md`: the advent ad box (step 8's build command is out of date; see 4.14 above)
- `docs/GIFT_PASS_SETUP.md`: Gift Jam Pass and Stripe
- `docs/EMAIL_SETUP.md`: email, Resend, DNS records
- `POCKETBASE_SETUP.md`, `RUNNING.md`, `MOVING.md`: accounts, operating, moving machines

Research and plans:

- `docs/ads-readiness-2026-11-26.md`: the ads evaluation, blockers and lawyer questions
- `docs/specs/adsready.md`: the bigger ads plan (more placements, runtime ids; not built yet)
- `docs/research-2026-11-29-spectating-and-finding-friends.md`: spectating and friends (item 6)
- `docs/retention-tools-2026-11-29.md`: the tools sprint (item 7)
- `ROADMAP.md`: overall status
