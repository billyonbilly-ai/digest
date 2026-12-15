// Normalized shapes shared by every source. Providers map their own
// responses into these, so the rest of the app never sees provider JSON.

export type XProfile = {
  /** Lowercase, without "@". */
  handle: string;
  /** As the account writes it, for display. */
  displayHandle: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  followers: number;
  following: number;
  postsCount: number;
  /** "protected": posts are private. "unavailable": suspended or withheld. */
  status: "active" | "protected" | "unavailable";
};

export type PostItem = {
  kind: "post";
  /** "x:<post id>" */
  id: string;
  url: string;
  /** Post text with t.co links expanded. */
  text: string;
  author: { handle: string; name: string; avatarUrl: string | null; followers: number };
  publishedAt: string;
  links: string[];
  engagement: { likes: number; reposts: number; replies: number; quotes: number; views: number };
  quoted: { handle: string; text: string; url: string } | null;
  lang: string | null;
};

export type NewsItem = {
  kind: "news";
  /** "news:<hash of link>" */
  id: string;
  url: string;
  /** The headline. News items are headlines only, never article bodies. */
  text: string;
  outlet: string | null;
  publishedAt: string;
  /** The interest label whose search found it. */
  interest: string;
};

export type SourceItem = PostItem | NewsItem;

export interface XProvider {
  getProfile(handle: string): Promise<XProfile | null>;
  getFollowing(handle: string): Promise<XProfile[]>;
  getRecentPosts(handle: string, limit: number): Promise<PostItem[]>;
  getPostsFrom(handles: string[], since: Date, until: Date, maxPosts: number): Promise<PostItem[]>;
}

/** The X provider can't be used at all: missing key, bad key, no credits. */
export class XUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: "no_key" | "unauthorized" | "out_of_credits",
  ) {
    super(message);
    this.name = "XUnavailableError";
  }
}

/** Accepts "@name", "name" or a profile URL; returns the lowercase handle or null. */
export function parseHandle(input: string): string | null {
  const trimmed = input.trim();
  const fromUrl = trimmed.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})(?:[/?#].*)?$/i);
  const raw = fromUrl ? fromUrl[1] : trimmed.replace(/^@/, "");
  if (!raw || !/^[A-Za-z0-9_]{1,15}$/.test(raw)) return null;
  const reserved = ["home", "explore", "search", "i", "settings", "messages", "notifications"];
  if (fromUrl && reserved.includes(raw.toLowerCase())) return null;
  return raw.toLowerCase();
}
