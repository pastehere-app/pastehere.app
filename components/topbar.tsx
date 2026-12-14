"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { useTheme } from "@/lib/theme-provider";
import { LanguagePicker } from "@/components/language-picker";
import { helpLinks } from "@/instance/nav";

function SunIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="10" cy="10" r="3.4"/>
      <path d="M10 2v1.5M10 16.5V18M2 10h1.5M16.5 10H18M4.2 4.2l1.1 1.1M14.7 14.7l1.1 1.1M4.2 15.8l1.1-1.1M14.7 5.3l1.1-1.1"/>
    </svg>
  );
}

function MoonIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor">
      <path d="M16 12.5A6.5 6.5 0 1 1 7.5 4a5.5 5.5 0 0 0 8.5 8.5z"/>
    </svg>
  );
}

export function Topbar({ extra }: { extra?: ReactNode }) {
  const { theme, cycleTheme } = useTheme();
  const isDark = theme === "dark";
  const t = useTranslations("nav");

  return (
    <header
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "24px 48px",
        zIndex: 10,
        background: "var(--bg-overlay)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        borderBottom: "1px solid var(--line)",
      }}
      className="hero-topbar"
    >
      {/* Logo */}
      <Link href="/" style={{ display: "flex", alignItems: "center", gap: 8, textDecoration: "none" }}>
        <div
          style={{
            width: 24,
            height: 24,
            borderRadius: 6,
            backgroundColor: "var(--accent)",
            color: "var(--accent-ink)",
            fontWeight: 700,
            fontSize: 12,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "var(--font-sans)",
            userSelect: "none",
            flexShrink: 0,
          }}
        >
          p
        </div>
        <span
          style={{
            color: "var(--ink)",
            fontWeight: 600,
            fontSize: 17,
            letterSpacing: "-0.02em",
          }}
        >
          pastehere
        </span>
      </Link>

      {/* Nav right */}
      <div
        style={{ display: "flex", alignItems: "center", gap: 24 }}
        className="hero-topbar-right"
      >
        {helpLinks.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            style={{
              color: "var(--ink-mute)",
              fontSize: 13.5,
              textDecoration: "none",
              fontFamily: "var(--font-sans)",
            }}
            className={link.className}
          >
            {t(link.labelKey)}
          </Link>
        ))}

        {extra}

        <LanguagePicker />

        <button
          onClick={cycleTheme}
          style={{
            background: "var(--bg-elev)",
            border: "1px solid var(--line)",
            width: 30,
            height: 30,
            borderRadius: 15,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            color: "var(--ink-mute)",
            flexShrink: 0,
            padding: 0,
          }}
          aria-label={t("toggleTheme")}
        >
          {isDark ? <MoonIcon size={12} /> : <SunIcon size={13} />}
        </button>
      </div>

      <style href="ph-topbar" precedence="default">{`
        @media (max-width: 819px) {
          .hero-topbar {
            padding: 16px 20px !important;
          }
          .hero-topbar-right {
            gap: 14px !important;
          }
        }
      `}</style>
    </header>
  );
}
