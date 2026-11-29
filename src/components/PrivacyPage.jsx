// Keep these descriptions aligned with server storage and accountDeletion.js.
import GuideLinks from "./GuideLinks";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { useGiftConfig } from "../utils/giftConfig";

export default function PrivacyPage({ onNavigate }) {
  // Jam Pass gifts: described only while gifts are live (docs/specs/gift.md 10.9).
  const { gifts } = useGiftConfig();
  return (
    <div className="site-page field-guide">
      <SiteNav onNavigate={onNavigate} current="/privacy" />
      <main className="site-page-body guide-body">
        <h1>Privacy</h1>
        <p className="site-lead">
          You can draw and paint together without an account. This page explains what stays in your
          browser, what reaches our servers, and what other people can see.
        </p>

        <GuideLinks current="/privacy" onNavigate={onNavigate} />

        <h2>What we store</h2>
        <ul>
          <li><strong>Guest drawing.</strong> You do not need to provide an email or real name. Rooms assign a session identifier and nickname. A separate random identifier saved in your browser connects guest server saves to this device.</li>
          <li><strong>Art and browser storage.</strong> Drafts, gallery items, brushes and preferences use browser storage. Saved art can also be stored on our server under your device identifier or account. Shared canvas history is stored so later visitors can see the drawing.</li>
          <li><strong>Optional accounts.</strong> Signing in stores account details such as your email, name and account identifier, and connects features such as gallery sync, room ownership and optional Jam Pass billing.</li>
          <li><strong>Art postcards.</strong> Your device creates the postcard image and note. You choose the app or email recipient when you share it. Drawesome does not collect a mailing list for postcards.</li>
          <li><strong>Emails from Drawesome.</strong> We send email through <a href="https://resend.com/legal/privacy-policy" target="_blank" rel="noreferrer">Resend</a>, our email provider. When a grown-up creates an account, we send one welcome email to the account&apos;s email address with the sign-up details, and the team may sometimes write to an account holder directly. Kids painting without an account never get email from us. Our emails have no tracking pixels or tracked links. We keep a record of each email we send (the address, the account it belongs to, the subject, when it was sent and whether Resend accepted it for delivery, plus its latest delivery status if the team checks it) for up to 90 days, plus the email address and name of accounts that signed in while email is on, so the team can write to them; that list drops an account after 180 days without a sign-in. Resend keeps its own delivery records under its privacy policy.</li>
          <li><strong>Contacting us.</strong> You can write to the team without a Drawesome account. If you use the site inbox, we keep your topic, message, and optional reply address for up to 90 days. If you send from your email app, the team receives your message and sender address by email.</li>
          <li><strong>AI coloring pages.</strong> When a Jam Pass member requests a page, Drawesome sends the scene description through OpenRouter to check it and generate an image. A second check reviews the image before you see it. Leave names, contact details and other personal information out of descriptions. Drawesome stores the outline and any finished versions the owner saves in their private coloring book. The book stays with the account after the room closes. Drawesome tracks the owner’s monthly allowance and saves no copy of the original scene description. Site moderators can inspect private previews. Removing an outline also removes its saved versions and takes the outline off any shared canvases using it. See <a href="https://openrouter.ai/privacy/" target="_blank" rel="noreferrer">OpenRouter’s privacy policy</a> for how it handles requests.</li>
          <li><strong>My sketchbook, when available.</strong> A signed-in person can keep a sketchbook of pictures: saved Drawesome art and photos of drawings on paper. Every page is private until its owner makes it public. Uploaded photos are re-saved on the phone and again on our server without location, camera or other hidden data, and the original file is never kept. Before a page can be public, its picture, title and caption, and the sketchbook’s name and title, are sent through OpenRouter to an AI service (with no data collection and zero data retention required by the request) to check for people, personal details and unsafe content. A picture the check flags as seriously unsafe is shown to a Drawesome moderator. Pages and their pictures are kept until the owner deletes them or the account is deleted; a report about a public page keeps a small copy of that page for moderators. We also keep a one-way record of check counts per account per day, without the account id, the name or the picture.</li>
          <li><strong>Friends.</strong> If you set up Friends, we store the nickname you choose, your friend code, requests, accepted connections and shared room codes. People you exchange requests with can see your friend nickname and code. Account deletion removes your friend profile and connections.</li>
          <li><strong>Chat and reports.</strong> Room chat history is stored with nicknames and messages; moderation logs also include an account identifier when signed in. Reports may keep the reported reason, reporter nickname and recent chat, including shared doodle images, for moderator review. Moderators can read chat in every room, including private rooms. Chat is checked by automated tools, including an AI service: to check a message, we send it and up to twelve earlier messages from the last half hour, without saying who wrote them and without account details, through OpenRouter to an AI service that is set not to keep them or learn from them. If that service is unavailable, our word filters still check every message. Messages refused for personal information are not stored. Chat logs and reported messages are kept for up to 90 days, or longer when the law requires us to preserve them.</li>
          <li><strong>Usage statistics.</strong> We keep totals and records of drawing sessions: rooms visited, session times, drawing and chat counts, brushes and saves. These can include a guest nickname or account identifier, country when available, language, time zone, device type, input type and approximate screen size. Administrators use these records to understand use and performance. Network addresses are also used for connection security and abuse limits; raw network addresses are not saved in these usage statistics.</li>
          <li><strong>Website analytics.</strong> Drawesome uses Google Analytics to count page views and learn which pages people use. It sets cookies in your browser and sends Google the page address, a random browser identifier, and browser and device details. Google uses your network address to estimate your country and city; Google says Analytics does not store network addresses. Our site tells Google Analytics not to use Google signals or ad personalization, and we do not use it for advertising. {gifts ? "Pages for planned events and gifts never load it." : "Pages for planned events never load it."} To stop it in a browser, open any Drawesome page once with <code>?ga=off</code> added to the address (<code>?ga=on</code> turns it back on). Our network provider, Cloudflare, also counts visits for us without cookies. See <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noreferrer">how Google uses information from sites that use its services</a>.</li>
          <li><strong>Jam Pass billing, when available.</strong> Stripe handles checkout and card details. Drawesome keeps billing identifiers, subscription status, payment period information and the time and version of the adult purchase confirmation. If cancellation needs to be retried, the necessary identifiers remain until it succeeds. A one-way account marker is retained temporarily to prevent old payment events from restoring a deleted account&apos;s billing link.</li>
          {gifts ? <li><strong>Jam Pass gifts, when available.</strong> Stripe handles gift checkout and card details. For each gift Drawesome keeps the plan, the price, when it was bought and unwrapped, a one-way fingerprint of the code and of the Stripe payment (not the payment details), the buyer’s account, an encrypted copy of the code so the buyer can see it again, and the optional To, From and message the buyer writes. The note and the encrypted code are deleted when the gift is unwrapped. The buyer never sees who unwrapped a gift. The account that unwraps a gift keeps a record of its gift time and its adult confirmation. If the buyer deletes their account, a gift that hasn’t been unwrapped still works for its recipient, but the buyer’s link, note and encrypted code are erased. If the recipient deletes their account, their gift time is removed. Gift pages never load Google Analytics. The code is kept out of page addresses, so it is not sent to us or to analytics when a page loads; it is sent to our server only to check or unwrap the gift, and is never stored or logged in readable form.</li> : null}
          <li><strong>Advertising, when enabled.</strong> Free spaces may request ads from Google Ad Manager. These requests are marked as child-directed, under-age-of-consent and non-personalized, with restricted data processing. The ad script is not loaded when ad placements are unconfigured.</li>
        </ul>

        <p>Only the owner can open their coloring book. When they use an outline in their private Art Jam, signed-in painters in that room can see and color it together. Downloads and printed copies stay with the person who made them.</p>

        <h2>What other people can see</h2>
        <p>
          Public-room previews can show artwork, nicknames and chat. Art you post on the Fridge Wall
          is public. Private rooms are excluded from public previews, but people with the room link
          or code can attempt to join. Share invitations only with people you intend to invite, and
          avoid putting personal information in drawings, nicknames or chat. Sharing a picture to X
          or Instagram happens in your browser: Drawesome hands the picture or link to the app you
          pick, does not post for you and never receives your social account. Other sites make their
          own preview of a shared Wall link and may keep it after you unpublish.
        </p>
        <p>
          A sketchbook page is seen only by its owner until the owner makes it public. Public
          pages, the sketchbook name and title can be seen by anyone with the sketchbook link; they
          are not listed on Drawesome or shown to search engines, and sketchbooks have no comments,
          followers or messages. Making a page private again takes it down at once.
        </p>
        <p>
          Chat in every room is checked by automated tools, including an AI service, and moderators
          can review reports and chat logs. Automated checks can miss harmful content. Private rooms
          do not have the same automated drawing moderation as public rooms.
        </p>
        <p>
          Paint bots are part of Drawesome&apos;s own server. They use no AI service and send nothing to
          third parties. Their doodles are stored with the room like any other drawing. A Messy Bots
          practice room opened without an account stores a one-way code derived from your
          device&apos;s random Drawesome id, only to recognise the same device again; it is deleted
          with the room. What you draw or type in that room is stored with the room like in any
          other room, can be seen by Drawesome&apos;s moderators, and is deleted when the room
          expires after it has gone unused (twelve hours at the shortest). Drawing on the homepage
          poster is not uploaded or saved.
        </p>

        <h2>How records are kept</h2>
        <p>
          Leaving a room does not erase its canvas or chat. Chat buffers, moderation logs and usage
          records have storage limits. Moderation chat logs keep each message for up to 90 days; the
          recent chat shown in a room stays with the room. Active-room history, report copies
          and usage statistics can remain after a session ends.
        </p>

        <h2>Our approach</h2>
        <ul>
          <li>No behavioral ad targeting and no selling personal data.</li>
          <li>No paid coins, cash tips, or child-facing purchases. Jam Pass is an optional adult-owned subscription.</li>
          <li>No public people-search, you find <em>rooms</em>, not individual kids.</li>
        </ul>

        <h2>Deleting data</h2>
        <p>
          The Account panel&apos;s deletion control is free. Without a signed-in account, it runs
          local cleanup for drafts, gallery items and other app stores in this browser. It does
          not delete guest saves from the server or erase content already shared with a room.
          Some browser identifiers and preferences may remain; your browser&apos;s site-data
          controls can clear those too.
        </p>
        <p>
          When signed in, the same control also requests cloud account deletion and cleanup of
          account-owned server saves and wall posts, identifiable account-linked chat, our records of
          emails sent to the account, and account links in usage records. It also deletes your private coloring book, including saved versions, and your sketchbook with every page and picture (its name cannot be taken by anyone else afterwards), and cancels your Jam Pass subscription or queues a retry.
          If cloud deletion cannot complete, the Account panel asks you to sign in and retry.
        </p>
        <p>
          This is not a complete erase of everything you have shared. Shared canvas strokes,
          some older chat and moderation-report copies, and usage totals can remain. A local
          deletion receipt does not schedule a later server purge. Files other people have
          downloaded are outside this deletion process.
        </p>

        <h2>Questions and reports</h2>
        <ul>
          <li>Use a room or gallery post&apos;s report control to flag inappropriate content.</li>
          <li>For questions about privacy or stored shared content, <a href="/contact?topic=privacy">send a privacy request to the team</a>. Keep payment details and other sensitive information out of room chat.</li>
        </ul>

        <div className="site-page-actions">
          <button type="button" className="primary-action" onClick={() => onNavigate("/studio")}>🎨 Start painting</button>
          <button type="button" onClick={() => onNavigate("/about")}>About Drawesome</button>
        </div>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
