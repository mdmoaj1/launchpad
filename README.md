# 🚀 LaunchPad: upload once, post to YouTube, Facebook and Instagram

A personal dashboard that runs free on Cloudflare. Upload a video or image, pick your channels, and publish now or schedule it. A job runs every minute and publishes anything that's due.

| Type | YouTube | Facebook Page | Instagram |
|---|---|---|---|
| ⚡ Short / Reel | Short (adds `#Shorts`) | Reel | Reel |
| 🎬 Long video | Regular video | Page video | Reel |
| 🖼️ Post | – | Photo or text/link post | Photo (JPEG) |

**Stack:** Cloudflare Workers (API + dashboard), D1 (SQLite database), Cron Triggers (scheduler). Uploads are stored in **your Google Drive** (a "LaunchPad uploads" folder), so **no credit card is needed anywhere**. Optional: Cloudflare R2 storage instead (needs a payment method).

---

## ⚠️ Read these first (platform rules, not code limits)

1. **YouTube "private lock".** Videos uploaded through a *new, unaudited* Google API project are locked to **private**, and that lock can't be appealed. To post publicly, submit your project for the free **YouTube API Services audit** (form linked under step 3). Until it's approved, test with *Private* visibility. Default quota allows about 100 uploads a day.
2. **Instagram** must be a **Business or Creator** account **linked to a Facebook Page**. Personal IG accounts can't publish through the API.
3. **Meta app in Development mode** works fine for *your own* Pages and IG, because you're the app admin. You only need Meta App Review if other people will use it.
4. **Connect YouTube first.** Your Google account is also where files are stored, so uploads only work once a Google account is connected.
5. **Big files:** your phone uploads straight to Google Drive in 16 MB chunks (files up to 5 GB). Publishing streams the file from Drive to each platform. If a very large YouTube upload ever fails with a CPU-limit error in the logs, the $5/mo Workers Paid plan removes that limit.

---

## 1. Cloudflare setup (about 10 minutes)

Needs: a free Cloudflare account, plus Node.js 18+ on your computer.

```bash
cd launchpad
npm install
npx wrangler login

# Database
npx wrangler d1 create launchpad          # copy the database_id it prints into wrangler.toml
npm run db:init                            # creates the tables

# Secrets
npx wrangler secret put ADMIN_PASSWORD     # your dashboard password (make it strong)
npx wrangler secret put SESSION_SECRET     # any long random string, e.g. from: openssl rand -hex 32

npm run deploy
```

The deploy prints your URL, e.g. `https://launchpad.<you>.workers.dev`. Put it in `wrangler.toml` → `PUBLIC_URL` (no trailing slash) and run `npm run deploy` again.

Open the URL, log in, then go to **Accounts → Setup info**. It shows the exact redirect URLs you'll need next.

## 2. Connect Facebook + Instagram (Meta)

1. Go to https://developers.facebook.com/apps → **Create app**. Choose the **Business** type, or "Other" → Business.
2. Add the **Facebook Login for Business** product. Under **Valid OAuth Redirect URIs**, add:
   `https://YOUR-URL/auth/meta/callback`
3. Make sure these permissions are available: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`.
   - If Facebook Login for Business makes you build a **Configuration**, create one with those permissions and save its ID as a secret: `npx wrangler secret put META_CONFIG_ID`
4. **App settings → Basic:** copy App ID and App Secret:
   ```bash
   npx wrangler secret put META_APP_ID
   npx wrangler secret put META_APP_SECRET
   ```
5. In the dashboard: **Accounts → Connect Facebook + Instagram**. Select your Page(s) **and** your IG account on Facebook's screen. Your Pages and linked IG accounts appear automatically. Page tokens made this way don't expire.

### Easier option: connect with an access token (no login setup, no app review)
1. https://developers.facebook.com/apps → **Create app**. When asked for a use case, add **"Manage everything on your Page"** and **"Manage messaging & content on Instagram"**. Leave it in **Development** mode; as the app's admin you don't need App Review for your own Page and IG.
2. Open **Tools → Graph API Explorer**. Pick your app, choose **User Token**, and add these permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`.
3. Tap **Generate Access Token**, log in, and **select your Page and Instagram account**.
4. Make it long-lived: open **Tools → Access Token Debugger**, paste the token, tap **Extend Access Token**, and copy the new one. You can skip this if you've saved `META_APP_ID` and `META_APP_SECRET` as secrets, because LaunchPad then extends it automatically.
5. In LaunchPad: **Accounts → Facebook + Instagram with an access token** → paste → **Connect with token**.

Page tokens made from a long-lived token don't expire. They stop working if you change your Facebook password or remove the app; if that happens, just repeat steps 2–5.

## 3. Connect YouTube (Google)

1. Go to https://console.cloud.google.com → create a project → **APIs & Services → Library** → enable **YouTube Data API v3** *and* **Google Drive API** (Drive holds your uploads). No billing account is needed.
2. **OAuth consent screen:** choose External, fill in the app name and your email. Add your Google account under **Test users**.
   - Then click **Publish app** (set it to "In production"). In "Testing" mode, Google expires your login every 7 days. Unverified is fine for personal use; you'll just click through a warning when you connect.
3. **Credentials → Create credentials → OAuth client ID → Web application.** Authorized redirect URI:
   `https://YOUR-URL/auth/google/callback`
4. Save the keys:
   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```
5. In the dashboard: **Accounts → Connect YouTube**. Connect your **main** channel first: that Google account's Drive stores your uploads. To add another channel (e.g. a Brand account), connect again and pick that channel.
6. **For public uploads:** request the audit at https://support.google.com/youtube/contact/yt_api_form (see the warning at the top).

---

## Brands and multiple accounts
Connect as many YouTube channels, Facebook Pages and Instagram accounts as you like: tap **Connect YouTube** again and pick another channel, or select several Pages and Instagram accounts on Facebook's screen. In **Accounts → Brands**, group each brand's accounts (LaunchPad suggests groups from matching names). The switcher at the top chooses **All accounts**, a **brand** or a **single account**; Insights, Publish (which accounts are pre-selected) and Queue all follow it. Light and dark themes are in the top bar.

## YouTube Studio view
Pick a YouTube channel in the switcher to open its Studio-style analytics (7, 28, 90 or 365 days):
- **Overview:** views, watch hours, net subscribers and engagement per day with previous-period comparison, average view duration and percentage, Shorts vs videos, top content.
- **Content:** up to 200 newest uploads in a sortable, searchable table (Shorts or videos). Tap a video for its own analytics: audience retention curve, views per day, traffic sources, countries.
- **Audience:** age and gender, every country, US states, devices, operating systems, subscribed vs not, where people watch.
- **Reach:** traffic sources (and over time), YouTube search terms, suggested-video sources, external sites, sharing services, which videos bring subscribers.

Google's API doesn't give apps thumbnail impressions, click-through rate, real-time views or new vs returning viewers, so those stay in YouTube Studio. Each section is stored and refreshed every 6 hours (Refresh now fetches it immediately), and loads on its own so it stays within Cloudflare's free plan.

## Insights (analytics)
The Insights tab is the home screen. It shows your progress to 1M followers (a log-scale rail, current pace, projected dates and the daily growth needed for 6, 12 or 24 months), views, new followers, engagement and watch time with the previous period for comparison, day-by-day charts per platform, top content, where YouTube views come from, top countries, plain-language findings, and an AI growth plan.

To turn on real data:
1. **YouTube:** in Google Cloud → APIs & Services → Library, enable **YouTube Analytics API**. Then in LaunchPad → Accounts, connect YouTube again so it can read analytics.
2. **Facebook and Instagram:** in your Meta app's use cases, add the **read_insights** and **instagram_manage_insights** permissions. Then reconnect (or generate a new token in Graph API Explorer with those two added).
3. LaunchPad records follower counts once a day, so the "Followers gained" chart grows from the day you set it up. Instagram only shares some insights once an account has 100 followers.

Numbers come straight from the platforms. Since November 2025 Meta reports *views* instead of *impressions*, so LaunchPad uses `page_media_view` on Facebook and `views` and `reach` on Instagram. Numbers are stored and refreshed automatically every 6 hours by a background job, so opening Insights never waits on the platforms. **Refresh now** fetches new numbers right away (two accounts immediately, the rest within a few minutes). In **Settings → Accounts**, the **Analytics** switch chooses which channels and Pages are included in Insights, the Road to 1M total and AI tools.

## Connect Claude and other AI tools (MCP)
LaunchPad has a read-only MCP server at `/mcp`, so Claude, ChatGPT, Cursor and other MCP apps can read your analytics and post status.
1. LaunchPad → **Settings → Connect AI tools → Create connector URL**, and copy it. It's shown once.
2. **Claude:** Settings → Connectors → Add custom connector → paste the URL.
   **ChatGPT:** Settings → Apps and Connectors → Create (developer mode) → paste the URL, no authentication.
3. Ask things like "How did my Shorts do this month?" or "What should I post next week to grow faster?"

Tools: `list_accounts`, `youtube_report` (overview, content, audience, reach for any channel), `youtube_video`, `get_overview`, `get_daily_metrics`, `get_top_content` (these three take a brand or account as scope), `get_audience`, `get_road_to_million`, `get_follower_history`, `list_posts`. Anyone with the URL can read your analytics, so keep it private. **Turn off** or **Create a new URL** cuts off the old one immediately.

## AI writing (optional)
LaunchPad can write titles, captions, hashtags and YouTube tags with Groq.
1. Create a free API key at https://console.groq.com/keys
2. Cloudflare → your Worker → **Settings → Variables and Secrets → Add** → type **Secret**, name `GROQ_API_KEY`.
3. Reload LaunchPad and tap **Write with AI** above the title.

It uses `openai/gpt-oss-120b` and falls back to other Groq models if that one is retired. To pick a model yourself, add a `GROQ_MODEL` secret.

## Using it

- **Compose:** pick a format, drop a file (it uploads right away, with progress), write the title and caption (or tap **Write with AI**), choose accounts, then **Publish now** or **Schedule**.
- **Preview:** shows how the post will look as each format (YouTube Short or video, Facebook Reel, video, photo or text post, Instagram Reel or photo), with warnings when the shape, length, caption or hashtags won't fit that platform. Quick buttons cover US prime time (7 PM / 9 PM ET), and every time is shown in both your local time and US Eastern.
- **YouTube settings:** visibility, category, tags, *Made for kids*, and the **AI/altered content** disclosure (tick this for realistic AI visuals).
- **Queue:** live status per platform, links to the live posts, error messages, **Retry failed**, **Post now**, **Delete**.
- Failed steps retry automatically (after 2 min, then 10 min) before being marked failed.
- Images are converted to JPEG in your browser before upload, because Instagram requires JPEG.

### Video tips that avoid rejections
- MP4 (H.264 + AAC), 9:16 at 1080×1920 for Shorts and Reels.
- YouTube Shorts: 3 minutes or less. Instagram Reels via the API: under 15 minutes, max 1 GB.

## Deploy from your phone (no Termux needed)
Wrangler can't run on Android (Termux), but Cloudflare can deploy straight from GitHub:
1. Cloudflare dashboard → **Storage & databases → D1 → Create database** `launchpad`. Put its ID in `wrangler.toml`, then paste `schema.sql` into the database's **Console** and run it.
2. **Workers & Pages → Create → Import a repository** → pick this repo → Deploy.
3. Worker → **Settings → Variables and Secrets**: add the secrets listed above (type *Secret*).
4. Set `PUBLIC_URL` in `wrangler.toml` to your workers.dev URL and push; it redeploys automatically.

## Optional: Cloudflare R2 instead of Google Drive
Uncomment the `[[r2_buckets]]` block in `wrangler.toml` and create the bucket (`npx wrangler r2 bucket create launchpad-media`). R2 needs a payment method on your Cloudflare account. Files then upload through the Worker in 20 MB parts.

## Local development

```bash
cp .dev.vars.example .dev.vars   # fill in values
npm run db:init:local
npm run dev                      # http://localhost:8787
curl http://localhost:8787/cdn-cgi/handler/scheduled   # run the scheduler once
```
Note: Google and Meta can't fetch files from `localhost`, so real publishing only works once deployed.

## Troubleshooting
- `npm run logs` streams live server logs.
- **"Set PUBLIC_URL…"** → fill in `PUBLIC_URL` in wrangler.toml and redeploy.
- **YouTube "invalid_grant" / sign-in expired** → your consent screen is still in Testing mode (step 3.2). Publish it, then reconnect.
- **Instagram ERROR status** → usually the video format. Re-export as H.264 MP4.
- **Meta "permission" errors** → reconnect and make sure you ticked every Page and IG account on the Facebook screen.
- Graph API version is set in `wrangler.toml` (`META_GRAPH_VERSION`). Bump it when Meta retires a version.

## Files
```
src/index.js          routes
src/auth.js           password login, signed session cookie
src/oauth.js          Google + Meta sign-in, token refresh
src/media.js          uploads (Drive or R2), signed expiring media links
src/storage.js        Google Drive / R2 storage
src/ai.js             AI writing with Groq
src/analytics.js      YouTube, Facebook and Instagram analytics, Road to 1M, daily snapshots
src/mcp.js            MCP server for AI tools, AI growth plan
src/ytstudio.js       YouTube Studio-style sections and per-video analytics
src/brands.js         brands (groups of accounts)
public/studio.js      YouTube Studio view
public/scope.js       brand and account switcher
public/insights.js    Insights page
public/charts.js      SVG charts (line with hover and table view, bars, sparklines)
src/posts.js          create / list / retry / reschedule / delete
src/scheduler.js      the every-minute job, retries, locking
src/publishers/       youtube.js, facebook.js, instagram.js
public/               dashboard (HTML/CSS/JS, no build step)
schema.sql            database tables
```

## Grow (trends, breakout videos, AI growth plan)

Open **Grow** and set your niche once (or tap **Suggest from my videos**). Set a niche per brand when your brands cover different topics or languages.

- **Today's moves**: the 3 most useful things to do today, with a one-line diagnosis and your followers-a-day pace against what 1M in 12 months needs.
- **Ideas ranked by potential**: 8 AI ideas with a title, the exact first-10-second hook, format, platforms, the evidence behind each and a 1–100 potential score. **Use this idea** fills in Publish; **Save** keeps it in your idea bank (Saved, Making it, Posted).
- **Breaking out in your niche**: videos from the last 14 days with far more views than their channel's size (YouTube search on your first 4 keywords, refreshed every 12 hours: about 400 of your 10,000 daily YouTube quota units).
- **Trending on Google**: Google Trends "Trending now" for up to 3 countries, with searches that match your niche on top. The official Google Trends API is invite-only, so LaunchPad reads Google's public trending feed (no key needed).
- **Weekly rhythm**: posts per week per platform.

The plan is cached for 12 hours; **New ideas** makes a fresh one. AI tools connected through MCP get two more tools: `get_growth_plan` and `get_trends`.

### Grow sub-pages

- **Winners**: every post from the last 21 days against that account's typical post of the same format, plus 24-hour and 72-hour checks on new posts. Winners posted through LaunchPad can be re-posted to your other accounts in one tap; any winner can become a follow-up script.
- **Calendar**: posting streak, weekly goals per platform, best time to post (from your own posts once there are enough, in your audience's time zone) and **Autopilot**, which plans the next 7 days and fills the slots with your saved ideas.
- **Scripts**: narration scripts with a 10-second hook, timed beats, on-screen and sound cues, and a voiceover block to copy into your voice tool.
- **Competitors**: watch up to 10 YouTube channels per brand; videos doing 2× their usual show up as alerts.
- **Comments**: unanswered YouTube, Facebook and Instagram comments in one list with AI reply drafts. Nothing is sent until you press Send.
  - YouTube: reconnect YouTube once so LaunchPad gets the comment permission.
  - Facebook and Instagram: add `pages_read_user_content`, `pages_manage_engagement` and `instagram_manage_comments` to your Meta app and your access token.
- **Keywords**: YouTube search suggestions and questions for a topic, plus the tags and hashtags breakout videos in your niche use.
- **Report**: weekly report every Monday 03:30 UTC (9:00 India time) for all accounts and each brand. Optional: add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as secrets to get it on Telegram.

## Chat

Pick a brand or a channel and ask anything. The AI only sees that brand's or channel's stored LaunchPad data (analytics, uploads, winners, plan, posts), never other accounts. Each brand and channel keeps its own chat on your device. Groq's free plan allows a few questions a minute.

## Goal Engine (Grow → Goal)

Set a follower target and a date for all accounts, a brand or one platform. LaunchPad works backwards from your last 28 days:
- **What it takes:** followers a day, views a day, and posts a week (or views per post) needed, from your real followers-per-1,000-views rate.
- **Progress:** on track or behind against a straight goal line, with milestones (planned date vs. your current pace).
- **What if:** sliders for posts a week, views per post and followers per 1,000 views; they start from your real numbers.
- **Today's missions:** posting missions tick themselves off when posts go live.
- **Alerts:** every day 03:45 UTC (9:15 India time): behind goal (Mondays), milestones, new winners, niche trends. On Telegram too if `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set.

**Lab** (Grow → Lab): topics ranked by followers per 1,000 views, cross-platform funnel, and A/B experiments where you tag posts A or B and each post is compared with its own account's usual.

MCP: `get_goal`.

## Multiple users (invite-only)

- People open your LaunchPad and tap **Continue with Google**. They wait on a "Waiting for approval" screen.
- You (owner password login) approve, reject, pause or delete them in **Settings → Users**.
- Each approved user gets private copies of every table (`t_<userId>_accounts`, `t_<userId>_posts`, ...): their own social accounts, brands, posts, analytics, goals, chats and MCP key. Your own data stays in the original tables.
- Media links and MCP keys carry the user they belong to and are signed, so they can't be switched to someone else's data.
- Background jobs run for every user: the scheduler each minute, the rest one user per minute in turn.
- Telegram alerts (owner secrets) only cover the owner's data.
- Optional `MAX_USERS` variable (default 30).

Before a user can connect accounts:
- **Meta:** add them as a tester (App roles) in your Meta app while it is in Development mode, until Meta approves your app for everyone.
- **Google:** add their email under OAuth consent screen → Test users while your Google app is in Testing.
- **YouTube quota:** 10,000 units a day is shared by everyone (an upload costs 1,600). Ask Google for a quota increase before many people upload.
- **Groq:** the free plan is shared; use a paid key as usage grows.

## Earn

- **Money:** live progress toward the YouTube Partner Program, for both the fan-funding tier and full ad revenue (subscribers, uploads, 12-month public watch hours or 90-day Shorts views), with a rough date at your current pace. Earnings show estimated revenue, RPM and CPM, a daily chart, top-earning videos, and earnings by topic (after Grow → Lab → Analyse), in USD, INR, EUR, GBP or BDT. **Reconnect YouTube once** so LaunchPad gets the `yt-analytics-monetary.readonly` permission.
- **Media kit:** a public page at `/kit/<name>` with live totals (followers, 28-day views, engagement, platforms, top content, audience countries) and an optional sponsored-post price from your average views × your price per 1,000 views.
- **Smart links:** short links at `/l/<name>` that count clicks by day, source (YouTube, Instagram, Facebook, …) and country. Link previews from bots aren't counted.

## Smart publishing (Publish → Boost)

- **Live score:** title, hook, first line, hashtags, call to action, first comment, best time, title test.
- **Fix with AI:** better titles, a hook line, hashtags, a first comment and a title B, each applied with one tap.
- **Best times** for the chosen accounts appear under Schedule.
- **First comment:** posted right after the post goes live. YouTube needs the comment permission; Facebook and Instagram need `pages_manage_engagement` and `instagram_manage_comments`. If it fails, the post is unaffected.
- **YouTube title test:** if a video is below 60% of the channel's usual first-day views at 24 hours, LaunchPad switches to title B. After 48 hours it keeps B if B holds at least 80% of A's earlier views-per-hour pace; otherwise it switches back. Checked every 10 minutes.
