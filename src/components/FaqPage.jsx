// Safety & FAQ, a plain-language page parents and kids can read to understand
// exactly how Drawesome keeps rooms kind, what data we keep, and how to get help.
// Written to match how the app actually works today (not aspirational).
import GuideLinks from "./GuideLinks";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { useGiftConfig } from "../utils/giftConfig";

function QA({ q, children }) {
  return (
    <details className="faq-item">
      <summary>{q}</summary>
      <div className="faq-answer">{children}</div>
    </details>
  );
}

export default function FaqPage({ onNavigate }) {
  // Jam Pass gifts: the answer shows while gifts are switched on, and says a gift can be bought only while
  // buying is open (`purchases`); while sales are paused it says so and how to unwrap a code (UX3-1).
  const { gifts } = useGiftConfig();
  return (
    <div className="site-page field-guide">
      <SiteNav onNavigate={onNavigate} current="/faq" />
      <main className="site-page-body guide-body">
        <h1>Common questions</h1>
        <p className="site-lead">
          Find out who can join your canvas, how to keep a drawing, and where to get help if something goes wrong in a room.
        </p>

        <GuideLinks current="/faq" onNavigate={onNavigate} />

        <QA q="Is Drawesome safe for my kid?">
          <p>
            <strong>Public rooms</strong> have moderation tools.
            Chat is checked in every room and contact details are blocked in chat; drawings are scanned for inappropriate images when a capable
            device is present, hosts can mute / remove / hide, and anyone can report with one tap.
          </p>
          <p>These tools can miss harmful content. For younger artists, start in a private room with people you know and an adult present.</p>
          <p>
            <strong>Private rooms</strong>, the ones you make by sharing a short code, are meant for people
            you already know. Chat in private rooms is checked the same way as everywhere else. Private rooms are unlisted,
            and a forwarded link or code lets someone else try to enter. Keep invitations with people you trust.
          </p>
        </QA>

        <QA q="Is chat checked?">
          <p>Yes, in every room. Each message is checked by automated tools, including an AI service, before anyone else sees it; if the AI service is unavailable, word filters keep checking. Moderators can read chat. Messages with personal information, contact details, hate or bullying are not sent. Checks can miss things, so please report anything that worries you.</p>
        </QA>

        <QA q="Who can see a public room?">
          <p>Anyone can join a public room. Its artwork, chat, and display names can also appear in public room previews. Use a nickname and do not share personal details in drawings or chat. Private rooms do not allow the public spectator connection.</p>
        </QA>

        <QA q="Who are Pip, Fern, Momo and Zed?">
          <p>They are Drawesome’s paint bots: computer helpers, not people. On the homepage they run a scripted demo: they color the poster, paint a marker Mona Lisa and color two of our coloring pages. A host can invite them to doodle in a private room, and they play the Messy Bots game. Their names always end in “the bot”. They never chat, and they are never counted as painters. To paint with other people, choose <strong>Join an Art Jam</strong>.</p>
        </QA>

        <QA q="What is Messy Bots?">
          <p>A one-minute clean-up game. Two paint bots scribble on the empty space in your room and you rub the mess out with the eraser before time runs out. A helper bot cleans up too. When the round ends, the mess is gone and anything you rubbed out comes back. You can play on your own without an account from the Play Messy Bots page.</p>
        </QA>

        <QA q="Can I email a drawing?">
          <p>Download your drawing and attach the image to an email. In a private Art Jam hosted by a Jam Pass member, you can also turn the canvas into an art postcard with a personal note. <a href="/jam-pass">Explore Jam Pass</a>.</p>
        </QA>

        {gifts && !gifts.redeemOnly ? (
          <QA q="Can I give Jam Pass as a gift?">
            {gifts.purchases === true ? (
              <p>
                Yes. A grown-up with a Drawesome account can buy 1 month or 1 year of Jam Pass as a gift on
                the <a href="/gift/buy" onClick={(e) => { e.preventDefault(); onNavigate("/gift/buy"); }}>gift page</a>. You get a code, a link and a card you can share or print; Drawesome doesn’t send any email.
                The person you give it to opens the link (or goes to drawesome.art/gift and types the code) and unwraps it with their own grown-up account.
                A gift doesn’t renew and nothing is charged when it ends. If they already have a Jam Pass subscription, the gift waits and starts when their subscription ends.
                Codes don’t expire and have no cash value. You can see whether your gifts have been unwrapped in My studio.
              </p>
            ) : (
              <p>
                Gifts aren’t on sale right now. If someone gave you a Jam Pass gift, open the link they sent (or go to drawesome.art/gift and type the code) and unwrap it with your own grown-up account.
                Codes don’t expire, so a gift you were given still works.
              </p>
            )}
          </QA>
        ) : null}

        <QA q="Do you need an account?">
          <p>
            You can draw solo or join a public canvas as a guest. On a site with accounts enabled, sign in to use friend lists and invite-only rooms or sync your gallery across devices. A Messy Bots practice room opened without an account is single-player: only the device that opened it can enter it.
          </p>
        </QA>

        <QA q="How old should you be?">
          <p>
            Drawesome is made for kids and teens. If you’re a younger kid, please make sure a parent or
            guardian is okay with you drawing online with others. Grown-ups: you know your kid best, the
            <a href="/privacy" onClick={(e) => { e.preventDefault(); onNavigate("/privacy"); }}> Privacy page</a> lists
            exactly what we store.
          </p>
        </QA>

        <QA q="What information do you collect, and can I delete it?">
          <p>
            Settings and drafts can live on your device. Shared-room drawings and chat, server-saved art,
            and public Wall posts also use server storage, including when you are signed out. The Account
            panel offers deletion options. See the <a href="/privacy" onClick={(e) => { e.preventDefault(); onNavigate("/privacy"); }}>Privacy page</a> for storage and deletion details.
          </p>
        </QA>

        <QA q="How do I report something bad?">
          <p>
            Use the <strong>Report</strong> control in the room. A successful submission sends your concern
            for review and shows a confirmation. This does not guarantee an immediate response; leave the
            room and tell a trusted adult if something feels wrong.
          </p>
        </QA>

        <QA q="Someone is bugging me, can I block them?">
          <p>
            Yes. You can hide a specific person’s chat and cursor just for you, without waiting for a host.
            Room hosts can also mute or remove someone for everyone.
          </p>
        </QA>

        <QA q="How do I share my sketchbook?">
          <p>Where sketchbooks are available, sign in and open <strong>My studio → My sketchbook</strong>. Make a page public, then tap <strong>Share</strong> to copy your link, use your phone’s share button, or save a QR code. Your link looks like <code>drawesome.art/ist?=your_sketchbook_name</code>. Only public pages show, and you can make a page private again any time.</p>
        </QA>

        <QA q="Why can’t my page be public?">
          <p>Before a page is public, a computer check looks at the picture, its title and caption. It says no to photos of people, personal details (a name, school, address or phone number) and anything unsafe, and to pictures that aren’t drawings or paintings. Photograph just the paper, and keep names and places out of titles. If a page was turned down by mistake, ask a grown-up to <a href="/contact">contact us</a>.</p>
        </QA>

        <QA q="What are the rules? (Be kind!)">
          <ul>
            <li>Be friendly, you’re drawing <em>with</em> people, not at them.</li>
            <li>No mean, gross, scary, or grown-up content.</li>
            <li>Never share your real name, address, school, phone, or socials, and don’t ask others for theirs.</li>
            <li>Don’t wreck other people’s art on purpose.</li>
            <li>If something feels wrong, tell a grown-up and use Report.</li>
          </ul>
        </QA>

        <QA q="Who runs Drawesome? How do I reach you?">
          <p>
            Use Report in the room to flag a drawing or chat message. For a question, a privacy request,
            or a concern you’d like to discuss privately, <a href="/contact">send a message to the Drawesome team</a>.
          </p>
        </QA>

        <div className="site-page-actions">
          <button type="button" className="primary-action" onClick={() => onNavigate("/studio")}>🎨 Start painting</button>
          <button type="button" onClick={() => onNavigate("/safety")}>Safety</button>
          <button type="button" onClick={() => onNavigate("/privacy")}>Privacy</button>
          <button type="button" onClick={() => onNavigate("/about")}>About</button>
        </div>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
