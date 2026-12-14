"use client";

import type { ReactNode } from "react";
import { Topbar } from "@/components/topbar";
import { PwaRegister } from "@/components/pwa-register";
import { InstallPrompt } from "@/components/install-prompt";

/** `topbarExtra` is rendered on the server (instance/topbar.tsx) and passed in. */
export function LayoutClient({ topbarExtra }: { topbarExtra?: ReactNode }) {
  return (
    <>
      <Topbar extra={topbarExtra} />
      <PwaRegister />
      <InstallPrompt />
    </>
  );
}
