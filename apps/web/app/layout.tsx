import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./global.css";
export const metadata: Metadata = {
  title: "HookRelay · Delivery console",
  description:
    "Monitor signed webhook deliveries, inspect attempts, and recover failed events.",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
