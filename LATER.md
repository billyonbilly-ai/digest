# Later

Ideas kept out of v1. Nothing here gets built without a decision.

## X sources

- **Accounts hidden from search.** X sometimes hides an account from search results, so the batched daily search never sees its posts. If an active account returns nothing for several days, check it once with the per-account timeline endpoint (`last_tweets`), which falls back to the profile timeline.
- **Self-threads.** `-filter:replies` also drops an author's replies to their own posts, so the later parts of a thread are lost. Could fetch the rest of a thread when its first post is cited.
