import { Icon } from "./Icon.tsx";

/**
 * CMP-02@ds FR 4, CMP-03@ds FR 3: the lock before the reason a field is disabled. The markup is the same in every
 * design; only design v2 shows it (`.ws-reason-lock`), so design v1 stays as it was.
 */
export function ReasonLock() {
  return (
    <span className="ws-reason-lock">
      <Icon name="lock" size={16} tone="muted" />
    </span>
  );
}
