import { xSourceMode } from "@/lib/sources";

// Shown only while development reads invented sample data instead of X.
export function SampleDataLabel() {
  if (xSourceMode() !== "fixtures") return null;
  return (
    <p className="whitespace-nowrap rounded-sm border border-muted px-1.5 py-0.5 text-xs text-muted" title="Development is using invented sample posts, not X.">
      Sample data
    </p>
  );
}
