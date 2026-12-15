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

## 3. Cron _(phase 4)_

## 4. Vercel

1. Import the repository into Vercel on the Hobby plan.
2. Add the six variables from `.env.example` in **Settings > Environment Variables**, for Production.
3. Deploy. Further steps for cron and the domain follow in phase 4 and 5.
