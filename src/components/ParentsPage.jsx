// The parents & teachers page: one honest, plain-language landing spot for the
// grown-up deciding whether Drawesome is okay for their kid or their class.
// Everything stated here reflects SHIPPED behavior, if a claim stops being
// true in code, fix the code or fix this page in the same change.

import GuideLinks from "./GuideLinks";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { isCloudConfigured } from "../utils/auth";
import { createInviteCode } from "../utils/social";

const PILLARS = [
  {
    icon: "🛡️",
    title: "Moderation and adult supervision",
    body: "Every chat message, in every room, is checked by automated tools, including an AI service, before other people see it, and moderators can read chat. If the AI service is unavailable, word filters keep checking. Contact details are blocked in chat, in every room. Image scanning runs when a capable participant's device is available, so it is not guaranteed in every session. Filters can miss things. Hosts have moderation tools, and anyone can report a concern.",
  },
  {
    icon: "🔒",
    title: "Room codes are invitations",
    body: "A private room is not listed in public room discovery. The link or code can be forwarded, so other people may try to enter. Share it only with people you know, and stay in the room with younger artists.",
  },
  {
    icon: "🙈",
    title: "Know what is public",
    body: "Public-room artwork, chat, and display names can appear in public room previews. Private rooms do not allow the public spectator connection. Use a nickname and keep real names, school names, contact details, and personal photos out of shared art and chat.",
  },
  {
    icon: "👤",
    title: "Guest drawing and friend codes",
    body: "Kids can draw as guests. Signed-in artists can exchange an exact friend code and accept a request to draw together. Younger artists should use a guardian-managed account and share their code with people they know.",
  },
  {
    icon: "📒",
    title: "Sketchbooks start private",
    body: "Where sketchbooks are available, a signed-in artist can keep a sketchbook of drawings, including photos of paper drawings. Photos are re-saved without location or camera data. Every page is private until the artist makes it public, after a one-time \"13 or older, or a grown-up said yes\" confirmation and an automated check that refuses photos of people, personal details and unsafe pictures. Public pages are shared by link only: no search engines, comments or followers. Talk with your child before they make pages public.",
  },
  {
    icon: "🤖",
    title: "Bots are labelled",
    body: "Drawesome's four paint bots are computer programs. Each is labelled as a bot wherever it appears (its name ends in \"the bot\"), cannot chat or contact anyone, and is never counted as a person in a room. A room host can send them home at any time, and in a private room so can anyone in the room. Anything you draw on the homepage poster stays on your device and disappears when you leave the page.",
  },
  {
    icon: "🚫",
    title: "Free Art Jams, optional Jam Pass",
    body: "Public rooms are free to join as a guest. Drops are play money, with no paid coins or cash tips. Free spaces may display contextual ads. An adult can buy a Jam Pass to host ad-free Art Jams, make coloring pages and turn shared drawings into art postcards.",
  },
  {
    icon: "🧽",
    title: "Understand what gets saved",
    body: "Drawings and settings can be saved on the device; shared rooms and published wall posts also use server storage. Optional accounts add gallery sync. The Privacy page explains storage, retention, and deletion choices. Download art you want to keep before clearing browser data.",
  },
];

const CLASSROOM = [
  ["1", "Create a fresh room below. Try one brush stroke and check that the drawing tools work on the devices you plan to use."],
  ["2", "Choose Invite friends inside the studio and share the link or code with your group. On a site with accounts, participants sign in to enter an invite-only room. The one exception is a Messy Bots practice room, which is single-player and opens only on the device that created it. Check access on a student device first."],
  ["3", "Check the Host controls before inviting your group: you can lock the canvas, mute or remove a painter, and clear the canvas. On sites without accounts, the first painter in the room is its guest host; if they leave, the role goes to the next painter who joins, so stay in the room while your group paints."],
  ["4", "Set a short timer, choose one activity below, and agree to add to one another's art kindly. At the end, use the studio's download/export tools to keep a copy. Posting to the public Wall is optional."],
];

const ACTIVITIES = [
  {
    title: "Build a creature together",
    time: "10 minutes · pairs or small groups",
    steps: "One artist draws a body. A partner adds feet, then you take turns adding a face, a habitat, and something surprising. Give your creature a made-up name.",
    reflection: "Talk about it: how did your partner's ideas change your drawing?",
  },
  {
    title: "Color scavenger hunt",
    time: "10 minutes · families or clubs",
    steps: "Choose three colors. Each person draws something imaginary or everyday using only those colors, in a different corner of the shared canvas. Add a path connecting your drawings.",
    reflection: "Talk about it: where did you use the same color in different ways?",
  },
  {
    title: "Tell a three-part story",
    time: "15 minutes · reading or writing warm-up",
    steps: "Draw three boxes across the canvas: a beginning, a problem, and an ending. Take turns filling the boxes with pictures, then retell the story together. Use invented characters and places.",
    reflection: "Talk about it: what detail makes the ending connect to the beginning?",
  },
];

export default function ParentsPage({ onNavigate }) {
  return (
    <div className="site-page field-guide">
      <SiteNav onNavigate={onNavigate} current="/parents" />
      <main className="site-page-body guide-body parents-page">
        <header className="parents-hero">
          <p className="eyebrow">For the grown-ups</p>
          <h1>Draw together at home or in class</h1>
          <p className="site-lead">
            Make one drawing together in your browser. Start with a short, adult-led session,
            invite people you know, and try one of the activities below. {isCloudConfigured ? "Guests can join public canvases. Everyone signs in for a private activity room." : "Your group can enter a private activity room by code as guests."}
          </p>
          <div className="site-page-actions">
            <button type="button" className="primary-action" onClick={() => onNavigate(`/join/${createInviteCode()}`)}>Create an activity room →</button>
            <a href="#activities">See the activities</a>
          </div>
        </header>

        <GuideLinks current="/parents" onNavigate={onNavigate} />

        <section className="safety-grid" aria-label="How safety works">
          {PILLARS.map((item) => (
            <article key={item.title} className="safety-card">
              <span className="safety-icon" aria-hidden="true">{item.icon}</span>
              <h2>{item.title}</h2>
              <p>{item.body}</p>
            </article>
          ))}
        </section>

        <section className="parents-ages">
          <h2>Ages</h2>
          <p>
            Artists aged <strong>13 and up</strong> can create their own accounts when accounts are available.
            A parent or guardian can set one up for a younger child. Start a family or class session
            in a private room with an adult present. Read the privacy and safety information before using it with students.
          </p>
        </section>

        <section className="parents-classroom">
          <h2>Set up your first group drawing session</h2>
          <ol className="parents-steps">
            {CLASSROOM.map(([n, step]) => (
              <li key={n}>
                <span className="parents-step-num" aria-hidden="true">{n}</span>
                <p>{step}</p>
              </li>
            ))}
          </ol>
          <p className="parents-note">
            Start with a small group. For a larger class, give each group its own room code.
          </p>
        </section>

        <section className="parents-activities" id="activities" aria-labelledby="parents-activities-title">
          <h2 id="parents-activities-title">Three activities you can try today</h2>
          <p>All three use the shared canvas and brushes in a free room.</p>
          <div className="parents-activity-grid">
            {ACTIVITIES.map((activity) => (
              <article className="parents-activity-card" key={activity.title}>
                <p className="parents-activity-time">{activity.time}</p>
                <h3>{activity.title}</h3>
                <p>{activity.steps}</p>
                <p><strong>{activity.reflection}</strong></p>
              </article>
            ))}
          </div>
          <div className="site-page-actions">
            <button type="button" className="primary-action" onClick={() => onNavigate(`/join/${createInviteCode()}`)}>Try an activity together →</button>
          </div>
          <p className="parents-note"><a href="/contact">Tell us how the activity went</a> and what got in the way. Please leave out student names and personal details.</p>
        </section>

        <section className="parents-contact">
          <h2>Questions or concerns</h2>
          <p>
            Use the report control in a room or on a gallery post to send a concern for review.
            For other concerns, <a href="/contact?topic=safety">contact the team</a>. See also our{" "}
            <a
              href="/privacy"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onNavigate("/privacy");
              }}
            >
              privacy page
            </a>{" "}
            and the{" "}
            <a
              href="/faq"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onNavigate("/faq");
              }}
            >
              safety FAQ
            </a>
            .
          </p>
        </section>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
