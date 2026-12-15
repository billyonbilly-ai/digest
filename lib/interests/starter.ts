// Shown when there's no X account to learn from, or too little on it.
// Broad enough to be useful, specific enough to search well.
export type InterestSeed = { label: string; searchQuery: string; weight: number };

export const STARTER_INTERESTS: InterestSeed[] = [
  { label: "Nigerian politics", searchQuery: "Nigeria politics", weight: 4 },
  { label: "Lagos", searchQuery: "Lagos", weight: 4 },
  { label: "Naira and economy", searchQuery: "Nigeria economy naira", weight: 4 },
  { label: "Afrobeats", searchQuery: "Afrobeats", weight: 3 },
  { label: "Nigerian football", searchQuery: "Super Eagles OR NPFL", weight: 3 },
  { label: "Premier League", searchQuery: "Premier League", weight: 3 },
  { label: "African tech startups", searchQuery: "African tech startups funding", weight: 3 },
  { label: "Fintech", searchQuery: "Nigeria fintech", weight: 3 },
  { label: "AI", searchQuery: "artificial intelligence", weight: 3 },
  { label: "Nollywood", searchQuery: "Nollywood", weight: 2 },
  { label: "Climate and energy", searchQuery: "Nigeria power grid OR climate Africa", weight: 2 },
  { label: "World news", searchQuery: "world news", weight: 2 },
  { label: "Oil and gas", searchQuery: "Nigeria oil gas", weight: 2 },
  { label: "Education", searchQuery: "Nigeria universities education", weight: 2 },
];
