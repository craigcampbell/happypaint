// What's new (/news): dated, shipped changes, newest first, plus a short "Coming next" list of work
// that is already underway. The words live in src/data/news.js (checked by test/news-data.test.mjs);
// the server renders the same entries as crawlable HTML (server/newsSeo.js).
import { useEffect } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { NEWS_ENTRIES, COMING_NEXT } from "../data/news";
import { groupByMonth, shortNewsDate, validateNews } from "../utils/newsData";
import "./news-page.css";

let checked = false;

function InternalLink({ href, onNavigate, children }) {
  return (
    <a
      className="news-link"
      href={href}
      onClick={(event) => {
        if (!onNavigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onNavigate(href);
      }}
    >
      {children}
    </a>
  );
}

export default function NewsPage({ onNavigate }) {
  const months = groupByMonth(NEWS_ENTRIES);

  useEffect(() => {
    if (import.meta.env.DEV && !checked) {
      checked = true;
      const problems = validateNews(NEWS_ENTRIES, COMING_NEXT);
      if (problems.length) console.warn("[news] src/data/news.js has problems:\n" + problems.join("\n"));
    }
    // The page renders after the route chunk loads, so the browser's own jump to #entry-id has
    // already happened against an empty page: do it once the entries exist.
    // A hash that is not valid percent-encoding (a stray "%") is used as typed: it matches no
    // entry, so the page simply stays at the top.
    const raw = window.location.hash.slice(1);
    let id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch {
      /* not decodable: keep it as typed */
    }
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <div className="site-page field-guide">
      <SiteNav onNavigate={onNavigate} current="/news" />
      <main className="site-page-body news-body">
        <header className="news-header">
          <p className="news-kicker">{"What's new"}</p>
          <h1>Drawesome, changed and changing.</h1>
          <p className="site-lead">{COMING_NEXT.length ? "What we changed, newest first, and the short list of what we're building now." : "What we changed, newest first."}</p>
        </header>

        <div className="news-layout">
          {COMING_NEXT.length > 0 && (
            <aside className="news-coming" aria-labelledby="news-coming-title">
              <h2 id="news-coming-title">Coming next</h2>
              <p className="news-coming-note">Being built now. Plans can change, and we only list work that is already underway.</p>
              <ul>
                {COMING_NEXT.map((item) => (
                  <li key={item.id} id={item.id}>
                    <h3>{item.title}</h3>
                    <p>{item.body}</p>
                  </li>
                ))}
              </ul>
            </aside>
          )}

          <div className="news-list">
            {months.map((month) => (
              <section key={month.key} className="news-month" aria-labelledby={`news-month-${month.key}`}>
                <h2 id={`news-month-${month.key}`}>{month.label}</h2>
                {month.entries.map((entry) => (
                  <article key={entry.id} id={entry.id} className="news-entry">
                    <time dateTime={entry.date}>{shortNewsDate(entry.date)}</time>
                    <div className="news-entry-text">
                      <h3>{entry.title}</h3>
                      <p>{entry.body}</p>
                      {entry.link && (
                        <InternalLink href={entry.link.href} onNavigate={onNavigate}>
                          {entry.link.label} <span aria-hidden="true">→</span>
                        </InternalLink>
                      )}
                    </div>
                  </article>
                ))}
              </section>
            ))}
          </div>
        </div>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
