// Sample X data for development: no network, no credits. Serves the
// invented data in fixtures/x-sample.ts through the live normalizer.
import {
  apiTweetOf,
  apiUserOf,
  sampleAccounts,
  sampleOtherFollowing,
  samplePosts,
  sampleReader,
} from "@/fixtures/x-sample";
import { normalizeTweet, type ApiTweet } from "./twitterapi";
import type { PostItem, XProfile, XProvider } from "./types";

const profileOf = (u: ReturnType<typeof apiUserOf>): XProfile => ({
  handle: u.userName.toLowerCase(),
  displayHandle: u.userName,
  name: u.name,
  bio: u.description,
  avatarUrl: null,
  followers: u.followers,
  following: u.following,
  postsCount: u.statusesCount,
  status: "active",
});

export class FixturesProvider implements XProvider {
  constructor(private readonly now: () => Date = () => new Date()) {}

  private posts(): PostItem[] {
    const now = this.now();
    return samplePosts
      .map((p) => normalizeTweet(apiTweetOf(p, now) as ApiTweet))
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  }

  async getProfile(handle: string): Promise<XProfile | null> {
    const all = [sampleReader, ...sampleAccounts, ...sampleOtherFollowing];
    const user = all.find((u) => u.userName.toLowerCase() === handle.toLowerCase());
    // Any other handle stands in for "you": the sample reader's profile.
    if (!user) return profileOf({ ...apiUserOf(sampleReader), userName: handle });
    return profileOf(apiUserOf(user));
  }

  async getFollowing(): Promise<XProfile[]> {
    return [...sampleAccounts, ...sampleOtherFollowing].map((u) => profileOf(apiUserOf(u)));
  }

  async getRecentPosts(handle: string, limit: number): Promise<PostItem[]> {
    const own = this.posts().filter((p) => p.author.handle === handle.toLowerCase());
    // The sample reader posts little; fall back to what they'd have reposted.
    return (own.length ? own : this.posts()).slice(0, limit);
  }

  async getPostsFrom(handles: string[], since: Date, until: Date, maxPosts: number): Promise<PostItem[]> {
    const wanted = new Set(handles.map((h) => h.toLowerCase()));
    return this.posts()
      .filter((p) => wanted.has(p.author.handle))
      .filter((p) => {
        const t = new Date(p.publishedAt).getTime();
        return t >= since.getTime() && t < until.getTime();
      })
      .slice(0, maxPosts);
  }
}
