# Setup

Four things: Supabase settings, the migrations, the cron job and the Vercel deployment. Sections marked _(phase N)_ are completed when that phase lands.

## 1. Supabase

1. Create a project on the free plan.
2. In **Project Settings > API Keys**, copy the project URL, the publishable key and a secret key into `.env.local` (see `.env.example`). Fill in the other three variables too: `CRON_SECRET` comes from `openssl rand -hex 32`.
3. In **Authentication > Sign In / Providers > Email**, turn off **Confirm email**. No email is ever sent.
4. Create your account in the app.
5. Then, in **Authentication > Sign In / Providers**, turn off **Allow new users to sign up**, so nobody else can spend your credits. The sign-up page will show a plain message saying sign-ups are closed.

To reset a forgotten password: `npm run password:reset -- --email=<email>`. It asks for the new password without showing it.

## 2. Migrations

The schema lives in `supabase/migrations/`. Apply it with the Supabase CLI (installed with `npm install`):

```bash
npx supabase login                         # once, opens your browser
npx supabase link <project-ref>            # the ref is in your project URL
npx supabase db push --remote --dry-run    # shows what would run
npx supabase db push --remote              # applies it
npm run db:types                           # regenerates lib/supabase/database.types.ts
```

Then check that row level security holds: `npm run rls:check` creates two throwaway users, checks that neither can read or change the other's rows, and deletes them.

## 3. Cron

The `digest_pipeline` migration already enabled pg_cron and pg_net and scheduled the job `digest-dispatch` (minutes 2, 7, 12 … 57 of every hour). Each tick first checks in SQL whether anyone is due; only then does it POST to the app's background function (`netlify/functions/digest-dispatch.mts`, up to 15 minutes per run). It stays idle until two secrets exist in Vault.

After the first Netlify deploy (section 4), run this once in **SQL Editor**, with your site's address and the same `CRON_SECRET` as in Netlify:

```sql
select vault.create_secret('https://<your-site>.netlify.app/.netlify/functions/digest-dispatch', 'digest_dispatch_url');
select vault.create_secret('<CRON_SECRET>', 'digest_cron_secret');
```

To change one later, use `vault.update_secret` with the secret's id from `vault.secrets`.

To see it working:

```sql
select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
select status_code, created from net._http_response order by created desc limit 5;  -- 202 = accepted
```

pg_cron can't reach your laptop. Locally, use `npm run digest:run`:

- `-- --demo`: a throwaway user with sample X posts and real headlines; prints the essay and deletes the user.
- `-- --email=<email>` or `-- --handle=<x handle>`: today's digest for that account, now (add `--live` for real X posts).
- `-- --live`: one cron tick, exactly as production.

`npm run pipeline:check` proves the scheduling rules on the hosted database (dispatch twice, concurrent claims, crash recovery, three-attempt limit) with a throwaway user.

## 4. Netlify

1. Import the repository into Netlify on the Free plan. `netlify.toml` sets the build command and lets the secrets scan skip the two `NEXT_PUBLIC_` values, which Next.js builds into the app on purpose.
2. Add the six variables from `.env.example` in **Site configuration > Environment variables**. Not in `netlify.toml`: values there don't reach functions. Changing a value needs a new deploy.
3. Deploy, then add the two Vault secrets in section 3.

**Credits.** The Free plan has 300 credits a month, a hard limit: when they run out, Netlify pauses the site. Each production deploy costs 15 credits, so turn off automatic deploys on every push (**Site configuration > Build & deploy > Continuous deployment > Stop builds**, or lock published deploys) and publish deliberately. A daily digest costs well under 1 credit of compute.
