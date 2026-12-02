"use client";
import { Events, Failed } from "./Events";
import { Endpoints } from "./Endpoints";
import { Keys } from "./Keys";
import "./console.css";
export { DeliveryDialog, EventDialog, NewEventDialog } from "./Events";
export type ConsoleView = "events" | "endpoints" | "failed" | "keys";
export function ConsoleViews({
  view,
  revision,
  onChange,
}: {
  view: ConsoleView;
  revision?: number;
  onChange?: () => void;
}) {
  const Screen = {
    events: Events,
    endpoints: Endpoints,
    failed: Failed,
    keys: Keys,
  }[view];
  return <Screen revision={revision} onChange={onChange} />;
}
export default ConsoleViews;
