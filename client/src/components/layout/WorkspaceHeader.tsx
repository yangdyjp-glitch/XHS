import type { ReactNode } from "react";

type WorkspaceHeaderProps = {
  title: string;
  count?: number;
  unit: string;
  scope: string;
  children?: ReactNode;
  filters?: ReactNode;
};

export default function WorkspaceHeader({ title, count, unit, scope, children, filters }: WorkspaceHeaderProps) {
  return (
    <div className="compass-head">
      <div className="compass-head-row">
        <div className="compass-title">
          <h1>{title}</h1>
          {count != null && <strong>{count} {unit}</strong>}
          <span>{scope}</span>
        </div>
        {children && <div className="compass-actions">{children}</div>}
      </div>
      {filters && <div className="compass-filters">{filters}</div>}
    </div>
  );
}
