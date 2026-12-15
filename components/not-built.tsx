// Visible marker for screens that later phases build. Removed by Phase 5.
export function NotBuilt({ title, phase }: { title: string; phase: number }) {
  return (
    <section className="max-w-measure">
      <h1 className="font-serif text-3xl font-semibold">{title}</h1>
      <p className="mt-3 text-muted">Not built yet. This screen arrives in phase {phase}.</p>
    </section>
  );
}
