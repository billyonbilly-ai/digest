// Stands in for the `server-only` package in modules the digest job uses.
// That package throws unless the bundler sets the "react-server" condition,
// which Next.js does and Netlify's function bundler doesn't. Secrets can't
// reach the browser anyway: Next.js inlines only NEXT_PUBLIC_ variables.
if (typeof window !== "undefined") {
  throw new Error("This module is server-only and was imported in the browser.");
}
export {};
