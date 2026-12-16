# Digest

A personal PWA that replaces scrolling X. Once a day, at a time you pick, it reads the last 24 hours of posts from accounts you chose and news on your topics, and writes one essay you can read in about five minutes. Then it's done until tomorrow.

- Setup and deployment: [SETUP.md](SETUP.md)
- Ideas kept out of v1: [LATER.md](LATER.md)

## Commands

```bash
npm run dev         # local app, uses sample X data
npm run lint
npm run typecheck
npm test
npm run auth:check        # with dev running: sign-in flow at 390px, throwaway user
npm run onboarding:check  # with dev running: onboarding at 390px, throwaway user, sample X data
npm run pipeline:check    # dispatch, claiming and retries on the hosted database, throwaway user
npm run digest:run -- --demo   # write a digest from sample posts and real headlines
```
