import { STRUCTURE, RULES, HEALTH } from '@/lib/rules-config';
import { BUDGET } from '@/lib/budget';
import { CREATIVE } from '@/lib/creatives';
import { HISTORY_DAYS } from '@/lib/sync';

export const dynamic = 'force-dynamic';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const up = (r: number) => `${Math.round((r - 1) * 100)}%`;
const down = (r: number) => `${Math.round((1 - r) * 100)}%`;

const SECTIONS = [
  ['start', 'Your daily routine'],
  ['brief', 'Daily brief'],
  ['overview', 'Overview and health score'],
  ['accounts', 'Choosing which accounts to monitor'],
  ['alerts', 'Alerts'],
  ['alert-types', 'Every alert, explained'],
  ['account', 'Account page'],
  ['budget', 'Budget moves'],
  ['creatives', 'Creatives'],
  ['tracking', 'Tracking health'],
  ['claude', 'How Claude is used'],
  ['skills', 'Skills'],
  ['sync', 'Syncing and data'],
  ['access', 'Sign-in and access'],
  ['faq', 'Common questions'],
] as const;

const ALERTS: { key: string; sev: string; when: string; first: string }[] = [
  { key: 'Account status', sev: 'Critical', when: 'Meta marks the account disabled, unpaid, in review, or closed, and it spent in the last 10 days.', first: 'Fix billing (Billing & payments) or appeal (Account Quality). Nothing in the account delivers until then.' },
  { key: 'Pixel not firing', sev: 'Critical', when: `The pixel the live ads use has received no event at all for ${RULES.pixel_stale.hours}+ hours. Other pixels on the account are ignored.`, first: 'The alert already shows when Events Manager last received each event. Check whether the site or checkout changed and the pixel/CAPI is still installed.' },
  { key: 'CRM lead statuses stopped', sev: 'High', when: `An ad set optimises for conversion leads, but its CRM dataset has received no lead status (Qualified, Converted, Bad) for ${RULES.crm_feed_stale.hours / 24}+ days.`, first: 'Check the CRM → Meta sync or the last manual upload. Meta needs these statuses to learn which leads are good.' },
  { key: 'Learning limited', sev: 'Medium', when: "Meta itself marks the ad set as 'Learning limited': not enough results to finish learning.", first: 'CBO: fewer ad sets in the campaign. ABO: raise this ad set\'s budget or merge it with a similar one.' },
  { key: 'Too many ad sets', sev: 'Medium', when: `${STRUCTURE.fragmented.minAdsets}+ ad sets with the same goal in one campaign average under ${STRUCTURE.fragmented.resultsPerAdset} results a week each. Works for CBO and ABO.`, first: 'Merge into fewer ad sets so each has more results to learn from.' },
  { key: 'CBO budget in one ad set', sev: 'Low', when: `In a campaign-budget (CBO) campaign with ${STRUCTURE.cboConcentration.minAdsets}+ ad sets, one gets ${Math.round(STRUCTURE.cboConcentration.share * 100)}%+ of the spend.`, first: 'Switch off the ad sets that barely deliver, or move them to their own campaign.' },
  { key: 'Budget too thin to learn', sev: 'Low', when: `At the campaign's current cost per result, the budget buys fewer than ${STRUCTURE.thinBudget.resultsPerWeek} results a week per ad set (ABO: the ad set's own budget; CBO: campaign budget ÷ ad sets).`, first: 'Raise the budget or run fewer ad sets.' },
  { key: 'Cost/bid cap holding back delivery', sev: 'Medium', when: `An ABO ad set on a cost cap, bid cap or minimum ROAS spends under ${Math.round(STRUCTURE.capUnderdelivery.spendShare * 100)}% of its budget over 3 days.`, first: 'Raise the cap or switch to highest volume.' },
  { key: 'Audience too small', sev: 'Medium', when: `Meta estimates the ad set can reach fewer than ${STRUCTURE.narrowAudience.maxPeople.toLocaleString('en-US')} people.`, first: 'Widen the radius, ages or interests, or turn on Advantage+ audience.' },
  { key: 'Targets travellers only', sev: 'Low', when: "Location is set to 'people travelling in this location' only, which leaves out residents.", first: "Switch to 'people who live in or were recently in this location'." },
  { key: 'Ad sets targeting the same people', sev: 'Low', when: `Ad sets with the same goal share ${Math.round(STRUCTURE.overlap.share * 100)}%+ of their area, ages and genders (e.g. branch radius circles that overlap). Judged from targeting; Meta's exact overlap % is only in Ads Manager.`, first: 'Merge them, give them distinct areas, or exclude one audience from the other. They split learning; they do not bid against each other.' },
  { key: 'Conversion event drop', sev: 'High', when: `The pixel's purchase/lead events per day fall to ${pct(RULES.pixel_event_drop.ratio)} or less of the week before (from at least ${RULES.pixel_event_drop.minDaily}/day) while page views stay at ${pct(RULES.pixel_event_drop.trafficHeld)}+.`, first: 'Test the checkout or lead form; something on the site likely removed the event.' },
  { key: 'Conversion rate collapse', sev: 'High', when: `Only when the main result comes from the website (pixel or Conversions API). Results per link click from ads fall to ${pct(RULES.conversion_rate_drop.ratio)} or less of the week before while clicks hold at ${pct(RULES.conversion_rate_drop.clicksHeld)}+.`, first: 'Check tracking and the ordering flow before touching the ads.' },
  { key: 'Meta vs orders gap', sev: 'High', when: `Real orders hold but the share of them Meta records halves. Needs order data sent in (see Tracking).`, first: 'Treat as a tracking break; demand did not fall.' },
  { key: 'Zero results', sev: 'High', when: `A campaign spent ${RULES.zero_results.cpaMultiple}× its normal (or target) cost per result in the last 7 days with no results, after converting the week before.`, first: 'Check tracking and the landing page first, then the campaign.' },
  { key: 'CPA spike', sev: 'Medium / High', when: `A campaign's cost per result over the last 7 days is ${up(RULES.cpa_spike.ratio)}+ above the 7 days before (High at ${up(RULES.cpa_spike.highRatio)}+), or ${up(RULES.cpa_spike.targetRatio)}+ above the account's target. Dropped to Low if it is only back to its ${HISTORY_DAYS}-day normal.`, first: 'Open the alert and read Claude’s diagnosis; it says which ads moved.' },
  { key: 'ROAS drop', sev: 'Medium / High', when: `Return on ad spend over 3 days is ${down(RULES.roas_drop.ratio)}+ below the week before (High at ${down(RULES.roas_drop.highRatio)}+). Only where revenue is tracked.`, first: 'Check whether order value or order count fell.' },
  { key: 'Ads lost their spend', sev: 'Medium', when: `A live ad got ${RULES.starved_winner.minResults}+ results at a cost within ${RULES.starved_winner.costTolerance}× what its ad set paid per result (last week or now, whichever is higher), then Meta cut its spend by ${Math.round(RULES.starved_winner.spendDrop * 100)}%+ (week on week, or in the last 3 days vs earlier in the week).`, first: 'Duplicate the starved ads and the current winners into a new ad set with equal budget for 5–7 days; scale whichever keeps cost per result lowest.' },
  { key: 'Creative fatigue', sev: 'Medium', when: `An ad's click-through rate is down ${down(RULES.ctr_fatigue.ratio)}+ against the week before, on campaigns that buy clicks or conversions.`, first: 'Rotate in a new version of the ad (see Creatives: Refresh).' },
  { key: 'High frequency', sev: 'Medium / High', when: `An ad set's 7-day frequency is ${RULES.high_frequency.medium}+ (High at ${RULES.high_frequency.high}+). Not raised for reach or awareness campaigns.`, first: 'Add new creative or widen the audience.' },
  { key: 'Disapproved ad', sev: 'High / Medium', when: 'An ad in a live campaign and ad set is disapproved (High) or has delivery issues (Medium).', first: 'Read Meta’s feedback in the alert, fix the ad, or request a review.' },
  { key: 'Under-delivering', sev: 'Low / Medium', when: `A live campaign spent under ${pct(RULES.underpacing.ratio)} of its daily budget yesterday.`, first: 'Check bid caps, audience size and ad approvals.' },
  { key: 'Over-spending', sev: 'Low', when: `A campaign spent over ${pct(RULES.overpacing.ratio)} of its daily budget yesterday. Meta can do this on single days.`, first: 'Only act if it repeats.' },
  { key: 'Spend spike', sev: 'Medium', when: `The account spent ${RULES.spend_spike.ratio}× its normal daily amount yesterday.`, first: 'Check for budget edits or new campaigns, and whether results rose too.' },
];

export default function Help() {
  return (
    <div className="help">
      <nav className="help-toc" aria-label="Help sections">
        <p className="help-toc-h">On this page</p>
        {SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
      </nav>

      <article className="help-body">
        <h1>How to use tossdown ads</h1>
        <p className="lede">
          tossdown ads watches every active Meta ad account, spots problems with fixed rules, and uses Claude to explain each problem and say what to do.
          This page covers every screen and every number it shows.
        </p>

        <section id="start">
          <h2>Your daily routine</h2>
          <ol>
            <li><b>Daily brief</b>: read the headline and do the three actions at the top.</li>
            <li><b>Alerts</b>: work down the list from Critical. Open each one, read what's wrong and what to do (and Claude's diagnosis), make the change in Meta, then <b>Resolve</b> with a short note of what you changed.</li>
            <li><b>Overview</b>: check the accounts at the top (weakest first). Click one for its budget moves and creatives.</li>
            <li><b>Tracking</b>: anything marked Broken or Check comes before any optimisation, because the numbers in that account can't be trusted until it is fixed.</li>
          </ol>
          <p>Only <b>active accounts</b> appear on the brief, alerts and tracking screens: accounts that spent anything in the last 7 days. Others are under <b>All accounts</b> on the Overview.</p>
        </section>

        <section id="overview">
          <h2>Overview and health score</h2>
          <p>One row per account, weakest first.</p>
          <ul>
            <li><b>Health</b>: judged on the account's main goal, this week (last 7 complete days). All numbers are in <code>lib/rules-config.ts</code> → <code>HEALTH</code>.
              <ul>
                <li><b>First, can it run and can we trust it?</b> If not, it gets a state instead of a number: <b>Can't run</b> (unpaid or disabled), <b>Tracking broken</b> (the pixel or CRM feed it optimises on stopped or dropped, so results can't be trusted), or <b>Too early to tell</b> (too little spend this week, or fewer than {HEALTH.minNormalUnits} results in its history).</li>
                <li><b>Then a score out of 100</b>, compared with the account's <b>own normal</b>: the {HEALTH.normalDays} days before this week. A steady but poor account is not "Healthy" just because nothing changed.
                  <ul>
                    <li><b>Cost (40)</b>: cost per result vs its normal; for sales with purchase value, return on ad spend vs its normal. {HEALTH.cost.map(([r, p]) => `up to ${r}× → ${p}`).join(', ')}, worse → 0.</li>
                    <li><b>Volume (20)</b>: results vs a normal week, allowing for a deliberate budget cut. {HEALTH.volume.map(([r, p]) => `${Math.round(r * 100)}%+ → ${p}`).join(', ')}, less → 0.</li>
                    <li><b>Direction (20)</b>: cost (or return) vs last week. {HEALTH.direction.map(([r, p]) => `up to +${Math.round(r * 100)}% → ${p}`).join(', ')}, worse → 0. Results down to {Math.round(HEALTH.collapseShare * 100)}% or less with spend held at {Math.round(HEALTH.spendHeldShare * 100)}%+ → 0.</li>
                    <li><b>Where the money goes (20)</b>: share of spend on ads with no results after spending {HEALTH.wasteMultiple}× the normal cost: {HEALTH.waste.map(([r, p]) => `up to ${Math.round(r * 100)}% → ${p}`).join(', ')}, more → 0. Minus {HEALTH.moneyAlerts.each} for each open "ads with results lost their spend", fatigue or frequency alert (up to {HEALTH.moneyAlerts.cap}).</li>
                  </ul>
                </li>
                <li><b>Hard caps</b>: sales below 1.0× return this week and last → at most {HEALTH.capLosingMoney}. Cost more than {HEALTH.capCostAbove[0]}× normal → at most {HEALTH.capCostAbove[1]}. Spent with no results → at most {HEALTH.capNoResults}. Another open critical alert → at most {HEALTH.capCriticalAlert}. Last sync failed: −{HEALTH.syncFailed}.</li>
              </ul>
              {HEALTH.healthyFrom}+ is <b>Healthy</b>, {HEALTH.watchFrom}–{HEALTH.healthyFrom - 1} <b>Watch</b>, below {HEALTH.watchFrom} <b>At risk</b>. The main reason shows under each score; hover for all of them.</li>
            <li><b>Squares</b>: one per day. Each compares that day's cost of the goal (per sale, lead, follow, 1,000 impressions…) with the account's own average for the days shown: green is cheaper, amber to red more expensive, solid red spend with none of the goal, hatched no spend.</li>
            <li><b>Spend, Goal</b>: for the chosen dates, compared with the previous period of the same length.</li>
            <li><b>Alerts</b>: open alerts, coloured by the most severe. Click to open them.</li>
          </ul>
          <p><b>Active / All accounts</b> switches between accounts that spent in the last 7 days and every account the Meta token can see.</p>
        </section>

        <section id="accounts">
          <h2>Choosing which accounts to monitor</h2>
          <p>The <b>Accounts</b> page lists every ad account the Meta token can read. Tick the accounts the team manages and untick the rest, then <b>Save</b>. Unticked accounts stop syncing and disappear from the brief, alerts, tracking and overview; their history is kept. Use the search box and "Spent in the last 7 days" to find accounts quickly. New accounts are ticked automatically and marked <b>New</b> for a week. Only admins can change the list.</p>
        </section>

        <section id="alerts">
          <h2>Alerts</h2>
          <p>Three columns: filters on the left, the list in the middle (most severe first), and the selected alert on the right.</p>
          <ul>
            <li><b>Severity</b>: Critical (delivery or tracking stopped), High (money being wasted now), Medium (worth acting on today or this week), Low (keep an eye on it).</li>
            <li><b>The numbers</b> under the title are exactly what the rule compared. "Last 7 days" is always measured against "the 7 days before that" (week on week).</li>
            <li><b>Claude's diagnosis</b>: what to do (Now / Today / This week), likely causes with the numbers behind them, and what to check that the data can't show. New critical and high alerts are diagnosed automatically; press <b>Diagnose with Claude</b> on any other.</li>
            <li><b>Resolve</b>: when you've acted. Add a short note; it's saved with your name. A resolved alert stays quiet for 3 days even if the problem is still there.</li>
            <li><b>Snooze 24 h</b>: hide it for a day; it comes back if still true.</li>
            <li><b>Closes on its own</b>: if a later sync no longer finds the problem, the alert moves to Closed as "cleared on its own".</li>
          </ul>
        </section>

        <section id="alert-types">
          <h2>Every alert, explained</h2>
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="data">
              <thead><tr><th>Alert</th><th>Severity</th><th>When it fires</th><th>First thing to do</th></tr></thead>
              <tbody>
                {ALERTS.map((a) => (
                  <tr key={a.key}><td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{a.key}</td><td className="small" style={{ whiteSpace: 'nowrap' }}>{a.sev}</td><td className="small">{a.when}</td><td className="small">{a.first}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint">Campaigns and ads that spent very little are ignored so small numbers don't cause noise. The cut-off is set automatically per account, or by hand under Monitoring settings.</p>
        </section>

        <section id="account">
          <h2>Account page</h2>
          <p>Click any account name. From top to bottom:</p>
          <ul>
            <li><b>Four headline numbers</b>: spend, results, cost per result and click-through rate for the last 7 days, with the change against the 7 days before and a 14-day line.</li>
            <li><b>Daily chart</b>: spend as bars, cost per result as the line, over 14, 30 or 90 days. The shaded band is the last 7 days the alerts judge. Pink bars are days with spend and no results.</li>
            <li><b>Open alerts</b> for this account, <b>Budget moves</b>, <b>Creatives</b>, and <b>Campaigns</b> (last 7 days against the 7 before).</li>
            <li><b>Monitoring settings</b> (folded at the bottom):
              <ul>
                <li><i>Main result for account-level checks</i>: every campaign is always judged on its own result (whatever Meta shows in its Results column). This setting only decides which campaigns feed the account-wide cost per result on the Overview and the tracking checks. Detected automatically.</li>
                <li><i>Target cost per result</i> and <i>target ROAS</i>: optional. When set, alerts also fire against the target, not just against last week.</li>
                <li><i>Ignore items that spent less than</i>: raise it if small campaigns are causing noise.</li>
                <li><i>Monitor this account</i>: turn off to stop syncing and alerting on it.</li>
              </ul>
            </li>
          </ul>
        </section>

        <section id="budget">
          <h2>Budget moves</h2>
          <p>On each account page, every live campaign with a daily budget gets a suggestion, judged on the last 7 days against the account's average cost per result:</p>
          <ul>
            <li><b>−20%</b> when cost per result is {up(BUDGET.badRatio)}+ above average, or there are no results after spending 2× the average.</li>
            <li><b>+20%</b> when cost per result is {down(BUDGET.goodRatio)}+ below average over {BUDGET.minResults}+ results <i>and</i> the campaign already spends at least {pct(BUDGET.spendingBudget)} of its budget (otherwise more budget wouldn't be used).</li>
            <li><b>Keep</b> otherwise, including campaigns with fewer than {BUDGET.minResults} results.</li>
          </ul>
          <p>Changes are never larger than {pct(BUDGET.step)} at a time because bigger jumps restart Meta's learning phase. The line above the table shows how much moves between campaigns and the net change per day. Apply the changes in Ads Manager; the tool doesn't change budgets itself.</p>
        </section>

        <section id="creatives">
          <h2>Creatives</h2>
          <p>Every ad that spent in the last 7 days, with its thumbnail, compared with the account's average cost per result:</p>
          <ul>
            <li><b>Pause</b>: cost per result {up(CREATIVE.loseRatio)}+ above average, or no results after spending {CREATIVE.minSpendMultiple}× the average.</li>
            <li><b>Refresh</b>: the ad still works but is wearing out: its click-through rate is falling (a Creative fatigue alert) or its ad set's audience is seeing it too often (high frequency). Make a new version before cost per result follows.</li>
            <li><b>Scale</b>: cost per result {down(CREATIVE.winRatio)}+ below average over {CREATIVE.minResults}+ results.</li>
            <li><b>Keep</b>: in line with the average. Ads that haven't spent enough to judge are not shown.</li>
          </ul>
          <p><b>Suggest next creative angles</b> asks Claude to compare the winners with the losers and propose 3–5 new angles, each with a hook, a format, example copy, and the winning ad it builds on, plus a fresh version of each ad marked Refresh and a short "stop doing" list.</p>
        </section>

        <section id="tracking">
          <h2>Tracking health</h2>
          <p>Meta's cost per result and ROAS are only right if the pixel keeps sending conversions. This page shows, per active account:</p>
          <ul>
            <li><b>Which pixel</b>: only the pixel your live ads actually use is checked: the one each live ad set optimises for, plus any pixel in the ads' tracking settings. Old or unused pixels on the account are listed as ignored and never raise alerts.</li>
            <li><b>Status</b>: Broken (critical tracking alert), Check (other tracking alert), Tracking (fine), Ads use no pixel (the live campaigns optimise for messages, instant forms or similar), or No pixel access (the Meta token can't read this account's pixels; add the system user to the pixel in Business Settings → Data sources → Pixels).</li>
            <li><b>Pixel last event</b>, <b>conversion events per day</b> and <b>page views per day</b> (last 7 days vs the week before). Conversions falling while page views hold usually means the checkout or form lost its tracking.</li>
            <li><b>Ad conversion rate</b>: results per link click, this week vs last.</li>
            <li><b>Real orders per day</b>: once order data is sent in (instructions at the bottom of the page), the tool also compares Meta's purchases with real orders, the most reliable check there is.</li>
          </ul>
        </section>

        <section id="claude">
          <h2>How Claude is used</h2>
          <p>Rules decide <i>whether</i> something is wrong; Claude explains <i>why</i> and <i>what to do</i>. Claude is used in three places only: alert diagnoses, the daily brief, and creative angle ideas. It only sees this account's numbers from the tool, plus the relevant skill, and is told to say so when the data can't support a conclusion. Its confidence (high / medium / low) and "likely a false alarm" flag are shown with every diagnosis.</p>
        </section>

        <section id="skills">
          <h2>Skills</h2>
          <p>Skills are the playbooks Claude reads before answering: how to diagnose a CPA spike, a tracking break, fatigue, pacing problems, disapprovals, how to write the brief, and how to suggest creative angles. The <b>Skills</b> page lists each one and which alerts use it. They live in the code repository as <code>skills/&lt;name&gt;/SKILL.md</code>; editing one changes how Claude reasons from the next deploy.</p>
        </section>

        <section id="sync">
          <h2>Syncing and data</h2>
          <ul>
            <li><b>Schedule</b>: the sync runs automatically every morning (more often if the hosting plan allows). <b>Sync now</b> on the Overview runs it immediately; <b>Sync this account</b> on an account page syncs just that one.</li>
            <li><b>What's pulled</b>: ad-level spend, impressions, clicks and results for the last 14 days (refreshed every sync, because Meta keeps adding late conversions), 7-day ad set frequency, live campaign and ad set budgets, disapproved ads, pixel activity, and ad thumbnails and copy.</li>
            <li><b>History</b>: the first time an account is synced, {HISTORY_DAYS} days of history are pulled too. It's used to tell a real change from a return to normal and to give Claude weekly and weekday patterns.</li>
            <li><b>Sync log</b>: every sync, how many accounts synced or failed, new and cleared alerts, and a per-account log.</li>
            <li><b>Read-only</b>: the tool never changes anything in Meta. Every campaign, ad set and ad lists what's wrong with it and the fix; making the change in Meta is yours.</li>
          </ul>
        </section>

        <section id="access">
          <h2>Sign-in and access</h2>
          <p>Everyone signs in with their Google account. Admins see the <b>Access</b> page, where they can give someone access by email (as Member or Admin), change their role, or remove them. Removing someone signs them out on their next page load. Members can use everything except Access. Your name and role are at the bottom of the sidebar, with <b>Sign out</b>.</p>
        </section>

        <section id="faq">
          <h2>Common questions</h2>
          <dl className="faq">
            <dt>Why don't the numbers match Ads Manager exactly?</dt>
            <dd>The tool counts one result type per account (shown on the Overview and in Monitoring settings), uses complete days in the account's time zone, and the newest days keep changing for a while as Meta adds late conversions. Check the result type first.</dd>
            <dt>An alert disappeared. Who closed it?</dt>
            <dd>Look under Closed: "cleared on its own" means a later sync no longer found the problem; "resolved" shows who resolved it and their note.</dd>
            <dt>An account is missing.</dt>
            <dd>Only accounts that spent in the last 7 days show by default. Use All accounts on the Overview. If it's not there either, the Meta system user doesn't have access to it.</dd>
            <dt>Claude's diagnosis failed.</dt>
            <dd>The reason is shown on the alert. Press Diagnose with Claude again; if it keeps failing, send the message to the person who manages the tool.</dd>
            <dt>Creatives show no thumbnail.</dt>
            <dd>The ad is no longer active, or its creative couldn't be read. Its numbers are still correct.</dd>
            <dt>The same problem keeps coming back after I resolve it.</dt>
            <dd>Resolving keeps it quiet for 3 days. If it returns after that, the fix didn't hold. Read Claude's "Check before acting" list.</dd>
          </dl>
        </section>
      </article>
    </div>
  );
}
