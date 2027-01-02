// A titled block of the side panel.
import type { ReactNode } from 'react';

export function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card">
      <h2>
        <span>{title}</span>
        {action}
      </h2>
      {children}
    </section>
  );
}
