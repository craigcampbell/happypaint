# Setting up email (Resend)

Drawesome can send two kinds of email through [Resend](https://resend.com):

- a **welcome email**, once, to every grown-up who makes a new account, and
- emails **you write** to one person from `/admin` > **Email**.

It is switched off until you do the steps below. Nothing else on the site depends on it. You do every step
yourself; nobody else needs your passwords or keys.

**Do I need to change hosting?** No. Sending works from the server you have now (and from any server you
move to later): the app just calls Resend over the internet. Your domain stays in Cloudflare.

**What it costs.** Resend's free plan: 100 emails a day, 3,000 a month. Drawesome stops a little before
those numbers on its own (your own emails pause at 95 a day, welcome emails at 98), and `/admin` > Email shows
how many have gone today and this month.

---

## 1. Your Resend account

1. Go to [resend.com](https://resend.com) and sign in (or sign up). The free plan is fine.
2. If you already had an account, check **Settings > Billing** to see which plan you are on. If it is not the
   free plan, tell your developer the plan's daily and monthly numbers (they go in `EMAIL_DAILY_LIMIT` and
   `EMAIL_MONTHLY_LIMIT`).

## 2. Add drawesome.art as a domain

1. In Resend, open **Domains** and press **Add Domain**.
2. Type `drawesome.art`. Pick the region closest to you (for example North Virginia, `us-east-1`).
3. Resend now shows a short list of DNS records (usually three or four): an **MX** record and a **TXT**
   record for `send`, a **TXT** record for `resend._domainkey` (the long one starting `p=`), and maybe a
   **TXT** record for `_dmarc`. Keep this page open.

## 3. Add those records in Cloudflare

Resend may offer to add the records to Cloudflare for you. That is fine; or do it by hand:

1. Log in to Cloudflare, open **drawesome.art**, then **DNS > Records**.
2. For each record Resend shows, press **Add record** and copy across exactly:
   - **Type** (MX or TXT),
   - **Name** (`send`, `resend._domainkey` or `_dmarc`; Cloudflare adds `.drawesome.art` itself),
   - **Content / Value** (copy it with Resend's copy button, it is long),
   - for the MX record, the **Priority** Resend shows (usually 10).
   Leave **Proxy status** as it is (MX and TXT records are always "DNS only").
3. If you already have a `_dmarc` record, keep yours and skip Resend's.
4. These records are only for sending. They do not touch your website, PocketBase or any email you receive.
5. Back in Resend, press **Verify DNS Records**. It can take a few minutes (rarely a few hours). Wait until the
   domain says **Verified**.

## 4. Turn off open and click tracking

Drawesome promises families no tracking pixels and no tracked links.

1. In Resend, open **Domains > drawesome.art** and find the tracking settings (Configuration).
2. Make sure **Open tracking** and **Click tracking** are both **off**.

## 5. Make a sending-only API key

1. In Resend, open **API Keys** and press **Create API Key**.
2. Name: `drawesome-server`. Permission: **Sending access**. Domain: **drawesome.art**.
3. Press **Add**. Resend shows the key **once** (it starts with `re_`). Copy it.

A sending-only key can only send mail as drawesome.art. If it ever leaked, nobody could read your emails or
change your Resend account with it. (The one thing it cannot do is show delivery status inside `/admin`; you
see that in Resend under **Emails**.)

## 6. Put the key in the production settings

On the machine that runs Drawesome, open the production `.env` file (the one next to `docker-compose.yml`)
and add these two lines:

```
EMAIL_ENABLED=true
RESEND_API_KEY=re_paste_your_key_here
```

Optional lines, only if you want something different from the default:

```
# Who the welcome email is from (default: Drawesome <hello@drawesome.art>)
EMAIL_FROM=Drawesome <hello@drawesome.art>
# Who emails you send from /admin, the test email and account notices are from
# (default: Drawesome <admin@drawesome.art>)
EMAIL_FROM_ADMIN=Drawesome <admin@drawesome.art>
# Where replies go (default: your CONTACT_EMAIL)
EMAIL_REPLY_TO=you@example.com
```

There are two senders. Friendly mail (the welcome email) comes from **hello@drawesome.art**. Serious mail
(anything you send from /admin, the test email, and later account notices such as a ban) comes from
**admin@drawesome.art**. You do not need to create either mailbox: Resend can send from any address at a
verified domain. Both must be at `drawesome.art`; to use another verified domain, list it in
`EMAIL_SENDER_DOMAINS` (comma separated). A sender that is not allowed, or that has a line break, quotes, a
comma or a second address in it, switches email off and the Email card says which setting to fix. The Email
card shows which sender each kind of email uses.

Replies go to `CONTACT_EMAIL` unless you set `EMAIL_REPLY_TO`, whichever sender the email came from. Make
sure one of them is an inbox you read.

Then restart the app so it reads the new settings (from RUNNING.md):

```bash
docker compose up -d --no-deps --no-build --wait --wait-timeout 60 app
```

## 7. Send yourself a test

1. Open `drawesome.art/admin`, sign in, and choose the **Email** tab.
2. The pill next to "Email" should say **On**. If it says Off, the line under it says why (for example the key
   is missing).
3. Under **Send a test email to me**, press **Send test email**. It goes to your `CONTACT_EMAIL` (or type
   another address in the box first).
4. Check that inbox. The test comes from the admin sender (admin@drawesome.art) and lists the welcome sender
   too. If it landed in spam, check that the domain shows **Verified** in Resend and that all the
   records from step 3 are in Cloudflare.

That's it. From now on, each new account gets one welcome email within seconds of signing up. Accounts that
already existed before you switched email on do **not** get one (no surprise email to everyone).

## Every day use

- **/admin > Email** shows today's and this month's count against the limits, welcome emails and your own
  emails separately, failures, and the latest emails with who they went to.
- **Send an email to one person**: pick an account (people appear after they sign in while email is on) or
  type an address, write a subject and a message, press **Preview**, check it, then **Send**. Up to three a
  day to the same person.
- To switch email off again, set `EMAIL_ENABLED=false` and restart the app the same way. Nothing else changes.
- If you change Resend plan, put the plan's numbers in `EMAIL_DAILY_LIMIT` and `EMAIL_MONTHLY_LIMIT` in `.env`
  and restart.
- Mailing everyone at once (a newsletter) is not built yet: it needs an unsubscribe link first.

## If the email log cannot be read

Drawesome keeps its email counts and the list of recent emails in `DATA_DIR/email/log.json` (with Docker,
inside the app's data volume). If that file is ever damaged (for example the disk filled up while it was
being written), `/admin` > Email says **Off** with "The email log ... cannot be read". Two things then wait
until you fix it:

- **Sending stops**, because the counts could be wrong and the limits could be passed.
- **Account deletions wait too.** "Delete my data" answers `email_erasure_failed` and asks the person to try
  again, because the damaged file might still name them. (Their row in the list of known accounts is removed
  straight away; only the damaged file is left.)

To fix it:

1. Delete `DATA_DIR/email/log.json`. Do not keep a copy: it can hold the addresses of people who asked to be
   deleted. Leave `accounts.json` where it is.
2. Restart the app (the same command as in step 6).
3. `/admin` > Email shows **On** again with this month's count back at 0. Resend's dashboard still has the
   real numbers; if you are close to the limit, send nothing by hand until the month resets.

Anyone whose deletion was waiting can press "Delete my data" again, and it goes through.
