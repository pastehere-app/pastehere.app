"use client";

import { createContext, useContext } from "react";

interface InstanceInfo {
  sourceUrl: string;
  /** Largest file a device may add, in bytes (lib/limits.ts). */
  maxFileBytes: number;
}

const InstanceContext = createContext<InstanceInfo>({
  sourceUrl: "",
  maxFileBytes: 15 * 1024 * 1024,
});

/** Hands the server's per-deployment values (lib/instance.ts, lib/limits.ts) to client components. */
export function InstanceProvider({
  value,
  children,
}: {
  value: InstanceInfo;
  children: React.ReactNode;
}) {
  return (
    <InstanceContext.Provider value={value}>{children}</InstanceContext.Provider>
  );
}

export function useSourceUrl(): string {
  return useContext(InstanceContext).sourceUrl;
}

export function useMaxFileBytes(): number {
  return useContext(InstanceContext).maxFileBytes;
}
